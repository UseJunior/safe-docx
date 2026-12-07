import fs from 'node:fs/promises';
import path from 'node:path';
import JSZip from 'jszip';
import { afterEach, describe, expect, vi } from 'vitest';
import { DocxDocument, type AiRevisionValidationTouchedContext } from '@usejunior/docx-core';
import { dispatchToolCall } from '../server.js';
import { openDocument } from './open_document.js';
import { type DocxSession } from '../session/manager.js';
import { testAllure } from '../testing/allure-test.js';
import { extractParaIdsFromToon } from '../testing/docx_test_utils.js';
import {
  assertSuccess,
  createTestSessionManager,
  createTrackedTempDir,
  registerCleanup,
} from '../testing/session-test-utils.js';

// #1704: since #1645 DocxDocument finds the main document, comments and
// footnotes parts through relationships, but the comment and footnote tools
// still told the AI-revision preflight, and recorded in the save report's
// non-revision manifest, the conventional names word/document.xml,
// word/comments.xml and so on. In a package with other part names the
// preflight checked parts that do not exist and never the real ones.
const test = testAllure
  .epic('Document Editing')
  .withLabels({ feature: 'Relocated Part Names In Tool Reports' })
  .conformance({ spec: 'ECMA-376', edition: 5, part: 1, section: '11.3.10' });

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const W15_NS = 'http://schemas.microsoft.com/office/word/2012/wordml';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const CT_NS = 'http://schemas.openxmlformats.org/package/2006/content-types';
const WML_CT = 'application/vnd.openxmlformats-officedocument.wordprocessingml.';
const XML_DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const AI = 'SafeDocX AI';

type Json = Record<string, any>;
type Mgr = ReturnType<typeof createTestSessionManager>;

interface Layout {
  document: string;
  documentRels: string;
  comments: string;
  commentsExtended: string;
  people: string;
  footnotes: string;
}

/** The layout of the issue: the main part and its notes under other names. */
const RELOCATED: Layout = {
  document: 'word2/main.xml',
  documentRels: 'word2/_rels/main.xml.rels',
  comments: 'word2/notes-c.xml',
  commentsExtended: 'word2/notes-cx.xml',
  people: 'word2/who.xml',
  footnotes: 'word2/notes-f.xml',
};

const CONVENTIONAL: Layout = {
  document: 'word/document.xml',
  documentRels: 'word/_rels/document.xml.rels',
  comments: 'word/comments.xml',
  commentsExtended: 'word/commentsExtended.xml',
  people: 'word/people.xml',
  footnotes: 'word/footnotes.xml',
};

const SIDE_PARTS = {
  comments: { type: `${REL}/comments`, contentType: `${WML_CT}comments+xml`, xml: `${XML_DECL}<w:comments xmlns:w="${W_NS}"/>` },
  commentsExtended: {
    type: 'http://schemas.microsoft.com/office/2011/relationships/commentsExtended',
    contentType: `${WML_CT}commentsExtended+xml`,
    xml: `${XML_DECL}<w15:commentsEx xmlns:w15="${W15_NS}"/>`,
  },
  people: {
    type: 'http://schemas.microsoft.com/office/2011/relationships/people',
    contentType: `${WML_CT}people+xml`,
    xml: `${XML_DECL}<w15:people xmlns:w15="${W15_NS}"/>`,
  },
  footnotes: {
    type: `${REL}/footnotes`,
    contentType: `${WML_CT}footnotes+xml`,
    xml: `${XML_DECL}<w:footnotes xmlns:w="${W_NS}">`
      + '<w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>'
      + '<w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>'
      + '</w:footnotes>',
  },
} as const;

const BODY = '<w:p><w:r><w:t>Alpha bravo charlie</w:t></w:r></w:p><w:p><w:r><w:t>Delta echo</w:t></w:r></w:p><w:sectPr/>';

function relativeTarget(owner: string, part: string): string {
  return path.posix.relative(path.posix.dirname(owner), part);
}

/**
 * A package with `layout`'s main document part, related through
 * `_rels/.rels`. With `sideParts`, the comment and footnote parts exist at
 * the layout's names, related from the main document; without, the tools
 * create them. `extraRelationships` go into the main document's
 * Relationships part as they are.
 */
async function buildPackage(layout: Layout, options: { sideParts: boolean; extraRelationships?: string }): Promise<Buffer> {
  const zip = new JSZip();
  const kinds = options.sideParts ? (Object.keys(SIDE_PARTS) as Array<keyof typeof SIDE_PARTS>) : [];
  zip.file('[Content_Types].xml',
    `${XML_DECL}<Types xmlns="${CT_NS}">`
    + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
    + '<Default Extension="xml" ContentType="application/xml"/>'
    + `<Override PartName="/${layout.document}" ContentType="${WML_CT}document.main+xml"/>`
    + kinds.map((kind) => `<Override PartName="/${layout[kind]}" ContentType="${SIDE_PARTS[kind].contentType}"/>`).join('')
    + '</Types>');
  zip.file('_rels/.rels',
    `${XML_DECL}<Relationships xmlns="${PKG_REL}">`
    + `<Relationship Id="rId1" Type="${REL}/officeDocument" Target="${layout.document}"/></Relationships>`);
  zip.file(layout.document, `${XML_DECL}<w:document xmlns:w="${W_NS}" xmlns:r="${REL}"><w:body>${BODY}</w:body></w:document>`);
  zip.file(layout.documentRels,
    `${XML_DECL}<Relationships xmlns="${PKG_REL}">`
    + kinds.map((kind, i) => `<Relationship Id="rIdN${i + 1}" Type="${SIDE_PARTS[kind].type}" Target="${relativeTarget(layout.document, layout[kind])}"/>`).join('')
    + (options.extraRelationships ?? '')
    + '</Relationships>');
  for (const kind of kinds) zip.file(layout[kind], SIDE_PARTS[kind].xml);
  return zip.generateAsync({ type: 'nodebuffer' });
}

async function call(mgr: Mgr, name: string, args: Json): Promise<Json> {
  return await dispatchToolCall(mgr, name, args) as Json;
}

async function open(buffer: Buffer): Promise<{ mgr: Mgr; filePath: string; paraIds: string[]; tmpDir: string }> {
  const mgr = createTestSessionManager({ defaultAiAuthor: AI });
  const tmpDir = await createTrackedTempDir();
  const filePath = path.join(tmpDir, 'input.docx');
  await fs.writeFile(filePath, new Uint8Array(buffer));
  assertSuccess(await openDocument(mgr, { file_path: filePath }), 'open');
  const read = await call(mgr, 'read_file', { file_path: filePath });
  assertSuccess(read as { success: boolean }, 'read');
  return { mgr, filePath, paraIds: extractParaIdsFromToon(String(read.content)), tmpDir };
}

async function session(mgr: Mgr, filePath: string): Promise<DocxSession> {
  const s = await mgr.getSessionByFilePath(filePath);
  if (!s || s.provider !== 'docx') throw new Error('Expected DOCX session');
  return s;
}

/** Touched contexts the AI-revision validator receives while `run` executes. */
async function captureTouched(run: () => Promise<Json>): Promise<{ result: Json; touched: AiRevisionValidationTouchedContext[] }> {
  const spy = vi.spyOn(DocxDocument.prototype, 'validateAiRevisions');
  try {
    const result = await run();
    const touched = spy.mock.calls
      .map(([, context]) => context)
      .filter((context): context is AiRevisionValidationTouchedContext => context !== undefined)
      .map((context) => ({
        relationshipParts: [...(context.relationshipParts ?? [])],
        sideParts: [...(context.sideParts ?? [])],
      }));
    return { result, touched };
  } finally {
    spy.mockRestore();
  }
}

function lastManifestParts(s: DocxSession, tool: string): string[] {
  const entries = s.nonRevisionManifest.filter((entry) => entry.tool === tool);
  expect(entries.length, `expected a ${tool} manifest entry`).toBeGreaterThan(0);
  return [...entries[entries.length - 1]!.parts];
}

const commentTouched = (l: Layout) => ({ relationshipParts: [l.documentRels], sideParts: [l.comments, l.commentsExtended, l.people] });
const footnoteTouched = (l: Layout) => ({ relationshipParts: [l.documentRels], sideParts: [l.footnotes] });

/** The names the comment and footnote tools create in a main document's directory. */
function createdLayout(document: string, documentRels: string): Layout {
  const dir = path.posix.dirname(document);
  return {
    document,
    documentRels,
    comments: `${dir}/comments.xml`,
    commentsExtended: `${dir}/commentsExtended.xml`,
    people: `${dir}/people.xml`,
    footnotes: `${dir}/footnotes.xml`,
  };
}

const CASES: Array<{ name: string; layout: Layout; sideParts: boolean }> = [
  { name: 'relocated main document and side parts', layout: RELOCATED, sideParts: true },
  { name: 'relocated main document with side parts the tools create', layout: createdLayout(RELOCATED.document, RELOCATED.documentRels), sideParts: false },
  { name: 'conventional package with side parts', layout: CONVENTIONAL, sideParts: true },
  { name: 'conventional package with side parts the tools create', layout: CONVENTIONAL, sideParts: false },
];

describe('comment and footnote tools report the parts the package names', () => {
  registerCleanup();
  afterEach(() => { vi.restoreAllMocks(); });

  for (const c of CASES) {
    test(`add_comment (root and reply) and delete_comment: ${c.name}`, async () => {
      const { mgr, filePath, paraIds } = await open(await buildPackage(c.layout, { sideParts: c.sideParts }));
      const l = c.layout;

      const root = await captureTouched(() => call(mgr, 'add_comment', {
        file_path: filePath, target_paragraph_id: paraIds[0], anchor_text: 'bravo', author: 'Reviewer', text: 'Root note',
      }));
      assertSuccess(root.result as { success: boolean }, 'add_comment root');
      expect(root.touched.length).toBeGreaterThan(0);
      for (const touched of root.touched) expect(touched).toEqual(commentTouched(l));
      expect(lastManifestParts(await session(mgr, filePath), 'add_comment'))
        .toEqual([l.document, l.comments, l.commentsExtended, l.people, '[Content_Types].xml', l.documentRels]);

      const reply = await captureTouched(() => call(mgr, 'add_comment', {
        file_path: filePath, parent_comment_id: root.result.comment_id, author: 'Reviewer', text: 'A reply',
      }));
      assertSuccess(reply.result as { success: boolean }, 'add_comment reply');
      expect(reply.touched.length).toBeGreaterThan(0);
      for (const touched of reply.touched) expect(touched).toEqual(commentTouched(l));
      expect(lastManifestParts(await session(mgr, filePath), 'add_comment')).toEqual([l.comments, l.commentsExtended, l.people]);

      const removed = await captureTouched(() => call(mgr, 'delete_comment', { file_path: filePath, comment_id: root.result.comment_id }));
      assertSuccess(removed.result as { success: boolean }, 'delete_comment');
      expect(removed.touched.length).toBeGreaterThan(0);
      for (const touched of removed.touched) expect(touched).toEqual(commentTouched(l));
      expect(lastManifestParts(await session(mgr, filePath), 'delete_comment')).toEqual([l.document, l.comments, l.commentsExtended]);

      // The saved package keeps the layout it was opened with.
      const outPath = path.join(path.dirname(filePath), 'out.docx');
      const saved = await call(mgr, 'save', { file_path: filePath, save_to_local_path: outPath, save_format: 'tracked' });
      assertSuccess(saved as { success: boolean }, 'save');
      const out = await JSZip.loadAsync(await fs.readFile(outPath));
      expect(out.file(l.document)).not.toBeNull();
      expect(out.file(l.comments)).not.toBeNull();
      if (l.document !== CONVENTIONAL.document) expect(out.file(CONVENTIONAL.document)).toBeNull();
      const reported = (saved.non_revision_changes as Array<{ parts: string[] }>).flatMap((entry) => entry.parts);
      expect(reported).toContain(l.comments);
    });

    test(`add_footnote, update_footnote and delete_footnote: ${c.name}`, async () => {
      const { mgr, filePath, paraIds } = await open(await buildPackage(c.layout, { sideParts: c.sideParts }));
      const l = c.layout;

      const added = await captureTouched(() => call(mgr, 'add_footnote', {
        file_path: filePath, target_paragraph_id: paraIds[0], after_text: 'bravo', text: 'A footnote',
      }));
      assertSuccess(added.result as { success: boolean }, 'add_footnote');
      expect(added.touched.length).toBeGreaterThan(0);
      for (const touched of added.touched) expect(touched).toEqual(footnoteTouched(l));
      expect(lastManifestParts(await session(mgr, filePath), 'add_footnote')).toEqual([l.footnotes, '[Content_Types].xml', l.documentRels]);

      const updated = await captureTouched(() => call(mgr, 'update_footnote', {
        file_path: filePath, note_id: added.result.note_id, new_text: 'A revised footnote',
      }));
      assertSuccess(updated.result as { success: boolean }, 'update_footnote');
      expect(updated.touched.length).toBeGreaterThan(0);
      for (const touched of updated.touched) expect(touched).toEqual(footnoteTouched(l));

      const removed = await captureTouched(() => call(mgr, 'delete_footnote', { file_path: filePath, note_id: added.result.note_id }));
      assertSuccess(removed.result as { success: boolean }, 'delete_footnote');
      expect(removed.touched.length).toBeGreaterThan(0);
      for (const touched of removed.touched) expect(touched).toEqual(footnoteTouched(l));

      // The save report counts the AI revisions in the relocated parts too.
      const outPath = path.join(path.dirname(filePath), 'out.docx');
      const saved = await call(mgr, 'save', { file_path: filePath, save_to_local_path: outPath, save_format: 'tracked' });
      assertSuccess(saved as { success: boolean }, 'save');
      expect(saved.revisions?.count).toBeGreaterThan(0);
      expect(saved.tracked_changes_stats?.insertions).toBeGreaterThan(0);
      const out = await JSZip.loadAsync(await fs.readFile(outPath));
      expect(out.file(l.footnotes)).not.toBeNull();
    });
  }

  for (const layout of [RELOCATED, CONVENTIONAL]) {
    test(`the preflight checks the real relationships part (${layout.document})`, async () => {
      // A relationship whose target is missing is a pre-existing finding in
      // the part the edit touches: the preflight reports it as a warning.
      // Pointed at a relationships part that does not exist, the preflight
      // skipped the real one and reported nothing.
      const dangling = `<Relationship Id="rIdX" Type="http://example.com/relationships/custom" Target="missing-part.xml"/>`;
      const { mgr, filePath, paraIds } = await open(await buildPackage(layout, { sideParts: true, extraRelationships: dangling }));
      const added = await call(mgr, 'add_comment', {
        file_path: filePath, target_paragraph_id: paraIds[0], anchor_text: 'bravo', author: 'Reviewer', text: 'Root note',
      });
      assertSuccess(added as { success: boolean }, 'add_comment');
      expect(added.warnings).toEqual(expect.arrayContaining([
        expect.stringMatching(new RegExp(`^RELATIONSHIP_TARGET_MISSING: .*\\(${layout.documentRels.replace(/[.]/g, '\\.')}\\)$`)),
      ]));
    });
  }

  test('delete_footnote reports NOTE_NOT_FOUND when a relocated package has no footnotes part', async () => {
    const { mgr, filePath } = await open(await buildPackage(RELOCATED, { sideParts: false }));
    const removed = await call(mgr, 'delete_footnote', { file_path: filePath, note_id: 1 });
    expect(removed.success).toBe(false);
    expect(removed.error.code).toBe('NOTE_NOT_FOUND');
  });

  test('set_header_footer names the relocated main document and the footer it rewrites', async () => {
    const { mgr, filePath } = await open(await buildPackage(RELOCATED, { sideParts: false }));
    const first = await call(mgr, 'set_header_footer', {
      file_path: filePath, kind: 'footer', section_index: 0, paragraphs: [{ alignment: 'center', text: 'First' }],
    });
    assertSuccess(first as { success: boolean }, 'set_header_footer');
    expect(first.part_name).toMatch(/^word2\//);
    const second = await call(mgr, 'set_header_footer', {
      file_path: filePath, kind: 'footer', section_index: 0, paragraphs: [{ alignment: 'center', text: 'Second' }],
    });
    assertSuccess(second as { success: boolean }, 'set_header_footer rewrite');
    const s = await session(mgr, filePath);
    const entries = s.nonRevisionManifest.filter((entry) => entry.tool === 'set_header_footer');
    expect(entries).toHaveLength(2);
    expect(entries[0]!.parts).toEqual([RELOCATED.document, first.part_name, RELOCATED.documentRels, '[Content_Types].xml']);
    expect(entries[1]!.parts).toEqual([RELOCATED.document, first.part_name]);
    expect(entries[1]!.description).toContain(`rewrote ${first.part_name};`);
  });
});

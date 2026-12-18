import fs from 'node:fs/promises';
import path from 'node:path';
import JSZip from 'jszip';
import { afterEach, describe, expect, vi, test } from 'vitest';
import { DocxDocument, type AiRevisionValidationTouchedContext } from '@usejunior/docx-core';
import { dispatchToolCall } from '../server.js';
import { openDocument } from './open_document.js';
import { type DocxSession } from '../session/manager.js';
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

function lastManifestDescription(s: DocxSession, tool: string): string {
  const entries = s.nonRevisionManifest.filter((entry) => entry.tool === tool);
  return entries[entries.length - 1]!.description;
}

const base = (part: string) => part.slice(part.lastIndexOf('/') + 1);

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
    // @conformance ECMA-376 edition 5, Part 1 § 11.3.10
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
      expect(lastManifestDescription(await session(mgr, filePath), 'add_comment'))
        .toContain(`comment side parts (${base(l.comments)}, ${base(l.people)}), and w:commentRangeStart/End milestones written to ${l.document} as`);

      const reply = await captureTouched(() => call(mgr, 'add_comment', {
        file_path: filePath, parent_comment_id: root.result.comment_id, author: 'Reviewer', text: 'A reply',
      }));
      assertSuccess(reply.result as { success: boolean }, 'add_comment reply');
      expect(reply.touched.length).toBeGreaterThan(0);
      for (const touched of reply.touched) expect(touched).toEqual(commentTouched(l));
      expect(lastManifestParts(await session(mgr, filePath), 'add_comment')).toEqual([l.comments, l.commentsExtended, l.people]);
      expect(lastManifestDescription(await session(mgr, filePath), 'add_comment'))
        .toContain(`side-story parts (${base(l.comments)}, ${base(l.commentsExtended)}, ${base(l.people)}).`);

      const removed = await captureTouched(() => call(mgr, 'delete_comment', { file_path: filePath, comment_id: root.result.comment_id }));
      assertSuccess(removed.result as { success: boolean }, 'delete_comment');
      expect(removed.touched.length).toBeGreaterThan(0);
      for (const touched of removed.touched) expect(touched).toEqual(commentTouched(l));
      expect(lastManifestParts(await session(mgr, filePath), 'delete_comment')).toEqual([l.document, l.comments, l.commentsExtended]);
      expect(lastManifestDescription(await session(mgr, filePath), 'delete_comment'))
        .toContain(`comment side parts (${base(l.comments)}, ${base(l.commentsExtended)}); their w:commentRangeStart/End milestones were removed from ${l.document} as`);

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

    // @conformance ECMA-376 edition 5, Part 1 § 11.3.10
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
    // @conformance ECMA-376 edition 5, Part 1 § 11.3.10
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
      const warnings = (added.warnings ?? []) as string[];
      expect(warnings.some((w) => w.startsWith('RELATIONSHIP_TARGET_MISSING: ') && w.endsWith(`(${layout.documentRels})`)),
        `expected a RELATIONSHIP_TARGET_MISSING warning naming ${layout.documentRels}; got ${JSON.stringify(warnings)}`).toBe(true);
    });
  }

  // @conformance ECMA-376 edition 5, Part 1 § 11.3.10
  test('delete_footnote reports NOTE_NOT_FOUND when a relocated package has no footnotes part', async () => {
    const { mgr, filePath } = await open(await buildPackage(RELOCATED, { sideParts: false }));
    const removed = await call(mgr, 'delete_footnote', { file_path: filePath, note_id: 1 });
    expect(removed.success).toBe(false);
    expect(removed.error.code).toBe('NOTE_NOT_FOUND');
  });

  // @conformance ECMA-376 edition 5, Part 1 § 11.3.10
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
    const even = await call(mgr, 'set_header_footer', {
      file_path: filePath, kind: 'header', section_index: 0, type: 'even', paragraphs: [{ alignment: 'center', text: 'Even' }],
    });
    assertSuccess(even as { success: boolean }, 'set_header_footer even');
    expect(even.warnings).toEqual(expect.arrayContaining([expect.stringContaining('w:evenAndOddHeaders is on in word2/settings.xml,')]));
  });

  /** A package with `files` as given, the main document related from `_rels/.rels` and declared by override. */
  async function buildStoryPackage(main: string, body: string, files: Record<string, { xml: string; contentType?: string }>, relationships = ''): Promise<Buffer> {
    const zip = new JSZip();
    zip.file('[Content_Types].xml',
      `${XML_DECL}<Types xmlns="${CT_NS}">`
      + '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
      + '<Default Extension="xml" ContentType="application/xml"/>'
      + `<Override PartName="/${main}" ContentType="${WML_CT}document.main+xml"/>`
      + Object.entries(files).filter(([, f]) => f.contentType).map(([name, f]) => `<Override PartName="/${name}" ContentType="${f.contentType}"/>`).join('')
      + '</Types>');
    zip.file('_rels/.rels', `${XML_DECL}<Relationships xmlns="${PKG_REL}"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="${main}"/></Relationships>`);
    zip.file(main, `${XML_DECL}<w:document xmlns:w="${W_NS}" xmlns:r="${REL}"><w:body>${body}</w:body></w:document>`);
    const dir = path.posix.dirname(main);
    zip.file(`${dir === '.' ? '' : `${dir}/`}_rels/${path.posix.basename(main)}.rels`, `${XML_DECL}<Relationships xmlns="${PKG_REL}">${relationships}</Relationships>`);
    for (const [name, f] of Object.entries(files)) zip.file(name, f.xml);
    return zip.generateAsync({ type: 'nodebuffer' });
  }

  const aiIns = (id: number, text: string) => `<w:ins w:id="${id}" w:author="${AI}" w:date="2026-01-01T00:00:00Z"><w:r><w:t>${text}</w:t></w:r></w:ins>`;

  async function savedRevisions(buffer: Buffer): Promise<Json> {
    const { mgr, filePath } = await open(buffer);
    const outPath = path.join(path.dirname(filePath), 'out.docx');
    const saved = await call(mgr, 'save', { file_path: filePath, save_to_local_path: outPath, save_format: 'tracked' });
    assertSuccess(saved as { success: boolean }, 'save');
    return saved;
  }

  // @conformance ECMA-376 edition 5, Part 1 § 11.3.10
  test('save counts AI revisions in a selected header outside the main document directory', async () => {
    const saved = await savedRevisions(await buildStoryPackage(
      'stories/main.xml',
      `<w:p>${aiIns(902, 'Body insertion')}</w:p><w:sectPr><w:headerReference w:type="default" r:id="rIdH"/></w:sectPr>`,
      { 'outside/header.dat': { xml: `${XML_DECL}<w:hdr xmlns:w="${W_NS}"><w:p>${aiIns(903, 'Header insertion')}</w:p></w:hdr>`, contentType: `${WML_CT}header+xml` } },
      `<Relationship Id="rIdH" Type="${REL}/header" Target="../outside/header.dat"/>`,
    ));
    expect(saved.revisions).toEqual({ count: 2, author: AI, ids: [902, 903] });
    expect(saved.tracked_changes_stats).toEqual({ insertions: 2, deletions: 0, modifications: 0 });
  });

  // @conformance ECMA-376 edition 5, Part 1 § 11.3.10
  test('save does not count markup in unrelated parts when the main document is at the package root', async () => {
    const saved = await savedRevisions(await buildStoryPackage(
      'main.xml',
      `<w:p>${aiIns(902, 'Body insertion')}</w:p><w:sectPr/>`,
      { 'customXml/item1.xml': { xml: `${XML_DECL}<root xmlns:w="${W_NS}"><w:p>${aiIns(901, 'Not a story')}</w:p></root>` } },
    ));
    expect(saved.revisions).toEqual({ count: 1, author: AI, ids: [902] });
    expect(saved.tracked_changes_stats).toEqual({ insertions: 1, deletions: 0, modifications: 0 });
  });
  /** Selectively accept the body revision 902, then try a clean save. */
  async function cleanSaveAfterSelectiveAccept(buffer: Buffer): Promise<{ blocked: Json; mgr: Mgr; filePath: string; outPath: string }> {
    const { mgr, filePath, tmpDir } = await open(buffer);
    const accepted = await call(mgr, 'accept_ai_edits', { file_path: filePath, revision_ids: [902] });
    assertSuccess(accepted as { success: boolean }, 'accept_ai_edits');
    const outPath = path.join(tmpDir, 'clean.docx');
    const blocked = await call(mgr, 'save', { file_path: filePath, save_to_local_path: outPath, save_format: 'clean' });
    return { blocked, mgr, filePath, outPath };
  }

  // @conformance ECMA-376 edition 5, Part 1 § 11.3.10
  test('the clean-save discard guard sees an AI revision left in a selected header outside word/', async () => {
    const { blocked, mgr, filePath, outPath } = await cleanSaveAfterSelectiveAccept(await buildStoryPackage(
      'word/document.xml',
      `<w:p>${aiIns(902, 'Body insertion')}</w:p><w:sectPr><w:headerReference w:type="default" r:id="rIdH"/></w:sectPr>`,
      { 'outside/header.dat': { xml: `${XML_DECL}<w:hdr xmlns:w="${W_NS}"><w:p>${aiIns(901, 'Header insertion')}</w:p></w:hdr>`, contentType: `${WML_CT}header+xml` } },
      `<Relationship Id="rIdH" Type="${REL}/header" Target="../outside/header.dat"/>`,
    ));
    expect(blocked.success).toBe(false);
    expect(blocked.error.code).toBe('SELECTIVE_REVISIONS_WOULD_BE_DISCARDED');
    expect(blocked.preserved_revisions).toEqual({ count: 1, author: AI, ids: [901] });
    const acknowledged = await call(mgr, 'save', {
      file_path: filePath, save_to_local_path: outPath, save_format: 'clean', allow_discard_preserved_revisions: true,
    });
    assertSuccess(acknowledged as { success: boolean }, 'acknowledged clean save');
    const header = await (await JSZip.loadAsync(await fs.readFile(outPath))).file('outside/header.dat')!.async('string');
    expect(header).not.toContain('w:id="901"');
  });

  // @conformance ECMA-376 edition 5, Part 1 § 11.3.10
  test('the clean-save discard guard ignores markup in a part beside a relocated main document that no story selects', async () => {
    const { blocked, outPath } = await cleanSaveAfterSelectiveAccept(await buildStoryPackage(
      'stories/main.xml',
      `<w:p>${aiIns(902, 'Body insertion')}</w:p><w:sectPr/>`,
      { 'stories/customXml/item1.xml': { xml: `${XML_DECL}<root xmlns:w="${W_NS}"><w:p>${aiIns(901, 'Not a story')}</w:p></root>` } },
    ));
    assertSuccess(blocked as { success: boolean }, 'clean save');
    // A clean export leaves the unrelated part as it was.
    const item = await (await JSZip.loadAsync(await fs.readFile(outPath))).file('stories/customXml/item1.xml')!.async('string');
    expect(item).toContain('w:id="901"');
  });
});

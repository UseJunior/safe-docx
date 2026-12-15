import { mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { describe, expect } from 'vitest';
import { parseXml, serializeXml } from '@usejunior/docx-core';
import { testAllure } from '../../../docx-core/src/testing/allure-test.js';
import { runCli } from '../cli-run.js';
import { notesSummary, runCreateCommand } from './cli-create.js';
import { createDocumentFromMarkdoc, notesCheck, type CreationCertificate } from './create.js';
import type { CreationLowering } from './lower.js';
import { projectSourceText } from './oracle.js';
import { pullCreationEdits } from './pull.js';
import { readCreatedDocx } from './readback.js';
import { bareReferenceRenderCopy } from './render-copy.js';

const TEST_FEATURE = 'add-markdoc-create-notes-to-draft';
const test = testAllure.epic('DOCX Markdoc').withLabels({
  feature: TEST_FEATURE,
  story: 'Issue 1708 notes to draft in created documents',
  severity: 'critical',
});
const conforming = test
  .conformance({ spec: 'ECMA-376', edition: 5, part: 1, section: '17.13.4.4' })
  .conformance({ spec: 'ECMA-376', edition: 5, part: 1, section: '17.13.4.3' })
  .conformance({ spec: 'ECMA-376', edition: 5, part: 1, section: '17.13.4.5' });

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

const EXTERNAL = 'Confirm the delivery period.';
const INTERNAL = 'Market range is 30 to 60 days.';

/** The issue's repro, optionally with frontmatter lines. */
function repro(frontmatter: string[] = []): string {
  return [
    ...(frontmatter.length ? ['---', ...frontmatter, '---', ''] : []),
    '# Sample Services Agreement',
    '',
    'The Provider will deliver the {% ntd id="term" %}Services within 30 days{% /ntd %}.',
    '',
    '{% rationale for="term" visibility="external-facing" %}',
    EXTERNAL,
    '{% /rationale %}',
    '',
    '{% rationale for="term" visibility="internal" %}',
    INTERNAL,
    '{% /rationale %}',
    '',
  ].join('\n');
}

/** Every part of a package as text. */
async function parts(docx: Buffer): Promise<Map<string, string>> {
  const zip = await JSZip.loadAsync(docx);
  const out = new Map<string, string>();
  for (const name of Object.keys(zip.files)) if (!zip.files[name]!.dir) out.set(name, await zip.files[name]!.async('string'));
  return out;
}

/** Parts whose text content (read through the DOM) or raw bytes hold `needle`. */
async function partsHolding(docx: Buffer, needle: string): Promise<string[]> {
  const found: string[] = [];
  for (const [name, xml] of await parts(docx)) {
    let text = '';
    if (xml.trimStart().startsWith('<')) {
      try {
        text = parseXml(xml).documentElement?.textContent ?? '';
      } catch {
        text = '';
      }
    }
    if (xml.includes(needle) || text.includes(needle)) found.push(name);
  }
  return found.sort();
}

type CommentView = { text: string; body: string };

/** Each comment's body, and the body text between its range start and end, read through the DOM. */
async function comments(docx: Buffer): Promise<CommentView[]> {
  const files = await parts(docx);
  const commentsXml = files.get('word/comments.xml');
  if (!commentsXml) return [];
  const document = parseXml(files.get('word/document.xml')!);
  const bodies = Array.from(parseXml(commentsXml).getElementsByTagNameNS(W, 'comment'));
  return bodies.map((comment) => {
    const id = comment.getAttribute('w:id');
    let inside = false;
    let text = '';
    for (const node of Array.from(document.getElementsByTagNameNS(W, '*'))) {
      if (node.localName === 'commentRangeStart' && node.getAttribute('w:id') === id) inside = true;
      else if (node.localName === 'commentRangeEnd' && node.getAttribute('w:id') === id) inside = false;
      else if (inside && node.localName === 't') text += node.textContent ?? '';
    }
    return { text, body: comment.textContent ?? '' };
  });
}

/** Every real footnote (not the separators): its runs as text with bold/italic flags, after the space that follows the number mark. */
async function footnotes(docx: Buffer): Promise<Array<Array<{ text: string; b?: true; i?: true }>>> {
  const xml = (await parts(docx)).get('word/footnotes.xml');
  if (!xml) return [];
  return Array.from(parseXml(xml).getElementsByTagNameNS(W, 'footnote'))
    .filter((note) => Number(note.getAttribute('w:id')) > 0)
    .map((note) => Array.from(note.getElementsByTagNameNS(W, 'r')).flatMap((run) => {
      const text = Array.from(run.getElementsByTagNameNS(W, 't')).map((t) => t.textContent ?? '').join('');
      if (!text) return [];
      const rPr = run.getElementsByTagNameNS(W, 'rPr').item(0);
      return [{ text, ...(rPr?.getElementsByTagNameNS(W, 'b').length ? { b: true as const } : {}), ...(rPr?.getElementsByTagNameNS(W, 'i').length ? { i: true as const } : {}) }];
    }))
    .map((runs) => (runs[0]?.text === ' ' && !runs[0].b && !runs[0].i ? runs.slice(1) : runs));
}

/**
 * The paragraph whose text starts with `start`, read through the DOM as one token per marker and text node in
 * document order: comment range edges and references, footnote references, field characters, field codes and text.
 */
async function paragraphTokens(docx: Buffer, start: string): Promise<string[]> {
  const document = parseXml((await parts(docx)).get('word/document.xml')!);
  const paragraph = Array.from(document.getElementsByTagNameNS(W, 'p'))
    .find((candidate) => Array.from(candidate.getElementsByTagNameNS(W, 't')).map((t) => t.textContent ?? '').join('').startsWith(start));
  if (!paragraph) return [];
  return Array.from(paragraph.getElementsByTagNameNS(W, '*')).flatMap((node) => {
    switch (node.localName) {
      case 'commentRangeStart': return [`commentStart:${node.getAttribute('w:id')}`];
      case 'commentRangeEnd': return [`commentEnd:${node.getAttribute('w:id')}`];
      case 'commentReference': return [`commentReference:${node.getAttribute('w:id')}`];
      case 'footnoteReference': return ['footnoteReference'];
      case 'fldChar': return [`fld:${node.getAttribute('w:fldCharType')}`];
      case 'instrText': return [`instr:${(node.textContent ?? '').trim()}`];
      case 't': return [`t:${node.textContent ?? ''}`];
      default: return [];
    }
  });
}

async function failure(promise: Promise<unknown>): Promise<{ code?: string; message: string; details?: unknown } | undefined> {
  return promise.then(() => undefined, (error: { code?: string; message: string; details?: unknown }) => error);
}

async function scratch(): Promise<string> {
  return realpath(await mkdtemp(path.join(os.tmpdir(), 'ntd-')));
}

describe('Traceability: notes to draft in created documents', () => {
  conforming.openspec('[SDX-MDOC-NTD-01] comments mode puts one comment over exactly the anchor and no internal text in the package')(
    'Scenario: comments mode puts one comment over exactly the anchor and no internal text in the package',
    async () => {
      const created = await createDocumentFromMarkdoc(repro());
      expect(created.certificate.passed).toBe(true);
      expect(await comments(created.docx)).toEqual([{ text: 'Services within 30 days', body: EXTERNAL }]);
      expect(created.readback.paragraphs).toContain('The Provider will deliver the Services within 30 days.');
      expect(created.readback.comments).toMatchObject([{ text: 'Services within 30 days', body: [EXTERNAL], referenced: true }]);
      expect(await partsHolding(created.docx, INTERNAL)).toEqual([]);
      const notes = created.certificate.checks.notes!;
      expect(notes).toMatchObject({
        passed: true,
        mode: 'comments',
        internalIncluded: false,
        anchors: 1,
        notes: { external: 1, internal: 1, rendered: 1, dropped: 1 },
        placed: { expected: 1, actual: 1, mismatches: [], negativeControlDetected: true },
        leak: { checkedTexts: 1, shownTexts: 0, fullyShownNotes: 0, leakedParts: [], negativeControlDetected: true },
      });
      // The certificate never records note text.
      expect(JSON.stringify(created.certificate)).not.toContain(INTERNAL);
      expect(JSON.stringify(created.certificate)).not.toContain(EXTERNAL);
      // Byte-deterministic.
      expect(created.certificate.checks.determinism.passed).toBe(true);
    },
  );

  test.openspec('[SDX-MDOC-NTD-02] footnotes mode puts one lead-in footnote after the anchor and drops internal notes')(
    'Scenario: footnotes mode puts one lead-in footnote after the anchor and drops internal notes',
    async () => {
      const created = await createDocumentFromMarkdoc(repro(), { notes: { mode: 'footnotes' } });
      expect(created.certificate.passed).toBe(true);
      expect(await comments(created.docx)).toEqual([]);
      expect(await footnotes(created.docx)).toEqual([[{ text: 'Note to Draft:', b: true }, { text: ` ${EXTERNAL}` }]]);
      expect(created.readback.footnoteReferences).toEqual([{ paragraph: 1, offset: 'The Provider will deliver the Services within 30 days'.length }]);
      expect(await partsHolding(created.docx, INTERNAL)).toEqual([]);
      const { checks } = created.certificate;
      expect(checks.footnotes.passed).toBe(true);
      expect(checks.roundTrip.footnotes?.notes).toEqual({ expected: 1, actual: 1 });
      expect(checks.notes).toMatchObject({ passed: true, mode: 'footnotes', notes: { rendered: 1, dropped: 1 }, leak: { leakedParts: [], negativeControlDetected: true } });

      const italic = await createDocumentFromMarkdoc(repro(), { notes: { mode: 'footnotes' }, profile: { noteLeadIn: 'Drafting Note:', noteLeadInStyle: 'italic' } });
      expect(await footnotes(italic.docx)).toEqual([[{ text: 'Drafting Note:', i: true }, { text: ` ${EXTERNAL}` }]]);
      const both = await createDocumentFromMarkdoc(repro(), { notes: { mode: 'footnotes' }, profile: { noteLeadInStyle: 'bold-italic' } });
      expect(await footnotes(both.docx)).toEqual([[{ text: 'Note to Draft:', b: true, i: true }, { text: ` ${EXTERNAL}` }]]);
      const bare = await createDocumentFromMarkdoc(repro(), { notes: { mode: 'footnotes' }, profile: { noteLeadIn: '' } });
      expect(await footnotes(bare.docx)).toEqual([[{ text: EXTERNAL }]]);
      expect(bare.certificate.passed).toBe(true);
      // Note footnotes sit among the source's own, in document order.
      const mixed = await createDocumentFromMarkdoc([
        'Intro{% fnref id="a" /%} and the {% ntd id="t" %}term{% /ntd %} end.',
        '',
        '{% footnote id="a" %}Author note.{% /footnote %}',
        '',
        '{% rationale for="t" visibility="external-facing" %}First.{% /rationale %}',
        '',
        '{% rationale for="t" visibility="external-facing" %}Second.{% /rationale %}',
        '',
      ].join('\n'), { notes: { mode: 'footnotes' } });
      expect(mixed.readback.footnotes.map((note) => note.join(''))).toEqual([' Author note.', ' Note to Draft: First.', ' Note to Draft: Second.']);
      expect(mixed.certificate.checks.notes?.passed).toBe(true);
      // Bad profile values fail.
      expect((await failure(createDocumentFromMarkdoc(repro(), { profile: { noteLeadInStyle: 'loud' } })))?.code).toBe('INVALID_CREATION_PROFILE');
      expect((await failure(createDocumentFromMarkdoc(repro(), { profile: { noteLeadIn: ' Note' } })))?.code).toBe('INVALID_CREATION_PROFILE');
      // A source footnote id that a note's footnote would take fails.
      expect((await failure(createDocumentFromMarkdoc([
        'A{% fnref id="ntd:t:1" /%} {% ntd id="t" %}b{% /ntd %}.',
        '',
        '{% footnote id="ntd:t:1" %}x{% /footnote %}',
        '',
        '{% rationale for="t" visibility="external-facing" %}y{% /rationale %}',
        '',
      ].join('\n'), { notes: { mode: 'footnotes' } })))?.code).toBe('DUPLICATE_FOOTNOTE_ID');
    },
  );

  test.openspec('[SDX-MDOC-NTD-03] none mode strips every note and keeps the anchor text')(
    'Scenario: none mode strips every note and keeps the anchor text',
    async () => {
      const created = await createDocumentFromMarkdoc(repro(), { notes: { mode: 'none' } });
      expect(created.certificate.passed).toBe(true);
      expect(await comments(created.docx)).toEqual([]);
      expect(await footnotes(created.docx)).toEqual([]);
      expect(created.readback.paragraphs).toContain('The Provider will deliver the Services within 30 days.');
      expect(await partsHolding(created.docx, INTERNAL)).toEqual([]);
      expect(await partsHolding(created.docx, EXTERNAL)).toEqual([]);
      expect(created.certificate.checks.notes).toMatchObject({ passed: true, mode: 'none', notes: { rendered: 0, dropped: 2 }, leak: { checkedTexts: 2, leakedParts: [] } });
      // Without notes the source builds the same bytes as with no notes vocabulary at all.
      const plain = await createDocumentFromMarkdoc('# Sample Services Agreement\n\nThe Provider will deliver the Services within 30 days.\n');
      expect(Buffer.compare(created.docx, plain.docx)).toBe(0);
      expect(plain.certificate.checks.notes).toBeUndefined();
    },
  );

  test.openspec('[SDX-MDOC-NTD-04] the option overrides the frontmatter and comments is the default')(
    'Scenario: the option overrides the frontmatter and comments is the default',
    async () => {
      const fromFrontmatter = await createDocumentFromMarkdoc(repro(['notes: footnotes']));
      expect(fromFrontmatter.certificate.checks.notes?.mode).toBe('footnotes');
      expect(fromFrontmatter.lowering.notes.settings.mode).toBe('footnotes');
      const byDefault = await createDocumentFromMarkdoc(repro());
      expect(byDefault.certificate.checks.notes?.mode).toBe('comments');
      for (const source of [repro(['notes: footnotes']), repro()]) {
        const overridden = await createDocumentFromMarkdoc(source, { notes: { mode: 'none' } });
        expect(overridden.certificate.checks.notes?.mode).toBe('none');
        expect(await comments(overridden.docx)).toEqual([]);
        expect(await footnotes(overridden.docx)).toEqual([]);
      }
      expect((await failure(createDocumentFromMarkdoc(repro(['notes: margin']))))?.code).toBe('UNSUPPORTED_CREATION_FRONTMATTER');
      expect((await failure(createDocumentFromMarkdoc(repro(), { notes: { mode: 'margin' as 'none' } })))?.code).toBe('INVALID_NOTES_MODE');
      // The source oracle reads the same mode.
      expect(projectSourceText(repro(['notes: footnotes'])).footnotes).toEqual([{ id: 'ntd:term:1', paragraphs: [`Note to Draft: ${EXTERNAL}`] }]);
      expect(projectSourceText(repro(['notes: footnotes']), { notes: { mode: 'comments' } }).footnotes).toBeUndefined();

      const dir = await scratch();
      try {
        const source = path.join(dir, 'draft.mdoc');
        await writeFile(source, repro(['notes: footnotes']));
        const cliRun = await runCreateCommand([source, path.join(dir, 'out'), '--no-pdf', '--notes', 'comments']);
        expect(cliRun.created.certificate.checks.notes?.mode).toBe('comments');
        expect(cliRun.summary).toContain('notes ok (comments: 1 anchor, 1 rendered as comments, 1 dropped; negative controls ok)');
        expect((await failure(runCreateCommand([source, path.join(dir, 'out2'), '--no-pdf', '--notes', 'margin'])))?.code).toBe('CLI_USAGE');
        expect((await failure(runCreateCommand([source, path.join(dir, 'out2'), '--no-pdf', '--notes', 'none', '--notes', 'none'])))?.code).toBe('CLI_USAGE');
        // validate --create lints in the mode asked for.
        let stdout = '';
        expect(await runCli(['validate', '--create', source, '--notes', 'none'], { stdout: (text) => { stdout += text; }, stderr: () => undefined })).toBe(0);
        expect(JSON.parse(stdout)).toMatchObject({ valid: true });
        expect(await runCli(['validate', '--create', source, '--notes', 'margin'], { stdout: () => undefined, stderr: () => undefined })).toBe(1);
        expect(await runCli(['validate', source, '--notes', 'none'], { stdout: () => undefined, stderr: () => undefined })).toBe(1);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  );

  conforming.openspec('[SDX-MDOC-NTD-05] internal notes need the opt-in, only in comments mode, and are announced in the output names')(
    'Scenario: internal notes need the opt-in, only in comments mode, and are announced in the output names',
    async () => {
      const created = await createDocumentFromMarkdoc(repro(), { notes: { dangerouslyIncludeInternalComments: true } });
      expect(created.certificate.passed).toBe(true);
      expect(await comments(created.docx)).toEqual([
        { text: 'Services within 30 days', body: EXTERNAL },
        { text: 'Services within 30 days', body: INTERNAL },
      ]);
      expect(created.certificate.checks.notes).toMatchObject({ internalIncluded: true, notes: { rendered: 2, dropped: 0 }, leak: { checkedTexts: 0, negativeControlDetected: 'not applicable' } });
      for (const notes of [{ mode: 'footnotes' as const, dangerouslyIncludeInternalComments: true }, { mode: 'none' as const, dangerouslyIncludeInternalComments: true }]) {
        expect((await failure(createDocumentFromMarkdoc(repro(), { notes })))?.code).toBe('INVALID_NOTES_MODE');
      }
      expect((await failure(createDocumentFromMarkdoc(repro(['notes: footnotes']), { notes: { dangerouslyIncludeInternalComments: true } })))?.code).toBe('INVALID_NOTES_MODE');

      const dir = await scratch();
      try {
        const source = path.join(dir, 'draft.mdoc');
        await writeFile(source, repro());
        const out = path.join(dir, 'out');
        const run = await runCreateCommand([source, out, '--no-pdf', '--dangerously-include-internal-comments']);
        expect(path.basename(run.outputs.docx)).toBe('draft - INTERNAL COMMENTS INCLUDED.docx');
        expect((await readdir(out)).sort()).toEqual([
          'draft - INTERNAL COMMENTS INCLUDED.docx',
          'draft - INTERNAL COMMENTS INCLUDED.txt',
          'draft - INTERNAL COMMENTS INCLUDED.verification.json',
        ]);
        expect(run.summary).toContain('WARNING: internal notes are included as comments');
        expect(await partsHolding(await readFile(run.outputs.docx), INTERNAL)).toEqual(['word/comments.xml']);
        expect((await failure(runCreateCommand([source, path.join(dir, 'out2'), '--no-pdf', '--notes', 'footnotes', '--dangerously-include-internal-comments'])))?.code).toBe('CLI_USAGE');
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  );

  test.openspec('[SDX-MDOC-NTD-06] malformed notes fail closed')(
    'Scenario: malformed notes fail closed',
    async () => {
      const note = (anchor = 'a', visibility = 'external-facing', extra = '') => `{% rationale for="${anchor}" visibility="${visibility}"${extra} %}Note.{% /rationale %}`;
      const cases: Array<[string, string, string]> = [
        ['dangling for', `Text {% ntd id="a" %}x{% /ntd %}.\n\n${note()}\n\n${note('b')}\n`, 'ORPHAN_RATIONALE'],
        ['duplicate id', `{% ntd id="a" %}x{% /ntd %} and {% ntd id="a" %}y{% /ntd %}.\n\n${note()}\n`, 'DUPLICATE_NTD_ID'],
        ['anchor without rationale', `Text {% ntd id="a" %}x{% /ntd %}.\n`, 'NTD_WITHOUT_RATIONALE'],
        ['missing visibility', `Text {% ntd id="a" %}x{% /ntd %}.\n\n{% rationale for="a" %}Note.{% /rationale %}\n`, 'INVALID_RATIONALE'],
        ['miscased visibility', `Text {% ntd id="a" %}x{% /ntd %}.\n\n${note('a', 'Internal')}\n`, 'INVALID_RATIONALE'],
        ['misspelt attribute', `Text {% ntd id="a" %}x{% /ntd %}.\n\n{% rationale for="a" visibilty="internal" visibility="internal" %}Note.{% /rationale %}\n`, 'INVALID_RATIONALE'],
        ['anchor in fill', `Text {% fill %}{% ntd id="a" %}x{% /ntd %}{% /fill %}.\n\n${note()}\n`, 'INVALID_NTD'],
        ['anchor in footnote', `Text{% fnref id="f" /%}.\n\n{% footnote id="f" %}See {% ntd id="a" %}x{% /ntd %}.{% /footnote %}\n\n${note()}\n`, 'INVALID_NTD'],
        ['anchor holding a footnote reference', `Text {% ntd id="a" %}see{% fnref id="f" /%}{% /ntd %}.\n\n{% footnote id="f" %}F.{% /footnote %}\n\n${note()}\n`, 'INVALID_NTD'],
        ['anchor without text', `Text {% ntd id="a" %} {% /ntd %}.\n\n${note()}\n`, 'INVALID_NTD'],
        ['rationale in a list item', `Text {% ntd id="a" %}x{% /ntd %}.\n\n- ${note()}\n`, 'INVALID_RATIONALE'],
        ['anchor with another attribute', `Text {% ntd id="a" precedent="x" %}x{% /ntd %}.\n\n${note()}\n`, 'INVALID_NTD'],
        ['anchor without id', `Text {% ntd %}x{% /ntd %}.\n\n${note()}\n`, 'INVALID_NTD'],
        ['rationale with a tag', `Text {% ntd id="a" %}x{% /ntd %}.\n\n{% rationale for="a" visibility="internal" %}See {% fill %}x{% /fill %}.{% /rationale %}\n`, 'INVALID_RATIONALE'],
        ['empty rationale', `Text {% ntd id="a" %}x{% /ntd %}.\n\n{% rationale for="a" visibility="internal" %}\n{% /rationale %}\n`, 'INVALID_RATIONALE'],
        ['numeric metadata', `Text {% ntd id="a" %}x{% /ntd %}.\n\n${note('a', 'internal', ' page=4')}\n`, 'INVALID_RATIONALE'],
        ['transposed attribute', `Text {% ntd id="a" %}x{% /ntd %}.\n\n${note('a', 'internal', ' fro="b"')}\n`, 'INVALID_RATIONALE'],
        // Markdoc keeps the last of duplicate attributes; parser diagnostics are read before any note is classified.
        ['duplicate visibility, internal first', `Text {% ntd id="a" %}x{% /ntd %}.\n\n{% rationale for="a" visibility="internal" visibility="external-facing" %}Secret.{% /rationale %}\n`, 'INVALID_CREATION_MARKDOC'],
        ['duplicate visibility, internal last', `Text {% ntd id="a" %}x{% /ntd %}.\n\n{% rationale for="a" visibility="external-facing" visibility="internal" %}Secret.{% /rationale %}\n`, 'INVALID_CREATION_MARKDOC'],
        ['duplicate for', `Text {% ntd id="a" %}x{% /ntd %} {% ntd id="b" %}y{% /ntd %}.\n\n{% rationale for="a" for="b" visibility="external-facing" %}Note.{% /rationale %}\n\n${note()}\n`, 'INVALID_CREATION_MARKDOC'],
        ['unclosed external rationale', `Text {% ntd id="a" %}x{% /ntd %}.\n\n${note()}\n\n{% rationale for="a" visibility="external-facing" %}\nUnclosed.\n`, 'INVALID_CREATION_MARKDOC'],
        ['unclosed internal rationale', `Text {% ntd id="a" %}x{% /ntd %}.\n\n${note()}\n\n{% rationale for="a" visibility="internal" %}\nSwallows.\n\nThe rest of the agreement.\n`, 'INVALID_CREATION_MARKDOC'],
      ];
      for (const [name, source, code] of cases) {
        for (const mode of ['comments', 'footnotes', 'none'] as const) {
          expect((await failure(createDocumentFromMarkdoc(source, { notes: { mode } })))?.code, `${name} (${mode})`).toBe(code);
        }
      }
      // A comment anchor in a heading that a text cross-reference shows is refused; footnotes and none build.
      const shownHeading = `## The {% ntd id="a" %}Anchor{% /ntd %} {% #scope %}\n\nSee {% xref to="scope" show="text" /%}.\n\n${note()}\n`;
      expect((await failure(createDocumentFromMarkdoc(shownHeading)))?.code).toBe('INVALID_NTD');
      for (const mode of ['footnotes', 'none'] as const) expect((await createDocumentFromMarkdoc(shownHeading, { notes: { mode } })).certificate.passed, mode).toBe(true);
      // A child list item of a shown parent is its own paragraph, without the parent's bookmark: it builds.
      const nestedChild = `1. Parent {% #scope %}\n   1. Child {% ntd id="a" %}Anchor{% /ntd %}.\n\nSee {% xref to="scope" show="text" /%}.\n\n${note()}\n`;
      expect((await createDocumentFromMarkdoc(nestedChild)).certificate.passed).toBe(true);

      // The command line refuses a duplicate visibility too, and writes nothing.
      const dir = await scratch();
      try {
        const source = path.join(dir, 'dup.mdoc');
        await writeFile(source, repro().replace('visibility="internal"', 'visibility="internal" visibility="external-facing"'));
        let stderr = '';
        expect(await runCli(['create', source, path.join(dir, 'out'), '--no-pdf'], { stdout: () => undefined, stderr: (text) => { stderr += text; } })).toBe(1);
        expect(stderr).toContain('INVALID_CREATION_MARKDOC');
        expect(stderr).not.toContain(INTERNAL);
        expect(await readdir(dir)).toEqual(['dup.mdoc']);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
      // Anchors with formatting, in a heading, a list item and a table cell, build.
      const rich = await createDocumentFromMarkdoc([
        '# Title {% ntd id="h" %}Heading Term{% /ntd %}',
        '',
        'Body with {% ntd id="f" %}**bold** *italic* {% u %}under{% /u %} {% smallcaps %}caps{% /smallcaps %}{% /ntd %} words.',
        '',
        '- Item with {% ntd id="l" %}a listed term{% /ntd %}.',
        '',
        '{% table %}',
        '* Cell',
        '---',
        '* {% ntd id="c" %}Cell term{% /ntd %}',
        '{% /table %}',
        '',
        '{% rationale for="h" visibility="external-facing" %}On the heading.{% /rationale %}',
        '',
        '{% rationale for="f" visibility="external-facing" %}',
        'On the **formatted** words,',
        'over two lines.',
        '',
        'And a second paragraph.',
        '{% /rationale %}',
        '',
        '{% rationale for="l" visibility="external-facing" %}On the item.{% /rationale %}',
        '',
        '{% rationale for="c" visibility="external-facing" %}On the cell.{% /rationale %}',
        '',
      ].join('\n'));
      expect(rich.certificate.passed).toBe(true);
      expect(await comments(rich.docx)).toEqual([
        { text: 'Heading Term', body: 'On the heading.' },
        { text: 'bold italic under caps', body: 'On the formatted words, over two lines. And a second paragraph.' },
        { text: 'a listed term', body: 'On the item.' },
        { text: 'Cell term', body: 'On the cell.' },
      ]);
      const richFootnotes = await createDocumentFromMarkdoc([
        'Body with {% ntd id="f" %}words{% /ntd %}.',
        '',
        '{% rationale for="f" visibility="external-facing" %}',
        'First **bold** paragraph.',
        '',
        'Second paragraph.',
        '{% /rationale %}',
        '',
      ].join('\n'), { notes: { mode: 'footnotes' } });
      expect(richFootnotes.certificate.passed).toBe(true);
      expect(richFootnotes.readback.footnotes).toEqual([[' Note to Draft: First bold paragraph.', 'Second paragraph.']]);
    },
  );

  test.openspec('[SDX-MDOC-NTD-07] metadata attributes are kept but never rendered')(
    'Scenario: metadata attributes are kept but never rendered',
    async () => {
      const source = [
        'Deliver the {% ntd id="term" %}Services{% /ntd %}.',
        '',
        '{% rationale for="term" visibility="external-facing" precedent="Acme MSA s.4" %}Confirm.{% /rationale %}',
        '',
        '{% rationale for="term" visibility="internal" source="call notes" %}Push back.{% /rationale %}',
        '',
      ].join('\n');
      for (const mode of ['comments', 'footnotes', 'none'] as const) {
        const created = await createDocumentFromMarkdoc(source, { notes: { mode } });
        expect(created.certificate.passed, mode).toBe(true);
        expect(await partsHolding(created.docx, 'Acme MSA'), mode).toEqual([]);
        expect(await partsHolding(created.docx, 'call notes'), mode).toEqual([]);
        expect(await partsHolding(created.docx, 'Push back.'), mode).toEqual([]);
        expect(created.certificate.checks.notes?.notes.metadataAttributes, mode).toEqual(['precedent', 'source']);
        expect(created.lowering.notes.anchors).toEqual([{ id: 'term', text: 'Services', notes: [
          { visibility: 'external-facing', rendered: mode === 'none' ? null : mode === 'comments' ? 'comment' : 'footnote', metadata: ['precedent'] },
          { visibility: 'internal', rendered: null, metadata: ['source'] },
        ] }]);
      }
    },
  );

  test.openspec('[SDX-MDOC-NTD-08] a leak of internal text fails the build')(
    'Scenario: a leak of internal text fails the build',
    async () => {
      // A lowering bug that writes the internal note into the body.
      const intoBody = (lowering: CreationLowering): CreationLowering => {
        const spec = structuredClone(lowering.spec);
        spec.sections[0]!.blocks.push({ kind: 'paragraph', runs: [{ kind: 'text', text: 'Market range is 30 ' }, { kind: 'text', text: 'to 60 days.' }] });
        return { ...lowering, spec, projection: { ...lowering.projection, paragraphs: [...lowering.projection.paragraphs, INTERNAL], layouts: [...lowering.projection.layouts, null] } };
      };
      const body = await failure(createDocumentFromMarkdoc(repro(), { transformLowering: intoBody }));
      expect(body?.code).toBe('CREATION_VERIFICATION_FAILED');
      const bodyNotes = (body!.details as CreationCertificate).checks.notes!;
      expect(bodyNotes.passed).toBe(false);
      expect(bodyNotes.leak.leakedParts).toEqual(['word/document.xml']);
      expect(body!.message).not.toContain(INTERNAL);

      // A selection bug that turns the internal note into a second comment.
      const intoComment = (lowering: CreationLowering): CreationLowering => {
        const spec = structuredClone(lowering.spec);
        for (const block of spec.sections[0]!.blocks) {
          if (block.kind !== 'paragraph') continue;
          for (const run of block.runs) if (run.kind === 'commentRange' && run.notes) run.notes.push({ text: INTERNAL });
        }
        return { ...lowering, spec };
      };
      const comment = await failure(createDocumentFromMarkdoc(repro(), { transformLowering: intoComment }));
      expect(comment?.code).toBe('CREATION_VERIFICATION_FAILED');
      const commentNotes = (comment!.details as CreationCertificate).checks.notes!;
      expect(commentNotes.leak.leakedParts).toEqual(['word/comments.xml']);
      expect(commentNotes.placed.mismatches.length).toBeGreaterThan(0);
      // The diagnostics name the misplaced comment by number and never copy what was read back.
      expect(comment!.message).not.toContain(INTERNAL);
      expect(JSON.stringify(comment!.details)).not.toContain(INTERNAL);

      // The same leak with the expectation left alone, so the read-back and round-trip checks fail too, and a leak
      // into the note footnote: every diagnostic is withheld but the notes check's, so the note is not repeated.
      const bodyOnly = (lowering: CreationLowering): CreationLowering => {
        const spec = structuredClone(lowering.spec);
        spec.sections[0]!.blocks.push({ kind: 'paragraph', runs: [{ kind: 'text', text: INTERNAL }] });
        return { ...lowering, spec };
      };
      const swapFootnote = (lowering: CreationLowering): CreationLowering => ({ ...lowering, spec: JSON.parse(JSON.stringify(lowering.spec).replaceAll(EXTERNAL, INTERNAL)) });
      for (const [name, run] of [
        ['body', () => createDocumentFromMarkdoc(repro(), { transformLowering: bodyOnly })],
        ['footnote', () => createDocumentFromMarkdoc(repro(), { notes: { mode: 'footnotes' }, transformLowering: swapFootnote })],
      ] as const) {
        const leak = await failure(run());
        expect(leak?.code, name).toBe('CREATION_VERIFICATION_FAILED');
        expect(leak!.message, name).toContain('other diagnostics are withheld');
        expect(leak!.message, name).not.toContain(INTERNAL);
        expect(JSON.stringify(leak!.details), name).not.toContain(INTERNAL);
      }

      // A comment range moved to an identical span in another paragraph, its reference with it.
      const twice = [
        'Anchor text comes first.',
        '',
        'Then the {% ntd id="a" %}Anchor{% /ntd %} text.',
        '',
        '{% rationale for="a" visibility="external-facing" %}Public confirmation.{% /rationale %}',
        '',
      ].join('\n');
      expect((await createDocumentFromMarkdoc(twice)).certificate.passed).toBe(true);
      const moveRange = (lowering: CreationLowering): CreationLowering => {
        const spec = structuredClone(lowering.spec);
        const paragraphs = spec.sections[0]!.blocks.filter((block) => block.kind === 'paragraph');
        const [first, second] = paragraphs as Array<Extract<(typeof paragraphs)[number], { kind: 'paragraph' }>>;
        const edges = second!.runs.filter((run) => run.kind === 'commentRange');
        second!.runs = second!.runs.filter((run) => run.kind !== 'commentRange');
        first!.runs = [edges[0]!, { kind: 'text', text: 'Anchor' }, edges[1]!, { kind: 'text', text: ' text comes first.' }];
        return { ...lowering, spec };
      };
      const moved = await failure(createDocumentFromMarkdoc(twice, { transformLowering: moveRange }));
      expect(moved?.code).toBe('CREATION_VERIFICATION_FAILED');
      expect((moved!.details as CreationCertificate).checks.notes!.placed.mismatches).toContain('comment 1 is not on its anchor "Anchor" where the source places it');

      // A range moved within its paragraph onto the same text: no character in the text can make two places read alike.
      const caret = 'Text:\u2038{% ntd id="a" %}\u2038{% /ntd %}.\n\n{% rationale for="a" visibility="external-facing" %}Public confirmation.{% /rationale %}\n';
      expect((await createDocumentFromMarkdoc(caret)).certificate.passed).toBe(true);
      const shiftLeft = (lowering: CreationLowering): CreationLowering => {
        const spec = structuredClone(lowering.spec);
        const paragraph = spec.sections[0]!.blocks[0] as Extract<(typeof spec.sections)[number]['blocks'][number], { kind: 'paragraph' }>;
        const [start, end] = paragraph.runs.filter((run) => run.kind === 'commentRange');
        paragraph.runs = [{ kind: 'text', text: 'Text:' }, start!, { kind: 'text', text: '\u2038' }, end!, { kind: 'text', text: '\u2038.' }];
        return { ...lowering, spec };
      };
      expect((await failure(createDocumentFromMarkdoc(caret, { transformLowering: shiftLeft })))?.code).toBe('CREATION_VERIFICATION_FAILED');

      // A one-sentence leak of a two-sentence internal note, and a leak into an attribute value written with a
      // character reference, are both caught.
      const twoSentences = [
        'The {% ntd id="t" %}term{% /ntd %} applies.',
        '',
        '{% rationale for="t" visibility="external-facing" %}Public note.{% /rationale %}',
        '',
        '{% rationale for="t" visibility="internal" %}The client will accept sixty days. Never mention the walk-away price.{% /rationale %}',
        '',
      ].join('\n');
      const oneSentence = (lowering: CreationLowering): CreationLowering => {
        const spec = structuredClone(lowering.spec);
        spec.sections[0]!.blocks.push({ kind: 'paragraph', runs: [{ kind: 'text', text: 'Never mention the walk-away price.' }] });
        return { ...lowering, spec, projection: { ...lowering.projection, paragraphs: [...lowering.projection.paragraphs, 'Never mention the walk-away price.'], layouts: [...lowering.projection.layouts, null] } };
      };
      const partial = await failure(createDocumentFromMarkdoc(twoSentences, { transformLowering: oneSentence }));
      expect((partial!.details as CreationCertificate).checks.notes!.leak.leakedParts).toEqual(['word/document.xml']);
      const clean = await createDocumentFromMarkdoc(twoSentences);
      expect(clean.certificate.checks.notes!.leak.negativeControlDetected).toBe(true);
      const zip = await JSZip.loadAsync(clean.docx);
      zip.file('docProps/core.xml', (await zip.file('docProps/core.xml')!.async('string')).replace('</cp:coreProperties>', '<dc:subject xml:lang="&#84;he client will accept sixty days."/></cp:coreProperties>'));
      const mutated = await zip.generateAsync({ type: 'nodebuffer' });
      const attribute = await notesCheck(twoSentences, clean.lowering.notes.settings, await projectSourceText(twoSentences), clean.readback, mutated);
      expect(attribute!.leak.leakedParts).toEqual(['docProps/core.xml']);

      // An author footnote with the same text as a note footnote does not confuse which footnote is the note.
      const lookalike = await createDocumentFromMarkdoc([
        'Author{% fnref id="x" /%} then the {% ntd id="a" %}Anchor{% /ntd %}.',
        '',
        '{% footnote id="x" %}Note to Draft: Public confirmation.{% /footnote %}',
        '',
        '{% rationale for="a" visibility="external-facing" %}Public confirmation.{% /rationale %}',
        '',
      ].join('\n'), { notes: { mode: 'footnotes' } });
      expect(lookalike.certificate.passed).toBe(true);

    },
  );

  test.openspec('[SDX-MDOC-NTD-09] pull refuses a source with notes and leaves it untouched')(
    'Scenario: pull refuses a source with notes and leaves it untouched',
    async () => {
      const dir = await scratch();
      try {
        const source = path.join(dir, 'draft.mdoc');
        await writeFile(source, repro());
        const out = path.join(dir, 'out');
        const run = await runCreateCommand([source, out, '--no-pdf']);
        // Word edits the body text.
        const zip = await JSZip.loadAsync(await readFile(run.outputs.docx));
        zip.file('word/document.xml', (await zip.file('word/document.xml')!.async('string')).replace('The Provider will', 'The Supplier will'));
        const edited = path.join(out, 'draft.docx');
        await writeFile(edited, await zip.generateAsync({ type: 'nodebuffer' }));
        const before = await readdir(dir);
        for (const apply of [[], ['--apply']]) {
          let stderr = '';
          expect(await runCli(['pull', edited, source, ...apply], { stdout: () => undefined, stderr: (text) => { stderr += text; } })).toBe(1);
          expect(stderr).toContain('PULL_NOTES_UNSUPPORTED');
        }
        expect(await readFile(source, 'utf8')).toBe(repro());
        expect(await readdir(dir)).toEqual(before);
        expect((await readdir(out)).filter((name) => name.endsWith('.pull.json'))).toEqual([]);
        // With no certificate beside the edited DOCX, the notes refusal still comes first.
        const elsewhere = path.join(dir, 'elsewhere.docx');
        let stderr = '';
        expect(await runCli(['pull', elsewhere, source], { stdout: () => undefined, stderr: (text) => { stderr += text; } })).toBe(1);
        expect(stderr).toContain('PULL_NOTES_UNSUPPORTED');
        // The API refuses too.
        expect((await failure(pullCreationEdits({ source: repro(), base: run.created, edited: await readFile(edited) })))?.code).toBe('PULL_NOTES_UNSUPPORTED');
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  );

  conforming.openspec('[SDX-MDOC-NTD-10] docx-core comment ranges cover a span of a body paragraph')(
    'Scenario: docx-core comment ranges cover a span of a body paragraph',
    async () => {
      // Two notes on one anchor, inside a cross-referenced (bookmarked) list item: two comments over the same span, ids distinct from the bookmark's.
      const created = await createDocumentFromMarkdoc([
        '1. Deliver {% ntd id="t" %}on **time**{% /ntd %}. {% #delivery %}',
        '',
        'See {% xref to="delivery" /%}.',
        '',
        '{% rationale for="t" visibility="external-facing" %}One.{% /rationale %}',
        '',
        '{% rationale for="t" visibility="external-facing" %}Two.{% /rationale %}',
        '',
      ].join('\n'));
      expect(created.certificate.passed).toBe(true);
      expect(await comments(created.docx)).toEqual([{ text: 'on time', body: 'One.' }, { text: 'on time', body: 'Two.' }]);
      const document = parseXml((await parts(created.docx)).get('word/document.xml')!);
      const ids = (name: string) => Array.from(document.getElementsByTagNameNS(W, name)).map((element) => element.getAttribute('w:id'));
      expect(ids('commentRangeStart')).toEqual(ids('commentRangeEnd'));
      expect(ids('commentReference')).toEqual(ids('commentRangeStart'));
      expect(new Set([...ids('bookmarkStart'), ...ids('commentRangeStart')]).size).toBe(ids('bookmarkStart').length + ids('commentRangeStart').length);
      // Comment metadata comes from the frontmatter, never the clock.
      const dated = await createDocumentFromMarkdoc(repro(['author: Jane Doe', 'date: 2026-12-06']));
      const comment = parseXml((await parts(dated.docx)).get('word/comments.xml')!).getElementsByTagNameNS(W, 'comment').item(0)!;
      expect([comment.getAttribute('w:author'), comment.getAttribute('w:date')]).toEqual(['Jane Doe', '2026-12-06T00:00:00Z']);
    },
  );
  test.openspec('[SDX-MDOC-NTD-11] a dropped note may quote text the source renders and the rest of it is still searched')(
    'Scenario: a dropped note may quote text the source renders and the rest of it is still searched',
    async () => {
      const CLAUSE = 'The Provider will perform the Services within 30 days of the Effective Date.';
      const quoting = (note: string, extra: string[] = []): string => [
        'The Provider will perform the {% ntd id="term" %}Services within 30 days{% /ntd %} of the Effective Date.',
        '',
        ...extra,
        `{% rationale for="term" visibility="internal" %}${note}{% /rationale %}`,
        '',
      ].join('\n');
      /** A lowering that appends `text` to the body as a new paragraph, the read-back expectation with it. */
      const plant = (text: string) => (lowering: CreationLowering): CreationLowering => {
        const spec = structuredClone(lowering.spec);
        spec.sections[0]!.blocks.push({ kind: 'paragraph', runs: [{ kind: 'text', text }] });
        return { ...lowering, spec, projection: { ...lowering.projection, paragraphs: [...lowering.projection.paragraphs, text], layouts: [...lowering.projection.layouts, null] } };
      };

      /** The parts the notes check names as leaked when `text` is planted in the body of `source`. */
      const leakedBy = async (source: string, text: string): Promise<string[] | undefined> => {
        const leak = await failure(createDocumentFromMarkdoc(source, { transformLowering: plant(text) }));
        expect(leak?.code).toBe('CREATION_VERIFICATION_FAILED');
        return (leak?.details as CreationCertificate | undefined)?.checks.notes?.leak.leakedParts;
      };

      // The issue repro builds in every mode. The quoted clause is left out; the whole note and its unquoted sentence
      // ("Push for 45." is too short to be certified alone) are still searched, with the negative controls detected.
      const issue = quoting(`Client asked about this line: ${CLAUSE} Push for 45.`);
      for (const mode of ['comments', 'footnotes', 'none'] as const) {
        const created = await createDocumentFromMarkdoc(issue, { notes: { mode } });
        expect(created.certificate.passed, mode).toBe(true);
        expect(created.certificate.checks.notes, mode).toMatchObject({ passed: true, leak: { checkedTexts: 2, shownTexts: 1, fullyShownNotes: 0, leakedParts: [], negativeControlDetected: true } });
        expect(await partsHolding(created.docx, 'Push for 45')).toEqual([]);
      }

      // A real leak of the note's own text still fails: its unquoted sentence, and the whole note.
      const SECRET = 'Push for 45 days and walk away at 60.';
      const withSecret = quoting(`${CLAUSE} ${SECRET}`);
      expect((await createDocumentFromMarkdoc(withSecret)).certificate.checks.notes).toMatchObject({ passed: true, leak: { checkedTexts: 2, shownTexts: 1, negativeControlDetected: true } });
      for (const leaked of [SECRET, `${CLAUSE} ${SECRET}`]) {
        const leak = await failure(createDocumentFromMarkdoc(withSecret, { transformLowering: plant(leaked) }));
        expect(leak?.code, leaked).toBe('CREATION_VERIFICATION_FAILED');
        expect((leak!.details as CreationCertificate).checks.notes!.leak.leakedParts, leaked).toEqual(['word/document.xml']);
        expect(leak!.message, leaked).not.toContain(SECRET);
        expect(JSON.stringify(leak!.details), leaked).not.toContain(SECRET);
      }

      // A note made up only of quoted text has nothing left to search: it builds, and the certificate says so.
      const onlyQuote = await createDocumentFromMarkdoc(quoting(CLAUSE));
      expect(onlyQuote.certificate.passed).toBe(true);
      expect(onlyQuote.certificate.checks.notes).toMatchObject({ passed: true, notes: { dropped: 1 }, leak: { checkedTexts: 0, shownTexts: 1, fullyShownNotes: 1, leakedParts: [], negativeControlDetected: 'not applicable' } });
      expect(notesSummary(onlyQuote.certificate.checks.notes!)).toBe('notes ok (comments: 1 anchor, 0 rendered as comments, 1 dropped (1 only quoting text the document shows, nothing to check); negative controls ok, except internal text absent: not applicable)');

      // Of the frontmatter, only the document properties it writes count as rendered text: a quote of the title is left
      // out, while a note that matches a setting (never written as text) is searched and caught when leaked.
      const titled = ['---', 'title: Master Services Agreement', '---', '', quoting('Master Services Agreement')].join('\n');
      expect((await createDocumentFromMarkdoc(titled)).certificate.checks.notes).toMatchObject({ passed: true, leak: { checkedTexts: 0, shownTexts: 1, fullyShownNotes: 1 } });
      const setting = ['---', 'heading-numbers: legal', '---', '', quoting('legal')].join('\n');
      expect((await createDocumentFromMarkdoc(setting)).certificate.checks.notes).toMatchObject({ passed: true, leak: { checkedTexts: 1, shownTexts: 0, fullyShownNotes: 0, negativeControlDetected: true } });
      expect(await leakedBy(setting, 'legal')).toEqual(['word/document.xml']);
      // Running header text is rendered text too.
      const headed = ['---', 'header: Confidential Draft for Discussion', '---', '', quoting('Confidential Draft for Discussion')].join('\n');
      expect((await createDocumentFromMarkdoc(headed)).certificate.checks.notes).toMatchObject({ passed: true, leak: { checkedTexts: 0, fullyShownNotes: 1 } });

      // A page-of-total footer's field names are not shown text (the DOCX shows numbers), so a note "PAGE of" is
      // searched and caught when leaked.
      const paged = ['---', 'page-numbers: true', 'page-number-format: page-of-total', '---', '', quoting('PAGE of')].join('\n');
      expect((await createDocumentFromMarkdoc(paged)).certificate.checks.notes).toMatchObject({ passed: true, leak: { checkedTexts: 1, shownTexts: 0, fullyShownNotes: 0, negativeControlDetected: true } });
      expect(await leakedBy(paged, 'PAGE of')).toEqual(['word/document.xml']);

      // A quote typed from the page leaves out an author footnote's reference mark, and is still a quote of shown text.
      const footnoted = [
        'The Provider shall act in good faith{% fnref id="gf" /%} at all times. The {% ntd id="term" %}term{% /ntd %} applies.',
        '',
        '{% footnote id="gf" %}As defined in the Master Agreement.{% /footnote %}',
        '',
        '{% rationale for="term" visibility="internal" %}The Provider shall act in good faith at all times.{% /rationale %}',
        '',
      ].join('\n');
      expect((await createDocumentFromMarkdoc(footnoted)).certificate.checks.notes).toMatchObject({ passed: true, leak: { checkedTexts: 0, shownTexts: 1, fullyShownNotes: 1 } });

      // A sentence that wraps the quote in internal words is not itself shown, so it is searched (and found when leaked).
      const WRAPPED = `Client said ${CLAUSE.slice(0, -1)} is too short and wants 45.`;
      const wrapped = quoting(WRAPPED);
      expect((await createDocumentFromMarkdoc(wrapped)).certificate.checks.notes).toMatchObject({ passed: true, leak: { checkedTexts: 1, shownTexts: 0, negativeControlDetected: true } });
      expect(await leakedBy(wrapped, WRAPPED)).toEqual(['word/document.xml']);

      // Whitespace is collapsed before matching, so a quote typed with doubled spaces is still the clause; a quote in
      // other letter case is not the rendered text, so it is searched, and a leak of it is found.
      const spaced = await createDocumentFromMarkdoc(quoting(CLAUSE.replaceAll(' ', '  ')));
      expect(spaced.certificate.checks.notes).toMatchObject({ passed: true, leak: { checkedTexts: 0, fullyShownNotes: 1 } });
      const upper = quoting(CLAUSE.toUpperCase());
      expect((await createDocumentFromMarkdoc(upper)).certificate.checks.notes).toMatchObject({ passed: true, leak: { checkedTexts: 1, shownTexts: 0, negativeControlDetected: true } });
      expect(await leakedBy(upper, CLAUSE.toUpperCase())).toEqual(['word/document.xml']);

      // A note whose first paragraph is only the quote: the negative controls plant the paragraph still searched.
      const twoParagraphs = quoting(`\n${CLAUSE}\n\n${SECRET}\n`);
      expect((await createDocumentFromMarkdoc(twoParagraphs)).certificate.checks.notes).toMatchObject({ passed: true, leak: { checkedTexts: 1, shownTexts: 1, fullyShownNotes: 0, negativeControlDetected: true } });

      // One note only quoting and another with internal text: the controls run, as anything is left to search.
      const mixed = quoting(CLAUSE, [`{% rationale for="term" visibility="internal" %}${SECRET}{% /rationale %}`, '']);
      expect((await createDocumentFromMarkdoc(mixed)).certificate.checks.notes).toMatchObject({ passed: true, leak: { checkedTexts: 1, shownTexts: 1, fullyShownNotes: 1, negativeControlDetected: true } });

      // Quoting a rendered note is quoting rendered text: the external note's comment body, or its footnote.
      const EXTERNAL_NOTE = 'Please confirm the delivery period before signing.';
      const quotesExternal = quoting(`Our reply: ${EXTERNAL_NOTE}`, [`{% rationale for="term" visibility="external-facing" %}${EXTERNAL_NOTE}{% /rationale %}`, '']);
      for (const mode of ['comments', 'footnotes'] as const) {
        expect((await createDocumentFromMarkdoc(quotesExternal, { notes: { mode } })).certificate.checks.notes, mode).toMatchObject({ passed: true, leak: { checkedTexts: 1, shownTexts: 1 } });
      }
      // In none mode the external note is dropped too, so the quote of it is searched like the rest.
      expect((await createDocumentFromMarkdoc(quotesExternal, { notes: { mode: 'none' } })).certificate.checks.notes).toMatchObject({ passed: true, leak: { shownTexts: 0 } });
    },
  );
});

// Issue 1756: the body sentence, its anchor with leading, trailing or two-sided whitespace, and the note on it.
const PRICE_SENTENCE = 'The Buyer shall pay the Purchase Price, in cash.';
const PRICE_BEFORE = 'The Buyer shall pay ';
const PRICE_ANCHOR = 'the Purchase Price,';
const PRICE_NOTE = 'Confirm the amount.';
const priced = (clause: string) => `${clause}\n\n{% rationale for="x" visibility="external-facing" %}${PRICE_NOTE}{% /rationale %}\n`;
const PRICE_SOURCES = {
  trailing: priced('The Buyer shall pay {% ntd id="x" %}the Purchase Price, {% /ntd %}in cash.'),
  leading: priced('The Buyer shall pay{% ntd id="x" %} the Purchase Price,{% /ntd %} in cash.'),
  both: priced('The Buyer shall pay{% ntd id="x" %} the Purchase Price, {% /ntd %}in cash.'),
};

describe('Traceability: edge whitespace of note-to-draft anchors', () => {
  for (const [edge, source] of Object.entries(PRICE_SOURCES)) {
    conforming.openspec('[SDX-MDOC-NTD-12] edge whitespace of an anchor stays in the body outside the note range')(
      `Scenario: ${edge} edge whitespace of an anchor stays in the body outside the note range`,
      async () => {
        const created = await createDocumentFromMarkdoc(source);
        expect(created.certificate.passed, edge).toBe(true);
        expect(created.readback.paragraphs, edge).toEqual([PRICE_SENTENCE]);
        expect(await comments(created.docx), edge).toEqual([{ text: PRICE_ANCHOR, body: PRICE_NOTE }]);
        const [comment] = created.readback.comments;
        expect(comment, edge).toMatchObject({
          start: { paragraph: 0, offset: PRICE_BEFORE.length },
          end: { paragraph: 0, offset: PRICE_BEFORE.length + PRICE_ANCHOR.length },
          text: PRICE_ANCHOR,
          body: [PRICE_NOTE],
          reference: { paragraph: 0, offset: PRICE_BEFORE.length + PRICE_ANCHOR.length },
        });
        expect(created.certificate.checks.notes?.placed, edge).toMatchObject({ expected: 1, actual: 1, mismatches: [], negativeControlDetected: true });
        // The source oracle places the anchor on the same trimmed span.
        expect(projectSourceText(source).body.map((entry) => [entry.text, entry.noteAnchors]), edge)
          .toEqual([[PRICE_SENTENCE, [{ id: 'x', start: PRICE_BEFORE.length, end: PRICE_BEFORE.length + PRICE_ANCHOR.length }]]]);

        const footnoted = await createDocumentFromMarkdoc(source, { notes: { mode: 'footnotes' } });
        expect(footnoted.certificate.passed, edge).toBe(true);
        expect(footnoted.readback.paragraphs, edge).toEqual([PRICE_SENTENCE]);
        expect(footnoted.readback.footnoteReferences, edge).toEqual([{ paragraph: 0, offset: (PRICE_BEFORE + PRICE_ANCHOR).length }]);
        expect(await footnotes(footnoted.docx), edge).toEqual([[{ text: 'Note to Draft:', b: true }, { text: ` ${PRICE_NOTE}` }]]);

        const none = await createDocumentFromMarkdoc(source, { notes: { mode: 'none' } });
        expect(none.certificate.passed, edge).toBe(true);
        expect(none.readback.paragraphs, edge).toEqual([PRICE_SENTENCE]);
      },
    );
  }

  conforming.openspec('[SDX-MDOC-NTD-12] edge whitespace of an anchor stays in the body outside the note range')(
    'Scenario: formatted edge whitespace and soft breaks leave the range with their formatting',
    async () => {
      // Edge whitespace inside underline and bold, and a soft break, leave the range with their formatting.
      const formatted = await createDocumentFromMarkdoc([
        'Deliver {% ntd id="u" %}{% u %}the Shares {% /u %}{% /ntd %}at Closing.',
        '',
        'Deliver {% ntd id="b" %}**the Shares**, {% /ntd %}at Closing.',
        '',
        'The term ends {% ntd id="s" %}on the',
        'Outside Date{% /ntd %} unless extended.',
        '',
        '{% rationale for="u" visibility="external-facing" %}Underlined.{% /rationale %}',
        '',
        '{% rationale for="b" visibility="external-facing" %}Bold.{% /rationale %}',
        '',
        '{% rationale for="s" visibility="external-facing" %}Soft.{% /rationale %}',
        '',
      ].join('\n'));
      expect(formatted.certificate.passed).toBe(true);
      expect(formatted.readback.paragraphs).toEqual(['Deliver the Shares at Closing.', 'Deliver the Shares, at Closing.', 'The term ends on the Outside Date unless extended.']);
      expect(await comments(formatted.docx)).toEqual([
        { text: 'the Shares', body: 'Underlined.' },
        { text: 'the Shares,', body: 'Bold.' },
        { text: 'on the Outside Date', body: 'Soft.' },
      ]);
      // The underlined space after the range is still underlined.
      const document = parseXml((await parts(formatted.docx)).get('word/document.xml')!);
      const firstParagraph = document.getElementsByTagNameNS(W, 'p').item(0)!;
      const spaceRun = Array.from(firstParagraph.getElementsByTagNameNS(W, 'r'))
        .find((run) => Array.from(run.getElementsByTagNameNS(W, 't')).some((t) => t.textContent === ' '));
      expect(spaceRun?.getElementsByTagNameNS(W, 'u').length).toBe(1);
      const softSource = 'The term ends {% ntd id="s" %}on the Outside Date\n{% /ntd %}unless extended.\n\n{% rationale for="s" visibility="external-facing" %}Soft.{% /rationale %}\n';
      const soft = await createDocumentFromMarkdoc(softSource);
      expect(soft.certificate.passed).toBe(true);
      expect(await comments(soft.docx)).toEqual([{ text: 'on the Outside Date', body: 'Soft.' }]);
    },
  );

  // An anchor whose trailing space ends an annotated heading or list item: that space is the annotation's padding,
  // which the heading or item drops without notes, so every mode reads as the plain source does.
  for (const marker of ['#', '-']) {
    conforming.openspec('[SDX-MDOC-NTD-12] edge whitespace of an anchor stays in the body outside the note range')(
      `Scenario: an anchor ending an annotated ${marker === '#' ? 'heading' : 'list item'} reads as the plain source`,
      async () => {
        const plain = await createDocumentFromMarkdoc(`${marker} Purchase Agreement {% #top %}\n`);
        expect(plain.readback.paragraphs, marker).toEqual(['Purchase Agreement']);
        const annotated = `${marker} Purchase {% ntd id="x" %}Agreement {% /ntd %}{% #top %}\n\n{% rationale for="x" visibility="external-facing" %}${PRICE_NOTE}{% /rationale %}\n`;
        const built = new Map<string, Awaited<ReturnType<typeof createDocumentFromMarkdoc>>>();
        for (const mode of ['comments', 'footnotes', 'none'] as const) {
          built.set(mode, await createDocumentFromMarkdoc(annotated, { notes: { mode } }));
          expect(built.get(mode)!.certificate.passed, `${marker} ${mode}`).toBe(true);
          expect(built.get(mode)!.readback.paragraphs, `${marker} ${mode}`).toEqual(plain.readback.paragraphs);
        }
        expect(await comments(built.get('comments')!.docx), marker).toEqual([{ text: 'Agreement', body: PRICE_NOTE }]);
        expect(built.get('footnotes')!.readback.footnoteReferences, marker).toEqual([{ paragraph: 0, offset: 'Purchase Agreement'.length }]);
      },
    );
  }

  conforming.openspec('[SDX-MDOC-NTD-12] edge whitespace of an anchor stays in the body outside the note range')(
    'Scenario: a comment range widened over the edge space fails the placement check',
    async () => {
      // A comment range widened back over the space still fails the placement check.
      const widen = (lowering: CreationLowering): CreationLowering => {
        const spec = structuredClone(lowering.spec);
        const paragraph = spec.sections[0]!.blocks[0] as Extract<(typeof spec.sections)[number]['blocks'][number], { kind: 'paragraph' }>;
        const [start, end] = paragraph.runs.filter((run) => run.kind === 'commentRange');
        paragraph.runs = [{ kind: 'text', text: PRICE_BEFORE }, start!, { kind: 'text', text: `${PRICE_ANCHOR} ` }, end!, { kind: 'text', text: 'in cash.' }];
        return { ...lowering, spec };
      };
      const widened = await failure(createDocumentFromMarkdoc(PRICE_SOURCES.trailing, { transformLowering: widen }));
      expect(widened?.code).toBe('CREATION_VERIFICATION_FAILED');
      expect((widened!.details as CreationCertificate).checks.notes!.placed.mismatches).toContain(`comment 1 covers space outside its anchor ${JSON.stringify(PRICE_ANCHOR)}`);
    },
  );

  // Issue 1755: an anchor nested inside another anchor.
  const NESTED_BEFORE = 'The Provider is ';
  const NESTED_OUTER = 'Sample Provider LLC, a [Delaware] limited liability company';
  const NESTED_INNER = '[Delaware]';
  const NESTED_INNER_AT = NESTED_BEFORE.length + 'Sample Provider LLC, a '.length;
  const NESTED_SENTENCE = `${NESTED_BEFORE}${NESTED_OUTER}.`;
  const NESTED_SOURCE = [
    'The Provider is {% ntd id="outer" %}Sample Provider LLC, a {% ntd id="inner" %}[Delaware]{% /ntd %} limited liability company{% /ntd %}.',
    '',
    '{% rationale for="outer" visibility="external-facing" %}Confirm the legal name.{% /rationale %}',
    '',
    '{% rationale for="inner" visibility="external-facing" %}Confirm the state.{% /rationale %}',
    '',
  ].join('\n');

  conforming.openspec('[SDX-MDOC-NTD-13] an anchor nested inside another anchor gets its own note range')(
    'Scenario: nested anchors give overlapping comments in comments mode',
    async () => {
      const created = await createDocumentFromMarkdoc(NESTED_SOURCE);
      expect(created.certificate.passed).toBe(true);
      expect(created.readback.paragraphs).toEqual([NESTED_SENTENCE]);
      expect(await comments(created.docx)).toEqual([
        { text: NESTED_OUTER, body: 'Confirm the legal name.' },
        { text: NESTED_INNER, body: 'Confirm the state.' },
      ]);
      const outerEnd = NESTED_BEFORE.length + NESTED_OUTER.length;
      const innerEnd = NESTED_INNER_AT + NESTED_INNER.length;
      expect(created.readback.comments).toMatchObject([
        { start: { paragraph: 0, offset: NESTED_BEFORE.length }, end: { paragraph: 0, offset: outerEnd }, text: NESTED_OUTER, body: ['Confirm the legal name.'], reference: { paragraph: 0, offset: outerEnd } },
        { start: { paragraph: 0, offset: NESTED_INNER_AT }, end: { paragraph: 0, offset: innerEnd }, text: NESTED_INNER, body: ['Confirm the state.'], reference: { paragraph: 0, offset: innerEnd } },
      ]);
      expect(created.certificate.checks.notes?.placed).toMatchObject({ expected: 2, actual: 2, mismatches: [], negativeControlDetected: true });
      expect(projectSourceText(NESTED_SOURCE).body.map((entry) => [entry.text, entry.noteAnchors])).toEqual([[NESTED_SENTENCE, [
        { id: 'inner', start: NESTED_INNER_AT, end: innerEnd },
        { id: 'outer', start: NESTED_BEFORE.length, end: outerEnd },
      ]]]);
      // The ranges overlap in the XML: outer start, inner start, inner end, outer end.
      const document = parseXml((await parts(created.docx)).get('word/document.xml')!);
      const marks = Array.from(document.getElementsByTagNameNS(W, '*'))
        .filter((node) => node.localName === 'commentRangeStart' || node.localName === 'commentRangeEnd')
        .map((node) => `${node.localName === 'commentRangeStart' ? 'start' : 'end'}:${node.getAttribute('w:id')}`);
      expect(marks).toEqual(['start:1', 'start:2', 'end:2', 'end:1']);
    },
  );

  conforming.openspec('[SDX-MDOC-NTD-13] an anchor nested inside another anchor gets its own note range')(
    'Scenario: nested anchors put each footnote at the end of its own anchor, and none mode drops both',
    async () => {
      const footnoted = await createDocumentFromMarkdoc(NESTED_SOURCE, { notes: { mode: 'footnotes' } });
      expect(footnoted.certificate.passed).toBe(true);
      expect(footnoted.readback.paragraphs).toEqual([NESTED_SENTENCE]);
      expect(footnoted.readback.footnoteReferences).toEqual([
        { paragraph: 0, offset: NESTED_INNER_AT + NESTED_INNER.length },
        { paragraph: 0, offset: NESTED_BEFORE.length + NESTED_OUTER.length },
      ]);
      expect(await footnotes(footnoted.docx)).toEqual([
        [{ text: 'Note to Draft:', b: true }, { text: ' Confirm the state.' }],
        [{ text: 'Note to Draft:', b: true }, { text: ' Confirm the legal name.' }],
      ]);
      const none = await createDocumentFromMarkdoc(NESTED_SOURCE, { notes: { mode: 'none' } });
      expect(none.certificate.passed).toBe(true);
      expect(none.readback.paragraphs).toEqual([NESTED_SENTENCE]);
      expect(none.readback.comments).toEqual([]);
    },
  );

  conforming.openspec('[SDX-MDOC-NTD-13] an anchor nested inside another anchor gets its own note range')(
    'Scenario: same-boundary, three-deep and edge-whitespace and mixed-visibility nested anchors put each range on its own trimmed text',
    async () => {
      const note = (id: string, visibility = 'external-facing') => `{% rationale for="${id}" visibility="${visibility}" %}Note ${id}.{% /rationale %}`;
      const cases: Array<{ name: string; source: string; sentence: string; ranges: Array<[string, string]>; refs: number[] }> = [
        {
          name: 'same boundaries',
          source: `Pay {% ntd id="a" %}{% ntd id="b" %}the Price{% /ntd %}{% /ntd %} now.\n\n${note('a')}\n\n${note('b')}\n`,
          sentence: 'Pay the Price now.',
          ranges: [['the Price', 'Note a.'], ['the Price', 'Note b.']],
          refs: ['Pay the Price'.length, 'Pay the Price'.length],
        },
        {
          name: 'inner edge spaces at the outer start',
          source: `Pay{% ntd id="o" %}{% ntd id="i" %} in cash {% /ntd %}or by wire {% /ntd %}today.\n\n${note('o')}\n\n${note('i')}\n`,
          sentence: 'Pay in cash or by wire today.',
          ranges: [['in cash or by wire', 'Note o.'], ['in cash', 'Note i.']],
          refs: ['Pay in cash'.length, 'Pay in cash or by wire'.length],
        },
        {
          name: 'outer edge spaces around an inner anchor at its end',
          source: `Pay {% ntd id="o" %} by wire or {% ntd id="i" %}in cash {% /ntd %}{% /ntd %}today.\n\n${note('o')}\n\n${note('i')}\n`,
          sentence: 'Pay  by wire or in cash today.',
          ranges: [['by wire or in cash', 'Note o.'], ['in cash', 'Note i.']],
          refs: ['Pay  by wire or in cash'.length, 'Pay  by wire or in cash'.length],
        },
        {
          name: 'three deep',
          source: `X {% ntd id="a" %}one {% ntd id="b" %}two {% ntd id="c" %}three{% /ntd %} four{% /ntd %} five{% /ntd %} Y.\n\n${note('a')}\n\n${note('b')}\n\n${note('c')}\n`,
          sentence: 'X one two three four five Y.',
          ranges: [['one two three four five', 'Note a.'], ['two three four', 'Note b.'], ['three', 'Note c.']],
          refs: ['X one two three'.length, 'X one two three four'.length, 'X one two three four five'.length],
        },
        {
          name: 'internal outer note dropped around a rendered inner note',
          source: `Pay {% ntd id="o" %}a {% ntd id="i" %}b{% /ntd %} c{% /ntd %} now.\n\n${note('o', 'internal')}\n\n${note('i')}\n`,
          sentence: 'Pay a b c now.',
          ranges: [['b', 'Note i.']],
          refs: ['Pay a b'.length],
        },
        {
          name: 'internal inner note dropped inside a rendered outer note',
          source: `Pay {% ntd id="o" %}a {% ntd id="i" %}b{% /ntd %} c{% /ntd %} now.\n\n${note('o')}\n\n${note('i', 'internal')}\n`,
          sentence: 'Pay a b c now.',
          ranges: [['a b c', 'Note o.']],
          refs: ['Pay a b c'.length],
        },
      ];
      for (const { name, source, sentence, ranges, refs } of cases) {
        const created = await createDocumentFromMarkdoc(source);
        expect(created.certificate.passed, name).toBe(true);
        expect(created.readback.paragraphs, name).toEqual([sentence]);
        expect(await comments(created.docx), name).toEqual(ranges.map(([text, body]) => ({ text, body })));
        const footnoted = await createDocumentFromMarkdoc(source, { notes: { mode: 'footnotes' } });
        expect(footnoted.certificate.passed, name).toBe(true);
        expect(footnoted.readback.paragraphs, name).toEqual([sentence]);
        expect(footnoted.readback.footnoteReferences.map((reference) => reference.offset), name).toEqual(refs);
      }
    },
  );

  conforming.openspec('[SDX-MDOC-NTD-13] an anchor nested inside another anchor gets its own note range')(
    'Scenario: an outer comment shrunk to the inner text fails the placement check, and pull refuses nested notes',
    async () => {
      const shrink = (lowering: CreationLowering): CreationLowering => {
        const spec = structuredClone(lowering.spec);
        const paragraph = spec.sections[0]!.blocks[0] as Extract<(typeof spec.sections)[number]['blocks'][number], { kind: 'paragraph' }>;
        const ends = paragraph.runs.map((run, index) => [run, index] as const).filter(([run]) => run.kind === 'commentRange' && run.edge === 'end');
        const [, innerEnd] = ends[0]!;
        const [outer, outerEnd] = ends[1]!;
        paragraph.runs.splice(outerEnd, 1);
        paragraph.runs.splice(innerEnd + 1, 0, outer);
        return { ...lowering, spec };
      };
      const shrunk = await failure(createDocumentFromMarkdoc(NESTED_SOURCE, { transformLowering: shrink }));
      expect(shrunk?.code).toBe('CREATION_VERIFICATION_FAILED');
      expect((shrunk!.details as CreationCertificate).checks.notes!.placed.mismatches).toContain(`comment 1 does not cover exactly its anchor ${JSON.stringify(NESTED_OUTER)}`);
      const created = await createDocumentFromMarkdoc(NESTED_SOURCE);
      expect((await failure(pullCreationEdits({ source: NESTED_SOURCE, base: created, edited: created.docx })))?.code).toBe('PULL_NOTES_UNSUPPORTED');
    },
  );
});

describe('Traceability: cross-references inside note-to-draft anchors', () => {
  // Issue 1776: a cross-reference inside an anchor stays a live REF field.
  const XREF_HEAD = ['---', 'heading-numbers: legal', '---', '', '## First {% #art-1 %}', '', '### Price {% #s-1-01 %}', ''];
  const xrefSource = (number: string | undefined, visibility = 'external-facing') => [
    ...XREF_HEAD,
    `Text {% ntd id="n1" %}as adjusted under {% xref to="s-1-01"${number ? ` number="${number}"` : ''} /%}{% /ntd %} here.`,
    '',
    `{% rationale for="n1" visibility="${visibility}" %}Why.{% /rationale %}`,
    '',
  ].join('\n');
  // Each number style: what the field shows and its switches.
  const XREF_STYLES: Array<[string | undefined, string, string]> = [
    [undefined, 'Section 1.01', 'REF s_1_01 \\w \\h'],
    ['bare', '1.01', 'REF s_1_01 \\w \\t \\h'],
    ['relative', 'Section 1.01', 'REF s_1_01 \\r \\h'],
  ];
  const field = (instruction: string, shown: string) => ['fld:begin', `instr:${instruction}`, 'fld:separate', `t:${shown}`, 'fld:end'];

  conforming.openspec('[SDX-MDOC-NTD-14] a cross-reference inside an anchor stays a live field under the note')(
    'Scenario: each number style inside an anchor keeps its REF field, spanned by the comment or followed by the footnote',
    async () => {
      for (const [number, shown, instruction] of XREF_STYLES) {
        const name = number ?? 'full';
        const sentence = `Text as adjusted under ${shown} here.`;
        const commented = await createDocumentFromMarkdoc(xrefSource(number));
        expect(commented.certificate.passed, name).toBe(true);
        expect(commented.readback.paragraphs.at(-1), name).toBe(sentence);
        // The range opens before the field's begin and closes after its end; the reference follows the range.
        expect(await paragraphTokens(commented.docx, 'Text '), name).toEqual([
          't:Text ', 'commentStart:3', 't:as adjusted under ', ...field(instruction, shown), 'commentEnd:3', 'commentReference:3', 't: here.',
        ]);
        expect(await comments(commented.docx), name).toEqual([{ text: `as adjusted under ${shown}`, body: 'Why.' }]);
        expect(commented.certificate.checks.notes?.placed, name).toMatchObject({ expected: 1, actual: 1, mismatches: [], negativeControlDetected: true });

        const footnoted = await createDocumentFromMarkdoc(xrefSource(number), { notes: { mode: 'footnotes' } });
        expect(footnoted.certificate.passed, name).toBe(true);
        expect(footnoted.readback.paragraphs.at(-1), name).toBe(sentence);
        expect(await paragraphTokens(footnoted.docx, 'Text '), name).toEqual(['t:Text as adjusted under ', ...field(instruction, shown), 'footnoteReference', 't: here.']);
        expect(footnoted.certificate.checks.notes?.placed, name).toMatchObject({ expected: 1, actual: 1, mismatches: [] });

        // None mode, and the issue's internal note in every mode: the anchor is plain body text with its field.
        for (const [mode, visibility] of [['none', 'external-facing'], ['comments', 'internal'], ['footnotes', 'internal'], ['none', 'internal']] as const) {
          const plain = await createDocumentFromMarkdoc(xrefSource(number, visibility), { notes: { mode } });
          expect(plain.certificate.passed, `${name} ${mode} ${visibility}`).toBe(true);
          expect(plain.readback.paragraphs.at(-1), `${name} ${mode} ${visibility}`).toBe(sentence);
          expect(await paragraphTokens(plain.docx, 'Text '), `${name} ${mode} ${visibility}`).toEqual(['t:Text as adjusted under ', ...field(instruction, shown), 't: here.']);
        }
      }
    },
  );

  conforming.openspec('[SDX-MDOC-NTD-14] a cross-reference inside an anchor stays a live field under the note')(
    'Scenario: an anchor holding only a reference, edge spaces, bold, a text reference, a relative clause number and a nested anchor',
    async () => {
      const head = [...XREF_HEAD, '1. Alpha {% #item-a %}', '2. Beta under {% ntd id="r" %}clause {% xref to="item-a" number="relative" /%}{% /ntd %} only', '', '### Terms {% #s-1-02 %}', ''];
      const cases: Array<{ name: string; line: string; sentence: string; ranges: string[]; refs: number[] }> = [
        { name: 'only a reference', line: 'Pay {% ntd id="n1" %}{% xref to="s-1-01" /%}{% /ntd %} now.', sentence: 'Pay Section 1.01 now.', ranges: ['Section 1.01'], refs: ['Pay Section 1.01'.length] },
        { name: 'explicit lead', line: 'Pay {% ntd id="n1" %}{% xref to="s-1-01" number="bare" lead="Schedule\u00A0" /%}{% /ntd %} now.', sentence: 'Pay Schedule\u00A01.01 now.', ranges: ['Schedule\u00A01.01'], refs: ['Pay Schedule\u00A01.01'.length] },
        { name: 'edge spaces', line: 'Pay{% ntd id="n1" %} under {% xref to="s-1-01" /%} {% /ntd %}now.', sentence: 'Pay under Section 1.01 now.', ranges: ['under Section 1.01'], refs: ['Pay under Section 1.01'.length] },
        { name: 'bold reference', line: 'Pay {% ntd id="n1" %}under **{% xref to="s-1-01" /%}**{% /ntd %} now.', sentence: 'Pay under Section 1.01 now.', ranges: ['under Section 1.01'], refs: ['Pay under Section 1.01'.length] },
        { name: 'text reference', line: 'Pay {% ntd id="n1" %}under {% xref to="s-1-02" show="text" /%}{% /ntd %} now.', sentence: 'Pay under Terms now.', ranges: ['under Terms'], refs: ['Pay under Terms'.length] },
        {
          name: 'nested anchor holding a bare reference',
          line: 'Pay {% ntd id="n1" %}as set out in {% ntd id="n2" %}{% xref to="s-1-01" number="bare" /%}{% /ntd %} and {% xref to="art-1" /%}{% /ntd %} now.',
          sentence: 'Pay as set out in 1.01 and ARTICLE I now.',
          ranges: ['as set out in 1.01 and ARTICLE I', '1.01'],
          refs: ['Pay as set out in 1.01'.length, 'Pay as set out in 1.01 and ARTICLE I'.length],
        },
      ];
      for (const { name, line, sentence, ranges, refs } of cases) {
        const ids = [...line.matchAll(/ntd id="(\w+)"/gu)].map((match) => match[1]!);
        const source = [...head, line, '', ...['r', ...ids].map((id) => `{% rationale for="${id}" visibility="external-facing" %}Note ${id}.{% /rationale %}\n`)].join('\n');
        const commented = await createDocumentFromMarkdoc(source);
        expect(commented.certificate.passed, name).toBe(true);
        expect(commented.readback.paragraphs.at(-1), name).toBe(sentence);
        // The relative clause number in the list item: "(a)", its comment over "clause (a)".
        expect(commented.readback.paragraphs, name).toContain('Beta under clause (a) only');
        expect((await comments(commented.docx)).map((comment) => comment.text), name).toEqual(['clause (a)', ...ranges]);
        const footnoted = await createDocumentFromMarkdoc(source, { notes: { mode: 'footnotes' } });
        expect(footnoted.certificate.passed, name).toBe(true);
        expect(footnoted.readback.paragraphs.at(-1), name).toBe(sentence);
        const last = footnoted.readback.paragraphs.length - 1;
        expect(footnoted.readback.footnoteReferences.filter((reference) => reference.paragraph === last).map((reference) => reference.offset), name).toEqual(refs);
        const none = await createDocumentFromMarkdoc(source, { notes: { mode: 'none' } });
        expect(none.certificate.passed, name).toBe(true);
        expect(none.readback.paragraphs.at(-1), name).toBe(sentence);
      }
      // The nested ranges nest around the fields: outer start, inner start, the bare field, inner end, the full field, outer end.
      const nested = cases.at(-1)!;
      const source = [...head, nested.line, '', ...['r', 'n1', 'n2'].map((id) => `{% rationale for="${id}" visibility="external-facing" %}Note ${id}.{% /rationale %}\n`)].join('\n');
      const tokens = await paragraphTokens((await createDocumentFromMarkdoc(source)).docx, 'Pay ');
      expect(tokens.filter((token) => /^(comment(Start|End)|fld:(begin|end))/u.test(token))).toEqual([
        'commentStart:6', 'commentStart:7', 'fld:begin', 'fld:end', 'commentEnd:7', 'fld:begin', 'fld:end', 'commentEnd:6',
      ]);
    },
  );

  conforming.openspec('[SDX-MDOC-NTD-14] a cross-reference inside an anchor stays a live field under the note')(
    'Scenario: a comment range closed before or opened inside the field, or a reference the projection does not place, fails the placement check, and the PDF render copy keeps the range',
    async () => {
      const source = xrefSource(undefined);
      const shorten = (lowering: CreationLowering): CreationLowering => {
        const spec = structuredClone(lowering.spec);
        for (const block of spec.sections[0]!.blocks) {
          if (block.kind !== 'paragraph') continue;
          const end = block.runs.findIndex((run) => run.kind === 'commentRange' && run.edge === 'end');
          const reference = block.runs.findIndex((run) => run.kind === 'crossReference');
          if (end === -1 || reference === -1) continue;
          const [moved] = block.runs.splice(end, 1);
          block.runs.splice(reference, 0, moved!);
        }
        return { ...lowering, spec };
      };
      const shortened = await failure(createDocumentFromMarkdoc(source, { transformLowering: shorten }));
      expect(shortened?.code).toBe('CREATION_VERIFICATION_FAILED');
      expect((shortened!.details as CreationCertificate).checks.notes!.placed.mismatches).toContain(`comment 1 does not cover exactly its anchor ${JSON.stringify('as adjusted under Section 1.01')}`);

      // In an anchor holding only a reference, a range start moved inside the field reads back at the same offset as one
      // before it (the field's result reads at its end), so it is caught by where the marker sits, not by offsets.
      const lone = [...XREF_HEAD, 'Pay {% ntd id="n1" %}{% xref to="s-1-01" number="bare" /%}{% /ntd %} now.', '', '{% rationale for="n1" visibility="external-facing" %}Why.{% /rationale %}', ''].join('\n');
      const created = await createDocumentFromMarkdoc(lone);
      const zip = await JSZip.loadAsync(created.docx);
      const document = parseXml(await zip.file('word/document.xml')!.async('string'));
      const start = document.getElementsByTagNameNS(W, 'commentRangeStart').item(0)!;
      const begin = Array.from(document.getElementsByTagNameNS(W, 'fldChar')).find((node) => node.getAttribute('w:fldCharType') === 'begin')!;
      start.parentNode!.removeChild(start);
      begin.parentNode!.parentNode!.insertBefore(start, begin.parentNode!.nextSibling);
      zip.file('word/document.xml', serializeXml(document));
      const inside = await zip.generateAsync({ type: 'nodebuffer' });
      expect((await paragraphTokens(inside, 'Pay ')).slice(0, 3)).toEqual(['t:Pay ', 'fld:begin', 'commentStart:3']);
      const insideReadback = await readCreatedDocx(inside);
      expect(created.readback.comments).toMatchObject([{ text: '1.01' }]);
      expect(insideReadback.comments).toMatchObject([{ text: '1.01', start: created.readback.comments[0]!.start, insideField: true }]);
      expect(created.readback.comments[0]).not.toHaveProperty('insideField');
      const insideCheck = await notesCheck(lone, created.lowering.notes.settings, projectSourceText(lone), insideReadback, inside);
      expect(insideCheck!.placed.mismatches).toEqual(['comment 1 opens, closes or is referenced inside a field instead of around it']);

      // A projection that does not place the anchor's cross-reference fails the check in both modes, never matching an
      // empty anchor, nor taking the same reference written before the anchor in its place.
      for (const mode of ['comments', 'footnotes'] as const) {
        const built = await createDocumentFromMarkdoc(lone, { notes: { mode } });
        expect(built.certificate.passed, mode).toBe(true);
        const { crossReferences: _dropped, ...unplaced } = projectSourceText(lone, { notes: { mode } });
        const check = await notesCheck(lone, built.lowering.notes.settings, unplaced, built.readback, built.docx);
        expect(check!.passed, mode).toBe(false);
        expect(check!.placed.mismatches, mode).toContain(mode === 'comments'
          ? 'comment 1 is on an anchor whose cross-references the source projection does not place'
          : 'footnote 1 (note 1) is on an anchor whose cross-references the source projection does not place');
      }
      // Nor a reference projected over literal text of the anchor that reads the same, away from where its tag sits.
      const literal = [...XREF_HEAD, 'See {% ntd id="n1" %}1.01 then {% xref to="s-1-01" number="bare" /%}{% /ntd %}.', '', '{% rationale for="n1" visibility="external-facing" %}Why.{% /rationale %}', ''].join('\n');
      for (const mode of ['comments', 'footnotes'] as const) {
        const built = await createDocumentFromMarkdoc(literal, { notes: { mode } });
        expect(built.certificate.passed, mode).toBe(true);
        const projection = projectSourceText(literal, { notes: { mode } });
        expect(projection.crossReferences!.map((xref) => [xref.shown, xref.offset]), mode).toEqual([['1.01', 'See 1.01 then '.length]]);
        const moved = { ...projection, crossReferences: projection.crossReferences!.map((xref) => ({ ...xref, offset: 'See '.length })) };
        const check = await notesCheck(literal, built.lowering.notes.settings, moved, built.readback, built.docx);
        expect(check!.passed, mode).toBe(false);
        expect(check!.placed.mismatches, mode).toContain(mode === 'comments'
          ? 'comment 1 is on an anchor whose cross-references the source projection does not place'
          : 'footnote 1 (note 1) is on an anchor whose cross-references the source projection does not place');
      }
      const twice = [...XREF_HEAD, 'See {% xref to="s-1-01" number="bare" /%} and {% ntd id="n1" %}{% xref to="s-1-01" number="bare" /%}{% /ntd %}.', '', '{% rationale for="n1" visibility="external-facing" %}Why.{% /rationale %}', ''].join('\n');
      for (const mode of ['comments', 'footnotes'] as const) {
        const built = await createDocumentFromMarkdoc(twice, { notes: { mode } });
        expect(built.certificate.passed, mode).toBe(true);
        const projection = projectSourceText(twice, { notes: { mode } });
        expect(projection.crossReferences!.map((xref) => xref.shown), mode).toEqual(['1.01', '1.01']);
        const check = await notesCheck(twice, built.lowering.notes.settings, { ...projection, crossReferences: projection.crossReferences!.slice(0, 1) }, built.readback, built.docx);
        expect(check!.passed, mode).toBe(false);
        expect(check!.placed.mismatches, mode).toContain(mode === 'comments'
          ? 'comment 1 is on an anchor whose cross-references the source projection does not place'
          : 'footnote 1 (note 1) is on an anchor whose cross-references the source projection does not place');
      }

      // LibreOffice gets the bare field's cached result in its place; the comment range still spans it.
      const bare = await createDocumentFromMarkdoc(xrefSource('bare'));
      const copy = await bareReferenceRenderCopy(bare.docx);
      expect(copy.substitutedBareReferenceFields).toBe(1);
      expect(await paragraphTokens(copy.docx, 'Text ')).toEqual(['t:Text ', 'commentStart:3', 't:as adjusted under ', 't:1.01', 'commentEnd:3', 'commentReference:3', 't: here.']);
    },
  );
});

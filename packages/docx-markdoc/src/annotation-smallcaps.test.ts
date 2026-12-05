import { describe, expect } from 'vitest';
import JSZip from 'jszip';
import { buildSyntheticDocx, DocxDocument, parseXml } from '@usejunior/docx-core';
import { testAllure } from '../../docx-core/src/testing/allure-test.js';
import { compileMarkdoc } from './compile.js';
import { createDocumentFromMarkdoc } from './create/create.js';
import { pullCreationEdits } from './create/pull.js';
import { importDocxToMarkdoc } from './import.js';
import { requireMarkdoc } from './markdoc.js';

const TEST_FEATURE = 'admit-annotation-smallcaps';
const test = testAllure.epic('DOCX Markdoc').withLabels({
  feature: TEST_FEATURE,
  story: 'Issue 1622 small caps in footnote and comment bodies',
  severity: 'critical',
});
const smallCapsConformance = test.conformance({ spec: 'ECMA-376', edition: 5, part: 1, section: '17.3.2.33' });

// Builds, compiles and re-imports real DOCX packages; the explicit bound keeps a
// loaded full-suite run from tripping vitest's 5s default.
const LOAD_SENSITIVE_TIMEOUT_MS = 30_000;

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

/** The issue's synthetic repro. */
const REPRO = 'Text{% fnref id="n" /%}.\n\n{% footnote id="n" %}Plain {% smallcaps %}Note{% /smallcaps %}.{% /footnote %}';

type RunView = { text: string; smallCaps?: true; b?: true; u?: string };

function child(parent: Element, localName: string): Element | undefined {
  return Array.from(parent.childNodes).find((node): node is Element => node.nodeType === 1 && (node as Element).namespaceURI === W && (node as Element).localName === localName);
}

function runView(run: Element): RunView {
  const text = Array.from(run.getElementsByTagNameNS(W, 't')).map((node) => node.textContent ?? '').join('');
  const rPr = child(run, 'rPr');
  const smallCaps = rPr && child(rPr, 'smallCaps');
  // Only the "on" form is ever emitted: an explicit w:val would be a different shape.
  if (smallCaps && smallCaps.hasAttributeNS(W, 'val')) throw new Error(`unexpected w:smallCaps w:val on run "${text}"`);
  const u = rPr && child(rPr, 'u');
  return {
    text,
    ...(smallCaps ? { smallCaps: true as const } : {}),
    ...(rPr && child(rPr, 'b') ? { b: true as const } : {}),
    ...(u ? { u: u.getAttributeNS(W, 'val') ?? '' } : {}),
  };
}

/** Text runs of every real (non-separator) note in a part, read through the DOM. */
async function noteRuns(docx: Buffer, part: 'footnotes' | 'comments'): Promise<RunView[][]> {
  const file = (await JSZip.loadAsync(docx)).file(`word/${part}.xml`);
  if (!file) return [];
  const document = parseXml(await file.async('string'));
  const notes = Array.from(document.getElementsByTagNameNS(W, part === 'footnotes' ? 'footnote' : 'comment'))
    .filter((note) => !note.hasAttributeNS(W, 'type') || note.getAttributeNS(W, 'type') === 'normal');
  return notes.map((note) => Array.from(note.getElementsByTagNameNS(W, 'r')).map(runView).filter((run) => run.text.trim()));
}

/** Text runs of every body paragraph. */
async function bodyRuns(docx: Buffer): Promise<RunView[][]> {
  const document = parseXml(await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string'));
  return Array.from(document.getElementsByTagNameNS(W, 'p'))
    .map((paragraph) => Array.from(paragraph.getElementsByTagNameNS(W, 'r')).map(runView).filter((run) => run.text));
}

/** A one-paragraph document with a comment whose body is plain, small-caps and bold small-caps text. */
async function sourceWithSmallCapsComment(): Promise<Buffer> {
  const document = await DocxDocument.load(await buildSyntheticDocx({ paragraphs: ['Alpha beta gamma.'] }));
  document.insertParagraphBookmarks('annotation-smallcaps');
  const paragraphId = document.buildDocumentView().nodes[0]!.id;
  await document.addComment({
    paragraphId, start: 0, end: 5, author: 'Alice', initials: 'AL', text: 'See Defined Terms',
    body: [{ runs: [{ text: 'See ' }, { text: 'Defined', style: { smallCaps: true } }, { text: ' Terms', style: { smallCaps: true, bold: true } }] }],
  });
  return (await document.toBuffer({ cleanBookmarks: false })).buffer;
}

describe('Traceability: small caps in annotation bodies', () => {
  smallCapsConformance.openspec('[SDX-MDOC-NOTESMALLCAPS-01] a footnote holding small caps builds with w:smallCaps on exactly the tagged text')(
    'Scenario: a footnote holding small caps builds with w:smallCaps on exactly the tagged text',
    async () => {
      // The issue's repro: before #1622 this failed with INVALID_FOOTNOTE.
      const built = await createDocumentFromMarkdoc(REPRO);
      expect(built.certificate.passed).toBe(true);
      expect(await noteRuns(built.docx, 'footnotes')).toEqual([[{ text: 'Plain ' }, { text: 'Note', smallCaps: true }, { text: '.' }]]);
      expect((await bodyRuns(built.docx)).flat().some((run) => run.smallCaps)).toBe(false);

      // Small caps nest with bold and underline in a note, and a note's text reference to a small-caps heading
      // (whose cached result copies the heading's formatting) builds instead of XREF_TEXT_TARGET_UNSUPPORTED.
      const source = [
        '## {% smallcaps %}Scope{% /smallcaps %} Terms {% #scope %}',
        '',
        'Text{% fnref id="n" /%}.',
        '',
        '{% footnote id="n" %}See {% xref to="scope" show="text" /%}; **{% smallcaps %}Bold{% /smallcaps %}** and {% u %}{% smallcaps %}under{% /smallcaps %}{% /u %}.{% /footnote %}',
      ].join('\n');
      const nested = await createDocumentFromMarkdoc(source);
      expect(nested.certificate.passed).toBe(true);
      const [note] = await noteRuns(nested.docx, 'footnotes');
      expect(note).toContainEqual({ text: 'Scope', smallCaps: true });
      expect(note).toContainEqual({ text: 'Bold', smallCaps: true, b: true });
      expect(note).toContainEqual({ text: 'under', smallCaps: true, u: 'single' });
      expect(note!.filter((run) => run.smallCaps).map((run) => run.text)).toEqual(['Scope', 'Bold', 'under']);

      // A no-edit pull of the built document reports nothing to change.
      const pulled = await pullCreationEdits({ source: REPRO, base: built, edited: built.docx });
      expect(pulled.diagnostics).toEqual([]);
      expect(pulled.changes).toEqual([]);
      expect(pulled.complete).toBe(true);
      expect(pulled.pulledSource).toBeUndefined();
    },
    LOAD_SENSITIVE_TIMEOUT_MS,
  );

  smallCapsConformance.openspec('[SDX-MDOC-NOTESMALLCAPS-02] annotation import keeps small caps and compile writes them back')(
    'Scenario: annotation import keeps small caps and compile writes them back',
    async () => {
      // A created footnote: its canonical run keeps small caps, read from the source run.
      const built = await createDocumentFromMarkdoc(REPRO);
      const imported = await importDocxToMarkdoc(built.docx);
      const runs = imported.annotations[0]!.body[0]!.runs;
      expect(runs.map((run) => [run.text, run.style?.smallCaps === true])).toEqual([['Plain ', false], ['Note', true], ['.', false]]);
      expect(imported.markdoc).toMatch(/\{% annotation-run [^%]*smallcaps=true[^%]*%\}Note\{% \/annotation-run %\}/u);
      expect(imported.markdoc.match(/smallcaps=true/gu)).toHaveLength(1);

      // Parsing the Markdoc gives the same canonical runs back.
      const parsed = requireMarkdoc(imported.markdoc);
      expect(parsed.annotations[0]!.body[0]!.runs.map((run) => run.style?.smallCaps === true)).toEqual([false, true, false]);

      // Projected as a comment, the small-caps run is written with w:smallCaps.
      const asComment = await compileMarkdoc(imported.anchoredSource, imported.markdoc.replace(
        'source-presentation="footnote"', 'source-presentation="footnote" presentation="comment"',
      ));
      expect((await noteRuns(asComment.tracked, 'comments')).flat().filter((run) => run.smallCaps)).toEqual([{ text: 'Note', smallCaps: true }]);

      // A comment holding direct small caps re-projects as a footnote and as a comment, and re-imports unchanged.
      const commentSource = await sourceWithSmallCapsComment();
      const commentImport = await importDocxToMarkdoc(commentSource);
      expect(commentImport.markdoc).toContain('{% annotation-run smallcaps=true %}Defined{% /annotation-run %}{% annotation-run bold=true smallcaps=true %}&#32;Terms{% /annotation-run %}');
      for (const presentation of ['footnote', 'comment'] as const) {
        const compiled = await compileMarkdoc(commentImport.anchoredSource, commentImport.markdoc.replace(
          'source-presentation="comment"', `source-presentation="comment" presentation="${presentation}"`,
        ));
        const part = presentation === 'footnote' ? 'footnotes' : 'comments';
        expect((await noteRuns(compiled.tracked, part)).flat().filter((run) => run.smallCaps)).toEqual([
          { text: 'Defined', smallCaps: true }, { text: ' Terms', smallCaps: true, b: true },
        ]);
        const reimported = await importDocxToMarkdoc(compiled.tracked);
        expect(reimported.annotations[0]!.body[0]!.runs.filter((run) => run.style?.smallCaps).map((run) => run.text)).toEqual(['Defined', ' Terms']);
      }
    },
    LOAD_SENSITIVE_TIMEOUT_MS,
  );

  smallCapsConformance.openspec('[SDX-MDOC-NOTESMALLCAPS-03] inherited and explicitly-off small caps round-trip and literal tag text stays text')(
    'Scenario: inherited and explicitly-off small caps round-trip and literal tag text stays text',
    async () => {
      // A footnote run whose character style turns small caps on (`on`), and one that turns it off directly over that style (`off`).
      const built = await createDocumentFromMarkdoc('Text{% fnref id="n" /%}.\n\n{% footnote id="n" %}Plain Note.{% /footnote %}');
      const zip = await JSZip.loadAsync(built.docx);
      const footnotesXml = await zip.file('word/footnotes.xml')!.async('string');
      const plain = '<w:r><w:t xml:space="preserve">Plain Note.</w:t></w:r>';
      expect(footnotesXml.split(plain)).toHaveLength(2);
      zip.file('word/footnotes.xml', footnotesXml.replace(plain, [
        '<w:r><w:rPr><w:rStyle w:val="SmallCapsTerm"/></w:rPr><w:t xml:space="preserve">Styled </w:t></w:r>',
        '<w:r><w:rPr><w:rStyle w:val="SmallCapsTerm"/><w:smallCaps w:val="0"/></w:rPr><w:t xml:space="preserve">off</w:t></w:r>',
      ].join('')));
      const stylesXml = await zip.file('word/styles.xml')!.async('string');
      zip.file('word/styles.xml', stylesXml.replace('</w:styles>', '<w:style w:type="character" w:styleId="SmallCapsTerm"><w:name w:val="Small Caps Term"/><w:rPr><w:smallCaps/></w:rPr></w:style></w:styles>'));
      const styled = await zip.generateAsync({ type: 'nodebuffer' });

      // read_file's footnote tagged_text is unchanged: small caps travel on the run, not as a text tag.
      const footnotes = await (await DocxDocument.load(styled)).getFootnotes();
      expect(footnotes.flatMap((note) => note.paragraphs.map((paragraph) => paragraph.tagged_text)).join('')).not.toContain('smallcaps');

      const imported = await importDocxToMarkdoc(styled);
      expect(imported.annotations[0]!.body[0]!.runs).toEqual([
        { text: 'Styled ', style: expect.objectContaining({ styleId: 'SmallCapsTerm', smallCaps: true }) },
        { text: 'off', style: expect.objectContaining({ styleId: 'SmallCapsTerm', smallCaps: false }) },
      ]);
      expect(imported.markdoc).toMatch(/\{% annotation-run [^%]*smallcaps=false[^%]*%\}off\{% \/annotation-run %\}/u);
      expect(requireMarkdoc(imported.markdoc).annotations[0]!.body[0]!.runs.map((run) => run.style?.smallCaps)).toEqual([true, false]);

      // Projected as a comment, then that comment projected as a footnote: the off stays an explicit w:val="0" and re-imports as off.
      const asComment = await compileMarkdoc(imported.anchoredSource, imported.markdoc.replace(
        'source-presentation="footnote"', 'source-presentation="footnote" presentation="comment"',
      ));
      const offRun = (xml: string) => /<w:r>(?:(?!<\/w:r>).)*?>off<\/w:t><\/w:r>/su.exec(xml)?.[0] ?? '';
      const commentsXml = await (await JSZip.loadAsync(asComment.tracked)).file('word/comments.xml')!.async('string');
      expect(offRun(commentsXml)).toContain('<w:smallCaps w:val="0"/>');
      const commentImport = await importDocxToMarkdoc(asComment.tracked);
      expect(commentImport.annotations[0]!.body[0]!.runs.map((run) => [run.text, run.style?.smallCaps])).toEqual([['Styled ', true], ['off', false]]);
      const asFootnote = await compileMarkdoc(commentImport.anchoredSource, commentImport.markdoc.replace(
        'source-presentation="comment"', 'source-presentation="comment" presentation="footnote"',
      ));
      const projectedFootnotes = await (await JSZip.loadAsync(asFootnote.tracked)).file('word/footnotes.xml')!.async('string');
      expect(offRun(projectedFootnotes)).toContain('<w:smallCaps w:val="0"/>');
      const footnoteImport = await importDocxToMarkdoc(asFootnote.tracked);
      expect(footnoteImport.annotations[0]!.body[0]!.runs.map((run) => [run.text, run.style?.smallCaps])).toEqual([['Styled ', true], ['off', false]]);

      // Small caps is a toggle: a paragraph style and a character style that both set it cancel. Projection keeps the
      // character style but not the paragraph, so the off is kept explicitly and the text does not turn small caps on.
      const cancelBase = await JSZip.loadAsync(built.docx);
      const cancelFootnotes = await cancelBase.file('word/footnotes.xml')!.async('string');
      cancelBase.file('word/footnotes.xml', cancelFootnotes
        .replace(/w:pStyle w:val="FootnoteText"/gu, 'w:pStyle w:val="CancelSmallCaps"')
        .replace(plain, '<w:r><w:rPr><w:rStyle w:val="CapsChar"/></w:rPr><w:t xml:space="preserve">Plain Note.</w:t></w:r>'));
      const cancelStyles = await cancelBase.file('word/styles.xml')!.async('string');
      cancelBase.file('word/styles.xml', cancelStyles.replace('</w:styles>', [
        '<w:style w:type="paragraph" w:styleId="CancelSmallCaps"><w:name w:val="Cancel Small Caps"/><w:rPr><w:smallCaps/></w:rPr></w:style>',
        '<w:style w:type="character" w:styleId="CapsChar"><w:name w:val="Caps Char"/><w:rPr><w:smallCaps/></w:rPr></w:style></w:styles>',
      ].join('')));
      const cancelImport = await importDocxToMarkdoc(await cancelBase.generateAsync({ type: 'nodebuffer' }));
      expect(cancelImport.annotations[0]!.body[0]!.runs).toEqual([
        { text: 'Plain Note.', style: expect.objectContaining({ styleId: 'CapsChar', smallCaps: false }) },
      ]);
      const cancelComment = await compileMarkdoc(cancelImport.anchoredSource, cancelImport.markdoc.replace(
        'source-presentation="footnote"', 'source-presentation="footnote" presentation="comment"',
      ));
      const cancelCommentsXml = await (await JSZip.loadAsync(cancelComment.tracked)).file('word/comments.xml')!.async('string');
      expect(cancelCommentsXml).toMatch(/<w:rStyle w:val="CapsChar"\/>(?:(?!<\/w:r>).)*<w:smallCaps w:val="0"\/>(?:(?!<\/w:r>).)*Plain Note\./su);
      expect((await importDocxToMarkdoc(cancelComment.tracked)).annotations[0]!.body[0]!.runs.map((run) => run.style?.smallCaps)).toEqual([false]);

      // Characters that look like a tag are text: a comment typed as "<smallcaps>Note</smallcaps>" imports as that text, without small caps.
      const literal = await DocxDocument.load(await buildSyntheticDocx({ paragraphs: ['Alpha beta gamma.'] }));
      literal.insertParagraphBookmarks('annotation-smallcaps-literal');
      await literal.addComment({
        paragraphId: literal.buildDocumentView().nodes[0]!.id, start: 0, end: 5, author: 'Alice', initials: 'AL',
        text: 'See <smallcaps>Note</smallcaps> end.',
      });
      const literalImport = await importDocxToMarkdoc((await literal.toBuffer({ cleanBookmarks: false })).buffer);
      expect(literalImport.annotations[0]!.body[0]!.runs).toEqual([{ text: 'See <smallcaps>Note</smallcaps> end.' }]);
    },
    LOAD_SENSITIVE_TIMEOUT_MS,
  );
});

/** Text typed into a comment or footnote that looks like each formatting tag family `tagged_text` uses. */
const LITERAL_TAG_TEXTS = [
  'Use <b>bold</b> and <u>x</u> here.',
  'An <i>aside</i> and a stray </b> tag.',
  'Mark <highlight color="green">this</highlight> and <highlight>that</highlight>.',
  'Set <font color="FF0000" size="14">red</font> or <font face="Serif">serif</font> text.',
];
const LITERAL_TAG_TEXT = LITERAL_TAG_TEXTS.join(' ');

/** Runs that mix literal tag text with real formatting, in a body written through the generator. */
const MIXED_RUNS = [
  { text: '<b>', style: { bold: true } },
  { text: ' plain <i> ' },
  { text: 'under</u>', style: { underline: true, highlight: 'green' as const } },
  { text: ' <font size="9">', style: { italic: true, color: 'FF0000', fontSizeHalfPoints: 28 } },
];

/** A one-paragraph document holding a comment or a footnote with the given text or body. */
async function sourceWithAnnotation(kind: 'comment' | 'footnote', text: string, body?: Array<{ runs: typeof MIXED_RUNS }>): Promise<Buffer> {
  const document = await DocxDocument.load(await buildSyntheticDocx({ paragraphs: ['Alpha beta gamma.'] }));
  document.insertParagraphBookmarks(`annotation-literal-${kind}`);
  const paragraphId = document.buildDocumentView().nodes[0]!.id;
  if (kind === 'comment') {
    await document.addComment({ paragraphId, start: 0, end: 5, author: 'Alice', initials: 'AL', text, ...(body ? { body } : {}) });
  } else {
    await document.addFootnote({ paragraphId, visibleOffset: 5, text, ...(body ? { presentation: { body } } : {}) });
  }
  return (await document.toBuffer({ cleanBookmarks: false })).buffer;
}

/** The text and inline formatting of each run, without the properties a footnote paragraph style contributes. */
function formattingOf(runs: ReadonlyArray<{ text: string; style?: Record<string, unknown> }>): Array<Record<string, unknown>> {
  return runs.map((run) => {
    const { bold, italic, underline, highlight, color, smallCaps } = run.style ?? {};
    return Object.fromEntries(Object.entries({ text: run.text, bold, italic, underline, highlight, color, smallCaps }).filter(([, value]) => value !== undefined));
  });
}

/** Import, then project every annotation as `presentation` and import the result again. */
async function projectAndReimport(source: Buffer, presentation: 'comment' | 'footnote') {
  const imported = await importDocxToMarkdoc(source);
  const compiled = await compileMarkdoc(imported.anchoredSource, imported.markdoc.replace(
    /source-presentation="(comment|footnote)"/u, (match) => `${match} presentation="${presentation}"`,
  ));
  return { imported, compiled, reimported: await importDocxToMarkdoc(compiled.tracked) };
}

const literalTagTest = testAllure.epic('DOCX Markdoc').withLabels({
  feature: TEST_FEATURE,
  story: 'Issue 1637 literal tag text in comment and footnote bodies',
  severity: 'critical',
});

describe('Traceability: literal tag text in annotation bodies', () => {
  literalTagTest.openspec('[SDX-MDOC-NOTESMALLCAPS-03] inherited and explicitly-off small caps round-trip and literal tag text stays text')(
    'Scenario: comment and footnote text that looks like a b, i, u, highlight or font tag imports as that text and round-trips',
    async () => {
      // The issue's repro first: before #1637 its tags became bold and underline and the tag characters were lost.
      const repro = await importDocxToMarkdoc(await sourceWithAnnotation('comment', LITERAL_TAG_TEXTS[0]!));
      expect(repro.annotations[0]!.body).toEqual([{ runs: [{ text: 'Use <b>bold</b> and <u>x</u> here.' }] }]);

      const text = LITERAL_TAG_TEXT;
      for (const kind of ['comment', 'footnote'] as const) {
        const source = await sourceWithAnnotation(kind, text);
        const imported = await importDocxToMarkdoc(source);
        const [paragraph] = imported.annotations[0]!.body;
        // One run holding the text verbatim, with no formatting the tag characters would have meant.
        expect(formattingOf(paragraph!.runs)).toEqual([{ text }]);
        if (kind === 'comment') expect(paragraph!.runs).toEqual([{ text }]);
        expect(requireMarkdoc(imported.markdoc).annotations[0]!.body[0]!.runs.map((run) => run.text).join('')).toBe(text);

        for (const presentation of ['comment', 'footnote'] as const) {
          const { compiled, reimported } = await projectAndReimport(source, presentation);
          const projected = await DocxDocument.load(compiled.tracked);
          const written = presentation === 'comment'
            ? (await projected.getComments()).flatMap((comment) => comment.paragraphs.map((item) => item.text))
            : (await projected.getFootnotes()).flatMap((note) => note.paragraphs.map((item) => item.text));
          expect(written.join('').trim()).toBe(text);
          expect(formattingOf(reimported.annotations[0]!.body[0]!.runs)).toEqual([{ text }]);
        }
      }
    },
    LOAD_SENSITIVE_TIMEOUT_MS * 2,
  );

  literalTagTest.openspec('[SDX-MDOC-NOTESMALLCAPS-03] inherited and explicitly-off small caps round-trip and literal tag text stays text')(
    'Scenario: real run formatting beside literal tag text imports per run and round-trips through comments and footnotes',
    async () => {
      const expected = formattingOf(MIXED_RUNS);
      for (const kind of ['comment', 'footnote'] as const) {
        const source = await sourceWithAnnotation(kind, MIXED_RUNS.map((run) => run.text).join(''), [{ runs: MIXED_RUNS }]);
        const imported = await importDocxToMarkdoc(source);
        const runs = imported.annotations[0]!.body[0]!.runs;
        expect(formattingOf(runs)).toEqual(expected);
        expect(runs.at(-1)!.style?.fontSizeHalfPoints).toBe(28);
        if (kind === 'comment') expect(runs).toEqual(MIXED_RUNS);
        expect(formattingOf(requireMarkdoc(imported.markdoc).annotations[0]!.body[0]!.runs)).toEqual(expected);

        for (const presentation of ['comment', 'footnote'] as const) {
          const { reimported } = await projectAndReimport(source, presentation);
          const reimportedRuns = reimported.annotations[0]!.body[0]!.runs;
          expect(formattingOf(reimportedRuns)).toEqual(expected);
          expect(reimportedRuns.at(-1)!.style?.fontSizeHalfPoints).toBe(28);
        }
      }
    },
    LOAD_SENSITIVE_TIMEOUT_MS * 2,
  );
});

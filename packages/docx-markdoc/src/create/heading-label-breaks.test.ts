import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { afterEach, describe, expect } from 'vitest';
import { parseXml, serializeXml } from '@usejunior/docx-core';
import { testAllure } from '../../../docx-core/src/testing/allure-test.js';
import { commandHelp } from '../cli-help.js';
import { lintCreationSource } from './cli-create.js';
import { createDocumentFromMarkdoc, headingFormatsCheck } from './create.js';
import { comparePdfWords, projectSourceText } from './oracle.js';
import { resolveCreationProfile } from './profile.js';
import { pullCreationEdits } from './pull.js';
import { readCreatedDocx } from './readback.js';

const TEST_FEATURE = 'add-created-heading-label-breaks';
const test = testAllure
  .epic('DOCX Markdoc')
  .withLabels({
    feature: TEST_FEATURE,
    story: 'Issue 1783 Article label and heading text on separate lines from the style profile',
    severity: 'critical',
  })
  .conformance({ spec: 'ECMA-376', edition: 5, part: 1, section: '17.9.28' })
  .conformance({ spec: 'ECMA-376', edition: 5, part: 1, section: '17.3.3.1' });

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

/** The issue's profile: Articles centred, in capitals, not bold, the label on its own line. */
const PROFILE = { headingFormats: { 1: { align: 'center', caps: true, bold: false, labelBreak: 'line' } } };

/** Two Articles with Sections, a table of contents, and number cross-references to an Article and a Section. */
const AGREEMENT = [
  '---',
  'heading-numbers: legal',
  '---',
  '# Services Agreement',
  '',
  '{% toc /%}',
  '',
  '## Definitions {% #art-def %}',
  '',
  '### Defined Terms',
  '',
  'Capitalised terms have the meanings given here.',
  '',
  '## Miscellaneous {% #art-misc %}',
  '',
  '### Notices {% #sec-notices %}',
  '',
  'Notices are governed by {% xref to="art-misc" /%}, {% xref to="sec-notices" /%} and Article {% xref to="art-def" number="bare" /%}.',
  '',
].join('\n');

const elements = (parent: Element | undefined, name: string): Element[] => (parent ? Array.from(parent.childNodes).filter((node): node is Element => node.nodeType === 1 && (node as Element).localName === name) : []);
const first = (parent: Element | undefined, name: string): Element | undefined => elements(parent, name)[0];
const val = (element: Element | undefined): string | undefined => (element ? (element.getAttributeNS(W, 'val') ?? '') : undefined);

async function part(docx: Buffer, name: string): Promise<Document> {
  return parseXml(await (await JSZip.loadAsync(docx)).file(name)!.async('string'));
}

/** A copy of a DOCX with one part changed through the DOM. */
async function withPart(docx: Buffer, name: string, change: (document: Document) => void): Promise<Buffer> {
  const zip = await JSZip.loadAsync(docx);
  const document = parseXml(await zip.file(name)!.async('string'));
  change(document);
  zip.file(name, serializeXml(document));
  return zip.generateAsync({ type: 'nodebuffer' });
}

/**
 * Each body paragraph in `style`, as the sequence of its content children: `bookmarkStart`, `br`, `t:<text>`,
 * `bookmarkEnd`, and `field` for each field character, so the order of the break, the text and the bookmark shows.
 */
async function contentOf(docx: Buffer, style: string): Promise<string[][]> {
  const document = await part(docx, 'word/document.xml');
  return Array.from(document.getElementsByTagNameNS(W, 'p'))
    .filter((paragraph) => val(first(first(paragraph, 'pPr'), 'pStyle')) === style)
    .map((paragraph) => Array.from(paragraph.childNodes).filter((node): node is Element => node.nodeType === 1).flatMap((node) => {
      if (node.localName === 'bookmarkStart' || node.localName === 'bookmarkEnd') return [node.localName];
      if (node.localName !== 'r') return [];
      return Array.from(node.childNodes).filter((child): child is Element => child.nodeType === 1).flatMap((child) => {
        if (child.localName === 'br') return ['br'];
        if (child.localName === 't') return [`t:${child.textContent ?? ''}`];
        if (child.localName === 'fldChar') return ['field'];
        return [];
      });
    }));
}

/** Replace the first `w:br` with a `w:t` holding a newline: text, not a break, though it reads back the same. */
function newlineInText(document: Document): void {
  const br = document.getElementsByTagNameNS(W, 'br')[0]!;
  const t = document.createElementNS(W, 'w:t');
  t.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve');
  t.textContent = '\n';
  br.parentNode!.replaceChild(t, br);
}

/** The legal heading definition's level linked to `style` (Heading1 or Heading2). */
const levelFor = (numbering: Document, style: string) => Array.from(numbering.getElementsByTagNameNS(W, 'lvl')).find((lvl) => val(first(lvl, 'pStyle')) === style)!;

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe('Traceability: Article label and heading text on separate lines in created documents', () => {
  test.openspec('[SDX-MDOC-LABELBREAK-01] an Article label stands on its own line over its heading text in one live paragraph')(
    'Scenario: an Article label stands on its own line over its heading text in one live paragraph',
    async () => {
      const created = await createDocumentFromMarkdoc(AGREEMENT, { profile: PROFILE });
      expect(created.certificate.passed).toBe(true);
      expect(Object.entries(created.certificate.checks).filter(([, check]) => !check.passed)).toEqual([]);

      // The Article level has no suffix; the Section level keeps its space.
      const numbering = await part(created.docx, 'word/numbering.xml');
      expect(val(first(levelFor(numbering, 'Heading1'), 'suff'))).toBe('nothing');
      expect(val(first(levelFor(numbering, 'Heading1'), 'lvlText'))).toBe('ARTICLE %1');
      expect(val(first(levelFor(numbering, 'Heading2'), 'suff'))).toBe('space');

      // Each Article paragraph starts with a line break, then its text, inside its bookmark; the TC entry follows it.
      const articles = await contentOf(created.docx, 'Heading1');
      expect(articles.map((content) => content.filter((item) => item !== 'field'))).toEqual([
        ['bookmarkStart', 'br', 't:Definitions', 'bookmarkEnd'],
        ['bookmarkStart', 'br', 't:Miscellaneous', 'bookmarkEnd'],
      ]);
      // A Section paragraph has no break.
      expect((await contentOf(created.docx, 'Heading2')).every((content) => !content.includes('br'))).toBe(true);

      // The read-back keeps every word, the break read as a line break before the heading text.
      expect(created.readback.paragraphs).toEqual([
        'Services Agreement',
        'ARTICLE I Definitions',
        'Section 1.01 Defined Terms',
        'ARTICLE II Miscellaneous',
        'Section 2.01 Notices',
        '\nDefinitions',
        'Defined Terms',
        'Capitalised terms have the meanings given here.',
        '\nMiscellaneous',
        'Notices',
        'Notices are governed by ARTICLE II, Section 2.01 and Article I.',
      ]);

      // The table of contents lists each Article as its label, a space and its heading as written, with no break.
      expect(created.readback.tableOfContents?.tcEntries.map((entry) => entry.text)).toEqual(['ARTICLE I Definitions', 'Section 1.01 Defined Terms', 'ARTICLE II Miscellaneous', 'Section 2.01 Notices']);
      expect(created.readback.tableOfContents?.entries.map((entry) => entry.text)).toEqual(['ARTICLE I Definitions', 'Section 1.01 Defined Terms', 'ARTICLE II Miscellaneous', 'Section 2.01 Notices']);
      expect((await contentOf(created.docx, 'TOC1')).every((content) => !content.includes('br'))).toBe(true);

      // The number cross-references read as without the key.
      expect(created.certificate.checks.crossReferences?.passed).toBe(true);
      expect(created.readback.crossReferences?.map((reference) => reference.text)).toEqual(['ARTICLE II', 'Section 2.01', 'I']);

      // A page-numbered table of contents caches its page numbers on the same entries.
      const paged = await createDocumentFromMarkdoc(AGREEMENT.replace('{% toc /%}', '{% toc page-numbers=true /%}'), { profile: PROFILE, tableOfContentsPages: ['1', '1', '2', '2'] });
      expect(paged.certificate.passed).toBe(true);
      expect(paged.readback.tableOfContents?.entries.map((entry) => [entry.text, entry.pageReference?.result])).toEqual([
        ['ARTICLE I Definitions\t1', '1'],
        ['Section 1.01 Defined Terms\t1', '1'],
        ['ARTICLE II Miscellaneous\t2', '2'],
        ['Section 2.01 Notices\t2', '2'],
      ]);

      // The key works on level 2 as well: "Section 1.01" over its heading.
      const sections = await createDocumentFromMarkdoc(AGREEMENT, { profile: { headingFormats: { 2: { labelBreak: 'line' } } } });
      expect(sections.certificate.passed).toBe(true);
      expect(val(first(levelFor(await part(sections.docx, 'word/numbering.xml'), 'Heading2'), 'suff'))).toBe('nothing');
      expect(sections.readback.paragraphs).toContain('\nDefined Terms');
      expect(sections.readback.paragraphs).toContain('Miscellaneous');

      expect(commandHelp('create')).toContain('labelBreak');
    },
  );

  test.openspec('[SDX-MDOC-LABELBREAK-02] invalid values, run-in levels and text cross-references fail closed; unnumbered headings are unchanged')(
    'Scenario: invalid values, run-in levels and text cross-references fail closed; unnumbered headings are unchanged',
    async () => {
      for (const labelBreak of ['yes', true, null, 'tab', 'Line']) {
        await expect(createDocumentFromMarkdoc(AGREEMENT, { profile: { headingFormats: { 1: { labelBreak } } } }), JSON.stringify(labelBreak)).rejects.toMatchObject({ code: 'INVALID_CREATION_PROFILE', message: expect.stringContaining('labelBreak must be "none" or "line"') });
      }
      await expect(createDocumentFromMarkdoc(AGREEMENT, { profile: { headingFormats: { 2: { runIn: true, labelBreak: 'line' } } } })).rejects.toMatchObject({ code: 'INVALID_CREATION_PROFILE', message: expect.stringContaining('runIn: true and labelBreak: "line"') });
      // runIn false beside a label break, and an explicit "none", are accepted; "none" changes nothing.
      expect((await createDocumentFromMarkdoc(AGREEMENT, { profile: { headingFormats: { 1: { runIn: false, labelBreak: 'line' } } } })).certificate.passed).toBe(true);
      const none = await createDocumentFromMarkdoc(AGREEMENT, { profile: { headingFormats: { 1: { labelBreak: 'none' } } } });
      const house = await createDocumentFromMarkdoc(AGREEMENT);
      expect(await (await JSZip.loadAsync(none.docx)).file('word/numbering.xml')!.async('string')).toBe(await (await JSZip.loadAsync(house.docx)).file('word/numbering.xml')!.async('string'));
      expect(none.readback.paragraphs).toEqual(house.readback.paragraphs);

      // A text cross-reference cannot name a heading whose paragraph starts with the break, in create and in the lint alike.
      const textReference = AGREEMENT.replace('{% xref to="art-misc" /%}', '{% xref to="art-misc" show="text" /%}');
      await expect(createDocumentFromMarkdoc(textReference, { profile: PROFILE })).rejects.toMatchObject({ code: 'XREF_TEXT_TARGET_UNSUPPORTED', message: expect.stringContaining('labelBreak') });
      const directory = await mkdtemp(path.join(tmpdir(), 'heading-label-breaks-'));
      directories.push(directory);
      await writeFile(path.join(directory, 'source.mdoc'), textReference);
      await writeFile(path.join(directory, 'profile.json'), JSON.stringify(PROFILE));
      await expect(lintCreationSource(path.join(directory, 'source.mdoc'), { profilePath: path.join(directory, 'profile.json') })).rejects.toMatchObject({ code: 'XREF_TEXT_TARGET_UNSUPPORTED' });
      // A text reference to a Section of a level without the key still works.
      const sectionText = AGREEMENT.replace('{% xref to="sec-notices" /%}', '{% xref to="sec-notices" show="text" /%}');
      expect((await createDocumentFromMarkdoc(sectionText, { profile: PROFILE })).readback.paragraphs.at(-1)).toBe('Notices are governed by ARTICLE II, Notices and Article I.');

      // Without heading numbers there is no label: no break, no numbering, and a text reference to the heading works.
      const unnumbered = ['# Letter', '', '## Background {% #background %}', '', 'As set out in {% xref to="background" show="text" /%}.', ''].join('\n');
      const plain = await createDocumentFromMarkdoc(unnumbered, { profile: PROFILE });
      expect(plain.certificate.passed).toBe(true);
      expect(plain.readback.paragraphs).toEqual(['Letter', 'Background', 'As set out in Background.']);
      expect((await contentOf(plain.docx, 'Heading1')).every((content) => !content.includes('br'))).toBe(true);
    },
  );

  test.openspec('[SDX-MDOC-LABELBREAK-03] verification expects the label words, the heading words and the break from the profile')(
    'Scenario: verification expects the label words, the heading words and the break from the profile',
    async () => {
      const source = ['---', 'heading-numbers: legal', '---', '## Miscellaneous', '', '### Notices', '', 'Notices go to the addresses below.', ''].join('\n');
      const created = await createDocumentFromMarkdoc(source, { profile: PROFILE });
      expect(created.certificate.passed).toBe(true);
      expect(created.certificate.checks.headingFormats?.passed).toBe(true);

      // The PDF shows the label, then the heading in capitals on the next line; a label run into its heading fails.
      const projection = projectSourceText(source, { reader: 'libreoffice', profile: PROFILE });
      expect(projection.body.map((entry) => [entry.marker, entry.text])).toEqual([
        ['ARTICLE I', 'Miscellaneous'],
        ['Section 1.01', 'Notices'],
        [undefined, 'Notices go to the addresses below.'],
      ]);
      const page = (article: string) => [`${article}\nSection 1.01 Notices\nNotices go to the addresses below.\n`];
      expect(comparePdfWords(projection, page('ARTICLE I\nMISCELLANEOUS')).passed).toBe(true);
      expect(comparePdfWords(projection, page('ARTICLE IMISCELLANEOUS')).passed).toBe(false);

      // The headingFormats check reads the label level's suffix ...
      const profile = resolveCreationProfile(PROFILE);
      const spaced = await readCreatedDocx(await withPart(created.docx, 'word/numbering.xml', (numbering) => {
        first(levelFor(numbering, 'Heading1'), 'suff')!.setAttributeNS(W, 'w:val', 'space');
      }));
      expect(headingFormatsCheck(profile, spaced, true)!.mismatches).toEqual([{ level: '1', part: 'layout', expected: 'ind(none) label.ind(firstLine=0 left=0) suff=nothing', actual: 'ind(none) label.ind(firstLine=0 left=0) suff=space' }]);
      // ... and the break at the start of each heading paragraph of the level.
      const unbroken = await readCreatedDocx(await withPart(created.docx, 'word/document.xml', (document) => {
        const br = document.getElementsByTagNameNS(W, 'br')[0]!;
        br.parentNode!.parentNode!.removeChild(br.parentNode!);
      }));
      expect(headingFormatsCheck(profile, unbroken, true)!.mismatches).toEqual([{ level: '1', part: 'labelBreak', expected: 'line', actual: 'none' }]);
      // A page or column break in its place is not the label's line break.
      for (const type of ['page', 'column']) {
        const typed = await readCreatedDocx(await withPart(created.docx, 'word/document.xml', (document) => {
          document.getElementsByTagNameNS(W, 'br')[0]!.setAttributeNS(W, 'w:type', type);
        }));
        expect(headingFormatsCheck(profile, typed, true)!.mismatches, type).toEqual([{ level: '1', part: 'labelBreak', expected: 'line', actual: `line in 0 of 1, ${type} break` }]);
      }
      // A newline inside w:t reads back the same but is no break: LibreOffice runs the label into the heading.
      const textual = await readCreatedDocx(await withPart(created.docx, 'word/document.xml', newlineInText));
      expect(textual.paragraphs[0]).toBe('\nMiscellaneous');
      expect(headingFormatsCheck(profile, textual, true)!.mismatches).toEqual([{ level: '1', part: 'labelBreak', expected: 'line', actual: 'line in 0 of 1, newline not from a leading w:br' }]);
      // Nor is a break that other run content (a w:cr) precedes.
      const carriage = await readCreatedDocx(await withPart(created.docx, 'word/document.xml', (document) => {
        const br = document.getElementsByTagNameNS(W, 'br')[0]!;
        br.parentNode!.insertBefore(document.createElementNS(W, 'w:cr'), br);
      }));
      expect(headingFormatsCheck(profile, carriage, true)!.mismatches).toEqual([{ level: '1', part: 'labelBreak', expected: 'line', actual: 'line in 0 of 1, newline not from a leading w:br' }]);
      // An explicit textWrapping type is a line break.
      const wrapping = await readCreatedDocx(await withPart(created.docx, 'word/document.xml', (document) => {
        document.getElementsByTagNameNS(W, 'br')[0]!.setAttributeNS(W, 'w:type', 'textWrapping');
      }));
      expect(headingFormatsCheck(profile, wrapping, true)!.passed).toBe(true);
      // A break where the profile asks for none fails too.
      const house = resolveCreationProfile({ headingFormats: { 1: { align: 'center' } } });
      expect(headingFormatsCheck(house, created.readback, true)!.mismatches).toEqual(expect.arrayContaining([{ level: '1', part: 'labelBreak', expected: 'none', actual: 'line' }]));
    },
  );

  test.openspec('[SDX-MDOC-LABELBREAK-04] pull reads the break as part of the label')(
    'Scenario: pull reads the break as part of the label',
    async () => {
      const source = ['---', 'heading-numbers: legal', '---', '', '## Interpretation', '', '### Headings', '', 'Headings are for convenience only.', ''].join('\n');
      const base = await createDocumentFromMarkdoc(source, { profile: PROFILE });
      expect(await pullCreationEdits({ source, profile: PROFILE, base, edited: base.docx })).toMatchObject({ complete: true, diagnostics: [], changes: [] });

      // An edit to the heading text pulls as it does without the break, and the pulled source builds the break again.
      const retitled = await withPart(base.docx, 'word/document.xml', (document) => {
        const text = Array.from(document.getElementsByTagNameNS(W, 't')).find((node) => node.textContent === 'Interpretation')!;
        text.textContent = 'Construction';
      });
      const pulled = await pullCreationEdits({ source, profile: PROFILE, base, edited: retitled });
      expect(pulled.diagnostics).toEqual([]);
      expect(pulled.pulledSource).toBe(source.replace('## Interpretation', '## Construction'));
      expect((await createDocumentFromMarkdoc(pulled.pulledSource!, { profile: PROFILE })).readback.paragraphs[0]).toBe('\nConstruction');

      // A break removed in Word is reported, not carried.
      const unbroken = await withPart(base.docx, 'word/document.xml', (document) => {
        const br = document.getElementsByTagNameNS(W, 'br')[0]!;
        br.parentNode!.parentNode!.removeChild(br.parentNode!);
      });
      const removed = await pullCreationEdits({ source, profile: PROFILE, base, edited: unbroken });
      expect(removed.complete).toBe(false);
      expect(removed.diagnostics).toEqual([expect.objectContaining({ code: 'PULL_PARAGRAPH_FORMATTING', paragraph: 1 })]);

      // A page or column break, or a newline inside w:t, in place of the line break is not read as the label's: pull reports it.
      for (const type of ['page', 'column', 'text']) {
        const typed = await withPart(base.docx, 'word/document.xml', (document) => {
          if (type === 'text') newlineInText(document);
          else document.getElementsByTagNameNS(W, 'br')[0]!.setAttributeNS(W, 'w:type', type);
        });
        const result = await pullCreationEdits({ source, profile: PROFILE, base, edited: typed });
        expect(result.complete, type).toBe(false);
        expect(result.diagnostics.length, type).toBeGreaterThan(0);
      }

      // A bookmark moved from before the break to after it changes what it covers: pull reports it.
      const anchored = source.replace('## Interpretation', '## Interpretation {% #art-int %}');
      const anchoredBase = await createDocumentFromMarkdoc(anchored, { profile: PROFILE });
      const moved = await withPart(anchoredBase.docx, 'word/document.xml', (document) => {
        const start = document.getElementsByTagNameNS(W, 'bookmarkStart')[0]!;
        const breakRun = document.getElementsByTagNameNS(W, 'br')[0]!.parentNode!;
        breakRun.parentNode!.insertBefore(start, breakRun.nextSibling);
      });
      const bookmarkMoved = await pullCreationEdits({ source: anchored, profile: PROFILE, base: anchoredBase, edited: moved });
      expect(bookmarkMoved.complete).toBe(false);
      expect(bookmarkMoved.diagnostics).toEqual([expect.objectContaining({ code: 'PULL_BOOKMARKS_CHANGED' })]);
    },
  );
});

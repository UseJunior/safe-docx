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

const TEST_FEATURE = 'add-created-unnumbered-heading-formats';
const test = testAllure
  .epic('DOCX Markdoc')
  .withLabels({
    feature: TEST_FEATURE,
    story: 'Issue 1796 unnumbered # headings formatted apart from the document title',
    severity: 'critical',
  })
  .conformance({ spec: 'ECMA-376', edition: 5, part: 1, section: '17.7.4.17' })
  .conformance({ spec: 'ECMA-376', edition: 5, part: 1, section: '17.3.2.38' });

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

/** The issue's profile: the title 16 pt bold; RECITALS, AGREEMENT and the exhibit caption 12 pt, underlined, not bold, capitals, centred. */
const PROFILE = {
  headingFormats: {
    title: { sizePt: 16, bold: true },
    unnumbered: { sizePt: 12, bold: false, underline: 'single', align: 'center', caps: true },
  },
};

/** The issue's repro, with a table of contents: a title, two captions, an Article, and an exhibit caption listed in the contents. */
const AGREEMENT = [
  '---',
  'heading-numbers: legal',
  '---',
  '# Alpha Agreement',
  '',
  '{% toc /%}',
  '',
  '# Recitals {% #recitals %}',
  '',
  'The Seller owns the Widget, as {% xref to="recitals" show="text" /%} record.',
  '',
  '# AGREEMENT',
  '',
  '## Definitions {% #art-def %}',
  '',
  '### Defined Terms',
  '',
  'Terms are defined in {% xref to="art-def" /%}.',
  '',
  '# {% tc level=1 %}EXHIBIT A{% /tc %}',
  '',
  'Form of Note.',
  '',
].join('\n');

const elements = (parent: Element | undefined, name: string): Element[] => (parent ? Array.from(parent.childNodes).filter((node): node is Element => node.nodeType === 1 && (node as Element).localName === name) : []);
const first = (parent: Element | undefined, name: string): Element | undefined => elements(parent, name)[0];
const val = (element: Element | undefined): string | undefined => (element ? (element.getAttributeNS(W, 'val') ?? '') : undefined);

async function part(docx: Buffer, name: string): Promise<Document> {
  return parseXml(await (await JSZip.loadAsync(docx)).file(name)!.async('string'));
}

async function partText(docx: Buffer, name: string): Promise<string> {
  return (await JSZip.loadAsync(docx)).file(name)!.async('string');
}

/** A copy of a DOCX with one part changed through the DOM. */
async function withPart(docx: Buffer, name: string, change: (document: Document) => void): Promise<Buffer> {
  const zip = await JSZip.loadAsync(docx);
  const document = parseXml(await zip.file(name)!.async('string'));
  change(document);
  zip.file(name, serializeXml(document));
  return zip.generateAsync({ type: 'nodebuffer' });
}

const styleElement = (styles: Document, styleId: string): Element | undefined => Array.from(styles.getElementsByTagNameNS(W, 'style')).find((style) => style.getAttributeNS(W, 'styleId') === styleId);

/** A style's own properties as `name=value` words: its parent, next style, `w:pPr` and `w:rPr` children in order. */
function styleWords(styles: Document, styleId: string): string[] | undefined {
  const style = styleElement(styles, styleId);
  if (!style) return undefined;
  const property = (element: Element) => `${element.localName}${element.hasAttributeNS(W, 'val') ? `=${val(element)}` : ''}`;
  const children = (parent: Element | undefined) => Array.from(parent?.childNodes ?? []).filter((node): node is Element => node.nodeType === 1);
  return [`basedOn=${val(first(style, 'basedOn'))}`, `next=${val(first(style, 'next'))}`, ...children(first(style, 'pPr')).map(property), ...children(first(style, 'rPr')).map(property)];
}

/** Each body paragraph as its style, whether it has its own numbering, its bookmarks and its text. */
async function bodyParagraphs(docx: Buffer): Promise<Array<{ style: string | undefined; numbered: boolean; bookmarks: string[]; text: string }>> {
  const document = await part(docx, 'word/document.xml');
  const body = document.getElementsByTagNameNS(W, 'body')[0]!;
  return elements(body, 'p').map((paragraph) => ({
    style: val(first(first(paragraph, 'pPr'), 'pStyle')),
    numbered: first(first(paragraph, 'pPr'), 'numPr') !== undefined,
    bookmarks: elements(paragraph, 'bookmarkStart').map((bookmark) => bookmark.getAttributeNS(W, 'name') ?? ''),
    text: Array.from(paragraph.getElementsByTagNameNS(W, 't')).map((t) => t.textContent ?? '').join(''),
  }));
}

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe('Traceability: unnumbered # headings formatted apart from the document title', () => {
  test.openspec('[SDX-MDOC-UNNUMBERED-01] later # headings take the Unnumbered Heading style and keep Title-level behaviour')(
    'Scenario: later # headings take the Unnumbered Heading style and keep Title-level behaviour',
    async () => {
      const created = await createDocumentFromMarkdoc(AGREEMENT, { profile: PROFILE });
      expect(Object.entries(created.certificate.checks).filter(([, check]) => !check.passed)).toEqual([]);
      expect(created.certificate.passed).toBe(true);
      expect(created.certificate.checks.headingFormats).toMatchObject({ passed: true, levels: 2, titleStyles: 2, mismatches: [], negativeControlDetected: true });

      // Title: 16 pt bold, centred, kept with the next paragraph. Unnumbered Heading: based on Title, its own keys only,
      // the Title's bold switched off explicitly.
      const styles = await part(created.docx, 'word/styles.xml');
      const title = styleElement(styles, 'Title')!;
      expect(val(first(first(title, 'rPr'), 'sz'))).toBe('32');
      expect(first(first(title, 'rPr'), 'b')).toBeDefined();
      expect(val(first(first(title, 'pPr'), 'jc'))).toBe('center');
      expect(first(first(title, 'pPr'), 'keepNext')).toBeDefined();
      const unnumbered = styleElement(styles, 'UnnumberedHeading')!;
      expect(val(first(unnumbered, 'name'))).toBe('Unnumbered Heading');
      expect(val(first(unnumbered, 'basedOn'))).toBe('Title');
      expect(val(first(unnumbered, 'next'))).toBe('BodyText');
      const rPr = first(unnumbered, 'rPr');
      expect(val(first(rPr, 'b'))).toBe('0');
      expect(first(rPr, 'caps')).toBeDefined();
      expect(val(first(rPr, 'u'))).toBe('single');
      expect(val(first(rPr, 'sz'))).toBe('24');
      expect(val(first(first(unnumbered, 'pPr'), 'jc'))).toBe('center');
      // Keep-with-next comes from Title, so the style does not repeat it.
      expect(first(first(unnumbered, 'pPr'), 'keepNext')).toBeUndefined();
      // The read-back resolves both through the chain as Word does.
      expect(created.readback.headingFormatting.Title).toMatchObject({ text: { bold: true, italic: false, caps: false, underline: false }, align: 'center', size: 32, label: null });
      expect(created.readback.headingFormatting.UnnumberedHeading).toMatchObject({ text: { bold: false, italic: false, caps: true, underline: true }, align: 'center', size: 24, label: null });

      // The first # is the title; every later # is in Unnumbered Heading, never numbered, with its id and its TC entry.
      const paragraphs = await bodyParagraphs(created.docx);
      const headings = paragraphs.filter((paragraph) => paragraph.style === 'Title' || paragraph.style === 'UnnumberedHeading');
      expect(headings).toEqual([
        { style: 'Title', numbered: false, bookmarks: [], text: 'Alpha Agreement' },
        { style: 'UnnumberedHeading', numbered: false, bookmarks: ['recitals'], text: 'Recitals' },
        { style: 'UnnumberedHeading', numbered: false, bookmarks: [], text: 'AGREEMENT' },
        { style: 'UnnumberedHeading', numbered: false, bookmarks: [], text: 'EXHIBIT A' },
      ]);
      // The Article and Section count is unchanged, the caption's text reference reads its text, and EXHIBIT A is in the contents.
      expect(created.readback.paragraphs).toContain('ARTICLE I Definitions');
      expect(created.readback.paragraphs).toContain('Section 1.01 Defined Terms');
      expect(created.readback.paragraphs).toContain('The Seller owns the Widget, as Recitals record.');
      expect(created.readback.paragraphs).toContain('Terms are defined in ARTICLE I.');
      expect(created.readback.tableOfContents?.entries.map((entry) => entry.text)).toEqual(['ARTICLE I Definitions', 'Section 1.01 Defined Terms', 'EXHIBIT A']);

      // Without legal numbering a later # is unnumbered too: the rule is the same for every document.
      const letter = ['# Side Letter', '', 'Body text.', '', '# Annex', '', 'More text.', ''].join('\n');
      const plain = await createDocumentFromMarkdoc(letter, { profile: PROFILE });
      expect(plain.certificate.passed).toBe(true);
      expect((await bodyParagraphs(plain.docx)).map((paragraph) => paragraph.style)).toEqual(['Title', 'BodyText', 'UnnumberedHeading', 'BodyText']);
      // The first # is the title wherever it sits, after body text included.
      const late = await createDocumentFromMarkdoc(['Preamble text.', '', '# Recitals', '', '# Agreement', ''].join('\n'), { profile: PROFILE });
      expect(late.certificate.passed).toBe(true);
      expect((await bodyParagraphs(late.docx)).map((paragraph) => paragraph.style)).toEqual(['BodyText', 'Title', 'UnnumberedHeading']);

      // Every key an unnumbered heading leaves out is the title's: here italic, size and alignment from title.
      const inherited = await createDocumentFromMarkdoc(letter, { profile: { headingFormats: { title: { italic: true, align: 'left', spacingAfterPt: 18 }, unnumbered: { underline: 'single' } } } });
      expect(inherited.certificate.passed).toBe(true);
      expect(inherited.readback.headingFormatting.UnnumberedHeading).toMatchObject({ text: { bold: true, italic: true, caps: false, underline: true }, align: 'left', size: 28, spacingAfter: 360 });

      expect(commandHelp('create')).toContain('"unnumbered"');
    },
  );

  test.openspec('[SDX-MDOC-UNNUMBERED-02] a profile without the keys builds the house title unchanged')(
    'Scenario: a profile without the keys builds the house title unchanged',
    async () => {
      const house = await createDocumentFromMarkdoc(AGREEMENT);
      // Every # takes the house Title: bold, 14 pt, centred, kept with the next paragraph; no Unnumbered Heading is declared.
      const styles = await part(house.docx, 'word/styles.xml');
      expect(styleWords(styles, 'Title')).toEqual(['basedOn=Normal', 'next=BodyText', 'keepNext', 'jc=center', 'b', 'bCs', 'sz=28', 'szCs=28']);
      expect(styleElement(styles, 'UnnumberedHeading')).toBeUndefined();
      expect((await bodyParagraphs(house.docx)).filter((paragraph) => paragraph.style === 'Title').map((paragraph) => paragraph.text)).toEqual(['Alpha Agreement', 'Recitals', 'AGREEMENT', 'EXHIBIT A']);
      expect(house.certificate.checks.headingFormats).toBeUndefined();

      // Empty title and unnumbered formats, and a profile setting only the numbered levels, change no byte of what they leave alone.
      const empty = await createDocumentFromMarkdoc(AGREEMENT, { profile: { headingFormats: { title: {}, unnumbered: {} } } });
      expect(Buffer.compare(empty.docx, house.docx)).toBe(0);
      expect(empty.certificate.checks.headingFormats).toBeUndefined();
      const levels = await createDocumentFromMarkdoc(AGREEMENT, { profile: { headingFormats: { 1: { align: 'center' } } } });
      expect(styleWords(await part(levels.docx, 'word/styles.xml'), 'Title')).toEqual(styleWords(styles, 'Title'));
      expect(await partText(levels.docx, 'word/document.xml')).toBe(await partText(house.docx, 'word/document.xml'));
      expect(levels.certificate.checks.headingFormats).not.toHaveProperty('titleStyles');

      // A title format alone keeps every # in Title, so the captions take the title's format, as before the key.
      const titled = await createDocumentFromMarkdoc(AGREEMENT, { profile: { headingFormats: { title: { sizePt: 18 } } } });
      expect(titled.certificate.passed).toBe(true);
      expect(await partText(titled.docx, 'word/document.xml')).toBe(await partText(house.docx, 'word/document.xml'));
      expect(styleWords(await part(titled.docx, 'word/styles.xml'), 'Title')).toEqual(['basedOn=Normal', 'next=BodyText', 'keepNext', 'jc=center', 'b', 'bCs', 'sz=36', 'szCs=36']);
      // ... and builds the same bytes as titleSizePt, which it stands for.
      expect(Buffer.compare(titled.docx, (await createDocumentFromMarkdoc(AGREEMENT, { profile: { titleSizePt: 18 } })).docx)).toBe(0);
    },
  );

  test.openspec('[SDX-MDOC-UNNUMBERED-03] numbered-level keys, label underlines and a conflicting title size fail closed')(
    'Scenario: numbered-level keys, label underlines and a conflicting title size fail closed',
    async () => {
      const refused = (headingFormats: unknown, message: string) => expect(createDocumentFromMarkdoc(AGREEMENT, { profile: { headingFormats } }), JSON.stringify(headingFormats)).rejects.toMatchObject({ code: 'INVALID_CREATION_PROFILE', message: expect.stringContaining(message) });
      for (const kind of ['title', 'unnumbered']) {
        for (const [key, value] of [['runIn', true], ['labelBreak', 'line'], ['indentLeftIn', 0.5], ['indentFirstIn', 0.5], ['runIn', false], ['labelBreak', 'none']] as const) {
          await refused({ [kind]: { [key]: value } }, `headingFormats.${kind} cannot set '${key}'`);
        }
        for (const underline of ['text', 'label', 'both']) await refused({ [kind]: { underline } }, 'a # heading has no numbering label');
        for (const underline of ['double', null, true, 'Single']) await refused({ [kind]: { underline } }, `headingFormats.${kind}.underline must be "single" or "none"`);
        for (const sizePt of [0, 73, 10.25, '12', null]) await refused({ [kind]: { sizePt } }, `headingFormats.${kind}.sizePt must be a number of points from 1 to 72`);
        for (const spacingAfterPt of [-1, 73, null]) await refused({ [kind]: { spacingAfterPt } }, `headingFormats.${kind}.spacingAfterPt must be a number of points`);
        for (const bold of [null, 'yes', 1]) await refused({ [kind]: { bold } }, `headingFormats.${kind}.bold must be true or false`);
        await refused({ [kind]: { align: 'middle' } }, `headingFormats.${kind}.align must be one of`);
        await refused({ [kind]: { color: 'red' } }, `headingFormats.${kind} has unknown key 'color'`);
        await refused({ [kind]: null }, `headingFormats.${kind} must be an object`);
      }
      await refused({ caption: { bold: false } }, '"title" (the first # heading) and "unnumbered" (every later # heading)');
      // "Unnumbered Heading" is create's own style name now, for a named paragraph style and the cross-reference style alike.
      await expect(createDocumentFromMarkdoc(AGREEMENT, { profile: { paragraphStyles: { 'Unnumbered Heading': { spacingAfterPt: 12 } } } })).rejects.toMatchObject({ code: 'INVALID_CREATION_PROFILE', message: expect.stringContaining('"Unnumbered Heading" is a style create or Word already defines') });
      await expect(createDocumentFromMarkdoc(AGREEMENT, { profile: { crossReference: { styleName: 'UnnumberedHeading' } } })).rejects.toMatchObject({ code: 'INVALID_CREATION_PROFILE', message: expect.stringContaining('is a style create or Word already defines') });
      // A numbered level still refuses the text-format keys it does not take.
      await refused({ 1: { sizePt: 12 } }, "headingFormats.1 has unknown key 'sizePt'");

      // The title's size is set once: titleSizePt and title.sizePt that differ conflict; equal ones are accepted.
      await expect(createDocumentFromMarkdoc(AGREEMENT, { profile: { titleSizePt: 14, headingFormats: { title: { sizePt: 16 } } } })).rejects.toMatchObject({ code: 'INVALID_CREATION_PROFILE', message: expect.stringContaining('titleSizePt 14 and headingFormats.title.sizePt 16') });
      expect((await createDocumentFromMarkdoc(AGREEMENT, { profile: { titleSizePt: 16, headingFormats: { title: { sizePt: 16 } } } })).certificate.passed).toBe(true);
      // The resolved profile carries the title size in both places, so resolving it again is stable.
      const resolved = resolveCreationProfile({ headingFormats: { title: { sizePt: 16 } } });
      expect(resolved.titleSizePt).toBe(16);
      expect(resolveCreationProfile(resolved)).toEqual(resolved);

      // The lint refuses the same profile before any output.
      const directory = await mkdtemp(path.join(tmpdir(), 'unnumbered-heading-formats-'));
      directories.push(directory);
      await writeFile(path.join(directory, 'source.mdoc'), AGREEMENT);
      await writeFile(path.join(directory, 'profile.json'), JSON.stringify({ headingFormats: { unnumbered: { runIn: true } } }));
      await expect(lintCreationSource(path.join(directory, 'source.mdoc'), { profilePath: path.join(directory, 'profile.json') })).rejects.toMatchObject({ code: 'INVALID_CREATION_PROFILE' });
    },
  );

  test.openspec('[SDX-MDOC-UNNUMBERED-04] verification reads the # heading styles and their placement from the profile')(
    'Scenario: verification reads the # heading styles and their placement from the profile',
    async () => {
      const created = await createDocumentFromMarkdoc(AGREEMENT, { profile: PROFILE });
      const profile = resolveCreationProfile(PROFILE);
      // Where the source's # headings are: the top-level blocks 0, 2, 4 and 8, and the block each paragraph came from.
      const sites = { nodes: [0, 2, 4, 8], paragraphEntries: created.lowering.paragraphEntries };
      const check = (readback: Awaited<ReturnType<typeof readCreatedDocx>>) => headingFormatsCheck(profile, readback, true, sites)!;
      // Paragraph numbers in the build: the title, the contents' EXHIBIT A entry, AGREEMENT, the EXHIBIT A caption and the note after it.
      const paragraphs = created.readback.paragraphs;
      const [title, tocEntry, agreement, caption, note] = [paragraphs.indexOf('Alpha Agreement'), paragraphs.indexOf('EXHIBIT A'), paragraphs.indexOf('AGREEMENT'), paragraphs.lastIndexOf('EXHIBIT A'), paragraphs.indexOf('Form of Note.')].map((index) => index + 1);
      expect(created.readback.paragraphStyleIds[tocEntry - 1]).toBe('TOC1');
      expect(check(created.readback).passed).toBe(true);

      // A style property changed by hand is read through the chain: the size, the bold switched back on, the space after.
      const styleEdit = async (styleId: string, change: (style: Element, styles: Document) => void) => readCreatedDocx(await withPart(created.docx, 'word/styles.xml', (styles) => change(styleElement(styles, styleId)!, styles)));
      const resized = await styleEdit('UnnumberedHeading', (style) => first(first(style, 'rPr'), 'sz')!.setAttributeNS(W, 'w:val', '28'));
      expect(check(resized).mismatches).toEqual([{ level: 'unnumbered', part: 'size', expected: '24', actual: '28' }]);
      const bolded = await styleEdit('UnnumberedHeading', (style) => {
        const rPr = first(style, 'rPr')!;
        rPr.removeChild(first(rPr, 'b')!);
      });
      expect(check(bolded).mismatches).toEqual([{ level: 'unnumbered', part: 'text', expected: 'caps underline', actual: 'bold caps underline' }]);
      // A Title edit reaches the unnumbered headings too, through basedOn.
      const titleSized = await styleEdit('Title', (style) => first(first(style, 'rPr'), 'sz')!.setAttributeNS(W, 'w:val', '30'));
      expect(check(titleSized).mismatches).toEqual([{ level: 'title', part: 'size', expected: '32', actual: '30' }]);
      const spaced = await styleEdit('Title', (style, styles) => {
        const spacing = styles.createElementNS(W, 'w:spacing');
        spacing.setAttributeNS(W, 'w:after', '240');
        first(style, 'pPr')!.appendChild(spacing);
      });
      expect(check(spaced).mismatches).toEqual([
        { level: 'title', part: 'spacingAfter', expected: '160', actual: '240' },
        { level: 'unnumbered', part: 'spacingAfter', expected: '160', actual: '240' },
      ]);

      // A later # heading swapped to Title, the title swapped to Unnumbered Heading, or the style moved from a heading
      // to a contents entry or a body paragraph, fails the placement, paragraph by paragraph.
      const restyle = async (changes: Record<number, string>) => readCreatedDocx(await withPart(created.docx, 'word/document.xml', (document) => {
        const body = elements(document.getElementsByTagNameNS(W, 'body')[0], 'p');
        for (const [number, styleId] of Object.entries(changes)) first(first(body[Number(number) - 1], 'pPr'), 'pStyle')!.setAttributeNS(W, 'w:val', styleId);
      }));
      expect(check(await restyle({ [agreement]: 'Title' })).mismatches).toEqual([{ level: 'unnumbered', part: 'placement', expected: `paragraph ${agreement} in UnnumberedHeading`, actual: 'Title' }]);
      expect(check(await restyle({ [title]: 'UnnumberedHeading' })).mismatches).toEqual([{ level: 'title', part: 'placement', expected: `paragraph ${title} in Title`, actual: 'UnnumberedHeading' }]);
      expect(check(await restyle({ [caption]: 'BodyText', [tocEntry]: 'UnnumberedHeading' })).mismatches).toEqual([
        { level: 'unnumbered', part: 'placement', expected: `paragraph ${tocEntry} in neither Title nor UnnumberedHeading`, actual: 'UnnumberedHeading' },
        { level: 'unnumbered', part: 'placement', expected: `paragraph ${caption} in UnnumberedHeading`, actual: 'BodyText' },
      ]);
      expect(check(await restyle({ [caption]: 'BodyText', [note]: 'UnnumberedHeading' })).mismatches).toEqual([
        { level: 'unnumbered', part: 'placement', expected: `paragraph ${caption} in UnnumberedHeading`, actual: 'BodyText' },
        { level: 'unnumbered', part: 'placement', expected: `paragraph ${note} in neither Title nor UnnumberedHeading`, actual: 'UnnumberedHeading' },
      ]);
      // A caption missing from the end of the build fails too: its expected paragraph reads as none.
      const truncated = await readCreatedDocx(await withPart(created.docx, 'word/document.xml', (document) => {
        const body = elements(document.getElementsByTagNameNS(W, 'body')[0], 'p');
        for (const paragraph of body.slice(caption - 1)) paragraph.parentNode!.removeChild(paragraph);
      }));
      expect(check(truncated).mismatches).toEqual([{ level: 'unnumbered', part: 'placement', expected: `paragraph ${caption} in UnnumberedHeading`, actual: null }]);
      expect(check(await restyle({ [note]: 'Title' })).mismatches).toEqual([{ level: 'title', part: 'placement', expected: `paragraph ${note} in neither Title nor UnnumberedHeading`, actual: 'Title' }]);
      // A missing Unnumbered Heading style fails, and so does one declared where the profile asks for none.
      const missing = await readCreatedDocx(await withPart(created.docx, 'word/styles.xml', (styles) => {
        const style = styleElement(styles, 'UnnumberedHeading')!;
        style.parentNode!.removeChild(style);
      }));
      expect(check(missing).mismatches.map((mismatch) => `${mismatch.level} ${mismatch.part}`)).toEqual(['unnumbered text', 'unnumbered align', 'unnumbered size', 'unnumbered spacingAfter']);
      const titleOnly = resolveCreationProfile({ headingFormats: { title: { sizePt: 16 } } });
      expect(headingFormatsCheck(titleOnly, created.readback, true, sites)!.mismatches).toEqual([
        { level: 'unnumbered', part: 'style', expected: 'not declared', actual: 'declared' },
        ...[paragraphs.indexOf('Recitals') + 1, agreement, caption].map((number) => ({ level: 'title', part: 'placement', expected: `paragraph ${number} in Title`, actual: 'UnnumberedHeading' })),
      ]);

      // The PDF word check expects an unnumbered heading in capitals, written in lower case, in capitals; the title as written.
      const source = ['# Alpha Agreement', '', '# Recitals', '', 'The Seller owns the Widget.', ''].join('\n');
      const projection = projectSourceText(source, { reader: 'libreoffice', profile: PROFILE });
      expect(projection.body.map((entry) => [entry.text, entry.caps ?? false])).toEqual([['Alpha Agreement', false], ['Recitals', true], ['The Seller owns the Widget.', false]]);
      expect(comparePdfWords(projection, ['Alpha Agreement\nRECITALS\nThe Seller owns the Widget.\n']).passed).toBe(true);
      expect(comparePdfWords(projection, ['Alpha Agreement\nRecitals\nThe Seller owns the Widget.\n']).passed).toBe(false);
      expect(comparePdfWords(projection, ['ALPHA AGREEMENT\nRECITALS\nThe Seller owns the Widget.\n']).passed).toBe(false);
      // A title in capitals shows its words in capitals; without unnumbered, the later # headings are titles and show them too.
      const capsTitle = projectSourceText(source, { reader: 'libreoffice', profile: { headingFormats: { title: { caps: true } } } });
      expect(capsTitle.body.map((entry) => entry.caps ?? false)).toEqual([true, true, false]);
    },
  );

  test.openspec('[SDX-MDOC-UNNUMBERED-05] pull reads an unnumbered heading as a # heading')(
    'Scenario: pull reads an unnumbered heading as a # heading',
    async () => {
      const source = ['---', 'heading-numbers: legal', '---', '# Alpha Agreement', '', '# RECITALS {% #recitals %}', '', 'The Seller owns the Widget.', '', '# AGREEMENT', '', '## Definitions', '', 'Terms.', ''].join('\n');
      const base = await createDocumentFromMarkdoc(source, { profile: PROFILE });
      expect(await pullCreationEdits({ source, profile: PROFILE, base, edited: base.docx })).toMatchObject({ complete: true, diagnostics: [], changes: [] });
      const textNode = (document: Document, text: string) => Array.from(document.getElementsByTagNameNS(W, 't')).find((node) => node.textContent === text)!;
      const paragraphOf = (document: Document, text: string) => textNode(document, text).parentNode!.parentNode as Element;

      // An edit to an unnumbered heading's text pulls into its # line, and the pulled source builds it unnumbered again.
      const retitled = await withPart(base.docx, 'word/document.xml', (document) => {
        textNode(document, 'AGREEMENT').textContent = 'TERMS OF AGREEMENT';
      });
      const pulled = await pullCreationEdits({ source, profile: PROFILE, base, edited: retitled });
      expect(pulled.diagnostics).toEqual([]);
      expect(pulled.pulledSource).toBe(source.replace('# AGREEMENT', '# TERMS OF AGREEMENT'));
      const rebuilt = await createDocumentFromMarkdoc(pulled.pulledSource!, { profile: PROFILE });
      expect((await bodyParagraphs(rebuilt.docx)).find((paragraph) => paragraph.text === 'TERMS OF AGREEMENT')?.style).toBe('UnnumberedHeading');

      // A paragraph added in Unnumbered Heading pulls as a new # heading.
      const added = await withPart(base.docx, 'word/document.xml', (document) => {
        const after = paragraphOf(document, 'Terms.');
        const caption = after.cloneNode(true) as Element;
        caption.getElementsByTagNameNS(W, 'pStyle')[0]!.setAttributeNS(W, 'w:val', 'UnnumberedHeading');
        caption.getElementsByTagNameNS(W, 't')[0]!.textContent = 'SCHEDULE 1';
        after.parentNode!.insertBefore(caption, after.nextSibling);
      });
      const addedPull = await pullCreationEdits({ source, profile: PROFILE, base, edited: added });
      expect(addedPull).toMatchObject({ complete: true, diagnostics: [] });
      expect(addedPull.pulledSource).toBe(`${source}\n# SCHEDULE 1\n`);

      // A style swapped by hand, direct formatting on one heading, and a changed style definition are reported, not carried.
      const swapped = await withPart(base.docx, 'word/document.xml', (document) => {
        paragraphOf(document, 'AGREEMENT').getElementsByTagNameNS(W, 'pStyle')[0]!.setAttributeNS(W, 'w:val', 'Title');
      });
      const swappedPull = await pullCreationEdits({ source, profile: PROFILE, base, edited: swapped });
      expect(swappedPull.complete).toBe(false);
      expect(swappedPull.diagnostics).toEqual([expect.objectContaining({ code: 'PULL_PARAGRAPH_FORMATTING', paragraph: 4 })]);
      const direct = await withPart(base.docx, 'word/document.xml', (document) => {
        const run = textNode(document, 'AGREEMENT').parentNode as Element;
        const rPr = document.createElementNS(W, 'w:rPr');
        rPr.appendChild(document.createElementNS(W, 'w:b'));
        run.insertBefore(rPr, run.firstChild);
      });
      expect((await pullCreationEdits({ source, profile: PROFILE, base, edited: direct })).diagnostics).toEqual([expect.objectContaining({ code: 'PULL_DIRECT_FORMATTING', paragraph: 4 })]);
      const restyled = await withPart(base.docx, 'word/styles.xml', (styles) => {
        first(first(styleElement(styles, 'UnnumberedHeading'), 'rPr'), 'sz')!.setAttributeNS(W, 'w:val', '28');
      });
      expect((await pullCreationEdits({ source, profile: PROFILE, base, edited: restyled })).diagnostics).toEqual([expect.objectContaining({ code: 'PULL_STYLE_CHANGED', message: expect.stringContaining('UnnumberedHeading') })]);
      // The title deleted in Word makes the next # the title in the rebuild, which shows in Title: pull reports the difference.
      const untitled = await withPart(base.docx, 'word/document.xml', (document) => {
        const title = paragraphOf(document, 'Alpha Agreement');
        title.parentNode!.removeChild(title);
      });
      const untitledPull = await pullCreationEdits({ source, profile: PROFILE, base, edited: untitled });
      expect(untitledPull.complete).toBe(false);
      expect(untitledPull.diagnostics).toEqual([expect.objectContaining({ code: 'PULL_PARAGRAPH_FORMATTING', message: expect.stringContaining('style=UnnumberedHeading') })]);
    },
  );
});

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { afterEach, describe, expect } from 'vitest';
import { parseXml, serializeXml } from '@usejunior/docx-core';
import { testAllure } from '../../../docx-core/src/testing/allure-test.js';
import { lintCreationSource } from './cli-create.js';
import { createDocumentFromMarkdoc } from './create.js';
import { emphasisFormatsCheck } from './emphasis-formats.js';
import { resolveCreationProfile } from './profile.js';
import { pullCreationEdits } from './pull.js';

const TEST_FEATURE = 'add-created-emphasis-formats';
const test = testAllure
  .epic('DOCX Markdoc')
  .withLabels({
    feature: TEST_FEATURE,
    story: 'Issue 1801 emphasis formats and bold and italic tags',
    severity: 'critical',
  });

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
/** Strong underlined and not bold: the issue's house style. */
const PROFILE = { emphasisFormats: { strong: { bold: false, underline: 'single' } } };

/** Synthetic text throughout. */
const SOURCE = [
  '# The Widget Agreement',
  '',
  '## The **Key** Terms',
  '',
  '"**Widget**" means the device described in Schedule 1. The Seller\'s widgets are sold "as is" and ***without exception***.',
  '',
  'A {% b %}plain bold{% /b %} lead, an {% i %}italic aside{% /i %}, {% b %}{% i %}both{% /i %}{% /b %} and {% u %}Purchase Price{% /u %} **means** the amount.{% fnref id="f1" /%}',
  '',
  '- A list item with **strong** words.',
  '',
  '{% table %}',
  '* **Head**',
  '* Meaning',
  '---',
  '* **Cell**',
  '* the *device*',
  '{% /table %}',
  '',
  '{% footnote id="f1" %}',
  'The **note** and the {% b %}bold{% /b %} word.',
  '{% /footnote %}',
  '',
].join('\n');

const elements = (root: Document | Element, name: string): Element[] => Array.from(root.getElementsByTagNameNS(W, name));

async function part(docx: Buffer, name: string): Promise<Document> {
  return parseXml(await (await JSZip.loadAsync(docx)).file(name)!.async('string'));
}

type RunFormat = { b: boolean; i: boolean; u: boolean };

/** The direct bold, italic and underline of the run showing `text` in a part. */
async function formatOf(docx: Buffer, name: string, text: string): Promise<RunFormat> {
  const run = elements(await part(docx, name), 'r').find((candidate) => elements(candidate, 't').map((t) => t.textContent ?? '').join('') === text);
  if (!run) throw new Error(`no run shows ${JSON.stringify(text)} in ${name}`);
  const rPr = elements(run, 'rPr')[0];
  const flag = (local: string) => {
    const element = rPr ? elements(rPr, local)[0] : undefined;
    if (!element) return false;
    const value = element.getAttributeNS(W, 'val');
    return local === 'u' ? value !== 'none' : value !== '0' && value !== 'false';
  };
  return { b: flag('b'), i: flag('i'), u: flag('u') };
}

/** A copy of a DOCX with one part changed through the DOM. */
async function withPart(docx: Buffer, name: string, change: (document: Document) => void): Promise<Buffer> {
  const zip = await JSZip.loadAsync(docx);
  const document = parseXml(await zip.file(name)!.async('string'));
  change(document);
  zip.file(name, serializeXml(document));
  return zip.generateAsync({ type: 'nodebuffer' });
}

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe('Traceability: emphasis formats and bold and italic tags', () => {
  test.openspec('[SDX-MDOC-EMPH-01] {% b %} and {% i %} always set bold and italic')(
    'Scenario: {% b %} and {% i %} always set bold and italic',
    async () => {
      for (const profile of [undefined, PROFILE, { emphasisFormats: { strong: { bold: false }, emphasis: { italic: false } } }]) {
        const created = await createDocumentFromMarkdoc(SOURCE, profile ? { profile } : {});
        expect(created.certificate.passed, JSON.stringify(profile)).toBe(true);
        expect(await formatOf(created.docx, 'word/document.xml', 'plain bold')).toEqual({ b: true, i: false, u: false });
        expect(await formatOf(created.docx, 'word/document.xml', 'italic aside')).toEqual({ b: false, i: true, u: false });
        expect(await formatOf(created.docx, 'word/document.xml', 'both')).toEqual({ b: true, i: true, u: false });
        expect(await formatOf(created.docx, 'word/footnotes.xml', 'bold')).toEqual({ b: true, i: false, u: false });
      }
      // In a note-to-draft anchor and a table-of-contents entry, as {% u %} may be.
      const anchored = await createDocumentFromMarkdoc('# T\n\nThe {% ntd id="n" %}{% b %}Services{% /b %}{% /ntd %} apply.\n\n{% rationale for="n" visibility="external-facing" %}\nA note.\n{% /rationale %}\n', { notes: { mode: 'footnotes' } });
      expect(anchored.certificate.passed).toBe(true);
      const entry = await createDocumentFromMarkdoc('# T\n\n{% toc /%}\n\n{% tc level=1 %}{% i %}Recitals{% /i %}{% /tc %}\n\nText.\n', {});
      expect(entry.certificate.passed).toBe(true);
      // Empty tags fail, as an empty {% u %} does; neither takes attributes.
      await expect(createDocumentFromMarkdoc('# T\n\nA {% b %}{% /b %} word.\n')).rejects.toMatchObject({ code: 'INVALID_BOLD', message: expect.stringMatching(/\{% b %\} needs text/u) });
      await expect(createDocumentFromMarkdoc('# T\n\nA {% i /%} word.\n')).rejects.toMatchObject({ code: 'INVALID_ITALIC' });
      await expect(createDocumentFromMarkdoc('# T\n\n{% tc level=1 %}**Term{% b /%}**{% /tc %}\n')).rejects.toMatchObject({ code: 'INVALID_BOLD' });
      await expect(createDocumentFromMarkdoc('# T\n\nA {% b level=1 %}word{% /b %}.\n')).rejects.toMatchObject({ message: expect.stringContaining('level') });
    },
  );

  test.openspec('[SDX-MDOC-EMPH-02] emphasisFormats sets how strong and emphasis format their text everywhere')(
    'Scenario: emphasisFormats sets how strong and emphasis format their text everywhere',
    async () => {
      const created = await createDocumentFromMarkdoc(SOURCE, { profile: PROFILE });
      expect(created.certificate.passed).toBe(true);
      expect(created.certificate.checks.emphasisFormats).toMatchObject({ passed: true, mismatches: [], footnoteParagraphs: 1, unmappedParagraphs: 0, unverifiedParagraphs: 0, negativeControlDetected: true });
      expect(created.certificate.checks.emphasisFormats!.characters).toBeGreaterThan(30);
      const body = 'word/document.xml';
      // The issue's repro: Widget underlined and not bold; strong inside emphasis takes emphasis's italic and its own underline.
      expect(await formatOf(created.docx, body, 'Widget')).toEqual({ b: false, i: false, u: true });
      expect(await formatOf(created.docx, body, 'without exception')).toEqual({ b: false, i: true, u: true });
      // A heading, a list item, a table cell (a header row's own bold gives way to strong's bold: false) and a footnote.
      expect(await formatOf(created.docx, body, 'Key')).toMatchObject({ b: false, u: true });
      expect(await formatOf(created.docx, body, 'strong')).toEqual({ b: false, i: false, u: true });
      expect(await formatOf(created.docx, body, 'Head')).toEqual({ b: false, i: false, u: true });
      expect(await formatOf(created.docx, body, 'Cell')).toEqual({ b: false, i: false, u: true });
      expect(await formatOf(created.docx, body, 'device')).toEqual({ b: false, i: true, u: false });
      expect(await formatOf(created.docx, 'word/footnotes.xml', 'note')).toEqual({ b: false, i: false, u: true });
      // The text is unchanged.
      const house = await createDocumentFromMarkdoc(SOURCE);
      expect(created.text).toBe(house.text);
      // Each format keeps the default's keys it does not name, and the inner node wins a key both name.
      const both = await createDocumentFromMarkdoc('# T\n\nA **bold** and ***inner*** word.\n', { profile: { emphasisFormats: { strong: { underline: 'single', italic: false }, emphasis: { bold: false } } } });
      expect(await formatOf(both.docx, body, 'bold')).toEqual({ b: true, i: false, u: true });
      expect(await formatOf(both.docx, body, 'inner')).toEqual({ b: true, i: false, u: true });
      // underline "none" takes off an enclosing {% u %}.
      const plain = await createDocumentFromMarkdoc('# T\n\n{% u %}Under *plain* line{% /u %}.\n', { profile: { emphasisFormats: { emphasis: { underline: 'none' } } } });
      expect(await formatOf(plain.docx, body, 'plain')).toEqual({ b: false, i: true, u: false });
      expect(plain.certificate.checks.emphasisFormats).toMatchObject({ passed: true });
      // ... written as an explicit off, so an underlined heading style's underline is off too; a {% u %} inside still underlines.
      const headed = await createDocumentFromMarkdoc('# T\n\n## *Plain* and *{% u %}lined{% /u %}*\n\nText.\n', { profile: { emphasisFormats: { emphasis: { underline: 'none' } }, headingFormats: { 1: { underline: 'text' } } } });
      const underlineOf = async (text: string) => {
        const run = elements(await part(headed.docx, body), 'r').find((candidate) => elements(candidate, 't').some((t) => t.textContent === text))!;
        return elements(run, 'u')[0]?.getAttributeNS(W, 'val');
      };
      expect(await underlineOf('Plain')).toBe('none');
      expect(await underlineOf('lined')).toBe('single');
      expect(headed.certificate.checks.emphasisFormats).toMatchObject({ passed: true, paragraphs: 1, unmappedParagraphs: 0 });
      // The notes lead-in keeps its own style.
      const notes = '# T\n\nThe {% ntd id="n" %}Services{% /ntd %} apply.\n\n{% rationale for="n" visibility="external-facing" %}\nA **firm** note.\n{% /rationale %}\n';
      const noted = await createDocumentFromMarkdoc(notes, { profile: PROFILE, notes: { mode: 'footnotes' } });
      expect(noted.certificate.passed).toBe(true);
      expect(await formatOf(noted.docx, 'word/footnotes.xml', 'Note to Draft:')).toEqual({ b: true, i: false, u: false });
      expect(await formatOf(noted.docx, 'word/footnotes.xml', 'firm')).toEqual({ b: false, i: false, u: true });
      // The check reads the anchor's paragraph, the note's lead-in and text, a run-in heading, and markup that opens a
      // heading, list item, quote or table cell; notes rendered as comments are plain text, without formatting.
      const reach = [
        '---', 'heading-numbers: legal', '---', '', '# *Terms*', '', '## Covenants', '', '### *Notices*', '',
        'All **notices** in writing.', '', '- {% b %}List{% /b %} item', '', '> {% i %}Quote{% /i %} line', '',
        '{% table %}', '* {% u %}Cell{% /u %} x', '{% /table %}', '',
        'The {% ntd id="n" %}**Services**{% /ntd %} apply.', '',
        '{% rationale for="n" visibility="external-facing" %}', 'A **firm** note.', '', 'Second *para*.', '{% /rationale %}', '',
      ].join('\n');
      const reached = await createDocumentFromMarkdoc(reach, { profile: { ...PROFILE, headingFormats: { 2: { runIn: true } } }, notes: { mode: 'footnotes' } });
      expect(reached.certificate.checks.emphasisFormats).toMatchObject({ passed: true, footnoteParagraphs: 2, unmappedParagraphs: 0, unverifiedParagraphs: 0 });
      expect((await part(reached.docx, body)).documentElement!.textContent).toContain('Notices. All notices in writing.');

      // A profile without the key, an empty one and one naming only the defaults build the same bytes and certificate.
      expect(house.certificate.checks.emphasisFormats).toBeUndefined();
      expect(house.lowering.profile).not.toHaveProperty('emphasisFormats');
      for (const profile of [{ emphasisFormats: {} }, { emphasisFormats: { strong: { bold: true }, emphasis: { italic: true } } }, { emphasisFormats: { strong: {} } }]) {
        const built = await createDocumentFromMarkdoc(SOURCE, { profile });
        expect(Buffer.compare(built.docx, house.docx), JSON.stringify(profile)).toBe(0);
        expect(JSON.stringify(built.certificate), JSON.stringify(profile)).toBe(JSON.stringify(house.certificate));
      }
      expect(resolveCreationProfile({ emphasisFormats: { strong: { bold: true, underline: 'single' } } }).emphasisFormats).toEqual({ strong: { underline: 'single' } });
      // Invalid values fail closed, in create and in validate --create.
      const directory = await mkdtemp(path.join(tmpdir(), 'emphasis-formats-'));
      directories.push(directory);
      await writeFile(path.join(directory, 'source.mdoc'), '# T\n\nText.\n');
      for (const [emphasisFormats, message] of [
        [true, 'emphasisFormats must be an object'],
        [null, 'emphasisFormats must be an object'],
        [{ bold: {} }, "emphasisFormats has unknown key 'bold'"],
        [{ strong: null }, 'emphasisFormats.strong must be an object'],
        [{ strong: { caps: true } }, "emphasisFormats.strong has unknown key 'caps'"],
        [{ strong: { bold: 'no' } }, 'emphasisFormats.strong.bold must be true or false'],
        [{ emphasis: { underline: 'double' } }, 'emphasisFormats.emphasis.underline must be one of'],
        [{ emphasis: { underline: null } }, 'emphasisFormats.emphasis.underline must be one of'],
      ] as const) {
        await expect(createDocumentFromMarkdoc('# T\n\nText.\n', { profile: { emphasisFormats } }), JSON.stringify(emphasisFormats)).rejects.toMatchObject({ code: 'INVALID_CREATION_PROFILE', message: expect.stringContaining(message) });
        await writeFile(path.join(directory, 'profile.json'), JSON.stringify({ emphasisFormats }));
        await expect(lintCreationSource(path.join(directory, 'source.mdoc'), { profilePath: path.join(directory, 'profile.json') }), JSON.stringify(emphasisFormats)).rejects.toMatchObject({ code: 'INVALID_CREATION_PROFILE', message: expect.stringContaining(message) });
      }
    },
  );

  test.openspec('[SDX-MDOC-EMPH-03] verification catches emphasis not formatted as the profile sets')(
    'Scenario: verification catches emphasis not formatted as the profile sets',
    async () => {
      const created = await createDocumentFromMarkdoc(SOURCE, { profile: PROFILE });
      const profile = resolveCreationProfile(PROFILE);
      expect(await emphasisFormatsCheck(SOURCE, profile, PROFILE, created.lowering, created.docx)).toMatchObject({ passed: true });
      // Widget written bold, as the house style would: the check names it.
      const bolded = await withPart(created.docx, 'word/document.xml', (document) => {
        const run = elements(document, 'r').find((candidate) => elements(candidate, 't').some((t) => t.textContent === 'Widget'))!;
        const rPr = elements(run, 'rPr')[0]!;
        rPr.insertBefore(document.createElementNS(W, 'w:b'), rPr.firstChild);
      });
      const caught = await emphasisFormatsCheck(SOURCE, profile, PROFILE, created.lowering, bolded);
      expect(caught).toMatchObject({ passed: false, mismatches: [{ text: 'Widget', expected: 'not bold underline', actual: 'bold underline' }] });
      // ... and written with a double underline, not the single one the profile sets.
      const doubled = await withPart(created.docx, 'word/document.xml', (document) => {
        const run = elements(document, 'r').find((candidate) => elements(candidate, 't').some((t) => t.textContent === 'Widget'))!;
        elements(run, 'u')[0]!.setAttributeNS(W, 'w:val', 'double');
      });
      expect(await emphasisFormatsCheck(SOURCE, profile, PROFILE, created.lowering, doubled)).toMatchObject({ passed: false, unverifiedParagraphs: 0, mismatches: [{ text: 'Widget', expected: 'not bold underline', actual: 'not bold double underline' }] });
      // A {% b %} word written plain is caught too.
      const unbolded = await withPart(created.docx, 'word/document.xml', (document) => {
        const run = elements(document, 'r').find((candidate) => elements(candidate, 't').some((t) => t.textContent === 'plain bold'))!;
        for (const b of elements(run, 'b')) b.parentNode!.removeChild(b);
      });
      expect(await emphasisFormatsCheck(SOURCE, profile, PROFILE, created.lowering, unbolded)).toMatchObject({ passed: false, mismatches: [{ text: 'plain bold', expected: 'bold', actual: 'not bold' }] });
      // A footnote's strong word written without its underline.
      const footnote = await withPart(created.docx, 'word/footnotes.xml', (document) => {
        const run = elements(document, 'r').find((candidate) => elements(candidate, 't').some((t) => t.textContent === 'note'))!;
        for (const u of elements(run, 'u')) u.parentNode!.removeChild(u);
      });
      expect(await emphasisFormatsCheck(SOURCE, profile, PROFILE, created.lowering, footnote)).toMatchObject({ passed: false, mismatches: [{ story: 'footnote', paragraph: 1, text: 'note', expected: 'not bold underline', actual: 'not bold not underline' }] });
      // A run-in heading's emphasis, and a note's lead-in, written plain.
      const runIn = '---\nheading-numbers: legal\n---\n\n# T\n\n## Covenants\n\n### **Notices**\n\nAll {% ntd id="n" %}notices{% /ntd %} in writing.\n\n{% rationale for="n" visibility="external-facing" %}\nA note.\n{% /rationale %}\n';
      const runInProfile = { ...PROFILE, headingFormats: { 2: { runIn: true } } };
      const ran = await createDocumentFromMarkdoc(runIn, { profile: runInProfile, notes: { mode: 'footnotes' } });
      expect(ran.certificate.checks.emphasisFormats).toMatchObject({ passed: true, paragraphs: 1, footnoteParagraphs: 1, unmappedParagraphs: 0 });
      const strip = (name: string, text: string, local: string) => withPart(ran.docx, name, (document) => {
        const run = elements(document, 'r').find((candidate) => elements(candidate, 't').some((t) => t.textContent === text))!;
        for (const element of elements(run, local)) element.parentNode!.removeChild(element);
      });
      expect(await emphasisFormatsCheck(runIn, resolveCreationProfile(runInProfile), runInProfile, ran.lowering, await strip('word/document.xml', 'Notices', 'u'))).toMatchObject({ passed: false, mismatches: [{ story: 'body', text: 'Notices' }] });
      expect(await emphasisFormatsCheck(runIn, resolveCreationProfile(runInProfile), runInProfile, ran.lowering, await strip('word/footnotes.xml', 'Note to Draft:', 'b'))).toMatchObject({ passed: false, mismatches: [{ story: 'footnote', text: 'Note to Draft:', expected: 'bold not italic', actual: 'not bold not italic' }] });
      // A cross-reference's number and a fill-in's brackets under strong are held to it too.
      const shown = '---\nheading-numbers: legal\n---\n\n# T\n\n## Target {% #art %}\n\nSee **{% xref to="art" /%}** and a **{% fill %}Firm{% /fill %}** word.\n';
      const shownBuild = await createDocumentFromMarkdoc(shown, { profile: PROFILE });
      const shownCheck = shownBuild.certificate.checks.emphasisFormats!;
      expect(shownCheck).toMatchObject({ passed: true, unmappedParagraphs: 0, unverifiedParagraphs: 0 });
      // "ARTICLE I" (seven letters and the numeral; the space is skipped) and "[Firm]".
      expect(shownCheck.characters).toBe(14);
      const unlined = (keep: (text: string) => boolean) => withPart(shownBuild.docx, 'word/document.xml', (document) => {
        for (const run of elements(document, 'r')) {
          const text = elements(run, 't').map((t) => t.textContent ?? '').join('');
          if (text === '' || keep(text)) continue;
          for (const u of elements(run, 'u')) u.parentNode!.removeChild(u);
        }
      });
      // The fill's run without its underline: its bracket, read first, is reported.
      expect(await emphasisFormatsCheck(shown, resolveCreationProfile(PROFILE), PROFILE, shownBuild.lowering, await unlined((text) => text !== '[Firm]'))).toMatchObject({ passed: false, mismatches: [{ text: '[' }] });
      // The reference's displayed result without its underline, the field's other runs unchanged.
      expect(await emphasisFormatsCheck(shown, resolveCreationProfile(PROFILE), PROFILE, shownBuild.lowering, await unlined((text) => text !== 'ARTICLE I'))).toMatchObject({ passed: false, mismatches: [{ text: 'ARTICLE I', expected: 'not bold underline', actual: 'not bold not underline' }] });
      // A footnote and a note written on their tag's line, and a lead-in given formatting its style does not set.
      const oneLine = '# T\n\nAll {% ntd id="n" %}notices{% /ntd %} in writing.{% fnref id="f1" /%}\n\n{% rationale for="n" visibility="external-facing" %}A **firm** note.{% /rationale %}\n\n{% footnote id="f1" %}The **note** text.{% /footnote %}\n';
      for (const noteLeadInStyle of ['plain', 'italic', 'bold'] as const) {
        const input = { ...PROFILE, noteLeadInStyle };
        const resolved = resolveCreationProfile(input);
        const one = await createDocumentFromMarkdoc(oneLine, { profile: input, notes: { mode: 'footnotes' } });
        expect(one.certificate.checks.emphasisFormats, noteLeadInStyle).toMatchObject({ passed: true, footnoteParagraphs: 2, unmappedParagraphs: 0, unverifiedParagraphs: 0 });
        const change = (text: string, change: (document: Document, rPr: Element) => void) => withPart(one.docx, 'word/footnotes.xml', (document) => {
          // A plain lead-in shares its run with the text after it.
          const run = elements(document, 'r').find((candidate) => elements(candidate, 't').some((t) => (t.textContent ?? '').startsWith(text)))!;
          let rPr = elements(run, 'rPr')[0];
          if (!rPr) {
            rPr = document.createElementNS(W, 'w:rPr');
            run.insertBefore(rPr, run.firstChild);
          }
          change(document, rPr);
        });
        const removeUnderline = (_document: Document, rPr: Element) => { for (const u of elements(rPr, 'u')) rPr.removeChild(u); };
        expect(await emphasisFormatsCheck(oneLine, resolved, input, one.lowering, await change('note', removeUnderline))).toMatchObject({ passed: false, mismatches: [{ story: 'footnote', text: 'note' }] });
        expect(await emphasisFormatsCheck(oneLine, resolved, input, one.lowering, await change('firm', removeUnderline))).toMatchObject({ passed: false, mismatches: [{ story: 'footnote', text: 'firm' }] });
        const flip = noteLeadInStyle === 'bold' ? 'i' : 'b';
        const toggled = await change('Note to Draft:', (document, rPr) => {
          for (const element of elements(rPr, flip)) rPr.removeChild(element);
          rPr.insertBefore(document.createElementNS(W, `w:${flip}`), rPr.firstChild);
        });
        expect(await emphasisFormatsCheck(oneLine, resolved, input, one.lowering, toggled), noteLeadInStyle).toMatchObject({ passed: false, mismatches: [{ story: 'footnote', text: 'Note to Draft:' }] });
        // ... or another lead-in in its place.
        const renamed = await withPart(one.docx, 'word/footnotes.xml', (document) => {
          const t = elements(document, 't').find((candidate) => (candidate.textContent ?? '').startsWith('Note to Draft:'))!;
          t.textContent = t.textContent!.replace('Note to Draft:', 'Wrong Prefix:');
        });
        expect(await emphasisFormatsCheck(oneLine, resolved, input, one.lowering, renamed), noteLeadInStyle).toMatchObject({ passed: false, mismatches: [{ story: 'footnote', text: 'Note to Draft:', actual: expect.stringContaining('Wrong Prefix:') }] });
      }
    },
  );

  test.openspec('[SDX-MDOC-EMPH-04] pull reads the formats back as the source markup')(
    'Scenario: pull reads the formats back as the source markup',
    async () => {
      const source = '# T\n\n"**Widget**" means the device and {% b %}Bold Term{% /b %} applies.\n\nAn anchor paragraph.\n';
      const base = await createDocumentFromMarkdoc(source, { profile: PROFILE });
      // An unchanged build pulls clean.
      expect(await pullCreationEdits({ source, profile: PROFILE, base, edited: base.docx })).toMatchObject({ complete: true, changes: [], diagnostics: [] });
      // An edit inside strong keeps its markup.
      const edited = await withPart(base.docx, 'word/document.xml', (document) => {
        const t = elements(document, 't').find((candidate) => candidate.textContent === 'Widget')!;
        t.textContent = 'Gadget';
      });
      const pulled = await pullCreationEdits({ source, profile: PROFILE, base, edited });
      expect(pulled).toMatchObject({ complete: true, diagnostics: [] });
      expect(pulled.pulledSource).toBe(source.replace('**Widget**', '**Gadget**'));
      // A paragraph added in Word with bold and underlined runs: bold is written {% b %} (strong is not bold here), underline {% u %}.
      const added = await withPart(base.docx, 'word/document.xml', (document) => {
        const anchor = elements(document, 'p').find((p) => (p.textContent ?? '').includes('An anchor paragraph.'))!;
        const copy = anchor.cloneNode(true) as Element;
        for (const run of elements(copy, 'r')) run.parentNode!.removeChild(run);
        const run = (text: string, props: string[]) => {
          const r = document.createElementNS(W, 'w:r');
          if (props.length > 0) {
            const rPr = document.createElementNS(W, 'w:rPr');
            for (const prop of props) {
              const element = document.createElementNS(W, `w:${prop}`);
              if (prop === 'u') element.setAttributeNS(W, 'w:val', 'single');
              rPr.appendChild(element);
            }
            r.appendChild(rPr);
          }
          const t = document.createElementNS(W, 'w:t');
          t.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve');
          t.textContent = text;
          r.appendChild(t);
          copy.appendChild(r);
        };
        run('New ', []);
        run('bold', ['b']);
        run(' and ', []);
        run('lined', ['u']);
        run(' words.', []);
        anchor.parentNode!.insertBefore(copy, anchor.nextSibling);
      });
      const addedPulled = await pullCreationEdits({ source, profile: PROFILE, base, edited: added });
      expect(addedPulled).toMatchObject({ complete: true, diagnostics: [] });
      expect(addedPulled.pulledSource).toContain('New {% b %}bold{% /b %} and {% u %}lined{% /u %} words.');
      // Under the house style the same paragraph writes bold as **.
      // A heading whose text starts like a list marker keeps it as text: an edit to it pulls.
      const numbered = '# T\n\n## 1. Word\n';
      const numberedBase = await createDocumentFromMarkdoc(numbered, { profile: PROFILE });
      const renamed = await withPart(numberedBase.docx, 'word/document.xml', (document) => {
        const t = elements(document, 't').find((candidate) => (candidate.textContent ?? '').includes('Word'))!;
        t.textContent = t.textContent!.replace('Word', 'New');
      });
      expect(await pullCreationEdits({ source: numbered, profile: PROFILE, base: numberedBase, edited: renamed })).toMatchObject({ complete: true, pulledSource: '# T\n\n## 1. New\n' });
      const houseSource = '# T\n\nAn anchor paragraph.\n';
      const houseBase = await createDocumentFromMarkdoc(houseSource);
      const houseAdded = await withPart(houseBase.docx, 'word/document.xml', (document) => {
        const anchor = elements(document, 'p').find((p) => (p.textContent ?? '').includes('An anchor paragraph.'))!;
        const copy = anchor.cloneNode(true) as Element;
        const t = elements(copy, 't')[0]!;
        t.textContent = 'Bold';
        const rPr = document.createElementNS(W, 'w:rPr');
        rPr.appendChild(document.createElementNS(W, 'w:b'));
        t.parentNode!.insertBefore(rPr, t);
        anchor.parentNode!.insertBefore(copy, anchor.nextSibling);
      });
      const housePulled = await pullCreationEdits({ source: houseSource, base: houseBase, edited: houseAdded });
      expect(housePulled.pulledSource).toContain('**Bold**');
    },
  );
  test.openspec('[SDX-MDOC-EMPH-05] strongEmphasis sets how strong emphasis formats its text')(
    'Scenario: strongEmphasis sets how strong emphasis formats its text',
    async () => {
      const profileInput = { emphasisFormats: { strongEmphasis: { bold: false, italic: false, underline: 'single' } } };
      const source = '# T\n\n"***Widget***" means the device and **_Gadget_** the part. **Note:** read *see* below and *a **partial** nest*.\n\nAn anchor paragraph.\n';
      const created = await createDocumentFromMarkdoc(source, { profile: profileInput });
      expect(created.certificate.passed).toBe(true);
      expect(created.certificate.checks.emphasisFormats).toMatchObject({ passed: true, mismatches: [], unmappedParagraphs: 0, unverifiedParagraphs: 0, negativeControlDetected: true });
      const body = 'word/document.xml';
      // Widget, in either nesting order, is underlined and not bold or italic; Note stays bold and see italic.
      expect(await formatOf(created.docx, body, 'Widget')).toEqual({ b: false, i: false, u: true });
      expect(await formatOf(created.docx, body, 'Gadget')).toEqual({ b: false, i: false, u: true });
      expect(await formatOf(created.docx, body, 'Note:')).toEqual({ b: true, i: false, u: false });
      expect(await formatOf(created.docx, body, 'see')).toEqual({ b: false, i: true, u: false });
      // Partial nesting keeps the combined bold italic.
      expect(await formatOf(created.docx, body, 'partial')).toEqual({ b: true, i: true, u: false });
      // Under the house profile, ***Widget*** is bold italic as before.
      const house = await createDocumentFromMarkdoc(source);
      expect(await formatOf(house.docx, body, 'Widget')).toEqual({ b: true, i: true, u: false });
      expect(created.text).toBe(house.text);
      // A strongEmphasis equal to what strong and emphasis already combine to changes nothing.
      expect(resolveCreationProfile({ emphasisFormats: { strongEmphasis: { bold: true, italic: true } } })).not.toHaveProperty('emphasisFormats');
      expect(resolveCreationProfile({ emphasisFormats: { strongEmphasis: { bold: true, underline: 'single' } } }).emphasisFormats).toEqual({ strongEmphasis: { underline: 'single' } });
      // A key the two nesting orders disagree on is kept.
      expect(resolveCreationProfile({ emphasisFormats: { strong: { italic: false }, strongEmphasis: { italic: false } } }).emphasisFormats).toEqual({ strong: { italic: false }, strongEmphasis: { italic: false } });
      // A chain of pairs (emphasis, strong, emphasis or the reverse) holds strongEmphasis through to its text.
      const chained = '# T\n\n***_Alpha_*** and **_**Beta**_**.\n\nAn anchor paragraph.\n';
      const chainedBuild = await createDocumentFromMarkdoc(chained, { profile: profileInput });
      expect(chainedBuild.certificate.checks.emphasisFormats).toMatchObject({ passed: true, mismatches: [], unverifiedParagraphs: 0 });
      expect(await formatOf(chainedBuild.docx, body, 'Alpha')).toEqual({ b: false, i: false, u: true });
      expect(await formatOf(chainedBuild.docx, body, 'Beta')).toEqual({ b: false, i: false, u: true });
      expect(await pullCreationEdits({ source: chained, profile: profileInput, base: chainedBuild, edited: chainedBuild.docx })).toMatchObject({ complete: true, changes: [], diagnostics: [] });
      const same = await createDocumentFromMarkdoc(source, { profile: { emphasisFormats: { strongEmphasis: { bold: true, italic: true } } } });
      expect(Buffer.compare(same.docx, house.docx)).toBe(0);
      expect(JSON.stringify(same.certificate)).toBe(JSON.stringify(house.certificate));
      for (const [strongEmphasis, message] of [
        [null, 'emphasisFormats.strongEmphasis must be an object'],
        [{ caps: true }, "emphasisFormats.strongEmphasis has unknown key 'caps'"],
        [{ bold: 'no' }, 'emphasisFormats.strongEmphasis.bold must be true or false'],
        [{ underline: 'double' }, 'emphasisFormats.strongEmphasis.underline must be one of'],
      ] as const) {
        await expect(createDocumentFromMarkdoc('# T\n\nText.\n', { profile: { emphasisFormats: { strongEmphasis } } }), JSON.stringify(strongEmphasis)).rejects.toMatchObject({ code: 'INVALID_CREATION_PROFILE', message: expect.stringContaining(message) });
      }

      // The check holds Widget to strongEmphasis: written bold italic, as the combined result would be, it is named.
      const resolved = resolveCreationProfile(profileInput);
      const combined = await withPart(created.docx, body, (document) => {
        const run = elements(document, 'r').find((candidate) => elements(candidate, 't').some((t) => t.textContent === 'Widget'))!;
        for (const local of ['b', 'i']) elements(run, local)[0]!.removeAttributeNS(W, 'val');
      });
      expect(await emphasisFormatsCheck(source, resolved, profileInput, created.lowering, combined)).toMatchObject({ passed: false, mismatches: [{ text: 'Widget', expected: 'not bold not italic underline', actual: 'bold italic underline' }] });

      // An unchanged build pulls clean; an edit inside ***Widget*** stays in ***.
      expect(await pullCreationEdits({ source, profile: profileInput, base: created, edited: created.docx })).toMatchObject({ complete: true, changes: [], diagnostics: [] });
      const renamed = await withPart(created.docx, body, (document) => {
        elements(document, 't').find((candidate) => candidate.textContent === 'Widget')!.textContent = 'Sprocket';
      });
      const pulled = await pullCreationEdits({ source, profile: profileInput, base: created, edited: renamed });
      expect(pulled).toMatchObject({ complete: true, diagnostics: [] });
      expect(pulled.pulledSource).toBe(source.replace('***Widget***', '***Sprocket***'));
      // A bold italic run added in Word is not written as ***, which strongEmphasis would format.
      const added = await withPart(created.docx, body, (document) => {
        const anchor = elements(document, 'p').find((p) => (p.textContent ?? '').includes('An anchor paragraph.'))!;
        const copy = anchor.cloneNode(true) as Element;
        for (const run of elements(copy, 'r')) run.parentNode!.removeChild(run);
        const run = (text: string, props: string[]) => {
          const r = document.createElementNS(W, 'w:r');
          const rPr = document.createElementNS(W, 'w:rPr');
          for (const prop of props) rPr.appendChild(document.createElementNS(W, `w:${prop}`));
          r.appendChild(rPr);
          const t = document.createElementNS(W, 'w:t');
          t.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve');
          t.textContent = text;
          r.appendChild(t);
          copy.appendChild(r);
        };
        run('New ', []);
        run('both', ['b', 'i']);
        run(' words.', []);
        anchor.parentNode!.insertBefore(copy, anchor.nextSibling);
      });
      const addedPulled = await pullCreationEdits({ source, profile: profileInput, base: created, edited: added });
      expect(addedPulled).toMatchObject({ complete: true, diagnostics: [] });
      expect(addedPulled.pulledSource).toContain('New {% b %}*both*{% /b %} words.');
      const rebuilt = await createDocumentFromMarkdoc(addedPulled.pulledSource!, { profile: profileInput });
      expect(await formatOf(rebuilt.docx, body, 'both')).toEqual({ b: true, i: true, u: false });
    },
  );
});

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { afterEach, describe, expect } from 'vitest';
import { parseXml, serializeXml } from '@usejunior/docx-core';
import { testAllure } from '../../../docx-core/src/testing/allure-test.js';
import { commandHelp } from '../cli-help.js';
import { importDocxToMarkdoc } from '../import.js';
import { lintCreationSource } from './cli-create.js';
import { createDocumentFromMarkdoc, footnoteFormatCheck } from './create.js';
import { resolveCreationProfile } from './profile.js';
import { pullCreationEdits } from './pull.js';
import { readCreatedDocx } from './readback.js';

const TEST_FEATURE = 'add-created-footnote-format';
const test = testAllure
  .epic('DOCX Markdoc')
  .withLabels({
    feature: TEST_FEATURE,
    story: 'Issue 1784 footnote text size, space after and number separator from the style profile',
    severity: 'critical',
  })
  .conformance({ spec: 'ECMA-376', edition: 5, part: 1, section: '17.11.13' })
  .conformance({ spec: 'ECMA-376', edition: 5, part: 1, section: '17.7.4.17' });

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

/** The issue's profile: 12 pt body, footnotes at 11 pt with 12 pt after each and a tab after the number. */
const PROFILE = { sizePt: 12, footnoteFormat: { sizePt: 11, spacingAfterPt: 12, numberSeparator: 'tab' } };

/** Two notes, the second with two paragraphs. Synthetic text. */
const SOURCE = [
  '# Services Agreement',
  '',
  'The Supplier shall deliver the Services{% fnref id="f1" /%} and the Customer shall pay the Fees{% fnref id="f2" /%}.',
  '',
  '{% footnote id="f1" %}',
  'Services means the work described in the schedule.',
  '{% /footnote %}',
  '',
  '{% footnote id="f2" %}',
  'Fees are due within thirty days.',
  '',
  'A second paragraph of the same note.',
  '{% /footnote %}',
  '',
].join('\n');

/** A source note and a note to draft, which footnote notes mode renders as a footnote too. */
const NOTES_SOURCE = [
  '# Services Agreement',
  '',
  'The Supplier shall deliver the Services{% fnref id="f1" /%} and the {% ntd id="term" %}Services within 30 days{% /ntd %}.',
  '',
  '{% footnote id="f1" %}Services means the work described in the schedule.{% /footnote %}',
  '',
  '{% rationale for="term" visibility="external-facing" %}',
  'The delivery period is under discussion.',
  '{% /rationale %}',
  '',
].join('\n');

const elements = (parent: Element | undefined, name: string): Element[] => (parent ? Array.from(parent.childNodes).filter((node): node is Element => node.nodeType === 1 && (node as Element).localName === name) : []);
const first = (parent: Element | undefined, name: string): Element | undefined => elements(parent, name)[0];
const val = (element: Element | undefined, name = 'val'): string | undefined => (element ? (element.getAttributeNS(W, name) ?? '') : undefined);

async function partText(docx: Buffer, name: string): Promise<string | undefined> {
  return (await JSZip.loadAsync(docx)).file(name)?.async('string');
}

async function part(docx: Buffer, name: string): Promise<Document> {
  return parseXml((await partText(docx, name))!);
}

/** A copy of a DOCX with one part changed through the DOM. */
async function withPart(docx: Buffer, name: string, change: (document: Document) => void): Promise<Buffer> {
  const zip = await JSZip.loadAsync(docx);
  const document = parseXml(await zip.file(name)!.async('string'));
  change(document);
  zip.file(name, serializeXml(document));
  return zip.generateAsync({ type: 'nodebuffer' });
}

/** The styles.xml definition of `styleId`. */
async function styleOf(docx: Buffer, styleId: string): Promise<Element | undefined> {
  return Array.from((await part(docx, 'word/styles.xml')).getElementsByTagNameNS(W, 'style')).find((style) => val(style, 'styleId') === styleId);
}

/** Each numbered note's first paragraph as the sequence of its run contents: `ref`, `tab`, `t:<text>`. */
async function noteOpenings(docx: Buffer): Promise<string[][]> {
  const footnotes = await part(docx, 'word/footnotes.xml');
  return Array.from(footnotes.getElementsByTagNameNS(W, 'footnote')).filter((note) => !note.getAttributeNS(W, 'type')).map((note) => {
    const paragraph = first(note, 'p')!;
    return elements(paragraph, 'r').flatMap((run) => Array.from(run.childNodes).filter((child): child is Element => child.nodeType === 1).flatMap((child) => {
      if (child.localName === 'footnoteRef') return ['ref'];
      if (child.localName === 'tab') return ['tab'];
      if (child.localName === 't') return [`t:${child.textContent ?? ''}`];
      return [];
    }));
  });
}

/** The first note's separator run (the run after the w:footnoteRef run). */
function separatorRun(document: Document): Element {
  const mark = document.getElementsByTagNameNS(W, 'footnoteRef')[0]!.parentNode as Element;
  let next = mark.nextSibling;
  while (next && next.nodeType !== 1) next = next.nextSibling;
  return next as Element;
}

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe('Traceability: footnote text formatting from the style profile', () => {
  test.openspec('[SDX-MDOC-FNFORMAT-01] footnoteFormat sets the size, the space after and a tab after the number for every footnote')(
    'Scenario: footnoteFormat sets the size, the space after and a tab after the number for every footnote',
    async () => {
      const created = await createDocumentFromMarkdoc(SOURCE, { profile: PROFILE });
      expect(Object.entries(created.certificate.checks).filter(([, check]) => !check.passed)).toEqual([]);
      expect(created.certificate.passed).toBe(true);
      expect(created.certificate.checks.footnoteFormat).toMatchObject({ passed: true, notes: 2, mismatches: [], negativeControlDetected: true });

      // The footnote text style: 11 pt, 12 pt after, single-spaced, based on Normal, under Word's built-in name.
      const style = (await styleOf(created.docx, 'FootnoteText'))!;
      expect(val(first(style, 'name'))).toBe('footnote text');
      expect(val(first(style, 'basedOn'))).toBe('Normal');
      expect(val(first(first(style, 'rPr'), 'sz'))).toBe('22');
      const spacing = first(first(style, 'pPr'), 'spacing')!;
      expect([val(spacing, 'after'), val(spacing, 'line'), val(spacing, 'lineRule')]).toEqual(['240', '240', 'auto']);
      // The body keeps its own 12 pt.
      expect(created.readback.documentDefaults).toContain('sz(val=24)');

      // Each note opens with its number, a tab run, then its text; every word of every note is kept.
      expect(await noteOpenings(created.docx)).toEqual([
        ['ref', 'tab', 't:Services means the work described in the schedule.'],
        ['ref', 'tab', 't:Fees are due within thirty days.'],
      ]);
      expect(created.readback.footnotes).toEqual([
        ['\tServices means the work described in the schedule.'],
        ['\tFees are due within thirty days.', 'A second paragraph of the same note.'],
      ]);
      expect(created.readback.footnoteSeparators).toEqual(['tab', 'tab']);
      expect(created.text).toContain('[1]\tServices means the work described in the schedule.');

      // Import reads the tab as the separator, not as note text, so the round trip keeps the notes' words exactly.
      expect(created.certificate.checks.roundTrip.footnotes?.comparison.passed).toBe(true);
      const imported = await importDocxToMarkdoc(created.docx);
      expect(imported.markdoc).toContain('Services means the work described in the schedule.');
      expect(imported.markdoc).not.toContain('&#9;');

      // Notes to draft rendered as footnotes take the same format: the lead-in follows the tab.
      const notes = await createDocumentFromMarkdoc(NOTES_SOURCE, { profile: PROFILE, notes: { mode: 'footnotes' } });
      expect(notes.certificate.passed).toBe(true);
      expect(notes.certificate.checks.footnoteFormat).toMatchObject({ passed: true, notes: 2 });
      expect(notes.readback.footnotes).toEqual([['\tServices means the work described in the schedule.'], ['\tNote to Draft: The delivery period is under discussion.']]);

      // "none" runs the text on from the number; a format that sets only the separator keeps the built-in style.
      const none = await createDocumentFromMarkdoc(SOURCE, { profile: { footnoteFormat: { numberSeparator: 'none' } } });
      expect(none.certificate.passed).toBe(true);
      expect((await noteOpenings(none.docx))[0]).toEqual(['ref', 't:Services means the work described in the schedule.']);
      expect(none.readback.footnoteSeparators).toEqual(['none', 'none']);
      const house = await createDocumentFromMarkdoc(SOURCE);
      expect(await partText(none.docx, 'word/styles.xml')).toBe(await partText(house.docx, 'word/styles.xml'));
      // A note whose own text opens with a space, a no-break space or a tab keeps it, whatever follows the number.
      for (const opening of ['&#32;', '&nbsp;', '&#9;']) {
        const authored = SOURCE.replace('Services means the work', `${opening}**Services** means the work`);
        for (const numberSeparator of ['space', 'tab', 'none']) {
          const built = await createDocumentFromMarkdoc(authored, { profile: { footnoteFormat: { numberSeparator } } });
          expect(built.certificate.passed, `${opening} ${numberSeparator}`).toBe(true);
          const separator = { space: ' ', tab: '\t', none: '' }[numberSeparator];
          expect(built.readback.footnotes[0], `${opening} ${numberSeparator}`).toEqual([`${separator}${{ '&#32;': ' ', '&nbsp;': '\u00a0', '&#9;': '\t' }[opening]}Services means the work described in the schedule.`]);
        }
      }

      // A size alone keeps the house space after (none) and the house space after the number.
      const sized = await createDocumentFromMarkdoc(SOURCE, { profile: { footnoteFormat: { sizePt: 10.5 } } });
      expect(sized.certificate.passed).toBe(true);
      expect(sized.readback.footnoteTextFormat).toBe('sz=21 szCs=21 spacing.after=0 spacing.line=240 spacing.lineRule=auto');
      expect(sized.readback.footnoteSeparators).toEqual(['space', 'space']);

      expect(commandHelp('create')).toContain('footnoteFormat');
    },
  );

  test.openspec('[SDX-MDOC-FNFORMAT-02] without footnoteFormat the footnotes are unchanged, and invalid values fail closed')(
    'Scenario: without footnoteFormat the footnotes are unchanged, and invalid values fail closed',
    async () => {
      // The house build: docx-core's built-in footnote text style (10 pt, no space after) and a single space after the number.
      const house = await createDocumentFromMarkdoc(SOURCE, { profile: { sizePt: 12 } });
      expect(house.certificate.passed).toBe(true);
      expect(house.certificate.checks.footnoteFormat).toBeUndefined();
      expect(house.lowering.spec.styles?.some((style) => style.styleId === 'FootnoteText')).toBe(false);
      const runs = house.lowering.spec.sections.flatMap((section) => section.blocks).flatMap((block) => (block.kind === 'paragraph' ? block.runs : []));
      expect(runs.filter((run) => run.kind === 'footnote').map((run) => Object.keys(run).sort())).toEqual([['blocks', 'kind'], ['blocks', 'kind']]);
      const builtIn = (await styleOf(house.docx, 'FootnoteText'))!;
      expect(first(builtIn, 'semiHidden')).toBeDefined();
      expect(val(first(first(builtIn, 'rPr'), 'sz'))).toBe('20');
      expect(house.readback.footnoteTextFormat).toBe('sz=20 szCs=20 spacing.after=0 spacing.line=240 spacing.lineRule=auto');
      expect((await noteOpenings(house.docx))[0]).toEqual(['ref', 't: ', 't:Services means the work described in the schedule.']);

      // The house values written out, or an empty footnoteFormat, build the same bytes.
      for (const footnoteFormat of [{}, { numberSeparator: 'space' }]) {
        const same = await createDocumentFromMarkdoc(SOURCE, { profile: { sizePt: 12, footnoteFormat } });
        expect(same.docx.equals(house.docx), JSON.stringify(footnoteFormat)).toBe(true);
      }
      // Without a footnote the format has nothing to apply to: no footnote style, the same bytes as the house build.
      const plain = '# Letter\n\nNo notes here.\n';
      expect((await createDocumentFromMarkdoc(plain, { profile: PROFILE })).docx.equals((await createDocumentFromMarkdoc(plain, { profile: { sizePt: 12 } })).docx)).toBe(true);

      const invalid: Array<[unknown, string]> = [
        [[], 'footnoteFormat must be an object'],
        [null, 'footnoteFormat must be an object'],
        [{ size: 11 }, "footnoteFormat has unknown key 'size'"],
        [{ sizePt: 0 }, 'footnoteFormat.sizePt must be a number of points from 1 to 72 in half-point steps'],
        [{ sizePt: 10.25 }, 'footnoteFormat.sizePt must be'],
        [{ sizePt: 73 }, 'footnoteFormat.sizePt must be'],
        [{ sizePt: '11' }, 'footnoteFormat.sizePt must be'],
        [{ sizePt: null }, 'footnoteFormat.sizePt must be'],
        [{ spacingAfterPt: -1 }, 'footnoteFormat.spacingAfterPt must be a number of points from 0 to 72'],
        [{ spacingAfterPt: 73 }, 'footnoteFormat.spacingAfterPt must be'],
        [{ spacingAfterPt: null }, 'footnoteFormat.spacingAfterPt must be'],
        [{ numberSeparator: 'Tab' }, 'footnoteFormat.numberSeparator must be "space", "tab", "none"'],
        [{ numberSeparator: null }, 'footnoteFormat.numberSeparator must be'],
        [{ numberSeparator: ' ' }, 'footnoteFormat.numberSeparator must be'],
      ];
      for (const [footnoteFormat, message] of invalid) {
        await expect(createDocumentFromMarkdoc(SOURCE, { profile: { footnoteFormat } }), JSON.stringify(footnoteFormat)).rejects.toMatchObject({ code: 'INVALID_CREATION_PROFILE', message: expect.stringContaining(message) });
      }
      // The lint (validate --create) reads the same profile and fails the same way.
      const directory = await mkdtemp(path.join(tmpdir(), 'footnote-format-'));
      directories.push(directory);
      await writeFile(path.join(directory, 'source.mdoc'), SOURCE);
      for (const [footnoteFormat, message] of invalid) {
        await writeFile(path.join(directory, 'profile.json'), JSON.stringify({ footnoteFormat }));
        await expect(lintCreationSource(path.join(directory, 'source.mdoc'), { profilePath: path.join(directory, 'profile.json') }), JSON.stringify(footnoteFormat)).rejects.toMatchObject({ code: 'INVALID_CREATION_PROFILE', message: expect.stringContaining(message) });
      }
    },
  );

  test.openspec('[SDX-MDOC-FNFORMAT-03] verification reads the footnote text style and each separator back')(
    'Scenario: verification reads the footnote text style and each separator back',
    async () => {
      const created = await createDocumentFromMarkdoc(SOURCE, { profile: PROFILE });
      const profile = resolveCreationProfile(PROFILE);
      const readWith = async (name: string, change: (document: Document) => void) => readCreatedDocx(await withPart(created.docx, name, change));

      // The style's size, read through the basedOn chain: a size dropped from FootnoteText falls to the document's 12 pt.
      const unsized = await readWith('word/styles.xml', (styles) => {
        const style = Array.from(styles.getElementsByTagNameNS(W, 'style')).find((candidate) => val(candidate, 'styleId') === 'FootnoteText')!;
        style.removeChild(first(style, 'rPr')!);
      });
      expect(footnoteFormatCheck(profile, unsized)!.mismatches).toEqual([{ note: null, part: 'style', expected: 'sz=22 szCs=22 spacing.after=240 spacing.line=240 spacing.lineRule=auto', actual: 'sz=24 szCs=24 spacing.after=240 spacing.line=240 spacing.lineRule=auto' }]);

      // A space in place of the tab, a tab written inside w:t, and a page break in its place are not the tab separator.
      const replaced: Array<[string, (document: Document) => void, string]> = [
        ['space', (document) => {
          const run = separatorRun(document);
          const t = document.createElementNS(W, 'w:t');
          t.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve');
          t.textContent = ' ';
          run.replaceChild(t, first(run, 'tab')!);
        }, 'space'],
        ['text tab', (document) => {
          const run = separatorRun(document);
          const t = document.createElementNS(W, 'w:t');
          t.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve');
          t.textContent = '\t';
          run.replaceChild(t, first(run, 'tab')!);
        }, 'none'],
        ['page break', (document) => {
          const run = separatorRun(document);
          const br = document.createElementNS(W, 'w:br');
          br.setAttributeNS(W, 'w:type', 'page');
          run.replaceChild(br, first(run, 'tab')!);
        }, 'other(br)'],
        ['removed', (document) => {
          const run = separatorRun(document);
          run.parentNode!.removeChild(run);
        }, 'none'],
        ['two tabs', (document) => {
          const run = separatorRun(document);
          run.appendChild(document.createElementNS(W, 'w:tab'));
        }, 'other(tab tab)'],
        ['a second tab run', (document) => {
          const run = separatorRun(document);
          run.parentNode!.insertBefore(run.cloneNode(true), run);
        }, 'other(tab tab)'],
        ['a tab in the number run', (document) => {
          const mark = document.getElementsByTagNameNS(W, 'footnoteRef')[0]!.parentNode as Element;
          mark.appendChild(document.createElementNS(W, 'w:tab'));
        }, "other(footnoteRef tab in the number's run)"],
        ['a second number', (document) => {
          const mark = document.getElementsByTagNameNS(W, 'footnoteRef')[0]!.parentNode as Element;
          mark.appendChild(document.createElementNS(W, 'w:footnoteRef'));
        }, "other(footnoteRef footnoteRef in the number's run)"],
      ];
      for (const [label, change, actual] of replaced) {
        const read = await readWith('word/footnotes.xml', change);
        expect(footnoteFormatCheck(profile, read)!.mismatches, label).toEqual([{ note: 1, part: 'separator', expected: 'tab', actual }]);
      }

      // Against the notes' projected texts, white space added or lost around the separator shows as the opening: a
      // tab typed at the start of the note's text after the tab run, or a second space run where the note opens with one.
      const typedTab = await readWith('word/footnotes.xml', (document) => {
        const run = separatorRun(document);
        let next = run.nextSibling;
        while (next && next.nodeType !== 1) next = next.nextSibling;
        const t = first(next as Element, 't')!;
        t.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve');
        t.textContent = `\t${t.textContent}`;
      });
      expect(footnoteFormatCheck(profile, typedTab, created.lowering.projection)!.mismatches).toEqual([{ note: 1, part: 'opening', expected: '"\\t"', actual: '"\\t\\t"' }]);
      const spaced = SOURCE.replace('Services means the work', '&#32;**Services** means the work');
      const noneProfile = { footnoteFormat: { numberSeparator: 'none' } };
      const spacedBuild = await createDocumentFromMarkdoc(spaced, { profile: noneProfile });
      const doubled = await readCreatedDocx(await withPart(spacedBuild.docx, 'word/footnotes.xml', (document) => {
        const run = separatorRun(document);
        run.parentNode!.insertBefore(run.cloneNode(true), run);
      }));
      expect(footnoteFormatCheck(resolveCreationProfile(noneProfile), doubled, spacedBuild.lowering.projection)!.mismatches).toEqual([{ note: 1, part: 'opening', expected: '" "', actual: '"  "' }]);

      // The complex-script size of the style is read as well as the Latin one.
      const complex = await readWith('word/styles.xml', (styles) => {
        const style = Array.from(styles.getElementsByTagNameNS(W, 'style')).find((candidate) => val(candidate, 'styleId') === 'FootnoteText')!;
        first(first(style, 'rPr'), 'szCs')!.setAttributeNS(W, 'w:val', '24');
      });
      expect(footnoteFormatCheck(profile, complex)!.mismatches).toEqual([{ note: null, part: 'style', expected: 'sz=22 szCs=22 spacing.after=240 spacing.line=240 spacing.lineRule=auto', actual: 'sz=22 szCs=24 spacing.after=240 spacing.line=240 spacing.lineRule=auto' }]);

      // A size or spacing set directly on a note's paragraph or run, over the style's, shows too.
      const direct = await readWith('word/footnotes.xml', (document) => {
        const paragraph = document.getElementsByTagNameNS(W, 'footnoteRef')[0]!.parentNode!.parentNode as Element;
        const spacing = document.createElementNS(W, 'w:spacing');
        spacing.setAttributeNS(W, 'w:after', '0');
        first(paragraph, 'pPr')!.appendChild(spacing);
        const text = Array.from(paragraph.getElementsByTagNameNS(W, 't'))[0]!.parentNode as Element;
        const rPr = first(text, 'rPr') ?? text.insertBefore(document.createElementNS(W, 'w:rPr'), text.firstChild);
        const sz = document.createElementNS(W, 'w:sz');
        sz.setAttributeNS(W, 'w:val', '24');
        rPr.appendChild(sz);
      });
      expect(footnoteFormatCheck(profile, direct)!.mismatches).toEqual([{ note: 1, part: 'direct', expected: 'none', actual: 'spacing.after=0 sz=24' }]);

      // A note paragraph moved out of the footnote text style shows too.
      const restyled = await readWith('word/footnotes.xml', (document) => {
        document.getElementsByTagNameNS(W, 'pStyle')[0]!.setAttributeNS(W, 'w:val', 'Normal');
      });
      expect(footnoteFormatCheck(profile, restyled)!.mismatches).toEqual([{ note: 1, part: 'paragraphStyle', expected: 'FootnoteText', actual: 'Normal' }]);

      // Without footnoteFormat the check is absent while the notes read as the house ones, and fails when they do not.
      const house = resolveCreationProfile({ sizePt: 12 });
      expect(footnoteFormatCheck(house, (await createDocumentFromMarkdoc(SOURCE, { profile: { sizePt: 12 } })).readback)).toBeUndefined();
      expect(footnoteFormatCheck(house, created.readback)!.mismatches).toEqual([
        { note: null, part: 'style', expected: 'sz=20 szCs=20 spacing.after=0 spacing.line=240 spacing.lineRule=auto', actual: 'sz=22 szCs=22 spacing.after=240 spacing.line=240 spacing.lineRule=auto' },
        { note: 1, part: 'separator', expected: 'space', actual: 'tab' },
        { note: 2, part: 'separator', expected: 'space', actual: 'tab' },
      ]);
      // A document without footnotes has nothing to check.
      expect(footnoteFormatCheck(profile, (await createDocumentFromMarkdoc('# Letter\n\nNo notes here.\n', { profile: PROFILE })).readback)).toBeUndefined();
    },
  );

  test.openspec('[SDX-MDOC-FNFORMAT-04] pull reads the formatted notes as built and reports a changed separator')(
    'Scenario: pull reads the formatted notes as built and reports a changed separator',
    async () => {
      const base = await createDocumentFromMarkdoc(SOURCE, { profile: PROFILE });
      expect(await pullCreationEdits({ source: SOURCE, profile: PROFILE, base, edited: base.docx })).toMatchObject({ complete: true, diagnostics: [], changes: [] });

      // A body edit pulls as usual, and the pulled source builds the same notes again.
      const edited = await withPart(base.docx, 'word/document.xml', (document) => {
        const text = Array.from(document.getElementsByTagNameNS(W, 't')).find((node) => node.textContent?.startsWith('The Supplier shall deliver'))!;
        text.textContent = text.textContent!.replace('The Supplier shall deliver', 'The Supplier must deliver');
      });
      const pulled = await pullCreationEdits({ source: SOURCE, profile: PROFILE, base, edited });
      expect(pulled.diagnostics).toEqual([]);
      expect(pulled.pulledSource).toBe(SOURCE.replace('The Supplier shall deliver', 'The Supplier must deliver'));
      expect((await createDocumentFromMarkdoc(pulled.pulledSource!, { profile: PROFILE })).readback.footnotes).toEqual(base.readback.footnotes);

      // The tab replaced by a space in Word, or the footnote size changed, is reported and not carried.
      const spaced = await withPart(base.docx, 'word/footnotes.xml', (document) => {
        const run = separatorRun(document);
        const t = document.createElementNS(W, 'w:t');
        t.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve');
        t.textContent = ' ';
        run.replaceChild(t, first(run, 'tab')!);
      });
      const separator = await pullCreationEdits({ source: SOURCE, profile: PROFILE, base, edited: spaced });
      expect(separator.complete).toBe(false);
      expect(separator.diagnostics).toEqual([expect.objectContaining({ code: 'PULL_FOOTNOTES_CHANGED' })]);
      // So is the tab typed as text (the same text, not a w:tab), or merged into the run of the note's text.
      const typed = await withPart(base.docx, 'word/footnotes.xml', (document) => {
        const run = separatorRun(document);
        const t = document.createElementNS(W, 'w:t');
        t.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve');
        t.textContent = '\t';
        run.replaceChild(t, first(run, 'tab')!);
      });
      const merged = await withPart(base.docx, 'word/footnotes.xml', (document) => {
        const run = separatorRun(document);
        let next = run.nextSibling;
        while (next && next.nodeType !== 1) next = next.nextSibling;
        run.appendChild(first(next as Element, 't')!);
        next!.parentNode!.removeChild(next!);
      });
      for (const [label, docx] of [['typed', typed], ['merged', merged]] as const) {
        const pulled = await pullCreationEdits({ source: SOURCE, profile: PROFILE, base, edited: docx });
        expect(pulled.complete, label).toBe(false);
        expect(pulled.diagnostics, label).toEqual([expect.objectContaining({ code: 'PULL_FOOTNOTES_CHANGED' })]);
      }
      const resized = await withPart(base.docx, 'word/styles.xml', (styles) => {
        const style = Array.from(styles.getElementsByTagNameNS(W, 'style')).find((candidate) => val(candidate, 'styleId') === 'FootnoteText')!;
        for (const size of elements(first(style, 'rPr'), 'sz').concat(elements(first(style, 'rPr'), 'szCs'))) size.setAttributeNS(W, 'w:val', '20');
      });
      const size = await pullCreationEdits({ source: SOURCE, profile: PROFILE, base, edited: resized });
      expect(size.complete).toBe(false);
      expect(size.diagnostics.length).toBeGreaterThan(0);
    },
  );
});

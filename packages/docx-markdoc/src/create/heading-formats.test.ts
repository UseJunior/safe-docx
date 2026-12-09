import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { afterEach, describe, expect } from 'vitest';
import { parseXml, serializeXml } from '@usejunior/docx-core';
import { testAllure } from '../../../docx-core/src/testing/allure-test.js';
import { commandHelp } from '../cli-help.js';
import { lintCreationSource, requiredPdfText, runCreateCommand } from './cli-create.js';
import { createDocumentFromMarkdoc, headingFormatsCheck, type CreationCertificate } from './create.js';
import type { CreationLowering } from './lower.js';
import { capitalsAsShown, comparePdfWords, projectSourceText } from './oracle.js';
import { resolveCreationProfile } from './profile.js';
import { readCreatedDocx } from './readback.js';
import { pullCreationEdits } from './pull.js';

const TEST_FEATURE = 'add-created-heading-formats';
const test = testAllure
  .epic('DOCX Markdoc')
  .withLabels({
    feature: TEST_FEATURE,
    story: 'Issue 1758 heading formats and their numbering labels from the style profile',
    severity: 'critical',
  })
  .conformance({ spec: 'ECMA-376', edition: 5, part: 1, section: '17.9.24' })
  .conformance({ spec: 'ECMA-376', edition: 5, part: 1, section: '17.3.2.40' });

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

/** The issue's repro. */
const REPRO = ['---', 'heading-numbers: legal', '---', '## Representations', '### Tax Matters.', ''].join('\n');
/** The issue's profile: Section labels plain, Section text underlined only. */
const PROFILE = { headingFormats: { 2: { underline: 'text', bold: false, italic: false } } };

/** Two Articles with Sections and cross-references between them, one to a formatted Section. */
const AGREEMENT = [
  '---',
  'heading-numbers: legal',
  '---',
  '# Services Agreement',
  '',
  '## Definitions {% #art-definitions %}',
  '',
  '### Defined Terms {% #sec-terms %}',
  '',
  'Capitalised terms have the meanings in this Section. Taxes are dealt with in {% xref to="sec-tax" /%}.',
  '',
  '## Representations {% #art-reps %}',
  '',
  '### Tax Matters. {% #sec-tax %}',
  '',
  'Each party has paid its taxes, as defined in {% xref to="sec-terms" /%} and subject to {% xref to="art-definitions" /%}.',
  '',
  '1. Returns filed. {% #clause-returns %}',
  '2. No audits, other than under {% xref to="clause-returns" /%}.',
  '',
].join('\n');

/** The centered Article profile: Articles centered in capitals, Section text underlined only. */
const ARTICLE_PROFILE = { headingFormats: { 1: { align: 'center', caps: true }, 2: { underline: 'text', bold: false, italic: false } } };

type Run = { bold: boolean; italic: boolean; caps: boolean; underline: boolean };

const elements = (parent: Element | undefined, name: string): Element[] => (parent ? Array.from(parent.childNodes).filter((node): node is Element => node.nodeType === 1 && (node as Element).localName === name) : []);
const first = (parent: Element | undefined, name: string): Element | undefined => elements(parent, name)[0];
const val = (element: Element | undefined): string | undefined => (element ? (element.getAttributeNS(W, 'val') ?? '') : undefined);

/**
 * Lay one w:rPr over `run`: w:b, w:i, w:caps (ST_OnOff) and w:u (none or any
 * underline), where the rPr sets them. Word takes the nearest declaration,
 * within a style chain too (no toggle inversion inside one basedOn chain).
 */
function over(run: Run, rPr: Element | undefined): Run {
  const out = { ...run };
  const onOff = (element: Element | undefined) => (element === undefined ? undefined : !['0', 'false', 'off'].includes(val(element) ?? ''));
  const set = (field: 'bold' | 'italic' | 'caps', name: string) => {
    const value = onOff(first(rPr, name));
    if (value !== undefined) out[field] = value;
  };
  set('bold', 'b');
  set('italic', 'i');
  set('caps', 'caps');
  const u = first(rPr, 'u');
  if (u) out.underline = (val(u) || 'single') !== 'none';
  return out;
}

type HeadingShape = { text: string; label: string | null; textRuns: Run[]; labelRun: Run | null; align: string };

/**
 * Every heading paragraph of a DOCX, read through the DOM without the
 * read-back: its text, the effective formatting of each text run (document
 * defaults, then the paragraph style's basedOn chain from the root down,
 * then the run's own w:rPr), its numbering level's label, and the label's
 * effective formatting (the same style chain, then the paragraph mark's
 * w:rPr, then the numbering level's own w:rPr), as Word resolves them.
 */
async function headings(docx: Buffer): Promise<HeadingShape[]> {
  const zip = await JSZip.loadAsync(docx);
  const styles = parseXml(await zip.file('word/styles.xml')!.async('string'));
  const numbering = zip.file('word/numbering.xml') ? parseXml(await zip.file('word/numbering.xml')!.async('string')) : undefined;
  const document = parseXml(await zip.file('word/document.xml')!.async('string'));
  const style = (id: string) => Array.from(styles.getElementsByTagNameNS(W, 'style')).find((candidate) => candidate.getAttributeNS(W, 'styleId') === id);
  const chain = (id: string): Element[] => {
    const out: Element[] = [];
    for (let at: string | undefined = id; at !== undefined && style(at) && !out.includes(style(at)!); at = val(first(style(at), 'basedOn'))) out.unshift(style(at)!);
    return out;
  };
  const docDefaults = styles.getElementsByTagNameNS(W, 'docDefaults').item(0) ?? undefined;
  const base: Run = over({ bold: false, italic: false, caps: false, underline: false }, first(first(docDefaults, 'rPrDefault'), 'rPr'));
  const lvlFor = (styleId: string) => (numbering ? Array.from(numbering.getElementsByTagNameNS(W, 'lvl')).find((lvl) => val(first(lvl, 'pStyle')) === styleId) : undefined);
  const out: HeadingShape[] = [];
  for (const paragraph of Array.from(document.getElementsByTagNameNS(W, 'p'))) {
    const pPr = first(paragraph, 'pPr');
    const styleId = val(first(pPr, 'pStyle'));
    if (styleId !== 'Heading1' && styleId !== 'Heading2') continue;
    const styled = chain(styleId).reduce((run, definition) => over(run, first(definition, 'rPr')), base);
    const runs = elements(paragraph, 'r').filter((run) => elements(run, 't').length > 0);
    const lvl = lvlFor(styleId);
    const alignment = [...chain(styleId)].reverse().map((definition) => val(first(first(definition, 'pPr'), 'jc'))).find((jc) => jc !== undefined);
    out.push({
      text: runs.map((run) => elements(run, 't').map((t) => t.textContent ?? '').join('')).join(''),
      label: lvl ? val(first(lvl, 'lvlText'))! : null,
      textRuns: runs.map((run) => over(styled, first(run, 'rPr'))),
      labelRun: lvl ? over(over(styled, first(pPr, 'rPr')), first(lvl, 'rPr')) : null,
      align: val(first(pPr, 'jc')) ?? alignment ?? 'left',
    });
  }
  return out;
}

const run = (flags: Partial<Run> = {}): Run => ({ bold: false, italic: false, caps: false, underline: false, ...flags });

async function failure(source: string, options: Parameters<typeof createDocumentFromMarkdoc>[1]): Promise<{ code?: string; message: string; details?: CreationCertificate } | undefined> {
  return createDocumentFromMarkdoc(source, options).then(() => undefined, (error: { code?: string; message: string; details?: CreationCertificate }) => error);
}

/** A copy of a DOCX with one part changed through the DOM. */
async function withPart(docx: Buffer, part: string, change: (document: Document) => void): Promise<Buffer> {
  const zip = await JSZip.loadAsync(docx);
  const document = parseXml(await zip.file(part)!.async('string'));
  change(document);
  zip.file(part, serializeXml(document));
  return zip.generateAsync({ type: 'nodebuffer' });
}

const styleElement = (styles: Document, id: string) => Array.from(styles.getElementsByTagNameNS(W, 'style')).find((candidate) => candidate.getAttributeNS(W, 'styleId') === id)!;
const sectionLevel = (numbering: Document) => Array.from(numbering.getElementsByTagNameNS(W, 'lvl')).find((lvl) => val(first(lvl, 'pStyle')) === 'Heading2')!;

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe('Traceability: heading formats in created documents', () => {
  test.openspec('[SDX-MDOC-HEADFMT-01] a Section label stays plain while only its heading text is underlined')(
    'Scenario: a Section label stays plain while only its heading text is underlined',
    async () => {
      const directory = await mkdtemp(path.join(tmpdir(), 'heading-formats-'));
      directories.push(directory);
      await writeFile(path.join(directory, 'repro.mdoc'), REPRO);
      await writeFile(path.join(directory, 'profile.json'), JSON.stringify(PROFILE));
      const output = path.join(directory, 'out');
      const result = await runCreateCommand([path.join(directory, 'repro.mdoc'), output, '--style-profile', path.join(directory, 'profile.json'), '--no-pdf']);
      expect(result.created.certificate.passed).toBe(true);
      const docx = await readFile(path.join(output, 'repro.docx'));

      expect(await headings(docx)).toEqual([
        { text: 'Representations', label: 'ARTICLE %1', textRuns: [run({ bold: true })], labelRun: run({ bold: true }), align: 'left' },
        // The label "Section 1.01" is plain; only "Tax Matters." is underlined.
        { text: 'Tax Matters.', label: 'Section %1.%2', textRuns: [run({ underline: true })], labelRun: run(), align: 'left' },
      ]);
      expect(result.created.certificate.checks.headingFormats).toEqual({ passed: true, levels: 2, labels: 2, mismatches: [], negativeControlDetected: true });
      expect(result.created.readback.headingFormatting.Heading2).toEqual({ text: run({ underline: true }), label: run(), align: 'left', layout: 'ind(none) label.ind(firstLine=0 left=0) suff=space' });
      expect(result.created.certificate.profile).toMatchObject({ headingFormats: { 2: { underline: 'text', bold: false, italic: false } } });

      // A cross-reference to the formatted Section still resolves to its live number.
      const agreement = await createDocumentFromMarkdoc(AGREEMENT, { profile: PROFILE });
      expect(agreement.certificate.passed).toBe(true);
      expect(agreement.certificate.checks.crossReferences?.passed).toBe(true);
      expect(agreement.certificate.checks.roundTrip.passed).toBe(true);
      const sites = agreement.readback.crossReferences!;
      expect(sites.map((site) => site.text)).toEqual(['Section 2.01', 'Section 1.01', 'ARTICLE I', 'Section 2.01(a)']);
      expect((await headings(agreement.docx)).filter((heading) => heading.label === 'Section %1.%2').map((heading) => [heading.textRuns, heading.labelRun]))
        .toEqual([[[run({ underline: true })], run()], [[run({ underline: true })], run()]]);

      expect(commandHelp('create')).toContain('headingFormats');
    },
  );

  test.openspec('[SDX-MDOC-HEADFMT-02] a centered Article in capitals and a label underlined on its own')(
    'Scenario: a centered Article in capitals and a label underlined on its own',
    async () => {
      const centered = await createDocumentFromMarkdoc(AGREEMENT, { profile: ARTICLE_PROFILE });
      expect(centered.certificate.passed).toBe(true);
      const read = await headings(centered.docx);
      for (const article of read.filter((heading) => heading.label === 'ARTICLE %1')) {
        expect(article).toMatchObject({ align: 'center', textRuns: [run({ bold: true, caps: true })], labelRun: run({ bold: true, caps: true }) });
      }
      expect(read.filter((heading) => heading.label === 'ARTICLE %1').map((heading) => heading.text)).toEqual(['Definitions', 'Representations']);
      for (const section of read.filter((heading) => heading.label === 'Section %1.%2')) expect(section).toMatchObject({ align: 'left', textRuns: [run({ underline: true })], labelRun: run() });
      expect(centered.certificate.checks.headingFormats).toMatchObject({ passed: true, mismatches: [] });
      expect(centered.certificate.checks.crossReferences?.passed).toBe(true);
      // Capitals are display formatting: the text stays as written, and so does the round trip.
      expect(centered.text).toContain('\nDefinitions\n');
      expect(centered.certificate.checks.roundTrip.passed).toBe(true);

      // A rendered PDF shows the Articles in capitals, and its word check expects them so; the same words as written do not pass.
      const projection = projectSourceText(REPRO, { reader: 'libreoffice', profile: ARTICLE_PROFILE });
      expect(projection.body.map((entry) => [entry.marker, entry.text, entry.caps])).toEqual([['ARTICLE I', 'Representations', true], ['Section 1.01', 'Tax Matters.', undefined]]);
      expect(comparePdfWords(projection, ['ARTICLE I REPRESENTATIONS\nSection 1.01 Tax Matters.\n']).passed).toBe(true);
      expect(comparePdfWords(projection, ['ARTICLE I Representations\nSection 1.01 Tax Matters.\n']).passed).toBe(false);
      expect(projectSourceText(REPRO, { reader: 'libreoffice' }).body.some((entry) => entry.caps)).toBe(false);
      // A Section in capitals shows its label in capitals too.
      const bothCaps = projectSourceText(REPRO, { reader: 'libreoffice', profile: { headingFormats: { 1: { caps: true }, 2: { caps: true } } } });
      expect(comparePdfWords(bothCaps, ['ARTICLE I REPRESENTATIONS\nSECTION 1.01 TAX MATTERS.\n']).passed).toBe(true);
      expect(comparePdfWords(bothCaps, ['ARTICLE I REPRESENTATIONS\nSection 1.01 TAX MATTERS.\n']).passed).toBe(false);
      // The text a rendered PDF must contain takes a capitalised heading in capitals, and a plain one as written.
      const firstHeading = '---\nheading-numbers: legal\n---\n## Café.\n\nThe parties agree.\n\n### Tax Matters.\n';
      const capsRequired = requiredPdfText(await createDocumentFromMarkdoc(firstHeading, { profile: ARTICLE_PROFILE }));
      expect(capsRequired).toContain('CAFÉ.');
      expect(capsRequired).toContain('Tax Matters.');
      expect(requiredPdfText(await createDocumentFromMarkdoc(firstHeading))).toContain('Café.');
      // Both PDF checks expect the same capitals; a letter with no one-letter capital stays as written.
      expect(capitalsAsShown('Straße 1.01 café')).toBe('STRAßE 1.01 CAFÉ');
      const sharp = firstHeading.replace('Café.', 'Straße.');
      expect(requiredPdfText(await createDocumentFromMarkdoc(sharp, { profile: ARTICLE_PROFILE }))).toContain('STRAßE.');
      expect(comparePdfWords(projectSourceText(sharp, { reader: 'libreoffice', profile: ARTICLE_PROFILE }), ['ARTICLE I STRAßE.\nThe parties agree.\nSection 1.01 Tax Matters.\n']).passed).toBe(true);

      for (const [underline, text, label] of [['label', false, true], ['both', true, true], ['none', false, false]] as const) {
        const created = await createDocumentFromMarkdoc(REPRO, { profile: { headingFormats: { 2: { underline, align: 'justify' } } } });
        expect(created.certificate.passed, underline).toBe(true);
        expect((await headings(created.docx))[1], underline).toEqual({
          text: 'Tax Matters.',
          label: 'Section %1.%2',
          textRuns: [run({ bold: true, italic: true, underline: text })],
          labelRun: run({ bold: true, italic: true, underline: label }),
          align: 'both',
        });
      }

      // Without heading numbering there is no label; the heading text still takes the format.
      const unnumbered = await createDocumentFromMarkdoc(REPRO.replace('heading-numbers: legal\n', 'title: Repro\n'), { profile: ARTICLE_PROFILE });
      expect(unnumbered.certificate.passed).toBe(true);
      expect(await headings(unnumbered.docx)).toEqual([
        { text: 'Representations', label: null, textRuns: [run({ bold: true, caps: true })], labelRun: null, align: 'center' },
        { text: 'Tax Matters.', label: null, textRuns: [run({ underline: true })], labelRun: null, align: 'left' },
      ]);
      expect(unnumbered.certificate.checks.headingFormats).toMatchObject({ passed: true, labels: 0 });
    },
  );

  test.openspec('[SDX-MDOC-HEADFMT-03] a profile without heading formats leaves the document unchanged')(
    'Scenario: a profile without heading formats leaves the document unchanged',
    async () => {
      const none = await createDocumentFromMarkdoc(AGREEMENT);
      expect(none.certificate.checks.headingFormats).toBeUndefined();
      expect(await headings(none.docx)).toEqual(expect.arrayContaining([
        expect.objectContaining({ label: 'ARTICLE %1', textRuns: [run({ bold: true })], labelRun: run({ bold: true }), align: 'left' }),
        expect.objectContaining({ label: 'Section %1.%2', textRuns: [run({ bold: true, italic: true })], labelRun: run({ bold: true, italic: true }), align: 'left' }),
      ]));
      for (const profile of [{ headingFormats: {} }, { headingFormats: { 1: {}, 2: {} } }]) {
        const created = await createDocumentFromMarkdoc(AGREEMENT, { profile });
        expect(created.docx.equals(none.docx), JSON.stringify(profile)).toBe(true);
        expect(created.certificate.checks.headingFormats, JSON.stringify(profile)).toBeUndefined();
      }
      // A format that asks for the house formatting writes the same parts; its check is recorded.
      const house = await createDocumentFromMarkdoc(AGREEMENT, { profile: { headingFormats: { 1: { bold: true, underline: 'none', align: 'left' } } } });
      const parts = async (docx: Buffer) => {
        const zip = await JSZip.loadAsync(docx);
        return Promise.all(['word/styles.xml', 'word/numbering.xml', 'word/document.xml'].map((name) => zip.file(name)!.async('string')));
      };
      const [houseStyles, houseNumbering, houseDocument] = await parts(house.docx);
      const [noneStyles, noneNumbering, noneDocument] = await parts(none.docx);
      expect(houseNumbering).toBe(noneNumbering);
      expect(houseDocument).toBe(noneDocument);
      // Only the explicit left alignment is new.
      const heading1 = (xml: string) => serializeXml(styleElement(parseXml(xml), 'Heading1'));
      expect(heading1(houseStyles)).toBe(heading1(noneStyles).replace('<w:spacing w:before="200"/>', '<w:spacing w:before="200"/><w:jc w:val="left"/>'));
      expect(house.certificate.checks.headingFormats).toMatchObject({ passed: true, mismatches: [] });
    },
  );

  test.openspec('[SDX-MDOC-HEADFMT-04] a malformed headingFormats profile fails before any output')(
    'Scenario: a malformed headingFormats profile fails before any output',
    async () => {
      const profiles: Array<[unknown, RegExp]> = [
        [{ headingFormats: true }, /headingFormats must be an object keyed by heading level/u],
        [{ headingFormats: [{ bold: true }] }, /headingFormats must be an object keyed by heading level/u],
        [{ headingFormats: { 3: { bold: true } } }, /unknown heading level '3'/u],
        [{ headingFormats: { 0: {} } }, /unknown heading level '0'/u],
        [{ headingFormats: { 2: null } }, /headingFormats\.2 must be an object/u],
        [{ headingFormats: { 2: 'underline' } }, /headingFormats\.2 must be an object/u],
        [{ headingFormats: { 2: { color: 'blue' } } }, /unknown key 'color'; a heading level admits bold, italic, caps, underline, align/u],
        [{ headingFormats: { 2: { bold: 'yes' } } }, /headingFormats\.2\.bold must be true or false/u],
        [{ headingFormats: { 2: { caps: null } } }, /headingFormats\.2\.caps must be true or false/u],
        [{ headingFormats: { 2: { italic: 1 } } }, /headingFormats\.2\.italic must be true or false/u],
        [{ headingFormats: { 2: { underline: 'single' } } }, /headingFormats\.2\.underline must be "none", "text", "label", "both"/u],
        [{ headingFormats: { 2: { underline: true } } }, /headingFormats\.2\.underline must be/u],
        [{ headingFormats: { 2: { underline: null } } }, /headingFormats\.2\.underline must be/u],
        [{ headingFormats: { 1: { align: 'centre' } } }, /headingFormats\.1\.align must be one of left, center, right, justify/u],
        [{ headingFormats: { 1: { align: 'both' } } }, /headingFormats\.1\.align must be one of/u],
      ];
      for (const [profile, message] of profiles) {
        await expect(createDocumentFromMarkdoc(REPRO, { profile }), JSON.stringify(profile)).rejects.toMatchObject({ code: 'INVALID_CREATION_PROFILE', message: expect.stringMatching(message) });
        expect(() => resolveCreationProfile(profile), JSON.stringify(profile)).toThrow(message);
      }

      const directory = await mkdtemp(path.join(tmpdir(), 'heading-formats-'));
      directories.push(directory);
      const sourcePath = path.join(directory, 'repro.mdoc');
      const profilePath = path.join(directory, 'profile.json');
      await writeFile(sourcePath, REPRO);
      await writeFile(profilePath, JSON.stringify({ headingFormats: { 2: { underline: 'label-only' } } }));
      await expect(lintCreationSource(sourcePath, { profilePath })).rejects.toMatchObject({ code: 'INVALID_CREATION_PROFILE' });
      const output = path.join(directory, 'out');
      await expect(runCreateCommand([sourcePath, output, '--no-pdf', '--style-profile', profilePath])).rejects.toMatchObject({ code: 'INVALID_CREATION_PROFILE' });
      await expect(readdir(output)).rejects.toMatchObject({ code: 'ENOENT' });
    },
  );

  test.openspec('[SDX-MDOC-HEADFMT-05] verification fails when a heading label or text loses its format')(
    'Scenario: verification fails when a heading label or text loses its format',
    async () => {
      const sectionLvl = (lowering: CreationLowering) => lowering.spec.numbering!.flatMap((definition) => definition.levels).find((level) => level.pStyle === 'Heading2')!;
      const headingStyle = (lowering: CreationLowering, id: string) => lowering.spec.styles!.find((style) => style.styleId === id)!;
      const cases: Array<[string, (lowering: CreationLowering) => CreationLowering, RegExp]> = [
        ['the label keeps the underline', (lowering) => {
          delete sectionLvl(lowering).runProps;
          return lowering;
        }, /headingFormats \(heading level 2 label: expected "plain", read "underline"\)/u],
        ['the text loses the underline', (lowering) => {
          delete headingStyle(lowering, 'Heading2').run;
          return lowering;
        }, /headingFormats \(heading level 2 text: expected "underline", read "plain"\)/u],
        ['the Article is not centered', (lowering) => {
          const style = headingStyle(lowering, 'Heading1');
          style.paragraph = { ...style.paragraph, alignment: 'left' };
          return lowering;
        }, /headingFormats \(heading level 1 align: expected "center", read "left"\)/u],
        ['the Article label turns italic', (lowering) => {
          lowering.spec.numbering!.flatMap((definition) => definition.levels).find((level) => level.pStyle === 'Heading1')!.runProps = { italic: true };
          return lowering;
        }, /headingFormats \(heading level 1 label: expected "bold caps", read "bold italic caps"\)/u],
      ];
      for (const [label, transformLowering, message] of cases) {
        const error = await failure(AGREEMENT, { profile: ARTICLE_PROFILE, transformLowering });
        expect(error?.code, label).toBe('CREATION_VERIFICATION_FAILED');
        expect(error?.message, label).toMatch(message);
      }

      // A Section level that no longer links to Heading2 leaves the numbered Sections without a label.
      const unbound = await failure(REPRO, { profile: PROFILE, transformLowering: (lowering) => {
        delete sectionLvl(lowering).pStyle;
        return lowering;
      } });
      expect(unbound?.code).toBe('CREATION_VERIFICATION_FAILED');
      expect(unbound?.message).toMatch(/headingFormats \(heading level 2 label: expected "plain", read null\)/u);

      // Without headingFormats the check appears only when a label reads unlike its text, and then fails.
      const plain = await createDocumentFromMarkdoc(REPRO);
      const tampered = await withPart(plain.docx, 'word/numbering.xml', (numbering) => {
        const lvl = sectionLevel(numbering);
        const rPr = numbering.createElementNS(W, 'w:rPr');
        const u = numbering.createElementNS(W, 'w:u');
        u.setAttributeNS(W, 'w:val', 'single');
        rPr.appendChild(u);
        lvl.appendChild(rPr);
      });
      const check = headingFormatsCheck(resolveCreationProfile(undefined), await readCreatedDocx(tampered), true);
      expect(check).toMatchObject({ passed: false, negativeControlDetected: true, mismatches: [{ level: '2', part: 'label', expected: 'bold italic', actual: 'bold italic underline' }] });
      expect(headingFormatsCheck(resolveCreationProfile(undefined), plain.readback, true)).toBeUndefined();
      // Labels where the source numbers no heading fail too, and so does a numbered source whose label is gone.
      expect(headingFormatsCheck(resolveCreationProfile(undefined), plain.readback, false)?.mismatches).toEqual([
        { level: '1', part: 'label', expected: 'no label', actual: 'bold' },
        { level: '2', part: 'label', expected: 'no label', actual: 'bold italic' },
      ]);
      // A numbered source whose Heading2 style is missing altogether fails too, even when no Section is written.
      const articleOnly = '---\nheading-numbers: legal\n---\n## Representations\n\nThe parties agree.\n';
      const noSectionStyle = await failure(articleOnly, { transformLowering: (lowering) => {
        lowering.spec.styles = lowering.spec.styles!.filter((style) => style.styleId !== 'Heading2');
        for (const definition of lowering.spec.numbering!) definition.levels = definition.levels.filter((level) => level.pStyle !== 'Heading2');
        return lowering;
      } });
      expect(noSectionStyle?.code).toBe('CREATION_VERIFICATION_FAILED');
      expect(noSectionStyle?.message).toMatch(/headingFormats \(heading level 2 text: expected "bold italic", read null\)/u);
      // A Section level linked to another style is not shown by Heading2 in Word, so the Sections lose their label.
      const retargeted = await withPart(plain.docx, 'word/numbering.xml', (numbering) => {
        first(sectionLevel(numbering), 'pStyle')!.setAttributeNS(W, 'w:val', 'OtherHeading');
      });
      expect(headingFormatsCheck(resolveCreationProfile(undefined), await readCreatedDocx(retargeted), true)?.mismatches).toEqual([{ level: '2', part: 'label', expected: 'bold italic', actual: null }]);
      // A level that names no style is still shown by a style whose w:numPr names it, as Word does: the label stays.
      const unlinked = await withPart(plain.docx, 'word/numbering.xml', (numbering) => {
        const lvl = sectionLevel(numbering);
        lvl.removeChild(first(lvl, 'pStyle')!);
      });
      expect((await readCreatedDocx(unlinked)).headingFormatting.Heading2?.label).toEqual(run({ bold: true, italic: true }));
      // So does a Heading2 style that no longer carries the w:numPr linking it to its level, though the level still names it.
      const unnumberedStyle = await withPart(plain.docx, 'word/styles.xml', (styles) => {
        const pPr = first(styleElement(styles, 'Heading2'), 'pPr')!;
        pPr.removeChild(first(pPr, 'numPr')!);
      });
      expect((await readCreatedDocx(unnumberedStyle)).headingFormatting.Heading2?.label).toBeNull();
      expect(headingFormatsCheck(resolveCreationProfile(undefined), await readCreatedDocx(unnumberedStyle), true)?.mismatches).toEqual([{ level: '2', part: 'label', expected: 'bold italic', actual: null }]);
      // The created document read under its own profile passes; under another it fails on the text and the label.
      const created = await createDocumentFromMarkdoc(REPRO, { profile: PROFILE });
      expect(headingFormatsCheck(resolveCreationProfile(PROFILE), created.readback, true)?.passed).toBe(true);
      expect(headingFormatsCheck(resolveCreationProfile({ headingFormats: { 2: { underline: 'label', bold: false, italic: false } } }), created.readback, true)?.mismatches).toEqual([
        { level: '2', part: 'text', expected: 'plain', actual: 'underline' },
        { level: '2', part: 'label', expected: 'underline', actual: 'plain' },
      ]);
    },
  );

  test.openspec('[SDX-MDOC-HEADFMT-06] pull keeps heading formats and reports a change to them')(
    'Scenario: pull keeps heading formats and reports a change to them',
    async () => {
      const base = await createDocumentFromMarkdoc(AGREEMENT, { profile: ARTICLE_PROFILE });
      const unedited = await pullCreationEdits({ source: AGREEMENT, profile: ARTICLE_PROFILE, base, edited: base.docx });
      expect(unedited).toMatchObject({ complete: true, diagnostics: [] });

      const reworded = await pullCreationEdits({
        source: AGREEMENT,
        profile: ARTICLE_PROFILE,
        base,
        edited: await withPart(base.docx, 'word/document.xml', (document) => {
          const text = Array.from(document.getElementsByTagNameNS(W, 't')).find((node) => (node.textContent ?? '').startsWith('Each party has paid'))!;
          text.textContent = (text.textContent ?? '').replace('Each party has paid', 'Each party paid');
        }),
      });
      expect(reworded).toMatchObject({ complete: true, diagnostics: [] });
      expect(reworded.pulledSource).toContain('Each party paid its taxes');
      expect((await createDocumentFromMarkdoc(reworded.pulledSource!, { profile: ARTICLE_PROFILE })).certificate.passed).toBe(true);

      // A reader who takes the underline off the Section style in Word: the next build would restore it.
      const restyled = await withPart(base.docx, 'word/styles.xml', (styles) => {
        const rPr = first(styleElement(styles, 'Heading2'), 'rPr')!;
        rPr.removeChild(first(rPr, 'u')!);
      });
      const pulledStyle = await pullCreationEdits({ source: AGREEMENT, profile: ARTICLE_PROFILE, base, edited: restyled });
      expect(pulledStyle.complete).toBe(false);
      expect(pulledStyle.diagnostics).toEqual([expect.objectContaining({ code: 'PULL_STYLE_CHANGED', message: expect.stringContaining('style Heading2 changed') })]);

      // A reader who underlines the Section label in Word: the heading's label changes, which pull reports.
      const relabelled = await withPart(base.docx, 'word/numbering.xml', (numbering) => {
        const u = first(first(sectionLevel(numbering), 'rPr'), 'u')!;
        u.setAttributeNS(W, 'w:val', 'single');
      });
      const pulledLabel = await pullCreationEdits({ source: AGREEMENT, profile: ARTICLE_PROFILE, base, edited: relabelled });
      expect(pulledLabel.complete).toBe(false);
      expect(pulledLabel.diagnostics).toEqual([expect.objectContaining({ code: 'PULL_NUMBERING_CHANGED', message: expect.stringContaining('is numbered "Section 1.01" in the edited DOCX') })]);

      // A Section level linked to another style numbers no Heading2 paragraph in Word, so the heading loses its label.
      const retargeted = await withPart(base.docx, 'word/numbering.xml', (numbering) => {
        first(sectionLevel(numbering), 'pStyle')!.setAttributeNS(W, 'w:val', 'OtherHeading');
      });
      const pulledRetarget = await pullCreationEdits({ source: AGREEMENT, profile: ARTICLE_PROFILE, base, edited: retargeted });
      expect(pulledRetarget.complete).toBe(false);
      expect(pulledRetarget.diagnostics).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'PULL_NUMBERING_CHANGED', message: expect.stringContaining('in the edited DOCX and "Section 1.01" in the rebuild') })]));
    },
  );
});

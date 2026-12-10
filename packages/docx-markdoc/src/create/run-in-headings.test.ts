import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { afterEach, describe, expect } from 'vitest';
import { parseXml, serializeXml } from '@usejunior/docx-core';
import { testAllure } from '../../../docx-core/src/testing/allure-test.js';
import { commandHelp } from '../cli-help.js';
import { formatBareCrossReference } from './bare-references.js';
import { lintCreationSource, requiredPdfText, runCreateCommand } from './cli-create.js';
import { createDocumentFromMarkdoc, headingFormatsCheck, type CreationCertificate } from './create.js';
import { comparePdfWords, projectSourceText } from './oracle.js';
import { resolveCreationProfile } from './profile.js';
import { readCreatedDocx } from './readback.js';
import { pullCreationEdits } from './pull.js';
import { RUN_IN_HEADING_WARNING } from './run-in-headings.js';

const TEST_FEATURE = 'add-created-run-in-headings';
const test = testAllure
  .epic('DOCX Markdoc')
  .withLabels({
    feature: TEST_FEATURE,
    story: 'Issue 1782 run-in Section headings and heading indents from the style profile',
    severity: 'critical',
  })
  .conformance({ spec: 'ECMA-376', edition: 5, part: 1, section: '17.3.1.12' })
  .conformance({ spec: 'ECMA-376', edition: 5, part: 1, section: '17.9.28' });

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

/** The issue's layout: Section labels plain, Section text underlined, an inch of first-line indent, run in. */
const PROFILE = { headingFormats: { 2: { underline: 'text', bold: false, italic: false, indentFirstIn: 1, runIn: true } } };

/** An Article with two run-in Sections that refer to each other, and a Section that a list follows. */
const AGREEMENT = [
  '---',
  'heading-numbers: legal',
  '---',
  '# Asset Purchase Agreement',
  '',
  '## Covenants {% #art-cov %}',
  '',
  '### Access {% #sec-access %}',
  '',
  'From the date hereof until the Closing, the Seller shall give the Buyer reasonable access to the books and records, subject to {% xref to="sec-conf" /%}.',
  '',
  '### Confidentiality {% #sec-conf %}',
  '',
  'Each party shall keep confidential the information it receives under {% xref to="sec-access" /%}.',
  '',
  '### Definitions',
  '',
  '1. **Business** means the business of the Seller.',
  '2. **Closing** has the meaning in {% xref to="art-cov" /%}.',
  '',
].join('\n');

const elements = (parent: Element | undefined, name: string): Element[] => (parent ? Array.from(parent.childNodes).filter((node): node is Element => node.nodeType === 1 && (node as Element).localName === name) : []);
const first = (parent: Element | undefined, name: string): Element | undefined => elements(parent, name)[0];
const val = (element: Element | undefined): string | undefined => (element ? (element.getAttributeNS(W, 'val') ?? '') : undefined);
const attributes = (element: Element | undefined): Record<string, string> => Object.fromEntries(Array.from(element?.attributes ?? []).filter((attribute) => attribute.namespaceURI === W).map((attribute) => [attribute.localName, attribute.value]));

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

/** Each body paragraph in a heading style: its style, its text, its bookmark and each text run's text with its own w:rPr toggles. */
async function headingParagraphs(docx: Buffer): Promise<Array<{ style: string; text: string; bookmark?: string; keepNext?: string; runs: Array<{ text: string; u?: string; b?: string; caps?: string }> }>> {
  const document = await part(docx, 'word/document.xml');
  return Array.from(document.getElementsByTagNameNS(W, 'p')).flatMap((paragraph) => {
    const pPr = first(paragraph, 'pPr');
    const style = val(first(pPr, 'pStyle'));
    if (style !== 'Heading1' && style !== 'Heading2') return [];
    const runs = elements(paragraph, 'r').filter((run) => elements(run, 't').length > 0).map((run) => {
      const rPr = first(run, 'rPr');
      return {
        text: elements(run, 't').map((t) => t.textContent ?? '').join(''),
        ...(first(rPr, 'u') ? { u: val(first(rPr, 'u')) } : {}),
        ...(first(rPr, 'b') ? { b: val(first(rPr, 'b')) || 'on' } : {}),
        ...(first(rPr, 'caps') ? { caps: val(first(rPr, 'caps')) || 'on' } : {}),
      };
    });
    const bookmark = first(paragraph, 'bookmarkStart')?.getAttributeNS(W, 'name') ?? undefined;
    const keepNext = first(pPr, 'keepNext');
    return [{ style, text: runs.map((run) => run.text).join(''), ...(bookmark ? { bookmark } : {}), ...(keepNext ? { keepNext: val(keepNext) || 'on' } : {}), runs }];
  });
}

const styleElement = (styles: Document, id: string) => Array.from(styles.getElementsByTagNameNS(W, 'style')).find((candidate) => candidate.getAttributeNS(W, 'styleId') === id)!;
const sectionLevel = (numbering: Document) => Array.from(numbering.getElementsByTagNameNS(W, 'lvl')).find((lvl) => val(first(lvl, 'pStyle')) === 'Heading2')!;

async function failure(promise: Promise<unknown>): Promise<{ code?: string; message: string; details?: CreationCertificate } | undefined> {
  return promise.then(() => undefined, (error: { code?: string; message: string; details?: CreationCertificate }) => error);
}

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe('Traceability: run-in headings and heading indents in created documents', () => {
  test.openspec('[SDX-MDOC-RUNINHEAD-01] a run-in Section reads label, tab, underlined heading, period and body in one live paragraph')(
    'Scenario: a run-in Section reads label, tab, underlined heading, period and body in one live paragraph',
    async () => {
      const directory = await mkdtemp(path.join(tmpdir(), 'run-in-headings-'));
      directories.push(directory);
      await writeFile(path.join(directory, 'agreement.mdoc'), AGREEMENT);
      await writeFile(path.join(directory, 'profile.json'), JSON.stringify(PROFILE));
      const output = path.join(directory, 'out');
      const result = await runCreateCommand([path.join(directory, 'agreement.mdoc'), output, '--style-profile', path.join(directory, 'profile.json'), '--no-pdf']);
      const { certificate, readback } = result.created;
      expect(certificate.passed).toBe(true);
      expect(Object.entries(certificate.checks).filter(([, check]) => !check.passed)).toEqual([]);
      const docx = await readFile(path.join(output, 'agreement.docx'));

      // Every word of each heading and its paragraph, in order, in one paragraph; the third Section stands alone before its list.
      expect(readback.paragraphs).toEqual([
        'Asset Purchase Agreement',
        'Covenants',
        'Access. From the date hereof until the Closing, the Seller shall give the Buyer reasonable access to the books and records, subject to Section 1.02.',
        'Confidentiality. Each party shall keep confidential the information it receives under Section 1.01.',
        'Definitions',
        'Business means the business of the Seller.',
        'Closing has the meaning in ARTICLE I.',
      ]);
      const paragraphs = await headingParagraphs(docx);
      const access = paragraphs.find((paragraph) => paragraph.text.startsWith('Access'))!;
      expect(access).toMatchObject({ style: 'Heading2', bookmark: 'sec_access', keepNext: '0' });
      // The heading text takes the style's underline; the period, the space and the body switch it off.
      expect(access.runs[0]).toEqual({ text: 'Access' });
      expect(access.runs.slice(1).every((run) => run.u === 'none')).toBe(true);
      expect(paragraphs.find((paragraph) => paragraph.text === 'Definitions')).toEqual({ style: 'Heading2', text: 'Definitions', runs: [{ text: 'Definitions' }] });

      // The label is live: Heading2 links to the Section level, which a tab follows and which starts at the style's indent.
      const styles = await part(docx, 'word/styles.xml');
      const heading2 = styleElement(styles, 'Heading2');
      expect(first(first(heading2, 'pPr'), 'numPr')).toBeDefined();
      expect(attributes(first(first(heading2, 'pPr'), 'ind'))).toEqual({ left: '0', firstLine: '1440' });
      expect(val(first(first(heading2, 'pPr'), 'jc'))).toBe('both');
      const level = sectionLevel(await part(docx, 'word/numbering.xml'));
      expect(val(first(level, 'suff'))).toBe('tab');
      expect(attributes(first(first(level, 'pPr'), 'ind'))).toEqual({ left: '0', firstLine: '1440' });
      expect(val(first(first(level, 'rPr'), 'u'))).toBe('none');
      expect(readback.headingFormatting.Heading2?.layout).toBe('ind(firstLine=1440 left=0) label.ind(firstLine=1440 left=0) suff=tab');

      // Each cross-reference resolves to the live number of its run-in Section.
      expect(readback.crossReferences!.map((site) => site.text)).toEqual(['Section 1.02', 'Section 1.01', 'ARTICLE I']);
      expect(certificate.checks.crossReferences?.passed).toBe(true);
      expect(certificate.checks.headingFormats).toMatchObject({ passed: true, mismatches: [] });
      expect(certificate.checks.roundTrip.paragraphLayout?.passed).toBe(true);
      expect(result.warnings).toEqual([expect.objectContaining({ code: RUN_IN_HEADING_WARNING, line: 16, message: expect.stringContaining('a list follows it') })]);

      // A table of contents lists the run-in Sections by their headings alone.
      const withToc = await createDocumentFromMarkdoc(AGREEMENT.replace('# Asset Purchase Agreement\n', '# Asset Purchase Agreement\n\n{% toc /%}\n'), { profile: PROFILE });
      expect(withToc.certificate.passed).toBe(true);
      expect(withToc.readback.paragraphs.slice(1, 5)).toEqual(['ARTICLE I Covenants', 'Section 1.01 Access', 'Section 1.02 Confidentiality', 'Section 1.03 Definitions']);

      // The unedited build pulls back as itself; an edit in a run-in paragraph is reported, not dropped.
      const base = await createDocumentFromMarkdoc(AGREEMENT, { profile: PROFILE });
      expect(await pullCreationEdits({ source: AGREEMENT, profile: PROFILE, base, edited: base.docx })).toMatchObject({ complete: true, diagnostics: [] });
      const edited = await withPart(base.docx, 'word/document.xml', (document) => {
        const text = Array.from(document.getElementsByTagNameNS(W, 't')).find((node) => (node.textContent ?? '').includes('reasonable access'))!;
        text.textContent = (text.textContent ?? '').replace('reasonable access', 'full access');
      });
      const pulled = await pullCreationEdits({ source: AGREEMENT, profile: PROFILE, base, edited });
      expect(pulled.complete).toBe(false);
      expect(pulled.diagnostics).toEqual([expect.objectContaining({ code: 'PULL_PARAGRAPH_NOT_MAPPED', line: 8 })]);

      expect(commandHelp('create')).toContain('runIn');
      expect(commandHelp('create')).toContain('indentFirstIn');
    },
  );

  test.openspec('[SDX-MDOC-RUNINHEAD-02] heading indents without run-in, and invalid values fail closed')(
    'Scenario: heading indents without run-in, and invalid values fail closed',
    async () => {
      const source = '---\nheading-numbers: legal\n---\n## General\n\n### Notices\n\nNotices are in writing.\n';
      const indented = await createDocumentFromMarkdoc(source, { profile: { headingFormats: { 2: { indentFirstIn: 1 }, 1: { indentLeftIn: 0.5 } } } });
      expect(indented.certificate.passed).toBe(true);
      expect(indented.lowering.runInHeadings).toEqual([]);
      expect(indented.readback.paragraphs).toEqual(['General', 'Notices', 'Notices are in writing.']);
      expect(indented.readback.headingFormatting.Heading2?.layout).toBe('ind(firstLine=1440 left=0) label.ind(firstLine=1440 left=0) suff=space');
      expect(indented.readback.headingFormatting.Heading1?.layout).toBe('ind(firstLine=0 left=720) label.ind(firstLine=0 left=720) suff=space');
      // Not run in: the house keep-with-next and alignment stay.
      const heading2 = styleElement(await part(indented.docx, 'word/styles.xml'), 'Heading2');
      expect(first(first(heading2, 'pPr'), 'jc')).toBeUndefined();
      expect((await headingParagraphs(indented.docx)).every((paragraph) => paragraph.keepNext === undefined)).toBe(true);

      // A run-in level without justify keeps a left alignment; without heading numbers there is no label, and the heading still runs in.
      const unnumbered = await createDocumentFromMarkdoc(source.replace('heading-numbers: legal\n', 'title: Notices\n'), { profile: { justify: false, headingFormats: { 2: { runIn: true } } } });
      expect(unnumbered.certificate.passed).toBe(true);
      expect(unnumbered.readback.paragraphs).toEqual(['General', 'Notices. Notices are in writing.']);
      expect(unnumbered.readback.headingFormatting.Heading2).toMatchObject({ align: 'left', label: null, layout: 'ind(none)' });

      for (const [format, message] of [
        [{ indentFirstIn: 0.3 }, 'headingFormats.2.indentFirstIn must be one of'],
        [{ indentLeftIn: null }, 'headingFormats.2.indentLeftIn must be one of'],
        [{ runIn: 'yes' }, 'headingFormats.2.runIn must be true or false'],
        [{ indent: 1 }, "unknown key 'indent'"],
      ] as const) {
        expect(() => resolveCreationProfile({ headingFormats: { 2: format } }), message).toThrow(expect.objectContaining({ code: 'INVALID_CREATION_PROFILE', message: expect.stringContaining(message) }));
      }
      const directory = await mkdtemp(path.join(tmpdir(), 'run-in-headings-'));
      directories.push(directory);
      await writeFile(path.join(directory, 'source.mdoc'), source);
      await writeFile(path.join(directory, 'profile.json'), JSON.stringify({ headingFormats: { 2: { indentFirstIn: 6.75 } } }));
      expect(await failure(lintCreationSource(path.join(directory, 'source.mdoc'), { profilePath: path.join(directory, 'profile.json') }))).toMatchObject({ code: 'INVALID_CREATION_PROFILE' });
    },
  );

  test.openspec('[SDX-MDOC-RUNINHEAD-03] a heading that cannot run in stands alone with a warning')(
    'Scenario: a heading that cannot run in stands alone with a warning',
    async () => {
      const source = [
        '---',
        'heading-numbers: legal',
        '---',
        '## General',
        '',
        '### Definitions',
        '',
        '1. One.',
        '',
        '### Reserved',
        '',
        '### Notices {% #sec-notices %}',
        '',
        'Notices go to the addresses in {% xref to="sec-law" show="text" /%}.{% fnref id="n1" /%}',
        '',
        '### Governing Law {% #sec-law %}',
        '',
        '{% footnote id="n1" %}As amended.{% /footnote %}',
        '',
        'The law of Delaware governs this Agreement.',
        '',
        '### Counterparts?',
        '',
        'This Agreement may be signed in counterparts.',
        '',
        '### Entire Agreement',
        '',
      ].join('\n');
      // Plain Section text, so the text cross-reference in the Notices paragraph may run in (see below).
      const profile = { headingFormats: { 2: { runIn: true, bold: false, italic: false } } };
      const created = await createDocumentFromMarkdoc(source, { profile });
      expect(created.certificate.passed).toBe(true);
      expect(created.readback.paragraphs).toEqual([
        'General',
        'Definitions',
        'One.',
        'Reserved',
        'Notices. Notices go to the addresses in Governing Law.',
        'Governing Law',
        'The law of Delaware governs this Agreement.',
        // A heading that ends in punctuation takes no period of its own.
        'Counterparts? This Agreement may be signed in counterparts.',
        'Entire Agreement',
      ]);
      expect(created.lowering.runInHeadings.map((warning) => [warning.line, warning.message.replace(/^.*runIn\): /u, '')])).toEqual([
        [6, 'a list follows it, not a paragraph.'],
        [10, 'a heading follows it, not a paragraph.'],
        [16, '{% xref to="sec-law" show="text" /%} shows its text, which would then include the body text.'],
        [26, 'nothing follows it.'],
      ]);
      expect(formatBareCrossReference(created.lowering.runInHeadings[0]!)).toBe(`warning ${RUN_IN_HEADING_WARNING}: This ### heading stands alone instead of running in to the next paragraph (headingFormats "2" runIn): a list follows it, not a paragraph. (line 6)`);
      // Warnings change no output.
      const quiet = await createDocumentFromMarkdoc(source.replace('### Entire Agreement\n', ''), { profile });
      expect(quiet.lowering.runInHeadings).toHaveLength(3);

      // A footnote body between a heading and its paragraph is skipped, and a run-in body keeps its footnote reference.
      const noted = await createDocumentFromMarkdoc('---\nheading-numbers: legal\n---\n## General\n\n### Notices\n\n{% footnote id="n1" %}By courier.{% /footnote %}\n\nNotices are in writing.{% fnref id="n1" /%}\n', { profile });
      expect(noted.certificate.passed).toBe(true);
      expect(noted.readback.paragraphs).toEqual(['General', 'Notices. Notices are in writing.']);
      expect(noted.readback.footnoteReferences).toEqual([{ paragraph: 1, offset: 'Notices. Notices are in writing.'.length }]);

      // A heading that ends in a cross-reference takes the period on both sides, whatever the reference shows.
      const referring = await createDocumentFromMarkdoc('---\nheading-numbers: legal\n---\n## General? {% #art-gen %}\n\n### See: {% xref to="art-gen" /%}\n\nBody text.\n\n### See {% xref to="art-gen" show="text" /%}\n\nMore text.\n', { profile: { headingFormats: { 2: { runIn: true } } } });
      expect(referring.certificate.passed).toBe(true);
      expect(referring.readback.paragraphs).toEqual(['General?', 'See: ARTICLE I. Body text.', 'See General?. More text.']);

      // A text cross-reference in the paragraph would show the heading style's formatting, so under a formatted heading the heading stands alone.
      const textInBody = '---\nheading-numbers: legal\n---\n## General {% #art-gen %}\n\n### Access\n\nSee {% xref to="art-gen" show="text" /%} for more detail.\n';
      const formatted = await createDocumentFromMarkdoc(textInBody, { profile: { headingFormats: { 2: { runIn: true, caps: true } } } });
      expect(formatted.certificate.passed).toBe(true);
      expect(formatted.readback.paragraphs).toEqual(['General', 'Access', 'See General for more detail.']);
      expect(formatted.lowering.runInHeadings).toEqual([expect.objectContaining({ line: 6, message: expect.stringContaining('holds a {% xref show="text" /%}') })]);
      const plainHeading = await createDocumentFromMarkdoc(textInBody, { profile: { headingFormats: { 2: { runIn: true, bold: false, italic: false } } } });
      expect(plainHeading.certificate.passed).toBe(true);
      expect(plainHeading.readback.paragraphs).toEqual(['General', 'Access. See General for more detail.']);
      expect(plainHeading.lowering.runInHeadings).toEqual([]);

      // validate --create reports the same warnings.
      const directory = await mkdtemp(path.join(tmpdir(), 'run-in-headings-'));
      directories.push(directory);
      await writeFile(path.join(directory, 'source.mdoc'), source);
      await writeFile(path.join(directory, 'profile.json'), JSON.stringify(profile));
      const lint = await lintCreationSource(path.join(directory, 'source.mdoc'), { profilePath: path.join(directory, 'profile.json') });
      expect(lint.warnings?.map((warning) => [warning.code, warning.line])).toEqual([[RUN_IN_HEADING_WARNING, 6], [RUN_IN_HEADING_WARNING, 10], [RUN_IN_HEADING_WARNING, 16], [RUN_IN_HEADING_WARNING, 26]]);
      // A profile without runIn warns of nothing.
      expect((await createDocumentFromMarkdoc(source)).lowering.runInHeadings).toEqual([]);
    },
  );

  test.openspec('[SDX-MDOC-RUNINHEAD-04] verification expects the joined text, capitals only on the heading, and the label layout')(
    'Scenario: verification expects the joined text, capitals only on the heading, and the label layout',
    async () => {
      const source = '---\nheading-numbers: legal\n---\n## General\n\n### Notices\n\nAll **notices** go to the address in {% xref to="sec-law" /%}.\n\n### Governing Law {% #sec-law %}\n\nThe law of Delaware governs.\n';
      const profile = { crossReference: { underline: 'single' }, headingFormats: { 2: { caps: true, underline: 'both', runIn: true, indentLeftIn: 0.5 } } };
      const created = await createDocumentFromMarkdoc(source, { profile });
      expect(created.certificate.passed).toBe(true);
      expect(created.certificate.checks.crossReferenceStyles?.passed).toBe(true);
      const notices = (await headingParagraphs(created.docx)).find((paragraph) => paragraph.text.startsWith('Notices'))!;
      // The body switches capitals and the underline off; its own bold stays; the cross-reference keeps its underlined style.
      expect(notices.runs.find((run) => run.text === 'notices')).toEqual({ text: 'notices', u: 'none', b: 'on', caps: '0' });
      const document = await part(created.docx, 'word/document.xml');
      const fieldResult = Array.from(document.getElementsByTagNameNS(W, 't')).find((node) => node.textContent === 'Section 1.02')!.parentNode as Element;
      expect(first(first(fieldResult, 'rPr'), 'u')).toBeUndefined();
      expect(first(first(fieldResult, 'rPr'), 'caps')).toBeDefined();
      expect(created.readback.capsOffRanges?.[1]).toEqual([['Notices'.length, 'Notices. All notices go to the address in Section 1.02.'.length]]);

      // The PDF shows the label and heading in capitals and the body as written; a body in capitals fails.
      const projection = projectSourceText(source, { reader: 'libreoffice', profile });
      expect(projection.body.map((entry) => [entry.marker, entry.text, entry.capsEnd, entry.layout])).toEqual([
        ['ARTICLE I', 'General', undefined, undefined],
        ['Section 1.01', 'Notices. All notices go to the address in Section 1.02.', 'Notices.'.length, 'keepNext=off'],
        ['Section 1.02', 'Governing Law. The law of Delaware governs.', 'Governing Law.'.length, 'keepNext=off'],
      ]);
      const page = (body: (text: string) => string) => [`ARTICLE I General\nSECTION 1.01 NOTICES. ${body('All notices go to the address in Section 1.02.')}\nSECTION 1.02 GOVERNING LAW. ${body('The law of Delaware governs.')}\n`];
      expect(comparePdfWords(projection, page((text) => text)).passed).toBe(true);
      expect(comparePdfWords(projection, page((text) => text.toUpperCase())).passed).toBe(false);
      // The last paragraph is a run-in heading in capitals: the PDF must show its heading in capitals and its body as written.
      expect(requiredPdfText(created)).toContain('GOVERNING LAW. The law of Delaware governs.');

      // A run-in heading before a signature block is kept with it, over its own keep-off.
      const signed = await createDocumentFromMarkdoc(`${source}\n{% signer name="Jane Doe" /%}\n`, { profile });
      expect(signed.certificate.passed).toBe(true);
      expect(signed.readback.layouts[2]).toBe('keepNext');

      // The heading-format check compares the label's suffix and indent with the profile.
      const readback = await readCreatedDocx(await withPart(created.docx, 'word/numbering.xml', (numbering) => {
        first(sectionLevel(numbering), 'suff')!.setAttributeNS(W, 'w:val', 'space');
      }));
      const check = headingFormatsCheck(resolveCreationProfile(profile), readback, true)!;
      expect(check.passed).toBe(false);
      expect(check.mismatches).toEqual([{ level: '2', part: 'layout', expected: 'ind(firstLine=0 left=720) label.ind(firstLine=0 left=720) suff=tab', actual: 'ind(firstLine=0 left=720) label.ind(firstLine=0 left=720) suff=space' }]);
      const unindented = await readCreatedDocx(await withPart(created.docx, 'word/styles.xml', (styles) => {
        const pPr = first(styleElement(styles, 'Heading2'), 'pPr')!;
        pPr.removeChild(first(pPr, 'ind')!);
      }));
      expect(headingFormatsCheck(resolveCreationProfile(profile), unindented, true)!.mismatches).toEqual([expect.objectContaining({ part: 'layout', actual: 'ind(none) label.ind(firstLine=0 left=720) suff=tab' })]);
    },
  );
});

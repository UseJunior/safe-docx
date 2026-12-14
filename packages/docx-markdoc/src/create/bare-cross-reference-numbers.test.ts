import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { afterEach, describe, expect } from 'vitest';
import { parseXml } from '@usejunior/docx-core';
import { testAllure } from '../../../docx-core/src/testing/allure-test.js';
import { creationGrammarHelp } from '../cli-help.js';
import { importDocxToMarkdoc } from '../import.js';
import { lintCreationSource, runCreateCommand } from './cli-create.js';
import { createDocumentFromMarkdoc, crossReferenceCheck } from './create.js';
import { projectSourceText } from './oracle.js';
import { readCreatedDocx } from './readback.js';
import { bareReferenceRenderCopy } from './render-copy.js';
import { defaultPdfRenderTools, type PdfRenderTools } from '../pdf/tools.js';
import { pullCreationEdits } from './pull.js';

const TEST_FEATURE = 'add-created-bare-cross-reference-numbers';
const test = testAllure
  .epic('DOCX Markdoc')
  .withLabels({
    feature: TEST_FEATURE,
    story: 'Issue 1759 bare legal numbers for grouped section references',
    severity: 'critical',
  })
  .conformance({ spec: 'ECMA-376', edition: 5, part: 1, section: '17.16.5.51' });

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const PROFILE = { crossReference: {} };

/** The issue's repro. */
const REPRO = [
  '---',
  'heading-numbers: legal',
  '---',
  '## Representations {% #art-reps %}',
  '### Organization {% #s-org %}',
  '### Authority {% #s-auth %}',
  '',
  'The representations in Sections {% xref to="s-org" number="bare" /%} and {% xref to="s-auth" number="bare" /%} survive.',
  '',
].join('\n');

/** Two Articles with Sections, clauses and sub-clauses, and bare references to Sections and Articles beside full ones. */
const AGREEMENT = [
  '---',
  'heading-numbers: legal',
  '---',
  '# Asset Purchase Agreement',
  '',
  '## Definitions {% #art-defs %}',
  '',
  '### Terms {% #s-terms %}',
  '',
  'Terms have their defined meanings.',
  '',
  '## Representations {% #art-reps %}',
  '',
  '### Organization {% #s-org %}',
  '',
  'The Seller is duly organized.',
  '',
  '### Authority {% #s-auth %}',
  '',
  '1. The Seller has power to sign.',
  '2. The Seller has taken all action: {% #c-action %}',
  '   1. by its board;',
  '   2. by its members; and',
  '   3. by its lenders. {% #c-lenders %}',
  '',
  '### Survival {% #s-survival %}',
  '',
  'The representations in Sections {% xref to="s-org" number="bare" /%} through {% xref to="s-auth" number="bare" /%} survive, including {% xref to="c-lenders" /%}, as {% xref to="s-survival" /%} provides and Articles {% xref to="art-defs" number="bare" /%} and {% xref to="art-reps" number="bare" /%} define.',
  '',
].join('\n');

const childrenNamed = (parent: Element | undefined, name: string): Element[] => (parent ? Array.from(parent.childNodes).filter((node): node is Element => node.nodeType === 1 && (node as Element).localName === name) : []);

/** Every REF field of a part, in document order: its instruction, cached result and the w:rStyle of each of its runs, read through the DOM. */
function refFields(xml: string): Array<{ instruction: string; result: string; styles: Array<string | null> }> {
  const out: Array<{ instruction: string; result: string; styles: Array<string | null> }> = [];
  let field: { instruction: string; result: string; styles: Array<string | null>; inResult: boolean } | null = null;
  for (const run of Array.from(parseXml(xml).getElementsByTagNameNS(W, 'r'))) {
    const type = childrenNamed(run, 'fldChar')[0]?.getAttributeNS(W, 'fldCharType');
    if (type === 'begin') field = { instruction: '', result: '', styles: [], inResult: false };
    if (!field) continue;
    field.styles.push(childrenNamed(childrenNamed(run, 'rPr')[0], 'rStyle')[0]?.getAttributeNS(W, 'val') ?? null);
    for (const instruction of childrenNamed(run, 'instrText')) field.instruction += instruction.textContent ?? '';
    if (field.inResult) for (const text of childrenNamed(run, 't')) field.result += text.textContent ?? '';
    if (type === 'separate') field.inResult = true;
    if (type === 'end') {
      out.push({ instruction: field.instruction, result: field.result, styles: field.styles });
      field = null;
    }
  }
  return out;
}

async function documentXml(docx: Buffer): Promise<string> {
  return (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string');
}

async function withDocumentXml(docx: Buffer, change: (xml: string) => string): Promise<Buffer> {
  const zip = await JSZip.loadAsync(docx);
  zip.file('word/document.xml', change(await zip.file('word/document.xml')!.async('string')));
  return zip.generateAsync({ type: 'nodebuffer' });
}

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe('Traceability: bare cross-reference numbers in created documents', () => {
  test.openspec('[SDX-MDOC-XREFBARE-01] grouped Section references read Sections 1.01 and 1.02 with live styled REF fields')(
    'Scenario: grouped Section references read Sections 1.01 and 1.02 with live styled REF fields',
    async () => {
      const created = await createDocumentFromMarkdoc(REPRO, { profile: PROFILE });
      expect(created.certificate.passed).toBe(true);
      const styled = Array(5).fill('CrossReference');
      expect(refFields(await documentXml(created.docx))).toEqual([
        { instruction: ' REF s_org \\w \\t \\h ', result: '1.01', styles: styled },
        { instruction: ' REF s_auth \\w \\t \\h ', result: '1.02', styles: styled },
      ]);
      expect(created.readback.paragraphs.at(-1)).toBe('The representations in Sections 1.01 and 1.02 survive.');
      const { checks } = created.certificate;
      expect(checks.crossReferences).toMatchObject({ passed: true, references: { expected: 2, actual: 2 }, mismatches: [] });
      expect(checks.crossReferences?.negativeControls.switchChanged).toBe(true);
      expect(checks.crossReferenceStyles?.passed).toBe(true);
      expect(checks.readback.passed).toBe(true);
      expect(checks.roundTrip.passed).toBe(true);

      // The PDF is rendered from a copy whose bare fields hold their cached text, so LibreOffice's projection reads the bare number too.
      const last = (reader: 'word' | 'libreoffice') => projectSourceText(REPRO, { reader }).body.at(-1)?.text;
      expect(last('word')).toBe('The representations in Sections 1.01 and 1.02 survive.');
      expect(last('libreoffice')).toBe('The representations in Sections 1.01 and 1.02 survive.');

      const xrefHelp = creationGrammarHelp().find((line) => line.trimStart().startsWith('xref'));
      expect(xrefHelp).toContain('number=bare shows');
      expect(xrefHelp).toContain('Sections 1.01 and 1.02');
    },
  );

  test.openspec('[SDX-MDOC-XREFBARE-02] bare references to Sections and Articles follow the numbering')(
    'Scenario: bare references to Sections and Articles follow the numbering',
    async () => {
      const created = await createDocumentFromMarkdoc(AGREEMENT);
      expect(created.certificate.passed).toBe(true);
      expect(refFields(await documentXml(created.docx)).map(({ instruction, result }) => [instruction, result])).toEqual([
        [' REF s_org \\w \\t \\h ', '2.01'],
        [' REF s_auth \\w \\t \\h ', '2.02'],
        [' REF c_lenders \\w \\h ', 'Section 2.02(b)(iii)'],
        [' REF s_survival \\w \\h ', 'Section 2.03'],
        [' REF art_defs \\w \\t \\h ', 'I'],
        [' REF art_reps \\w \\t \\h ', 'II'],
      ]);
      expect(created.readback.paragraphs.at(-1)).toBe('The representations in Sections 2.01 through 2.02 survive, including Section 2.02(b)(iii), as Section 2.03 provides and Articles I and II define.');

      // A Section inserted above Organization renumbers every bare reference after it.
      const inserted = AGREEMENT.replace('### Organization {% #s-org %}', '### Capitalization\n\nThe Seller\'s capital is as stated.\n\n### Organization {% #s-org %}');
      const rebuilt = await createDocumentFromMarkdoc(inserted);
      expect(rebuilt.certificate.passed).toBe(true);
      expect(refFields(await documentXml(rebuilt.docx)).map((field) => field.result)).toEqual(['2.02', '2.03', 'Section 2.03(b)(iii)', 'Section 2.04', 'I', 'II']);
    },
  );

  test.openspec('[SDX-MDOC-XREFBARE-03] a bare reference to a list item, run-in paragraph or Article clause, or with a format, fails before any output')(
    'Scenario: a bare reference to a list item, run-in paragraph or Article clause, or with a format, fails before any output',
    async () => {
      const directory = await mkdtemp(path.join(tmpdir(), 'xref-bare-'));
      directories.push(directory);
      const cases: Array<[string, string, RegExp]> = [
        ['1. One. {% #one %}\n2. Two.\n\nSee {% xref to="one" number="bare" /%}.\n', 'XREF_BARE_WITHOUT_LABEL_WORD', /names a list item/u],
        ['# T\n\n{% run-in-paragraph level="article" heading="A" #a /%}\n\nSee {% xref to="a" number="bare" /%}.\n', 'XREF_BARE_WITHOUT_LABEL_WORD', /names a run-in paragraph/u],
        [REPRO.replace('{% xref to="s-org" number="bare" /%}', '{% xref to="s-org" number="bare" format="section" /%}'), 'INVALID_CROSS_REFERENCE', /takes no format/u],
        ['---\nheading-numbers: legal\n---\n## Terms\n\n1. A clause. {% #c-a %}\n\nSee {% xref to="c-a" number="bare" /%}.\n', 'XREF_BARE_CLAUSE_UNSUPPORTED', /names a clause directly under an Article/u],
        [REPRO.replace('number="bare"', 'number="naked"'), 'INVALID_CROSS_REFERENCE', /"relative" or "bare"/u],
      ];
      for (const [source, code, message] of cases) {
        await expect(createDocumentFromMarkdoc(source), source).rejects.toMatchObject({ code, message: expect.stringMatching(message) });
        const sourcePath = path.join(directory, 'agreement.mdoc');
        await writeFile(sourcePath, source);
        await expect(lintCreationSource(sourcePath), source).rejects.toMatchObject({ code });
        const output = path.join(directory, 'out');
        await expect(runCreateCommand([sourcePath, output, '--no-pdf'])).rejects.toMatchObject({ code });
        await expect(readdir(output)).rejects.toMatchObject({ code: 'ENOENT' });
      }
      const sourcePath = path.join(directory, 'agreement.mdoc');
      await writeFile(sourcePath, AGREEMENT);
      await expect(lintCreationSource(sourcePath)).resolves.toMatchObject({ valid: true });
    },
  );

  test.openspec('[SDX-MDOC-XREFBARE-04] verification fails when a bare reference loses its switch or shows its label word')(
    'Scenario: verification fails when a bare reference loses its switch or shows its label word',
    async () => {
      const created = await createDocumentFromMarkdoc(REPRO);
      const expected = projectSourceText(REPRO);
      expect(crossReferenceCheck(expected, created.readback)?.passed).toBe(true);
      const noSwitch = await readCreatedDocx(await withDocumentXml(created.docx, (xml) => xml.replace(' REF s_org \\w \\t \\h ', ' REF s_org \\w \\h ')));
      expect(crossReferenceCheck(expected, noSwitch)?.mismatches[0]).toEqual({ reference: 1, expected: ' REF s_org \\w \\t \\h ', actual: ' REF s_org \\w \\h ' });
      const worded = await readCreatedDocx(await withDocumentXml(created.docx, (xml) => xml.replace('>1.02</w:t>', '>Section 1.02</w:t>')));
      const wordedCheck = crossReferenceCheck(expected, worded);
      expect(wordedCheck?.passed).toBe(false);
      expect(wordedCheck?.mismatches[0]).toMatchObject({ reference: 1, expected: expect.stringContaining('Sections‸and 1.02 survive.'), actual: expect.stringContaining('Sections‸and Section 1.02 survive.') });
    },
  );

  test.openspec('[SDX-MDOC-XREFBARE-05] pull keeps number="bare" when the words around it change')(
    'Scenario: pull keeps number="bare" when the words around it change',
    async () => {
      const base = await createDocumentFromMarkdoc(REPRO);
      // Brownfield import has no bare form: it keeps the fields as their text and reports them, and compile never flattens them.
      const imported = await importDocxToMarkdoc(base.docx);
      expect(imported.crossReferences).toMatchObject({ restored: 0, keptAsText: [{ instruction: 'REF s_org \\w \\t \\h', reason: 'unknown-switch' }, { instruction: 'REF s_auth \\w \\t \\h', reason: 'unknown-switch' }] });
      const unedited = await pullCreationEdits({ source: REPRO, base, edited: base.docx });
      expect(unedited).toMatchObject({ complete: true, diagnostics: [] });
      const edited = await withDocumentXml(base.docx, (xml) => xml.replace(' survive.', ' shall survive the Closing.'));
      const pulled = await pullCreationEdits({ source: REPRO, base, edited });
      expect(pulled.diagnostics).toEqual([]);
      expect(pulled.complete).toBe(true);
      expect(pulled.pulledSource).toContain('Sections {% xref to="s-org" number="bare" /%} and {% xref to="s-auth" number="bare" /%} shall survive the Closing.');
      const rebuilt = await createDocumentFromMarkdoc(pulled.pulledSource!);
      expect(rebuilt.certificate.passed).toBe(true);
      expect(refFields(await documentXml(rebuilt.docx)).map((field) => field.instruction)).toEqual([' REF s_org \\w \\t \\h ', ' REF s_auth \\w \\t \\h ']);
    },
  );

  test.openspec('[SDX-MDOC-XREFBARE-06] bare references to clauses under a Section read the number without the word')(
    'Scenario: bare references to clauses under a Section read the number without the word',
    async () => {
      const source = AGREEMENT.replace('including {% xref to="c-lenders" /%}', 'including clauses {% xref to="c-action" number="bare" /%} and {% xref to="c-lenders" number="bare" /%}');
      const created = await createDocumentFromMarkdoc(source);
      expect(created.certificate.passed).toBe(true);
      expect(refFields(await documentXml(created.docx)).slice(2, 4).map(({ instruction, result }) => [instruction, result])).toEqual([
        [' REF c_action \\w \\t \\h ', '2.02(b)'],
        [' REF c_lenders \\w \\t \\h ', '2.02(b)(iii)'],
      ]);
      expect(created.readback.paragraphs.at(-1)).toContain('including clauses 2.02(b) and 2.02(b)(iii), as Section 2.03');
      const inserted = source.replace('### Organization {% #s-org %}', '### Capitalization\n\nThe Seller\'s capital is as stated.\n\n### Organization {% #s-org %}');
      const rebuilt = await createDocumentFromMarkdoc(inserted);
      expect(rebuilt.certificate.passed).toBe(true);
      expect(refFields(await documentXml(rebuilt.docx)).slice(2, 4).map((field) => field.result)).toEqual(['2.03(b)', '2.03(b)(iii)']);
    },
  );

  test.openspec('[SDX-MDOC-XREFBARE-07] the PDF is rendered from a copy whose bare reference fields hold their cached text')(
    'Scenario: the PDF is rendered from a copy whose bare reference fields hold their cached text',
    async () => {
      const created = await createDocumentFromMarkdoc(AGREEMENT);
      const copy = await bareReferenceRenderCopy(created.docx);
      expect(copy.substitutedBareReferenceFields).toBe(4);
      // The delivered DOCX keeps every field live; the copy keeps only the REFs without \t.
      expect(refFields(await documentXml(created.docx))).toHaveLength(6);
      const copyXml = await documentXml(copy.docx);
      expect(refFields(copyXml).map((field) => field.instruction)).toEqual([' REF c_lenders \\w \\h ', ' REF s_survival \\w \\h ']);
      expect((await readCreatedDocx(copy.docx)).paragraphs.at(-1)).toBe(created.readback.paragraphs.at(-1));
      // A document without bare references is handed over unchanged.
      const plain = await createDocumentFromMarkdoc(AGREEMENT.replaceAll(' number="bare"', ''));
      const untouched = await bareReferenceRenderCopy(plain.docx);
      expect(untouched).toEqual({ docx: plain.docx, substitutedBareReferenceFields: 0 });

      // The create command renders that copy: LibreOffice receives no \t field, the delivered DOCX keeps them, and the record says so.
      const directory = await mkdtemp(path.join(tmpdir(), 'xref-bare-pdf-'));
      directories.push(directory);
      // A source whose stem matches the copy's file name still renders the copy (the copy has its own subdirectory).
      const sourcePath = path.join(directory, 'render-copy.mdoc');
      await writeFile(sourcePath, REPRO);
      // Without the PDF tools nothing is rendered, so nothing claims a substitution.
      const missing: PdfRenderTools = { resolve: () => null, run: async () => ({ code: 1, stdout: '', stderr: '' }) };
      const unrendered = await runCreateCommand([sourcePath, path.join(directory, 'no-pdf-tools'), '--pdf'], { renderTools: missing });
      expect(unrendered.pdf).toEqual({ status: 'not_run', reason: expect.any(String) });
      expect(unrendered.summary).not.toContain('replaced by cached text');
      // A render that fails records the prepared copy without claiming a PDF was made from it.
      const failing: PdfRenderTools = { resolve: (name) => `/fake/${name}`, run: async () => ({ code: 1, stdout: '', stderr: 'probe: failed to load DOCX' }) };
      const failedOut = path.join(directory, 'failed-render');
      await expect(runCreateCommand([sourcePath, failedOut, '--pdf'], { renderTools: failing })).rejects.toBeTruthy();
      const report = await readFile(path.join(failedOut, 'render-copy.failed-verification.json'), 'utf8');
      expect(report).toContain('"substitutedBareReferenceFields": 2');
      expect(report).toContain('prepared for the PDF render');
      expect(report).not.toContain('rendered to PDF');
      expect(report).not.toContain('delivered DOCX');
      const real = defaultPdfRenderTools();
      const rendered: string[] = [];
      const tools: PdfRenderTools = {
        resolve: (name) => real.resolve(name),
        async run(command, args) {
          if (command.endsWith('soffice')) rendered.push(await documentXml(await readFile(args.at(-1)!)));
          return real.run(command, args);
        },
      };
      const haveLibreOffice = Boolean(real.resolve('soffice') && real.resolve('pdftotext'));
      const result = await runCreateCommand([sourcePath, path.join(directory, 'out'), ...(haveLibreOffice ? ['--require-pdf'] : [])], { renderTools: tools });
      expect(refFields(await documentXml(await readFile(result.outputs.docx))).map((field) => field.instruction)).toEqual([' REF s_org \\w \\t \\h ', ' REF s_auth \\w \\t \\h ']);
      if (!haveLibreOffice) return;
      expect(rendered).toHaveLength(1);
      expect(refFields(rendered[0]!)).toEqual([]);
      expect(rendered[0]).toContain('>1.01</w:t>');
      expect(result.pdf).toMatchObject({ status: 'passed', renderCopy: { substitutedBareReferenceFields: 2, note: expect.stringContaining('does not independently render those fields') } });
      expect(result.summary).toContain('pdf rendered from a copy with 2 bare reference fields replaced by cached text');
      const certificate = JSON.parse(await readFile(result.outputs.certificate, 'utf8'));
      expect(certificate.pdf.renderCopy.substitutedBareReferenceFields).toBe(2);
    },
    30_000,
  );
});

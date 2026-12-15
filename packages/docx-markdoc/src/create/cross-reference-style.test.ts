import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { afterEach, beforeAll, describe, expect } from 'vitest';
import { parseXml, serializeXml, type BlockSpec, type InlineSpec } from '@usejunior/docx-core';
import { testAllure } from '../../../docx-core/src/testing/allure-test.js';
import { probeSofficeUsable, resolveSoffice, runLibreOfficeOracle } from '../../../docx-core/src/integration/libreoffice-oracle.js';
import { commandHelp, creationGrammarHelp } from '../cli-help.js';
import { importDocxToMarkdoc } from '../import.js';
import { lintCreationSource, runCreateCommand } from './cli-create.js';
import { createDocumentFromMarkdoc, crossReferenceStyleCheck, type CreationCertificate } from './create.js';
import type { CreationLowering } from './lower.js';
import { projectSourceText } from './oracle.js';
import { resolveCreationProfile } from './profile.js';
import { readCreatedDocx } from './readback.js';
import { pullCreationEdits } from './pull.js';

const TEST_FEATURE = 'add-created-cross-reference-style';
const test = testAllure
  .epic('DOCX Markdoc')
  .withLabels({
    feature: TEST_FEATURE,
    story: 'Issue 1713 cross-reference character style from the style profile',
    severity: 'critical',
  })
  .conformance({ spec: 'ECMA-376', edition: 5, part: 1, section: '17.3.2.29' })
  .conformance({ spec: 'ECMA-376', edition: 5, part: 1, section: '17.16.5.51' });

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

const PROFILE = { crossReference: {} };

/** The issue's repro, with a section-format reference to a list item, a relative reference and a text reference. */
const AGREEMENT = [
  '---',
  'heading-numbers: legal',
  '---',
  '# Sample Services Agreement',
  '',
  '1. First item. {% #item-one %}',
  '2. Second item, see {% xref to="item-one" format="section" /%}.',
  '',
  '## Services {% #art-services %}',
  '',
  '### Delivery {% #sec-delivery %}',
  '',
  'As set out in {% xref to="sec-delivery" /%}.{% fnref id="n1" /%}',
  '',
  '1. A clause. {% #clause-a %}',
  '2. Another clause, under {% xref to="clause-a" number="relative" /%}.',
  '',
  'See {% xref to="sec-delivery" show="text" /%} for the text.',
  '',
  '{% footnote id="n1" %}See also {% xref to="art-services" /%}.{% /footnote %}',
  '',
].join('\n');

/** The same source with one reference kept plain by `style="none"`. */
const OVERRIDE = AGREEMENT.replace('As set out in {% xref to="sec-delivery" /%}', 'As set out in {% xref to="sec-delivery" style="none" /%}');

type RunShape = { text: string; field?: string; rStyle?: string };
type FieldShape = { instruction: string; result: string; styles: Array<string | null> };

const childrenNamed = (parent: Element | undefined, name: string): Element[] => (parent ? Array.from(parent.childNodes).filter((node): node is Element => node.nodeType === 1 && (node as Element).localName === name) : []);
const runStyle = (run: Element): string | null => childrenNamed(childrenNamed(run, 'rPr')[0], 'rStyle')[0]?.getAttributeNS(W, 'val') ?? null;

/** Every REF field of a part, in document order: its instruction, cached result and the w:rStyle of each of its runs, read through the DOM. */
function refFields(xml: string): FieldShape[] {
  const out: FieldShape[] = [];
  let field: { instruction: string; result: string; styles: Array<string | null>; inResult: boolean } | null = null;
  for (const run of Array.from(parseXml(xml).getElementsByTagNameNS(W, 'r'))) {
    const type = childrenNamed(run, 'fldChar')[0]?.getAttributeNS(W, 'fldCharType');
    if (type === 'begin') field = { instruction: '', result: '', styles: [], inResult: false };
    if (!field) continue;
    field.styles.push(runStyle(run));
    for (const instruction of childrenNamed(run, 'instrText')) field.instruction += instruction.textContent ?? '';
    if (field.inResult) for (const text of childrenNamed(run, 't')) field.result += text.textContent ?? '';
    if (type === 'separate') field.inResult = true;
    if (type === 'end') {
      if (/^\s*REF\s/u.test(field.instruction)) out.push({ instruction: field.instruction, result: field.result, styles: field.styles });
      field = null;
    }
  }
  return out;
}

/** Every text run of a part outside fields, with its w:rStyle. */
function plainRuns(xml: string): RunShape[] {
  const out: RunShape[] = [];
  let depth = 0;
  for (const run of Array.from(parseXml(xml).getElementsByTagNameNS(W, 'r'))) {
    const type = childrenNamed(run, 'fldChar')[0]?.getAttributeNS(W, 'fldCharType');
    if (type === 'begin') depth += 1;
    if (type === 'end') depth -= 1;
    const text = childrenNamed(run, 't').map((node) => node.textContent ?? '').join('');
    if (depth === 0 && type === undefined && text) out.push({ text, ...(runStyle(run) ? { rStyle: runStyle(run)! } : {}) });
  }
  return out;
}

async function part(docx: Buffer, name: string): Promise<string> {
  return (await JSZip.loadAsync(docx)).file(name)!.async('string');
}

/** One w:style of word/styles.xml by ID: its type, name, basedOn and each w:rPr child with its w:val. */
async function styleOf(docx: Buffer, styleId: string): Promise<{ type: string | null; name?: string; basedOn?: string; rPr?: string[] } | undefined> {
  const styles = parseXml(await part(docx, 'word/styles.xml'));
  const style = Array.from(styles.getElementsByTagNameNS(W, 'style')).find((candidate) => candidate.getAttributeNS(W, 'styleId') === styleId);
  if (!style) return undefined;
  const value = (name: string) => childrenNamed(style, name)[0]?.getAttributeNS(W, 'val') ?? undefined;
  const rPr = childrenNamed(style, 'rPr')[0];
  return {
    type: style.getAttributeNS(W, 'type'),
    ...(value('name') ? { name: value('name') } : {}),
    ...(value('basedOn') ? { basedOn: value('basedOn') } : {}),
    ...(rPr ? { rPr: Array.from(rPr.childNodes).filter((node): node is Element => node.nodeType === 1).map((node) => `${node.localName}=${node.getAttributeNS(W, 'val') ?? ''}`) } : {}),
  };
}

/** Every inline run of the lowering's spec, body, notes and running text included, with a setter. */
function inlineRuns(lowering: CreationLowering): Array<{ run: InlineSpec; set: (run: InlineSpec) => void; story: 'body' | 'note' | 'header' }> {
  const out: Array<{ run: InlineSpec; set: (run: InlineSpec) => void; story: 'body' | 'note' | 'header' }> = [];
  const visit = (blocks: BlockSpec[], story: 'body' | 'note' | 'header') => {
    for (const block of blocks) {
      if (block.kind === 'table') {
        for (const row of block.rows) for (const cell of row.cells) visit(cell.blocks, story);
        continue;
      }
      block.runs.forEach((run, index) => {
        out.push({ run, set: (next) => { block.runs[index] = next; }, story });
        if (run.kind === 'footnote') visit(run.blocks, 'note');
      });
    }
  };
  for (const section of lowering.spec.sections) {
    visit(section.blocks, 'body');
    for (const slot of ['default', 'first', 'even'] as const) if (section.headers?.[slot]) visit(section.headers[slot]!.blocks, 'header');
  }
  return out;
}

async function failure(source: string, options: Parameters<typeof createDocumentFromMarkdoc>[1]): Promise<{ code?: string; message: string; details?: CreationCertificate } | undefined> {
  return createDocumentFromMarkdoc(source, options).then(() => undefined, (error: { code?: string; message: string; details?: CreationCertificate }) => error);
}

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe('Traceability: cross-reference character style in created documents', () => {
  test.openspec('[SDX-MDOC-XREFSTYLE-01] number cross-references in the body and footnotes carry the Cross Reference style')(
    'Scenario: number cross-references in the body and footnotes carry the Cross Reference style',
    async () => {
      const created = await createDocumentFromMarkdoc(AGREEMENT, { profile: PROFILE });
      expect(created.certificate.passed).toBe(true);
      expect(await styleOf(created.docx, 'CrossReference')).toEqual({ type: 'character', name: 'Cross Reference', rPr: ['u=single'] });

      const styled = ['CrossReference', 'CrossReference', 'CrossReference', 'CrossReference', 'CrossReference'];
      expect(refFields(await part(created.docx, 'word/document.xml'))).toEqual([
        { instruction: ' REF item_one \\w \\h ', result: '1', styles: styled },
        { instruction: ' REF sec_delivery \\w \\h ', result: 'Section 1.01', styles: styled },
        { instruction: ' REF clause_a \\r \\h ', result: '(a)', styles: styled },
        { instruction: ' REF sec_delivery \\h ', result: 'Delivery', styles: [null, null, null, null, null] },
      ]);
      expect(refFields(await part(created.docx, 'word/footnotes.xml'))).toEqual([
        { instruction: ' REF art_services \\w \\h ', result: 'ARTICLE I', styles: styled },
      ]);
      // "Section " before the section-format reference is styled with it; no other plain text is.
      expect(plainRuns(await part(created.docx, 'word/document.xml')).filter((run) => run.rStyle)).toEqual([{ text: 'Section ', rStyle: 'CrossReference' }]);

      const { checks } = created.certificate;
      expect(checks.crossReferences?.passed).toBe(true);
      expect(checks.readback.passed).toBe(true);
      expect(checks.roundTrip.passed).toBe(true);
      expect(checks.styles).toMatchObject({ passed: true, mismatches: [], negativeControlDetected: true });
      expect(checks.crossReferenceStyles).toEqual({
        passed: true,
        styleId: 'CrossReference',
        references: { styled: 4, fields: 5 },
        characters: { expected: 'Section 1'.length + 'Section 1.01'.length + '(a)'.length + 'ARTICLE I'.length, actual: 33 },
        mismatches: [],
        negativeControls: { styleDropped: true, styleLeaked: true },
      });

      const xrefHelp = creationGrammarHelp().find((line) => line.trimStart().startsWith('xref'));
      expect(xrefHelp).toMatch(/style=\S*none/u);
      expect(xrefHelp).toContain('crossReference');
      expect(commandHelp('create')).toContain('crossReference');
    },
  );

  test.openspec('[SDX-MDOC-XREFSTYLE-02] underline none, a per-tag override and a profile without the style')(
    'Scenario: underline none, a per-tag override and a profile without the style',
    async () => {
      const plain = await createDocumentFromMarkdoc(AGREEMENT, { profile: { crossReference: { styleName: 'Section Reference', underline: 'none' } } });
      expect(plain.certificate.passed).toBe(true);
      expect(await styleOf(plain.docx, 'SectionReference')).toEqual({ type: 'character', name: 'Section Reference' });
      expect(refFields(await part(plain.docx, 'word/document.xml'))[1]!.styles).toEqual(Array(5).fill('SectionReference'));
      expect(plain.certificate.checks.crossReferenceStyles).toMatchObject({ passed: true, styleId: 'SectionReference' });

      const override = await createDocumentFromMarkdoc(OVERRIDE, { profile: PROFILE });
      expect(override.certificate.passed).toBe(true);
      const fields = refFields(await part(override.docx, 'word/document.xml'));
      expect(fields.map((field) => field.styles[0])).toEqual(['CrossReference', null, 'CrossReference', null]);
      expect(fields[1]!.styles).toEqual(Array(5).fill(null));
      expect(override.certificate.checks.crossReferenceStyles).toMatchObject({ passed: true, references: { styled: 3, fields: 5 } });

      // Without the profile key nothing changes: no character style but the footnote mark's, and no style check.
      const none = await createDocumentFromMarkdoc(AGREEMENT);
      expect(none.certificate.passed).toBe(true);
      expect(await styleOf(none.docx, 'CrossReference')).toBeUndefined();
      expect([...(await part(none.docx, 'word/document.xml')).matchAll(/w:rStyle w:val="([^"]+)"/gu)].map((match) => match[1])).toEqual(['FootnoteReference']);
      expect(none.certificate.checks.crossReferenceStyles).toBeUndefined();
      expect(none.certificate.checks.styles).toBeUndefined();
      // style="none" is accepted without the profile key: it asks for what the build already does.
      expect((await createDocumentFromMarkdoc(OVERRIDE)).docx.equals(none.docx)).toBe(true);
    },
  );

  test.openspec('[SDX-MDOC-XREFSTYLE-03] a malformed crossReference profile or style attribute fails before any output')(
    'Scenario: a malformed crossReference profile or style attribute fails before any output',
    async () => {
      const profiles: unknown[] = [
        { crossReference: true },
        { crossReference: ['Cross Reference'] },
        { crossReference: { color: 'blue' } },
        { crossReference: { underline: 'double' } },
        { crossReference: { underline: true } },
        { crossReference: { styleName: 'Footnote Reference' } },
        { crossReference: { styleName: 'heading 1' } },
        { crossReference: { styleName: 'Cross  Reference' } },
        { crossReference: { styleName: 7 } },
        { crossReference: { styleName: null } },
        { crossReference: { underline: null } },
        { crossReference: { styleAutoLabel: 'true' } },
        { crossReference: { styleAutoLabel: null } },
        { paragraphStyles: { 'Cross Reference': {} }, crossReference: {} },
        { paragraphStyles: { CrossReference: {} }, crossReference: { styleName: 'cross reference' } },
      ];
      for (const profile of profiles) {
        await expect(createDocumentFromMarkdoc(AGREEMENT, { profile }), JSON.stringify(profile)).rejects.toMatchObject({ code: 'INVALID_CREATION_PROFILE' });
        expect(() => resolveCreationProfile(profile), JSON.stringify(profile)).toThrow();
      }

      const directory = await mkdtemp(path.join(tmpdir(), 'xref-style-'));
      directories.push(directory);
      const profilePath = path.join(directory, 'profile.json');
      await writeFile(profilePath, JSON.stringify(PROFILE));
      for (const [source, message] of [
        [AGREEMENT.replace('{% xref to="sec-delivery" /%}', '{% xref to="sec-delivery" style="underline" /%}'), /style must be "none"/u],
        [AGREEMENT.replace('{% xref to="sec-delivery" /%}', '{% xref to="sec-delivery" lead="Schedule" /%}'), /reference word and its trailing space/u],
        [AGREEMENT.replace('{% xref to="sec-delivery" /%}', '{% xref to="sec-delivery" lead="Schedule " style="none" /%}'), /without label, format or style/u],
        [AGREEMENT.replace('{% xref to="sec-delivery" show="text" /%}', '{% xref to="sec-delivery" show="text" style="none" /%}'), /takes no style/u],
      ] as const) {
        const sourcePath = path.join(directory, 'agreement.mdoc');
        await writeFile(sourcePath, source);
        await expect(lintCreationSource(sourcePath, { profilePath })).rejects.toMatchObject({ code: 'INVALID_CROSS_REFERENCE', message: expect.stringMatching(message) });
        const output = path.join(directory, 'out');
        await expect(runCreateCommand([sourcePath, output, '--no-pdf', '--style-profile', profilePath])).rejects.toMatchObject({ code: 'INVALID_CROSS_REFERENCE' });
        await expect(readdir(output)).rejects.toMatchObject({ code: 'ENOENT' });
      }
      const sourcePath = path.join(directory, 'agreement.mdoc');
      await writeFile(sourcePath, OVERRIDE);
      await expect(lintCreationSource(sourcePath, { profilePath })).resolves.toMatchObject({ valid: true });
    },
  );

  test.openspec('[SDX-MDOC-XREFSTYLE-04] verification fails when the cross-reference style is lost, leaks or changes')(
    'Scenario: verification fails when the cross-reference style is lost, leaks or changes',
    async () => {
      const styledReferences = (lowering: CreationLowering) => inlineRuns(lowering).filter(({ run }) => run.kind === 'crossReference' && run.characterStyleId);
      const cases: Array<[string, string, (lowering: CreationLowering) => CreationLowering, RegExp]> = [
        [AGREEMENT, 'drops the style from a footnote reference', (lowering) => {
          const note = styledReferences(lowering).find(({ story }) => story === 'note')!;
          const { characterStyleId: _dropped, ...rest } = note.run as Extract<InlineSpec, { kind: 'crossReference' }>;
          void _dropped;
          note.set(rest);
          return lowering;
        }, /crossReferenceStyles \(reference 5: expected field style CrossReference, read field style none\)/u],
        [OVERRIDE, 'styles the style="none" reference', (lowering) => {
          const plain = inlineRuns(lowering).find(({ run }) => run.kind === 'crossReference' && run.show !== 'text' && !run.characterStyleId)!;
          plain.set({ ...plain.run, characterStyleId: 'CrossReference' } as InlineSpec);
          return lowering;
        }, /crossReferenceStyles \(reference 2: expected field style none, read field style CrossReference\)/u],
        [AGREEMENT, 'styles plain text', (lowering) => {
          const text = inlineRuns(lowering).find(({ run }) => run.kind === 'text' && run.text.startsWith('As set out in'))!;
          text.set({ ...text.run, characterStyleId: 'CrossReference' } as InlineSpec);
          return lowering;
        }, /crossReferenceStyles \(document: expected 33 character\(s\) in CrossReference, read 47 character\(s\) in CrossReference\)/u],
        [`---\nheader: Acme | Services\n${AGREEMENT.slice(4)}`, 'styles a header run', (lowering) => {
          const header = inlineRuns(lowering).find(({ run, story }) => story === 'header' && run.kind === 'text')!;
          header.set({ ...header.run, characterStyleId: 'CrossReference' } as InlineSpec);
          return lowering;
        }, /crossReferenceStyles \(document: expected CrossReference in body and note text only, read CrossReference applied in a header, footer or endnote\)/u],
        [AGREEMENT, 'underlines the style twice', (lowering) => {
          const style = lowering.spec.styles!.find((candidate) => candidate.styleId === 'CrossReference')!;
          style.run = { underline: 'double' };
          return lowering;
        }, /styles \(style CrossReference: expected "type=character name=\\"Cross Reference\\" rPr\(u\(val=single\)\)", read "type=character name=\\"Cross Reference\\" rPr\(u\(val=double\)\)"\)/u],
      ];
      for (const [source, label, transformLowering, message] of cases) {
        const error = await failure(source, { profile: PROFILE, transformLowering });
        expect(error?.code, label).toBe('CREATION_VERIFICATION_FAILED');
        expect(error?.message, label).toMatch(message);
      }

      // A field whose begin run lost its style reads as mixed, and fails the check.
      const created = await createDocumentFromMarkdoc(AGREEMENT, { profile: PROFILE });
      const zip = await JSZip.loadAsync(created.docx);
      const document = parseXml(await zip.file('word/document.xml')!.async('string'));
      const begin = Array.from(document.getElementsByTagNameNS(W, 'fldChar')).find((node) => node.getAttributeNS(W, 'fldCharType') === 'begin')!;
      const rPr = childrenNamed(begin.parentNode as Element, 'rPr')[0]!;
      rPr.parentNode!.removeChild(rPr);
      zip.file('word/document.xml', serializeXml(document));
      const edited = await readCreatedDocx(await zip.generateAsync({ type: 'nodebuffer' }));
      expect(edited.crossReferenceRunStyles[0]).toMatchObject({ field: 'mixed(-,CrossReference)', prefix: 'CrossReference' });
      const check = crossReferenceStyleCheck(resolveCreationProfile(PROFILE), projectSourceText(AGREEMENT), edited);
      expect(check?.passed).toBe(false);
      expect(check?.mismatches[0]).toEqual({ reference: 1, expected: 'field style CrossReference', actual: 'field style mixed(-,CrossReference)' });
      // A styled run outside the references is no reference either: a footnote mark, an empty run, a run of another field.
      const textless = async (change: (xml: string) => string) => {
        const tampered = await JSZip.loadAsync(created.docx);
        const xml = await tampered.file('word/document.xml')!.async('string');
        const changed = change(xml);
        expect(changed).not.toBe(xml);
        tampered.file('word/document.xml', changed);
        return readCreatedDocx(await tampered.generateAsync({ type: 'nodebuffer' }));
      };
      const styled = '<w:rPr><w:rStyle w:val="CrossReference"/></w:rPr>';
      const pageField = (beginStyle: string) => `<w:r>${beginStyle}<w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>`;
      for (const [label, readback] of [
        ['footnote mark', await textless((xml) => xml.replace('<w:rStyle w:val="FootnoteReference"/>', '<w:rStyle w:val="CrossReference"/>'))],
        ['empty run', await textless((xml) => xml.replace('</w:p>', `<w:r>${styled}</w:r></w:p>`))],
        ['PAGE field, begin run only', await textless((xml) => xml.replace('</w:p>', `${pageField(styled)}</w:p>`))],
        // The run that ends the first REF field also begins a PAGE field.
        ['PAGE field begun in a REF run', await textless((xml) => xml.replace('<w:fldChar w:fldCharType="end"/></w:r>', `<w:fldChar w:fldCharType="end"/><w:fldChar w:fldCharType="begin"/></w:r>${pageField('').replace(/^<w:r><w:fldChar w:fldCharType="begin"\/><\/w:r>/u, '')}`))],
      ] as const) {
        expect(readback.textlessRunStyles.CrossReference, label).toBe(1);
        expect(readback.characterStyleCharacters.CrossReference, label).toBe(33);
        const textlessCheck = crossReferenceStyleCheck(resolveCreationProfile(PROFILE), projectSourceText(AGREEMENT), readback);
        expect(textlessCheck?.passed, label).toBe(false);
        expect(textlessCheck?.mismatches, label).toEqual([{ reference: null, expected: 'no run outside a reference in CrossReference', actual: '1 run(s) showing no text in CrossReference' }]);
      }
      // A field that is no REF is never read as a reference, nor its token as styled text.
      const unstyledPage = await textless((xml) => xml.replace('</w:p>', `${pageField('')}</w:p>`));
      expect(unstyledPage.textlessRunStyles.CrossReference).toBeUndefined();
      expect(crossReferenceStyleCheck(resolveCreationProfile(PROFILE), projectSourceText(AGREEMENT), unstyledPage)?.passed).toBe(true);
      // A REF whose cached result is empty still reads with the style of its runs.
      const emptied = await textless((xml) => xml.replace(/(<w:fldChar w:fldCharType="separate"\/><\/w:r><w:r><w:rPr><w:rStyle w:val="CrossReference"\/><\/w:rPr><w:t xml:space="preserve">)[^<]*(<\/w:t>)/u, '$1$2'));
      expect(emptied.crossReferenceRunStyles[0]).toMatchObject({ field: 'CrossReference', prefix: 'CrossReference' });
      expect(emptied.textlessRunStyles.CrossReference).toBeUndefined();
      expect(crossReferenceStyleCheck(resolveCreationProfile(undefined), projectSourceText(AGREEMENT), emptied)?.mismatches[0]).toEqual({ reference: 1, expected: 'field style none', actual: 'field style CrossReference' });
      expect(created.readback.textlessRunStyles.CrossReference).toBeUndefined();
      // The same document under no profile still finds the styled fields.
      expect(crossReferenceStyleCheck(resolveCreationProfile(undefined), projectSourceText(AGREEMENT), created.readback)?.passed).toBe(false);
    },
  );

  test.openspec('[SDX-MDOC-XREFSTYLE-05] import and pull keep the cross-references and their style')(
    'Scenario: import and pull keep the cross-references and their style',
    async () => {
      const base = await createDocumentFromMarkdoc(OVERRIDE, { profile: PROFILE });
      const imported = await importDocxToMarkdoc(base.docx);
      expect(imported.crossReferences).toEqual({ restored: 5, keptAsText: [] });
      const tags = [...imported.markdoc.matchAll(/\{% xref ([^%]*)%\}/gu)].map((match) => match[1]!.trim());
      expect(tags).toEqual(['to="item-one"', 'to="sec-delivery"', 'to="clause-a" number="relative"', 'to="sec-delivery" show="text"', 'to="art-services"']);

      const edit = async (part: string, change: (xml: string) => string): Promise<Buffer> => {
        const zip = await JSZip.loadAsync(base.docx);
        zip.file(part, change(await zip.file(part)!.async('string')));
        return zip.generateAsync({ type: 'nodebuffer' });
      };
      const unedited = await pullCreationEdits({ source: OVERRIDE, profile: PROFILE, base, edited: base.docx });
      expect(unedited).toMatchObject({ complete: true, diagnostics: [] });

      const reworded = await pullCreationEdits({ source: OVERRIDE, profile: PROFILE, base, edited: await edit('word/document.xml', (xml) => xml.replace('As set out in ', 'As provided in ')) });
      expect(reworded.diagnostics).toEqual([]);
      expect(reworded.complete).toBe(true);
      expect(reworded.pulledSource).toContain('As provided in {% xref to="sec-delivery" style="none" /%}');
      expect((await createDocumentFromMarkdoc(reworded.pulledSource!, { profile: PROFILE })).certificate.passed).toBe(true);

      const style = '<w:style w:type="character" w:styleId="CrossReference"><w:name w:val="Cross Reference"/>';
      for (const change of [
        (xml: string) => xml.replace(`${style}<w:qFormat/><w:rPr><w:u w:val="single"/></w:rPr>`, `${style}<w:qFormat/>`),
        (xml: string) => xml.replace(style, '<w:style w:type="character" w:styleId="CrossReference"><w:name w:val="Section Reference"/>'),
        (xml: string) => xml.replace(style, '<w:style w:type="paragraph" w:styleId="CrossReference"><w:name w:val="Cross Reference"/>'),
      ]) {
        const edited = await edit('word/styles.xml', change);
        expect(edited.equals(base.docx)).toBe(false);
        const pulled = await pullCreationEdits({ source: OVERRIDE, profile: PROFILE, base, edited });
        expect(pulled.complete).toBe(false);
        expect(pulled.diagnostics).toEqual([expect.objectContaining({ code: 'PULL_STYLE_CHANGED', message: expect.stringContaining('style CrossReference changed') })]);
      }
    },
  );

  describe('field update', () => {
    const soffice = resolveSoffice();
    let usable = false;
    beforeAll(async () => {
      usable = soffice !== null && await probeSofficeUsable(soffice);
    }, 60_000);

    test.openspec('[SDX-MDOC-XREFSTYLE-06] the style survives a field update')(
      'Scenario: the style survives a field update',
      async () => {
        if (!usable) {
          console.warn('[SDX-MDOC-XREFSTYLE-06] soffice missing or unusable: skipping the LibreOffice field update.');
          return;
        }
        const created = await createDocumentFromMarkdoc(AGREEMENT, { profile: PROFILE });
        // A wrong cached result in every number reference, so the update has to rewrite each.
        const zip = await JSZip.loadAsync(created.docx);
        for (const name of ['word/document.xml', 'word/footnotes.xml']) {
          zip.file(name, (await zip.file(name)!.async('string')).replace(/(<w:fldChar w:fldCharType="separate"\/><\/w:r><w:r><w:rPr><w:rStyle w:val="CrossReference"\/><\/w:rPr><w:t xml:space="preserve">)[^<]*(<\/w:t>)/gu, '$1X$2'));
        }
        const stale = await zip.generateAsync({ type: 'nodebuffer' });
        expect(refFields(await part(stale, 'word/document.xml')).map((field) => field.result)).toEqual(['X', 'X', 'X', 'Delivery']);

        let updated: Buffer | undefined;
        await runLibreOfficeOracle([{ op: 'updateFields', docx: stale, saveAs: 'docx' }], soffice!, (_index, bytes) => { updated = bytes; });
        // LibreOffice writes the number switch twice (\w \w) on export; the bookmark and the result are what count.
        const body = refFields(await part(updated!, 'word/document.xml'));
        const notes = refFields(await part(updated!, 'word/footnotes.xml'));
        expect(body.map((field) => field.result)).toEqual(['1', 'Section 1.01', '(a)', 'Delivery']);
        expect(notes.map((field) => field.result)).toEqual(['ARTICLE I']);
        for (const field of [...body.slice(0, 3), ...notes]) expect(new Set(field.styles), field.instruction).toEqual(new Set(['CrossReference']));
        expect((await styleOf(updated!, 'CrossReference'))?.rPr).toEqual(['u=single']);
      },
      120_000,
    );
  });
});

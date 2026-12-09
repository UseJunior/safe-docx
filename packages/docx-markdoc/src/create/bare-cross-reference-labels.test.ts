import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { afterEach, describe, expect } from 'vitest';
import { parseXml, serializeXml } from '@usejunior/docx-core';
import { testAllure } from '../../../docx-core/src/testing/allure-test.js';
import { creationGrammarHelp } from '../cli-help.js';
import { lintCreationSource, runCreateCommand } from './cli-create.js';
import { createDocumentFromMarkdoc, crossReferenceCheck, crossReferenceStyleCheck } from './create.js';
import { resolveCreationProfile } from './profile.js';
import { lowerCreationMarkdoc } from './lower.js';
import { compareParagraphs, projectSourceText } from './oracle.js';
import { pullCreationEdits } from './pull.js';
import { readCreatedDocx } from './readback.js';
import { bareReferenceRenderCopy } from './render-copy.js';

const TEST_FEATURE = 'add-created-bare-cross-reference-numbers';
const test = testAllure
  .epic('DOCX Markdoc')
  .withLabels({
    feature: TEST_FEATURE,
    story: 'Issue 1780 a label on a bare cross-reference number in the cross-reference style',
    severity: 'normal',
  })
  .conformance({ spec: 'ECMA-376', edition: 5, part: 1, section: '17.3.2.29' });

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const PROFILE = { crossReference: {} };

const HEAD = ['---', 'heading-numbers: legal', '---', '## Representations {% #art-reps %}', '### Organization {% #s-org %}', '### Authority {% #s-auth %}', ''];

/** The issue's proposal: the keyword as the first reference's label, the second reference bare. */
const REPRO = [
  ...HEAD,
  'The representations in {% xref to="s-org" number="bare" label="Sections" /%} and {% xref to="s-auth" number="bare" /%} survive.',
  '',
].join('\n');
const SENTENCE = 'The representations in Sections 1.01 and 1.02 survive.';

const childrenNamed = (parent: Element | undefined, name: string): Element[] => (parent ? Array.from(parent.childNodes).filter((node): node is Element => node.nodeType === 1 && (node as Element).localName === name) : []);
const runStyle = (run: Element): string | null => childrenNamed(childrenNamed(run, 'rPr')[0], 'rStyle')[0]?.getAttributeNS(W, 'val') ?? null;

/**
 * The paragraph of document.xml whose text starts with `start`, read through the DOM as one token per piece in
 * document order: `t:<text>|<style>` for text, `fld:<type>|<style>` for field characters, `instr:<code>`, and the
 * comment range edges, comment references and footnote references.
 */
function paragraphTokens(xml: string, start: string): string[] {
  const paragraph = Array.from(parseXml(xml).getElementsByTagNameNS(W, 'p'))
    .find((candidate) => Array.from(candidate.getElementsByTagNameNS(W, 't')).map((t) => t.textContent ?? '').join('').startsWith(start));
  if (!paragraph) return [];
  return Array.from(paragraph.getElementsByTagNameNS(W, '*')).flatMap((node) => {
    const run = node.parentNode as Element;
    switch (node.localName) {
      case 'commentRangeStart': return ['commentStart'];
      case 'commentRangeEnd': return ['commentEnd'];
      case 'commentReference': return ['commentReference'];
      case 'footnoteReference': return ['footnoteReference'];
      case 'fldChar': return [`fld:${node.getAttributeNS(W, 'fldCharType')}|${runStyle(run) ?? '-'}`];
      case 'instrText': return [`instr:${(node.textContent ?? '').trim()}`];
      case 't': return [`t:${node.textContent ?? ''}|${runStyle(run) ?? '-'}`];
      default: return [];
    }
  });
}

/** A REF field's tokens as {@link paragraphTokens} reads them, every run in `style`. */
const field = (instruction: string, shown: string, style = 'CrossReference') => [`fld:begin|${style}`, `instr:${instruction}`, `fld:separate|${style}`, `t:${shown}|${style}`, `fld:end|${style}`];

async function documentXml(docx: Buffer): Promise<string> {
  return (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string');
}

/** `docx` with document.xml changed through the DOM. */
async function withDocument(docx: Buffer, change: (document: Document) => void): Promise<Buffer> {
  const zip = await JSZip.loadAsync(docx);
  const document = parseXml(await zip.file('word/document.xml')!.async('string'));
  change(document);
  zip.file('word/document.xml', serializeXml(document));
  return zip.generateAsync({ type: 'nodebuffer' });
}

/** The run whose only text is `text`. */
function runWithText(document: Document, text: string): Element {
  const t = Array.from(document.getElementsByTagNameNS(W, 't')).find((node) => node.textContent === text);
  if (!t) throw new Error(`no run reads ${JSON.stringify(text)}`);
  return t.parentNode as Element;
}

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe('Traceability: labels on bare cross-reference numbers', () => {
  test.openspec('[SDX-MDOC-XREFBARE-08] a labelled bare reference reads Sections 1.01 with the label in the cross-reference style')(
    'Scenario: a labelled bare reference reads Sections 1.01 with the label in the cross-reference style',
    async () => {
      const created = await createDocumentFromMarkdoc(REPRO, { profile: PROFILE });
      expect(created.certificate.passed).toBe(true);
      expect(created.readback.paragraphs.at(-1)).toBe(SENTENCE);
      // The label and its space are one run in the field's style just before the field; " and " carries none.
      expect(paragraphTokens(await documentXml(created.docx), 'The representations')).toEqual([
        't:The representations in |-', 't:Sections |CrossReference', ...field('REF s_org \\w \\t \\h', '1.01'), 't: and |-', ...field('REF s_auth \\w \\t \\h', '1.02'), 't: survive.|-',
      ]);
      const { checks } = created.certificate;
      expect(checks.crossReferences).toMatchObject({ passed: true, references: { expected: 2, actual: 2 }, mismatches: [] });
      expect(checks.readback.passed).toBe(true);
      expect(checks.roundTrip.passed).toBe(true);
      // "Sections " (9) and the two numbers (4 each) are the styled characters.
      expect(checks.crossReferenceStyles).toMatchObject({ passed: true, characters: { expected: 17, actual: 17 }, mismatches: [] });
      expect(checks.crossReferenceStyles?.negativeControls.styleDropped).toBe(true);
      expect(created.readback.crossReferenceRunStyles[0]).toMatchObject({ field: 'CrossReference', lead: 'CrossReference', leadLength: 'Sections '.length });
      expect(projectSourceText(REPRO).crossReferences?.[0]).toMatchObject({ to: 's-org', number: 'bare', label: 'Sections', offset: 'The representations in Sections '.length, length: 4 });

      // Without a crossReference profile the label follows the field: no style, every check passing.
      const plain = await createDocumentFromMarkdoc(REPRO);
      expect(plain.certificate.passed).toBe(true);
      expect(plain.readback.paragraphs.at(-1)).toBe(SENTENCE);
      expect(paragraphTokens(await documentXml(plain.docx), 'The representations').filter((token) => !token.endsWith('|-') && token.includes('|'))).toEqual([]);
      // With a label the style check runs even without the profile, expecting the label unstyled.
      expect(plain.certificate.checks.crossReferenceStyles).toMatchObject({ passed: true, styleId: null, mismatches: [] });

      const xrefHelp = creationGrammarHelp().find((line) => line.trimStart().startsWith('xref'));
      expect(xrefHelp).toContain('label="…" (number=bare only)');
      expect(xrefHelp).toContain('never renumbers or pluralizes');
    },
  );

  test.openspec('[SDX-MDOC-XREFBARE-09] a label on another form, or one that is not one line of text, fails before any output')(
    'Scenario: a label on another form, or one that is not one line of text, fails before any output',
    async () => {
      const directory = await mkdtemp(path.join(tmpdir(), 'xref-label-'));
      directories.push(directory);
      const withTag = (tag: string, frontmatter = '') => [...HEAD.slice(0, 2), ...(frontmatter ? [frontmatter] : []), ...HEAD.slice(2), `See ${tag} here.`, ''].join('\n');
      const cases: Array<[string, string, RegExp]> = [
        ['full number', withTag('{% xref to="s-org" label="Sections" /%}'), /number="full" \/%\} takes no label/u],
        ['paragraph number', withTag('{% xref to="s-org" number="paragraph" label="Sections" /%}'), /number="paragraph" \/%\} takes no label/u],
        ['relative number', withTag('{% xref to="s-org" number="relative" label="Sections" /%}'), /number="relative" \/%\} takes no label/u],
        ['text reference', withTag('{% xref to="s-org" show="text" label="Sections" /%}'), /takes no label/u],
        ['style none', withTag('{% xref to="s-org" number="bare" style="none" label="Sections" /%}'), /would be plain text/u],
        ['empty', withTag('{% xref to="s-org" number="bare" label="" /%}'), /needs the word/u],
        ['whitespace', withTag('{% xref to="s-org" number="bare" label="  " /%}'), /needs the word/u],
        ['not a string', withTag('{% xref to="s-org" number="bare" label=3 /%}'), /needs the word/u],
        ['padded', withTag('{% xref to="s-org" number="bare" label="Sections " /%}'), /starts or ends with whitespace/u],
        ['line break', withTag('{% xref to="s-org" number="bare" label="Sec\\ntions" /%}'), /U\+000A/u],
        ['tab', withTag('{% xref to="s-org" number="bare" label="Sec\\ttions" /%}'), /U\+0009/u],
        ['line separator', withTag('{% xref to="s-org" number="bare" label="Sec\u2028tions" /%}'), /U\+2028/u],
        ['tag delimiter', withTag('{% xref to="s-org" number="bare" label="A%} b" /%}'), /tag delimiter/u],
        ['bracket under fill-ins: brackets', withTag('{% xref to="s-org" number="bare" label="[Sections]" /%}', 'fill-ins: brackets'), /holds a bracket/u],
      ];
      for (const [name, source, message] of cases) {
        await expect(createDocumentFromMarkdoc(source), name).rejects.toMatchObject({ code: 'INVALID_CROSS_REFERENCE', message: expect.stringMatching(message) });
        const sourcePath = path.join(directory, 'agreement.mdoc');
        await writeFile(sourcePath, source);
        await expect(lintCreationSource(sourcePath), name).rejects.toMatchObject({ code: 'INVALID_CROSS_REFERENCE' });
        const output = path.join(directory, 'out');
        await expect(runCreateCommand([sourcePath, output, '--no-pdf']), name).rejects.toMatchObject({ code: 'INVALID_CROSS_REFERENCE' });
        await expect(readdir(output), name).rejects.toMatchObject({ code: 'ENOENT' });
      }
      // A raw control character is refused for the whole source before the tag is read.
      await expect(createDocumentFromMarkdoc(withTag('{% xref to="s-org" number="bare" label="Sec\u0007tions" /%}'))).rejects.toMatchObject({ code: 'INVALID_CHARACTER' });
      // Without fill-ins: brackets a bracket is literal text, and the label shows it as written.
      const bracketed = await createDocumentFromMarkdoc(withTag('{% xref to="s-org" number="bare" label="[Sections]" /%}'), { profile: PROFILE });
      expect(bracketed.certificate.passed).toBe(true);
      expect(bracketed.readback.paragraphs.at(-1)).toBe('See [Sections] 1.01 here.');
      const sourcePath = path.join(directory, 'agreement.mdoc');
      await writeFile(sourcePath, REPRO);
      await expect(lintCreationSource(sourcePath)).resolves.toMatchObject({ valid: true });
    },
  );

  test.openspec('[SDX-MDOC-XREFBARE-10] a labelled bare reference inside a note-to-draft anchor is placed in every notes mode')(
    'Scenario: a labelled bare reference inside a note-to-draft anchor is placed in every notes mode',
    async () => {
      const source = [
        ...HEAD,
        'Text {% ntd id="n1" %}as set out in {% xref to="s-org" number="bare" label="Sections" /%}{% /ntd %} and {% xref to="s-auth" number="bare" /%} here.',
        '',
        'Also {% ntd id="n2" %}{% xref to="s-auth" number="bare" label="Section" /%}{% /ntd %} applies.',
        '',
        '{% rationale for="n1" visibility="external-facing" %}Why one.{% /rationale %}',
        '',
        '{% rationale for="n2" visibility="external-facing" %}Why two.{% /rationale %}',
        '',
      ].join('\n');
      const first = 'Text as set out in Sections 1.01 and 1.02 here.';
      const second = 'Also Section 1.02 applies.';
      const label = 't:Sections |CrossReference';
      const org = field('REF s_org \\w \\t \\h', '1.01');
      const auth = field('REF s_auth \\w \\t \\h', '1.02');

      const commented = await createDocumentFromMarkdoc(source, { profile: PROFILE });
      expect(commented.certificate.passed).toBe(true);
      expect(commented.readback.paragraphs.slice(-2)).toEqual([first, second]);
      expect(commented.certificate.checks.notes?.placed).toMatchObject({ expected: 2, actual: 2, mismatches: [] });
      // The comment range opens before the label and closes after the field.
      const commentedXml = await documentXml(commented.docx);
      expect(paragraphTokens(commentedXml, 'Text ')).toEqual(['t:Text |-', 'commentStart', 't:as set out in |-', label, ...org, 'commentEnd', 'commentReference', 't: and |-', ...auth, 't: here.|-']);
      expect(paragraphTokens(commentedXml, 'Also ')).toEqual(['t:Also |-', 'commentStart', 't:Section |CrossReference', ...auth, 'commentEnd', 'commentReference', 't: applies.|-']);

      const footnoted = await createDocumentFromMarkdoc(source, { profile: PROFILE, notes: { mode: 'footnotes' } });
      expect(footnoted.certificate.passed).toBe(true);
      expect(footnoted.readback.paragraphs.slice(-2)).toEqual([first, second]);
      expect(footnoted.certificate.checks.notes?.placed).toMatchObject({ expected: 2, actual: 2, mismatches: [] });
      const footnotedXml = await documentXml(footnoted.docx);
      expect(paragraphTokens(footnotedXml, 'Text ')).toEqual(['t:Text as set out in |-', label, ...org, 'footnoteReference', 't: and |-', ...auth, 't: here.|-']);
      expect(paragraphTokens(footnotedXml, 'Also ')).toEqual(['t:Also |-', 't:Section |CrossReference', ...auth, 'footnoteReference', 't: applies.|-']);
      const last = footnoted.readback.paragraphs.length - 1;
      expect(footnoted.readback.footnoteReferences.filter((reference) => reference.paragraph >= last - 1).map((reference) => reference.offset)).toEqual(['Text as set out in Sections 1.01'.length, 'Also Section 1.02'.length]);

      const none = await createDocumentFromMarkdoc(source, { profile: PROFILE, notes: { mode: 'none' } });
      expect(none.certificate.passed).toBe(true);
      expect(none.readback.paragraphs.slice(-2)).toEqual([first, second]);
      expect(paragraphTokens(await documentXml(none.docx), 'Text ')).toEqual(['t:Text as set out in |-', label, ...org, 't: and |-', ...auth, 't: here.|-']);
    },
  );

  test.openspec('[SDX-MDOC-XREFBARE-11] verification fails when a label loses its style or its text')(
    'Scenario: verification fails when a label loses its style or its text',
    async () => {
      const created = await createDocumentFromMarkdoc(REPRO, { profile: PROFILE });
      const expected = projectSourceText(REPRO, { profile: PROFILE });
      expect(crossReferenceStyleCheck(resolveCreationProfile(PROFILE), expected, created.readback)?.passed).toBe(true);
      expect(crossReferenceCheck(expected, created.readback)?.passed).toBe(true);

      const unstyled = await readCreatedDocx(await withDocument(created.docx, (document) => {
        const rPr = childrenNamed(runWithText(document, 'Sections '), 'rPr')[0]!;
        rPr.removeChild(childrenNamed(rPr, 'rStyle')[0]!);
      }));
      const unstyledCheck = crossReferenceStyleCheck(resolveCreationProfile(PROFILE), expected, unstyled);
      expect(unstyledCheck?.passed).toBe(false);
      expect(unstyledCheck?.mismatches[0]).toEqual({ reference: 1, expected: 'label "Sections " style CrossReference', actual: 'label style none' });
      expect(unstyledCheck?.mismatches).toContainEqual({ reference: null, expected: '17 character(s) in CrossReference', actual: '8 character(s) in CrossReference' });

      // Only the space before the field in the style: the label's own characters are not.
      const partly = await readCreatedDocx(await withDocument(created.docx, (document) => {
        const run = runWithText(document, 'Sections ');
        const space = run.cloneNode(true) as Element;
        childrenNamed(space, 't')[0]!.textContent = ' ';
        childrenNamed(run, 't')[0]!.textContent = 'Sections';
        const rPr = childrenNamed(run, 'rPr')[0]!;
        rPr.removeChild(childrenNamed(rPr, 'rStyle')[0]!);
        run.parentNode!.insertBefore(space, run.nextSibling);
      }));
      expect(partly.paragraphs.at(-1)).toBe(SENTENCE);
      expect(crossReferenceStyleCheck(resolveCreationProfile(PROFILE), expected, partly)?.mismatches[0]).toEqual({ reference: 1, expected: 'label "Sections " style CrossReference', actual: 'only the last 1 character(s) before the field in style CrossReference' });

      // A styled line break in place of the label's space: the text checks normalize it, the label comparison does not.
      const broken = await readCreatedDocx(await withDocument(created.docx, (document) => {
        const run = runWithText(document, 'Sections ');
        const t = childrenNamed(run, 't')[0]!;
        t.textContent = 'Sections';
        run.insertBefore(document.createElementNS(W, 'w:br'), t.nextSibling);
      }));
      expect(broken.paragraphs.at(-1)).toBe('The representations in Sections\n1.01 and 1.02 survive.');
      const brokenCheck = crossReferenceStyleCheck(resolveCreationProfile(PROFILE), expected, broken);
      expect(brokenCheck?.passed).toBe(false);
      expect(brokenCheck?.mismatches[0]).toEqual({ reference: 1, expected: 'label "Sections " before the field', actual: '"Sections\\n" before the field' });

      // Without the profile, a label given some other character style is still caught.
      const plain = await createDocumentFromMarkdoc(REPRO);
      const plainExpected = projectSourceText(REPRO);
      expect(crossReferenceStyleCheck(resolveCreationProfile(undefined), plainExpected, plain.readback)?.passed).toBe(true);
      const leaked = await readCreatedDocx(await withDocument(plain.docx, (document) => {
        const t = Array.from(document.getElementsByTagNameNS(W, 't')).find((node) => (node.textContent ?? '').endsWith('Sections '))!;
        const run = t.parentNode as Element;
        const rPr = childrenNamed(run, 'rPr')[0] ?? run.insertBefore(document.createElementNS(W, 'w:rPr'), run.firstChild);
        const rStyle = document.createElementNS(W, 'w:rStyle');
        rStyle.setAttributeNS(W, 'w:val', 'Emphasis');
        rPr.insertBefore(rStyle, rPr.firstChild);
      }));
      const leakedCheck = crossReferenceStyleCheck(resolveCreationProfile(undefined), plainExpected, leaked);
      expect(leakedCheck?.passed).toBe(false);
      expect(leakedCheck?.mismatches[0]).toEqual({ reference: 1, expected: 'label "Sections " style none', actual: 'label style Emphasis' });

      const relabelled = await readCreatedDocx(await withDocument(created.docx, (document) => {
        childrenNamed(runWithText(document, 'Sections '), 't')[0]!.textContent = 'Section ';
      }));
      expect(compareParagraphs(expected.body, relabelled.paragraphs).passed).toBe(false);
      expect(compareParagraphs(expected.body, created.readback.paragraphs).passed).toBe(true);
    },
  );

  test.openspec('[SDX-MDOC-XREFBARE-12] pull, the bare-reference scan and the PDF render copy keep the label')(
    'Scenario: pull keeps the label, refuses an edit inside it, the scan ignores it and the render copy keeps it',
    async () => {
      const base = await createDocumentFromMarkdoc(REPRO, { profile: PROFILE });
      const unedited = await pullCreationEdits({ source: REPRO, base, edited: base.docx, profile: PROFILE });
      expect(unedited).toMatchObject({ complete: true, diagnostics: [] });

      const reworded = await withDocument(base.docx, (document) => {
        childrenNamed(runWithText(document, ' survive.'), 't')[0]!.textContent = ' shall survive the Closing.';
      });
      const pulled = await pullCreationEdits({ source: REPRO, base, edited: reworded, profile: PROFILE });
      expect(pulled.diagnostics).toEqual([]);
      expect(pulled.complete).toBe(true);
      expect(pulled.pulledSource).toContain('{% xref to="s-org" number="bare" label="Sections" /%} and {% xref to="s-auth" number="bare" /%} shall survive the Closing.');
      const rebuilt = await createDocumentFromMarkdoc(pulled.pulledSource!, { profile: PROFILE });
      expect(rebuilt.certificate.passed).toBe(true);
      expect(rebuilt.readback.paragraphs.at(-1)).toBe('The representations in Sections 1.01 and 1.02 shall survive the Closing.');

      // An edit inside the label is text the markup generates: refused, never dropped or merged into the words around it.
      const relabelled = await withDocument(base.docx, (document) => {
        childrenNamed(runWithText(document, 'Sections '), 't')[0]!.textContent = 'Clauses ';
      });
      const refused = await pullCreationEdits({ source: REPRO, base, edited: relabelled, profile: PROFILE });
      expect(refused.complete).toBe(false);
      expect(refused.diagnostics.map((diagnostic) => diagnostic.code)).toContain('PULL_EDIT_IN_GENERATED_TEXT');

      // The scan reads no attribute: a label reading "Section" before a bare number is not a typed reference, while
      // typed text beside it still is, once.
      const scanned = [...HEAD, 'Under {% xref to="s-org" number="bare" label="Section" /%} and Section 1.02.', ''].join('\n');
      const warnings = lowerCreationMarkdoc(scanned, undefined, {}, { scanBareReferences: true }).bareReferences;
      expect(warnings.map((warning) => [warning.text, warning.targets])).toEqual([['Section 1.02', ['s-auth']]]);
      expect(lowerCreationMarkdoc(REPRO, undefined, {}, { scanBareReferences: true }).bareReferences).toEqual([]);

      // The render copy replaces the bare fields by their cached text and keeps the label run.
      const copy = await bareReferenceRenderCopy(base.docx);
      expect(copy.substitutedBareReferenceFields).toBe(2);
      expect((await readCreatedDocx(copy.docx)).paragraphs.at(-1)).toBe(SENTENCE);
    },
  );
});

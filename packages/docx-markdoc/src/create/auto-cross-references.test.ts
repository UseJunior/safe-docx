import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { afterEach, describe, expect } from 'vitest';
import { parseXml, serializeXml } from '@usejunior/docx-core';
import { testAllure } from '../../../docx-core/src/testing/allure-test.js';
import { creationGrammarHelp } from '../cli-help.js';
import { lintCreationSource } from './cli-create.js';
import { createDocumentFromMarkdoc } from './create.js';
import { resolveLiteralHeadingNumbers } from './heading-literals.js';
import { autoCrossReferenceEdits, autoCrossReferencedSource, lowerCreationMarkdoc } from './lower.js';
import { projectSourceText } from './oracle.js';
import { pullCreationEdits } from './pull.js';

const TEST_FEATURE = 'add-created-auto-cross-references';
const test = testAllure
  .epic('DOCX Markdoc')
  .withLabels({
    feature: TEST_FEATURE,
    story: 'Issue 1799 auto-xref links plain-text Section, Article and Schedule references',
    severity: 'normal',
  })
  .conformance({ spec: 'ECMA-376', edition: 5, part: 1, section: '17.16.5.51' });

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

/** The issue's sample. */
const SAMPLE = [
  '---',
  'heading-numbers: legal',
  'auto-xref: true',
  '---',
  '# Sample Supply Agreement',
  '',
  '## ARTICLE I — Definitions {% #defs %}',
  '',
  '### Section 1.01 Defined Terms. {% #terms %}',
  '',
  '### Section 1.02 Interpretation. {% #interp %}',
  '',
  '## ARTICLE II — Supply {% #supply %}',
  '',
  '### Section 2.01 Orders. {% #orders %}',
  '',
  'The Buyer may place orders under Section 2.01(a), subject to Sections 1.01, 1.02 and 2.01 and Articles I and II. Schedule 2.01 lists the products. Section 3.02 of the Master Agreement continues to apply, as does Section 1.01 of this Agreement.',
  '',
].join('\n');

/** The sample's body paragraph as the build must read it, with and without auto-xref. */
const SAMPLE_TEXT = 'The Buyer may place orders under Section 2.01(a), subject to Sections 1.01, 1.02 and 2.01 and Articles I and II. Schedule 2.01 lists the products. Section 3.02 of the Master Agreement continues to apply, as does Section 1.01 of this Agreement.';

/** A legal-numbered source with ids written by hand, `auto-xref: true`, and `body` after Section 2.01. */
function legal(body: string[], frontmatter: string[] = []): string {
  return [
    '---',
    'heading-numbers: legal',
    'auto-xref: true',
    ...frontmatter,
    '---',
    '# Agreement',
    '',
    '## Definitions {% #defs %}',
    '',
    '### Defined Terms {% #terms %}',
    '',
    '### Interpretation {% #interp %}',
    '',
    '## Supply {% #supply %}',
    '',
    '### Orders {% #orders %}',
    '',
    ...body,
    '',
  ].join('\n');
}

/** The last paragraph of a source as auto-xref rewrites it. */
function linked(body: string, frontmatter: string[] = []): string {
  return autoCrossReferencedSource(legal([body], frontmatter)).source.trimEnd().split('\n').at(-1)!;
}

/** Each auto-xref warning of a source as `[code, line, text]`. */
function warned(source: string): Array<[string, number | undefined, string]> {
  return autoCrossReferencedSource(source).warnings.map((warning) => [warning.code, warning.line, warning.text]);
}

/**
 * The REF fields of a part, read through the DOM: for each, its instruction and its cached result.
 */
function referenceFields(xml: string): Array<[string, string]> {
  const fields: Array<[string, string]> = [];
  let instruction: string | undefined;
  let result = '';
  let inResult = false;
  for (const node of Array.from(parseXml(xml).getElementsByTagNameNS(W, '*'))) {
    if (node.localName === 'fldChar') {
      const type = node.getAttributeNS(W, 'fldCharType');
      if (type === 'begin') {
        instruction = '';
        result = '';
        inResult = false;
      } else if (type === 'separate') inResult = true;
      else if (type === 'end' && instruction !== undefined) {
        if (instruction.trim().startsWith('REF ')) fields.push([instruction.trim(), result]);
        instruction = undefined;
        inResult = false;
      }
    } else if (node.localName === 'instrText' && instruction !== undefined && !inResult) instruction += node.textContent ?? '';
    else if (node.localName === 't' && inResult) result += node.textContent ?? '';
  }
  return fields;
}

async function part(docx: Buffer, name: string): Promise<string> {
  return (await JSZip.loadAsync(docx)).file(name)!.async('string');
}

/** `docx` with document.xml changed through the DOM. */
async function withDocument(docx: Buffer, edit: (document: Document) => void): Promise<Buffer> {
  const zip = await JSZip.loadAsync(docx);
  const document = parseXml(await zip.file('word/document.xml')!.async('string'));
  edit(document);
  zip.file('word/document.xml', serializeXml(document));
  return zip.generateAsync({ type: 'nodebuffer' });
}

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe('Traceability: auto-xref links plain-text references at build time', () => {
  test.openspec('[SDX-MDOC-AUTOXREF-01] the issue sample builds with live references whose cached results are the typed text')(
    'Scenario: the issue sample builds with live references whose cached results are the typed text',
    async () => {
      const created = await createDocumentFromMarkdoc(SAMPLE);
      expect(created.certificate.passed).toBe(true);
      expect(created.readback.paragraphs.at(-1)).toBe(SAMPLE_TEXT);
      const fields = referenceFields(await part(created.docx, 'word/document.xml'));
      expect(fields.map(([, shown]) => shown)).toEqual(['Section 2.01', '1.01', '1.02', '2.01', 'I', 'II', '2.01', 'Section 1.01']);
      // Each field names its target's bookmark, so it follows renumbering when fields update.
      expect(fields.every(([instruction]) => instruction.startsWith('REF '))).toBe(true);
      // The labelled first number of each plural reads its word in the field's style; the separators stay text.
      expect(autoCrossReferencedSource(SAMPLE).source.trimEnd().split('\n').at(-1)).toBe(
        'The Buyer may place orders under {% xref to="orders" suffix="(a)" /%}, subject to {% xref to="terms" number="bare" label="Sections" /%}, {% xref to="interp" number="bare" /%} and {% xref to="orders" number="bare" /%} and {% xref to="defs" number="bare" label="Articles" /%} and {% xref to="supply" number="bare" /%}. Schedule {% xref to="orders" number="bare" /%} lists the products. Section 3.02 of the Master Agreement continues to apply, as does {% xref to="terms" /%} of this Agreement.',
      );
      // No warning: the reference to another document is left alone, and every other reference is linked.
      expect(created.lowering.autoCrossReferences).toEqual([]);

      // The same text as the build without auto-xref, which has no field.
      const plain = await createDocumentFromMarkdoc(SAMPLE.replace('auto-xref: true\n', ''));
      expect(plain.certificate.passed).toBe(true);
      expect(created.readback.paragraphs).toEqual(plain.readback.paragraphs);
      expect(referenceFields(await part(plain.docx, 'word/document.xml'))).toEqual([]);
      // The PDF word check reads the same words.
      expect(projectSourceText(SAMPLE, { reader: 'libreoffice' }).body.map((entry) => entry.text)).toEqual(projectSourceText(SAMPLE.replace('auto-xref: true\n', ''), { reader: 'libreoffice' }).body.map((entry) => entry.text));
    },
  );

  test.openspec('[SDX-MDOC-AUTOXREF-02] each typed form becomes the field that shows its text')(
    'Scenario: each typed form becomes the field that shows its text',
    async () => {
      expect(linked('See Section 2.01 and ARTICLE II.')).toBe('See {% xref to="orders" /%} and {% xref to="supply" /%}.');
      // Another case or a no-break space keeps the word as text before a bare number.
      expect(linked('See Article II, section 2.01 and Section\u00A01.02.')).toBe('See Article {% xref to="supply" number="bare" /%}, section {% xref to="orders" number="bare" /%} and Section\u00A0{% xref to="interp" number="bare" /%}.');
      // A clause suffix names the list item that renders it; else the Section, the suffix written after the field (#1824).
      expect(linked('Under Section 2.01(a) and Section 2.01(b)(ii).')).toBe('Under {% xref to="orders" suffix="(a)" /%} and {% xref to="orders" suffix="(b)(ii)" /%}.');
      expect(autoCrossReferencedSource(legal(['(a) is above.', '', '1. First {% #first %}', '2. Second {% #second %}', '', 'Under Section 2.01(b) and Section 2.01(c).'])).source).toContain('Under {% xref to="second" /%} and {% xref to="orders" suffix="(c)" /%}.');
      // Plurals: every separator, and the Oxford comma.
      expect(linked('Sections 1.01, 1.02, and 2.01; Sections 1.01 or 1.02; Sections 1.01 through 2.01; Articles I, or II.')).toBe(
        '{% xref to="terms" number="bare" label="Sections" /%}, {% xref to="interp" number="bare" /%}, and {% xref to="orders" number="bare" /%}; {% xref to="terms" number="bare" label="Sections" /%} or {% xref to="interp" number="bare" /%}; {% xref to="terms" number="bare" label="Sections" /%} through {% xref to="orders" number="bare" /%}; {% xref to="defs" number="bare" label="Articles" /%}, or {% xref to="supply" number="bare" /%}.',
      );
      // Schedule: the word as text and a bare number; a Schedule number no Section has stays text, unwarned.
      expect(linked('Schedule 2.01 and Schedules 1.01 and 1.02; Schedule 7.1 is separate.')).toBe('Schedule {% xref to="orders" number="bare" /%} and Schedules {% xref to="terms" number="bare" /%} and {% xref to="interp" number="bare" /%}; Schedule 7.1 is separate.');
      expect(warned(legal(['Schedule 7.1 is separate.']))).toEqual([]);
      // Another document; this one.
      expect(linked('Section 3.02 of the Master Agreement, Article 9 of the UCC, Sections 1.01 and 1.02 of the Credit Agreement, Section 2.01 OF THIS AGREEMENT and Section 1.02 hereof.')).toBe(
        'Section 3.02 of the Master Agreement, Article 9 of the UCC, Sections 1.01 and 1.02 of the Credit Agreement, {% xref to="orders" /%} OF THIS AGREEMENT and {% xref to="interp" /%} hereof.',
      );
      // Any run of spaces before or after "of", or in a list separator, reads the same; so does a list member that is not a
      // reference itself ("1.02–1.03"): the citation reads on to its "of". The REF fields are checked below.
      const spaced = 'Section 1.01  of the Master Agreement; Section 1.01,  1.02 of the Code; Sections 1.01 and 1.02–1.03 of the Code; Section 2.01 of  this Agreement; Sections 1.01,  1.02.';
      expect(linked(spaced)).toBe('Section 1.01  of the Master Agreement; Section 1.01,  1.02 of the Code; Sections 1.01 and 1.02–1.03 of the Code; {% xref to="orders" /%} of  this Agreement; {% xref to="terms" number="bare" label="Sections" /%},  {% xref to="interp" number="bare" /%}.');
      const spacedBuild = await createDocumentFromMarkdoc(legal([spaced]));
      expect(spacedBuild.certificate.passed).toBe(true);
      // Only this document's references hold fields, each naming its own target's bookmark.
      expect(referenceFields(await part(spacedBuild.docx, 'word/document.xml')).map(([instruction, shown]) => `${instruction.split(' ')[1]}|${shown}`)).toEqual(['orders|Section 2.01', 'terms|1.01', 'interp|1.02']);
      // A range spaced around its dash, a code section and a hard break read on to the citation's "of"; a number with a word
      // run on ("3M") ends the list, so the reference before it is this document's.
      const ranges = 'Sections 1.01 and 1.02 – 1.03 of the Code; Sections 1.01 and 1.02– 1.03 of the Code; Sections 1.01 and 409A of the Code; Sections 1.01 and 12AB of the Code; Section 1.01 and 3M of Delaware.';
      expect(linked(ranges)).toBe('Sections 1.01 and 1.02 – 1.03 of the Code; Sections 1.01 and 1.02– 1.03 of the Code; Sections 1.01 and 409A of the Code; Sections 1.01 and 12AB of the Code; {% xref to="terms" /%} and 3M of Delaware.');
      // "to" makes a range, which stays text, except a bare count after a singular word's number of another form.
      // A bare count after "to" that "of" and another document follow leaves the citation as text, since a wrong link is
      // worse than text.
      expect(linked('Section 2.01 to 2.05 of this Agreement; Sections 1.01 to 1.02; apply Section 2.01 to 2 parties; apply Section 2.01 to 2 of the subsidiaries; Section 1.01 to 3 of the Credit Agreement; Section 2.01 to the Buyer; Section 2.01 - Orders.')).toBe(
        'Section 2.01 to 2.05 of this Agreement; Sections 1.01 to 1.02; apply {% xref to="orders" /%} to 2 parties; apply Section 2.01 to 2 of the subsidiaries; Section 1.01 to 3 of the Credit Agreement; {% xref to="orders" /%} to the Buyer; {% xref to="orders" /%} - Orders.',
      );
      // Ends of different depths make a range too, as does any "to" after a plural word, so the citation's "of" is read;
      // the build holds no field.
      const mixed = 'Sections 1.01 and 1.02 to 1.03.04 of the Credit Agreement; Section 1.01 to 1.03.04 of the Credit Agreement; the covenants in Sections 2.01 to 3 of the Credit Agreement survive; Section 2.01 to Section 3 of the Credit Agreement; Section 1.01 and Section 2.01 of the Credit Agreement; Section 2.01 (Orders) of the Credit Agreement; Section 2.01 (Orders (Including Backorders)) of the Credit Agreement; Section 1.01 and Section 2.01 (Orders (Including Backorders)) of the Credit Agreement; Section 2.01 (see Section 1.01) of the Credit Agreement; Sections 1.01 and 1.02, both of the Credit Agreement, survive; Section 1.01 and Section 1.02, each of the Credit Agreement; Section 2.01 to 3 (Defaults) of the Credit Agreement applies; Sections 1.01 and 1.02, respectively, of the Credit Agreement; Sections 1.01 and 1.02 thereof.';
      expect(linked(mixed)).toBe(mixed);
      const mixedBuild = await createDocumentFromMarkdoc(legal([mixed]));
      expect(mixedBuild.certificate.passed).toBe(true);
      expect(referenceFields(await part(mixedBuild.docx, 'word/document.xml'))).toEqual([]);
      // A repeated label or a parenthetical title carries a citation of this document on as well; a reference inside the
      // parenthetical stays text here: the paragraph names another document, which may be its document (#1824 links it
      // by its own rules otherwise).
      expect(linked('Section 1.01 and Section 2.01 of this Agreement; Section 2.01 (Orders) of this Agreement; Section 2.01 (Orders) applies; Section 2.01 (subject to Section 1.01) applies; Section 2.01 (subject to Sections 1.01 and 1.02, both of the Credit Agreement) applies.')).toBe(
        '{% xref to="terms" /%} and {% xref to="orders" /%} of this Agreement; {% xref to="orders" /%} (Orders) of this Agreement; {% xref to="orders" /%} (Orders) applies; {% xref to="orders" /%} (subject to Section 1.01) applies; {% xref to="orders" /%} (subject to Sections 1.01 and 1.02, both of the Credit Agreement) applies.',
      );
      expect(linked('Sections 1.01 and 1.02, both of this Agreement, survive; Section 1.01 hereof.')).toBe('{% xref to="terms" number="bare" label="Sections" /%} and {% xref to="interp" number="bare" /%}, both of this Agreement, survive; {% xref to="terms" /%} hereof.');
      // A backslash-escaped "{%" is text, so the text around it is still found.
      expect(linked('Type \\{% literal %} before Section 1.02, and \\{% alone before Section 1.02.')).toBe('Type \\{% literal %} before {% xref to="interp" /%}, and \\{% alone before {% xref to="interp" /%}.');
      const hardBreak = legal(['See Sections 1.01,  ', '1.02 of the Code, and Section 1.01  ', 'of the Code.']);
      expect(autoCrossReferenceEdits(hardBreak)).toEqual([]);
      expect(warned(hardBreak)).toEqual([]);
      const rangeBuild = await createDocumentFromMarkdoc(legal([ranges]));
      expect(rangeBuild.certificate.passed).toBe(true);
      expect(referenceFields(await part(rangeBuild.docx, 'word/document.xml')).map(([instruction]) => instruction.split(' ')[1])).toEqual(['terms']);
      // A list after a singular word is read to find "of"; its numbers of the first one's form are linked too (#1824).
      // Separators in any case.
      expect(linked('Section 2.01 and 1.02 of the Credit Agreement; Section 2.01 and 1.02; ARTICLES I AND II.')).toBe(
        'Section 2.01 and 1.02 of the Credit Agreement; {% xref to="orders" /%} and 1.02; {% xref to="defs" number="bare" label="ARTICLES" /%} AND {% xref to="supply" number="bare" /%}.',
      );
      // Not references, as for --warn-on-bare-xref: longer citations, ranges, another word.
      const untouched = 'Section 409A, Section 1.704-1(b)(2), Section 1.01–1.02, Article Ice, Subsection 2.01, Sections 1.01–1.02.';
      expect(linked(untouched)).toBe(untouched);
      // Run-in paragraphs and numbered list items: the word as text, the number as a full-number field.
      const listed = ['---', 'auto-xref: true', '---', '# Agreement', '', '1. Alpha {% #alpha %}', '2. Beta {% #beta %}', '   1. Inner {% #inner %}', '', 'See Section 2, Section 2(a) and Article 2.', ''].join('\n');
      expect(autoCrossReferencedSource(listed).source).toContain('See Section {% xref to="beta" /%}, Section 2(a) and Article 2.');
      expect(warned(listed)).toEqual([['XREF_AUTO_UNLINKED', 10, 'Section 2(a)']]);
      const runIn = ['---', 'auto-xref: true', '---', '# Agreement', '', '{% run-in-paragraph level="article" heading="Supply" #run-supply /%}', '', '{% run-in-paragraph level="section" heading="Orders" #run-orders %}', 'Text.', '{% /run-in-paragraph %}', '', 'See Article 1 and Section 1.01.', ''].join('\n');
      expect(autoCrossReferencedSource(runIn).source).toContain('See Article {% xref to="run-supply" /%} and Section {% xref to="run-orders" /%}.');
      expect((await createDocumentFromMarkdoc(runIn)).certificate.passed).toBe(true);
      // Inside bold and small capitals the field keeps the formatting; read through, the word may sit apart.
      expect(linked('**Section 2.01** and {% smallcaps %}Section 1.01{% /smallcaps %} and **Section** 1.02.')).toBe('**{% xref to="orders" /%}** and {% smallcaps %}{% xref to="terms" /%}{% /smallcaps %} and **Section** {% xref to="interp" number="bare" /%}.');

      // Each builds, and reads the typed text.
      for (const body of ['See Article II, section 2.01 and Section\u00A01.02.', 'Under Section 2.01(a) and Section 2.01(b)(ii).', '**Section 2.01** and {% smallcaps %}Section 1.01{% /smallcaps %} and **Section** 1.02.', 'Schedule 2.01 and Schedules 1.01 and 1.02; Sections 1.01, 1.02, and 2.01.']) {
        const created = await createDocumentFromMarkdoc(legal([body]));
        expect(created.certificate.passed).toBe(true);
        expect(created.readback.paragraphs.at(-1)).toBe((await createDocumentFromMarkdoc(legal([body]).replace('auto-xref: true\n', ''))).readback.paragraphs.at(-1));
        expect(referenceFields(await part(created.docx, 'word/document.xml')).length).toBeGreaterThan(0);
      }
    },
  );

  test.openspec('[SDX-MDOC-AUTOXREF-03] a reference that cannot be linked stays text and warns, and never fails the build')(
    'Scenario: a reference that cannot be linked stays text and warns, and never fails the build',
    async () => {
      const source = legal([
        'Section 9.01 and Article IX are not in this document, nor is the 9.02 of Sections 1.01 and 9.02.',
        '',
        'An escape: Section 2.*01* is split by formatting; {% literal %}Section 9.03{% /literal %} is literal.',
      ]);
      expect(warned(source)).toEqual([
        ['XREF_AUTO_UNRESOLVED', 17, 'Section 9.01'],
        ['XREF_AUTO_UNRESOLVED', 17, 'Article IX'],
        ['XREF_AUTO_UNRESOLVED', 17, 'Sections 1.01 and 9.02'],
        ['XREF_AUTO_UNLINKED', 19, 'Section 2.01'],
      ]);
      const created = await createDocumentFromMarkdoc(source);
      expect(created.certificate.passed).toBe(true);
      expect(created.lowering.autoCrossReferences.map((warning) => warning.code)).toEqual(['XREF_AUTO_UNRESOLVED', 'XREF_AUTO_UNRESOLVED', 'XREF_AUTO_UNRESOLVED', 'XREF_AUTO_UNLINKED']);
      expect(created.lowering.autoCrossReferences[0]!.message).toContain('"Section 9.01" stays plain text (auto-xref)');
      expect(referenceFields(await part(created.docx, 'word/document.xml')).map(([, shown]) => shown)).toEqual(['1.01']);

      // Places an xref cannot stand: a heading listed by the table of contents, a [bracketed] fill-in, an anchor's edge.
      const hostile = [
        '---',
        'heading-numbers: legal',
        'auto-xref: true',
        'fill-ins: brackets',
        '---',
        '# Agreement',
        '',
        '{% toc /%}',
        '',
        '## Definitions {% #defs %}',
        '',
        '### Terms of Section 1.02 {% #terms %}',
        '',
        '### Interpretation {% #interp %}',
        '',
        'A fill-in [Section 1.01] and {% ntd id="n1" %}the edge of Section 1.{% /ntd %}02 and Section 1.01, and {% ntd id="n2" %}Section{% /ntd %} 1.02.',
        '',
        '{% rationale for="n2" visibility="external-facing" %}Check.{% /rationale %}',
        '',
        '{% rationale for="n1" visibility="external-facing" %}Confirm Section 1.02.{% /rationale %}',
        '',
      ].join('\n');
      expect(warned(hostile)).toEqual([
        ['XREF_AUTO_UNLINKED', 12, 'Section 1.02'],
        ['XREF_AUTO_UNLINKED', 16, 'Section 1.01'],
        ['XREF_AUTO_UNLINKED', 16, 'Section 1.02'],
        ['XREF_AUTO_UNLINKED', 16, 'Section 1.02'],
      ]);
      expect(autoCrossReferencedSource(hostile).warnings.map((warning) => warning.message.split(': ').slice(1).join(': ').split(', but ')[1])).toEqual([
        'it sits in a heading listed by {% toc /%}, which cannot hold an {% xref %}.',
        'it sits in a [bracketed] fill-in (fill-ins: brackets), which cannot hold an {% xref %}.',
        'it crosses the edge of a {% ntd %} anchor; move the edge so the reference sits wholly inside or outside the anchor, then use an {% xref %}.',
        'it crosses the edge of a {% ntd %} anchor; move the edge so the reference sits wholly inside or outside the anchor, then use an {% xref %}.',
      ]);
      // A reference whose word sits inside an anchor and number outside crosses the edge too, though its number alone does not.
      expect(autoCrossReferencedSource(hostile).source).toContain('02 and {% xref to="terms" /%}, and {% ntd id="n2" %}Section{% /ntd %} 1.02.');
      const built = await createDocumentFromMarkdoc(hostile);
      expect(built.certificate.passed).toBe(true);
      // So does one whose clause suffix sits inside an anchor, though the field would end before the suffix.
      const suffix = legal(['See Section 1.01{% ntd id="n1" %}(a){% /ntd %}.', '', '{% rationale for="n1" visibility="external-facing" %}Check.{% /rationale %}']);
      expect(autoCrossReferenceEdits(suffix)).toEqual([]);
      expect(warned(suffix)).toEqual([['XREF_AUTO_UNLINKED', 17, 'Section 1.01(a)']]);

      // An HTML entity in a text node: what is typed verbatim around it is still found, character by character; a number an
      // entity gives or splits stays text.
      const nbsp = legal(['See Section&nbsp;1.01 and Section 1.02.']);
      expect(autoCrossReferencedSource(nbsp).source).toContain('See Section&nbsp;{% xref to="terms" number="bare" /%} and {% xref to="interp" /%}.');
      expect(warned(nbsp)).toEqual([]);
      // An entity is decoded as Markdoc decodes it, named ones included, so the text around it is still found.
      expect(linked('Buyer &amp; Seller agree that Section 1.02 applies; see &ngE; and Section 1.02; \\&amp; Section 1.02.')).toBe(
        'Buyer &amp; Seller agree that {% xref to="interp" /%} applies; see &ngE; and {% xref to="interp" /%}; \\&amp; {% xref to="interp" /%}.',
      );
      const roman = legal(['See Article &#73; &Iacute;. See Section 1.02 and Article &#73;&#73;.']);
      expect(autoCrossReferencedSource(roman).source).toContain('See Article &#73; &Iacute;. See {% xref to="interp" /%} and Article &#73;&#73;.');
      expect(warned(roman)).toEqual([['XREF_AUTO_UNLINKED', 17, 'Article I'], ['XREF_AUTO_UNLINKED', 17, 'Article II']]);
      const entity = legal(['See Section&nbsp;1.01 and Section 1.02, and Section 1.02 again; Section 1&#46;01 is split.']);
      expect(autoCrossReferencedSource(entity).source).toContain('See Section&nbsp;{% xref to="terms" number="bare" /%} and {% xref to="interp" /%}, and {% xref to="interp" /%} again; Section 1&#46;01 is split.');
      expect(warned(entity)).toEqual([['XREF_AUTO_UNLINKED', 17, 'Section 1.01']]);
      const entityBuild = await createDocumentFromMarkdoc(entity);
      expect(entityBuild.certificate.passed).toBe(true);
      expect(entityBuild.readback.paragraphs.at(-1)).toBe('See Section\u00A01.01 and Section 1.02, and Section 1.02 again; Section 1.01 is split.');
      // Each caller gets its own copy of the cached result.
      const first = autoCrossReferenceEdits(entity);
      first[0]!.start = -1;
      first.length = 0;
      expect(autoCrossReferenceEdits(entity)).toHaveLength(3);
      expect(autoCrossReferenceEdits(entity).every((edit) => edit.start > 0)).toBe(true);

      // A heading's own literal number is removed before the scan, so it is never linked.
      const literal = ['---', 'heading-numbers: legal', 'auto-xref: true', '---', '# Agreement', '', '## ARTICLE I — Definitions', '', '### Section 1.01 Terms.', '', 'See Section 1.01 and Article I.', ''].join('\n');
      expect(autoCrossReferencedSource(literal).source).toBe(resolveLiteralHeadingNumbers(literal).replace('See Section 1.01 and Article I.', 'See {% xref to="s-1-01" /%} and Article {% xref to="art-1" number="bare" /%}.'));

      // A value other than true or false is refused.
      await expect(createDocumentFromMarkdoc(legal(['Text.']).replace('auto-xref: true', 'auto-xref: yes'))).rejects.toMatchObject({ code: 'UNSUPPORTED_CREATION_FRONTMATTER' });
    },
  );

  test.openspec('[SDX-MDOC-AUTOXREF-04] references in footnotes and in note-to-draft anchors are linked')(
    'Scenario: references in footnotes and in note-to-draft anchors are linked',
    async () => {
      const source = legal([
        'Orders follow {% ntd id="n1" %}the terms of Section 1.01{% /ntd %}.{% fnref id="f1" /%}',
        '',
        '{% rationale for="n1" visibility="external-facing" %}Confirm the terms.{% /rationale %}',
        '',
        '{% footnote id="f1" %}See also Section 1.02 and Articles I and II.{% /footnote %}',
      ]);
      expect(autoCrossReferencedSource(source).source).toContain('{% ntd id="n1" %}the terms of {% xref to="terms" /%}{% /ntd %}');
      expect(autoCrossReferencedSource(source).source).toContain('{% footnote id="f1" %}See also {% xref to="interp" /%} and {% xref to="defs" number="bare" label="Articles" /%} and {% xref to="supply" number="bare" /%}.{% /footnote %}');
      for (const mode of ['comments', 'footnotes'] as const) {
        const created = await createDocumentFromMarkdoc(source, { notes: { mode } });
        expect(created.certificate.passed).toBe(true);
        expect(referenceFields(await part(created.docx, 'word/document.xml')).map(([, shown]) => shown)).toEqual(['Section 1.01']);
        expect(referenceFields(await part(created.docx, 'word/footnotes.xml')).map(([, shown]) => shown)).toEqual(['Section 1.02', 'I', 'II']);
      }
    },
  );

  test.openspec('[SDX-MDOC-AUTOXREF-05] without auto-xref nothing changes')(
    'Scenario: without auto-xref nothing changes',
    async () => {
      const without = SAMPLE.replace('auto-xref: true\n', '');
      expect(autoCrossReferencedSource(without)).toEqual({ source: without, warnings: [] });
      const off = SAMPLE.replace('auto-xref: true', 'auto-xref: false');
      expect(autoCrossReferencedSource(off)).toEqual({ source: off, warnings: [] });
      const plain = await createDocumentFromMarkdoc(without);
      expect((await createDocumentFromMarkdoc(off)).docx.equals(plain.docx)).toBe(true);
      expect(plain.lowering.autoCrossReferences).toEqual([]);
      // The key alone changes nothing when there is no reference to link.
      const noReferences = legal(['Plain text.']);
      expect(autoCrossReferencedSource(noReferences).source).toBe(noReferences);
      expect((await createDocumentFromMarkdoc(noReferences)).docx.equals((await createDocumentFromMarkdoc(noReferences.replace('auto-xref: true\n', ''))).docx)).toBe(true);
    },
  );

  test.openspec('[SDX-MDOC-AUTOXREF-13] an opt-in warning identifies a conservatively skipped list member')(
    'Scenario: an opt-in warning identifies a conservatively skipped list member',
    async () => {
      const source = [
        '---', 'heading-numbers: legal', 'auto-xref: true', '---', '',
        '# Sample Agreement', '', '## ARTICLE I — Terms', '',
        '### Section 1.01 Orders.', '', 'Orders apply.', '',
        '### Section 1.02 Returns.', '',
        'Under Section 1.01 or', '1.02, as the case may be.', '',
      ].join('\n');
      const supply = source.replace('— Terms', '— Supply');
      const external = source.replace(', as the case may be', ' of the Credit Agreement');
      const unmatched = source.replace('1.02, as', '1.03, as');
      const value = source.replace('1.02, as the case may be.', '1.02 percent.');
      const explicit = source.replace('1.02, as', '{% xref to="s-1-02" number="bare" /%}, as');
      expect(autoCrossReferenceEdits(source).map(({ text }) => text)).toEqual(['Section 1.01']);
      expect(autoCrossReferenceEdits(supply).map(({ text }) => text)).toEqual(['Section 1.01', '1.02']);
      expect(autoCrossReferenceEdits(external)).toEqual([]);
      expect(lowerCreationMarkdoc(source).bareReferences).toEqual([]);
      expect(autoCrossReferencedSource(source).warnings).toEqual([]);

      const directory = await mkdtemp(path.join(tmpdir(), 'auto-xref-'));
      directories.push(directory);
      const filename = path.join(directory, 'source.mdoc');
      await writeFile(filename, source);
      expect((await lintCreationSource(filename)).warnings).toBeUndefined();
      const suggestion = '{% xref to="s-1-02" number="bare" /%}';
      expect((await lintCreationSource(filename, { warnOnBareXref: true })).warnings).toEqual([{
        code: 'XREF_BARE_TEXT',
        line: 17,
        text: '1.02',
        targets: ['s-1-02'],
        suggestion,
        message: expect.stringContaining('surrounding text may name another document'),
      }]);
      await expect(lintCreationSource(filename, { failOnBareXref: true })).rejects.toMatchObject({ code: 'XREF_BARE_TEXT' });
      for (const control of [supply, unmatched, value, explicit]) {
        const lowering = lowerCreationMarkdoc(control, undefined, {}, { scanBareReferences: true });
        expect(lowering.bareReferences).toEqual([]);
        expect(lowering.autoCrossReferences).toEqual([]);
      }
      const externalLowering = lowerCreationMarkdoc(external, undefined, {}, { scanBareReferences: true });
      expect(externalLowering.bareReferences.map(({ text }) => text)).toEqual(['Section 1.01']);
      expect(externalLowering.autoCrossReferences).toEqual([]);
      const styled = { crossReference: { styleAutoLabel: true } };
      expect(lowerCreationMarkdoc(source, styled, {}, { scanBareReferences: true }).bareReferences)
        .toEqual(lowerCreationMarkdoc(source, undefined, {}, { scanBareReferences: true }).bareReferences);
      expect(autoCrossReferenceEdits(external, styled)).toEqual([]);

      const body = (text: string) => source.replace('Under Section 1.01 or\n1.02, as the case may be.', text);
      const scan = (text: string) => lowerCreationMarkdoc(text, undefined, {}, { scanBareReferences: true });
      for (const join of ['or', 'and']) {
        const clause = body(`Under Section 1.01(a) ${join} 1.02(b)(ii), as the case may be.`);
        const original = scan(clause);
        const clauseSuggestion = '{% xref to="s-1-02" number="bare" suffix="(b)(ii)" /%}';
        expect(autoCrossReferenceEdits(clause).map(({ text }) => text)).toEqual(['Section 1.01(a)']);
        expect(original.bareReferences).toMatchObject([{
          text: '1.02(b)(ii)', line: 16, suggestion: clauseSuggestion, targets: ['s-1-02'],
        }]);
        const remediated = scan(clause.replace('1.02(b)(ii)', clauseSuggestion));
        expect(remediated.bareReferences).toEqual([]);
        expect(remediated.projection).toEqual(original.projection);
      }

      for (const [number, trailing] of [
        ['1.*02*', ''],
        ['1&#46;02', ''],
        ['1.02*(b)*', ''],
        ['{% ntd id="n1" %}1.{% /ntd %}02', '\n\n{% rationale for="n1" visibility="external-facing" %}Check.{% /rationale %}'],
      ]) {
        const split = body(`Under Section 1.01 or ${number}, as the case may be.${trailing}`);
        expect(autoCrossReferenceEdits(split).map(({ text }) => text)).toEqual(['Section 1.01']);
        expect(scan(split).bareReferences).toEqual([]);
      }
      const standalone = body('Under Section 1.01 or\n1.02');
      expect(autoCrossReferenceEdits(standalone).map(({ text }) => text)).toEqual(['Section 1.01']);
      expect(scan(standalone).bareReferences).toEqual([]);
      for (const text of [
        'Under Section 1.01 or\n1.02\u00A0',
        '> Under Section 1.01 or\n> 1.02',
        '> Under Section 1.01 or\n>1.02\n> hereof.',
        '  > Under Section 1.01 or\n  >   1.02\u2003',
        '- Under Section 1.01 or\n  1.02',
        '1. Under Section 1.01 or\n   1.02',
      ]) {
        const container = body(text);
        expect(autoCrossReferenceEdits(container).map(({ text }) => text)).toEqual(['Section 1.01']);
        expect(scan(container).bareReferences, text).toEqual([]);
      }
      for (const text of [
        '> Under Section 1.01 or\n> 1.02, as the case may be.',
        '> Under Section 1.01 or\n> **1.02**',
        '- Under Section 1.01 or\n  1.02, as the case may be.',
      ]) {
        const original = scan(body(text));
        expect(original.bareReferences).toMatchObject([{ text: '1.02', line: 17, suggestion }]);
        const remediated = scan(body(text.replace('1.02', suggestion)));
        expect(remediated.bareReferences).toEqual([]);
        expect(remediated.projection).toEqual(original.projection);
      }

      const multiple = body('Under Section 1.01,\n1.02 or\n1.03, as the case may be.\n\n### Section 1.03 Notices.\n\nNotices apply.');
      const locations = (text: string) => scan(text).bareReferences.map(({ text, line }) => [text, line]);
      expect(lowerCreationMarkdoc(multiple).bareReferences).toEqual([]);
      expect(locations(multiple)).toEqual([['1.02', 17], ['1.03', 18]]);
      scan(multiple).bareReferences[0]!.targets.pop();
      expect(scan(multiple).bareReferences[0]!.targets).toEqual(['s-1-02']);
      expect(lowerCreationMarkdoc(multiple).bareReferences).toEqual([]);
      expect(locations(multiple)).toEqual([['1.02', 17], ['1.03', 18]]);
      const repeated = multiple + '\nThe fallback multiplier is 1.03.';
      expect(locations(repeated)).toEqual([]);
      expect(autoCrossReferenceEdits(repeated).map(({ text }) => text)).toEqual(['Section 1.01']);
    },
  );

  test.openspec('[SDX-MDOC-AUTOXREF-06] a reference auto-xref linked is not reported by the bare-reference scan')(
    'Scenario: a reference auto-xref linked is not reported by the bare-reference scan',
    async () => {
      const source = legal(['See Section 2.01 and Section 9.01.']);
      const lowering = lowerCreationMarkdoc(source, undefined, {}, { scanBareReferences: true });
      expect(lowering.bareReferences.map((warning) => warning.text)).toEqual(['Section 9.01']);
      expect(lowering.autoCrossReferences.map((warning) => [warning.code, warning.text])).toEqual([['XREF_AUTO_UNRESOLVED', 'Section 9.01']]);
      // Without the key, the scan reports both, as before.
      expect(lowerCreationMarkdoc(source.replace('auto-xref: true\n', ''), undefined, {}, { scanBareReferences: true }).bareReferences.map((warning) => warning.text)).toEqual(['Section 2.01', 'Section 9.01']);

      // validate --create (the lint) reports the auto-xref warnings too.
      const directory = await mkdtemp(path.join(tmpdir(), 'auto-xref-'));
      directories.push(directory);
      await writeFile(path.join(directory, 'source.mdoc'), source);
      const lint = await lintCreationSource(path.join(directory, 'source.mdoc'));
      expect(lint.frontmatter.autoXref).toBe(true);
      expect(lint.warnings?.map((warning) => warning.code)).toEqual(['XREF_AUTO_UNRESOLVED']);
      expect(creationGrammarHelp().find((line) => line.trimStart().startsWith('auto-xref '))).toMatch(/^ {2}auto-xref +true \| false \(default false\)/u);
    },
  );

  test.openspec('[SDX-MDOC-AUTOXREF-07] pull keeps the typed references and the key')(
    'Scenario: pull keeps the typed references and the key',
    async () => {
      const base = await createDocumentFromMarkdoc(SAMPLE);
      expect(await pullCreationEdits({ source: SAMPLE, base, edited: base.docx })).toMatchObject({ complete: true, diagnostics: [], changes: [] });
      const edited = await withDocument(base.docx, (document) => {
        const text = Array.from(document.getElementsByTagNameNS(W, 't')).find((node) => (node.textContent ?? '').startsWith('The Buyer may place'))!;
        text.textContent = text.textContent!.replace('The Buyer may place', 'The Buyer may at any time place');
      });
      const pulled = await pullCreationEdits({ source: SAMPLE, base, edited });
      expect(pulled.diagnostics).toEqual([]);
      expect(pulled.complete).toBe(true);
      // As for any source with literal heading numbers (#1798), the headings are written without them; the references stay typed.
      expect(pulled.pulledSource).toBe(resolveLiteralHeadingNumbers(SAMPLE).replace('The Buyer may place', 'The Buyer may at any time place'));
      expect(pulled.pulledSource).toContain('auto-xref: true');
      const rebuilt = await createDocumentFromMarkdoc(pulled.pulledSource!);
      expect(rebuilt.certificate.passed).toBe(true);
      expect(referenceFields(await part(rebuilt.docx, 'word/document.xml')).length).toBe(8);
    },
  );
});

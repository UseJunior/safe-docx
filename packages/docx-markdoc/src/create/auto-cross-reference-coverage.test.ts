import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { afterEach, describe, expect } from 'vitest';
import { parseXml, serializeXml } from '@usejunior/docx-core';
import { testAllure } from '../../../docx-core/src/testing/allure-test.js';
import { creationGrammarHelp } from '../cli-help.js';
import { lintCreationSource, runCreateCommand } from './cli-create.js';
import { createDocumentFromMarkdoc, crossReferenceStyleCheck } from './create.js';
import { autoCrossReferencedSource } from './lower.js';
import { projectSourceText } from './oracle.js';
import { resolveCreationProfile } from './profile.js';
import { pullCreationEdits } from './pull.js';
import { readCreatedDocx } from './readback.js';

const TEST_FEATURE = 'update-created-auto-cross-references';
const test = testAllure
  .epic('DOCX Markdoc')
  .withLabels({
    feature: TEST_FEATURE,
    story: 'Issue 1824 auto-xref links lists after a singular word, self-references, parenthetical references and comma clauses',
    severity: 'normal',
  })
  .conformance({ spec: 'ECMA-376', edition: 5, part: 1, section: '17.16.5.51' });

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const PROFILE = { crossReference: {} };

/** A legal-numbered source with literal heading numbers and `auto-xref: true`, `body` under Section 3.02. */
function agreement(body: string[], autoXref = true): string {
  return [
    '---',
    'heading-numbers: legal',
    ...(autoXref ? ['auto-xref: true'] : []),
    '---',
    '# Sample Agreement',
    '',
    '## ARTICLE I — Definitions',
    '',
    '### Section 1.01 Terms.',
    '',
    '## ARTICLE II — Supply',
    '',
    '### Section 2.01 Orders.',
    '',
    '### Section 2.02 Returns.',
    '',
    '## ARTICLE III — Miscellaneous',
    '',
    '### Section 3.01 Survival.',
    '',
    '### Section 3.02 Further Assurances.',
    '',
    ...body,
    '',
  ].join('\n');
}

/** The last paragraph of `body` as auto-xref rewrites it. */
function linked(body: string): string {
  return autoCrossReferencedSource(agreement([body])).source.trimEnd().split('\n').at(-1)!;
}

/** Each REF field of document.xml as `[bookmark, cached result]`, read through the DOM. */
async function referenceFields(docx: Buffer): Promise<Array<[string, string]>> {
  const xml = await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string');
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
        if (instruction.trim().startsWith('REF ')) fields.push([instruction.trim().split(/\s+/u)[1]!, result]);
        instruction = undefined;
        inResult = false;
      }
    } else if (node.localName === 'instrText' && instruction !== undefined && !inResult) instruction += node.textContent ?? '';
    else if (node.localName === 't' && inResult) result += node.textContent ?? '';
  }
  return fields;
}

/** `docx` with document.xml changed through the DOM. */
async function withDocument(docx: Buffer, change: (document: Document) => void): Promise<Buffer> {
  const zip = await JSZip.loadAsync(docx);
  const document = parseXml(await zip.file('word/document.xml')!.async('string'));
  change(document);
  zip.file('word/document.xml', serializeXml(document));
  return zip.generateAsync({ type: 'nodebuffer' });
}

const childrenNamed = (parent: Element | undefined, name: string): Element[] => (parent ? Array.from(parent.childNodes).filter((node): node is Element => node.nodeType === 1 && (node as Element).localName === name) : []);

/** The runs whose only text is `text`. */
function runsWithText(document: Document, text: string): Element[] {
  return Array.from(document.getElementsByTagNameNS(W, 't')).filter((node) => node.textContent === text).map((node) => node.parentNode as Element);
}

const runStyle = (run: Element): string | null => childrenNamed(childrenNamed(run, 'rPr')[0], 'rStyle')[0]?.getAttributeNS(W, 'val') ?? null;

/**
 * The source built with and without `auto-xref`: every check passes, every paragraph reads the same, the build without
 * the key holds no REF field, and the PDF word check expects the same words.
 */
async function buildsAsTyped(source: string, options: { profile?: unknown } = {}): Promise<Awaited<ReturnType<typeof createDocumentFromMarkdoc>>> {
  const created = await createDocumentFromMarkdoc(source, options);
  expect(created.certificate.passed).toBe(true);
  const plainSource = source.replace('auto-xref: true\n', '');
  const plain = await createDocumentFromMarkdoc(plainSource, options);
  expect(plain.certificate.passed).toBe(true);
  expect(created.readback.paragraphs).toEqual(plain.readback.paragraphs);
  expect(await referenceFields(plain.docx)).toEqual([]);
  const words = (text: string) => projectSourceText(text, { reader: 'libreoffice', ...(options.profile ? { profile: options.profile } : {}) }).body.map((entry) => entry.text);
  expect(words(source)).toEqual(words(plainSource));
  return created;
}

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe('Traceability: auto-xref links the references #1824 found left as text', () => {
  test.openspec('[SDX-MDOC-AUTOXREF-08] a list after a singular word links every number of the first number form')(
    'Scenario: a list after a singular word links every number of the first number form',
    async () => {
      expect(linked('Under Section 2.01 or 2.02; as set out in Section 2.01(a)(i), 2.01(a)(ii) or 2.02(a)(i); Article II or III; section 2.01 or 3.01; Section 2.01(a) and 2.02(b); Article II and III.')).toBe(
        'Under {% xref to="s-2-01" /%} or {% xref to="s-2-02" number="bare" /%}; as set out in {% xref to="s-2-01" suffix="(a)(i)" /%}, {% xref to="s-2-01" number="bare" suffix="(a)(ii)" /%} or {% xref to="s-2-02" number="bare" suffix="(a)(i)" /%}; {% xref to="art-2" number="bare" label="Article" /%} or {% xref to="art-3" number="bare" /%}; {% xref to="s-2-01" number="bare" label="section" /%} or {% xref to="s-3-01" number="bare" /%}; {% xref to="s-2-01" suffix="(a)" /%} and {% xref to="s-2-02" number="bare" suffix="(b)" /%}; {% xref to="art-2" number="bare" label="Article" /%} and {% xref to="art-3" number="bare" /%}.',
      );
      // The range and another-document rules read the whole list; a member of another form (an undotted count, a code
      // section) ends what is linked, as after a plural word.
      const kept = 'Section 2.01 or 2.02 of the Credit Agreement; Section 2.01 and 2.02, both of the Credit Agreement; Section 2.01 to 2.02 apply; Article II or III of the Credit Agreement.';
      expect(linked(kept)).toBe(kept);
      expect(linked('Section 2.01, 2.02 to 3.01 apply; Section 2.01 or 2 other parties; Section 2.01 or 409A; Article II or 2.01.')).toBe(
        '{% xref to="s-2-01" /%}, 2.02 to 3.01 apply; {% xref to="s-2-01" /%} or 2 other parties; {% xref to="s-2-01" /%} or 409A; Article {% xref to="art-2" number="bare" /%} or 2.01.',
      );
      // In a paragraph that names a document (not after "this"), a singular word's list is read as before: only its first
      // number is linked, since the document may be the list's.
      expect(linked('Under the Credit Agreement, Section 2.01 or 2.02 applies.')).toBe('Under the Credit Agreement, {% xref to="s-2-01" /%} or 2.02 applies.');
      expect(linked('Prepayment is made under either Section 2.01 or 2.02, as applicable, of the Credit Agreement.')).toBe(
        'Prepayment is made under either {% xref to="s-2-01" /%} or 2.02, as applicable, of the Credit Agreement.',
      );
      expect(linked('Under Exhibit A, Section 2.01 or 2.02 applies; under Schedule 4, Section 2.01 or 2.02 applies.')).toBe('Under Exhibit A, {% xref to="s-2-01" /%} or 2.02 applies; under Schedule 4, {% xref to="s-2-01" /%} or 2.02 applies.');
      for (const lead of ['The following provisions of the purchase order continue after cancellation.', 'The following provisions of the data processing addendum survive termination.', 'The following provisions of the master confirmation survive early termination.', 'The terms of such instrument continue.', 'The following provisions of Seller\u2019s standard terms and conditions survive termination.', "The terms of Buyer's purchase order apply.", 'The following provisions of the parties\u2019 standard terms and conditions survive termination.', 'The provisions of both parties\u2019 jointly issued standard terms identified below survive Closing.']) {
        const ordered = autoCrossReferencedSource(agreement([lead, '', 'Section 2.01 or 2.02 applies.'])).source;
        expect(ordered).toContain('\n\n{% xref to="s-2-01" /%} or 2.02 applies.');
      }
      expect(linked('Under Section 2.01 or 2.02, each statement of work and side letter is amended.')).toBe('Under {% xref to="s-2-01" /%} or 2.02, each statement of work and side letter is amended.');
      expect(linked('Under the Disclosure Schedule, Section 2.01 or 2.02 applies; under the Privacy Notice, Section 2.01 or 2.02 applies.')).toBe(
        'Under the Disclosure Schedule, {% xref to="s-2-01" /%} or 2.02 applies; under the Privacy Notice, {% xref to="s-2-01" /%} or 2.02 applies.',
      );
      // A heading that names a document, or one above it, sets the document of the blocks under it.
      const headed = autoCrossReferencedSource(agreement(['### Section 3.03 Provisions of the Credit Agreement.', '', '- Section 2.01 or 2.02 applies.', '', 'Section 2.01 or 2.02 applies here too.', '', '### Section 3.04 Delivery.', '', 'Section 2.01 or 2.02 applies.'])).source;
      expect(headed).toContain('- {% xref to="s-2-01" /%} or 2.02 applies.\n\n{% xref to="s-2-01" /%} or 2.02 applies here too.');
      expect(headed).toContain('{% #s-3-04 %}\n\n{% xref to="s-2-01" /%} or {% xref to="s-2-02" number="bare" /%} applies.');
      expect(linked('Under Section 2.01 or 2.02 of this Agreement, the Parties shall execute such further documents.')).toBe(
        'Under {% xref to="s-2-01" /%} or {% xref to="s-2-02" number="bare" /%} of this Agreement, the Parties shall execute such further documents.',
      );
      // "and" before a bare decimal after a singular word may join two clauses or two operands: the decimal stays text.
      expect(linked('The minimum is set under Section 2.01 and 2.02 is the maximum; the greater of the factor under Section 2.01 and 2.02.')).toBe(
        'The minimum is set under {% xref to="s-2-01" /%} and 2.02 is the maximum; the greater of the factor under {% xref to="s-2-01" /%} and 2.02.',
      );
      // A number with a unit after it is a quantity, not a Section.
      expect(linked('Under Section 2.01 or 2.02 percent is withheld; Section 2.01 or 2.02% apply; Section 2.01 or 2.02 million shares; Section 2.01 or 2.02 bps are added.')).toBe(
        'Under {% xref to="s-2-01" /%} or 2.02 percent is withheld; {% xref to="s-2-01" /%} or 2.02% apply; {% xref to="s-2-01" /%} or 2.02 million shares; {% xref to="s-2-01" /%} or 2.02 bps are added.',
      );
      // A member is linked only before punctuation, the end of the text or a word known to follow a citation: an
      // unknown word after it ("kg") or one after a line break may make it a quantity, and so may a number after a
      // colon; after an auxiliary ("shall") it may be the subject of a clause, and a comma counts only before a number
      // or a connective ("as", "except", "and"). A comma alone does not make a list.
      expect(linked('Under Section 2.01 or 2.02 kg of resin; Section 2.01 or 2.02 applies; Section 2.01 or 2.02 except as set out below; Section 2.01 or 2.02, if no multiplier is specified; Section 2.01 or 2.02, as a fixed fallback; Section 2.01 or 2.02 applies as the default multiplier; Section 2.01 or 2.02 applies by default; Section 2.01 or 2.02 applies to the Buyer; Section 2.01 or 2.02, as applicable; Section 2.01 or 2.02 shall apply as the default; Section 2.01 or 2.02:1 as the ratio; Section 2.01 or 2.02: the rest; Section 2.01 or 2.02 : 1 as the ratio; Section 2.01, 2.02 is the rate; Section 2.01, 2.02 or 3.01 applies; Section 2.01, or 2.02 shall apply; Section 2.01, 2.02, or 3.01 applies.')).toBe(
        'Under {% xref to="s-2-01" /%} or 2.02 kg of resin; {% xref to="s-2-01" /%} or {% xref to="s-2-02" number="bare" /%} applies; {% xref to="s-2-01" /%} or {% xref to="s-2-02" number="bare" /%} except as set out below; {% xref to="s-2-01" /%} or 2.02, if no multiplier is specified; {% xref to="s-2-01" /%} or 2.02, as a fixed fallback; {% xref to="s-2-01" /%} or 2.02 applies as the default multiplier; {% xref to="s-2-01" /%} or 2.02 applies by default; {% xref to="s-2-01" /%} or 2.02 applies to the Buyer; {% xref to="s-2-01" /%} or {% xref to="s-2-02" number="bare" /%}, as applicable; {% xref to="s-2-01" /%} or 2.02 shall apply as the default; {% xref to="s-2-01" /%} or 2.02:1 as the ratio; {% xref to="s-2-01" /%} or {% xref to="s-2-02" number="bare" /%}: the rest; {% xref to="s-2-01" /%} or 2.02 : 1 as the ratio; {% xref to="s-2-01" /%}, 2.02 is the rate; {% xref to="s-2-01" /%}, {% xref to="s-2-02" number="bare" /%} or {% xref to="s-3-01" number="bare" /%} applies; {% xref to="s-2-01" /%}, or 2.02 shall apply; {% xref to="s-2-01" /%}, {% xref to="s-2-02" number="bare" /%}, or {% xref to="s-3-01" number="bare" /%} applies.',
      );
      expect(autoCrossReferencedSource(agreement(['Under Section 2.01 or 2.02  \n bps are added.'])).source).toContain('Under {% xref to="s-2-01" /%} or 2.02  \n bps are added.');
      expect(autoCrossReferencedSource(agreement(['Under Section 2.01 or 2.02 :  \n1 is the ratio.'])).source).toContain('Under {% xref to="s-2-01" /%} or 2.02 :  \n1 is the ratio.');
      expect(linked('The rate is as set out in Section 2.01 or 2.02 or 2.03 percent, as elected.')).toBe('The rate is as set out in {% xref to="s-2-01" /%} or 2.02 or 2.03 percent, as elected.');
      // A member whose figure also stands in its text outside every citation may be a value there too.
      expect(linked('Use the multiplier in Section 2.01 or 2.02, subject to the cap. If none is specified, use 2.02.')).toBe('Use the multiplier in {% xref to="s-2-01" /%} or 2.02, subject to the cap. If none is specified, use 2.02.');
      // ... anywhere in the document.
      const elsewhere = autoCrossReferencedSource(agreement(['The fixed fallback multiplier is 2.02.', '', 'Use the multiplier specified under Section 2.01 or 2.02, subject to the cap below.'])).source;
      expect(elsewhere).toContain('Use the multiplier specified under {% xref to="s-2-01" /%} or 2.02, subject to the cap below.');
      // ... in a literal tag, which the scan sets aside.
      const setAside = autoCrossReferencedSource(agreement(['Use the multiplier specified in Section 2.01 or 2.02, subject to the cap below.', '', 'The fixed fallback multiplier is {% literal %}2.02{% /literal %}.'])).source;
      expect(setAside).toContain('Use the multiplier specified in {% xref to="s-2-01" /%} or 2.02, subject to the cap below.');
      // A connective before a word of comparison places the number before it on a scale.
      expect(linked('Use the conversion factor specified in Section 2.01 or 2.02 or higher, as elected; Section 2.01 or 2.02 and above apply; Section 2.01 or 2.02, or any greater multiplier, applies; Section 2.01 or 2.02 or later applies.')).toBe(
        'Use the conversion factor specified in {% xref to="s-2-01" /%} or 2.02 or higher, as elected; {% xref to="s-2-01" /%} or 2.02 and above apply; {% xref to="s-2-01" /%} or 2.02, or any greater multiplier, applies; {% xref to="s-2-01" /%} or 2.02 or later applies.',
      );
      expect(linked('The fallback multiplier is the factor prescribed by Section 2.01 or 2.02, or, if lower, the applicable cap; Section 2.01 or 2.02 or if higher the cap applies.')).toBe(
        'The fallback multiplier is the factor prescribed by {% xref to="s-2-01" /%} or 2.02, or, if lower, the applicable cap; {% xref to="s-2-01" /%} or 2.02 or if higher the cap applies.',
      );
      expect(linked('Section 2.01 or 2.02 or 3.01 applies; Section 2.01 or 2.02 or Article III applies.')).toBe('{% xref to="s-2-01" /%} or {% xref to="s-2-02" number="bare" /%} or {% xref to="s-3-01" number="bare" /%} applies; {% xref to="s-2-01" /%} or {% xref to="s-2-02" number="bare" /%} or Article {% xref to="art-3" number="bare" /%} applies.');
      expect(linked('Under Seller\u2019s standard terms and conditions, Section 2.01 or 2.02 applies.')).toBe('Under Seller\u2019s standard terms and conditions, {% xref to="s-2-01" /%} or 2.02 applies.');
      expect(linked('Subject to Seller\u2019s standard terms, Section 2.01 or 2.02 applies; subject to the cap, Section 2.01 or 2.02 applies.')).toBe('Subject to Seller\u2019s standard terms, {% xref to="s-2-01" /%} or 2.02 applies; subject to the cap, {% xref to="s-2-01" /%} or 2.02 applies.');
      expect(linked('Subject to the cap, Section 2.01 or 2.02 applies.')).toBe('Subject to the cap, {% xref to="s-2-01" /%} or {% xref to="s-2-02" number="bare" /%} applies.');
      // A title that gives the source of what follows names it for the whole document; a plain title does not.
      const sourced = autoCrossReferencedSource(agreement(['Section 2.01 or 2.02 applies.']).replace('# Sample Agreement', '# Survival under the Credit Agreement')).source;
      expect(sourced).toContain('\n{% xref to="s-2-01" /%} or 2.02 applies.');
      for (const heading of ['# Amendment to Credit Agreement', '# First Supplement to the Indenture', '# Credit Agreement \u2014 Amendment No. 1', '# Amendment No. 1: Credit Agreement', '# Credit Agreement, Amendment No. 1', '# Credit Agreement (First Amendment)']) {
        const amending = autoCrossReferencedSource(agreement(['Section 2.01 or 2.02, as applicable, is hereby deleted and replaced in its entirety.']).replace('# Sample Agreement', heading)).source;
        expect(amending).toContain('\n{% xref to="s-2-01" /%} or 2.02, as applicable, is hereby deleted');
      }
      for (const heading of ['# Credit Agreement', '# Agreement and Plan of Merger', '# Deed of Trust', '# Amended and Restated Credit Agreement', '# Consent and Waiver', '# Waiver Agreement', '# Contract for Deed']) {
        const plain = autoCrossReferencedSource(agreement(['Section 2.01 or 2.02 applies.']).replace('# Sample Agreement', heading)).source;
        expect(plain).toContain('\n{% xref to="s-2-01" /%} or {% xref to="s-2-02" number="bare" /%} applies.');
      }
      // A unit after closing punctuation applies to the group, the member included.
      expect(linked('Interest shall accrue at (the rate specified in Section 2.01 or 2.02)% per annum; (Section 2.01 or 2.02) percent; (see Section 2.01 or 2.02) per annum; (see Section 2.01 or 2.02), as applicable.')).toBe(
        'Interest shall accrue at (the rate specified in {% xref to="s-2-01" /%} or 2.02)% per annum; ({% xref to="s-2-01" /%} or 2.02) percent; (see {% xref to="s-2-01" /%} or 2.02) per annum; (see {% xref to="s-2-01" /%} or {% xref to="s-2-02" number="bare" /%}), as applicable.',
      );
      expect(linked('See Section 2.01 or 2.02. $50 is due on delivery.')).toBe(
        'See {% xref to="s-2-01" /%} or {% xref to="s-2-02" number="bare" /%}. $50 is due on delivery.',
      );
      expect(linked('See Section 2.01 or 2.02. 30 days remain.')).toBe(
        'See {% xref to="s-2-01" /%} or {% xref to="s-2-02" number="bare" /%}. 30 days remain.',
      );
      expect(linked('Use (the rate specified in Section 2.01 or 2.02) percentage points above the benchmark.')).toBe(
        'Use (the rate specified in {% xref to="s-2-01" /%} or 2.02) percentage points above the benchmark.',
      );
      expect(linked('Per Seller’s standard terms, Section 2.01 or 2.02, as applicable, governs.')).toBe(
        'Per Seller’s standard terms, {% xref to="s-2-01" /%} or 2.02, as applicable, governs.',
      );
      expect(linked('Per Seller’s standard purchasing terms, Section 2.01 or 2.02, as applicable, governs.')).toBe(
        'Per Seller’s standard purchasing terms, {% xref to="s-2-01" /%} or 2.02, as applicable, governs.',
      );
      expect(linked('At closing, per Buyer’s election, Section 2.01 or 2.02 of this Agreement applies.')).toBe(
        'At closing, per Buyer’s election, {% xref to="s-2-01" /%} or {% xref to="s-2-02" number="bare" /%} of this Agreement applies.',
      );
      const introduced = autoCrossReferencedSource(agreement(['The following provisions apply under the third amendment:', '', '- Section 2.01 or 2.02.'])).source;
      expect(introduced).toContain('- {% xref to="s-2-01" /%} or 2.02.');
      // "above" and "below" follow a member only before punctuation, the end of the text or a connective.
      expect(linked('Use the adjustment factor specified in Section 2.01 or 2.02 above the baseline factor, whichever is lower; Section 2.01 or 2.02 above applies; Section 2.01 or 2.02 above, as applicable; Section 2.01 or 2.02 below and Section 3.01 apply.')).toBe(
        'Use the adjustment factor specified in {% xref to="s-2-01" /%} or 2.02 above the baseline factor, whichever is lower; {% xref to="s-2-01" /%} or 2.02 above applies; {% xref to="s-2-01" /%} or {% xref to="s-2-02" number="bare" /%} above, as applicable; {% xref to="s-2-01" /%} or {% xref to="s-2-02" number="bare" /%} below and {% xref to="s-3-01" /%} apply.',
      );
      // ... and so does an alternative value.
      expect(autoCrossReferencedSource(agreement(['Use the multiplier specified in Section 2.01 or 2.02 or {% literal %}such other numerical value{% /literal %} as the parties may agree.'])).source).toContain('Use the multiplier specified in {% xref to="s-2-01" /%} or 2.02 or {% literal %}such other numerical value{% /literal %} as the parties may agree.');
      // The provisions of this Agreement, a Section or the Parties name no other document.
      expect(linked('The provisions of this Agreement, the terms of Section 1.01 and the terms of the Parties survive as set out in Section 2.01 or 2.02.')).toBe('The provisions of this Agreement, the terms of {% xref to="s-1-01" /%} and the terms of the Parties survive as set out in {% xref to="s-2-01" /%} or {% xref to="s-2-02" number="bare" /%}.');
      expect(linked('Use the multiplier specified in Section 2.01 or 2.02 or such other numerical value as the parties may agree; Section 2.01 or 2.02 or any amount applies; Section 2.01 or 2.02 or another applies.')).toBe(
        'Use the multiplier specified in {% xref to="s-2-01" /%} or 2.02 or such other numerical value as the parties may agree; {% xref to="s-2-01" /%} or 2.02 or any amount applies; {% xref to="s-2-01" /%} or 2.02 or another applies.',
      );
      // A citation's parenthetical is prose for this check, and a figure of one dot is compared by value.
      expect(linked('Use the multiplier in Section 2.01 or 2.02, subject to Section 1.01 (which permits a fixed 2.02 only if none is specified).')).toBe('Use the multiplier in {% xref to="s-2-01" /%} or 2.02, subject to {% xref to="s-1-01" /%} (which permits a fixed 2.02 only if none is specified).');
      expect(linked('Use the multiplier in Section 2.01 or 2.02, subject to the cap. If none is specified, use 2.020.')).toBe('Use the multiplier in {% xref to="s-2-01" /%} or 2.02, subject to the cap. If none is specified, use 2.020.');
      // A number a citation reads is not a value, linked or not.
      expect(linked('Section 2.01 or 2.02 applies; Section 2.01 or 2.02 (other than Section 2.02(a)) applies.')).toBe('{% xref to="s-2-01" /%} or {% xref to="s-2-02" number="bare" /%} applies; {% xref to="s-2-01" /%} or 2.02 (other than {% xref to="s-2-02" suffix="(a)" /%}) applies.');
      expect(linked('The rate is that prescribed by Section 2.01 or 2.02, 3, or 4 percent, as elected.')).toBe('The rate is that prescribed by {% xref to="s-2-01" /%} or 2.02, 3, or 4 percent, as elected.');
      expect(linked('The rate is as set out in Section 2.01 or 2.02 or 3 percent; Section 2.01 or 2.02 or 3% applies.')).toBe('The rate is as set out in {% xref to="s-2-01" /%} or 2.02 or 3 percent; {% xref to="s-2-01" /%} or 2.02 or 3% applies.');
      expect(linked('Article II (including Section 1.01)\u202Fthereof survives; Section 2.01 or 2.02\u202Fof those apply.')).toBe('Article II (including Section 1.01)\u202Fthereof survives; Section 2.01 or 2.02\u202Fof those apply.');
      expect(linked('Under the trust deed, Article II (including Section 1.01) survives repayment.')).toBe('Under the trust deed, Article {% xref to="art-2" number="bare" /%} (including Section 1.01) survives repayment.');
      expect(linked('The ratio is that prescribed by Section 2.01 or 2.02 :\u202F1, whichever is higher.')).toBe('The ratio is that prescribed by {% xref to="s-2-01" /%} or 2.02 :\u202F1, whichever is higher.');
      const created = await buildsAsTyped(agreement(['Under Section 2.01 or 2.02; as set out in Section 2.01(a)(i), 2.01(a)(ii) or 2.02(a)(i); Article II or III.']));
      expect(await referenceFields(created.docx)).toEqual([['s_2_01', 'Section 2.01'], ['s_2_02', '2.02'], ['s_2_01', 'Section 2.01'], ['s_2_01', '2.01'], ['s_2_02', '2.02'], ['art_2', 'II'], ['art_3', 'III']]);
    },
  );

  test.openspec('[SDX-MDOC-AUTOXREF-09] a body reference to the Section or Article it sits in is linked')(
    'Scenario: a body reference to the Section or Article it sits in is linked',
    async () => {
      const source = agreement(['The provisions of this Section 3.02 survive Closing, as do this Article III and Section 3.02(a).', '', 'Under this Section 3.02, each of the Parties shall execute such further documents.']);
      const linkedSource = autoCrossReferencedSource(source).source;
      expect(linkedSource).toContain('The provisions of this {% xref to="s-3-02" /%} survive Closing, as do this Article {% xref to="art-3" number="bare" /%} and {% xref to="s-3-02" suffix="(a)" /%}.');
      expect(linkedSource).toContain('Under this {% xref to="s-3-02" /%}, each of the Parties shall execute such further documents.');
      // The heading's own literal number is its label, never a field: it is removed, the heading keeps its id.
      expect(linkedSource).toContain('\n### Further Assurances. {% #s-3-02 %}\n');
      expect(autoCrossReferencedSource(source).warnings).toEqual([]);
      const created = await buildsAsTyped(source);
      expect((await referenceFields(created.docx)).map(([bookmark]) => bookmark)).toEqual(['s_3_02', 'art_3', 's_3_02', 's_3_02']);
    },
  );

  test.openspec('[SDX-MDOC-AUTOXREF-10] references in a parenthetical after a reference are linked by their own rules')(
    'Scenario: references in a parenthetical after a reference are linked by their own rules',
    async () => {
      expect(linked('Article II (other than Section 2.01, to the extent Sections 2.02 and 3.01 apply) applies.')).toBe(
        'Article {% xref to="art-2" number="bare" /%} (other than {% xref to="s-2-01" /%}, to the extent {% xref to="s-2-02" number="bare" label="Sections" /%} and {% xref to="s-3-01" number="bare" /%} apply) applies.',
      );
      expect(linked('Sections 2.01(a) and 2.02(a) (other than Section 2.01(a)(i), as limited in Section 3.01(c)) apply.')).toBe(
        '{% xref to="s-2-01" number="bare" label="Sections" suffix="(a)" /%} and {% xref to="s-2-02" number="bare" suffix="(a)" /%} (other than {% xref to="s-2-01" suffix="(a)(i)" /%}, as limited in {% xref to="s-3-01" suffix="(c)" /%}) apply.',
      );
      // A reference inside the parenthetical may fall between the numbers of the list around it.
      expect(linked('Sections 2.01 (subject to Section 1.01) and 2.02 apply.')).toBe(
        '{% xref to="s-2-01" number="bare" label="Sections" /%} (subject to {% xref to="s-1-01" /%}) and {% xref to="s-2-02" number="bare" /%} apply.',
      );
      // An inner reference in a parenthetical that holds a word that may name another document or person, before or
      // after it ("the Credit Agreement", "the credit agreement"), stays text; "this Agreement" is this document.
      expect(linked('Article II (under the Credit Agreement, see Section 1.01) applies.')).toBe(
        'Article {% xref to="art-2" number="bare" /%} (under the Credit Agreement, see Section 1.01) applies.',
      );
      expect(linked('Article II (as defined in this Agreement, see Section 1.01) applies.')).toBe(
        'Article {% xref to="art-2" number="bare" /%} (as defined in this Agreement, see {% xref to="s-1-01" /%}) applies.',
      );
      expect(linked('Article II (see Section 1.01 under the Credit Agreement) applies; Article II (under the credit agreement (see Section 1.01)) applies.')).toBe(
        'Article {% xref to="art-2" number="bare" /%} (see Section 1.01 under the Credit Agreement) applies; Article {% xref to="art-2" number="bare" /%} (under the credit agreement (see Section 1.01)) applies.',
      );
      // "therein" after the inner reference, or a document named in another parenthetical of the same citation, keeps it
      // text.
      expect(linked('The Master Agreement remains effective. Article II (see Section 1.01 therein) applies; Article II (see Section 1.01) (of the Credit Agreement) applies.')).toBe(
        'The Master Agreement remains effective. Article {% xref to="art-2" number="bare" /%} (see Section 1.01 therein) applies; Article {% xref to="art-2" number="bare" /%} (see Section 1.01) (of the Credit Agreement) applies.',
      );
      // Only qualifiers may stand around an inner reference: any other word ("under the credit facility") may give it
      // another document, and so may a parenthetical of its own. A reference left as text keeps the next one text.
      expect(linked('Article II (under the Credit Agreement, see Section 1.01 as limited in Section 2.01) applies.')).toBe(
        'Article {% xref to="art-2" number="bare" /%} (under the Credit Agreement, see Section 1.01 as limited in Section 2.01) applies.',
      );
      expect(linked('Article II (see Section 1.01 under the credit facility) applies; Article II (see Section 1.01 (under the credit facility)) applies.')).toBe(
        'Article {% xref to="art-2" number="bare" /%} (see Section 1.01 under the credit facility) applies; Article {% xref to="art-2" number="bare" /%} (see Section 1.01 (under the credit facility)) applies.',
      );
      // A paragraph that names a document anywhere but after "this" may set the document of the references in a
      // parenthetical, before or after it: they stay text.
      expect(linked('The Borrower shall comply with Article II (including Section 1.01), as set forth in the Credit Agreement; under the credit facility, Article II (including Section 1.01) applies.')).toBe(
        'The Borrower shall comply with Article {% xref to="art-2" number="bare" /%} (including Section 1.01), as set forth in the Credit Agreement; under the credit facility, Article {% xref to="art-2" number="bare" /%} (including Section 1.01) applies.',
      );
      expect(linked('The Borrower shall comply with Article II (including Section 1.01), as set forth in the CREDIT FACILITY.')).toBe(
        'The Borrower shall comply with Article {% xref to="art-2" number="bare" /%} (including Section 1.01), as set forth in the CREDIT FACILITY.',
      );
      expect(linked('The obligations in Article II (including Section 1.01), as set forth in the MSA, survive termination.')).toBe(
        'The obligations in Article {% xref to="art-2" number="bare" /%} (including Section 1.01), as set forth in the MSA, survive termination.',
      );
      // A list's lead-in that names a document sets the document of its items, and a lead-in paragraph ending in a colon
      // that of the paragraphs after it up to the next heading.
      const colon = autoCrossReferencedSource(agreement(['The following provisions of the Credit Agreement survive termination:', '', 'Article II (including Section 1.01) shall apply.'])).source;
      expect(colon).toContain('survive termination:\n\nArticle {% xref to="art-2" number="bare" /%} (including Section 1.01) shall apply.');
      // A block that names a document puts its whole section, before it, after it or beside it in a table row, on the
      // pre-#1824 reading; the next heading ends the section.
      const section = autoCrossReferencedSource(agreement(['Section 2.01 or 2.02 applies.', '', 'Article II (including Section 1.01) survives until payment in full.', '', 'The provisions above are those of the Credit Agreement.', '', '{% table %}', '* Surviving provisions', '* Source', '---', '* Article II (including Section 1.01)', '* Credit Agreement', '{% /table %}', '', '### Section 3.03 Delivery.', '', 'Section 2.01 or 2.02 applies.'])).source;
      expect(section).toContain('{% xref to="s-2-01" /%} or 2.02 applies.\n\nArticle {% xref to="art-2" number="bare" /%} (including Section 1.01) survives');
      expect(section).toContain('* Article {% xref to="art-2" number="bare" /%} (including Section 1.01)\n');
      expect(section).toContain('{% #s-3-03 %}\n\n{% xref to="s-2-01" /%} or {% xref to="s-2-02" number="bare" /%} applies.');
      // A section's document carries into the sections under it, and formatting inside a name does not split it; the
      // title's own blocks (a preamble) carry nothing.
      const nested = autoCrossReferencedSource(agreement(['## ARTICLE IV — Survival', '', 'The provisions of the Articles of **Association** identified below survive termination.', '', '### Section 4.01 Payment.', '', 'Article II (including Section 1.01) survives until payment in full.', '', '## ARTICLE V — Other', '', '### Section 5.01 Other.', '', 'Article II (including Section 1.01) survives.'])).source;
      expect(nested).toContain('Article {% xref to="art-2" number="bare" /%} (including Section 1.01) survives until payment in full.');
      expect(nested).toContain('Article {% xref to="art-2" number="bare" /%} (including {% xref to="s-1-01" /%}) survives.');
      expect(linked('Under the Credit Agreement, Section 2.01 to 3, each of which survives termination, remains enforceable.')).toBe(
        'Under the Credit Agreement, Section 2.01 to 3, each of which survives termination, remains enforceable.',
      );
      expect(linked('Under the Articles of\u00A0Association, Section 2.01 or 2.02 applies.')).toBe('Under the Articles of\u00A0Association, {% xref to="s-2-01" /%} or 2.02 applies.');
      expect(linked('Under the Articles of\u202FOrganization, Section 2.01 or 2.02 applies.')).toBe('Under the Articles of\u202FOrganization, {% xref to="s-2-01" /%} or 2.02 applies.');
      expect(linked('Under the Master  \nDefinitions, Section 2.01 or 2.02 applies.')).toBe('Definitions, {% xref to="s-2-01" /%} or 2.02 applies.');
      // Only the first first-level heading is the title; a footnote is read with the paragraph that refers to it.
      const later = autoCrossReferencedSource(agreement(['# Credit Agreement', '', 'Article II (including Section 1.01) survives until payment in full.'])).source;
      expect(later).toContain('Article {% xref to="art-2" number="bare" /%} (including Section 1.01) survives until payment in full.');
      const noted = autoCrossReferencedSource(agreement(['The following provisions of the Credit Agreement survive termination.{% fnref id="survival" /%}', '', '## ARTICLE IV — Delivery', '', '### Section 4.01 Delivery.', '', '{% footnote id="survival" %}Article II (including Section 1.01) survives until payment in full.{% /footnote %}', '', 'Article II (including Section 1.01) survives.'])).source;
      expect(noted).toContain('{% footnote id="survival" %}Article {% xref to="art-2" number="bare" /%} (including Section 1.01) survives until payment in full.{% /footnote %}');
      expect(noted).toContain('\nArticle {% xref to="art-2" number="bare" /%} (including {% xref to="s-1-01" /%}) survives.');
      // ... and a paragraph with the footnotes it refers to.
      const sourced = autoCrossReferencedSource(agreement(['The parties shall comply with Section 2.01 or 2.02, as applicable.{% fnref id="scope" /%}', '', '## ARTICLE IV — Delivery', '', '### Section 4.01 Delivery.', '', '{% footnote id="scope" %}Both section numbers refer to the Credit Agreement.{% /footnote %}'])).source;
      expect(sourced).toContain('The parties shall comply with {% xref to="s-2-01" /%} or 2.02, as applicable.{% fnref id="scope" /%}');
      // A footnote that names a document names it for the section of the block that refers to it.
      const scoped = autoCrossReferencedSource(agreement(['## ARTICLE IV — Survival', '', '### Section 4.01 Survival.', '', 'The following covenants survive termination.{% fnref id="scope" /%}', '', 'The borrower shall comply with Section 2.01 or 2.02, as applicable.', '', '### Section 4.02 Miscellaneous.', '', '{% footnote id="scope" %}The section numbers in Section 4.01 refer to the Credit Agreement.{% /footnote %}'])).source;
      expect(scoped).toContain('The borrower shall comply with {% xref to="s-2-01" /%} or 2.02, as applicable.');
      expect(linked('Under the articles of organization, Section 2.01 or 2.02 applies.')).toBe('Under the articles of organization, {% xref to="s-2-01" /%} or 2.02 applies.');
      expect(linked('Under the software licence, the licensee shall comply with Section 2.01 or 2.02, as applicable.')).toBe('Under the software licence, the licensee shall comply with {% xref to="s-2-01" /%} or 2.02, as applicable.');
      expect(linked('The guarantee may be enforced under Section 2.01 or 2.02.')).toBe('The guarantee may be enforced under {% xref to="s-2-01" /%} or 2.02.');
      expect(linked('Under the promissory note, Section 2.01 or 2.02 applies.')).toBe('Under the promissory note, {% xref to="s-2-01" /%} or 2.02 applies.');
      expect(linked('Under the declaration of trust, Section 2.01 or 2.02 applies.')).toBe('Under the declaration of trust, {% xref to="s-2-01" /%} or 2.02 applies.');
      // An instrument named "certificate, plan, letter, … of" a word names a document in any case; "of the" does not.
      expect(linked('Under the certificate of designation, Section 2.01 or 2.02 applies.')).toBe('Under the certificate of designation, {% xref to="s-2-01" /%} or 2.02 applies.');
      expect(linked('By the letter of the law, Section 2.01 or 2.02 applies.')).toBe('By the letter of the law, {% xref to="s-2-01" /%} or {% xref to="s-2-02" number="bare" /%} applies.');
      // A source phrase before a definite noun phrase names a document in the text itself; "under this" and "under
      // Section" do not.
      expect(linked('Under the third amendment, Section 2.01 or 2.02 applies; pursuant to the court order, Section 2.01 or 2.02 applies.')).toBe('Under the third amendment, {% xref to="s-2-01" /%} or 2.02 applies; pursuant to the court order, {% xref to="s-2-01" /%} or 2.02 applies.');
      expect(linked('Under {% literal %}the third amendment{% /literal %}, Section 2.01 or 2.02 applies.')).toBe('Under {% literal %}the third amendment{% /literal %}, {% xref to="s-2-01" /%} or 2.02 applies.');
      // A Schedule may be an attachment with numbers of its own: its citations are read as before #1824.
      expect(linked('The properties are described in schedule 2.01 or 2.02.')).toBe('The properties are described in schedule {% xref to="s-2-01" number="bare" /%} or 2.02.');
      expect(linked('Under this Agreement, Section 2.01 or 2.02 applies.')).toBe('Under this Agreement, {% xref to="s-2-01" /%} or {% xref to="s-2-02" number="bare" /%} applies.');
      // A cross-reference's label is read with its text.
      expect(linked('Under {% xref to="s-2-01" number="bare" label="Schedule" /%}, Section 2.01 or 2.02 applies.')).toBe('Under {% xref to="s-2-01" number="bare" label="Schedule" /%}, {% xref to="s-2-01" /%} or 2.02 applies.');
      // A text cross-reference shows its target's text, which may name a document.
      const shown = autoCrossReferencedSource(agreement(['### Section 3.03 Credit Agreement {% #credit %}', '', '## ARTICLE IV — Misc', '', '### Section 4.01 Use.', '', 'Under the {% xref to="credit" show="text" /%}, Section 2.01 or 2.02 applies.', '', '### Section 4.02 Plain. {% #plain %}', '', 'Under the {% xref to="plain" show="text" /%}, Section 2.01 or 2.02 applies.', '', '### Section 4.03 Numbered.', '', 'Under the {% xref to="s-3-02" show="text" /%}, Section 2.01 or 2.02 applies.'])).source;
      expect(shown).toContain('Under the {% xref to="credit" show="text" /%}, {% xref to="s-2-01" /%} or 2.02 applies.');
      expect(shown).toContain('Under the {% xref to="plain" show="text" /%}, {% xref to="s-2-01" /%} or {% xref to="s-2-02" number="bare" /%} applies.');
      // A target whose text is not found in the source (an id the heading numbers give) is read as naming one, and a
      // footnote that shows a naming target names it for the paragraph that refers to it.
      const noteShown = autoCrossReferencedSource(agreement(['### Section 3.03 Credit Agreement {% #credit %}', '', '## ARTICLE IV — Misc', '', '### Section 4.01 Use.', '', 'Section 2.01 or 2.02 applies.{% fnref id="scope" /%}', '', '### Section 4.02 Notes.', '', '{% footnote id="scope" %}The section numbers refer to the {% xref to="credit" show="text" /%}.{% /footnote %}'])).source;
      expect(noteShown).toContain('{% xref to="s-2-01" /%} or 2.02 applies.{% fnref id="scope" /%}');
      expect(shown).toContain('Under the {% xref to="s-3-02" show="text" /%}, {% xref to="s-2-01" /%} or 2.02 applies.');
      // A heading's own text is read with its section.
      const heading = autoCrossReferencedSource(agreement(['## ARTICLE IV — Credit Agreement', '', '### Section 4.01 Survival under Section 2.01 or 2.02.', '', '## ARTICLE V — Other', '', '### Section 5.01 Survival under Section 2.01 or 2.02.'])).source;
      expect(heading).toContain('### Survival under {% xref to="s-2-01" /%} or 2.02. {% #s-4-01 %}');
      expect(heading).toContain('### Survival under {% xref to="s-2-01" /%} or {% xref to="s-2-02" number="bare" /%}. {% #s-5-01 %}');
      const bylaws = autoCrossReferencedSource(agreement(['The following provisions of the By-laws survive termination.', '', 'Article II (including Section 1.01) survives.'])).source;
      expect(bylaws).toContain('Article {% xref to="art-2" number="bare" /%} (including Section 1.01) survives.');
      expect(linked('The Seller shall comply with Article II (including Section 1.01) as set forth in the Constitution.')).toBe(
        'The Seller shall comply with Article {% xref to="art-2" number="bare" /%} (including Section 1.01) as set forth in the Constitution.',
      );
      // Two capitalised words in a row name a document in the text itself ("the Master Confirmation").
      expect(linked('Under the Master Confirmation, Sections 2.01 and 2.02, each of which survives termination, continue to bind the parties.')).toBe(
        'Under the Master Confirmation, Sections 2.01 and 2.02, each of which survives termination, continue to bind the parties.',
      );
      expect(linked('Under the Debenture, Section 2.01 or 2.02 applies; under the Guarantee, Section 2.01 or 2.02 applies.')).toBe(
        'Under the Debenture, {% xref to="s-2-01" /%} or 2.02 applies; under the Guarantee, {% xref to="s-2-01" /%} or 2.02 applies.',
      );
      const led = autoCrossReferencedSource(agreement(['The following provisions of the Credit Agreement survive termination:', '', '- Article II (including Section 1.01).'])).source
        + autoCrossReferencedSource(agreement(['The following provisions survive termination:', '', '- Article II (including Section 2.01).'])).source;
      expect(led).toContain('The following provisions of the Credit Agreement survive termination:\n\n- Article {% xref to="art-2" number="bare" /%} (including Section 1.01).');
      expect(led).toContain('The following provisions survive termination:\n\n- Article {% xref to="art-2" number="bare" /%} (including {% xref to="s-2-01" /%}).');
      expect(linked('The Seller shall comply with Article II (including Section 1.01), as set forth in the Master Services Terms.')).toBe(
        'The Seller shall comply with Article {% xref to="art-2" number="bare" /%} (including Section 1.01), as set forth in the Master Services Terms.',
      );
      // A reference that stays text in a parenthetical keeps every other one there text: its document may govern them.
      expect(linked('Article II (see Section 1.01 and also Section 2.01 of the Credit Agreement) applies.')).toBe(
        'Article {% xref to="art-2" number="bare" /%} (see Section 1.01 and also Section 2.01 of the Credit Agreement) applies.',
      );
      // A citation inside a parenthetical is not read into: the parenthetical around it may name another document.
      expect(linked('(under the Credit Agreement, see Article II (subject to Section 1.01)) applies.')).toBe(
        '(under the Credit Agreement, see Article {% xref to="art-2" number="bare" /%} (subject to Section 1.01)) applies.',
      );
      // An inner reference that names another document itself stays text; the outer one is linked.
      expect(linked('Article II (other than Section 1.01 of the Credit Agreement) applies; Section 2.01 (subject to Sections 1.01 and 1.02, both of the Credit Agreement) applies.')).toBe(
        'Article {% xref to="art-2" number="bare" /%} (other than Section 1.01 of the Credit Agreement) applies; {% xref to="s-2-01" /%} (subject to Sections 1.01 and 1.02, both of the Credit Agreement) applies.',
      );
      // When "of" another document follows the parenthetical, the citation is passed whole, the parenthetical with it.
      const external = 'Section 2.01 (see Section 1.01) of the Credit Agreement; Section 2.01 (Orders (Including Backorders)) of the Credit Agreement; Sections 2.01 (subject to Section 1.01) and 2.02 of the Credit Agreement.';
      expect(linked(external)).toBe(external);
      const created = await buildsAsTyped(agreement(['Article II (other than Section 2.01, to the extent Sections 2.02 and 3.01 apply) applies.', '', 'Sections 2.01(a) and 2.02(a) (other than Section 2.01(a)(i), as limited in Section 3.01(c)) apply.', '', '### Section 3.03 External Citations.', '', external]));
      expect((await referenceFields(created.docx)).map(([, shown]) => shown)).toEqual(['II', 'Section 2.01', '2.02', '3.01', '2.01', '2.02', 'Section 2.01', 'Section 3.01']);
    },
  );

  test.openspec('[SDX-MDOC-AUTOXREF-11] a comma clause after a citation names another document only when its object can be one')(
    'Scenario: a comma clause after a citation names another document only when its object can be one',
    async () => {
      expect(linked('Any waiver of Sections 2.01, 2.02, 3.01(e) and 3.02, each of the Parties hereby agrees.')).toBe(
        'Any waiver of {% xref to="s-2-01" number="bare" label="Sections" /%}, {% xref to="s-2-02" number="bare" /%}, {% xref to="s-3-01" number="bare" suffix="(e)" /%} and {% xref to="s-3-02" number="bare" /%}, each of the Parties hereby agrees.',
      );
      // In a paragraph that names a document, the comma clause is read as before: its "of" names a document.
      expect(linked('Under the Credit Agreement, Sections 2.01 and 2.02, each of the Parties hereby agrees.')).toBe('Under the Credit Agreement, Sections 2.01 and 2.02, each of the Parties hereby agrees.');
      expect(linked('Under the Side Letter, Sections 2.01 and 2.02, each of which survives termination, continue to apply.')).toBe('Under the Side Letter, Sections 2.01 and 2.02, each of which survives termination, continue to apply.');
      // A pronoun that names the references or persons, or the parties ending the phrase, after the sharing word's "of"
      // name no document.
      expect(linked('Sections 2.01 and 2.02, each of which survives; Sections 1.01 and 3.01, any of whom; Section 3.02, all of the other parties hereto agree; Section 2.01, either of such Parties.')).toBe(
        '{% xref to="s-2-01" number="bare" label="Sections" /%} and {% xref to="s-2-02" number="bare" /%}, each of which survives; {% xref to="s-1-01" number="bare" label="Sections" /%} and {% xref to="s-3-01" number="bare" /%}, any of whom; {% xref to="s-3-02" /%}, all of the other parties hereto agree; {% xref to="s-2-01" /%}, either of such Parties.',
      );
      // Anything else after "both of", "each of", "respectively, of" names a document, as #1820 read it: a document, a
      // possessive of the parties, a capitalised word after "Party", "thereof".
      const external = "Sections 1.01 and 2.01, both of the Credit Agreement, survive; Sections 1.01 and 2.01, each of the Credit Agreement; Sections 1.01 and 2.01, respectively, of the Credit Agreement; Sections 1.01 and 2.01, each of the Parties' Credit Agreements; Sections 1.01 and 2.01, each of the Party Agreements; Sections 1.01 and 2.01, all of Buyer and Seller; Sections 1.01 and 2.01, each of these agreements, survive; Sections 1.01 and 2.01, each of those Credit Agreements; Sections 1.01 and 2.01, any of them; Sections 1.01 and 2.01, each of these, survive; Sections 1.01 and 2.01, respectively, of these; Sections 1.01 and 2.01, respectively, of which; Sections 1.01 and 2.01, both of the third party supply agreements; Sections 1.01 and 2.01, each of which agreements governs a facility; Sections 1.01 and 2.01, both of the Charter Party, govern freight; Sections 1.01 and 2.01 thereof.";
      expect(linked(external)).toBe(external);
      const created = await buildsAsTyped(agreement(['Any waiver of Sections 2.01, 2.02, 3.01(e) and 3.02, each of the Parties hereby agrees.', '', '### Section 3.03 External Citations.', '', external]));
      expect((await referenceFields(created.docx)).map(([, shown]) => shown)).toEqual(['2.01', '2.02', '3.01', '3.02']);
      // The trailing words stay text.
      expect(created.readback.paragraphs.at(-3)).toBe('Any waiver of Sections 2.01, 2.02, 3.01(e) and 3.02, each of the Parties hereby agrees.');
    },
  );

  test.openspec('[SDX-MDOC-XREFSUFFIX-01] a clause suffix after a fallback field is set in the cross-reference style')(
    'Scenario: a clause suffix after a fallback field is set in the cross-reference style',
    async () => {
      const source = agreement(['Under Section 2.01(a) and Sections 2.01(b) and 3.01(c)(i).']);
      expect(autoCrossReferencedSource(source).source).toContain('Under {% xref to="s-2-01" suffix="(a)" /%} and {% xref to="s-2-01" number="bare" label="Sections" suffix="(b)" /%} and {% xref to="s-3-01" number="bare" suffix="(c)(i)" /%}.');
      // A reference that is the whole paragraph keeps its suffix as text after the field: a tag alone on its line would be
      // read as a block tag.
      expect(linked('Section 2.01(a)')).toBe('{% xref to="s-2-01" /%}(a)');
      const created = await buildsAsTyped(source, { profile: PROFILE });
      const xml = await (await JSZip.loadAsync(created.docx)).file('word/document.xml')!.async('string');
      const document = parseXml(xml);
      // Each suffix is a run of its own just after its field, in the field's style.
      for (const suffix of ['(a)', '(b)', '(c)(i)']) {
        const [run] = runsWithText(document, suffix);
        expect(run && runStyle(run), suffix).toBe('CrossReference');
        const fieldEnd = childrenNamed(run!.previousSibling as Element, 'fldChar')[0];
        expect(fieldEnd?.getAttributeNS(W, 'fldCharType'), suffix).toBe('end');
      }
      const check = created.certificate.checks.crossReferenceStyles!;
      expect(check.passed).toBe(true);
      // "Section 2.01(a)", "Sections 2.01(b)", "3.01(c)(i)".
      expect(check.characters).toEqual({ expected: 15 + 16 + 10, actual: 15 + 16 + 10 });

      // A suffix run that lost its style, or reads other text, fails the check.
      const expected = projectSourceText(autoCrossReferencedSource(source, PROFILE).source, { profile: PROFILE });
      const unstyled = await readCreatedDocx(await withDocument(created.docx, (edited) => {
        const rPr = childrenNamed(runsWithText(edited, '(a)')[0], 'rPr')[0]!;
        rPr.removeChild(childrenNamed(rPr, 'rStyle')[0]!);
      }));
      const unstyledCheck = crossReferenceStyleCheck(resolveCreationProfile(PROFILE), expected, unstyled);
      expect(unstyledCheck?.passed).toBe(false);
      expect(unstyledCheck?.mismatches[0]).toEqual({ reference: 1, expected: 'suffix "(a)" style CrossReference', actual: 'suffix style none' });
      const reworded = await readCreatedDocx(await withDocument(created.docx, (edited) => {
        childrenNamed(runsWithText(edited, '(a)')[0], 't')[0]!.textContent = '(z)';
      }));
      expect(crossReferenceStyleCheck(resolveCreationProfile(PROFILE), expected, reworded)?.mismatches[0]).toEqual({ reference: 1, expected: 'suffix "(a)" after the field', actual: '"(z)" after the field' });

      // Without the profile the suffix is unstyled and the check still runs.
      const unprofiled = await buildsAsTyped(source);
      expect(unprofiled.certificate.checks.crossReferenceStyles?.passed).toBe(true);
      expect(runsWithText(parseXml(await (await JSZip.loadAsync(unprofiled.docx)).file('word/document.xml')!.async('string')), '(a)').map(runStyle)).toEqual([]);

      // A hand-written suffix builds the same; pull keeps it and refuses an edit inside it.
      const written = agreement(['Under {% xref to="s-2-01" suffix="(a)" /%} the Buyer orders.'], false);
      const base = await createDocumentFromMarkdoc(written, { profile: PROFILE });
      expect(base.certificate.passed).toBe(true);
      expect(base.readback.paragraphs.at(-1)).toBe('Under Section 2.01(a) the Buyer orders.');
      expect(await pullCreationEdits({ source: written, base, edited: base.docx, profile: PROFILE })).toMatchObject({ complete: true, diagnostics: [] });
      const rewordedDocx = await withDocument(base.docx, (edited) => {
        childrenNamed(runsWithText(edited, ' the Buyer orders.')[0], 't')[0]!.textContent = ' the Buyer may order.';
      });
      const pulled = await pullCreationEdits({ source: written, base, edited: rewordedDocx, profile: PROFILE });
      expect(pulled.diagnostics).toEqual([]);
      expect(pulled.pulledSource).toContain('Under {% xref to="s-2-01" suffix="(a)" /%} the Buyer may order.');
      const resuffixed = await withDocument(base.docx, (edited) => {
        childrenNamed(runsWithText(edited, '(a)')[0], 't')[0]!.textContent = '(b)';
      });
      const refused = await pullCreationEdits({ source: written, base, edited: resuffixed, profile: PROFILE });
      expect(refused.complete).toBe(false);
      expect(refused.diagnostics.map((diagnostic) => diagnostic.code)).toContain('PULL_EDIT_IN_GENERATED_TEXT');
      expect(creationGrammarHelp().join('\n')).toMatch(/suffix="\(a\)"/u);
    },
  );

  test.openspec('[SDX-MDOC-XREFSUFFIX-02] a suffix that is not clause parts, or on a reference that takes no style, fails before any output')(
    'Scenario: a suffix that is not clause parts, or on a reference that takes no style, fails before any output',
    async () => {
      const directory = await mkdtemp(path.join(tmpdir(), 'xref-suffix-'));
      directories.push(directory);
      const cases: Array<[string, string, RegExp]> = [
        ['text reference', '{% xref to="s-2-01" show="text" suffix="(a)" /%}', /takes no suffix/u],
        ['style none', '{% xref to="s-2-01" style="none" suffix="(a)" /%}', /would be plain text/u],
        ['no parentheses', '{% xref to="s-2-01" suffix="a" /%}', /clause parts/u],
        ['padded', '{% xref to="s-2-01" suffix="(a) " /%}', /clause parts/u],
        ['empty', '{% xref to="s-2-01" suffix="" /%}', /clause parts/u],
        ['not a string', '{% xref to="s-2-01" suffix=3 /%}', /clause parts/u],
      ];
      for (const [name, tag, message] of cases) {
        const source = agreement([`See ${tag} here.`], false);
        await expect(createDocumentFromMarkdoc(source), name).rejects.toMatchObject({ code: 'INVALID_CROSS_REFERENCE', message: expect.stringMatching(message) });
        const sourcePath = path.join(directory, 'agreement.mdoc');
        await writeFile(sourcePath, source);
        await expect(lintCreationSource(sourcePath), name).rejects.toMatchObject({ code: 'INVALID_CROSS_REFERENCE' });
        const output = path.join(directory, 'out');
        await expect(runCreateCommand([sourcePath, output, '--no-pdf']), name).rejects.toMatchObject({ code: 'INVALID_CROSS_REFERENCE' });
        await expect(readdir(output), name).rejects.toMatchObject({ code: 'ENOENT' });
      }
      // A suffix on a bare or paragraph number builds.
      for (const tag of ['{% xref to="s-2-01" number="bare" suffix="(a)(ii)" /%}', '{% xref to="s-2-01" number="paragraph" suffix="(a)" /%}']) {
        expect((await createDocumentFromMarkdoc(agreement([`See ${tag} here.`], false))).certificate.passed, tag).toBe(true);
      }
    },
  );

  test.openspec('[SDX-MDOC-AUTOXREF-14] a profile styles the exact automatic reference label, space, number and suffix')(
    'Scenario: a profile styles the exact automatic reference label, space, number and suffix',
    async () => {
      const source = agreement([
        'See Schedule 2.01(a).',
        '',
        'See sections\u00A02.01(b), 2.02 and 3.01(c).',
        '',
        'See Section 2.01 and article\u00A0III; see {% xref to="s-3-02" style="none" /%}.',
        '',
        'See Sections 2.01 and 2.02 of the Credit Agreement.',
        '',
        'Schedule\u00A02.01(a)',
        '',
        'Schedule 2.02',
        '',
        'See *Schedule* 3.01(a).',
        '',
        '- Schedule\u00A03.02',
      ]);
      const profile = { crossReference: { styleAutoLabel: true } };
      const enabled = await createDocumentFromMarkdoc(source, { profile });
      expect(enabled.certificate.passed).toBe(true);
      const baseline = await createDocumentFromMarkdoc(source, { profile: PROFILE });
      const disabled = await createDocumentFromMarkdoc(source, { profile: { crossReference: { styleAutoLabel: false } } });
      expect(enabled.readback.paragraphs).toEqual(baseline.readback.paragraphs);
      expect(enabled.readback.crossReferences).toEqual(baseline.readback.crossReferences);
      expect(disabled.readback.crossReferenceRunStyles).toEqual(baseline.readback.crossReferenceRunStyles);
      expect(enabled.certificate.checks.crossReferenceStyles?.passed).toBe(true);
      expect(enabled.readback.crossReferences?.map(({ text }) => text)).toEqual([
        '2.01', '2.01', '2.02', '3.01', 'Section 2.01', 'III', 'Section 3.02', '2.01', '2.02', '3.01', '3.02',
      ]);
      const document = parseXml(await (await JSZip.loadAsync(enabled.docx)).file('word/document.xml')!.async('string'));
      for (const text of ['sections\u00A0', 'article\u00A0', '(b)', '(c)']) {
        expect(runsWithText(document, text).map(runStyle), text).toEqual(['CrossReference']);
      }
      expect(runsWithText(document, 'Schedule ').map(runStyle)).toEqual(['CrossReference', 'CrossReference']);
      expect(runsWithText(document, 'Schedule\u00A0').map(runStyle)).toEqual(['CrossReference', 'CrossReference']);
      expect(runsWithText(document, 'Schedule').map(runStyle)).toEqual([null]);
      expect(runsWithText(document, '(a)').map(runStyle)).toEqual(['CrossReference', 'CrossReference', 'CrossReference']);
      for (const text of ['.', ', ', ' and ', '; see ', 'See Sections 2.01 and 2.02 of the Credit Agreement.']) {
        const runs = runsWithText(document, text);
        expect(runs.length, text).toBeGreaterThan(0);
        expect(runs.map(runStyle), text).not.toContain('CrossReference');
      }
      expect(await pullCreationEdits({ source, base: enabled, edited: enabled.docx, profile })).toMatchObject({ complete: true, diagnostics: [] });
      const proseEdit = await withDocument(enabled.docx, (edited) => {
        const [run] = runsWithText(edited, 'See ');
        childrenNamed(run, 't')[0]!.textContent = 'Consult ';
      });
      const pulled = await pullCreationEdits({ source, base: enabled, edited: proseEdit, profile });
      expect(pulled).toMatchObject({ complete: true, diagnostics: [] });
      expect(pulled.pulledSource).toContain('Consult Schedule 2.01(a).');

      const containers = agreement(['1. Schedule 2.02', '', '> Schedule 3.02(a)']);
      const original = await createDocumentFromMarkdoc(containers, { profile: PROFILE });
      const styledContainers = await createDocumentFromMarkdoc(containers, { profile });
      expect(original.readback.crossReferences).toHaveLength(2);
      expect(styledContainers.readback.crossReferences).toEqual(original.readback.crossReferences);
      expect(styledContainers.readback.crossReferenceRunStyles.map(({ lead }) => lead)).toEqual(['CrossReference', 'CrossReference']);

      for (const anchor of ['Schedule 2.01', 'Section 2.01(a)', '**Schedule\u00A02.01(a)**', 'see\nSchedule 2.01\nfor details']) {
        const withNote = agreement([
          `{% ntd id="check" %}${anchor}{% /ntd %}`,
          '',
          '{% rationale for="check" visibility="external-facing" %}Confirm the reference.{% /rationale %}',
        ]);
        const plain = await createDocumentFromMarkdoc(withNote, { profile: PROFILE });
        expect(plain.readback.crossReferences, anchor).toHaveLength(1);
        expect(autoCrossReferencedSource(withNote, profile).warnings, anchor).toEqual([]);
        const styled = await createDocumentFromMarkdoc(withNote, { profile });
        expect(styled.readback.crossReferences, anchor).toEqual(plain.readback.crossReferences);
        expect(styled.readback.comments, anchor).toMatchObject([{ text: anchor.replaceAll('**', '').replaceAll('\n', ' '), referenced: true }]);
        expect(styled.certificate.checks.notes?.passed, anchor).toBe(true);
        if (anchor.startsWith('Schedule') || anchor.startsWith('**Schedule')) {
          expect(styled.readback.crossReferenceRunStyles[0]?.lead, anchor).toBe('CrossReference');
        }
      }
      const changedSpace = await readCreatedDocx(await withDocument(enabled.docx, (edited) => {
        childrenNamed(runsWithText(edited, 'sections\u00A0')[0], 't')[0]!.textContent = 'sections ';
      }));
      const check = crossReferenceStyleCheck(resolveCreationProfile(profile), projectSourceText(source, { profile }), changedSpace);
      expect(check?.mismatches).toContainEqual({ reference: 2, expected: 'label "sections\u00A0" before the field', actual: '"sections " before the field' });
    },
  );

  test.openspec('[SDX-MDOC-AUTOXREF-12] the issue examples build with every intended number linked and the text unchanged')(
    'Scenario: the issue examples build with every intended number linked and the text unchanged',
    async () => {
      const body = [
        'Under Section 2.01 or 2.02, as set out in Section 2.01(a)(i), 2.01(a)(ii) or 2.02(a)(i).',
        '',
        'The provisions of this Section 3.02 survive Closing, as does this Article III.',
        '',
        'Article II (other than Section 2.01, to the extent Sections 2.02 and 3.01 apply) and Sections 2.01(a) and 2.02(a) (other than Section 2.01(a)(i), as limited in Section 3.01(c)) apply.',
        '',
        'In any waiver of Sections 2.01, 2.02, 3.01(e) and 3.02, each of the Parties hereby agrees.',
        '',
        // A section that names another document is read as before #1824, so the external citations have their own.
        '### Section 3.03 External Citations.',
        '',
        'Section 3.02 of the Master Agreement, Sections 1.01 to 1.02 of the Code, Section 2.01 (Orders (Including Backorders)) of the Credit Agreement, Sections 1.01 and 2.01, respectively, of the Credit Agreement, and Sections 1.01 and 2.01 thereof continue.',
      ];
      for (const profile of [undefined, PROFILE]) {
        const created = await buildsAsTyped(agreement(body), profile ? { profile } : {});
        expect(created.lowering.autoCrossReferences).toEqual([]);
        const shown = (await referenceFields(created.docx)).map(([, text]) => text);
        expect(shown).toEqual(['Section 2.01', '2.02', 'Section 2.01', '2.01', '2.02', 'Section 3.02', 'III', 'II', 'Section 2.01', '2.02', '3.01', '2.01', '2.02', 'Section 2.01', 'Section 3.01', '2.01', '2.02', '3.01', '3.02']);
      }
      // Without the key the source is read as given: the build is that of auto-xref: false, byte for byte.
      const without = agreement(body, false);
      expect(autoCrossReferencedSource(without)).toEqual({ source: without, warnings: [] });
      const off = without.replace('heading-numbers: legal\n', 'heading-numbers: legal\nauto-xref: false\n');
      expect((await createDocumentFromMarkdoc(without)).docx.equals((await createDocumentFromMarkdoc(off)).docx)).toBe(true);
    },
  );
});

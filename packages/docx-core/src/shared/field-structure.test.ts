import { expect } from 'vitest';
import {
  NESTED_IF_DOCPROPERTY_FIELD_WITH_INSTRUCTION_RESULT,
  delInstrText,
  fldChar,
  instrText,
  resultText,
} from '../testing/ooxml-fixtures.js';
import {
  validateFieldStructure,
  validateStrictFieldStructure,
  collectFieldStructureIssues,
  collectStrictFieldStructureIssues,
} from './field-structure.js';
import { testAllure, type AllureBddContext } from '../testing/allure-test.js';

const test = testAllure
  .epic('Document Comparison')
  .withLabels({ feature: 'Nested Field Structure Validation' })
  .conformance({ spec: 'ECMA-376', edition: 5, part: 1, section: '17.16.18' });

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';

test('strict marker diagnostics leave the pinned differential predicate unchanged', () => {
  const cases = [
    { field: fldChar('separate'), code: 'FIELD_STRAY_SEPARATOR' },
    { field: fldChar('end') + fldChar('begin'), code: 'FIELD_STRAY_END' },
    { field: fldChar('begin') + fldChar('separate') + fldChar('separate') + fldChar('end'), code: 'FIELD_DUPLICATE_SEPARATOR' },
    { field: '<w:r><w:fldChar/></w:r>', code: 'FIELD_UNKNOWN_CHAR_TYPE' },
  ];
  for (const { field, code } of cases) {
    const xml = buildDoc(`<w:p>${field}</w:p>`);
    expect(validateFieldStructure(xml), field).toBe(true);
    expect(validateStrictFieldStructure(xml), field).toBe(false);
    expect(collectStrictFieldStructureIssues(xml).map((issue) => issue.code)).toContain(code);
  }
});

function buildDoc(bodyXml: string): string {
  return `<w:document ${NS}><w:body>${bodyXml}<w:sectPr/></w:body></w:document>`;
}

test.conformance({ spec: 'ECMA-376', edition: 5, part: 1, section: '17.16.13' })(
  'reports w:instrText inside w:del as a text-placement issue, not w:delInstrText (#209)',
  () => {
    const field = (code: string) => `${fldChar('begin')}${code}${fldChar('separate')}<w:r><w:delText>1</w:delText></w:r>${fldChar('end')}`;
    const plain = buildDoc(`<w:p><w:del w:id="1" w:author="a">${field(instrText(' PAGE '))}</w:del></w:p>`);
    const deleted = buildDoc(`<w:p><w:del w:id="1" w:author="a">${field(delInstrText(' PAGE '))}</w:del></w:p>`);
    expect(collectFieldStructureIssues(plain).map(issue => issue.code)).toContain('INSTRUCTION_TEXT_INSIDE_DELETION');
    expect(collectFieldStructureIssues(deleted).map(issue => issue.code)).not.toContain('INSTRUCTION_TEXT_INSIDE_DELETION');
    // A placement issue, like w:t inside w:del: the boolean predicate stays lenient.
    expect(validateFieldStructure(plain)).toBe(true);
  },
);

test.conformance(
  { spec: 'ECMA-376', edition: 5, part: 1, section: '17.13.5.22' },
  { spec: 'ECMA-376', edition: 5, part: 1, section: '17.13.5.14' },
)('permits ordinary moved-source text while retaining deletion vocabulary checks', () => {
  const moved = `<w:moveFrom>${resultText('Moved text')}</w:moveFrom>`;
  expect(collectFieldStructureIssues(buildDoc(`<w:p>${moved}</w:p>`))).toEqual([]);
  for (const content of [resultText('Deleted text'), moved]) {
    expect(collectFieldStructureIssues(buildDoc(`<w:p><w:del>${content}</w:del></w:p>`))
      .map(issue => issue.code)).toContain('TEXT_INSIDE_DELETION');
  }
});

test(
  'Word nested-field instruction-result serialization is valid',
  async ({ given, when, then }: AllureBddContext) => {
    let xml = '';
    let leanPinned = false;
    let strict = false;

    await given('an IF field whose nested DOCPROPERTY result is serialized as instruction text', () => {
      xml = buildDoc(`<w:p>${NESTED_IF_DOCPROPERTY_FIELD_WITH_INSTRUCTION_RESULT}</w:p>`);
    });
    await when('the document is validated by both runtime predicates', () => {
      leanPinned = validateFieldStructure(xml);
      strict = validateStrictFieldStructure(xml);
    });
    await then('the outer pre-separator field keeps the nested result in a legal code region', () => {
      expect(leanPinned).toBe(true);
      expect(strict).toBe(true);
    });
  },
);

test(
  'deleted nested-field instruction text uses the outer field code region',
  async ({ given, when, then }: AllureBddContext) => {
    let xml = '';
    let ok = false;

    await given('deleted instruction text after an inner separator while the outer field is pre-separator', () => {
      xml = buildDoc(
        `<w:p>` +
          fldChar('begin') +
          instrText(' IF ', { preserve: true }) +
          fldChar('begin') +
          instrText(' DOCPROPERTY "SWDocID" ', { preserve: true }) +
          fldChar('separate') +
          `<w:del>${delInstrText('RLF1 23607329v.2', { preserve: true })}</w:del>` +
          fldChar('end') +
          instrText(' = "1" ', { preserve: true }) +
          fldChar('end') +
          `</w:p>`,
      );
    });
    await when('the document is validated', () => {
      ok = validateFieldStructure(xml);
    });
    await then('the deleted instruction text is accepted', () => {
      expect(ok).toBe(true);
    });
  },
);

test(
  'nested instruction text is rejected after every enclosing separator',
  async ({ given, when, then }: AllureBddContext) => {
    let xml = '';
    let ok = true;

    await given('instruction text after both the outer and inner fields have entered their result regions', () => {
      xml = buildDoc(
        `<w:p>` +
          fldChar('begin') +
          instrText(' OUTER ', { preserve: true }) +
          fldChar('separate') +
          fldChar('begin') +
          instrText(' INNER ', { preserve: true }) +
          fldChar('separate') +
          instrText('not a field instruction', { preserve: true }) +
          fldChar('end') +
          fldChar('end') +
          `</w:p>`,
      );
    });
    await when('the document is validated', () => {
      ok = validateFieldStructure(xml);
    });
    await then('the validator still rejects instruction text outside every open code region', () => {
      expect(ok).toBe(false);
    });
  },
);

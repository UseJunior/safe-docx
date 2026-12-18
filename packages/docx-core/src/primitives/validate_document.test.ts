import { expect, test } from 'vitest';
import { parseXml } from './xml.js';
import { OOXML } from './namespaces.js';
import { validateDocument } from './validate_document.js';


function documentWithBody(bodyXml: string): Document {
  return parseXml(
    `<w:document xmlns:w="${OOXML.W_NS}"><w:body>${bodyXml}</w:body></w:document>`,
  );
}

// @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
test('accepts an empty paragraph-mark deletion as revision metadata', async () => {
  let result: ReturnType<typeof validateDocument>;

  {
    const doc = documentWithBody(
      '<w:p><w:pPr><w:rPr>' +
        '<w:del w:id="2" w:author="SafeDocX" w:date="2026-07-29T12:00:00Z"/>' +
        '<w:rFonts w:ascii="Georgia"/><w:sz w:val="44"/>' +
      '</w:rPr></w:pPr><w:del w:id="1" w:author="SafeDocX" w:date="2026-07-29T12:00:00Z">' +
        '<w:r><w:delText>Delete me</w:delText></w:r>' +
      '</w:del></w:p>',
    );

    result = validateDocument(doc);
  }


  expect(result.warnings).toEqual([]);
  expect(result.isValid).toBe(true);
});

// @conformance ECMA-376 edition 5, Part 1 § 17.13.5.12
// @conformance ECMA-376 edition 5, Part 1 § 17.13.5.17
test('accepts empty row insertion and deletion markers while checking their attributes and placement', () => {
  const attrs = 'w:author="Reviewer" w:date="2026-01-15T09:30:00Z"';
  const row = (marker: string) => `<w:tr><w:trPr>${marker}</w:trPr><w:tc><w:p/></w:tc></w:tr>`;
  const inserted = `<w:ins w:id="401" ${attrs}/>`;
  const deleted = `<w:del w:id="402" ${attrs}/>`;
  const valid = documentWithBody(`<w:tbl>${row(inserted)}${row(deleted)}</w:tbl>`);
  expect(validateDocument(valid).warnings).toEqual([]);

  const missingId = `<w:ins ${attrs}/>`;
  const emptyMove = `<w:moveFrom w:id="403" ${attrs}/>`;
  const malformed = documentWithBody(
    `<w:tbl>${row(missingId)}${row(emptyMove)}</w:tbl>` +
    `<w:p><w:trPr>${deleted}</w:trPr></w:p>`,
  );
  expect(validateDocument(malformed).warnings.map(warning => warning.context)).toEqual([
    'element=w:ins, missing=w:id',
    'element=w:del, id=402',
    'element=w:moveFrom, id=403',
  ]);
});

test('still warns for an empty run-level tracked-change wrapper', async () => {
  let result: ReturnType<typeof validateDocument>;

  {
    const doc = documentWithBody(
      '<w:p><w:del w:id="7" w:author="SafeDocX" w:date="2026-07-29T12:00:00Z"/></w:p>',
    );
    result = validateDocument(doc);
  }


  expect(result.warnings).toEqual([
    expect.objectContaining({
      code: 'EMPTY_TRACKED_CHANGE',
      context: 'element=w:del, id=7',
    }),
  ]);
  expect(result.isValid).toBe(false);
});

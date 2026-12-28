import { expect, test } from 'vitest';
import { paragraphWithText, documentXmlFromBodyXml } from '../src/testing/ooxml-fixtures.js';
import { assertRevisionFidelity, RevisionFidelityViolation } from '../src/primitives/revision_fidelity.js';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const parts = (body: string, extra: Record<string,string> = {}) => ({
  'word/document.xml': documentXmlFromBodyXml(body,{namespaces:{r:'http://schemas.openxmlformats.org/officeDocument/2006/relationships'}}), ...extra,
});
const tracked = '<w:p><w:del w:id="1" w:author="Guard"><w:r><w:delText>Before</w:delText></w:r></w:del><w:ins w:id="2" w:author="Guard"><w:r><w:t>After</w:t></w:r></w:ins></w:p>';

// @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
test('accepts valid replacement and formatting revisions without mutating inputs', () => {
  const input = {source:parts(paragraphWithText('Before')),intended:parts(paragraphWithText('After')),output:parts(tracked)};
  const before = JSON.stringify(input);
  expect(() => assertRevisionFidelity(input)).not.toThrow();
  expect(JSON.stringify(input)).toBe(before);
  const plain = parts(paragraphWithText('Format'));
  const bold = parts('<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Format</w:t></w:r></w:p>');
  const marked = parts('<w:p><w:r><w:rPr><w:b/><w:rPrChange w:id="3" w:author="Guard"><w:rPr/></w:rPrChange></w:rPr><w:t>Format</w:t></w:r></w:p>');
  expect(() => assertRevisionFidelity({source:plain,intended:bold,output:marked})).not.toThrow();
});

// @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
test('refuses both untracked loss and missing intended content', () => {
  for (const output of [parts(paragraphWithText('After')),parts(tracked.replace('After','Wrong'))]) {
    try { assertRevisionFidelity({source:parts(paragraphWithText('Before')),intended:parts(paragraphWithText('After')),output}); throw Error('guard accepted broken revision'); }
    catch(error) { expect(error).toBeInstanceOf(RevisionFidelityViolation); expect(error).toMatchObject({code:'REVISION_FIDELITY_VIOLATION',failures:expect.arrayContaining([expect.objectContaining({part:'word/document.xml',location:expect.stringContaining('$')})])}); }
  }
});

// @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
test('refuses a lost note body or drawing even when visible body text is unchanged', () => {
  const body = '<w:p><w:r><w:t>Text</w:t><w:footnoteReference w:id="7"/></w:r></w:p>';
  const source = parts(body, {'word/footnotes.xml':`<w:footnotes xmlns:w="${W}"><w:footnote w:id="7">${paragraphWithText('Note body')}</w:footnote></w:footnotes>`});
  expect(() => assertRevisionFidelity({source,intended:source,output:parts(body)})).toThrow(RevisionFidelityViolation);
  const drawing = parts('<w:p><w:r><w:t>Text</w:t><w:drawing/></w:r></w:p>');
  expect(() => assertRevisionFidelity({source:drawing,intended:drawing,output:parts(paragraphWithText('Text'))})).toThrow(RevisionFidelityViolation);
  const object = parts('<w:p><w:r><w:object r:id="rId7"/></w:r></w:p>', {
    'word/_rels/document.xml.rels':'<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId7" Type="object" Target="embeddings/object.bin"/></Relationships>',
    '@binary:word/embeddings/object.bin':'source-object-digest',
  });
  expect(() => assertRevisionFidelity({source:object,intended:object,output:object})).not.toThrow();
  const missing = {...object}; delete missing['@binary:word/embeddings/object.bin'];
  expect(() => assertRevisionFidelity({source:object,intended:object,output:missing})).toThrow(RevisionFidelityViolation);
});

// @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
test('skips projection only on an explicit false flag', () => {
  expect(() => assertRevisionFidelity({source:parts(paragraphWithText('Before')),intended:parts(paragraphWithText('After')),output:parts(paragraphWithText('After'))},{enabled:false})).not.toThrow();
});

// @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
test('keeps the mandatory empty-story paragraph equivalent to an empty body, but preserves nonempty topology', () => {
  const empty = parts(''), placeholder = parts('<w:p/>');
  expect(() => assertRevisionFidelity({source:empty,intended:empty,output:placeholder})).not.toThrow();
  expect(() => assertRevisionFidelity({source:parts('<w:p/><w:p/>'),intended:empty,output:placeholder})).toThrow(RevisionFidelityViolation);
});
// @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
test('refuses loss of a content-control shell even if its text survives', () => {
  const controlled = parts('<w:sdt><w:sdtPr><w:tag w:val="Guard control"/></w:sdtPr><w:sdtContent>'+paragraphWithText('Kept')+'</w:sdtContent></w:sdt>');
  expect(() => assertRevisionFidelity({source:controlled,intended:controlled,output:parts(paragraphWithText('Kept'))})).toThrow(RevisionFidelityViolation);
});

// Decimal note IDs have a value space independent of their lexical spelling.
// @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
test('resolves note references whose decimal IDs use different legal lexical forms', () => {
  const body = '<w:p><w:r><w:footnoteReference w:id="+007"/></w:r></w:p>';
  const source = parts(body, {'word/footnotes.xml':`<w:footnotes xmlns:w="${W}"><w:footnote w:id=" 7 ">${paragraphWithText('Note')}</w:footnote></w:footnotes>`});
  const output = parts(body.replace('+007','7'), {'word/footnotes.xml':source['word/footnotes.xml']});
  expect(() => assertRevisionFidelity({source,intended:source,output})).not.toThrow();
  const wrong = {...output,'word/footnotes.xml':source['word/footnotes.xml'].replace('Note','Lost')};
  expect(() => assertRevisionFidelity({source,intended:source,output:wrong})).toThrow(RevisionFidelityViolation);
});

// @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
test('detects loss of field instructions, hyperlinks, and inline controls with unchanged text', () => {
  const text = '<w:r><w:t>Kept</w:t></w:r>';
  const plain = parts('<w:p>' + text + '</w:p>');
  for (const markup of [
    '<w:fldSimple w:instr=" PAGE ">' + text + '</w:fldSimple>',
    '<w:hyperlink w:anchor="destination">' + text + '</w:hyperlink>',
    '<w:sdt><w:sdtPr/><w:sdtContent>' + text + '</w:sdtContent></w:sdt>',
  ]) {
    const original = parts('<w:p>' + markup + '</w:p>');
    expect(() => assertRevisionFidelity({ source: original, intended: original, output: plain }))
      .toThrow(RevisionFidelityViolation);
  }
});

const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const linkRels = (target: string, more = '') =>
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
  `<Relationship Id="rId1" Type="${REL}/hyperlink" Target="${target}"/>${more}</Relationships>`;
const linkedText = (target: string) => parts(
  '<w:p><w:hyperlink r:id="rId1"><w:r><w:t>see there</w:t></w:r></w:hyperlink></w:p>',
  { 'word/_rels/document.xml.rels': linkRels(target) },
);
// The link is on the picture itself, and once more inside a part that the picture uses.
const linkedPicture = (target: string, inner = target) => parts(
  '<w:p><w:r><w:drawing><a:hlinkClick xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" r:id="rId1"/>' +
  '<c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" r:id="rId2"/></w:drawing></w:r></w:p>',
  {
    'word/_rels/document.xml.rels': linkRels(target, `<Relationship Id="rId2" Type="${REL}/chart" Target="charts/chart1.xml"/>`),
    'word/charts/chart1.xml': `<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:r="${REL}" r:id="rId1"/>`,
    'word/charts/_rels/chart1.xml.rels': linkRels(inner),
  },
);

/**
 * A link whose relationship target is `#name` leads to a bookmark in the same
 * document. It was resolved as a package path, which refuses `#`, so every
 * edit of such a document failed (#2062).
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.22
 */
test('compares a link to a bookmark by its name, on text and on a picture', () => {
  for (const linked of [linkedText, linkedPicture]) {
    const source = linked('#bmk1');
    expect(() => assertRevisionFidelity({ source, intended: source, output: linked('#bmk1') })).not.toThrow();
    expect(() => assertRevisionFidelity({ source, intended: source, output: linked('#bmk2') })).toThrow(RevisionFidelityViolation);
    expect(() => assertRevisionFidelity({ source, intended: source, output: linked('styles.xml') })).toThrow(RevisionFidelityViolation);
  }
  const source = linkedPicture('#bmk1');
  expect(() => assertRevisionFidelity({ source, intended: source, output: linkedPicture('#bmk1', '#bmk2') })).toThrow(RevisionFidelityViolation);
});

// @conformance ECMA-376 edition 5, Part 1 § 17.16.22
test('the kind of relationship and its mode count, not only the spelling of the target', () => {
  const source = linkedText('#bmk1');
  const image = { ...source, 'word/_rels/document.xml.rels': source['word/_rels/document.xml.rels']!.replace(`${REL}/hyperlink`, `${REL}/image`) };
  expect(() => assertRevisionFidelity({ source, intended: source, output: image })).toThrow(RevisionFidelityViolation);
  const external = { ...source, 'word/_rels/document.xml.rels': source['word/_rels/document.xml.rels']!.replace('Target="#bmk1"', 'Target="#bmk1" TargetMode="External"') };
  expect(() => assertRevisionFidelity({ source, intended: source, output: external })).toThrow(RevisionFidelityViolation);
});

// @conformance ECMA-376 edition 5, Part 1 § 17.16.22
test('still refuses a target that is a path with a bookmark or an unsafe path', () => {
  for (const target of ['media/image1.png#bmk1', ' #bmk1', '%23bmk1', '../../outside.xml', 'a%2Fb.xml', 'C:/file.xml', '']) {
    for (const linked of [linkedText, linkedPicture]) {
      const source = linked(target);
      expect(() => assertRevisionFidelity({ source, intended: source, output: source }), target).toThrow(RevisionFidelityViolation);
    }
  }
});

// @conformance ECMA-376 edition 5, Part 1 § 17.16.22
test('refuses a link, in the text or in a linked part, whose relationship is gone', () => {
  const rels = (inner: string) => `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${inner}</Relationships>`;
  const link = `<Relationship Id="rId7" Type="${REL}/hyperlink" Target="#bmk1"/>`;
  const inText = (inner: string) => parts('<w:p><w:hyperlink r:id="rId7"><w:r><w:t>there</w:t></w:r></w:hyperlink></w:p>', {
    'word/_rels/document.xml.rels': rels(inner),
  });
  const inChart = (inner: string) => parts('<w:p><w:r><w:drawing r:id="rId1"/></w:r></w:p>', {
    'word/_rels/document.xml.rels': rels(`<Relationship Id="rId1" Type="${REL}/chart" Target="chart.xml"/>`),
    'word/chart.xml': `<chart xmlns:r="${REL}" r:id="rId7"/>`,
    'word/_rels/chart.xml.rels': rels(inner),
  });
  for (const document of [inText, inChart]) {
    const [kept, lost] = [document(link), document('')];
    expect(() => assertRevisionFidelity({ source: kept, intended: kept, output: kept })).not.toThrow();
    expect(() => assertRevisionFidelity({ source: kept, intended: kept, output: lost })).toThrow(RevisionFidelityViolation);
  }
});

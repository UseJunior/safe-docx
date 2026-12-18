import { describe, expect, test } from 'vitest';
import { parseXml, serializeXml } from './xml.js';
import { DocxDocument } from './document.js';
import { DocxZip } from './zip.js';
import { buildDocxFromBodyXml } from '../testing/ooxml-fixtures.js';
import {
  classifyRevisionStory,
  extractDefinitionRevisions,
  extractRevisions,
} from './extract_revisions.js';
import { listStylePropertyChanges } from './style_revisions.js';

// #1643: revision inspection read only the document body. These cover the
// story-agnostic extraction (headers, footers, notes, comments: paragraphs
// without a session bookmark), the definition-part records, and the
// DocxDocument accessors that hand inspection the same parts accept/reject
// resolve.
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

const REV = (id: number, author = 'Editor') => `w:id="${id}" w:author="${author}" w:date="2026-01-01T00:00:00Z"`;

const FOOTER_XML =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:ftr xmlns:w="${W}">` +
  '<w:p><w:r><w:t>Unchanged footer line</w:t></w:r></w:p>' +
  `<w:p><w:r><w:t>Page </w:t></w:r><w:del ${REV(11)}><w:r><w:delText>one</w:delText></w:r></w:del>` +
  `<w:ins ${REV(12)}><w:r><w:t>two</w:t></w:r></w:ins></w:p>` +
  '<w:tbl><w:tr><w:trPr>' + `<w:ins ${REV(13)}/>` + '</w:trPr>' +
  '<w:tc><w:p><w:r><w:t>Cell</w:t></w:r></w:p></w:tc></w:tr></w:tbl>' +
  '</w:ftr>';

const STYLES_XML =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="${W}">` +
  '<w:docDefaults>' +
  `<w:rPrDefault><w:rPr><w:sz w:val="22"/><w:rPrChange ${REV(21)}><w:rPr><w:sz w:val="20"/></w:rPr></w:rPrChange></w:rPr></w:rPrDefault>` +
  '</w:docDefaults>' +
  '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/>' +
  `<w:rPr><w:b/><w:rPrChange ${REV(22)}><w:rPr/></w:rPrChange></w:rPr>` +
  '</w:style>' +
  '<w:style w:type="table" w:styleId="Grid"><w:name w:val="Grid"/>' +
  '<w:tblStylePr w:type="firstRow">' +
  `<w:tcPr><w:noWrap/><w:tcPrChange ${REV(23)}><w:tcPr/></w:tcPrChange></w:tcPr>` +
  '</w:tblStylePr>' +
  '</w:style>' +
  '</w:styles>';

const NUMBERING_XML =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:numbering xmlns:w="${W}">` +
  '<w:abstractNum w:abstractNumId="4"><w:lvl w:ilvl="0"><w:start w:val="1"/>' +
  `<w:pPr><w:ind w:left="720"/><w:pPrChange ${REV(31)}><w:pPr><w:ind w:left="360"/></w:pPr></w:pPrChange></w:pPr>` +
  '</w:lvl></w:abstractNum>' +
  '<w:num w:numId="7"><w:abstractNumId w:val="4"/><w:lvlOverride w:ilvl="1"><w:lvl w:ilvl="1">' +
  `<w:rPr><w:b/><w:rPrChange ${REV(32)}><w:rPr/></w:rPrChange></w:rPr>` +
  '</w:lvl></w:lvlOverride></w:num>' +
  '</w:numbering>';

async function buildPackage(): Promise<Buffer> {
  const zip = await DocxZip.load(await buildDocxFromBodyXml(
    '<w:p><w:pPr><w:sectPr><w:footerReference w:type="default" r:id="rIdFooter"/></w:sectPr></w:pPr><w:r><w:t>Body</w:t></w:r></w:p>',
    [],
    { namespaces: { r: REL } },
  ));
  zip.writeText('word/footer1.xml', FOOTER_XML);
  // An orphan footer no section selects: accept/reject leave it alone, so
  // inspection must not report it either.
  zip.writeText('word/footer9.xml', FOOTER_XML);
  zip.writeText('word/styles.xml', STYLES_XML);
  zip.writeText('word/numbering.xml', NUMBERING_XML);
  const rels = (await zip.readText('word/_rels/document.xml.rels')).replace('</Relationships>',
    `<Relationship Id="rIdFooter" Type="${REL}/footer" Target="footer1.xml"/>` +
    `<Relationship Id="rIdStyles" Type="${REL}/styles" Target="styles.xml"/>` +
    `<Relationship Id="rIdNumbering" Type="${REL}/numbering" Target="numbering.xml"/></Relationships>`);
  zip.writeText('word/_rels/document.xml.rels', rels);
  return zip.toBuffer();
}

describe('revision extraction across stories (#1643)', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  // @conformance ECMA-376 edition 5, Part 1 § 17.7.4.17
  // @conformance ECMA-376 edition 5, Part 1 § 17.9.6
  test('extracts a footer story without session bookmarks, with before/after text and part tags', () => {
    const footer = parseXml(FOOTER_XML);
    const before = FOOTER_XML;
    const result = extractRevisions(footer, [], { part: 'word/footer1.xml' });

    expect(result.total_changes).toBe(2);
    const [paragraph, row] = result.changes;
    expect(paragraph).toMatchObject({
      para_id: null,
      part: 'word/footer1.xml',
      story: 'footer',
      before_text: 'Page one',
      after_text: 'Page two',
    });
    expect(paragraph!.revisions.map((r) => r.type)).toEqual(['INSERTION', 'DELETION']);
    expect(row).toMatchObject({ scope: 'row', para_id: null, story: 'footer', before_text: '', after_text: 'Cell' });
    expect(row!.revisions[0]).toMatchObject({ type: 'ROW_INSERTION', id: '13' });
    // The caller's DOM is untouched (paragraph stamps live on an internal copy).
    expect(serializeXml(footer)).not.toContain('extract-revisions');
    expect(before).toBe(FOOTER_XML);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  // @conformance ECMA-376 edition 5, Part 1 § 17.7.4.17
  // @conformance ECMA-376 edition 5, Part 1 § 17.9.6
  test('leaves records untagged when no part is named, and honors an explicit story', () => {
    const untagged = extractRevisions(parseXml(FOOTER_XML), []);
    expect(untagged.changes[0]).not.toHaveProperty('part');
    expect(untagged.changes[0]).not.toHaveProperty('story');
    const explicit = extractRevisions(parseXml(FOOTER_XML), [], { part: 'word/x.xml', story: 'header' });
    expect(explicit.changes[0]).toMatchObject({ part: 'word/x.xml', story: 'header' });
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  // @conformance ECMA-376 edition 5, Part 1 § 17.7.4.17
  // @conformance ECMA-376 edition 5, Part 1 § 17.9.6
  test('reports table, cell, row-exception, section and range revisions that sit outside any paragraph', () => {
    const body = (inner: string) => parseXml(`<w:document xmlns:w="${W}"><w:body>${inner}</w:body></w:document>`);
    const cell = (text: string, tcPr = '') => `<w:tc>${tcPr ? `<w:tcPr>${tcPr}</w:tcPr>` : ''}<w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
    const doc = body(
      '<w:tbl>' +
      `<w:tblPr><w:tblW w:w="0" w:type="auto"/><w:tblPrChange ${REV(41)}><w:tblPr/></w:tblPrChange></w:tblPr>` +
      `<w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/><w:tblGridChange ${REV(42)}><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid></w:tblGridChange></w:tblGrid>` +
      `<w:tr><w:tblPrEx><w:tblW w:w="0" w:type="auto"/><w:tblPrExChange ${REV(43)}><w:tblPrEx/></w:tblPrExChange></w:tblPrEx>` +
      cell('Kept', `<w:tcPrChange ${REV(44)}><w:tcPr/></w:tcPrChange>`) +
      cell('New cell', `<w:cellIns ${REV(45)}/>`) +
      '</w:tr><w:tr>' +
      cell('Old cell', `<w:cellDel ${REV(46)}/>`) +
      cell('Merged', `<w:cellMerge ${REV(47)} w:vMerge="cont"/>`) +
      '</w:tr></w:tbl>' +
      `<w:customXmlInsRangeStart ${REV(48)}/><w:p><w:r><w:t>In range</w:t></w:r></w:p><w:customXmlInsRangeEnd w:id="48"/>` +
      `<w:p><w:customXmlDelRangeStart ${REV(49)}/><w:r><w:t>Inline</w:t></w:r><w:customXmlDelRangeEnd w:id="49"/></w:p>` +
      `<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:sectPrChange ${REV(50)}><w:sectPr/></w:sectPrChange></w:sectPr>`,
    );
    const changes = extractRevisions(doc, [], { part: 'word/document.xml' }).changes;
    const summary = changes.map((c) => [c.scope ?? 'paragraph', c.revisions.map((r) => `${r.type}:${r.id}`).join(','), c.before_text, c.after_text]);
    expect(summary).toEqual([
      ['table', 'FORMAT_CHANGE:41,FORMAT_CHANGE:42', '', ''],
      ['row', 'FORMAT_CHANGE:43', 'Kept', 'Kept\tNew cell'],
      ['cell', 'FORMAT_CHANGE:44', 'Kept', 'Kept'],
      ['cell', 'CELL_INSERTION:45', '', 'New cell'],
      ['cell', 'CELL_DELETION:46', 'Old cell', ''],
      ['cell', 'FORMAT_CHANGE:47', 'Merged', 'Merged'],
      ['range', 'INSERTION:48', '', ''],
      ['paragraph', 'DELETION:49', 'Inline', 'Inline'],
      ['section', 'FORMAT_CHANGE:50', '', ''],
    ]);
    for (const change of changes) expect(change).toMatchObject({ part: 'word/document.xml', story: 'body' });
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  // @conformance ECMA-376 edition 5, Part 1 § 17.7.4.17
  // @conformance ECMA-376 edition 5, Part 1 § 17.9.6
  test('reports block-level insertion, deletion and move wrappers once, with their text', () => {
    const doc = parseXml(`<w:document xmlns:w="${W}"><w:body>` +
      `<w:ins ${REV(81)}><w:r><w:t>Added</w:t></w:r></w:ins>` +
      `<w:del ${REV(82)}><w:r><w:delText>Gone</w:delText></w:r></w:del>` +
      `<w:moveTo ${REV(83)}><w:r><w:rPr><w:b/><w:rPrChange ${REV(85)}><w:rPr/></w:rPrChange></w:rPr><w:t>Moved</w:t></w:r></w:moveTo>` +
      '<w:p><w:r><w:t>Plain</w:t></w:r></w:p>' +
      '<w:tbl><w:tr><w:trPr>' + `<w:del ${REV(84)}/>` + '</w:trPr><w:tc><w:p><w:r><w:t>Row</w:t></w:r></w:p></w:tc></w:tr></w:tbl>' +
      '</w:body></w:document>');
    const changes = extractRevisions(doc, []).changes;
    expect(changes.map((c) => [c.scope, c.revisions.map((r) => `${r.type}:${r.id}:${r.text}`)])).toEqual([
      ['block', ['INSERTION:81:Added']],
      ['block', ['DELETION:82:Gone']],
      ['block', ['MOVE_TO:83:Moved', 'FORMAT_CHANGE:85:']],
      ['row', ['ROW_DELETION:84:Row']],
    ]);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  // @conformance ECMA-376 edition 5, Part 1 § 17.7.4.17
  // @conformance ECMA-376 edition 5, Part 1 § 17.9.6
  test('finds a surviving row through its own stamp when reject merges its first paragraph away', () => {
    const row = '<w:tbl><w:tr><w:trPr>' + `<w:trPrChange ${REV(61)}><w:trPr/></w:trPrChange>` + '</w:trPr><w:tc>' +
      `<w:p><w:pPr><w:rPr><w:ins ${REV(62)}/></w:rPr></w:pPr><w:r><w:t xml:space="preserve">Left </w:t></w:r></w:p>` +
      '<w:p><w:r><w:t>Right</w:t></w:r></w:p></w:tc></w:tr></w:tbl>';
    const header = parseXml(`<w:hdr xmlns:w="${W}">${row}</w:hdr>`);
    const record = extractRevisions(header, [], { part: 'word/header1.xml' }).changes.find((c) => c.scope === 'row');
    expect(record).toMatchObject({ para_id: null, story: 'header', before_text: 'Left Right', after_text: 'Left \nRight' });
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  // @conformance ECMA-376 edition 5, Part 1 § 17.7.4.17
  // @conformance ECMA-376 edition 5, Part 1 § 17.9.6
  test('reports each revision inside a text box once, under the text box paragraph, table or cell that owns it', () => {
    const textBox = (inner: string) =>
      `<w:p><w:r><w:t>Outer</w:t></w:r><w:r><w:pict><w:txbxContent>${inner}</w:txbxContent></w:pict></w:r></w:p>`;
    const cases: Array<[string, string, string[]]> = [
      ['inline insertion', `<w:p><w:r><w:t>In box</w:t></w:r><w:ins ${REV(71)}><w:r><w:t> more</w:t></w:r></w:ins></w:p>`, ['paragraph:INSERTION:71']],
      ['inline custom XML range', `<w:p><w:customXmlInsRangeStart ${REV(72)}/><w:r><w:t>Ranged</w:t></w:r><w:customXmlInsRangeEnd w:id="72"/></w:p>`, ['paragraph:INSERTION:72']],
      ['cell property change',
        `<w:tbl><w:tr><w:tc><w:tcPr><w:tcW w:w="0" w:type="auto"/><w:tcPrChange ${REV(73)}><w:tcPr/></w:tcPrChange></w:tcPr><w:p><w:r><w:t>Cell</w:t></w:r></w:p></w:tc></w:tr></w:tbl><w:p/>`,
        ['cell:FORMAT_CHANGE:73']],
      ['custom XML range in a cell',
        `<w:tbl><w:tr><w:tc><w:customXmlInsRangeStart ${REV(75)}/><w:customXml w:element="x"><w:p><w:r><w:t>Tagged</w:t></w:r></w:p></w:customXml><w:customXmlInsRangeEnd w:id="75"/></w:tc></w:tr></w:tbl><w:p/>`,
        ['range:INSERTION:75']],
      ['block-level insertion directly in the text box',
        `<w:ins ${REV(77)}><w:r><w:t>Loose</w:t></w:r></w:ins><w:p><w:r><w:t>Keep</w:t></w:r></w:p>`,
        ['block:INSERTION:77']],
      ['custom XML range directly in the text box',
        `<w:customXmlInsRangeStart ${REV(78)}/><w:customXml w:element="x"><w:p><w:r><w:t>Tagged</w:t></w:r></w:p></w:customXml><w:customXmlInsRangeEnd w:id="78"/>`,
        ['range:INSERTION:78']],
      ['block-level insertion in a cell',
        `<w:tbl><w:tr><w:tc><w:ins ${REV(76)}><w:r><w:t>Loose</w:t></w:r></w:ins><w:p/></w:tc></w:tr></w:tbl><w:p/>`,
        ['block:INSERTION:76']],
      ['table grid change',
        `<w:tbl><w:tblGrid><w:gridCol w:w="10"/><w:tblGridChange ${REV(74)}><w:tblGrid/></w:tblGridChange></w:tblGrid><w:tr><w:tc><w:p/></w:tc></w:tr></w:tbl><w:p/>`,
        ['table:FORMAT_CHANGE:74']],
    ];
    for (const [, inner, expected] of cases) {
      for (const root of ['document', 'comments']) {
        const xml = root === 'document'
          ? `<w:document xmlns:w="${W}"><w:body>${textBox(inner)}</w:body></w:document>`
          : `<w:comments xmlns:w="${W}"><w:comment w:id="0" w:author="R">${textBox(inner)}</w:comment></w:comments>`;
        const changes = extractRevisions(parseXml(xml), []).changes;
        expect(changes.flatMap((c) => c.revisions.map((r) => `${c.scope ?? 'paragraph'}:${r.type}:${r.id}`))).toEqual(expected);
      }
    }
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  // @conformance ECMA-376 edition 5, Part 1 § 17.7.4.17
  // @conformance ECMA-376 edition 5, Part 1 § 17.9.6
  test('a block wrapper leaves the formatting changes of a paragraph it contains to that paragraph', () => {
    const bold = `<w:r><w:rPr><w:b/><w:rPrChange ${REV(93)}><w:rPr/></w:rPrChange></w:rPr><w:t>Bold</w:t></w:r>`;
    const shapes = [
      // A wrapped run holding a text box whose paragraph carries the change.
      `<w:ins ${REV(91)}><w:r><w:pict><w:txbxContent><w:p>${bold}</w:p></w:txbxContent></w:pict></w:r></w:ins><w:p><w:r><w:t>Keep</w:t></w:r></w:p>`,
      // A wrapper directly around a paragraph.
      `<w:ins ${REV(91)}><w:p>${bold}</w:p></w:ins><w:p><w:r><w:t>Keep</w:t></w:r></w:p>`,
    ];
    for (const shape of shapes) {
      for (const root of ['document', 'comments']) {
        const xml = root === 'document'
          ? `<w:document xmlns:w="${W}"><w:body>${shape}</w:body></w:document>`
          : `<w:comments xmlns:w="${W}"><w:comment w:id="0" w:author="R">${shape}</w:comment></w:comments>`;
        const changes = extractRevisions(parseXml(xml), []).changes;
        expect(changes.flatMap((c) => c.revisions.map((r) => `${c.scope ?? 'paragraph'}:${r.type}:${r.id}`)))
          .toEqual(['block:INSERTION:91', 'paragraph:FORMAT_CHANGE:93']);
      }
    }
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  // @conformance ECMA-376 edition 5, Part 1 § 17.7.4.17
  // @conformance ECMA-376 edition 5, Part 1 § 17.9.6
  test('reports run property changes and rows that no paragraph owns, at block level and in a text box', () => {
    const M = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
    const change = (id: number) => `<w:rPr><w:b/><w:rPrChange ${REV(id)}><w:rPr/></w:rPrChange></w:rPr>`;
    const math = `<m:oMathPara xmlns:m="${M}"><m:oMath><m:r>${change(101)}<m:t>x</m:t></m:r></m:oMath></m:oMathPara>`;
    const sdt = `<w:sdt><w:sdtEndPr>${change(102)}</w:sdtEndPr><w:sdtContent><w:p><w:r><w:t>Keep</w:t></w:r></w:p></w:sdtContent></w:sdt>`;
    const textBox = (inner: string) =>
      `<w:p><w:r><w:t>Outer</w:t></w:r><w:r><w:pict><w:txbxContent>${inner}</w:txbxContent></w:pict></w:r></w:p>`;
    const emptyRow = `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="100"/></w:tblGrid><w:tr><w:trPr><w:ins ${REV(103)}/></w:trPr></w:tr></w:tbl>`;
    const cases: Array<[string, string[]]> = [
      [math, ['block:FORMAT_CHANGE:101']],
      [textBox(math), ['block:FORMAT_CHANGE:101']],
      [sdt, ['block:FORMAT_CHANGE:102']],
      [textBox(sdt), ['block:FORMAT_CHANGE:102']],
      [emptyRow, ['row:ROW_INSERTION:103']],
      // Inside a block wrapper, the wrapper's record keeps the change.
      [`<w:ins ${REV(104)}>${math}</w:ins>`, ['block:INSERTION:104', 'block:FORMAT_CHANGE:101']],
    ];
    for (const [content, expected] of cases) {
      for (const root of ['document', 'comments']) {
        const body = `${content}<w:p><w:r><w:t>Tail</w:t></w:r></w:p>`;
        const xml = root === 'document'
          ? `<w:document xmlns:w="${W}"><w:body>${body}</w:body></w:document>`
          : `<w:comments xmlns:w="${W}"><w:comment w:id="0" w:author="R">${body}</w:comment></w:comments>`;
        const changes = extractRevisions(parseXml(xml), []).changes;
        expect(changes.flatMap((c) => c.revisions.map((r) => `${c.scope ?? 'paragraph'}:${r.type}:${r.id}`))).toEqual(expected);
      }
    }
    const row = extractRevisions(parseXml(`<w:document xmlns:w="${W}"><w:body>${emptyRow}<w:p/></w:body></w:document>`), []).changes[0];
    expect(row).toMatchObject({ para_id: null, scope: 'row', before_text: '', after_text: '' });
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  // @conformance ECMA-376 edition 5, Part 1 § 17.7.4.17
  // @conformance ECMA-376 edition 5, Part 1 § 17.9.6
  test('classifies story parts by root element', () => {
    const root = (name: string) => parseXml(`<w:${name} xmlns:w="${W}"/>`);
    expect(classifyRevisionStory(root('document'))).toBe('body');
    expect(classifyRevisionStory(root('hdr'))).toBe('header');
    expect(classifyRevisionStory(root('ftr'))).toBe('footer');
    expect(classifyRevisionStory(root('footnotes'))).toBe('footnote');
    expect(classifyRevisionStory(root('endnotes'))).toBe('endnote');
    expect(classifyRevisionStory(root('comments'))).toBe('comment');
    expect(classifyRevisionStory(root('glossaryDocument'))).toBe('glossary');
    expect(classifyRevisionStory(root('styles'))).toBeNull();
    expect(classifyRevisionStory(parseXml('<other/>'))).toBeNull();
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  // @conformance ECMA-376 edition 5, Part 1 § 17.7.4.17
  // @conformance ECMA-376 edition 5, Part 1 § 17.9.6
  test('lists style property changes with their host and style id', () => {
    const changes = listStylePropertyChanges(parseXml(STYLES_XML));
    expect(changes.map((c) => [c.containerName, c.hostKind, c.styleId ?? null, c.tableStyleCondition ?? null])).toEqual([
      ['rPr', 'rPrDefault', null, null],
      ['rPr', 'style', 'Normal', null],
      ['tcPr', 'tblStylePr', 'Grid', 'firstRow'],
    ]);
    expect(listStylePropertyChanges(parseXml(STYLES_XML), { filter: (el) => el.getAttributeNS(W, 'id') === '22' })).toHaveLength(1);
    expect(listStylePropertyChanges(parseXml(`<w:numbering xmlns:w="${W}"/>`))).toEqual([]);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  // @conformance ECMA-376 edition 5, Part 1 § 17.7.4.17
  // @conformance ECMA-376 edition 5, Part 1 § 17.9.6
  test('reports style and numbering definition records as scope "definition"', () => {
    const records = extractDefinitionRevisions({
      styles: { part: 'word/styles.xml', doc: parseXml(STYLES_XML) },
      numbering: { part: 'word/numbering.xml', doc: parseXml(NUMBERING_XML) },
    });
    expect(records.map((r) => [r.story, r.definition])).toEqual([
      ['style_definitions', { kind: 'document_defaults', property: 'rPr' }],
      ['style_definitions', { kind: 'style', property: 'rPr', style_id: 'Normal' }],
      ['style_definitions', { kind: 'table_style_condition', property: 'tcPr', style_id: 'Grid', condition: 'firstRow' }],
      ['numbering_definitions', { kind: 'numbering_level', property: 'pPr', ilvl: '0', abstract_num_id: '4' }],
      ['numbering_definitions', { kind: 'numbering_level', property: 'rPr', ilvl: '1', num_id: '7' }],
    ]);
    for (const record of records) {
      expect(record).toMatchObject({ para_id: null, scope: 'definition', before_text: '', after_text: '', comments: [] });
      expect(record.revisions).toHaveLength(1);
      expect(record.revisions[0]).toMatchObject({ type: 'FORMAT_CHANGE', author: 'Editor' });
    }
    expect(records[0]!.part).toBe('word/styles.xml');
    expect(records[3]!.part).toBe('word/numbering.xml');
    expect(extractDefinitionRevisions({})).toEqual([]);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  // @conformance ECMA-376 edition 5, Part 1 § 17.7.4.17
  // @conformance ECMA-376 edition 5, Part 1 § 17.9.6
  test('DocxDocument hands inspection the stories and definition parts accept/reject resolve', async () => {
    const doc = await DocxDocument.load(await buildPackage());
    const stories = await doc.getRevisionStoryClones();
    expect(stories.map((s) => s.part)).toEqual(['word/document.xml', 'word/footer1.xml']);
    const defs = doc.getRevisionDefinitionPartClones();
    expect(defs.styles?.part).toBe('word/styles.xml');
    expect(defs.numbering?.part).toBe('word/numbering.xml');
    // Clones: mutating them does not reach the document.
    defs.styles!.doc.documentElement.removeChild(defs.styles!.doc.documentElement.firstChild!);
    expect(listStylePropertyChanges(doc.getRevisionDefinitionPartClones().styles!.doc)).toHaveLength(3);

    const bare = await DocxDocument.load(await buildDocxFromBodyXml('<w:p><w:r><w:t>Body</w:t></w:r></w:p>'));
    expect(bare.getRevisionDefinitionPartClones()).toEqual({ styles: null, numbering: null });
  });
});

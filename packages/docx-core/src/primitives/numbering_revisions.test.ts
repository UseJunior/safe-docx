import { describe, expect, test } from 'vitest';
import { parseXml } from './xml.js';
import { DocxDocument } from './document.js';
import { DocxZip } from './zip.js';
import { buildDocxFromBodyXml } from '../testing/ooxml-fixtures.js';
import { inferStartingRevisionIdState } from './track-changes-emitter.js';
import {
  acceptNumberingPropertyChanges,
  listNumberingPropertyChanges,
  rejectNumberingPropertyChanges,
} from './numbering_revisions.js';

// #1644: package-level accept/reject never visited word/numbering.xml, so a
// Word-authored (or compared) list-level indent or number-format change
// survived Reject All, and Accept All left the change records behind.
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

const REV = (id: number, author = 'Word User') => `w:id="${id}" w:author="${author}" w:date="2026-01-01T00:00:00Z"`;

/**
 * A numbering part shaped the way Word writes one after a tracked "Adjust
 * List Indents" / number-font change: the records sit last in a level's
 * `w:pPr` and `w:rPr`. Current properties are the revised side; each snapshot
 * is the original side. Level 1 gained run properties (empty snapshot), and
 * the override level of numId 2 carries its own record.
 */
const NUMBERING_XML =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:numbering xmlns:w="${W}">` +
  '<w:abstractNum w:abstractNumId="0"><w:nsid w:val="1A2B3C4D"/><w:multiLevelType w:val="hybridMultilevel"/>' +
  '<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="(%1)"/><w:lvlJc w:val="left"/>' +
  `<w:pPr><w:ind w:left="2880" w:hanging="720"/><w:pPrChange ${REV(9001)}><w:pPr><w:ind w:left="1800" w:hanging="360"/></w:pPr></w:pPrChange></w:pPr>` +
  `<w:rPr><w:b/><w:rPrChange ${REV(9002)}><w:rPr><w:i/></w:rPr></w:rPrChange></w:rPr>` +
  '</w:lvl>' +
  '<w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="lowerLetter"/><w:lvlText w:val="%2."/><w:lvlJc w:val="left"/>' +
  '<w:pPr><w:ind w:left="1440" w:hanging="360"/></w:pPr>' +
  `<w:rPr><w:u w:val="single"/><w:rPrChange ${REV(9003)}><w:rPr/></w:rPrChange></w:rPr>` +
  '</w:lvl>' +
  '</w:abstractNum>' +
  '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>' +
  '<w:num w:numId="2"><w:abstractNumId w:val="0"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="3"/>' +
  '<w:lvl w:ilvl="0"><w:start w:val="3"/><w:numFmt w:val="upperRoman"/><w:lvlText w:val="%1)"/>' +
  `<w:pPr><w:ind w:left="720" w:hanging="360"/><w:pPrChange ${REV(9004)}><w:pPr><w:ind w:left="360" w:hanging="360"/></w:pPr></w:pPrChange></w:pPr>` +
  '</w:lvl></w:lvlOverride></w:num>' +
  '</w:numbering>';

const CHANGE_NAMES = ['pPrChange', 'rPrChange'];

function children(element: Element | null | undefined): Element[] {
  return element ? Array.from(element.childNodes).filter((n): n is Element => n.nodeType === 1) : [];
}

function wChild(element: Element | null | undefined, localName: string): Element | undefined {
  return children(element).find((c) => c.namespaceURI === W && c.localName === localName);
}

/** Order-insensitive `localName[attr=value]` listing of a property container's children. */
function props(container: Element | undefined): string[] {
  return children(container).map((c) => {
    const attrs = Array.from(c.attributes).map((a) => `${a.localName}=${a.value}`).sort().join(',');
    return `${c.localName}[${attrs}]`;
  }).sort();
}

function abstractLevel(root: Element, ilvl: string): Element {
  const abstractNum = children(root).find((c) => c.localName === 'abstractNum')!;
  const found = children(abstractNum).find((c) => c.localName === 'lvl' && c.getAttributeNS(W, 'ilvl') === ilvl);
  if (!found) throw new Error(`missing level ${ilvl}`);
  return found;
}

function overrideLevel(root: Element): Element {
  const num = children(root).find((c) => c.localName === 'num' && c.getAttributeNS(W, 'numId') === '2')!;
  return wChild(wChild(num, 'lvlOverride'), 'lvl')!;
}

function changeRecordCount(doc: Document): number {
  return CHANGE_NAMES.reduce((sum, name) => sum + doc.getElementsByTagNameNS(W, name).length, 0);
}

async function buildPackage(numberingXml = NUMBERING_XML, bodyXml = '<w:p><w:r><w:t>Body</w:t></w:r></w:p>'): Promise<Buffer> {
  const zip = await DocxZip.load(await buildDocxFromBodyXml(bodyXml));
  zip.writeText('word/numbering.xml', numberingXml);
  const rels = (await zip.readText('word/_rels/document.xml.rels')).replace('</Relationships>',
    `<Relationship Id="rIdNumbering" Type="${REL}/numbering" Target="numbering.xml"/></Relationships>`);
  zip.writeText('word/_rels/document.xml.rels', rels);
  return zip.toBuffer();
}

async function numberingAfter(buffer: Buffer): Promise<Document> {
  const zip = await DocxZip.load(buffer);
  return parseXml(await zip.readText('word/numbering.xml'));
}

describe('numbering-level revisions (#1644)', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.9.6
  // @conformance ECMA-376 edition 5, Part 1 § 17.9.22
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
  test('accept_changes keeps the revised level properties and drops every change record', async () => {
    const doc = await DocxDocument.load(await buildPackage());
    const result = await doc.acceptChanges();
    expect(result.propertyChangesResolved).toBe(4);

    const numbering = await numberingAfter((await doc.toBuffer()).buffer);
    const root = numbering.documentElement;
    expect(changeRecordCount(numbering)).toBe(0);
    expect(props(wChild(abstractLevel(root, '0'), 'pPr'))).toEqual(['ind[hanging=720,left=2880]']);
    expect(props(wChild(abstractLevel(root, '0'), 'rPr'))).toEqual(['b[]']);
    expect(props(wChild(abstractLevel(root, '1'), 'rPr'))).toEqual(['u[val=single]']);
    expect(props(wChild(overrideLevel(root), 'pPr'))).toEqual(['ind[hanging=360,left=720]']);
    // Level text and format have no revision record; they stay as written.
    expect(wChild(abstractLevel(root, '0'), 'lvlText')!.getAttributeNS(W, 'val')).toBe('(%1)');
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.9.6
  // @conformance ECMA-376 edition 5, Part 1 § 17.9.22
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
  test('reject restores the original level properties and drops every change record', async () => {
    const doc = await DocxDocument.load(await buildPackage());
    const result = await doc.rejectChanges();
    expect(result.propertyChangesReverted).toBe(4);

    const numbering = await numberingAfter((await doc.toBuffer()).buffer);
    const root = numbering.documentElement;
    expect(changeRecordCount(numbering)).toBe(0);
    expect(props(wChild(abstractLevel(root, '0'), 'pPr'))).toEqual(['ind[hanging=360,left=1800]']);
    expect(props(wChild(abstractLevel(root, '0'), 'rPr'))).toEqual(['i[]']);
    // An empty snapshot means the original level had no number-text run properties.
    expect(wChild(abstractLevel(root, '1'), 'rPr')).toBeUndefined();
    expect(props(wChild(overrideLevel(root), 'pPr'))).toEqual(['ind[hanging=360,left=360]']);
    // The restored containers keep CT_Lvl's element order.
    expect(children(abstractLevel(root, '0')).map((c) => c.localName))
      .toEqual(['start', 'numFmt', 'lvlText', 'lvlJc', 'pPr', 'rPr']);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.9.6
  // @conformance ECMA-376 edition 5, Part 1 § 17.9.22
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
  test('a numbering part without change records is left byte-identical', async () => {
    const plain = NUMBERING_XML.replace(/<w:(pPr|rPr)Change [^>]*>(?:<w:(?:pPr|rPr)\/>|<w:(?:pPr|rPr)>.*?<\/w:(?:pPr|rPr)>)<\/w:(?:pPr|rPr)Change>/gu, '');
    expect(plain).not.toContain('PrChange');
    const doc = await DocxDocument.load(await buildPackage(plain));
    expect((await doc.acceptChanges()).propertyChangesResolved).toBe(0);
    expect((await doc.rejectChanges()).propertyChangesReverted).toBe(0);
    const zip = await DocxZip.load((await doc.toBuffer()).buffer);
    expect(await zip.readText('word/numbering.xml')).toBe(plain);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.9.6
  // @conformance ECMA-376 edition 5, Part 1 § 17.9.22
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
  test('selective accept and reject resolve only the targeted numbering records', async () => {
    const accepted = await DocxDocument.load(await buildPackage());
    const acceptResult = await accepted.acceptAIEdits({ revisionIds: ['9002'] });
    expect(acceptResult.selectedIds).toEqual(['9002']);
    expect(acceptResult.result.propertyChangesResolved).toBe(1);
    let root = (await numberingAfter((await accepted.toBuffer()).buffer)).documentElement;
    expect(wChild(wChild(abstractLevel(root, '0'), 'rPr'), 'rPrChange')).toBeUndefined();
    expect(wChild(wChild(abstractLevel(root, '0'), 'pPr'), 'pPrChange')).toBeDefined();

    const rejected = await DocxDocument.load(await buildPackage());
    const rejectResult = await rejected.rejectAIEdits({ revisionIds: ['9001'] });
    expect(rejectResult.selectedIds).toEqual(['9001']);
    expect(rejectResult.result.propertyChangesReverted).toBe(1);
    root = (await numberingAfter((await rejected.toBuffer()).buffer)).documentElement;
    expect(props(wChild(abstractLevel(root, '0'), 'pPr'))).toEqual(['ind[hanging=360,left=1800]']);
    expect(wChild(wChild(abstractLevel(root, '0'), 'rPr'), 'rPrChange')).toBeDefined();
    expect(wChild(wChild(overrideLevel(root), 'pPr'), 'pPrChange')).toBeDefined();
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.9.6
  // @conformance ECMA-376 edition 5, Part 1 § 17.9.22
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
  test('an author selector keeps numbering and body records apart when an imported package reuses an id', async () => {
    const numberingXml =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:numbering xmlns:w="${W}">` +
      '<w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:lvlText w:val="%1."/>' +
      `<w:pPr><w:ind w:left="1440" w:hanging="360"/><w:pPrChange ${REV(7, 'ListAuthor')}><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:pPrChange></w:pPr>` +
      '</w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>';
    const build = () => buildPackage(numberingXml,
      `<w:p><w:ins ${REV(7, 'BodyAuthor')}><w:r><w:t>Kept</w:t></w:r></w:ins></w:p>`);
    const bodyText = async (doc: DocxDocument) => {
      const zip = await DocxZip.load((await doc.toBuffer()).buffer);
      const body = parseXml(await zip.readText('word/document.xml'));
      return Array.from(body.getElementsByTagNameNS(W, 't')).map((t) => t.textContent).join('');
    };

    const listOnly = await DocxDocument.load(await build());
    const listResult = await listOnly.rejectAIEdits({ author: 'ListAuthor' });
    expect(listResult.selectedIds).toEqual(['7']);
    expect(listResult.result.insertionsRemoved).toBe(0);
    expect(listResult.result.propertyChangesReverted).toBe(1);
    expect(await bodyText(listOnly)).toBe('Kept');
    let root = (await numberingAfter((await listOnly.toBuffer()).buffer)).documentElement;
    expect(props(wChild(abstractLevel(root, '0'), 'pPr'))).toEqual(['ind[hanging=360,left=720]']);

    const bodyOnly = await DocxDocument.load(await build());
    const bodyResult = await bodyOnly.rejectAIEdits({ author: 'BodyAuthor' });
    expect(bodyResult.result.insertionsRemoved).toBe(1);
    expect(bodyResult.result.propertyChangesReverted).toBe(0);
    root = (await numberingAfter((await bodyOnly.toBuffer()).buffer)).documentElement;
    expect(wChild(wChild(abstractLevel(root, '0'), 'pPr'), 'pPrChange')).toBeDefined();
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.9.6
  // @conformance ECMA-376 edition 5, Part 1 § 17.9.22
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
  test('new revision ids are seeded above the numbering records', async () => {
    const doc = await DocxDocument.load(await buildPackage());
    expect(inferStartingRevisionIdState(...await doc.getRevisionSeedDocuments()).nextId).toBe(9005);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.9.6
  // @conformance ECMA-376 edition 5, Part 1 § 17.9.22
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
  test('lists each record with the definition and level it revises', () => {
    const listed = listNumberingPropertyChanges(parseXml(NUMBERING_XML)).map((change) =>
      `${change.record.localName}:${change.abstractNumId ?? '-'}:${change.numId ?? '-'}:${change.ilvl}`);
    expect(listed.sort()).toEqual(['pPrChange:-:2:0', 'pPrChange:0:-:0', 'rPrChange:0:-:0', 'rPrChange:0:-:1']);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.9.6
  // @conformance ECMA-376 edition 5, Part 1 § 17.9.22
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
  test('records outside a level property container and parts that are not a numbering part are left alone', () => {
    const stray = parseXml(
      `<w:numbering xmlns:w="${W}"><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0">` +
      `<w:pPr><w:rPr><w:rPrChange ${REV(5)}><w:rPr/></w:rPrChange></w:rPr></w:pPr>` +
      '</w:lvl></w:abstractNum></w:numbering>',
    );
    expect(acceptNumberingPropertyChanges(stray)).toBe(0);
    expect(rejectNumberingPropertyChanges(stray)).toBe(0);
    expect(stray.getElementsByTagNameNS(W, 'rPrChange')).toHaveLength(1);

    const notNumbering = parseXml(
      `<w:styles xmlns:w="${W}"><w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0">` +
      `<w:rPr><w:b/><w:rPrChange ${REV(6)}><w:rPr/></w:rPrChange></w:rPr></w:lvl></w:abstractNum></w:styles>`,
    );
    expect(acceptNumberingPropertyChanges(notNumbering)).toBe(0);
    expect(notNumbering.getElementsByTagNameNS(W, 'rPrChange')).toHaveLength(1);
  });
});

import { describe, expect, test } from 'vitest';
import { parseXml } from './xml.js';
import { DocxDocument } from './document.js';
import { DocxZip } from './zip.js';
import { buildDocxFromBodyXml } from '../testing/ooxml-fixtures.js';
import { inferStartingRevisionIdState } from './track-changes-emitter.js';
import { acceptStylePropertyChanges, rejectStylePropertyChanges } from './style_revisions.js';

// #1586: package-level accept/reject never visited word/styles.xml, so a
// compared style-definition change survived Reject All (and Accept All left
// the change records behind).
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

const REV = (id: number) => `w:id="${id}" w:author="Comparison" w:date="2026-01-01T00:00:00Z"`;

/**
 * A styles part holding every record shape the schema allows there. Current
 * properties are the "revised" side; each snapshot is the "original" side.
 */
const STYLES_XML =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="${W}">` +
  '<w:docDefaults>' +
  `<w:rPrDefault><w:rPr><w:sz w:val="22"/><w:rPrChange ${REV(9001)}><w:rPr><w:sz w:val="20"/></w:rPr></w:rPrChange></w:rPr></w:rPrDefault>` +
  `<w:pPrDefault><w:pPr><w:spacing w:after="160"/><w:pPrChange ${REV(9002)}><w:pPr><w:spacing w:after="0"/></w:pPr></w:pPrChange></w:pPr></w:pPrDefault>` +
  '</w:docDefaults>' +
  '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/>' +
  `<w:pPr><w:jc w:val="center"/><w:pPrChange ${REV(9003)}><w:pPr><w:jc w:val="left"/></w:pPr></w:pPrChange></w:pPr>` +
  `<w:rPr><w:b/><w:sz w:val="28"/><w:rPrChange ${REV(9004)}><w:rPr><w:sz w:val="24"/></w:rPr></w:rPrChange></w:rPr>` +
  '</w:style>' +
  '<w:style w:type="character" w:styleId="Added"><w:name w:val="Added"/>' +
  `<w:rPr><w:i/><w:rPrChange ${REV(9005)}><w:rPr/></w:rPrChange></w:rPr>` +
  '</w:style>' +
  '<w:style w:type="table" w:styleId="Grid"><w:name w:val="Grid"/>' +
  `<w:trPr><w:cantSplit/><w:trPrChange ${REV(9006)}><w:trPr><w:tblHeader/></w:trPr></w:trPrChange></w:trPr>` +
  `<w:tcPr><w:noWrap/><w:tcPrChange ${REV(9007)}><w:tcPr><w:vAlign w:val="center"/></w:tcPr></w:tcPrChange></w:tcPr>` +
  '<w:tblStylePr w:type="firstRow">' +
  `<w:rPr><w:caps/><w:rPrChange ${REV(9008)}><w:rPr><w:smallCaps/></w:rPr></w:rPrChange></w:rPr>` +
  '</w:tblStylePr>' +
  '</w:style>' +
  '</w:styles>';

const CHANGE_NAMES = ['pPrChange', 'rPrChange', 'trPrChange', 'tcPrChange'];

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

function style(root: Element, styleId: string): Element {
  const found = children(root).find((c) => c.localName === 'style' && c.getAttributeNS(W, 'styleId') === styleId);
  if (!found) throw new Error(`missing style ${styleId}`);
  return found;
}

function changeRecordCount(doc: Document): number {
  return CHANGE_NAMES.reduce((sum, name) => sum + doc.getElementsByTagNameNS(W, name).length, 0);
}

async function buildPackage(stylesXml = STYLES_XML): Promise<Buffer> {
  const zip = await DocxZip.load(await buildDocxFromBodyXml(
    `<w:p><w:r><w:t>Body</w:t></w:r></w:p>`,
  ));
  zip.writeText('word/styles.xml', stylesXml);
  const rels = (await zip.readText('word/_rels/document.xml.rels')).replace('</Relationships>',
    `<Relationship Id="rIdStyles" Type="${REL}/styles" Target="styles.xml"/></Relationships>`);
  zip.writeText('word/_rels/document.xml.rels', rels);
  return zip.toBuffer();
}

async function stylesAfter(buffer: Buffer): Promise<Document> {
  const zip = await DocxZip.load(buffer);
  return parseXml(await zip.readText('word/styles.xml'));
}

describe('style-definition revisions (#1586)', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.7.4.17
  // @conformance ECMA-376 edition 5, Part 1 § 17.7.5.1
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
  test('accept_changes keeps the revised style definitions and drops every change record', async () => {
    const doc = await DocxDocument.load(await buildPackage());
    const result = await doc.acceptChanges();
    expect(result.propertyChangesResolved).toBe(8);

    const styles = await stylesAfter((await doc.toBuffer()).buffer);
    const root = styles.documentElement;
    expect(changeRecordCount(styles)).toBe(0);
    const defaults = wChild(root, 'docDefaults');
    expect(props(wChild(wChild(defaults, 'rPrDefault'), 'rPr'))).toEqual(['sz[val=22]']);
    expect(props(wChild(wChild(defaults, 'pPrDefault'), 'pPr'))).toEqual(['spacing[after=160]']);
    expect(props(wChild(style(root, 'Normal'), 'pPr'))).toEqual(['jc[val=center]']);
    expect(props(wChild(style(root, 'Normal'), 'rPr'))).toEqual(['b[]', 'sz[val=28]']);
    expect(props(wChild(style(root, 'Added'), 'rPr'))).toEqual(['i[]']);
    expect(props(wChild(style(root, 'Grid'), 'trPr'))).toEqual(['cantSplit[]']);
    expect(props(wChild(style(root, 'Grid'), 'tcPr'))).toEqual(['noWrap[]']);
    expect(props(wChild(wChild(style(root, 'Grid'), 'tblStylePr'), 'rPr'))).toEqual(['caps[]']);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.7.4.17
  // @conformance ECMA-376 edition 5, Part 1 § 17.7.5.1
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
  test('reject restores the original style definitions and drops every change record', async () => {
    const doc = await DocxDocument.load(await buildPackage());
    const result = await doc.rejectChanges();
    expect(result.propertyChangesReverted).toBe(8);

    const styles = await stylesAfter((await doc.toBuffer()).buffer);
    const root = styles.documentElement;
    expect(changeRecordCount(styles)).toBe(0);
    const defaults = wChild(root, 'docDefaults');
    expect(props(wChild(wChild(defaults, 'rPrDefault'), 'rPr'))).toEqual(['sz[val=20]']);
    expect(props(wChild(wChild(defaults, 'pPrDefault'), 'pPr'))).toEqual(['spacing[after=0]']);
    expect(props(wChild(style(root, 'Normal'), 'pPr'))).toEqual(['jc[val=left]']);
    expect(props(wChild(style(root, 'Normal'), 'rPr'))).toEqual(['sz[val=24]']);
    // An empty snapshot means the original definition had no run properties.
    expect(wChild(style(root, 'Added'), 'rPr')).toBeUndefined();
    expect(props(wChild(style(root, 'Grid'), 'trPr'))).toEqual(['tblHeader[]']);
    expect(props(wChild(style(root, 'Grid'), 'tcPr'))).toEqual(['vAlign[val=center]']);
    expect(props(wChild(wChild(style(root, 'Grid'), 'tblStylePr'), 'rPr'))).toEqual(['smallCaps[]']);
    // The restored containers keep CT_Style's element order.
    expect(children(style(root, 'Normal')).map((c) => c.localName)).toEqual(['name', 'pPr', 'rPr']);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.7.4.17
  // @conformance ECMA-376 edition 5, Part 1 § 17.7.5.1
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
  test('a styles part without change records is left byte-identical', async () => {
    const plain =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="${W}">` +
      '<w:docDefaults><w:rPrDefault><w:rPr><w:sz w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults>' +
      '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/>' +
      '<w:pPr><w:jc w:val="center"/></w:pPr><w:rPr><w:b/></w:rPr></w:style></w:styles>';
    const doc = await DocxDocument.load(await buildPackage(plain));
    expect((await doc.acceptChanges()).propertyChangesResolved).toBe(0);
    expect((await doc.rejectChanges()).propertyChangesReverted).toBe(0);
    const zip = await DocxZip.load((await doc.toBuffer()).buffer);
    expect(await zip.readText('word/styles.xml')).toBe(plain);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.7.4.17
  // @conformance ECMA-376 edition 5, Part 1 § 17.7.5.1
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
  test('selective accept and reject resolve only the targeted style records', async () => {
    const accepted = await DocxDocument.load(await buildPackage());
    const acceptResult = await accepted.acceptAIEdits({ revisionIds: ['9004'] });
    expect(acceptResult.selectedIds).toEqual(['9004']);
    expect(acceptResult.result.propertyChangesResolved).toBe(1);
    let root = (await stylesAfter((await accepted.toBuffer()).buffer)).documentElement;
    expect(wChild(wChild(style(root, 'Normal'), 'rPr'), 'rPrChange')).toBeUndefined();
    expect(wChild(wChild(style(root, 'Normal'), 'pPr'), 'pPrChange')).toBeDefined();

    const rejected = await DocxDocument.load(await buildPackage());
    const rejectResult = await rejected.rejectAIEdits({ revisionIds: ['9003'] });
    expect(rejectResult.selectedIds).toEqual(['9003']);
    expect(rejectResult.result.propertyChangesReverted).toBe(1);
    root = (await stylesAfter((await rejected.toBuffer()).buffer)).documentElement;
    expect(props(wChild(style(root, 'Normal'), 'pPr'))).toEqual(['jc[val=left]']);
    expect(wChild(wChild(style(root, 'Normal'), 'rPr'), 'rPrChange')).toBeDefined();
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.7.4.17
  // @conformance ECMA-376 edition 5, Part 1 § 17.7.5.1
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
  test('an author selector keeps style and body records apart when an imported package reuses an id', async () => {
    const stylesXml =
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="${W}">` +
      '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/>' +
      '<w:rPr><w:sz w:val="28"/><w:rPrChange w:id="7" w:author="StyleAuthor"><w:rPr><w:sz w:val="24"/></w:rPr></w:rPrChange></w:rPr>' +
      '</w:style></w:styles>';
    const build = async () => {
      const zip = await DocxZip.load(await buildDocxFromBodyXml(
        '<w:p><w:ins w:id="7" w:author="BodyAuthor"><w:r><w:t>Kept</w:t></w:r></w:ins></w:p>',
      ));
      zip.writeText('word/styles.xml', stylesXml);
      return zip.toBuffer();
    };
    const bodyText = async (doc: DocxDocument) => {
      const zip = await DocxZip.load((await doc.toBuffer()).buffer);
      const body = parseXml(await zip.readText('word/document.xml'));
      return Array.from(body.getElementsByTagNameNS(W, 't')).map((t) => t.textContent).join('');
    };

    const styleOnly = await DocxDocument.load(await build());
    const styleResult = await styleOnly.rejectAIEdits({ author: 'StyleAuthor' });
    expect(styleResult.selectedIds).toEqual(['7']);
    expect(styleResult.result.insertionsRemoved).toBe(0);
    expect(styleResult.result.propertyChangesReverted).toBe(1);
    expect(await bodyText(styleOnly)).toBe('Kept');
    let root = (await stylesAfter((await styleOnly.toBuffer()).buffer)).documentElement;
    expect(props(wChild(style(root, 'Normal'), 'rPr'))).toEqual(['sz[val=24]']);

    const bodyOnly = await DocxDocument.load(await build());
    const bodyResult = await bodyOnly.rejectAIEdits({ author: 'BodyAuthor' });
    expect(bodyResult.result.insertionsRemoved).toBe(1);
    expect(bodyResult.result.propertyChangesReverted).toBe(0);
    root = (await stylesAfter((await bodyOnly.toBuffer()).buffer)).documentElement;
    expect(wChild(wChild(style(root, 'Normal'), 'rPr'), 'rPrChange')).toBeDefined();
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.7.4.17
  // @conformance ECMA-376 edition 5, Part 1 § 17.7.5.1
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
  test('new revision ids are seeded above the style records', async () => {
    const doc = await DocxDocument.load(await buildPackage());
    expect(inferStartingRevisionIdState(...await doc.getRevisionSeedDocuments()).nextId).toBe(9009);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.7.4.17
  // @conformance ECMA-376 edition 5, Part 1 § 17.7.5.1
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
  test('a table style keeps its own row and cell markers across reject', () => {
    const styles = parseXml(
      `<w:styles xmlns:w="${W}"><w:style w:type="table" w:styleId="T">` +
      `<w:trPr><w:cantSplit/><w:ins ${REV(1)}/><w:trPrChange ${REV(2)}><w:trPr><w:tblHeader/></w:trPr></w:trPrChange></w:trPr>` +
      `<w:tcPr><w:noWrap/><w:cellMerge ${REV(3)} w:vMerge="cont"/><w:tcPrChange ${REV(4)}><w:tcPr><w:hideMark/></w:tcPr></w:tcPrChange></w:tcPr>` +
      '</w:style></w:styles>',
    );
    expect(rejectStylePropertyChanges(styles)).toBe(2);
    const host = wChild(styles.documentElement, 'style');
    expect(children(wChild(host, 'trPr')).map((c) => c.localName)).toEqual(['tblHeader', 'ins']);
    expect(children(wChild(host, 'tcPr')).map((c) => c.localName)).toEqual(['hideMark', 'cellMerge']);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.7.4.17
  // @conformance ECMA-376 edition 5, Part 1 § 17.7.5.1
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
  test('records outside a style property container and parts that are not a styles part are left alone', () => {
    const stray = parseXml(
      `<w:styles xmlns:w="${W}"><w:style w:type="paragraph" w:styleId="S">` +
      `<w:pPr><w:rPr><w:rPrChange ${REV(5)}><w:rPr/></w:rPrChange></w:rPr></w:pPr>` +
      '</w:style></w:styles>',
    );
    expect(acceptStylePropertyChanges(stray)).toBe(0);
    expect(rejectStylePropertyChanges(stray)).toBe(0);
    expect(stray.getElementsByTagNameNS(W, 'rPrChange')).toHaveLength(1);

    const notStyles = parseXml(
      `<w:document xmlns:w="${W}"><w:body><w:style w:styleId="S">` +
      `<w:rPr><w:b/><w:rPrChange ${REV(6)}><w:rPr/></w:rPrChange></w:rPr></w:style></w:body></w:document>`,
    );
    expect(acceptStylePropertyChanges(notStyles)).toBe(0);
    expect(notStyles.getElementsByTagNameNS(W, 'rPrChange')).toHaveLength(1);
  });
});

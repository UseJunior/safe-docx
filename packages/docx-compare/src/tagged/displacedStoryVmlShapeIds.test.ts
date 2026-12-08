/**
 * A displaced footer story copied into Word's unlinked copy (#1500) carried
 * its VML shape's `o:spid` with it, so the copy and its source in another
 * footer part shared one shape id (#1594). Word usually tolerates this but
 * can mis-anchor shapes that share one. The copy now
 * takes the next unused `o:spid`, and the projection check compares a
 * displaced copy's page without it.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1594
 */

import { describe, expect } from 'vitest';
import { DocxArchive, OOXML } from '@usejunior/docx-core';
import { buildDocxFromBodyXml } from '../testing/ooxml-fixtures.js';
import { testAllure } from '../testing/allure-test.js';
import { compareDocuments } from '../index.js';
import { acceptAllChanges, rejectAllChanges } from './trackChangesAcceptorAst.js';

const TEST_FEATURE = 'Displaced Story VML Shape Ids';

const test = testAllure
  .epic('Document Comparison')
  .withLabels({ feature: TEST_FEATURE });

const R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const STORY_NS =
  `xmlns:w="${OOXML.W_NS}" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office"` +
  ' xmlns:w10="urn:schemas-microsoft-com:office:word"' +
  ' xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"' +
  ' xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"' +
  ' xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape"' +
  ' xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"';
const COMPARE_OPTIONS = { author: 'Comparison', date: new Date('2026-11-22T00:00:00.000Z') };
const PAGE_SETUP =
  '<w:pgSz w:w="12240" w:h="15840"/>' +
  '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>';

interface Part { id: string; target: string; xml: string }
type FooterStyle = 'plain' | 'vml box' | 'drawingml box';

const paragraph = (text: string): string => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const footerRef = (id: string, role = 'default'): string => `<w:footerReference w:type="${role}" r:id="${id}"/>`;

function vmlBox(text: string): string {
  const spid = text.includes("edited") ? "_x0000_s2049" : "_x0000_s1026";
  const shapeId = text.includes("edited") ? "box2" : "box1";
  return '<w:p><w:r><w:pict><v:shape id="' + shapeId + '" o:spid="' + spid + '" type="#_x0000_t202"' +
    ' style="position:absolute;margin-left:10pt;margin-top:0;width:200pt;height:50pt;z-index:1">' +
    `<v:textbox><w:txbxContent>${paragraph(text)}</w:txbxContent></v:textbox>` +
    '<w10:wrap type="square"/></v:shape></w:pict></w:r></w:p>';
}

/** Word's DrawingML text box: the `wps` shape in `mc:Choice`, its VML twin in `mc:Fallback`. */
function drawingMlBox(text: string, docPrId = 1): string {
  return '<w:p><w:r><mc:AlternateContent><mc:Choice Requires="wps"><w:drawing>' +
    '<wp:anchor distT="0" distB="0" distL="114300" distR="114300" simplePos="0"' +
    ' relativeHeight="1" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1">' +
    '<wp:simplePos x="0" y="0"/>' +
    '<wp:positionH relativeFrom="column"><wp:posOffset>127000</wp:posOffset></wp:positionH>' +
    '<wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV>' +
    '<wp:extent cx="2540000" cy="635000"/><wp:effectExtent l="0" t="0" r="0" b="0"/>' +
    `<wp:wrapSquare wrapText="bothSides"/><wp:docPr id="${docPrId}" name="Text Box ${docPrId}"/>` +
    '<wp:cNvGraphicFramePr/>' +
    '<a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">' +
    '<wps:wsp><wps:cNvSpPr txBox="1"/><wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="2540000" cy="635000"/></a:xfrm>' +
    '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></wps:spPr>' +
    `<wps:txbx><w:txbxContent>${paragraph(text)}</w:txbxContent></wps:txbx><wps:bodyPr/></wps:wsp>` +
    '</a:graphicData></a:graphic></wp:anchor></w:drawing></mc:Choice><mc:Fallback>' +
    vmlBox(text).slice('<w:p><w:r>'.length, -'</w:r></w:p>'.length) +
    '</mc:Fallback></mc:AlternateContent></w:r></w:p>';
}

function footer(id: string, target: string, style: FooterStyle, suffix: string, docPrId = 1): Part {
  const box = style === 'vml box' ? vmlBox(`Box${suffix}`) : style === 'drawingml box' ? drawingMlBox(`Box${suffix}`, docPrId) : '';
  return {
    id,
    target,
    xml: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:ftr ${STORY_NS}>` +
      `${paragraph(`Footer${suffix}`)}${box}</w:ftr>`,
  };
}

async function packageWith(body: string, finalReferences: string, parts: Part[], tail = ''): Promise<Buffer> {
  const archive = await DocxArchive.load(await buildDocxFromBodyXml(body, [], { namespaces: { r: R_NS } }));
  archive.setDocumentXml((await archive.getDocumentXml())
    .replace('<w:sectPr/>', `<w:sectPr>${finalReferences}${PAGE_SETUP}${tail}</w:sectPr>`));
  archive.setFile(
    'word/_rels/document.xml.rels',
    `<Relationships xmlns="${PKG_NS}">` +
      parts.map((entry) => `<Relationship Id="${entry.id}" Type="${R_NS}/footer" Target="${entry.target}"/>`).join('') +
      '</Relationships>',
  );
  for (const entry of parts) archive.setFile(`word/${entry.target}`, entry.xml);
  const contentTypes = (await archive.getFile('[Content_Types].xml'))!;
  archive.setFile('[Content_Types].xml', contentTypes.replace('</Types>', parts.map((entry) =>
    `<Override PartName="/word/${entry.target}" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>`,
  ).join('') + '</Types>'));
  return archive.save();
}

/** One section bound to the original footer part. */
const oneSection = (style: FooterStyle): Promise<Buffer> =>
  packageWith(
    paragraph('Alpha paragraph.') + paragraph('Beta paragraph.') + paragraph('Gamma paragraph.'),
    footerRef('rIdF1'),
    [footer('rIdF1', 'footer1.xml', style, '')],
  );

/** Word's unlink shape: the first section keeps the original part, the last points at an edited copy. */
const unlinked = (style: FooterStyle): Promise<Buffer> =>
  packageWith(
    paragraph('Alpha paragraph.') +
      `<w:p><w:pPr><w:sectPr>${footerRef('rIdF1')}<w:type w:val="nextPage"/>${PAGE_SETUP}</w:sectPr></w:pPr>` +
      '<w:r><w:t>Beta paragraph.</w:t></w:r></w:p>' +
      paragraph('Gamma paragraph.'),
    footerRef('rIdF2'),
    [footer('rIdF1', 'footer1.xml', style, ''), footer('rIdF2', 'footer2.xml', style, ' edited')],
  );



async function shapeIdsByPart(buffer: Buffer): Promise<Map<string, string[]>> {
  const archive = await DocxArchive.load(buffer);
  const byId = new Map<string, string[]>();
  for (const name of archive.listFiles().filter((file: string) => /^word\/(document|footer\d+|header\d+)\.xml$/u.test(file))) {
    for (const match of (await archive.getFile(name))!.matchAll(/o:spid="([^"]+)"/gu)) {
      byId.set(match[1]!, [...(byId.get(match[1]!) ?? []), name]);
    }
  }
  return byId;
}

describe('displaced story VML shape ids (#1594)', () => {
  for (const style of ['vml box', 'drawingml box'] as const) {
    test(`a displaced ${style} copy takes a shape id no other shape uses`, async () => {
      const original = await oneSection(style);
      const revised = await unlinked(style);
      const result = await compareDocuments(original, revised, COMPARE_OPTIONS);
      const ids = await shapeIdsByPart(result.document);
      for (const [id, parts] of ids) expect(parts, id).toHaveLength(1);
      // The source keeps its id; the copy beside the revised box takes a new one.
      expect(ids.get('_x0000_s1026')).toEqual(['word/footer1.xml']);
      expect(ids.get('_x0000_s2049')).toEqual(['word/footer2.xml']);
      expect(ids.size).toBe(3);
      const archive = await DocxArchive.load(result.document);
      const footer2 = (await archive.getFile('word/footer2.xml'))!;
      const boxText = (xml: string) => [...xml.matchAll(/<w:t[^>]*>(Box[^<]*)<\/w:t>/gu)].map((match) => match[1]);
      expect(new Set(boxText(rejectAllChanges(footer2)))).toEqual(new Set(['Box']));
      expect(new Set(boxText(acceptAllChanges(footer2)))).toEqual(new Set(['Box edited']));
    });
  }
});

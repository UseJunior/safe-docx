/**
 * A section break added or removed beside a header or footer that holds a
 * text box. The break is recorded on paragraph marks, as for any section
 * break (#1144): the paragraph that gains the paragraph-level `w:sectPr`
 * carries an inserted mark, and the empty boundary paragraph that keeps a
 * removed one carries a deleted mark. The header or footer's
 * own content (text beside the box, a table row, the box's text) is tracked in
 * the part; a resized box is listed with the `drawing` scope only.
 *
 * Section ordinals no longer line up once the section count changes, so a
 * header/footer story cannot be paired by the slots its section ordinals name.
 * It is paired through the section alignment Reject All and Accept All
 * produce instead: the body-level `w:sectPr` stays the last section on both
 * sides, and a part is paired with the original story that every aligned page
 * showing it showed. Each case holds every page of every section, after
 * Accept All and after Reject All, with the docx-compare and the docx-core
 * appliers, to the revised and the original document.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.20
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
 * @conformance ECMA-376 edition 5, Part 1 § 17.6.18
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.5
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.2
 * @see https://github.com/UseJunior/safe-docx/issues/1487
 */

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import JSZip from 'jszip';
import { describe, expect, test } from 'vitest';
import { DocxArchive, DocxDocument, OOXML, parseXml } from '@usejunior/docx-core';
import { buildDocxFromBodyXml } from '../testing/ooxml-fixtures.js';
import { extractRoundTripComparisonText } from '../fieldComparisonSemantics.js';
import { compareDocumentsAtomizer, type TaggedCompareResult } from './pipeline.js';
import { acceptAllChanges, rejectAllChanges } from './trackChangesAcceptorAst.js';
import { UnsupportedTextBoxRevisionError } from './textBoxRevisionSafety.js';
import {
  isBlankStoryPart,
  pageStorySlots,
  resolveEffectiveStoryBindings,
} from './effectiveStoryBindings.js';

const W_NS = OOXML.W_NS;
const R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const NAMESPACES = {
  v: 'urn:schemas-microsoft-com:vml',
  o: 'urn:schemas-microsoft-com:office:office',
  w10: 'urn:schemas-microsoft-com:office:word',
  r: R_NS,
  wp: 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing',
  a: 'http://schemas.openxmlformats.org/drawingml/2006/main',
  wps: 'http://schemas.microsoft.com/office/word/2010/wordprocessingShape',
  w14: 'http://schemas.microsoft.com/office/word/2010/wordml',
  mc: 'http://schemas.openxmlformats.org/markup-compatibility/2006',
};
const DECLARATIONS = Object.entries(NAMESPACES).map(([prefix, uri]) => ` xmlns:${prefix}="${uri}"`).join('');
/** The body document's extra namespaces: `buildDocxFromBodyXml` declares `w14` and `mc` itself. */
const { w14: _w14, mc: _mc, ...BODY_NAMESPACES } = NAMESPACES;
const BODY_NAMESPACE_OPTIONS = { namespaces: BODY_NAMESPACES, ignorablePrefixes: ['wps'] };
// Each case compares, applies twice per applier and runs the schema gate.
const LOAD_SENSITIVE_TIMEOUT_MS = 60_000;
const COMPARE_OPTIONS = { author: 'Comparison', date: new Date('2026-11-15T00:00:00.000Z') };
const PAGE_SETUP =
  '<w:pgSz w:w="12240" w:h="15840"/>' +
  '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>';
const schemaScript = fileURLToPath(
  new URL('../../../../scripts/check_emitted_document_schema.mjs', import.meta.url),
);

type Kind = 'header' | 'footer';
type BoxFlavour = 'VML' | 'DrawingML';

const text = (value: string): string => `<w:r><w:t xml:space="preserve">${value}</w:t></w:r>`;
const paragraph = (content: string): string => `<w:p>${content}</w:p>`;
const cell = (content: string): string =>
  `<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr>${paragraph(content)}</w:tc>`;
const row = (...cells: string[]): string => `<w:tr>${cells.map((value) => cell(text(value))).join('')}</w:tr>`;
const table = (...rows: string[]): string =>
  '<w:tbl><w:tblPr><w:tblW w:w="6000" w:type="dxa"/></w:tblPr>' +
  '<w:tblGrid><w:gridCol w:w="3000"/><w:gridCol w:w="3000"/></w:tblGrid>' +
  `${rows.join('')}</w:tbl>`;
const COMPANY = row('Company', 'Acme Corp');
const ADDRESS = row('Address', '1 Main Street');

/** A text box anchored in its own paragraph, holding one paragraph of `boxText`. */
function textBox(flavour: BoxFlavour, boxText: string, wide: boolean): string {
  const content = paragraph(text(boxText));
  if (flavour === 'VML') {
    return paragraph(
      '<w:r><w:pict><v:shape id="box1" o:spid="_x0000_s1026" type="#_x0000_t202"' +
      ` style="position:absolute;margin-left:300pt;margin-top:0;width:${wide ? 200 : 150}pt;height:50pt;z-index:1">` +
      `<v:textbox><w:txbxContent>${content}</w:txbxContent></v:textbox><w10:wrap type="square"/></v:shape></w:pict></w:r>`,
    );
  }
  const cx = wide ? 2540000 : 1905000;
  return paragraph(
    '<w:r><w:drawing><wp:anchor distT="0" distB="0" distL="114300" distR="114300" simplePos="0"' +
    ' relativeHeight="1" behindDoc="0" locked="0" layoutInCell="1" allowOverlap="1">' +
    '<wp:simplePos x="0" y="0"/>' +
    '<wp:positionH relativeFrom="column"><wp:posOffset>3810000</wp:posOffset></wp:positionH>' +
    '<wp:positionV relativeFrom="paragraph"><wp:posOffset>0</wp:posOffset></wp:positionV>' +
    `<wp:extent cx="${cx}" cy="635000"/><wp:effectExtent l="0" t="0" r="0" b="0"/>` +
    '<wp:wrapSquare wrapText="bothSides"/><wp:docPr id="1" name="Text Box 1"/><wp:cNvGraphicFramePr/>' +
    '<a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">' +
    `<wps:wsp><wps:cNvSpPr txBox="1"/><wps:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="635000"/></a:xfrm>` +
    '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></wps:spPr>' +
    `<wps:txbx><w:txbxContent>${content}</w:txbxContent></wps:txbx><wps:bodyPr/></wps:wsp></a:graphicData></a:graphic>` +
    '</wp:anchor></w:drawing></w:r>',
  );
}

/** A header/footer story: a legend paragraph, a table, and a text box. */
interface Story {
  legend: string;
  rows: readonly string[];
  boxText: string;
  wide: boolean;
}
const BASE_STORY: Story = { legend: 'Legend draft', rows: [COMPANY], boxText: 'Confidential', wide: false };
const storyXml = (flavour: BoxFlavour, story: Story): string =>
  paragraph(text(story.legend)) + table(...story.rows) + textBox(flavour, story.boxText, story.wide);

type StoryChange = 'text beside the box' | 'a table row' | 'a box resize' | 'the box text';
const STORY_CHANGES: Record<StoryChange, Partial<Story>> = {
  'text beside the box': { legend: 'Legend final' },
  'a table row': { rows: [COMPANY, ADDRESS] },
  'a box resize': { wide: true },
  'the box text': { boxText: 'Confidential draft' },
};

interface PartSpec { id: string; kind: Kind; target: string; xml: string; role?: 'default' | 'first' | 'even' }

/**
 * A package whose body holds `sections` sections: a paragraph-level
 * `w:sectPr` on the first `sections - 1` paragraphs and the body-level one.
 * `references[i]` names the parts section `i` references explicitly.
 */
async function sectionedPackage(
  bodyTexts: readonly string[],
  references: ReadonlyArray<readonly PartSpec[]>,
  parts: readonly PartSpec[],
): Promise<Buffer> {
  const reference = (part: PartSpec): string => `<w:${part.kind}Reference w:type="${part.role ?? 'default'}" r:id="${part.id}"/>`;
  const sectPr = (index: number): string =>
    `<w:sectPr>${(references[index] ?? []).map(reference).join('')}${PAGE_SETUP}</w:sectPr>`;
  const last = references.length - 1;
  const body = bodyTexts.map((value, index) =>
    index < last ? `<w:p><w:pPr>${sectPr(index)}</w:pPr>${text(value)}</w:p>` : paragraph(text(value))).join('');
  const archive = await DocxArchive.load(await buildDocxFromBodyXml(body, [], BODY_NAMESPACE_OPTIONS));
  const documentXml = await archive.getDocumentXml();
  const at = documentXml.lastIndexOf('<w:sectPr/>');
  archive.setDocumentXml(documentXml.slice(0, at) + sectPr(last) + documentXml.slice(at + '<w:sectPr/>'.length));
  archive.setFile(
    'word/_rels/document.xml.rels',
    `<Relationships xmlns="${PKG_NS}">` +
      parts.map((part) => `<Relationship Id="${part.id}" Type="${R_NS}/${part.kind}" Target="${part.target}"/>`).join('') +
      '</Relationships>',
  );
  for (const part of parts) {
    const root = part.kind === 'header' ? 'w:hdr' : 'w:ftr';
    archive.setFile(
      `word/${part.target}`,
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><${root} xmlns:w="${W_NS}"${DECLARATIONS}` +
        ` mc:Ignorable="w14 wps">${part.xml}</${root}>`,
    );
  }
  const contentTypes = (await archive.getFile('[Content_Types].xml'))!;
  archive.setFile('[Content_Types].xml', contentTypes.replace('</Types>', parts.map((part) =>
    `<Override PartName="/word/${part.target}"` +
      ` ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.${part.kind}+xml"/>`,
  ).join('') + '</Types>'));
  return archive.save();
}

const isW = (node: Node | null, ...names: string[]): node is Element =>
  node !== null && node.nodeType === 1 && (node as Element).namespaceURI === W_NS
  && names.includes((node as Element).localName);
const elementChildren = (element: Element): Element[] =>
  Array.from(element.childNodes).filter((child): child is Element => child.nodeType === 1);

function insideTextBox(element: Element, stopAt: Element): boolean {
  for (let node = element.parentNode; node && node !== stopAt; node = node.parentNode) {
    if (isW(node, 'txbxContent')) return true;
  }
  return false;
}

/** A paragraph's own text, leaving out the text of any box anchored in it. */
function paragraphText(p: Element): string {
  let value = '';
  for (const element of Array.from(p.getElementsByTagNameNS(W_NS, 't'))) {
    if (!insideTextBox(element, p)) value += element.textContent ?? '';
  }
  return value;
}

/** A block-level story, block by block: a paragraph as its text, a table row by row. */
function blocksView(container: Element): string[] {
  return elementChildren(container).flatMap((block) => {
    if (isW(block, 'p')) return [`p:${paragraphText(block)}`];
    if (isW(block, 'tbl')) {
      return ['tbl:' + elementChildren(block).filter((child) => isW(child, 'tr')).map((tr) =>
        elementChildren(tr).filter((child) => isW(child, 'tc'))
          .map((tc) => elementChildren(tc).filter((part) => isW(part, 'p')).map(paragraphText).join('/')).join('|'),
      ).join(' ; ')];
    }
    return [];
  });
}

/** What a header/footer part shows: its own blocks, then each stored box copy's blocks. */
function partView(xml: string): string {
  const root = parseXml(xml).documentElement;
  return JSON.stringify({
    blocks: blocksView(root),
    boxes: Array.from(root.getElementsByTagNameNS(W_NS, 'txbxContent')).map(blocksView),
  });
}

type Projection = (xml: string) => string;
const identity: Projection = (xml) => xml;

/** `<section>:<kind>:<page>=<view>` for every first, odd and even page; `-` for a blank story. */
async function shownPages(buffer: Buffer, project: Projection = identity): Promise<string[]> {
  const archive = await DocxArchive.load(buffer);
  const bindings = resolveEffectiveStoryBindings({
    documentXml: project(await archive.getDocumentXml()),
    relationshipsXml: await archive.getFile('word/_rels/document.xml.rels'),
    settingsXml: await archive.getFile('word/settings.xml'),
  });
  expect(bindings.ok).toBe(true);
  const shown: string[] = [];
  for (const { page, slot } of pageStorySlots(bindings)) {
    const xml = slot.targetPath ? await archive.getFile(slot.targetPath) : null;
    const projected = xml === null ? null : project(xml);
    shown.push(`${slot.sectionOrdinal}:${slot.kind}:${page}=${
      projected === null || isBlankStoryPart(projected) ? '-' : partView(projected)}`);
  }
  return shown;
}

async function appliedByDocxCore(buffer: Buffer, mode: 'accept' | 'reject'): Promise<Buffer> {
  const document = await DocxDocument.load(buffer);
  if (mode === 'accept') await document.acceptChanges();
  else await document.rejectChanges();
  return (await document.toBuffer()).buffer;
}

const bodyText = async (buffer: Buffer, project: Projection = identity): Promise<string> =>
  extractRoundTripComparisonText(project(await (await DocxArchive.load(buffer)).getDocumentXml()));

const liveSectionCount = async (buffer: Buffer, project: Projection = identity): Promise<number> =>
  Array.from(parseXml(project(await (await DocxArchive.load(buffer)).getDocumentXml()))
    .getElementsByTagNameNS(W_NS, 'sectPr')).filter((sectPr) => !isW(sectPr.parentNode, 'sectPrChange')).length;

/**
 * The gate validates `word/document.xml`; each header/footer part's blocks
 * (CT_HdrFtr holds the same block-level content as a body) are validated as a
 * document body of their own.
 */
async function assertSchema(buffer: Buffer): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), 'sdx-1487-'));
  try {
    const archive = await DocxArchive.load(buffer);
    const paths = [join(directory, 'compared.docx')];
    await writeFile(paths[0]!, buffer);
    for (const path of archive.listFiles().filter((name) => /^word\/(header|footer)\d+\.xml$/u.test(name))) {
      const xml = (await archive.getFile(path))!;
      const out = join(directory, path.replace('word/', ''));
      await writeFile(out, xml
        .replace(/<w:(hdr|ftr)(\s[^>]*)?>/u, (_match, _root, attributes = '') => `<w:document${attributes}><w:body>`)
        .replace(/<\/w:(hdr|ftr)>\s*$/u, '</w:body></w:document>'));
      paths.push(out);
    }
    const check = spawnSync(process.execPath, [schemaScript, ...paths], { encoding: 'utf8' });
    expect(check.status, check.stdout + check.stderr).toBe(0);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/**
 * Section breaks the body records on paragraph marks: a paragraph-level
 * `w:sectPr` whose paragraph mark is inserted (an added break) or deleted (a
 * removed break, kept on its empty boundary paragraph).
 */
function sectionBreakRevisions(documentXml: string): { added: number; removed: number } {
  const document = parseXml(documentXml);
  let added = 0;
  let removed = 0;
  for (const pPr of Array.from(document.getElementsByTagNameNS(W_NS, 'pPr'))) {
    if (!isW(pPr.parentNode, 'p') || !elementChildren(pPr).some((child) => isW(child, 'sectPr'))) continue;
    const mark = elementChildren(pPr).find((child) => isW(child, 'rPr'));
    const markRevisions = mark ? elementChildren(mark) : [];
    if (markRevisions.some((child) => isW(child, 'ins'))) added += 1;
    if (markRevisions.some((child) => isW(child, 'del'))) removed += 1;
  }
  return { added, removed };
}

/** Revision markup in header/footer parts: run-level `w:ins`/`w:del` and whole-row markers. */
async function storyRevisionCount(buffer: Buffer): Promise<number> {
  const archive = await DocxArchive.load(buffer);
  let count = 0;
  for (const path of archive.listFiles().filter((name) => /^word\/(header|footer)\d+\.xml$/u.test(name))) {
    const document = parseXml((await archive.getFile(path))!);
    count += Array.from(document.getElementsByTagNameNS(W_NS, '*'))
      .filter((element) => isW(element, 'ins', 'del')).length;
  }
  return count;
}

async function expectRoundTrip(
  original: Buffer,
  revised: Buffer,
  result: TaggedCompareResult,
): Promise<void> {
  {
    const [expectedAccepted, expectedRejected] = await Promise.all([shownPages(revised), shownPages(original)]);
    expect(await shownPages(result.document, acceptAllChanges)).toEqual(expectedAccepted);
    expect(await shownPages(result.document, rejectAllChanges)).toEqual(expectedRejected);
    expect(await shownPages(await appliedByDocxCore(result.document, 'accept'))).toEqual(expectedAccepted);
    expect(await shownPages(await appliedByDocxCore(result.document, 'reject'))).toEqual(expectedRejected);
  }
  expect(await bodyText(result.document, acceptAllChanges)).toBe(await bodyText(revised));
  expect(await bodyText(result.document, rejectAllChanges)).toBe(await bodyText(original));
  expect(await bodyText(await appliedByDocxCore(result.document, 'accept'))).toBe(await bodyText(revised));
  expect(await bodyText(await appliedByDocxCore(result.document, 'reject'))).toBe(await bodyText(original));
  expect(await liveSectionCount(result.document, acceptAllChanges)).toBe(await liveSectionCount(revised));
  expect(await liveSectionCount(result.document, rejectAllChanges)).toBe(await liveSectionCount(original));
  expect(await liveSectionCount(await appliedByDocxCore(result.document, 'accept'))).toBe(await liveSectionCount(revised));
  expect(await liveSectionCount(await appliedByDocxCore(result.document, 'reject'))).toBe(await liveSectionCount(original));
  await assertSchema(result.document);
}

/** The drawing entries a resize lists; nothing else may be listed. */
function expectListedOnlyDrawings(result: TaggedCompareResult, resized: boolean): void {
  if (!resized) {
    expect(result.unrepresentedChanges).toBeUndefined();
    return;
  }
  expect(result.unrepresentedChanges?.length ?? 0).toBeGreaterThan(0);
  for (const change of result.unrepresentedChanges ?? []) expect(change.scope).toBe('drawing');
}

/**
 * How the two-section side names its header/footer: on both breaks, only on
 * the paragraph-level break (the body-level section inherits it), or only on
 * the body-level break (the new first section shows none).
 */
type ReferenceShape = 'restated' | 'inherited' | 'body-level only';
const REFERENCE_SHAPES: readonly ReferenceShape[] = ['restated', 'inherited', 'body-level only'];
const twoSectionReferences = (shape: ReferenceShape, part: PartSpec): PartSpec[][] =>
  shape === 'restated' ? [[part], [part]] : shape === 'inherited' ? [[part], []] : [[], [part]];

describe('a section break added or removed while a header or footer text box story changes (#1487)', { timeout: LOAD_SENSITIVE_TIMEOUT_MS }, () => {
  for (const direction of ['added', 'removed'] as const) {
    for (const kind of ['header', 'footer'] as const) {
      for (const flavour of ['VML', 'DrawingML'] as const) {
        for (const [changeName, change] of Object.entries(STORY_CHANGES) as Array<[StoryChange, Partial<Story>]>) {
          for (const shape of REFERENCE_SHAPES) {
            // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.20
            // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
            // @conformance ECMA-376 edition 5, Part 1 § 17.6.18
            // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
            // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
            test(`tracks ${changeName} in a ${kind} with a ${flavour} box when a section break is ${direction} (${shape} references)`, async () => {
              const resized = change.wide === true;
              const [original, revised] = await (async () => {
                const part = (story: Story): PartSpec => ({ id: 'rIdStory', kind, target: `${kind}1.xml`, xml: storyXml(flavour, story) });
                const before = part(BASE_STORY);
                const after = part({ ...BASE_STORY, ...change });
                const one = (spec: PartSpec, closing: string): Promise<Buffer> =>
                  sectionedPackage(['Opening clause.', closing], [[spec]], [spec]);
                const two = (spec: PartSpec, closing: string): Promise<Buffer> =>
                  sectionedPackage(['Opening clause.', closing], twoSectionReferences(shape, spec), [spec]);
                return direction === 'added'
                  ? Promise.all([one(before, 'Closing clause draft.'), two(after, 'Closing clause final.')])
                  : Promise.all([two(before, 'Closing clause draft.'), one(after, 'Closing clause final.')]);
              })();
              const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);
              {
                const documentXml = await (await DocxArchive.load(result.document)).getDocumentXml();
                expect(sectionBreakRevisions(documentXml)).toEqual(direction === 'added' ? { added: 1, removed: 0 } : { added: 0, removed: 1 });
                expectListedOnlyDrawings(result, resized);
                if (!resized) expect(await storyRevisionCount(result.document)).toBeGreaterThan(0);
              }
              await expectRoundTrip(original, revised, result);
            });
          }
        }
      }
    }
  }
});

describe('a section break beside a header or footer text box whose part is shared or new (#1487)', { timeout: LOAD_SENSITIVE_TIMEOUT_MS }, () => {
  const FOOTER = (target: string, story: Story, id = 'rIdStory'): PartSpec =>
    ({ id, kind: 'footer', target, xml: storyXml('DrawingML', story) });
  const EDITED: Story = { ...BASE_STORY, legend: 'Legend final' };

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.20
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  // @conformance ECMA-376 edition 5, Part 1 § 17.6.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  test('compares a footer shared by two sections once when a third section inherits it', async () => {
    const [original, revised] = await (() => {
      const before = FOOTER('footer1.xml', BASE_STORY);
      const after = FOOTER('footer1.xml', EDITED);
      return Promise.all([
        sectionedPackage(['First.', 'Second draft.'], [[before], [before]], [before]),
        sectionedPackage(['First.', 'Middle.', 'Second final.'], [[after], [], [after]], [after]),
      ]);
    })();
    const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);
    {
      expect(result.unrepresentedChanges).toBeUndefined();
      const document = parseXml((await (await DocxArchive.load(result.document)).getFile('word/footer1.xml'))!);
      const outsideBox = (name: string): number => Array.from(document.getElementsByTagNameNS(W_NS, name))
        .filter((element) => !insideTextBox(element, document.documentElement)).length;
      expect([outsideBox('ins'), outsideBox('del')]).toEqual([1, 1]);
      expect(sectionBreakRevisions(await (await DocxArchive.load(result.document)).getDocumentXml())).toEqual({ added: 1, removed: 0 });
    }
    await expectRoundTrip(original, revised, result);
  });

  for (const direction of ['added', 'removed'] as const) {
    for (const newPartHoldsBox of [false, true]) {
      const newPartName = newPartHoldsBox ? 'a new footer with its own text box' : 'a new plain footer';
      // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.20
      // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
      // @conformance ECMA-376 edition 5, Part 1 § 17.6.18
      // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
      // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
      test(`tracks the changed footer when the ${direction} break's section has ${newPartName}`, async () => {
        const [original, revised] = await (() => {
          const cover: PartSpec = newPartHoldsBox
            ? FOOTER('footer2.xml', { ...BASE_STORY, legend: 'Cover legend', boxText: 'Cover box' }, 'rIdCover')
            : { id: 'rIdCover', kind: 'footer', target: 'footer2.xml', xml: paragraph(text('Cover footer')) };
          const one = (story: Story, closing: string): Promise<Buffer> => {
            const spec = FOOTER('footer1.xml', story);
            return sectionedPackage(['Opening clause.', closing], [[spec]], [spec]);
          };
          const two = (story: Story, closing: string): Promise<Buffer> => {
            const spec = FOOTER('footer1.xml', story);
            return sectionedPackage(['Opening clause.', closing], [[cover], [spec]], [spec, cover]);
          };
          return direction === 'added'
            ? Promise.all([one(BASE_STORY, 'Closing clause draft.'), two(EDITED, 'Closing clause final.')])
            : Promise.all([two(BASE_STORY, 'Closing clause draft.'), one(EDITED, 'Closing clause final.')]);
        })();
        const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);
        expect(result.unrepresentedChanges).toBeUndefined();
        await expectRoundTrip(original, revised, result);
      });
    }
  }
});

describe('a section break beside a retained or a final section whose footer holds a text box (#1487)', { timeout: LOAD_SENSITIVE_TIMEOUT_MS }, () => {
  const FOOTER = (id: string, target: string, legend: string, boxText = 'Confidential'): PartSpec =>
    ({ id, kind: 'footer', target, xml: storyXml('DrawingML', { ...BASE_STORY, legend, boxText }) });
  const LEADING = FOOTER('rIdA', 'footer1.xml', 'Legend draft');
  const LEADING_EDITED = FOOTER('rIdA', 'footer1.xml', 'Legend final');
  const FINAL = FOOTER('rIdC', 'footer2.xml', 'Final section footer', 'Final section box');

  for (const direction of ['added', 'removed'] as const) {
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.20
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
    // @conformance ECMA-376 edition 5, Part 1 § 17.6.18
    // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
    // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
    test(`tracks the edited footer of a retained first section when an inheriting section after it is ${direction}`, async () => {
      const [original, revised] = await (() => {
        const two = (leading: PartSpec): Promise<Buffer> =>
          sectionedPackage(['First.', 'Last.'], [[leading], [FINAL]], [leading, FINAL]);
        const three = (leading: PartSpec): Promise<Buffer> =>
          sectionedPackage(['First.', 'Inserted middle.', 'Last.'], [[leading], [], [FINAL]], [leading, FINAL]);
        return direction === 'added'
          ? Promise.all([two(LEADING), three(LEADING_EDITED)])
          : Promise.all([three(LEADING), two(LEADING_EDITED)]);
      })();
      const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);
      expect(result.unrepresentedChanges).toBeUndefined();
      expect(await storyRevisionCount(result.document)).toBeGreaterThan(0);
      expect(sectionBreakRevisions(await (await DocxArchive.load(result.document)).getDocumentXml()))
        .toEqual(direction === 'added' ? { added: 1, removed: 0 } : { added: 0, removed: 1 });
      await expectRoundTrip(original, revised, result);
    });
  }

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.20
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  // @conformance ECMA-376 edition 5, Part 1 § 17.6.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  test('tracks the boxed header of the last section when an inheriting section is added and a boxed footer shared by every section changes', async () => {
    const [original, revised] = await (() => {
      const plainHeader = (id: string, target: string, value: string): PartSpec =>
        ({ id, kind: 'header', target, xml: paragraph(text(value)) });
      const boxedHeader = (legend: string): PartSpec =>
        ({ id: 'rIdH5', kind: 'header', target: 'header5.xml', xml: storyXml('DrawingML', { ...BASE_STORY, legend, boxText: 'Header box' }) });
      const cover = plainHeader('rIdH1', 'header1.xml', 'Cover header');
      const middle = plainHeader('rIdH3', 'header3.xml', 'Middle header');
      const before = { header: boxedHeader('Header legend draft'), footer: LEADING };
      const after = { header: boxedHeader('Header legend final'), footer: LEADING_EDITED };
      return Promise.all([
        sectionedPackage(['First.', 'Second.', 'Third.'],
          [[cover, before.footer], [middle], [before.header]], [cover, middle, before.header, before.footer]),
        sectionedPackage(['First.', 'Second.', 'Third.', 'Added last.'],
          [[cover, after.footer], [middle], [after.header], []], [cover, middle, after.header, after.footer]),
      ]);
    })();
    const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);
    expect(result.unrepresentedChanges).toBeUndefined();
    expect(sectionBreakRevisions(await (await DocxArchive.load(result.document)).getDocumentXml())).toEqual({ added: 1, removed: 0 });
    await expectRoundTrip(original, revised, result);
  });

  // The link's markup is the same in both, so only the address is left to list.
  for (const reference of ['the same', 'a renumbered'] as const) {
    // @conformance ECMA-376 edition 5, Part 1 § 17.16.22
    // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
    test(`lists a cover header link that leads elsewhere under ${reference} reference beside the same shape (#1993)`, async () => {
      const build = async (edited: boolean): Promise<Buffer> => {
        const cover: PartSpec = {
          id: edited && reference === 'a renumbered' ? 'rIdH7' : 'rIdH1', kind: 'header', target: 'header1.xml',
          xml: paragraph(`<w:hyperlink r:id="rId1">${text('Cover header')}</w:hyperlink>`),
        };
        const middle: PartSpec = { id: 'rIdH3', kind: 'header', target: 'header3.xml', xml: paragraph(text('Middle header')) };
        const last: PartSpec = {
          id: 'rIdH5', kind: 'header', target: 'header5.xml',
          xml: storyXml('DrawingML', { ...BASE_STORY, legend: edited ? 'Header final' : 'Header draft', boxText: 'Header box' }),
        };
        const footer = edited ? LEADING_EDITED : LEADING;
        const archive = await DocxArchive.load(await sectionedPackage(
          ['First.', 'Second.', 'Third.', ...(edited ? ['Added last.'] : [])],
          [[cover, footer], [middle], [last], ...(edited ? [[]] : [])], [cover, middle, last, footer]));
        archive.setFile('word/_rels/header1.xml.rels', `<Relationships xmlns="${PKG_NS}"><Relationship Id="rId1"` +
          ` Type="${R_NS}/hyperlink" Target="https://example.com/${edited ? 'two' : 'one'}" TargetMode="External"/></Relationships>`);
        return archive.save();
      };
      const [original, revised] = [await build(false), await build(true)];
      const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);
      expect(result.unrepresentedChanges).toEqual([{ scope: 'header', kind: 'changed', sectionIndex: 0, role: 'default',
        linkAddresses: [{ text: 'Cover header', original: 'https://example.com/one', revised: 'https://example.com/two' }] }]);
      await expectRoundTrip(original, revised, result);
    });
  }

  for (const direction of ['added', 'removed'] as const) {
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.20
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
    // @conformance ECMA-376 edition 5, Part 1 § 17.6.18
    // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
    // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
    test(`pairs a leading footer through the unequal run when its content matches a footer the final sections already pair (break ${direction})`, async () => {
      const [original, revised] = await (() => {
        const footer = (id: string, legend: string, rows: readonly string[]): PartSpec =>
          ({ id: `rId${id}`, kind: 'footer', target: `footer${id}.xml`, xml: storyXml('DrawingML', { ...BASE_STORY, legend, rows: [...rows] }) });
        const header = (legend: string): PartSpec =>
          ({ id: 'rIdH', kind: 'header', target: 'header1.xml', xml: storyXml('DrawingML', { ...BASE_STORY, legend }) });
        const two = sectionedPackage(['First.', 'Last.'],
          [[footer('1', 'Leading', [COMPANY]), header('Header draft')], [footer('2', 'Shared legend', [COMPANY, ADDRESS])]],
          [footer('1', 'Leading', [COMPANY]), footer('2', 'Shared legend', [COMPANY, ADDRESS]), header('Header draft')]);
        const three = sectionedPackage(['First.', 'Middle.', 'Last.'],
          [[footer('1', 'Shared legend', [COMPANY, ADDRESS]), header('Header final')], [], [footer('2', 'Final legend', [COMPANY, ADDRESS])]],
          [footer('1', 'Shared legend', [COMPANY, ADDRESS]), footer('2', 'Final legend', [COMPANY, ADDRESS]), header('Header final')]);
        return direction === 'added' ? Promise.all([two, three]) : Promise.all([three, two]);
      })();
      const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);
      expect(result.unrepresentedChanges).toBeUndefined();
      expect(sectionBreakRevisions(await (await DocxArchive.load(result.document)).getDocumentXml()))
        .toEqual(direction === 'added' ? { added: 1, removed: 0 } : { added: 0, removed: 1 });
      await expectRoundTrip(original, revised, result);
    });

    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.20
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
    // @conformance ECMA-376 edition 5, Part 1 § 17.6.18
    // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
    // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
    test(`pairs unchanged boxed headers that change sections when a boxed footer shared by every section changes (break ${direction})`, async () => {
      const [original, revised] = await (() => {
        const header = (id: string, legend: string): PartSpec =>
          ({ id: `rIdH${id}`, kind: 'header', target: `header${id}.xml`, xml: storyXml('DrawingML', { ...BASE_STORY, legend, boxText: `${legend} box` }) });
        const a = header('1', 'Header A');
        const b = header('2', 'Header B');
        const two = sectionedPackage(['First.', 'Last.'], [[LEADING, a], [b]], [LEADING, a, b]);
        const three = sectionedPackage(['First.', 'Middle.', 'Last.'], [[LEADING_EDITED, b], [], [a]], [LEADING_EDITED, a, b]);
        return direction === 'added' ? Promise.all([two, three]) : Promise.all([three, two]);
      })();
      const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);
      expect(result.unrepresentedChanges).toBeUndefined();
      expect(sectionBreakRevisions(await (await DocxArchive.load(result.document)).getDocumentXml()))
        .toEqual(direction === 'added' ? { added: 1, removed: 0 } : { added: 0, removed: 1 });
      await expectRoundTrip(original, revised, result);
    });
  }

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.20
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  // @conformance ECMA-376 edition 5, Part 1 § 17.6.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  test('tracks the edited first footer when a final section with a footer of its own is added', async () => {
    const [original, revised] = await Promise.all([
      sectionedPackage(['First.'], [[LEADING]], [LEADING]),
      sectionedPackage(['First.', 'Added last.'], [[LEADING_EDITED], [FINAL]], [LEADING_EDITED, FINAL]),
    ]);
    const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);
    expect(result.unrepresentedChanges).toBeUndefined();
    await expectRoundTrip(original, revised, result);
  });

  describe('a section-aligned pair never displaces a scaffold pair or hides an unpaired run story (#1502)', () => {
    // Boxed headers whose box text changes, one boxed footer shared by every
    // section and edited; the revised part names are reversed so story
    // identity cannot ride on file names.
    const headed = (labels: readonly string[], edited: boolean): Promise<Buffer> => {
      const shared: PartSpec = {
        id: 'rIdS', kind: 'footer', target: 'footer90.xml',
        xml: storyXml('DrawingML', { ...BASE_STORY, legend: `Shared ${edited}`, boxText: `Shared ${edited}` }),
      };
      const headers = new Map<string, PartSpec>();
      for (const label of new Set(labels)) {
        const index = 'ABC'.indexOf(label);
        const n = edited ? 3 - index : index + 1;
        headers.set(label, {
          id: `rIdH${n}`, kind: 'header', target: `header${n}.xml`,
          xml: storyXml('DrawingML', { ...BASE_STORY, legend: `scaffold ${index}`, boxText: `Box ${label} ${edited}` }),
        });
      }
      const references = labels.map((label, index) => [
        ...(index === 0 ? [shared] : []),
        ...(index > 0 && labels[index - 1] === label ? [] : [headers.get(label)!]),
      ]);
      return sectionedPackage(labels.map((_, index) => `Body ${index}.`), references, [shared, ...headers.values()]);
    };
    const sectionPages = (pages: string[], sectionOrdinal: number): string[] =>
      pages.filter((page) => page.startsWith(`${sectionOrdinal}:`));

    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.20
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
    // @conformance ECMA-376 edition 5, Part 1 § 17.6.18
    // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
    // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
    test('keeps the first section header paired by its scaffold when the revision adds sections with headers of their own', async () => {
      const [original, revised] = await Promise.all([headed(['A', 'A'], false), headed(['A', 'B', 'C', 'C'], true)]);
      const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);
      {
        expect(result.unrepresentedChanges?.filter((change) => change.sectionIndex === 0) ?? []).toEqual([]);
        const expected = sectionPages(await shownPages(original), 0);
        expect(sectionPages(await shownPages(result.document, rejectAllChanges), 0)).toEqual(expected);
        expect(sectionPages(await shownPages(await appliedByDocxCore(result.document, 'reject')), 0)).toEqual(expected);
        expect(await shownPages(result.document, acceptAllChanges)).toEqual(await shownPages(revised));
        await assertSchema(result.document);
      }
    });

    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.20
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
    // @conformance ECMA-376 edition 5, Part 1 § 17.6.18
    // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
    // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
    test('publishes a full redline or refuses, never a listed partial one, when the headers swap sections and new sections are added', async () => {
      const [original, revised] = await Promise.all([headed(['B', 'A'], false), headed(['A', 'B', 'C', 'C'], true)]);
      const outcome = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS).then(
          (result) => ({ result, error: undefined }),
          (error: unknown) => ({ result: undefined, error }),
        );
      if (outcome.result) {
        expect(outcome.result!.unrepresentedChanges).toBeUndefined();
        await expectRoundTrip(original, revised, outcome.result);
      } else {
        expect(outcome.error).toBeInstanceOf(UnsupportedTextBoxRevisionError);
      }
    });

    for (const sharedKind of ['footer', 'header'] as const) {
      // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.20
      // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
      // @conformance ECMA-376 edition 5, Part 1 § 17.6.18
      // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
      // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
      test(`publishes a full redline or refuses when a section showing an edited ${sharedKind === 'footer' ? 'header' : 'footer'} is removed and another story moves into its place`, async () => {
        const perSection: Kind = sharedKind === 'footer' ? 'header' : 'footer';
        const build = (labels: readonly string[], edited: boolean): Promise<Buffer> => {
          const shared: PartSpec = {
            id: 'rIdS', kind: sharedKind, target: `${sharedKind}90.xml`,
            xml: storyXml('DrawingML', { ...BASE_STORY, legend: `Shared${edited ? ' edited' : ''}`, boxText: 'Shared box' }),
          };
          const parts = new Map<string, PartSpec>();
          for (const label of new Set(labels)) {
            const n = parts.size + 1;
            parts.set(label, {
              id: `rId${n}`, kind: perSection, target: `${perSection}${n}.xml`,
              xml: storyXml('DrawingML', { ...BASE_STORY, legend: `${label}${edited && label === 'A' ? ' edited' : ''}`, boxText: label }),
            });
          }
          return sectionedPackage(labels.map((label, index) => `Body ${label} ${index}.`),
            labels.map((label, index) => [...(index === 0 ? [shared] : []), parts.get(label)!]), [shared, ...parts.values()]);
        };
        const [original, revised] = await Promise.all([build(['A', 'B', 'A'], false), build(['B', 'A'], true)]);
        const outcome = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS).then(
            (result) => ({ result, error: undefined }),
            (error: unknown) => ({ result: undefined, error }),
          );
        if (outcome.result) {
          expect(outcome.result!.unrepresentedChanges).toBeUndefined();
          await expectRoundTrip(original, revised, outcome.result);
        } else {
          expect(outcome.error).toBeInstanceOf(UnsupportedTextBoxRevisionError);
        }
      });
    }

    for (const role of ['first', 'even'] as const) {
      // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.20
      // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
      // @conformance ECMA-376 edition 5, Part 1 § 17.6.18
      // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
      // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
      test(`publishes a full redline or refuses when a ${role}-page header the settings do not display changes beside the shared-footer shape`, async () => {
        const build = (edited: boolean, added: boolean): Promise<Buffer> => {
          const cover: PartSpec = { id: 'rIdH1', kind: 'header', target: 'header1.xml', xml: paragraph(text('Cover header')) };
          const middle: PartSpec = { id: 'rIdH3', kind: 'header', target: 'header3.xml', xml: paragraph(text('Middle header')) };
          const last: PartSpec = { id: 'rIdH5', kind: 'header', target: 'header5.xml', xml: storyXml('DrawingML', { ...BASE_STORY, legend: edited ? 'Header final' : 'Header draft' }) };
          const shared: PartSpec = { id: 'rIdF', kind: 'footer', target: 'footer1.xml', xml: storyXml('DrawingML', { ...BASE_STORY, legend: edited ? 'Footer final' : 'Footer draft' }) };
          const dormant: PartSpec = {
            id: 'rIdD', kind: 'header', target: 'header9.xml', role,
            xml: paragraph(`<w:fldSimple w:instr="${edited ? 'AUTHOR' : 'TITLE'}">${text(edited ? 'Changed hidden text' : 'Original hidden text')}</w:fldSimple>`),
          };
          const bodies = ['First.', 'Second.', 'Third.', ...(added ? ['Added last.'] : [])];
          const references = [[cover, shared, dormant], [middle], [last], ...(added ? [[]] : [])];
          return sectionedPackage(bodies, references, [cover, middle, last, shared, dormant]);
        };
        const [original, revised] = await Promise.all([build(false, false), build(true, true)]);
        const outcome = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS).then(
            (result) => ({ result, error: undefined }),
            (error: unknown) => ({ result: undefined, error }),
          );
        if (outcome.result) {
          {
            expect(outcome.result!.unrepresentedChanges?.filter((change) => change.scope !== 'drawing') ?? []).toEqual([]);
            const hidden = async (buffer: Buffer): Promise<string> =>
              extractRoundTripComparisonText((await (await DocxArchive.load(buffer)).getFile('word/header9.xml'))!);
            const compared = outcome.result!.document;
            const rejected = await DocxArchive.load(compared);
            rejected.setFile('word/header9.xml', rejectAllChanges((await rejected.getFile('word/header9.xml'))!));
            expect(await hidden(await rejected.save())).toContain('Original hidden text');
            expect(await hidden(await appliedByDocxCore(compared, 'reject'))).toContain('Original hidden text');
          }
        } else {
          expect(outcome.error).toBeInstanceOf(UnsupportedTextBoxRevisionError);
        }
      });
    }

    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.20
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
    // @conformance ECMA-376 edition 5, Part 1 § 17.6.18
    // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
    // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
    test('publishes a full redline or refuses when a body content control property changes beside the shared-footer shape', async () => {
      const build = async (edited: boolean, added: boolean): Promise<Buffer> => {
        const cover: PartSpec = { id: 'rIdH1', kind: 'header', target: 'header1.xml', xml: paragraph(text('Cover header')) };
        const middle: PartSpec = { id: 'rIdH3', kind: 'header', target: 'header3.xml', xml: paragraph(text('Middle header')) };
        const last: PartSpec = { id: 'rIdH5', kind: 'header', target: 'header5.xml', xml: storyXml('DrawingML', { ...BASE_STORY, legend: edited ? 'Header final' : 'Header draft' }) };
        const shared: PartSpec = { id: 'rIdF', kind: 'footer', target: 'footer1.xml', xml: storyXml('DrawingML', { ...BASE_STORY, legend: edited ? 'Footer final' : 'Footer draft' }) };
        const bodies = ['First.', 'Second.', 'Third.', ...(added ? ['Added last.'] : [])];
        const references = [[cover, shared], [middle], [last], ...(added ? [[]] : [])];
        const archive = await DocxArchive.load(await sectionedPackage(bodies, references, [cover, middle, last, shared]));
        const control = `<w:sdt><w:sdtPr><w:alias w:val="${edited ? 'Final' : 'Draft'}"/><w:tag w:val="clause"/></w:sdtPr>` +
          `<w:sdtContent>${paragraph(text('Controlled text'))}</w:sdtContent></w:sdt>`;
        archive.setDocumentXml((await archive.getDocumentXml()).replace('<w:p>', `${control}<w:p>`));
        return archive.save();
      };
      const [original, revised] = await Promise.all([build(false, false), build(true, true)]);
      const outcome = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS).then(
          (result) => ({ result, error: undefined }),
          (error: unknown) => ({ result: undefined, error }),
        );
      if (outcome.result) {
        expect(outcome.result!.unrepresentedChanges?.filter((change) => change.scope !== 'drawing') ?? []).toEqual([]);
      } else {
        expect(outcome.error).toBeInstanceOf(UnsupportedTextBoxRevisionError);
      }
    });
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.20
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  // @conformance ECMA-376 edition 5, Part 1 § 17.6.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  // Word writes new ids on paragraphs and runs whenever it saves, so a footer
  // nobody touched differs from its original in them.
  const saved = (session: string, part: PartSpec = LEADING): PartSpec => ({
    ...part,
    xml: part.xml.replaceAll('<w:p>',
      `<w:p w:rsidR="${session}" w:rsidRDefault="${session}" w14:paraId="${session}" w14:textId="77777777">`),
  });

  for (const direction of ['added', 'removed'] as const) {
    test(`pairs a boxed footer that differs only in Word's save ids when another section is ${direction}`, async () => {
      const plain = (id: string, value: string): PartSpec =>
        ({ id: `rIdP${id}`, kind: 'footer', target: `footer5${id}.xml`, xml: paragraph(text(value)) });
      const [first, middle, last] = [plain('1', 'Opening pages'), plain('2', 'Middle pages'), plain('3', 'Closing pages')];
      const long = (boxed: PartSpec): Promise<Buffer> => sectionedPackage(
        ['First.', 'Boxed.', 'Middle.', 'Last.'], [[first], [boxed], [middle], [last]], [first, boxed, middle, last]);
      const short = (boxed: PartSpec): Promise<Buffer> => sectionedPackage(
        ['First.', 'Boxed.', 'Last.'], [[first], [boxed], [last]], [first, boxed, last]);
      const [before, after] = [saved('00AA0001'), saved('00BB0002')];
      const [original, revised] = await Promise.all(
        direction === 'added' ? [short(before), long(after)] : [long(before), short(after)]);
      const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);
      expect(result.unrepresentedChanges).toBeUndefined();
      const untouched = (await (await DocxArchive.load(result.document)).getFile('word/footer1.xml'))!;
      expect(untouched).not.toMatch(/<w:(?:ins|del) /u);
      await expectRoundTrip(original, revised, result);
    });
  }

  // Two copies of a footer in one document differ in nothing but those ids,
  // which then tell the copies apart.
  const TWIN: PartSpec = saved('00CC0003', { ...LEADING, id: 'rIdTwin', target: 'footer60.xml' });
  const EDITED_LEADING = saved('00AA0001', LEADING_EDITED);

  test('tracks an edit in one of two footers alike but for their save ids when a section is added', async () => {
    const [original, revised] = await Promise.all([
      sectionedPackage(['First.', 'Second.'], [[saved('00AA0001')], [TWIN]], [saved('00AA0001'), TWIN]),
      sectionedPackage(['First.', 'Second.', 'Third.'], [[EDITED_LEADING], [TWIN], []], [EDITED_LEADING, TWIN]),
    ]);
    const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);
    expect(result.unrepresentedChanges).toBeUndefined();
    expect(await storyRevisionCount(result.document)).toBeGreaterThan(0);
    await expectRoundTrip(original, revised, result);
  });

  // The unedited copy would match the original footer and leave its edited
  // version, with the edit, untracked.
  test('publishes a full redline or refuses when a copy of a footer is added and the footer itself is edited and saved again', async () => {
    const other = (session: string, target: string): PartSpec =>
      saved(session, { ...FINAL, id: `rId${target.replace('.xml', '')}`, target });
    const boxed = (session: string, target: string, boxText = 'Confidential'): PartSpec =>
      saved(session, FOOTER(`rId${target.replace('.xml', '')}`, target, 'Legend draft', boxText));
    const [d, a] = [other('00AA0001', 'footer1.xml'), boxed('00AA0002', 'footer2.xml')];
    const [copy, d2, edited] = [
      boxed('00BB0001', 'footer3.xml'), other('00BB0002', 'footer2.xml'),
      boxed('00BB0003', 'footer1.xml', 'Confidential draft'),
    ];
    const [original, revised] = await Promise.all([
      sectionedPackage(['One.', 'Two.', 'Three.', 'Four.'], [[d], [a], [d], [d]], [d, a]),
      sectionedPackage(['New.', 'One.', 'Two.', 'Three.', 'Four.'], [[copy], [d2], [edited], [d2], [d2]], [copy, d2, edited]),
    ]);
    const outcome = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS).catch((error: unknown) => error);
    if (outcome instanceof Error) {
      expect(outcome).toBeInstanceOf(UnsupportedTextBoxRevisionError);
      return;
    }
    expect((outcome as TaggedCompareResult).unrepresentedChanges).toBeUndefined();
    await expectRoundTrip(original, revised, outcome as TaggedCompareResult);
  });

  test('tracks an edited footer when a section with a copy of the unedited one is added before it', async () => {
    const [original, revised] = await Promise.all([
      sectionedPackage(['Second.'], [[saved('00AA0001')]], [saved('00AA0001')]),
      sectionedPackage(['First.', 'Second.'], [[TWIN], [EDITED_LEADING]], [TWIN, EDITED_LEADING]),
    ]);
    const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);
    expect(result.unrepresentedChanges).toBeUndefined();
    expect(await storyRevisionCount(result.document)).toBeGreaterThan(0);
    await expectRoundTrip(original, revised, result);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.20
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  // @conformance ECMA-376 edition 5, Part 1 § 17.6.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  test('keeps an unchanged first footer paired with itself when the final section and its footer are removed', async () => {
    const [original, revised] = await Promise.all([
      sectionedPackage(['First.', 'Last.'], [[LEADING], [FINAL]], [LEADING, FINAL]),
      sectionedPackage(['First.'], [[LEADING]], [LEADING]),
    ]);
    const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);
    // The final section's pages show the revised body-level references after
    // Reject All too (a w:sectPrChange snapshot cannot carry them), so the
    // removed final footer cannot be shown again and stays listed. The
    // unchanged first footer must not be paired with the removed one, which
    // would show the removed story on the first section's pages instead.
    {
      expect(result.unrepresentedChanges).toEqual([{ scope: 'footer', kind: 'removed', sectionIndex: 1, role: 'default',
        wording: { original: expect.stringContaining('Final section footer'), revised: expect.stringContaining('Legend draft') } }]);
      const expectedAccepted = await shownPages(revised);
      expect(await shownPages(result.document, acceptAllChanges)).toEqual(expectedAccepted);
      expect(await shownPages(await appliedByDocxCore(result.document, 'accept'))).toEqual(expectedAccepted);
      const firstSection = (pages: string[]): string[] => pages.filter((page) => page.startsWith('0:'));
      const expectedFirst = firstSection(await shownPages(original));
      expect(firstSection(await shownPages(result.document, rejectAllChanges))).toEqual(expectedFirst);
      expect(firstSection(await shownPages(await appliedByDocxCore(result.document, 'reject')))).toEqual(expectedFirst);
      expect(await bodyText(result.document, rejectAllChanges)).toBe(await bodyText(original));
      expect(await liveSectionCount(result.document, rejectAllChanges)).toBe(await liveSectionCount(original));
    }
    await assertSchema(result.document);
  });
});

/**
 * What an ODT export shows: the body text (`content.xml`) and the distinct
 * header and footer texts (LibreOffice keeps them in `styles.xml` master
 * pages, one per page style a section uses).
 */
async function odtView(odt: Buffer): Promise<{ body: string; header: string[]; footer: string[] }> {
  const zip = await JSZip.loadAsync(odt);
  const OFFICE_NS = 'urn:oasis:names:tc:opendocument:xmlns:office:1.0';
  const STYLE_NS = 'urn:oasis:names:tc:opendocument:xmlns:style:1.0';
  const content = parseXml(await zip.file('content.xml')!.async('string'));
  const styles = parseXml(await zip.file('styles.xml')!.async('string'));
  const stories = (localName: string): string[] => [...new Set(
    Array.from(styles.getElementsByTagNameNS(STYLE_NS, localName)).map((story) => story.textContent ?? ''),
  )].sort();
  return {
    body: Array.from(content.getElementsByTagNameNS(OFFICE_NS, 'text')).map((body) => body.textContent ?? '').join(''),
    header: stories('header'),
    footer: stories('footer'),
  };
}

// Explicit opt-in: a requested reader run must fail, never silently skip an
// unusable LibreOffice. LibreOffice does not resolve a section break tracked
// on paragraph marks (#1465), so only the text it shows is held here: the
// body and the header/footer stories.
const reader = process.env.SAFE_DOCX_SECTION_BREAK_TEXT_BOX_READER_REQUIRED === '1' ? describe : describe.skip;
reader('LibreOffice reads a footer text-box redline across a section break (#1487)', () => {
  for (const direction of ['added', 'removed'] as const) {
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.20
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
    // @conformance ECMA-376 edition 5, Part 1 § 17.6.18
    // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
    // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
    test(`accepts to the revised footer and rejects to the original one when a section break is ${direction}`, async () => {
      const { runLibreOfficeOracle } = await import('@usejunior/docx-core/testing');
      const part = (story: Story): PartSpec =>
        ({ id: 'rIdStory', kind: 'footer', target: 'footer1.xml', xml: storyXml('DrawingML', story) });
      const before = part(BASE_STORY);
      const after = part({ ...BASE_STORY, legend: 'Legend final', boxText: 'Confidential draft' });
      const one = (spec: PartSpec, closing: string): Promise<Buffer> =>
        sectionedPackage(['Opening clause.', closing], [[spec]], [spec]);
      const two = (spec: PartSpec, closing: string): Promise<Buffer> =>
        sectionedPackage(['Opening clause.', closing], [[spec], [spec]], [spec]);
      const [original, revised] = direction === 'added'
        ? await Promise.all([one(before, 'Closing clause draft.'), two(after, 'Closing clause final.')])
        : await Promise.all([two(before, 'Closing clause draft.'), one(after, 'Closing clause final.')]);
      const { document } = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);
      const packages: Buffer[] = [];
      await runLibreOfficeOracle(
        [
          { op: 'reject' as const, docx: original, saveAs: 'odt' as const },
          { op: 'accept' as const, docx: revised, saveAs: 'odt' as const },
          { op: 'accept' as const, docx: document, saveAs: 'odt' as const },
          { op: 'reject' as const, docx: document, saveAs: 'odt' as const },
        ],
        undefined,
        (index: number, bytes: Buffer) => { packages[index] = bytes; },
      );
      const [originalRejected, revisedAccepted, accepted, rejected] = await Promise.all(packages.map(odtView));
      if (process.env.SAFE_DOCX_READER_EVIDENCE) console.log('LO-EVIDENCE', direction, JSON.stringify({ originalRejected, revisedAccepted, accepted, rejected }));
      expect(originalRejected!.footer.join()).toContain('Legend draft');
      expect(revisedAccepted!.footer.join()).toContain('Legend final');
      expect(accepted!.body).toBe(revisedAccepted!.body);
      expect(rejected!.body).toBe(originalRejected!.body);
      expect(accepted!.footer).toEqual(revisedAccepted!.footer);
      if (direction === 'added') {
        expect(rejected!.footer).toEqual(originalRejected!.footer);
      } else {
        // Rejecting a removed break restores a section LibreOffice gives a
        // page style of its own (#1465); that copy of the footer repeats the
        // box text. Every footer it shows is still the original story, with
        // none of the revised text.
        for (const footer of rejected!.footer) {
          expect(footer.startsWith(originalRejected!.footer[0]!)).toBe(true);
          expect(footer).not.toContain('Legend final');
          expect(footer).not.toContain('Confidential draft');
        }
      }
    }, 600_000);
  }
});

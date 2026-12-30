/**
 * A header or footer attached to, dropped from, or newly owned by a section
 * that both documents keep is tracked as the slot's content, not left in
 * `unrepresentedChanges`.
 *
 * A section with no reference of a type shows the previous section's story,
 * or a blank one in the first section (§17.10.5, §17.10.2), and
 * `w:sectPrChange` cannot hold references (§17.13.5.32, #944). Each case
 * checks what every first, odd and even page of every section shows after
 * Accept All and Reject All, with docx-compare's appliers and with docx-core's
 * `acceptChanges`/`rejectChanges`, against the revised and the original
 * document, plus body text and the emitted-document schema gate.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.5
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.2
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
 * @see https://github.com/UseJunior/safe-docx/issues/1394
 */

import { createHash } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { describe, expect, test } from 'vitest';
import JSZip from 'jszip';
import { DocxArchive, DocxDocument, OOXML, parseXml } from '@usejunior/docx-core';
import { buildDocxFromBodyXml } from '../testing/ooxml-fixtures.js';
import { PAGE_NUMBER_FOOTER_PARAGRAPH } from '../testing/footer-story-fixture.js';
import { extractRoundTripComparisonText } from '../fieldComparisonSemantics.js';
import { compareDocumentsAtomizer, type TaggedCompareResult } from './pipeline.js';
import { acceptAllChanges, rejectAllChanges } from './trackChangesAcceptorAst.js';
import {
  isBlankStoryPart,
  pageStorySlots,
  resolveEffectiveStoryBindings,
} from './effectiveStoryBindings.js';
import { reportSlotChangesAgainstInputs } from './storySlotNormalization.js';

const W_NS = OOXML.W_NS;
const R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
// Each case compares, applies twice per applier and runs the schema gate.
const LOAD_SENSITIVE_TIMEOUT_MS = 30_000;
const COMPARE_OPTIONS = { author: 'Comparison', date: new Date('2026-11-13T00:00:00.000Z') };
const PAGE_SETUP =
  '<w:pgSz w:w="12240" w:h="15840"/>' +
  '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>';
const schemaScript = fileURLToPath(
  new URL('../../../../scripts/check_emitted_document_schema.mjs', import.meta.url),
);

type Kind = 'header' | 'footer';
type Role = 'default' | 'first' | 'even';
interface Part { id: string; kind: Kind; target: string; xml: string }

const paragraph = (text: string): string => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const ref = (kind: Kind, id: string, role: Role = 'default'): string =>
  `<w:${kind}Reference w:type="${role}" r:id="${id}"/>`;
const sectionEnd = (text: string, references: string): string =>
  `<w:p><w:pPr><w:sectPr>${references.replace('<w:titlePg/>', '')}${PAGE_SETUP}` +
  `${references.includes('<w:titlePg/>') ? '<w:titlePg/>' : ''}</w:sectPr></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
const vmlBox = (text: string): string =>
  '<w:p><w:r><w:pict><v:shape id="box1" style="width:200pt;height:40pt"><v:textbox><w:txbxContent>' +
  `${paragraph(text)}</w:txbxContent></v:textbox></v:shape></w:pict></w:r></w:p>`;
const story = (id: string, kind: Kind, target: string, contentXml: string): Part => {
  const root = kind === 'header' ? 'w:hdr' : 'w:ftr';
  return {
    id,
    kind,
    target,
    xml: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><${root} xmlns:w="${W_NS}" ` +
      `xmlns:v="urn:schemas-microsoft-com:vml">${contentXml}</${root}>`,
  };
};

async function packageWith(body: string, finalSectPr: string, parts: Part[]): Promise<Buffer> {
  const archive = await DocxArchive.load(await buildDocxFromBodyXml(body, [], { namespaces: { r: R_NS } }));
  archive.setDocumentXml((await archive.getDocumentXml())
    .replace('<w:sectPr/>', `<w:sectPr>${finalSectPr.replace('<w:titlePg/>', '')}${PAGE_SETUP}` +
      `${finalSectPr.includes('<w:titlePg/>') ? '<w:titlePg/>' : ''}</w:sectPr>`));
  archive.setFile(
    'word/_rels/document.xml.rels',
    `<Relationships xmlns="${PKG_NS}">` +
      parts.map((entry) => `<Relationship Id="${entry.id}" Type="${R_NS}/${entry.kind}" Target="${entry.target}"/>`).join('') +
      `</Relationships>`,
  );
  for (const entry of parts) archive.setFile(`word/${entry.target}`, entry.xml);
  const contentTypes = (await archive.getFile('[Content_Types].xml'))!;
  archive.setFile('[Content_Types].xml', contentTypes.replace('</Types>', parts.map((entry) =>
    `<Override PartName="/word/${entry.target}" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.${entry.kind}+xml"/>`,
  ).join('') + '</Types>'));
  return archive.save();
}

type Projection = (xml: string) => string;

/**
 * What each first, odd and even page of each section shows:
 * `<section>:<kind>:<page>=<text>`, `-` for a blank story or none.
 */
async function shownPages(buffer: Buffer, project: Projection = (xml) => xml): Promise<string[]> {
  const archive = await DocxArchive.load(buffer);
  const bindings = resolveEffectiveStoryBindings({
    documentXml: project(await archive.getDocumentXml()),
    relationshipsXml: await archive.getFile('word/_rels/document.xml.rels'),
    settingsXml: await archive.getFile('word/settings.xml'),
  });
  const shown: string[] = [];
  for (const { page, slot } of pageStorySlots(bindings)) {
    const xml = slot.targetPath ? await archive.getFile(slot.targetPath) : null;
    const projected = xml === null ? null : project(xml);
    const text = projected === null || isBlankStoryPart(projected)
      ? '-'
      : Array.from(parseXml(projected).getElementsByTagNameNS(W_NS, 'p'))
        .filter((element) => (element.parentNode as Element).localName !== 'txbxContent')
        .map((element) => Array.from(element.getElementsByTagNameNS(W_NS, 't'))
          .map((textElement) => textElement.textContent ?? '').join(''))
        .filter((line) => line !== '').join(' / ');
    shown.push(`${slot.sectionOrdinal}:${slot.kind}:${page}=${text}`);
  }
  return shown;
}

async function shownAfterDocxCore(buffer: Buffer, mode: 'accept' | 'reject'): Promise<string[]> {
  const document = await DocxDocument.load(buffer);
  if (mode === 'accept') await document.acceptChanges();
  else await document.rejectChanges();
  return shownPages((await document.toBuffer()).buffer);
}

/**
 * The gate validates `word/document.xml`; each header/footer part's blocks
 * (CT_HdrFtr holds the same block-level content as a body) are validated as
 * a document body of their own.
 */
async function assertSchema(buffer: Buffer): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), 'sdx-1394-'));
  try {
    const paths = [join(directory, 'compared.docx')];
    await writeFile(paths[0]!, buffer);
    const archive = await DocxArchive.load(buffer);
    for (const part of archive.listFiles().filter((name) => /^word\/(header|footer)[^/]*\.xml$/u.test(name))) {
      const xml = (await archive.getFile(part))!;
      const asDocument = xml
        .replace(/<w:(hdr|ftr)(\s[^>]*)?>/u, (_match, _root, attributes = '') => `<w:document${attributes}><w:body>`)
        .replace(/<\/w:(hdr|ftr)>\s*$/u, '</w:body></w:document>');
      const path = join(directory, `${part.replace(/\W/gu, '_')}.xml`);
      await writeFile(path, asDocument);
      paths.push(path);
    }
    const check = spawnSync(process.execPath, [schemaScript, ...paths], { encoding: 'utf8' });
    expect(check.status, check.stdout + check.stderr).toBe(0);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/** `w:spacing/@w:after` values in the default header the package selects, after a projection by either applier. */
async function headerSpacing(buffer: Buffer, mode: 'accept' | 'reject', applier: 'ast' | 'core'): Promise<string[]> {
  let projected = buffer;
  let project: Projection = (xml) => xml;
  if (applier === 'core') {
    const document = await DocxDocument.load(buffer);
    if (mode === 'accept') await document.acceptChanges();
    else await document.rejectChanges();
    projected = (await document.toBuffer()).buffer;
  } else {
    project = mode === 'accept' ? acceptAllChanges : rejectAllChanges;
  }
  const archive = await DocxArchive.load(projected);
  const bindings = resolveEffectiveStoryBindings({
    documentXml: project(await archive.getDocumentXml()),
    relationshipsXml: await archive.getFile('word/_rels/document.xml.rels'),
  });
  const path = pageStorySlots(bindings).find(({ slot }) => slot.kind === 'header')?.slot.targetPath;
  if (!path) return [];
  return Array.from(parseXml(project((await archive.getFile(path))!)).getElementsByTagNameNS(W_NS, 'spacing'))
    .map((element) => element.getAttributeNS(W_NS, 'after') ?? '');
}

/** Tracked revisions in the story parts the compared package selects. */
async function storyRevisionCount(buffer: Buffer): Promise<number> {
  const archive = await DocxArchive.load(buffer);
  let count = 0;
  for (const path of archive.listFiles().filter((name) => /^word\/(header|footer)[^/]*\.xml$/u.test(name))) {
    const document = parseXml((await archive.getFile(path))!);
    count += document.getElementsByTagNameNS(W_NS, 'ins').length + document.getElementsByTagNameNS(W_NS, 'del').length;
  }
  return count;
}

/** Header/footer references nested in a `w:sectPrChange` snapshot (CT_SectPrBase forbids them). */
async function snapshotStoryReferences(buffer: Buffer): Promise<number> {
  const document = parseXml(await (await DocxArchive.load(buffer)).getDocumentXml());
  return Array.from(document.getElementsByTagNameNS(W_NS, 'sectPrChange')).reduce(
    (count, change) =>
      count +
      change.getElementsByTagNameNS(W_NS, 'headerReference').length +
      change.getElementsByTagNameNS(W_NS, 'footerReference').length,
    0,
  );
}

const bodyText = async (buffer: Buffer, project: Projection = (xml) => xml): Promise<string> =>
  extractRoundTripComparisonText(project(await (await DocxArchive.load(buffer)).getDocumentXml()));

/** Text inside the text boxes of every story part after a projection. */
async function textBoxText(buffer: Buffer, project: Projection): Promise<string> {
  const archive = await DocxArchive.load(buffer);
  const texts: string[] = [];
  for (const path of archive.listFiles().filter((name) => /^word\/(header|footer)[^/]*\.xml$/u.test(name)).sort()) {
    const document = parseXml(project((await archive.getFile(path))!));
    for (const content of Array.from(document.getElementsByTagNameNS(W_NS, 'txbxContent'))) {
      texts.push(Array.from(content.getElementsByTagNameNS(W_NS, 't')).map((element) => element.textContent).join(''));
    }
  }
  return texts.join(' / ');
}

async function expectSlotRedline(
  original: Buffer,
  revised: Buffer,
  result: TaggedCompareResult,
): Promise<void> {
  expect(await storyRevisionCount(result.document)).toBeGreaterThan(0);
  expect(await snapshotStoryReferences(result.document)).toBe(0);
  {
    const expectedAccepted = await shownPages(revised, acceptAllChanges);
    const expectedRejected = await shownPages(original, rejectAllChanges);
    expect(await shownPages(result.document, acceptAllChanges)).toEqual(expectedAccepted);
    expect(await shownPages(result.document, rejectAllChanges)).toEqual(expectedRejected);
    expect(await shownAfterDocxCore(result.document, 'accept')).toEqual(expectedAccepted);
    expect(await shownAfterDocxCore(result.document, 'reject')).toEqual(expectedRejected);
  }
  expect(await bodyText(result.document, acceptAllChanges)).toBe(await bodyText(revised));
  expect(await bodyText(result.document, rejectAllChanges)).toBe(await bodyText(original));
  expect(result.unrepresentedChanges).toBeUndefined();
  await assertSchema(result.document);
}

describe('header/footer attached to or dropped from a surviving section (#1394)', { timeout: LOAD_SENSITIVE_TIMEOUT_MS }, () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  test(
    'tracks a default footer added to a one-section document that had none',
    async () => {
      const [original, revised] = await Promise.all([
          packageWith(paragraph('Body'), '', []),
          packageWith(paragraph('Body, revised'), ref('footer', 'rIdF'), [
            story('rIdF', 'footer', 'footer1.xml', paragraph('Confidential')),
          ]),
        ]);
      const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);
      await expectSlotRedline(original, revised, result);
      {
        const footer = (await (await DocxArchive.load(result.document)).getFile('word/footer1.xml'))!;
        expect(parseXml(footer).getElementsByTagNameNS(W_NS, 'ins').length).toBeGreaterThan(0);
        expect(extractRoundTripComparisonText(rejectAllChanges(footer)).trim()).toBe('');
        expect(extractRoundTripComparisonText(acceptAllChanges(footer))).toBe('Confidential');
      }
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  test(
    'tracks a text-box footer added to a section that had none',
    async () => {
      const [original, revised] = await Promise.all([
          packageWith(paragraph('Body'), '', []),
          packageWith(paragraph('Body, revised'), ref('footer', 'rIdF'), [
            story('rIdF', 'footer', 'footer1.xml', vmlBox('Boxed notice') + paragraph('Confidential')),
          ]),
        ]);
      const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);
      await expectSlotRedline(original, revised, result);
      expect(await textBoxText(result.document, acceptAllChanges)).toBe('Boxed notice');
      expect(await textBoxText(result.document, rejectAllChanges)).toBe('');
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  test(
    'tracks a header added to the first section that a later section inherits',
    async () => {
      const [original, revised] = await Promise.all([
          packageWith(sectionEnd('One', '') + paragraph('Two'), '', []),
          packageWith(sectionEnd('One', ref('header', 'rIdH')) + paragraph('Two, revised'), '', [
            story('rIdH', 'header', 'header1.xml', paragraph('Draft')),
          ]),
        ]);
      const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);
      await expectSlotRedline(original, revised, result);
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  test(
    'tracks a default footer dropped from a one-section document',
    async () => {
      const [original, revised] = await Promise.all([
          packageWith(paragraph('Body'), ref('footer', 'rIdF'), [
            story('rIdF', 'footer', 'footer1.xml', paragraph('Confidential')),
          ]),
          packageWith(paragraph('Body, revised'), '', []),
        ]);
      const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);
      await expectSlotRedline(original, revised, result);
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  test(
    'tracks a text-box footer dropped from a surviving section without wrapping its carrier',
    async () => {
      const [original, revised] = await Promise.all([
          packageWith(paragraph('Body'), ref('footer', 'rIdF'), [
            story('rIdF', 'footer', 'footer1.xml', vmlBox('Boxed notice') + paragraph('Confidential')),
          ]),
          packageWith(paragraph('Body, revised'), '', []),
        ]);
      const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);
      await expectSlotRedline(original, revised, result);
      expect(await textBoxText(result.document, acceptAllChanges)).toBe('');
      expect(await textBoxText(result.document, rejectAllChanges)).toBe('Boxed notice');
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  test(
    'tracks a first-page header dropped from a section that keeps its title page',
    async () => {
      const [original, revised] = await Promise.all([
          packageWith(paragraph('Body'), ref('header', 'rIdH', 'first') + '<w:titlePg/>', [
            story('rIdH', 'header', 'header1.xml', paragraph('Cover page header')),
          ]),
          packageWith(paragraph('Body, revised'), '<w:titlePg/>', []),
        ]);
      const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);
      await expectSlotRedline(original, revised, result);
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  test(
    'tracks a later section that drops its own footer and inherits the previous one',
    async () => {
      const inherited = story('rIdA', 'footer', 'footer1.xml', paragraph('Inherited footer'));
      const [original, revised] = await Promise.all([
          packageWith(sectionEnd('One', ref('footer', 'rIdA')) + paragraph('Two'), ref('footer', 'rIdB'), [
            inherited,
            story('rIdB', 'footer', 'footer2.xml', paragraph('Own footer')),
          ]),
          packageWith(sectionEnd('One', ref('footer', 'rIdA')) + paragraph('Two, revised'), '', [inherited]),
        ]);
      const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);
      await expectSlotRedline(original, revised, result);
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  test(
    'tracks a later section that gets its own text-box footer in place of the inherited one',
    async () => {
      const inherited = story('rIdA', 'footer', 'footer1.xml', paragraph('Inherited footer'));
      const [original, revised] = await Promise.all([
          packageWith(sectionEnd('One', ref('footer', 'rIdA')) + paragraph('Two'), '', [inherited]),
          packageWith(sectionEnd('One', ref('footer', 'rIdA')) + paragraph('Two, revised'), ref('footer', 'rIdB'), [
            inherited,
            story('rIdB', 'footer', 'footer2.xml', vmlBox('Boxed notice') + paragraph('Own footer')),
          ]),
        ]);
      const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);
      await expectSlotRedline(original, revised, result);
      expect(await textBoxText(result.document, acceptAllChanges)).toBe('Boxed notice');
      expect(await textBoxText(result.document, rejectAllChanges)).toBe('');
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  test(
    'tracks a default footer attached to a section that lists its other references header, footer, header, footer',
    async () => {
      const parts = [
        story('rIdHd', 'header', 'header1.xml', paragraph('Header')),
        story('rIdHf', 'header', 'header2.xml', paragraph('First header')),
        story('rIdFf', 'footer', 'footer2.xml', paragraph('First footer')),
      ];
      const footer = story('rIdFd', 'footer', 'footer1.xml', paragraph('Last Updated October 2025'));
      const [original, revised] = await Promise.all([
          packageWith(paragraph('Body'),
            ref('header', 'rIdHd') + ref('header', 'rIdHf', 'first') + ref('footer', 'rIdFf', 'first') + '<w:titlePg/>', parts),
          packageWith(paragraph('Body, revised'),
            ref('header', 'rIdHd') + ref('footer', 'rIdFd') + ref('header', 'rIdHf', 'first') + ref('footer', 'rIdFf', 'first') +
              '<w:titlePg/>', [...parts, footer]),
        ]);
      const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);
      await expectSlotRedline(original, revised, result);
    },
  );

  for (const direction of ['attached', 'dropped'] as const) {
    // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
    // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
    test(
      `tracks a header ${direction} with its own paragraph-property history, leaving a plain blank story where there is none`,
      async () => {
        const header = story('rIdH', 'header', 'header1.xml',
          '<w:p><w:pPr><w:spacing w:after="2000"/><w:pPrChange w:id="30" w:author="Prior" w:date="2026-01-01T00:00:00Z">' +
          '<w:pPr><w:spacing w:after="1000"/></w:pPr></w:pPrChange></w:pPr><w:r><w:t>History</w:t></w:r></w:p>');
        const withHeader = await packageWith(paragraph('Body'), ref('header', 'rIdH'), [header]);
        const withoutHeader = await packageWith(paragraph('Body, revised'), '', []);
        const [original, revised] = await (direction === 'attached' ? [withoutHeader, withHeader] : [withHeader, withoutHeader]);
        const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);
        await expectSlotRedline(original, revised, result);
        {
          const blankSide = direction === 'attached' ? 'reject' : 'accept';
          expect(await headerSpacing(result.document, blankSide, 'ast')).toEqual([]);
          expect(await headerSpacing(result.document, blankSide, 'core')).toEqual([]);
        }
      },
    );
  }

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  test(
    'tracks one boxed header attached to the default and first-page slots of one section and the default slot of the next',
    async () => {
      const header = story('rIdH', 'header', 'header1.xml', vmlBox('Boxed notice') + paragraph('Shared header'));
      const [original, revised] = await Promise.all([
          packageWith(sectionEnd('One', '<w:titlePg/>') + paragraph('Two'), '', []),
          packageWith(
            sectionEnd('One', ref('header', 'rIdH') + ref('header', 'rIdH', 'first') + '<w:titlePg/>') + paragraph('Two, revised'),
            ref('header', 'rIdH'),
            [header],
          ),
        ]);
      const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);
      await expectSlotRedline(original, revised, result);
      expect(await textBoxText(result.document, acceptAllChanges)).toBe('Boxed notice');
      expect(await textBoxText(result.document, rejectAllChanges)).toBe('');
    },
  );

  const blockContainerHeaders = {
    'ends in a content control':
      '<w:sdt><w:sdtPr/><w:sdtContent><w:p><w:pPr><w:spacing w:after="2000"/></w:pPr><w:r><w:t>Control</w:t></w:r></w:p>' +
      '</w:sdtContent></w:sdt>',
    'holds a content control before its last paragraph':
      '<w:sdt><w:sdtPr/><w:sdtContent><w:p><w:pPr><w:spacing w:after="2000"/></w:pPr><w:r><w:t>Control</w:t></w:r></w:p>' +
      '</w:sdtContent></w:sdt><w:p/>',
    'holds custom XML before its last paragraph':
      '<w:customXml w:element="notice"><w:p><w:pPr><w:spacing w:after="2000"/></w:pPr><w:r><w:t>Custom</w:t></w:r></w:p>' +
      '</w:customXml><w:p/>',
    'holds a bordered table before its last paragraph':
      '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/><w:tblBorders><w:top w:val="single" w:sz="4" w:space="0" w:color="auto"/>' +
      '</w:tblBorders></w:tblPr><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/>' +
      '</w:tcPr><w:p><w:r><w:t>Cell</w:t></w:r></w:p></w:tc></w:tr></w:tbl><w:p/>',
  };
  for (const [shape, content] of Object.entries(blockContainerHeaders)) {
    for (const direction of ['attached', 'dropped'] as const) {
      // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
      // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
      // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
      test(
        `tracks a header ${direction} that ${shape}, leaving a plain blank story where there is none`,
        async () => {
          const header = story('rIdH', 'header', 'header1.xml', content);
          const withHeader = await packageWith(paragraph('Body'), ref('header', 'rIdH'), [header]);
          const withoutHeader = await packageWith(paragraph('Body, revised'), '', []);
          const [original, revised] = await (direction === 'attached' ? [withoutHeader, withHeader] : [withHeader, withoutHeader]);
          const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);
          await expectSlotRedline(original, revised, result);
          if (shape === 'ends in a content control') {
            {
              const blankSide = direction === 'attached' ? 'reject' : 'accept';
              expect(await headerSpacing(result.document, blankSide, 'ast')).toEqual([]);
              expect(await headerSpacing(result.document, blankSide, 'core')).toEqual([]);
            }
          }
        },
      );
    }
  }

  // Word's "Page Numbers (Bottom of Page)" building block: a docPartObj
  // content control around a centred paragraph holding a PAGE field.
  const pageNumberFooter = (id: string, target: string): Part => story(id, 'footer', target,
    '<w:sdt><w:sdtPr><w:id w:val="-1769616900"/><w:docPartObj><w:docPartGallery w:val="Page Numbers (Bottom of Page)"/>' +
    '<w:docPartUnique/></w:docPartObj></w:sdtPr><w:sdtEndPr><w:rPr><w:noProof/></w:rPr></w:sdtEndPr><w:sdtContent>' +
    '<w:p><w:pPr><w:pStyle w:val="Footer"/><w:jc w:val="center"/></w:pPr>' +
    '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGE   \\* MERGEFORMAT </w:instrText></w:r>' +
    '<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:rPr><w:noProof/></w:rPr><w:t>2</w:t></w:r>' +
    '<w:r><w:rPr><w:noProof/></w:rPr><w:fldChar w:fldCharType="end"/></w:r></w:p></w:sdtContent></w:sdt><w:p><w:pPr><w:pStyle w:val="Footer"/></w:pPr></w:p>');
  for (const direction of ['attached', 'dropped'] as const) {
    // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
    // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
    test(
      `tracks a page-number footer ${direction}`,
      async () => {
        const withFooter = await packageWith(paragraph('Body'), ref('footer', 'rIdF'), [pageNumberFooter('rIdF', 'footer1.xml')]);
        const withoutFooter = await packageWith(paragraph('Body, revised'), '', []);
        const [original, revised] = await (direction === 'attached' ? [withoutFooter, withFooter] : [withFooter, withoutFooter]);
        const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);
        await expectSlotRedline(original, revised, result);
        {
          const archive = await DocxArchive.load(result.document);
          const footers = await Promise.all(archive.listFiles()
            .filter((name) => /^word\/footer[^/]*\.xml$/u.test(name)).map(async (name) => (await archive.getFile(name))!));
          const kept = footers.map((xml) => parseXml(direction === 'attached' ? acceptAllChanges(xml) : rejectAllChanges(xml)))
            .filter((document) => document.getElementsByTagNameNS(W_NS, 'docPartGallery').length > 0);
          expect(kept).toHaveLength(1);
          expect(kept[0]!.getElementsByTagNameNS(W_NS, 'instrText').item(0)?.textContent).toContain('PAGE');
        }
      },
    );
  }

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  test('tracks a footer dropped from a document that declares W as the default namespace', async () => {
    // Unprefixed W elements; W attributes keep the `w:` prefix, which attributes need to be namespaced.
    // `xmlns` goes first: xmldom 0.9 `lookupPrefix` returns '' only when the default declaration precedes `xmlns:w`.
    const withDefaultNamespace = async (buffer: Buffer): Promise<Buffer> => {
      const archive = await DocxArchive.load(buffer);
      archive.setDocumentXml((await archive.getDocumentXml())
        .replace(/<(\/?)w:/gu, '<$1')
        .replace('<document ', `<document xmlns="${W_NS}" `));
      return archive.save();
    };
    const [original, revised] = await Promise.all([
        withDefaultNamespace(await packageWith(paragraph('Body'), ref('footer', 'rIdF'), [
          story('rIdF', 'footer', 'footer1.xml', paragraph('Confidential')),
        ])),
        withDefaultNamespace(await packageWith(paragraph('Body, revised'), '', [])),
      ]);
    const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);
    await expectSlotRedline(original, revised, result);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  test('reports, rather than tracks, a header dropped that holds a data-bound content control', async () => {
    const header = story('rIdH', 'header', 'header1.xml',
      '<w:sdt><w:sdtPr><w:dataBinding w:xpath="/root/title" w:storeItemID="{00000000-0000-0000-0000-000000000001}"/></w:sdtPr>' +
      '<w:sdtContent><w:p><w:r><w:t>Bound</w:t></w:r></w:p></w:sdtContent></w:sdt>');
    const [original, revised] = await Promise.all([
      packageWith(paragraph('Body'), ref('header', 'rIdH'), [header]),
      packageWith(paragraph('Body'), '', []),
    ]);
    const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);
    expect(result.unrepresentedChanges).toEqual([{ scope: 'header', kind: 'removed', sectionIndex: 0, role: 'default',
      wording: { original: 'Bound', revised: '' } }]);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  test('a slot change the redline still cannot carry is reported against the documents as given', async () => {
    const slots = [
      { side: 'original', sectionOrdinal: 0, kind: 'header', role: 'first', partPath: 'word/header9.xml', copiedFrom: undefined },
      { side: 'revised', sectionOrdinal: 2, kind: 'footer', role: 'default', partPath: 'word/footer9.xml', copiedFrom: 'word/footer1.xml' },
    ] as const;
    const reported = await reportSlotChangesAgainstInputs([
        { scope: 'header', kind: 'changed', sectionIndex: 0, role: 'first' },
        { scope: 'footer', kind: 'changed', sectionIndex: 2, role: 'default' },
        { scope: 'footer', kind: 'changed', sectionIndex: 0, role: 'first' },
        { scope: 'section', kind: 'changed', sectionIndex: 0 },
      ] as const, slots);
    expect(reported.map((change) => change.kind)).toEqual(['added', 'removed', 'changed', 'changed']);
  });
});

/**
 * The field instructions a projection leaves live in the default footer the
 * package selects: each `w:fldSimple` instruction and each complex field's
 * `w:instrText`, trimmed.
 */
async function liveFooterFieldInstructions(buffer: Buffer, project: Projection): Promise<string[]> {
  const archive = await DocxArchive.load(buffer);
  const bindings = resolveEffectiveStoryBindings({
    documentXml: project(await archive.getDocumentXml()),
    relationshipsXml: await archive.getFile('word/_rels/document.xml.rels'),
  });
  const path = pageStorySlots(bindings).find(({ slot }) => slot.kind === 'footer')?.slot.targetPath;
  if (!path) return [];
  const footer = parseXml(project((await archive.getFile(path))!));
  return [
    ...Array.from(footer.getElementsByTagNameNS(W_NS, 'fldSimple'))
      .map((field) => field.getAttributeNS(W_NS, 'instr') ?? ''),
    ...Array.from(footer.getElementsByTagNameNS(W_NS, 'instrText')).map((element) => element.textContent ?? ''),
  ].map((instruction) => instruction.trim());
}

describe('a header/footer slot whose story holds a simple field (#1663)', { timeout: LOAD_SENSITIVE_TIMEOUT_MS }, () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  test(
    'tracks an attached page-number footer so Reject All leaves no live field',
    async () => {
      const [original, revised] = await Promise.all([
          packageWith(paragraph('Body'), '', []),
          packageWith(paragraph('Body, revised'), ref('footer', 'rIdF'), [
            story('rIdF', 'footer', 'footer1.xml', PAGE_NUMBER_FOOTER_PARAGRAPH),
          ]),
        ]);
      const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);
      await expectSlotRedline(original, revised, result);
      expect(await liveFooterFieldInstructions(result.document, rejectAllChanges)).toEqual([]);
      expect(await liveFooterFieldInstructions(result.document, acceptAllChanges)).toEqual(['PAGE', 'NUMPAGES']);
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  test(
    'tracks a dropped page-number footer so Accept All leaves no live field',
    async () => {
      const [original, revised] = await Promise.all([
          packageWith(paragraph('Body'), ref('footer', 'rIdF'), [
            story('rIdF', 'footer', 'footer1.xml', PAGE_NUMBER_FOOTER_PARAGRAPH),
          ]),
          packageWith(paragraph('Body, revised'), '', []),
        ]);
      const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);
      await expectSlotRedline(original, revised, result);
      expect(await liveFooterFieldInstructions(result.document, acceptAllChanges)).toEqual([]);
      expect(await liveFooterFieldInstructions(result.document, rejectAllChanges)).toEqual(['PAGE', 'NUMPAGES']);
    },
  );
});

const STYLE_NS = 'urn:oasis:names:tc:opendocument:xmlns:style:1.0';
const DRAW_NS = 'urn:oasis:names:tc:opendocument:xmlns:drawing:1.0';

/**
 * What LibreOffice's saved ODT shows in its page headers and footers: the
 * non-empty text of every header/footer, and how many shapes they draw.
 */
async function odtHeaderFooterView(bytes: Buffer): Promise<{ texts: string[]; shapes: number }> {
  const xml = await (await JSZip.loadAsync(bytes)).file('styles.xml')?.async('string');
  const texts: string[] = [];
  let shapes = 0;
  if (!xml) return { texts, shapes };
  const document = parseXml(xml);
  for (const name of ['header', 'header-first', 'footer', 'footer-first', 'header-left', 'footer-left']) {
    for (const element of Array.from(document.getElementsByTagNameNS(STYLE_NS, name))) {
      const text = (element.textContent ?? '').trim();
      if (text) texts.push(`${name}=${text}`);
      shapes += element.getElementsByTagNameNS(DRAW_NS, 'frame').length +
        element.getElementsByTagNameNS(DRAW_NS, 'custom-shape').length;
    }
  }
  return { texts: texts.sort(), shapes };
}

// Explicit opt-in: a requested reader run must fail, never silently skip an
// unusable LibreOffice.
const reader = process.env.SAFE_DOCX_SLOT_LIFECYCLE_READER_REQUIRED === '1' ? describe : describe.skip;
reader('LibreOffice accepts and rejects a header/footer slot lifecycle (#1394)', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  test('a plain or boxed footer attached to or dropped from a surviving section', async () => {
    const { runLibreOfficeOracle } = await import('@usejunior/docx-core/testing');
    const plain = story('rIdF', 'footer', 'footer1.xml', paragraph('Confidential'));
    const boxed = story('rIdF', 'footer', 'footer1.xml', vmlBox('Boxed notice') + paragraph('Confidential'));
    const withFooter = (part: Part, text: string) => packageWith(paragraph(text), ref('footer', 'rIdF'), [part]);
    const withoutFooter = (text: string) => packageWith(paragraph(text), '', []);
    const cases: Array<{ label: string; original: Buffer; revised: Buffer }> = [
      { label: 'plain footer attached', original: await withoutFooter('Body'), revised: await withFooter(plain, 'Body, revised') },
      { label: 'plain footer dropped', original: await withFooter(plain, 'Body'), revised: await withoutFooter('Body, revised') },
      { label: 'boxed footer attached', original: await withoutFooter('Body'), revised: await withFooter(boxed, 'Body, revised') },
      { label: 'boxed footer dropped', original: await withFooter(boxed, 'Body'), revised: await withoutFooter('Body, revised') },
    ];
    const compared = await Promise.all(cases.map(({ original, revised }) =>
      compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS)));
    // One LibreOffice launch per case keeps each macro run short on a loaded
    // host; a launch that saves nothing is an infrastructure failure, not a
    // verdict, and is retried once.
    const packages: Buffer[] = [];
    for (const [index, { original, revised }] of cases.entries()) {
      const jobs = [
        { op: 'identity' as const, docx: original, saveAs: 'odt' as const },
        { op: 'identity' as const, docx: revised, saveAs: 'odt' as const },
        { op: 'accept' as const, docx: compared[index]!.document, saveAs: 'odt' as const },
        { op: 'reject' as const, docx: compared[index]!.document, saveAs: 'odt' as const },
      ];
      const capture = (offset: number, bytes: Buffer) => { packages[index * 4 + offset] = bytes; };
      try {
        await runLibreOfficeOracle(jobs, undefined, capture);
      } catch (error) {
        if (!/produced no output/u.test(String(error))) throw error;
        await runLibreOfficeOracle(jobs, undefined, capture);
      }
    }
    for (const [index, { label }] of cases.entries()) {
      const [original, revised, accepted, rejected] = await Promise.all(
        packages.slice(index * 4, index * 4 + 4).map(odtHeaderFooterView),
      );
      console.log(`[#1394] ${label}: original=${JSON.stringify(original)} revised=${JSON.stringify(revised)}` +
        ` accepted=${JSON.stringify(accepted)} rejected=${JSON.stringify(rejected)}`);
      // Text is the verdict. LibreOffice keeps a VML shape whose anchor run is
      // tracked through both Accept and Reject, in the body as well as in a
      // header or footer, so its shape count is logged, not asserted.
      expect(accepted!.texts, `${label} accept`).toEqual(revised!.texts);
      expect(rejected!.texts, `${label} reject`).toEqual(original!.texts);
    }
  }, 600_000);
});

/**
 * Characterisation of the row markers a header table gets when the header is
 * attached or dropped (`markLifecycleRow`): element name, attribute order and
 * values, including a part whose WordprocessingML prefix is not `w`. Pinned
 * before the marker's construction moved to docx-core's emitter.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1911
 */
describe('row markers of a header table attached or dropped (#1911)', { timeout: LOAD_SENSITIVE_TIMEOUT_MS }, () => {
  const tableHeader =
    '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid>' +
    '<w:tr><w:tc><w:p><w:r><w:t>Cell one</w:t></w:r></w:p></w:tc></w:tr>' +
    '<w:tr><w:trPr><w:cantSplit/></w:trPr><w:tc><w:p><w:r><w:t>Cell two</w:t></w:r></w:p></w:tc></w:tr></w:tbl><w:p/>';
  const withPrefix = (part: Part, prefix: string): Part => prefix === 'w' ? part : {
    ...part,
    xml: part.xml.replaceAll('<w:', `<${prefix}:`).replaceAll('</w:', `</${prefix}:`)
      .replaceAll(' w:', ` ${prefix}:`).replace('xmlns:w=', `xmlns:${prefix}=`),
  };
  /** `name attr=value ...` for every row marker in the result's header parts. */
  const rowMarkers = async (document: Buffer): Promise<string[]> => {
    const archive = await DocxArchive.load(document);
    const markers: string[] = [];
    for (const name of archive.listFiles().filter((path) => path.startsWith('word/header')).sort()) {
      const xml = (await archive.getFile(name))!;
      for (const properties of Array.from(parseXml(xml).getElementsByTagNameNS(W_NS, 'trPr'))) {
        for (const marker of Array.from(properties.childNodes).filter((node): node is Element =>
          node.nodeType === 1 && ['ins', 'del'].includes((node as Element).localName))) {
          markers.push([marker.nodeName, ...Array.from(marker.attributes, (attribute) => `${attribute.name}=${attribute.value}`)].join(' '));
        }
      }
    }
    return markers;
  };

  for (const prefix of ['w', 'x']) {
    for (const direction of ['attached', 'dropped'] as const) {
      // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.17
      // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.12
      test(`pins the row markers of a header table ${direction} in a part with prefix ${prefix}`, async () => {
        const header = withPrefix(story('rIdH', 'header', 'header1.xml', tableHeader), prefix);
        const withHeader = await packageWith(paragraph('Body'), ref('header', 'rIdH'), [header]);
        const withoutHeader = await packageWith(paragraph('Body, revised'), '', []);
        const [original, revised] = direction === 'attached' ? [withoutHeader, withHeader] : [withHeader, withoutHeader];
        const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);
        const kind = direction === 'attached' ? 'w:ins' : 'w:del';
        const meta = (id: number): string => `w:id=${id} w:author=Comparison w:date=2026-11-13T00:00:00Z`;
        // The first row gains a fresh w:trPr (which declares w in an x part);
        // the second row's own x:trPr leaves the declaration to the marker.
        const declare = prefix === 'w' ? '' : `xmlns:w=${W_NS} `;
        expect(await rowMarkers(result.document)).toEqual([`${kind} ${meta(9)}`, `${kind} ${declare}${meta(10)}`]);
      });
    }
  }
});

/**
 * Characterisation of the paragraph-mark `w:rPrChange` record of a header's
 * final paragraph when the header is attached or dropped, tracked against a
 * blank story (`trackFinalParagraphPropertiesAgainstBlank`): the attached
 * header's record has an empty snapshot, the dropped header's record holds
 * the formatting moved out of the mark, including a `w14` child and a
 * foreign-namespace element named `rPrChange`. Each case pins the record's
 * parent, name, every attribute in order with its namespace and value, and
 * the exact serialised record. In the `rebound` cases the mark is an `x:rPr`
 * that binds `w` to another namespace, so the record declares `w` itself and
 * an attribute outside the WordprocessingML namespace would serialise
 * differently. (In a part whose prefix is `x` throughout, the lifecycle adds
 * a second, `w`-prefixed `pPr` and no record is built; that case is not
 * pinned here.) Pinned before the record's construction moved to docx-core's
 * emitter.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1911
 */
describe('paragraph-mark run-property change record of a header attached or dropped (#1911)', { timeout: LOAD_SENSITIVE_TIMEOUT_MS }, () => {
  const W14_NS = 'http://schemas.microsoft.com/office/word/2010/wordml';
  const OTHER_NS = 'urn:example:not-wml';
  const XMLNS_NS = 'http://www.w3.org/2000/xmlns/';
  const namespaceLabel = (uri: string | null): string =>
    uri === W_NS ? 'W' : uri === XMLNS_NS ? 'xmlns' : String(uri);
  const elementChildren = (element: Element): Element[] =>
    Array.from(element.childNodes).filter((node): node is Element => node.nodeType === 1);
  /**
   * For every WordprocessingML `rPrChange` in the result's header parts, in
   * part and document order: its shape (`part parent>name
   * attr=value{namespace} ... | snapshot children`) and its exact serialised
   * text.
   */
  const records = async (document: Buffer): Promise<{ shapes: string[]; texts: string[] }> => {
    const archive = await DocxArchive.load(document);
    const shapes: string[] = [];
    const texts: string[] = [];
    const close = '</w:rPrChange>';
    for (const name of archive.listFiles().filter((path) => path.startsWith('word/header')).sort()) {
      const xml = (await archive.getFile(name))!;
      for (const record of Array.from(parseXml(xml).getElementsByTagNameNS(W_NS, 'rPrChange'))) {
        shapes.push([
          `${name} ${(record.parentNode as Element).nodeName}>${record.nodeName}`,
          ...Array.from(record.attributes, (attribute) =>
            `${attribute.name}=${attribute.value}{${namespaceLabel(attribute.namespaceURI)}}`),
          '|',
          ...elementChildren(record).flatMap((snapshot) => [
            snapshot.nodeName,
            ...elementChildren(snapshot).map((child) => `${child.nodeName}{${namespaceLabel(child.namespaceURI)}}`),
          ]),
        ].join(' '));
      }
      for (let start = xml.indexOf('<w:rPrChange'); start >= 0; start = xml.indexOf('<w:rPrChange', start + 1)) {
        texts.push(xml.slice(start, xml.indexOf(close, start) + close.length));
      }
    }
    return { shapes, texts };
  };
  const glyphs = (bold: string): string =>
    `${bold}<w14:ligatures xmlns:w14="${W14_NS}" w14:val="standard"/><o:rPrChange xmlns:o="${OTHER_NS}"/>`;
  const glyphShapes = (bold: string): string => `${bold}{W} w14:ligatures{${W14_NS}} o:rPrChange{${OTHER_NS}}`;
  const MARKS = {
    w: `<w:rPr>${glyphs('<w:b/>')}</w:rPr>`,
    rebound: `<x:rPr xmlns:x="${W_NS}" xmlns:w="${OTHER_NS}">${glyphs('<x:b/>')}</x:rPr>`,
  };
  const attributes = 'w:id=7{W} w:author=Comparison{W} w:date=2026-11-13T00:00:00Z{W}';
  const attributesText = 'w:id="7" w:author="Comparison" w:date="2026-11-13T00:00:00Z"';
  const declaration = `xmlns:w=${W_NS}{xmlns} `;
  const declarationText = `xmlns:w="${W_NS}" `;
  const EXPECTED: Record<keyof typeof MARKS, Record<'attached' | 'dropped', { shapes: string[]; texts: string[] }>> = {
    w: {
      attached: {
        shapes: [`word/header1.xml w:rPr>w:rPrChange ${attributes} | w:rPr`],
        texts: [`<w:rPrChange ${attributesText}><w:rPr/></w:rPrChange>`],
      },
      dropped: {
        shapes: [`word/header2.xml w:rPr>w:rPrChange ${attributes} | w:rPr ${glyphShapes('w:b')}`],
        texts: [`<w:rPrChange ${attributesText}><w:rPr>${glyphs('<w:b/>')}</w:rPr></w:rPrChange>`],
      },
    },
    rebound: {
      attached: {
        shapes: [`word/header1.xml x:rPr>w:rPrChange ${declaration}${attributes} | w:rPr`],
        texts: [`<w:rPrChange ${declarationText}${attributesText}><w:rPr/></w:rPrChange>`],
      },
      dropped: {
        shapes: [`word/header2.xml x:rPr>w:rPrChange ${declaration}${attributes} | w:rPr ${glyphShapes('x:b')}`],
        texts: [`<w:rPrChange ${declarationText}${attributesText}><w:rPr>${glyphs('<x:b/>')}</w:rPr></w:rPrChange>`],
      },
    },
  };

  for (const markKind of ['w', 'rebound'] as const) {
    for (const direction of ['attached', 'dropped'] as const) {
      // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.30
      test(`pins the final paragraph's mark record of a header ${direction}, mark ${markKind}`, async () => {
        const header = story('rIdH', 'header', 'header1.xml',
          `<w:p><w:pPr><w:jc w:val="center"/>${MARKS[markKind]}</w:pPr><w:r><w:t>Notice</w:t></w:r></w:p>`);
        const withHeader = await packageWith(paragraph('Body'), ref('header', 'rIdH'), [header]);
        const withoutHeader = await packageWith(paragraph('Body, revised'), '', []);
        const [original, revised] = direction === 'attached' ? [withoutHeader, withHeader] : [withHeader, withoutHeader];
        const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);
        expect(await records(result.document)).toEqual(EXPECTED[markKind][direction]);
      });
    }
  }
});

/**
 * Characterisation of the `w:pPrChange` record of a header's final paragraph
 * when the header is attached or dropped, tracked against a blank story
 * (`trackFinalParagraphPropertiesAgainstBlank`): the attached header's
 * record has an empty snapshot; the dropped header's record holds the
 * paragraph properties moved out of the live `w:pPr`, which keeps only the
 * mark's `w:rPr`, a `w:sectPr` and a pending `w:pPrChange`. A paragraph that
 * already carries a `w:pPrChange` keeps it instead of getting a new record.
 * Each case pins the record's parent, name, every attribute in order with
 * its namespace and value, the snapshot's children and the exact serialised
 * record. No case here places a record where `w` is bound to another
 * namespace: in the `rebound` cases the properties are an `x:pPr` that binds
 * `w` to another namespace, and the comparison builds no record for them
 * (see `EXPECTED`). These cases do not show that no input can place a record
 * there. Each schema-invalid case also pins a digest of the whole result
 * outside the records' content. Every case pins output that the record's
 * construction through docx-core's `createPropertyChangeRecord` leaves
 * unchanged.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1911
 */
describe('paragraph-property change record of a header attached or dropped (#1911)', { timeout: LOAD_SENSITIVE_TIMEOUT_MS }, () => {
  const W14_NS = 'http://schemas.microsoft.com/office/word/2010/wordml';
  const OTHER_NS = 'urn:example:not-wml';
  const XMLNS_NS = 'http://www.w3.org/2000/xmlns/';
  const namespaceLabel = (uri: string | null): string =>
    uri === W_NS ? 'W' : uri === XMLNS_NS ? 'xmlns' : String(uri);
  const elementChildren = (element: Element): Element[] =>
    Array.from(element.childNodes).filter((node): node is Element => node.nodeType === 1);
  /**
   * Each WordprocessingML `<w:pPrChange ...>...</w:pPrChange>` of `xml`,
   * exactly as serialised; a self-closing element of that name (only a
   * foreign one in these inputs) is part of the text that holds it.
   */
  const recordTexts = (xml: string): string[] => {
    const texts: string[] = [];
    const open = '<w:pPrChange';
    const close = '</w:pPrChange>';
    const selfClosing = (at: number): boolean => xml[xml.indexOf('>', at) - 1] === '/';
    for (let start = xml.indexOf(open); start >= 0;) {
      if (selfClosing(start)) {
        start = xml.indexOf(open, start + 1);
        continue;
      }
      let depth = 1;
      let cursor = xml.indexOf('>', start) + 1;
      while (depth > 0) {
        const nextOpen = xml.indexOf(open, cursor);
        const nextClose = xml.indexOf(close, cursor);
        if (nextOpen >= 0 && nextOpen < nextClose) {
          if (!selfClosing(nextOpen)) depth += 1;
          cursor = xml.indexOf('>', nextOpen) + 1;
        } else {
          depth -= 1;
          cursor = nextClose + close.length;
        }
      }
      texts.push(xml.slice(start, cursor));
      start = xml.indexOf(open, cursor);
    }
    return texts;
  };
  /**
   * For every WordprocessingML `pPrChange` in the result's header parts, in
   * part and document order: its shape (`part parent>name
   * attr=value{namespace} ... | snapshot children`) and its exact serialised
   * text.
   */
  const records = async (document: Buffer): Promise<{ shapes: string[]; texts: string[] }> => {
    const archive = await DocxArchive.load(document);
    const shapes: string[] = [];
    const texts: string[] = [];
    for (const name of archive.listFiles().filter((path) => path.startsWith('word/header')).sort()) {
      const xml = (await archive.getFile(name))!;
      for (const record of Array.from(parseXml(xml).getElementsByTagNameNS(W_NS, 'pPrChange'))) {
        shapes.push([
          `${name} ${(record.parentNode as Element).nodeName}>${record.nodeName}`,
          ...Array.from(record.attributes, (attribute) =>
            `${attribute.name}=${attribute.value}{${namespaceLabel(attribute.namespaceURI)}}`),
          '|',
          ...elementChildren(record).flatMap((snapshot) => [
            snapshot.nodeName,
            ...elementChildren(snapshot).map((child) => `${child.nodeName}{${namespaceLabel(child.namespaceURI)}}`),
          ]),
        ].join(' '));
      }
      texts.push(...recordTexts(xml));
    }
    return { shapes, texts };
  };
  const wide = '<w:pStyle w:val="Heading1"/><w:keepNext/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>' +
    '<w:pBdr><w:top w:val="single" w:sz="4" w:space="1" w:color="auto"/></w:pBdr><w:tabs><w:tab w:val="left" w:pos="720"/></w:tabs>' +
    '<w:spacing w:after="120"/><w:ind w:left="720"/><w:jc w:val="both"/><w:outlineLvl w:val="0"/>' +
    `<w14:extra xmlns:w14="${W14_NS}" w14:val="1"/><o:extra xmlns:o="${OTHER_NS}"/>`;
  const PROPERTIES: Record<string, string> = {
    wide: `<w:pPr>${wide}<w:rPr><w:b/></w:rPr></w:pPr>`,
    section: '<w:pPr><w:jc w:val="center"/><w:sectPr><w:pgSz w:w="12240" w:h="15840"/></w:sectPr></w:pPr>',
    pending: '<w:pPr><w:jc w:val="center"/><w:pPrChange w:id="90" w:author="Earlier" w:date="2025-01-01T00:00:00Z"><w:pPr><w:jc w:val="right"/></w:pPr></w:pPrChange></w:pPr>',
    empty: '<w:pPr/>',
    absent: '',
    rebound: `<x:pPr xmlns:x="${W_NS}" xmlns:w="${OTHER_NS}"><x:jc x:val="center"/><x:keepNext/></x:pPr>`,
  };
  const wideShapes = `w:pStyle{W} w:keepNext{W} w:numPr{W} w:pBdr{W} w:tabs{W} w:spacing{W} w:ind{W} w:jc{W} w:outlineLvl{W} w14:extra{${W14_NS}} o:extra{${OTHER_NS}}`;
  const attributes = (id: number): string => `w:id=${id}{W} w:author=Comparison{W} w:date=2026-11-13T00:00:00Z{W}`;
  const attributesText = (id: number): string => `w:id="${id}" w:author="Comparison" w:date="2026-11-13T00:00:00Z"`;
  const none = { shapes: [], texts: [] };
  // `wide` also gives the mark a record, allocated first; `section` keeps the
  // w:sectPr live and out of the snapshot; `pending` keeps the paragraph's
  // own record (emptying its snapshot for an attached header) and builds
  // none; `empty` and `absent` have nothing to track. In `rebound` the
  // comparison does not take the x:pPr for the paragraph's properties: it
  // adds a w:pPr of its own ahead of it holding only the mark, so no record
  // is built.
  const EXPECTED: Record<string, Record<'attached' | 'dropped', { shapes: string[]; texts: string[] }>> = {
    wide: {
      attached: {
        shapes: [`word/header1.xml w:pPr>w:pPrChange ${attributes(8)} | w:pPr`],
        texts: [`<w:pPrChange ${attributesText(8)}><w:pPr/></w:pPrChange>`],
      },
      dropped: {
        shapes: [`word/header2.xml w:pPr>w:pPrChange ${attributes(8)} | w:pPr ${wideShapes}`],
        texts: [`<w:pPrChange ${attributesText(8)}><w:pPr>${wide}</w:pPr></w:pPrChange>`],
      },
    },
    section: {
      attached: {
        shapes: [`word/header1.xml w:pPr>w:pPrChange ${attributes(7)} | w:pPr`],
        texts: [`<w:pPrChange ${attributesText(7)}><w:pPr/></w:pPrChange>`],
      },
      dropped: {
        shapes: [`word/header2.xml w:pPr>w:pPrChange ${attributes(7)} | w:pPr w:jc{W}`],
        texts: [`<w:pPrChange ${attributesText(7)}><w:pPr><w:jc w:val="center"/></w:pPr></w:pPrChange>`],
      },
    },
    pending: {
      attached: {
        shapes: ['word/header1.xml w:pPr>w:pPrChange w:id=90{W} w:author=Earlier{W} w:date=2025-01-01T00:00:00Z{W} | w:pPr'],
        texts: ['<w:pPrChange w:id="90" w:author="Earlier" w:date="2025-01-01T00:00:00Z"><w:pPr/></w:pPrChange>'],
      },
      dropped: {
        shapes: ['word/header2.xml w:pPr>w:pPrChange w:id=90{W} w:author=Earlier{W} w:date=2025-01-01T00:00:00Z{W} | w:pPr w:jc{W}'],
        texts: ['<w:pPrChange w:id="90" w:author="Earlier" w:date="2025-01-01T00:00:00Z"><w:pPr><w:jc w:val="right"/></w:pPr></w:pPrChange>'],
      },
    },
    empty: { attached: none, dropped: none },
    absent: { attached: none, dropped: none },
    rebound: { attached: none, dropped: none },
  };

  for (const kind of Object.keys(PROPERTIES)) {
    for (const direction of ['attached', 'dropped'] as const) {
      // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
      test(`pins the final paragraph's property record of a header ${direction}, properties ${kind}`, async () => {
        const header = story('rIdH', 'header', 'header1.xml',
          `<w:p>${PROPERTIES[kind]}<w:r><w:t>Notice</w:t></w:r></w:p>`);
        const withHeader = await packageWith(paragraph('Body'), ref('header', 'rIdH'), [header]);
        const withoutHeader = await packageWith(paragraph('Body, revised'), '', []);
        const [original, revised] = direction === 'attached' ? [withoutHeader, withHeader] : [withHeader, withoutHeader];
        const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);
        const actual = await records(result.document);
        expect(actual).toEqual(EXPECTED[kind]![direction]);
      });
    }
  }

  /**
   * A digest of every part of `document` with each WordprocessingML
   * `w:pPrChange` record reduced to its start tag: equal digests mean two
   * results differ at most inside those records' content.
   */
  const outsideRecordContent = async (document: Buffer): Promise<string> => {
    const archive = await DocxArchive.load(document);
    const digest = createHash('sha256');
    for (const name of archive.listFiles().sort()) {
      let xml = (await archive.getFile(name)) ?? '';
      for (const record of recordTexts(xml)) {
        const startTag = record.slice(0, record.indexOf('>') + 1);
        xml = xml.replace(record, () => startTag);
      }
      digest.update(`${name}\n${xml}\n`);
    }
    return digest.digest('hex');
  };
  // Schema-invalid paragraph properties (see each case).
  // `trackFinalParagraphPropertiesAgainstBlank` moves into the record's
  // snapshot every child of the live `w:pPr` but a WordprocessingML `rPr`,
  // `sectPr` and `pPrChange` (by namespace and local name), so a dropped
  // header's snapshot keeps a `w:rPrChange` placed directly in `w:pPr` and
  // the foreign elements named `w:rPr`, `w:sectPr`, `w:pPrChange` and
  // `w:rPrChange`. Those children have already left the live properties, so
  // the snapshot is the only place they remain: Reject All restores them
  // from it, and a `w:id` they carry stays in the part.
  const INVALID: ReadonlyArray<{ label: string; properties: string; attached: { shapes: string[]; texts: string[] }; dropped: { shapes: string[]; texts: string[] }; outside: Record<'attached' | 'dropped', string> }> = [
    {
      // CT_PPr (wml.xsd) admits `w:rPrChange` only inside its `w:rPr`
      // (CT_ParaRPr), never as a direct child of `w:pPr`.
      label: 'a WordprocessingML w:rPrChange directly in w:pPr',
      properties: '<w:pPr><w:jc w:val="center"/><w:rPrChange w:id="5" w:author="Earlier" w:date="2025-01-01T00:00:00Z"><w:rPr/></w:rPrChange></w:pPr>',
      attached: {
        shapes: [`word/header1.xml w:pPr>w:pPrChange ${attributes(8)} | w:pPr`],
        texts: [`<w:pPrChange ${attributesText(8)}><w:pPr/></w:pPrChange>`],
      },
      dropped: {
        shapes: [`word/header2.xml w:pPr>w:pPrChange ${attributes(8)} | w:pPr w:jc{W} w:rPrChange{W}`],
        texts: [`<w:pPrChange ${attributesText(8)}><w:pPr><w:jc w:val="center"/><w:rPrChange w:id="5" w:author="Earlier" w:date="2025-01-01T00:00:00Z"><w:rPr/></w:rPrChange></w:pPr></w:pPrChange>`],
      },
      outside: {
        attached: '0ed9191f21918a1435987007c38ecabeefa44a54d25231bab7e87c7795bf1374',
        dropped: 'd278b61533428c411e8daa7d7b4dc8f30b61f107295743ff2925e5fa96569018',
      },
    },
    {
      // CT_PPr (wml.xsd) has no wildcard: elements named w:rPr, w:sectPr,
      // w:pPrChange and w:rPrChange whose `w` is bound to another namespace
      // are not WordprocessingML elements and are not allowed there.
      label: 'elements named w:rPr, w:sectPr, w:pPrChange and w:rPrChange in another namespace',
      properties: `<w:pPr><w:jc w:val="center"/><w:rPr xmlns:w="${OTHER_NS}"/><w:sectPr xmlns:w="${OTHER_NS}"/><w:pPrChange xmlns:w="${OTHER_NS}"/><w:rPrChange xmlns:w="${OTHER_NS}"/></w:pPr>`,
      attached: {
        shapes: [`word/header1.xml w:pPr>w:pPrChange ${attributes(7)} | w:pPr`],
        texts: [`<w:pPrChange ${attributesText(7)}><w:pPr/></w:pPrChange>`],
      },
      dropped: {
        shapes: [`word/header2.xml w:pPr>w:pPrChange ${attributes(7)} | w:pPr w:jc{W} w:rPr{${OTHER_NS}} w:sectPr{${OTHER_NS}} w:pPrChange{${OTHER_NS}} w:rPrChange{${OTHER_NS}}`],
        texts: [`<w:pPrChange ${attributesText(7)}><w:pPr><w:jc w:val="center"/><w:rPr xmlns:w="${OTHER_NS}"><w:del xmlns:w="${W_NS}" w:id="5" w:author="Comparison" w:date="2026-11-13T00:00:00Z"/></w:rPr><w:sectPr xmlns:w="${OTHER_NS}"/><w:pPrChange xmlns:w="${OTHER_NS}"/><w:rPrChange xmlns:w="${OTHER_NS}"/></w:pPr></w:pPrChange>`],
      },
      outside: {
        attached: '2e0bdb1047b1be7e0728effa46d314f9b023f3799d6f95c7072de274945698b6',
        dropped: 'ea1b0a2ab063af51bdbd2badbb6b0d2dbe836f0a933649fb91e9840cb356bd72',
      },
    },
  ];
  for (const { label, properties, outside, ...expected } of INVALID) {
    for (const direction of ['attached', 'dropped'] as const) {
      // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
      test(`pins the record of a header ${direction} whose final paragraph has ${label}`, async () => {
        const header = story('rIdH', 'header', 'header1.xml', `<w:p>${properties}<w:r><w:t>Notice</w:t></w:r></w:p>`);
        const withHeader = await packageWith(paragraph('Body'), ref('header', 'rIdH'), [header]);
        const withoutHeader = await packageWith(paragraph('Body, revised'), '', []);
        const [original, revised] = direction === 'attached' ? [withoutHeader, withHeader] : [withHeader, withoutHeader];
        const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);
        expect(await records(result.document)).toEqual(expected[direction]);
        expect(await outsideRecordContent(result.document)).toBe(outside[direction]);
      });
    }
  }
});

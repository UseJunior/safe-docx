/**
 * A revision that turns different even-page headers and footers on or off.
 *
 * `w:evenAndOddHeaders` (ECMA-376 Part 1 §17.10.1) lives in the settings
 * part, which has no revision markup. Word's comparison keeps the switch on
 * when either document has it on and tracks the even header and footer text
 * as inserted or deleted (Word for Mac 16.115.3,
 * `scripts/oracle/word/evidence/issue-1665-word-16.115.3.json`). The
 * comparison does the same and reports the switch as one unrepresented
 * `settings` entry. Each case checks every first, odd and even page after
 * Accept All and Reject All, with docx-compare's appliers and docx-core's
 * `acceptChanges`/`rejectChanges`, against the source document read under
 * the switch the redline carries; the even pages of the reported projection
 * are the only pages that differ from the source document under its own
 * switch.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.1
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.5
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.6
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
 * @see https://github.com/UseJunior/safe-docx/issues/1665
 * @see https://github.com/UseJunior/safe-docx/issues/1678
 */

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { describe, expect } from 'vitest';
import JSZip from 'jszip';
import { DocxArchive, DocxDocument, OOXML, parseXml } from '@usejunior/docx-core';
import { XMLSerializer } from '@xmldom/xmldom';
import { buildDocxFromBodyXml } from '../testing/ooxml-fixtures.js';
import { testAllure, type AllureBddContext } from '../testing/allure-test.js';
import { extractRoundTripComparisonText } from '../fieldComparisonSemantics.js';
import { formatUnrepresentedChangeWarnings } from '../unrepresented-change-warnings.js';
import { compareDocumentsAtomizer, type TaggedCompareResult } from './pipeline.js';
import { acceptAllChanges, rejectAllChanges } from './trackChangesAcceptorAst.js';
import {
  isBlankStoryPart,
  pageStorySlots,
  resolveEffectiveStoryBindings,
} from './effectiveStoryBindings.js';
import { alignEvenAndOddHeaders } from './evenAndOddHeadersAlignment.js';
import { readSettingsXml } from './settingsPart.js';
import { compareDocuments } from '../index.js';

const TEST_FEATURE = 'update-compare-even-odd-header-switch';

const test = testAllure
  .epic('Document Comparison')
  .withLabels({ feature: TEST_FEATURE, severity: 'critical' })
  .conformance(
    { spec: 'ECMA-376', edition: 5, part: 1, section: '17.10.1' },
    { spec: 'ECMA-376', edition: 5, part: 1, section: '17.10.5' },
    { spec: 'ECMA-376', edition: 5, part: 1, section: '17.13.5.32' },
  );

const W_NS = OOXML.W_NS;
const R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
// Each case compares, applies twice per applier and runs the schema gate.
const LOAD_SENSITIVE_TIMEOUT_MS = 30_000;
// The refusal tests read the refusal reason, which the default errorDetail
// ('redacted') leaves out of the message.
const COMPARE_OPTIONS = { author: 'Comparison', date: new Date('2026-12-06T00:00:00.000Z') };
const PAGE_SETUP =
  '<w:pgSz w:w="12240" w:h="15840"/>' +
  '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>';
const EVEN_AND_ODD = '<w:evenAndOddHeaders/>';
const schemaScript = fileURLToPath(
  new URL('../../../../scripts/check_emitted_document_schema.mjs', import.meta.url),
);

type Kind = 'header' | 'footer';
type Role = 'default' | 'first' | 'even';
interface Part { id: string; kind: Kind; target: string; text: string; extraXml?: string }

const paragraph = (text: string): string => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const ref = (kind: Kind, id: string, role: Role = 'default'): string =>
  `<w:${kind}Reference w:type="${role}" r:id="${id}"/>`;
const part = (id: string, kind: Kind, target: string, text: string): Part => ({ id, kind, target, text });
const settingsXml = (contents: string): string =>
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:settings xmlns:w="${W_NS}">${contents}</w:settings>`;

/**
 * A one-section package. `references` are the section's header/footer
 * references; `titlePage` adds `w:titlePg`; `settingsContents` fills the
 * settings part.
 */
async function packageWith(
  body: string,
  references: string,
  parts: Part[],
  { titlePage = false, settingsContents = '' }: { titlePage?: boolean; settingsContents?: string } = {},
): Promise<Buffer> {
  const archive = await DocxArchive.load(await buildDocxFromBodyXml(body, [], { namespaces: { r: R_NS } }));
  archive.setDocumentXml((await archive.getDocumentXml()).replace(
    '<w:sectPr/>',
    `<w:sectPr>${references}${PAGE_SETUP}${titlePage ? '<w:titlePg/>' : ''}</w:sectPr>`,
  ));
  archive.setFile(
    'word/_rels/document.xml.rels',
    `<Relationships xmlns="${PKG_NS}">` +
      parts.map((entry) => `<Relationship Id="${entry.id}" Type="${R_NS}/${entry.kind}" Target="${entry.target}"/>`).join('') +
      `<Relationship Id="rIdSettings" Type="${R_NS}/settings" Target="settings.xml"/></Relationships>`,
  );
  for (const entry of new Map(parts.map((entry) => [entry.target, entry])).values()) {
    const root = entry.kind === 'header' ? 'w:hdr' : 'w:ftr';
    archive.setFile(
      `word/${entry.target}`,
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><${root} xmlns:w="${W_NS}">` +
        `${paragraph(entry.text)}${entry.extraXml ?? ''}</${root}>`,
    );
  }
  archive.setFile('word/settings.xml', settingsXml(settingsContents));
  const contentTypes = (await archive.getFile('[Content_Types].xml'))!;
  archive.setFile('[Content_Types].xml', contentTypes.replace('</Types>', [...new Set(parts.map((entry) =>
    `<Override PartName="/word/${entry.target}" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.${entry.kind}+xml"/>`,
  ))].join('') +
    '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>' +
    '</Types>'));
  return archive.save();
}

/** The same package with even pages turned on, as the redline carries them. */
async function withEvenPagesOn(buffer: Buffer): Promise<Buffer> {
  const archive = await DocxArchive.load(buffer);
  archive.setFile('word/settings.xml', settingsXml(EVEN_AND_ODD));
  return archive.save();
}

type Projection = (xml: string) => string;

/**
 * What each first, odd and even page shows: `<section>:<kind>:<page>=<text>`,
 * `-` for a blank story or none.
 */
async function shownPages(buffer: Buffer, project: Projection = (xml) => xml): Promise<string[]> {
  const archive = await DocxArchive.load(buffer);
  const bindings = resolveEffectiveStoryBindings({
    documentXml: project(await archive.getDocumentXml()),
    relationshipsXml: await archive.getFile('word/_rels/document.xml.rels'),
    settingsXml: await readSettingsXml(archive),
  });
  const shown: string[] = [];
  for (const { page, slot } of pageStorySlots(bindings)) {
    const xml = slot.targetPath ? await archive.getFile(slot.targetPath) : null;
    const projected = xml === null ? null : project(xml);
    const text = projected === null || isBlankStoryPart(projected)
      ? '-'
      : extractRoundTripComparisonText(projected).trim();
    shown.push(`${slot.sectionOrdinal}:${slot.kind}:${page}=${text}`);
  }
  return shown;
}

async function projectedWithDocxCore(buffer: Buffer, mode: 'accept' | 'reject'): Promise<Buffer> {
  const document = await DocxDocument.load(buffer);
  if (mode === 'accept') await document.acceptChanges();
  else await document.rejectChanges();
  return (await document.toBuffer()).buffer;
}

async function assertSchema(buffer: Buffer): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), 'sdx-1665-even-'));
  try {
    const path = join(directory, 'compared.docx');
    await writeFile(path, buffer);
    const check = spawnSync(process.execPath, [schemaScript, path], { encoding: 'utf8' });
    expect(check.status, check.stdout + check.stderr).toBe(0);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

const bodyText = async (buffer: Buffer, project: Projection = (xml) => xml): Promise<string> =>
  extractRoundTripComparisonText(project(await (await DocxArchive.load(buffer)).getDocumentXml()));

const pagesWithout = (pages: string[], prefix: string): string[] => pages.filter((page) => !page.includes(prefix));

/**
 * The redline carries even pages on, and every page shows the revised story
 * after Accept All and the original after Reject All, each document read
 * with even pages on, with both appliers. Read under its own switch, the
 * source document of `differingProjection` differs from it on even pages
 * only. Body text round-trips and the output passes the schema gate.
 */
async function expectRedline(
  { then }: Pick<AllureBddContext, 'then'>,
  original: Buffer,
  revised: Buffer,
  result: TaggedCompareResult,
  differingProjection: 'accept' | 'reject',
): Promise<void> {
  await then('the redline keeps even pages on, and settings.xml takes no revision', async () => {
    const settings = (await readSettingsXml(await DocxArchive.load(result.document)))!;
    expect(parseXml(settings).getElementsByTagNameNS(W_NS, 'evenAndOddHeaders').length).toBe(1);
    expect(settings).not.toMatch(/<w:(ins|del)\b/u);
  });
  await then('every page shows the revised story after Accept All, with both appliers', async () => {
    const expected = await shownPages(await withEvenPagesOn(revised), acceptAllChanges);
    expect(await shownPages(result.document, acceptAllChanges)).toEqual(expected);
    expect(await shownPages(await projectedWithDocxCore(result.document, 'accept'))).toEqual(expected);
  });
  await then('every page shows the original story after Reject All, with both appliers', async () => {
    const expected = await shownPages(await withEvenPagesOn(original), rejectAllChanges);
    expect(await shownPages(result.document, rejectAllChanges)).toEqual(expected);
    expect(await shownPages(await projectedWithDocxCore(result.document, 'reject'))).toEqual(expected);
  });
  await then('only the even pages of the reported projection differ from its source under its own switch', async () => {
    const source = differingProjection === 'accept' ? revised : original;
    const project = differingProjection === 'accept' ? acceptAllChanges : rejectAllChanges;
    expect(pagesWithout(await shownPages(result.document, project), ':even='))
      .toEqual(pagesWithout(await shownPages(source, project), ':even='));
  });
  await then('body text round-trips and the compared package passes the emitted-document schema gate', async () => {
    expect(await bodyText(result.document, acceptAllChanges)).toBe(await bodyText(revised));
    expect(await bodyText(result.document, rejectAllChanges)).toBe(await bodyText(original));
    await assertSchema(result.document);
  });
}

const headerFooterListings = (result: TaggedCompareResult): string[] =>
  (result.unrepresentedChanges ?? [])
    .filter((change) => change.scope === 'header' || change.scope === 'footer')
    .map((change) => `${change.scope}:${change.kind}:${change.sectionIndex}:${change.role}`)
    .sort();

/** The one `settings` entry the switch change reports, and its warning. */
async function expectSwitchReported(
  { then }: Pick<AllureBddContext, 'then'>,
  result: TaggedCompareResult,
  kind: 'added' | 'removed',
): Promise<void> {
  const projection = kind === 'added' ? 'reject' : 'accept';
  await then(`the switch is reported once, naming ${projection === 'reject' ? 'Reject All' : 'Accept All'}`, async () => {
    const settings = (result.unrepresentedChanges ?? []).filter((change) => change.scope === 'settings');
    expect(settings).toEqual([{
      scope: 'settings',
      kind,
      sectionIndex: 0,
      setting: { name: 'w:evenAndOddHeaders', partPath: 'word/settings.xml', projection },
    }]);
    const [warning] = formatUnrepresentedChangeWarnings(settings);
    expect(warning).toContain(`w:evenAndOddHeaders in word/settings.xml) turned ${kind === 'added' ? 'on' : 'off'}`);
    expect(warning).toContain(`${projection === 'reject' ? 'Reject All' : 'Accept All'} keeps it on too`);
  });
}

const storyText = async (buffer: Buffer, path: string, project: Projection): Promise<string> =>
  extractRoundTripComparisonText(project((await (await DocxArchive.load(buffer)).getFile(path))!)).trim();


const MC_NS = 'http://schemas.openxmlformats.org/markup-compatibility/2006';
const settingsXsd = fileURLToPath(
  new URL('../../../../spec-compliance/ecma-376/validation/wml-document-transitional.xsd', import.meta.url),
);

/**
 * Moves the settings part to `target` (a document relationship target:
 * relative to `word/`, or package-absolute with a leading `/`), updating the
 * relationship and the content-type override.
 */
async function withSettingsAt(buffer: Buffer, target: string): Promise<Buffer> {
  const zip = await JSZip.loadAsync(buffer);
  const settings = await zip.file('word/settings.xml')!.async('string');
  zip.remove('word/settings.xml');
  const path = target.startsWith('/') ? target.slice(1) : `word/${target}`;
  zip.file(path, settings);
  const relationships = await zip.file('word/_rels/document.xml.rels')!.async('string');
  zip.file('word/_rels/document.xml.rels', relationships.replace('Target="settings.xml"', `Target="${target}"`));
  const contentTypes = await zip.file('[Content_Types].xml')!.async('string');
  zip.file('[Content_Types].xml', contentTypes.replace('PartName="/word/settings.xml"', `PartName="/${path}"`));
  return Buffer.from(await zip.generateAsync({ type: 'uint8array' }));
}

const WRAP_NS = 'urn:safe-docx:test-wrapper';

/**
 * The settings part a reader that takes each `mc:AlternateContent`'s
 * `mc:Fallback` (or, without one, its first `mc:Choice`) sees, with the test
 * wrapper's content processed in place, at any depth; `choice` takes the
 * first `mc:Choice` instead.
 */
function selectedSettingsView(settingsXml: string, branch: 'Fallback' | 'Choice' = 'Fallback'): string {
  const document = parseXml(settingsXml);
  const root = document.documentElement!;
  for (;;) {
    const wrapper = [
      ...Array.from(document.getElementsByTagNameNS(MC_NS, 'AlternateContent')),
      ...Array.from(document.getElementsByTagNameNS(WRAP_NS, 'wrap')),
    ][0];
    if (!wrapper) break;
    const branches = Array.from(wrapper.childNodes).filter((node): node is Element => node.nodeType === 1);
    const chosen = wrapper.namespaceURI === WRAP_NS
      ? wrapper
      : branches.find((node) => node.localName === branch) ?? branches.find((node) => node.localName === 'Choice');
    for (const child of Array.from(chosen?.childNodes ?? [])) wrapper.parentNode!.insertBefore(child, wrapper);
    wrapper.parentNode!.removeChild(wrapper);
  }
  root.removeAttributeNS(MC_NS, 'Ignorable');
  root.removeAttributeNS(MC_NS, 'ProcessContent');
  return new XMLSerializer().serializeToString(document);
}

const settingNames = (settingsXml: string): string[] =>
  Array.from(parseXml(settingsXml).documentElement!.childNodes)
    .filter((node) => node.nodeType === 1)
    .map((node) => (node as Element).localName!);

/** Validates a settings part against the WordprocessingML schema (`CT_Settings`). */
async function assertSettingsSchema(settingsXml: string): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), 'sdx-1665-settings-'));
  try {
    const path = join(directory, 'settings.xml');
    await writeFile(path, settingsXml);
    const check = spawnSync('xmllint', ['--nonet', '--noout', '--schema', settingsXsd, path], { encoding: 'utf8' });
    expect(check.status, check.stdout + check.stderr).toBe(0);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/** The Word oracle's turn-off shape with a default-header edit (review 5 of #1676). */
const evenPagesOffWithDefaultEdit = (): Promise<[Buffer, Buffer]> => Promise.all([
  packageWith(paragraph('Body'), ref('header', 'rIdHd') + ref('header', 'rIdHe', 'even'), [
    part('rIdHd', 'header', 'header1.xml', 'Old default'),
    part('rIdHe', 'header', 'header2.xml', 'Original even'),
  ], { settingsContents: EVEN_AND_ODD }),
  packageWith(paragraph('Body'), ref('header', 'rIdHd'), [part('rIdHd', 'header', 'header1.xml', 'New default')]),
]);

describe('header/footer redlines when even pages are turned on or off (#1665)', { timeout: LOAD_SENSITIVE_TIMEOUT_MS }, () => {
  test.openspec('[SDX-CMP-EVENODD-01] Turning different even pages on tracks the new even stories as inserted and reports the switch')(
    'tracks a new even header as inserted when the revision turns even pages on, as Word does',
    async ({ given, when, then }: AllureBddContext) => {
      // The Word oracle's shape (issue-1665-word-16.115.3.json).
      const [original, revised] = await given('a default header; the revision turns even pages on with an even header', () =>
        Promise.all([
          packageWith(paragraph('Body'), ref('header', 'rIdHd'), [part('rIdHd', 'header', 'header1.xml', 'Default header')]),
          packageWith(paragraph('Body'), ref('header', 'rIdHe', 'even') + ref('header', 'rIdHd'), [
            part('rIdHe', 'header', 'header2.xml', 'Even header'),
            part('rIdHd', 'header', 'header1.xml', 'Default header'),
          ], { settingsContents: EVEN_AND_ODD }),
        ]));
      const result = await when('the pair is compared', () => compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS));
      await expectRedline({ then }, original, revised, result, 'reject');
      await then('the even header is a tracked insertion: blank after Reject All, the new text after Accept All', async () => {
        expect(await storyText(result.document, 'word/header2.xml', acceptAllChanges)).toBe('Even header');
        expect(await shownPages(result.document, rejectAllChanges)).toContain('0:header:even=-');
        expect(headerFooterListings(result)).toEqual([]);
      });
      await expectSwitchReported({ then }, result, 'added');
    },
  );

  test.openspec('[SDX-CMP-EVENODD-01] Turning different even pages on tracks the new even stories as inserted and reports the switch')(
    'tracks a new even footer as inserted beside an edited default footer and a dropped dormant even footer',
    async ({ given, when, then }: AllureBddContext) => {
      const [original, revised] = await given('a default footer and a dormant even footer; the revision edits the default, drops the dormant one and turns even pages on with a new even footer', () =>
        Promise.all([
          packageWith(paragraph('Body'), ref('footer', 'rIdF') + ref('footer', 'rIdE', 'even'), [
            part('rIdF', 'footer', 'footer1.xml', 'Draft v1'),
            part('rIdE', 'footer', 'footer2.xml', 'Dormant even v1'),
          ]),
          packageWith(paragraph('Body, revised'), ref('footer', 'rIdF') + ref('footer', 'rIdE', 'even'), [
            part('rIdF', 'footer', 'footer1.xml', 'Draft v2'),
            part('rIdE', 'footer', 'footer2.xml', 'Even pages v2'),
          ], { settingsContents: EVEN_AND_ODD }),
        ]));
      const result = await when('the pair is compared', () => compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS));
      await expectRedline({ then }, original, revised, result, 'reject');
      await then('the default footer carries its own edit and the even footer pairs with the dormant one', async () => {
        expect(await storyText(result.document, 'word/footer1.xml', rejectAllChanges)).toBe('Draft v1');
        expect(await storyText(result.document, 'word/footer1.xml', acceptAllChanges)).toBe('Draft v2');
        expect(await shownPages(result.document, rejectAllChanges)).toContain('0:footer:even=Dormant even v1');
        expect(headerFooterListings(result)).toEqual([]);
      });
      await expectSwitchReported({ then }, result, 'added');
    },
  );

  test.openspec('[SDX-CMP-EVENODD-01] Turning different even pages on tracks the new even stories as inserted and reports the switch')(
    'tracks a default-footer edit when the revision turns even pages on with no even story',
    async ({ given, when, then }: AllureBddContext) => {
      const [original, revised] = await given('a default footer; the revision turns even pages on without an even footer and edits the default', () =>
        Promise.all([
          packageWith(paragraph('Body'), ref('footer', 'rIdF'), [part('rIdF', 'footer', 'footer1.xml', 'Draft v1')]),
          packageWith(paragraph('Body'), ref('footer', 'rIdF'), [part('rIdF', 'footer', 'footer1.xml', 'Draft v2')], { settingsContents: EVEN_AND_ODD }),
        ]));
      const result = await when('the pair is compared', () => compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS));
      await expectRedline({ then }, original, revised, result, 'reject');
      await then('the default footer carries the edit; even pages are blank on both sides under the published switch', async () => {
        expect(await storyText(result.document, 'word/footer1.xml', rejectAllChanges)).toBe('Draft v1');
        expect(await shownPages(result.document, acceptAllChanges)).toContain('0:footer:even=-');
        expect(headerFooterListings(result)).toEqual([]);
      });
      await expectSwitchReported({ then }, result, 'added');
    },
  );

  test.openspec('[SDX-CMP-EVENODD-01] Turning different even pages on tracks the new even stories as inserted and reports the switch')(
    'tracks a new plain even footer beside a tracked text-box footer edit when the revision turns even pages on',
    async ({ given, when, then }: AllureBddContext) => {
      const box = (text: string): string =>
        '<w:p><w:r><w:pict><v:shape xmlns:v="urn:schemas-microsoft-com:vml" id="box1" style="width:200pt;height:40pt"><v:textbox><w:txbxContent>' +
        `${paragraph(text)}</w:txbxContent></v:textbox></v:shape></w:pict></w:r></w:p>`;
      const [original, revised] = await given('a boxed default footer; the revision edits the box and turns on even pages with a plain even footer', () =>
        Promise.all([
          packageWith(paragraph('Body'), ref('footer', 'rIdF'), [{ ...part('rIdF', 'footer', 'footer1.xml', 'Footer line'), extraXml: box('Old box') }]),
          packageWith(paragraph('Body'), ref('footer', 'rIdF') + ref('footer', 'rIdE', 'even'), [
            { ...part('rIdF', 'footer', 'footer1.xml', 'Footer line'), extraXml: box('New box') },
            part('rIdE', 'footer', 'footer2.xml', 'Even pages'),
          ], { settingsContents: EVEN_AND_ODD }),
        ]));
      const result = await when('the pair is compared', () => compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS));
      await expectRedline({ then }, original, revised, result, 'reject');
      await then('the box edit and the even footer are both tracked', async () => {
        expect(await storyText(result.document, 'word/footer1.xml', rejectAllChanges)).toContain('Old box');
        expect(await storyText(result.document, 'word/footer1.xml', acceptAllChanges)).toContain('New box');
        expect(await storyText(result.document, 'word/footer2.xml', acceptAllChanges)).toBe('Even pages');
        expect(headerFooterListings(result)).toEqual([]);
      });
      await expectSwitchReported({ then }, result, 'added');
    },
  );

  test.openspec('[SDX-CMP-EVENODD-02] Turning different even pages off tracks the original even stories as deleted and reports the switch')(
    'tracks an even header as deleted when the revision turns even pages off, as Word does',
    async ({ given, when, then }: AllureBddContext) => {
      const [original, revised] = await given('default and even headers under even pages; the revision drops the even header and turns even pages off', () =>
        Promise.all([
          packageWith(paragraph('Body'), ref('header', 'rIdHe', 'even') + ref('header', 'rIdHd'), [
            part('rIdHe', 'header', 'header2.xml', 'Even header'),
            part('rIdHd', 'header', 'header1.xml', 'Default header'),
          ], { settingsContents: EVEN_AND_ODD }),
          packageWith(paragraph('Body'), ref('header', 'rIdHd'), [part('rIdHd', 'header', 'header1.xml', 'Default header')]),
        ]));
      const result = await when('the pair is compared', () => compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS));
      await expectRedline({ then }, original, revised, result, 'accept');
      await then('the even header is a tracked deletion: the original text after Reject All, blank after Accept All', async () => {
        expect(await shownPages(result.document, rejectAllChanges)).toContain('0:header:even=Even header');
        expect(await shownPages(result.document, acceptAllChanges)).toContain('0:header:even=-');
        expect(headerFooterListings(result)).toEqual([]);
      });
      await expectSwitchReported({ then }, result, 'removed');
    },
  );

  test.openspec('[SDX-CMP-EVENODD-02] Turning different even pages off tracks the original even stories as deleted and reports the switch')(
    'tracks even and first-page headers as deleted when the revision drops them and turns both switches off (#1678)',
    async ({ given, when, then }: AllureBddContext) => {
      const [original, revised] = await given('even, odd and first-page headers under both switches; the revision drops them and turns both switches off', () =>
        Promise.all([
          packageWith(
            paragraph('Body'),
            ref('header', 'rIdHe', 'even') + ref('header', 'rIdHd') + ref('header', 'rIdHf', 'first'),
            [
              part('rIdHe', 'header', 'header1.xml', 'Even header'),
              part('rIdHd', 'header', 'header2.xml', 'Odd header'),
              part('rIdHf', 'header', 'header3.xml', 'First header'),
            ],
            { titlePage: true, settingsContents: EVEN_AND_ODD },
          ),
          packageWith(paragraph('Body, revised'), '', []),
        ]));
      const result = await when('the pair is compared', () => compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS));
      await expectRedline({ then }, original, revised, result, 'accept');
      await then('Reject All shows every original header again, and no header is listed', async () => {
        expect(await shownPages(result.document, rejectAllChanges)).toEqual(expect.arrayContaining([
          '0:header:first=First header',
          '0:header:odd=Odd header',
          '0:header:even=Even header',
        ]));
        expect(headerFooterListings(result)).toEqual([]);
      });
      await expectSwitchReported({ then }, result, 'removed');
    },
  );

  test.openspec("[SDX-CMP-EVENODD-03] A dormant even story on the side with the switch off pairs with the other side's even story")(
    'tracks a rewritten dormant even footer against the original even footer when the revision turns even pages off',
    async ({ given, when, then }: AllureBddContext) => {
      // Before #1665 this published untracked: Reject All, with the original
      // switch put back, showed the revised dormant story.
      const references = ref('footer', 'rIdFd') + ref('footer', 'rIdFe', 'even');
      const [original, revised] = await given('default and even footers under even pages; the revision turns even pages off and rewrites the dormant even footer', () =>
        Promise.all([
          packageWith(paragraph('Body'), references, [
            part('rIdFd', 'footer', 'footer1.xml', 'Default'),
            part('rIdFe', 'footer', 'footer2.xml', 'Original even'),
          ], { settingsContents: EVEN_AND_ODD }),
          packageWith(paragraph('Body'), references, [
            part('rIdFd', 'footer', 'footer1.xml', 'Default'),
            part('rIdFe', 'footer', 'footer2.xml', 'Revised dormant even'),
          ]),
        ]));
      const result = await when('the pair is compared', () => compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS));
      await expectRedline({ then }, original, revised, result, 'accept');
      await then('the even footer is tracked from the original even story to the dormant one', async () => {
        expect(await storyText(result.document, 'word/footer2.xml', rejectAllChanges)).toBe('Original even');
        expect(await storyText(result.document, 'word/footer2.xml', acceptAllChanges)).toBe('Revised dormant even');
        expect(headerFooterListings(result)).toEqual([]);
      });
      await expectSwitchReported({ then }, result, 'removed');
    },
  );

  test(
    'publishes the even-page aliasing shapes from the reviews of #1676 with every page right outside the slots it lists',
    async ({ given, when, then }: AllureBddContext) => {
      // Each shape published a redline whose Reject All, with the original
      // switch put back, lost an original even story (reviews 2-4 of #1676).
      // Now every story is compared under the switch the redline carries.
      const shapes = await given('three revisions that turn even pages off and point even slots at other parts', async () => {
        const headers = ref('header', 'rIdHd') + ref('header', 'rIdHe', 'even');
        const headerParts = [
          part('rIdHd', 'header', 'header1.xml', 'Default header'),
          part('rIdHe', 'header', 'header2.xml', 'Original even header'),
        ];
        return {
          dormantRewritten: await Promise.all([
            packageWith(paragraph('Body'), headers + ref('footer', 'rIdFd') + ref('footer', 'rIdFe', 'even'), [
              ...headerParts,
              part('rIdFd', 'footer', 'footer1.xml', 'Shared original footer'),
              part('rIdFe', 'footer', 'footer2.xml', 'Shared original footer'),
            ], { settingsContents: EVEN_AND_ODD }),
            packageWith(paragraph('Body'), headers + ref('footer', 'rIdFd') + ref('footer', 'rIdFe', 'even'), [
              ...headerParts,
              part('rIdFd', 'footer', 'footer1.xml', 'Shared original footer'),
              part('rIdFe', 'footer', 'footer2.xml', 'Wrong dormant footer'),
            ]),
          ]),
          evenOnFirstPart: await Promise.all([
            packageWith(paragraph('Body'), headers + ref('footer', 'rIdFd') + ref('footer', 'rIdFf', 'first') + ref('footer', 'rIdFe', 'even'), [
              ...headerParts,
              part('rIdFd', 'footer', 'footer1.xml', 'Default and original even'),
              part('rIdFf', 'footer', 'footer3.xml', 'First only in original'),
              part('rIdFe', 'footer', 'footer2.xml', 'Default and original even'),
            ], { titlePage: true, settingsContents: EVEN_AND_ODD }),
            packageWith(paragraph('Body, revised'), headers + ref('footer', 'rIdFd') + ref('footer', 'rIdFf', 'first') + ref('footer', 'rIdFf', 'even'), [
              ...headerParts,
              part('rIdFd', 'footer', 'footer1.xml', 'Default and original even'),
              part('rIdFf', 'footer', 'footer3.xml', 'First only in original'),
            ], { titlePage: true }),
          ]),
          evenOnDefaultPart: await Promise.all([
            packageWith(paragraph('Body'), headers + ref('footer', 'rIdFd') + ref('footer', 'rIdFe', 'even'), [
              ...headerParts,
              part('rIdFd', 'footer', 'footer1.xml', 'F default'),
              part('rIdFe', 'footer', 'footer2.xml', 'F even original'),
            ], { settingsContents: EVEN_AND_ODD }),
            packageWith(paragraph('Body'), headers + ref('footer', 'rIdFd') + ref('footer', 'rIdFd', 'even'), [
              ...headerParts,
              part('rIdFd', 'footer', 'footer1.xml', 'F revised'),
            ]),
          ]),
        };
      });
      // A slot the comparison lists stays the revised part, so Reject All
      // shows the revised story there (#1391), as it does for the same
      // aliasing with the switch unchanged; every other page is exact.
      const listedSlots: Record<string, string[]> = {
        dormantRewritten: [],
        evenOnFirstPart: ['footer:changed:0:even'],
        evenOnDefaultPart: ['footer:changed:0:default', 'footer:changed:0:even'],
      };
      for (const [name, [original, revised]] of Object.entries(shapes)) {
        const result = await when(`the ${name} pair is compared`, () => compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS));
        await then(`${name}: Accept All shows every revised page, and Reject All every original page outside the listed slots, with both appliers`, async () => {
          expect(headerFooterListings(result)).toEqual(listedSlots[name]);
          // A default story shows on odd pages, and on the first page without w:titlePg.
          const listedPages = listedSlots[name]!.flatMap((slot) => {
            const [kind, , section, role] = slot.split(':');
            return (role === 'default' ? ['odd', 'first'] : [role]).map((page) => `${section}:${kind}:${page}=`);
          });
          const unlisted = (pages: string[]): string[] =>
            pages.filter((page) => !listedPages.some((prefix) => page.startsWith(prefix)));
          const rejected = unlisted(await shownPages(await withEvenPagesOn(original), rejectAllChanges));
          expect(unlisted(await shownPages(result.document, rejectAllChanges))).toEqual(rejected);
          expect(unlisted(await shownPages(await projectedWithDocxCore(result.document, 'reject')))).toEqual(rejected);
          const accepted = await shownPages(await withEvenPagesOn(revised), acceptAllChanges);
          expect(await shownPages(result.document, acceptAllChanges)).toEqual(accepted);
          expect(await shownPages(await projectedWithDocxCore(result.document, 'accept'))).toEqual(accepted);
          expect((result.unrepresentedChanges ?? []).filter((change) => change.scope === 'settings')).toHaveLength(1);
          await assertSchema(result.document);
        });
      }
      const [original, revised] = shapes.evenOnFirstPart;
      const control = await when('the evenOnFirstPart pair is compared with even pages on in both documents', async () =>
        compareDocumentsAtomizer(original, await withEvenPagesOn(revised), COMPARE_OPTIONS));
      await then('control: the same even footer is listed when the switch does not change', async () => {
        expect(headerFooterListings(control)).toEqual(listedSlots.evenOnFirstPart);
        expect((control.unrepresentedChanges ?? []).filter((change) => change.scope === 'settings')).toEqual([]);
      });
    },
  );

  test(
    'aligning the switch inserts w:evenAndOddHeaders where the settings schema expects it, and only when the inputs differ',
    async ({ given, when, then }: AllureBddContext) => {
      const [off, on] = await given('a settings part with children on both sides of w:evenAndOddHeaders, and one with the switch on', () =>
        Promise.all([
          packageWith(paragraph('Body'), '', [], {
            settingsContents: '<w:zoom w:percent="100"/><w:defaultTabStop w:val="720"/><w:characterSpacingControl w:val="doNotCompress"/><w:compat/>',
          }),
          packageWith(paragraph('Body'), '', [], { settingsContents: EVEN_AND_ODD }),
        ]));
      const aligned = await when('the inputs are aligned in both directions', () =>
        Promise.all([alignEvenAndOddHeaders(off, on), alignEvenAndOddHeaders(on, off), alignEvenAndOddHeaders(on, on)]));
      await then('the side with the switch off gets it after w:defaultTabStop and before w:characterSpacingControl', async () => {
        const settings = (await (await DocxArchive.load(aligned[0].original)).getFile('word/settings.xml'))!;
        const names = Array.from(parseXml(settings).documentElement!.childNodes)
          .filter((node) => node.nodeType === 1)
          .map((node) => (node as Element).localName);
        expect(names).toEqual(['zoom', 'defaultTabStop', 'evenAndOddHeaders', 'characterSpacingControl', 'compat']);
        expect(aligned[0].revised).toBe(on);
        expect(aligned[0].change).toMatchObject({ kind: 'added', setting: { projection: 'reject' } });
        expect(aligned[1].original).toBe(on);
        expect(aligned[1].change).toMatchObject({ kind: 'removed', setting: { projection: 'accept' } });
      });
      await then('inputs whose switches agree are returned unchanged, with nothing to report', async () => {
        expect(aligned[2].original).toBe(on);
        expect(aligned[2].revised).toBe(on);
        expect(aligned[2].change).toBeUndefined();
      });
    },
  );

  test(
    'aligning the switch gives a package without a settings part one, with its relationship and content type',
    async ({ given, when, then }: AllureBddContext) => {
      const [original, bare] = await given('a document with even pages on, and a revision that has no settings part', async () => {
        const original = await packageWith(paragraph('Body'), '', [], { settingsContents: EVEN_AND_ODD });
        const archive = await DocxArchive.load(await buildDocxFromBodyXml(paragraph('Body')));
        return [original, await archive.save()] as const;
      });
      expect(await (await DocxArchive.load(bare)).getFile('word/settings.xml')).toBeNull();
      const aligned = await when('the inputs are aligned', () => alignEvenAndOddHeaders(original, bare));
      await then('the revised package gains word/settings.xml with the switch, a settings relationship and a content-type override', async () => {
        const archive = await DocxArchive.load(aligned.revised);
        expect(await archive.getFile('word/settings.xml')).toContain('evenAndOddHeaders');
        expect(await archive.getFile('word/_rels/document.xml.rels')).toMatch(/relationships\/settings" Target="settings\.xml"/u);
        expect(await archive.getFile('[Content_Types].xml')).toContain('PartName="/word/settings.xml"');
        expect(aligned.change).toMatchObject({ kind: 'removed', setting: { partPath: 'word/settings.xml', projection: 'accept' } });
      });
    },
  );

  test.openspec('[SDX-CMP-EVENODD-04] The switch is read and written in the settings part the document relationship selects')(
    'reads the settings part the document relationship selects, so a moved settings part redlines like the usual one',
    async ({ given, when, then }: AllureBddContext) => {
      // Review 5 of #1676: page checks read word/settings.xml by name, so a
      // revised settings part elsewhere published the revised default after
      // Reject All and lost the original even story.
      const [original, revised] = await given('the turn-off shape with a default edit, and copies whose settings part is moved', evenPagesOffWithDefaultEdit);
      const canonical = await when('the usual pair is compared', () => compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS));
      const expectedReject = await shownPages(canonical.document, rejectAllChanges);
      const expectedAccept = await shownPages(canonical.document, acceptAllChanges);
      expect(expectedReject).toEqual(expect.arrayContaining(['0:header:odd=Old default', '0:header:even=Original even']));
      const moves: Array<[string, string | undefined, string | undefined]> = [
        ['revised, relative', undefined, 'config.xml'],
        ['revised, package-absolute', undefined, '/custom/settings.xml'],
        ['original, relative', 'config.xml', undefined],
        ['both, differently', '/custom/settings.xml', 'config.xml'],
        ['revised, without an .xml name', undefined, 'config.settings'],
      ];
      for (const [label, originalTarget, revisedTarget] of moves) {
        const left = originalTarget ? await withSettingsAt(original, originalTarget) : original;
        const right = revisedTarget ? await withSettingsAt(revised, revisedTarget) : revised;
        const revisedPath = revisedTarget === undefined
          ? 'word/settings.xml'
          : revisedTarget.startsWith('/') ? revisedTarget.slice(1) : `word/${revisedTarget}`;
        const result = await when(`the pair with the ${label} settings part moved is compared`, () =>
          compareDocumentsAtomizer(left, right, COMPARE_OPTIONS));
        await then(`${label}: both projections match the usual redline, with both appliers, and the report names the revised part`, async () => {
          expect(await shownPages(result.document, rejectAllChanges)).toEqual(expectedReject);
          expect(await shownPages(await projectedWithDocxCore(result.document, 'reject'))).toEqual(expectedReject);
          expect(await shownPages(result.document, acceptAllChanges)).toEqual(expectedAccept);
          expect(await shownPages(await projectedWithDocxCore(result.document, 'accept'))).toEqual(expectedAccept);
          expect(result.unrepresentedChanges).toEqual([{
            scope: 'settings',
            kind: 'removed',
            sectionIndex: 0,
            setting: { name: 'w:evenAndOddHeaders', partPath: revisedPath, projection: 'accept' },
          }]);
          await assertSchema(result.document);
        });
        await then(`${label}: revision fidelity accepts the redline`, async () => {
          await expect(compareDocuments(left, right, { ...COMPARE_OPTIONS, revisionFidelity: true })).resolves.toBeDefined();
        });
      }
    },
  );

  test.openspec('[SDX-CMP-EVENODD-04] The switch is read and written in the settings part the document relationship selects')(
    'keeps the settings sequence valid when a preceding setting sits in mc:AlternateContent',
    async ({ given, when, then }: AllureBddContext) => {
      const alternateZoom =
        `<mc:AlternateContent xmlns:mc="${MC_NS}"><mc:Choice Requires="w14"><w:zoom w:percent="120"/></mc:Choice>` +
        '<mc:Fallback><w:zoom w:percent="100"/></mc:Fallback></mc:AlternateContent>';
      const [original, revised] = await given('even pages on in the original; the revised settings give w:zoom through mc:AlternateContent', async () => {
        const [left, right] = await evenPagesOffWithDefaultEdit();
        const archive = await DocxArchive.load(right);
        archive.setFile('word/settings.xml', settingsXml(`${alternateZoom}<w:compat/>`));
        return [left, await archive.save()] as const;
      });
      const result = await when('the pair is compared', () => compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS));
      await then('the switch follows the alternate zoom, and the fallback view validates against CT_Settings', async () => {
        const settings = (await readSettingsXml(await DocxArchive.load(result.document)))!;
        for (const branch of ['Fallback', 'Choice'] as const) {
          const view = selectedSettingsView(settings, branch);
          expect(settingNames(view)).toEqual(['zoom', 'evenAndOddHeaders', 'compat']);
          await assertSettingsSchema(view);
        }
        await assertSchema(result.document);
      });
    },
  );

  test.openspec('[SDX-CMP-EVENODD-04] The switch is read and written in the settings part the document relationship selects')(
    'refuses a settings part whose w:evenAndOddHeaders sits in mc:AlternateContent, on or off',
    async ({ given, when }: AllureBddContext) => {
      const wrapped = (value: string): string =>
        `<mc:AlternateContent xmlns:mc="${MC_NS}"><mc:Choice Requires="w14"><w:evenAndOddHeaders${value}/></mc:Choice>` +
        '<mc:Fallback><w:evenAndOddHeaders/></mc:Fallback></mc:AlternateContent>';
      const pairs = await given('the turn-off shape whose revised switch is wrapped on and wrapped off', async () => {
        const [left, right] = await evenPagesOffWithDefaultEdit();
        return Promise.all(['', ' w:val="0"'].map(async (value) => {
          const archive = await DocxArchive.load(right);
          archive.setFile('word/settings.xml', settingsXml(wrapped(value)));
          return [left, await archive.save()] as const;
        }));
      });
      for (const [original, revised] of pairs) {
        await when('the pair is compared, the comparison refuses with the settings diagnostic', async () => {
          await expect(compareDocumentsAtomizer(original, revised, { ...COMPARE_OPTIONS, errorDetail: 'full' })).rejects.toThrow(
            /w:evenAndOddHeaders inside mc:AlternateContent/u,
          );
        });
      }
    },
  );

  test.openspec('[SDX-CMP-EVENODD-04] The switch is read and written in the settings part the document relationship selects')(
    'keeps the settings sequence valid when a preceding setting sits in nested mc:AlternateContent or a processed wrapper',
    async ({ given, when, then }: AllureBddContext) => {
      // Review 6 of #1676: only immediate branch children were read.
      const nested =
        `<mc:AlternateContent xmlns:mc="${MC_NS}"><mc:Choice Requires="w14"><mc:AlternateContent>` +
        '<mc:Choice Requires="w15"><w:zoom w:percent="120"/></mc:Choice><mc:Fallback><w:zoom w:percent="110"/></mc:Fallback>' +
        '</mc:AlternateContent></mc:Choice><mc:Fallback><w:zoom w:percent="100"/></mc:Fallback></mc:AlternateContent>';
      const wrapped = `<x:wrap xmlns:x="${WRAP_NS}"><w:zoom w:percent="100"/></x:wrap>`;
      const pairs = await given('the turn-off shape whose revised w:zoom is nested in mc:AlternateContent, or in an ignorable wrapper the reader processes', async () => {
        const [left, right] = await evenPagesOffWithDefaultEdit();
        return Promise.all([
          settingsXml(`${nested}<w:compat/>`),
          `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:settings xmlns:w="${W_NS}" xmlns:mc="${MC_NS}" ` +
            `xmlns:x="${WRAP_NS}" mc:Ignorable="x" mc:ProcessContent="x:wrap">${wrapped}<w:compat/></w:settings>`,
        ].map(async (settings) => {
          const archive = await DocxArchive.load(right);
          archive.setFile('word/settings.xml', settings);
          return [left, await archive.save()] as const;
        }));
      });
      for (const [original, revised] of pairs) {
        const result = await when('the pair is compared', () => compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS));
        await then('every branch view puts the switch after w:zoom and validates against CT_Settings', async () => {
          const settings = (await readSettingsXml(await DocxArchive.load(result.document)))!;
          for (const branch of ['Fallback', 'Choice'] as const) {
            const view = selectedSettingsView(settings, branch);
            expect(settingNames(view)).toEqual(['zoom', 'evenAndOddHeaders', 'compat']);
            await assertSettingsSchema(view);
          }
        });
      }
    },
  );

  test.openspec('[SDX-CMP-EVENODD-04] The switch is read and written in the settings part the document relationship selects')(
    'refuses settings it cannot place the switch in, or whose switch sits in nested mc:AlternateContent',
    async ({ given, when }: AllureBddContext) => {
      // Review 6 of #1676: branches on both sides of the switch, and a nested
      // switch that read as off although both documents are on.
      const straddling =
        `<mc:AlternateContent xmlns:mc="${MC_NS}"><mc:Choice Requires="w14"><w:zoom w:percent="100"/></mc:Choice>` +
        '<mc:Fallback><w:compat/></mc:Fallback></mc:AlternateContent>';
      const nestedSwitch =
        `<mc:AlternateContent xmlns:mc="${MC_NS}"><mc:Choice Requires="w14"><mc:AlternateContent><mc:Choice Requires="w15">` +
        '<w:evenAndOddHeaders/></mc:Choice><mc:Fallback><w:evenAndOddHeaders/></mc:Fallback></mc:AlternateContent></mc:Choice>' +
        '<mc:Fallback><w:evenAndOddHeaders/></mc:Fallback></mc:AlternateContent>';
      const cases = await given('the turn-off shape with straddling revised branches, and an on/on pair whose revised switch is nested', async () => {
        const [left, right] = await evenPagesOffWithDefaultEdit();
        const withSettings = async (buffer: Buffer, contents: string): Promise<Buffer> => {
          const archive = await DocxArchive.load(buffer);
          archive.setFile('word/settings.xml', settingsXml(contents));
          return archive.save();
        };
        return [
          [left, await withSettings(right, straddling), /no single position for the switch/u],
          [left, await withSettings(left, nestedSwitch), /w:evenAndOddHeaders inside mc:AlternateContent/u],
        ] as const;
      });
      for (const [original, revised, message] of cases) {
        await when('the pair is compared, the comparison refuses with the settings diagnostic', async () => {
          await expect(compareDocumentsAtomizer(original, revised, { ...COMPARE_OPTIONS, errorDetail: 'full' })).rejects.toThrow(message);
        });
      }
    },
  );

  test.openspec('[SDX-CMP-EVENODD-04] The switch is read and written in the settings part the document relationship selects')(
    'ignores a settings part no relationship selects, and gives the redline one that is selected',
    async ({ given, when, then }: AllureBddContext) => {
      // Review 6 of #1676: an orphan word/settings.xml with the switch on was
      // read as the revised settings, so the redline carried no selected
      // settings part at all.
      const [original, revised] = await given('even pages on in the original; the revised package holds word/settings.xml with the switch on but no relationship to it', async () => {
        const [left] = await evenPagesOffWithDefaultEdit();
        const right = await packageWith(paragraph('Body'), ref('header', 'rIdHd'), [part('rIdHd', 'header', 'header1.xml', 'New default')], { settingsContents: EVEN_AND_ODD });
        const zip = await JSZip.loadAsync(right);
        const relationships = await zip.file('word/_rels/document.xml.rels')!.async('string');
        zip.file('word/_rels/document.xml.rels', relationships.replace(/<Relationship Id="rIdSettings"[^>]*\/>/u, ''));
        return [left, Buffer.from(await zip.generateAsync({ type: 'uint8array' }))] as const;
      });
      expect(await readSettingsXml(await DocxArchive.load(revised))).toBeNull();
      const result = await when('the pair is compared', () => compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS));
      await then('the switch reads as turned off, and the redline selects a new settings part with the switch on', async () => {
        expect(result.unrepresentedChanges).toEqual([{
          scope: 'settings',
          kind: 'removed',
          sectionIndex: 0,
          setting: { name: 'w:evenAndOddHeaders', partPath: 'word/settings1.xml', projection: 'accept' },
        }]);
        const archive = await DocxArchive.load(result.document);
        expect(await archive.getFile('word/_rels/document.xml.rels')).toMatch(/relationships\/settings" Target="settings1\.xml"/u);
        expect(await readSettingsXml(archive)).toContain('evenAndOddHeaders');
        expect(await shownPages(result.document, rejectAllChanges)).toEqual(expect.arrayContaining([
          '0:header:odd=Old default',
          '0:header:even=Original even',
        ]));
        await assertSchema(result.document);
      });
    },
  );

  test.openspec('[SDX-CMP-EVENODD-04] The switch is read and written in the settings part the document relationship selects')(
    'matches the settings part by name ignoring ASCII case, as part names compare, when reading and when adding one',
    async ({ given, when, then }: AllureBddContext) => {
      // Review 7 of #1676: a relationship targeting Settings.xml for a stored
      // word/SETTINGS.xml read as no settings (a false turn-off report and a
      // second, equivalent settings part), and a new part could take a name
      // equivalent to a disconnected one.
      const storedAs = async (buffer: Buffer, related: boolean): Promise<Buffer> => {
        const zip = await JSZip.loadAsync(buffer);
        const settings = await zip.file('word/settings.xml')!.async('string');
        zip.remove('word/settings.xml');
        zip.file('word/SETTINGS.xml', settings);
        const relationships = await zip.file('word/_rels/document.xml.rels')!.async('string');
        zip.file('word/_rels/document.xml.rels', related
          ? relationships.replace('Target="settings.xml"', 'Target="Settings.xml"')
          : relationships.replace(/<Relationship Id="rIdSettings"[^>]*\/>/u, ''));
        const contentTypes = await zip.file('[Content_Types].xml')!.async('string');
        zip.file('[Content_Types].xml', contentTypes.replace('PartName="/word/settings.xml"', 'PartName="/word/SETTINGS.xml"'));
        return Buffer.from(await zip.generateAsync({ type: 'uint8array' }));
      };
      const [original, revised] = await evenPagesOffWithDefaultEdit();
      const [onOn, orphan] = await given('an on/on pair whose revised settings are stored as word/SETTINGS.xml under a Settings.xml target, and the same with that relationship removed', async () =>
        [await storedAs(await withEvenPagesOn(revised), true), await storedAs(await withEvenPagesOn(revised), false)] as const);
      const entries = async (buffer: Buffer): Promise<string[]> =>
        Object.keys((await JSZip.loadAsync(buffer)).files).filter((name) => /^word\/settings\d*\.xml$/iu.test(name)).sort();
      const same = await when('the on/on pair is compared with revision fidelity', () =>
        compareDocuments(original, onOn, { ...COMPARE_OPTIONS, revisionFidelity: true }));
      await then('nothing is reported and the output holds one settings part', async () => {
        expect((same.unrepresentedChanges ?? []).filter((change) => change.scope === 'settings')).toEqual([]);
        expect(await entries(Buffer.from(same.document))).toEqual(['word/SETTINGS.xml']);
      });
      const parted = await when('the pair with the disconnected word/SETTINGS.xml is compared with revision fidelity', () =>
        compareDocuments(original, orphan, { ...COMPARE_OPTIONS, revisionFidelity: true }));
      await then('the switch reads as turned off, the disconnected part stays, and a new part with no equivalent name is selected', async () => {
        expect(parted.unrepresentedChanges).toEqual([{
          scope: 'settings',
          kind: 'removed',
          sectionIndex: 0,
          setting: { name: 'w:evenAndOddHeaders', partPath: 'word/settings1.xml', projection: 'accept' },
        }]);
        const zip = await JSZip.loadAsync(parted.document);
        expect(await entries(Buffer.from(parted.document))).toEqual(['word/SETTINGS.xml', 'word/settings1.xml']);
        expect(await zip.file('word/_rels/document.xml.rels')!.async('string')).toMatch(/relationships\/settings" Target="settings1\.xml"/u);
        expect(await zip.file('[Content_Types].xml')!.async('string')).toContain('PartName="/word/settings1.xml"');
        expect(await zip.file('word/settings1.xml')!.async('string')).toContain('evenAndOddHeaders');
      });
    },
  );
});

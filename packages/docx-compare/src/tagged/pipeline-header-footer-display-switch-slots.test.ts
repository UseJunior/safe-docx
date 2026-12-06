/**
 * Header/footer slots that one document binds and the other leaves blank,
 * while a display switch (`w:titlePg`, `w:evenAndOddHeaders`) also changes.
 *
 * A first-page story shows only under `w:titlePg` (§17.10.6) and an even-page
 * story only under `w:evenAndOddHeaders` (§17.10.1); a section with no
 * reference of a type shows a blank story (§17.10.5, §17.10.2). `w:titlePg`
 * is a section property, which `w:sectPrChange` restores on Reject All
 * (§17.13.5.32). `w:evenAndOddHeaders` lives in the settings part, which has
 * no revision markup, so the redline keeps the revised value through Reject
 * All. Each case checks what every first, odd and even page shows after
 * Accept All and Reject All, with docx-compare's appliers and docx-core's
 * `acceptChanges`/`rejectChanges`.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.6
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.1
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.5
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.2
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
 * @see https://github.com/UseJunior/safe-docx/issues/1665
 */

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { describe, expect } from 'vitest';
import { DocxArchive, DocxDocument, OOXML } from '@usejunior/docx-core';
import { buildDocxFromBodyXml } from '../testing/ooxml-fixtures.js';
import { testAllure, type AllureBddContext } from '../testing/allure-test.js';
import { extractRoundTripComparisonText } from '../fieldComparisonSemantics.js';
import { compareDocumentsAtomizer, type TaggedCompareResult } from './pipeline.js';
import { acceptAllChanges, rejectAllChanges } from './trackChangesAcceptorAst.js';
import {
  isBlankStoryPart,
  pageStorySlots,
  resolveEffectiveStoryBindings,
} from './effectiveStoryBindings.js';
import { assertAncillaryTextBoxStoryProjection, type UnrepresentedStoryParts } from './textBoxRevisionSafety.js';

const TEST_FEATURE = 'track-header-footer-slot-lifecycle';

const test = testAllure
  .epic('Document Comparison')
  .withLabels({ feature: TEST_FEATURE, severity: 'critical' })
  .conformance(
    { spec: 'ECMA-376', edition: 5, part: 1, section: '17.10.6' },
    { spec: 'ECMA-376', edition: 5, part: 1, section: '17.10.1' },
    { spec: 'ECMA-376', edition: 5, part: 1, section: '17.10.5' },
    { spec: 'ECMA-376', edition: 5, part: 1, section: '17.13.5.32' },
  );

const W_NS = OOXML.W_NS;
const R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
// Each case compares, applies twice per applier and runs the schema gate.
const LOAD_SENSITIVE_TIMEOUT_MS = 30_000;
const COMPARE_OPTIONS = { author: 'Comparison', date: new Date('2026-12-05T00:00:00.000Z') };
const PAGE_SETUP =
  '<w:pgSz w:w="12240" w:h="15840"/>' +
  '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>';
const EVEN_AND_ODD = '<w:evenAndOddHeaders/>';
const schemaScript = fileURLToPath(
  new URL('../../../../scripts/check_emitted_document_schema.mjs', import.meta.url),
);

type Kind = 'header' | 'footer';
type Role = 'default' | 'first' | 'even';
interface Part { id: string; kind: Kind; target: string; text: string }

const paragraph = (text: string): string => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const ref = (kind: Kind, id: string, role: Role = 'default'): string =>
  `<w:${kind}Reference w:type="${role}" r:id="${id}"/>`;
const part = (id: string, kind: Kind, target: string, text: string): Part => ({ id, kind, target, text });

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
  for (const entry of parts) {
    const root = entry.kind === 'header' ? 'w:hdr' : 'w:ftr';
    archive.setFile(
      `word/${entry.target}`,
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><${root} xmlns:w="${W_NS}">${paragraph(entry.text)}</${root}>`,
    );
  }
  archive.setFile(
    'word/settings.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:settings xmlns:w="${W_NS}">${settingsContents}</w:settings>`,
  );
  const contentTypes = (await archive.getFile('[Content_Types].xml'))!;
  archive.setFile('[Content_Types].xml', contentTypes.replace('</Types>', parts.map((entry) =>
    `<Override PartName="/word/${entry.target}" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.${entry.kind}+xml"/>`,
  ).join('') +
    '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>' +
    '</Types>'));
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
    settingsXml: await archive.getFile('word/settings.xml'),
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
  const directory = await mkdtemp(join(tmpdir(), 'sdx-1665-'));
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

/**
 * Every page shows the revised story after Accept All and the original's
 * story after Reject All, with both appliers, except the even pages named in
 * `switchedEvenPages` (`<section>:<kind>:even`): there the redline keeps the
 * revised `w:evenAndOddHeaders`, which no revision markup can turn back, and
 * the case asserts what they show itself. Body text round-trips and the
 * output passes the schema gate.
 */
async function expectRedline(
  { then }: Pick<AllureBddContext, 'then'>,
  original: Buffer,
  revised: Buffer,
  result: TaggedCompareResult,
  switchedEvenPages: readonly string[] = [],
): Promise<void> {
  await then('every page shows the revised story after Accept All, with both appliers', async () => {
    const expected = await shownPages(revised, acceptAllChanges);
    expect(await shownPages(result.document, acceptAllChanges)).toEqual(expected);
    expect(await shownPages(await projectedWithDocxCore(result.document, 'accept'))).toEqual(expected);
  });
  await then('every page not moved by the settings switch shows the original story after Reject All, with both appliers', async () => {
    const kept = (pages: string[]): string[] =>
      pages.filter((page) => !switchedEvenPages.some((key) => page.startsWith(`${key}=`)));
    const expected = kept(await shownPages(original, rejectAllChanges));
    expect(kept(await shownPages(result.document, rejectAllChanges))).toEqual(expected);
    expect(kept(await shownPages(await projectedWithDocxCore(result.document, 'reject')))).toEqual(expected);
  });
  await then('body text round-trips and the compared package passes the emitted-document schema gate', async () => {
    expect(await bodyText(result.document, acceptAllChanges)).toBe(await bodyText(revised));
    expect(await bodyText(result.document, rejectAllChanges)).toBe(await bodyText(original));
    await assertSchema(result.document);
  });
}

const listedStories = (result: TaggedCompareResult): string[] =>
  (result.unrepresentedChanges ?? [])
    .filter((change) => change.scope === 'header' || change.scope === 'footer')
    .map((change) => `${change.scope}:${change.kind}:${change.sectionIndex}:${change.role}`)
    .sort();

/** A dormant even footer; the revision turns on even and first-page headers and drops the footers (#1665). */
const evenPagesTurnedOn = (): Promise<[Buffer, Buffer]> => Promise.all([
  packageWith(paragraph('Body'), ref('footer', 'rIdFe', 'even') + ref('footer', 'rIdFd'), [
    part('rIdFe', 'footer', 'footer1.xml', 'Even footer'),
    part('rIdFd', 'footer', 'footer2.xml', 'Page footer'),
  ]),
  packageWith(
    paragraph('Body, revised'),
    ref('header', 'rIdHe', 'even') + ref('header', 'rIdHd') + ref('header', 'rIdHf', 'first'),
    [
      part('rIdHe', 'header', 'header1.xml', 'Even header'),
      part('rIdHd', 'header', 'header2.xml', 'Odd header'),
      part('rIdHf', 'header', 'header3.xml', 'First header'),
    ],
    { titlePage: true, settingsContents: EVEN_AND_ODD },
  ),
]);

/** Even and first-page headers under both switches; the revision drops them and turns both switches off. */
const evenPagesTurnedOff = (): Promise<[Buffer, Buffer]> => Promise.all([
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
]);

/**
 * Even pages turned off, with distinct default and even header and footer
 * parts. The original footers read the same; the revision keeps every part
 * but gives the now-dormant even footer other text. Under the original's
 * switch the even footer page shows that dormant part (second review of
 * #1676).
 */
const dormantEvenFooterParts = (evenFooter: string): Part[] => [
  part('rIdHd', 'header', 'header1.xml', 'Default header'),
  part('rIdHe', 'header', 'header2.xml', 'Original even header'),
  part('rIdFd', 'footer', 'footer1.xml', 'Shared original footer'),
  part('rIdFe', 'footer', 'footer2.xml', evenFooter),
];
const dormantEvenFooterReferences =
  ref('header', 'rIdHd') + ref('header', 'rIdHe', 'even') + ref('footer', 'rIdFd') + ref('footer', 'rIdFe', 'even');

/** Adds a text box holding `text` to the default header, so the comparison reaches the ancillary story check. */
async function withHeaderTextBox(buffer: Buffer, text: string): Promise<Buffer> {
  const archive = await DocxArchive.load(buffer);
  archive.setFile('word/header1.xml', (await archive.getFile('word/header1.xml'))!.replace(
    '</w:hdr>',
    '<w:p><w:r><w:pict><v:shape xmlns:v="urn:schemas-microsoft-com:vml" id="box1" style="width:200pt;height:40pt">' +
      `<v:textbox><w:txbxContent>${paragraph(text)}</w:txbxContent></v:textbox></v:shape></w:pict></w:r></w:p></w:hdr>`,
  ));
  return archive.save();
}

/**
 * A title-page section with even pages on, whose default and even footers
 * are separate parts with the same text and whose first-page footer differs.
 * The revision turns even pages off and points the even footer reference at
 * the first-page footer part. Under the original's switch the even footer
 * page shows that part, which the redline shows only on the first page
 * (third review of #1676).
 */
const sharedFirstFooterInputs = (): Promise<[Buffer, Buffer]> => {
  const references =
    ref('header', 'rIdHd') + ref('header', 'rIdHe', 'even') + ref('footer', 'rIdFd') + ref('footer', 'rIdFf', 'first');
  const common = [
    part('rIdHd', 'header', 'header1.xml', 'Default header'),
    part('rIdHe', 'header', 'header2.xml', 'Original even header'),
    part('rIdFd', 'footer', 'footer1.xml', 'Default and original even'),
    part('rIdFf', 'footer', 'footer3.xml', 'First only in original'),
  ];
  return Promise.all([
    packageWith(paragraph('Body'), references + ref('footer', 'rIdFe', 'even'), [
      ...common,
      part('rIdFe', 'footer', 'footer2.xml', 'Default and original even'),
    ], { titlePage: true, settingsContents: EVEN_AND_ODD }),
    packageWith(paragraph('Body, revised'), references + ref('footer', 'rIdFf', 'even'), common, { titlePage: true }),
  ]);
};

describe('header/footer slots with a changed display switch (#1665)', { timeout: LOAD_SENSITIVE_TIMEOUT_MS }, () => {
  test.openspec('[SDX-CMP-SLOTLIFE-02] A header or footer dropped from a surviving section is tracked as deleted content')(
    'tracks first-page stories dropped together with w:titlePg',
    async ({ given, when, then }: AllureBddContext) => {
      const [original, revised] = await given('a title-page section with first-page header and footer; the revision drops both and the title page', () =>
        Promise.all([
          packageWith(paragraph('Body'), ref('header', 'rIdHf', 'first') + ref('footer', 'rIdFf', 'first') + ref('footer', 'rIdFd'), [
            part('rIdHf', 'header', 'header1.xml', 'Cover header'),
            part('rIdFf', 'footer', 'footer1.xml', 'Cover footer'),
            part('rIdFd', 'footer', 'footer2.xml', 'Page footer'),
          ], { titlePage: true }),
          packageWith(paragraph('Body, revised'), ref('footer', 'rIdFd'), [
            part('rIdFd', 'footer', 'footer2.xml', 'Page footer'),
          ]),
        ]));
      const result = await when('the pair is compared', () => compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS));
      await expectRedline({ then }, original, revised, result);
      await then('the cover stories are tracked deletions and nothing is listed', async () => {
        expect(await shownPages(result.document, rejectAllChanges)).toEqual(expect.arrayContaining([
          '0:header:first=Cover header',
          '0:footer:first=Cover footer',
        ]));
        expect(listedStories(result)).toEqual([]);
      });
    },
  );

  test(
    'publishes a redline when even pages are turned on and a dormant even footer is dropped, and lists the even footer',
    async ({ given, when, then }: AllureBddContext) => {
      const [original, revised] = await given('a dormant even footer and a default footer; the revision turns on even and first-page headers and drops the footers', evenPagesTurnedOn);
      const result = await when('the pair is compared', () => compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS));
      await expectRedline({ then }, original, revised, result, ['0:header:even', '0:footer:even']);
      await then('the redline keeps even pages on, so Reject All shows the listed even slots there', async () => {
        expect(listedStories(result)).toEqual(expect.arrayContaining(['footer:removed:0:even', 'header:added:0:even']));
        const rejected = await shownPages(await projectedWithDocxCore(result.document, 'reject'));
        expect(rejected).toEqual(expect.arrayContaining([
          '0:header:first=-',
          '0:footer:first=Page footer',
          '0:footer:odd=Page footer',
          '0:footer:even=-',
        ]));
      });
      await then('with the original\'s even pages switch put back, Reject All shows every page of the original', async () => {
        const archive = await DocxArchive.load(await projectedWithDocxCore(result.document, 'reject'));
        archive.setFile('word/settings.xml', (await (await DocxArchive.load(original)).getFile('word/settings.xml'))!);
        expect(await shownPages(await archive.save())).toEqual(await shownPages(original, rejectAllChanges));
      });
    },
  );

  test(
    'refuses a redline whose Reject All would lose the original even header when both switches are turned off',
    async ({ given, when }: AllureBddContext) => {
      // The dropped even header is listed, but its slot holds a blank revised
      // story, so even under the original's switch Reject All would not show
      // the original even header: the listing cannot stand in for it.
      const [original, revised] = await given('even, odd and first-page headers; the revision drops them and turns both switches off', evenPagesTurnedOff);
      await when('the pair is compared, the comparison refuses instead of publishing', async () => {
        await expect(compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS)).rejects.toThrow(
          /Reject All section 1 even header/u,
        );
      });
    },
  );

  test(
    'refuses a redline whose listed dormant even footer would replace the original even footer',
    async ({ given, when }: AllureBddContext) => {
      // Review of #1676: the revision turns even pages off, drops the default
      // footer and keeps a different dormant even footer. The even slot is
      // listed and its revised part would read as the original's under the
      // #1391 hold; the original even footer must come back instead.
      const references = ref('footer', 'rIdFe', 'even') + ref('footer', 'rIdFd');
      const [original, revised] = await given('default and even footers under even pages; the revision keeps only a different dormant even footer', () =>
        Promise.all([
          packageWith(paragraph('Body'), references, [
            part('rIdFd', 'footer', 'footer1.xml', 'Default'),
            part('rIdFe', 'footer', 'footer2.xml', 'Original even'),
          ], { settingsContents: EVEN_AND_ODD }),
          packageWith(paragraph('Body, revised'), ref('footer', 'rIdFe', 'even'), [
            part('rIdFe', 'footer', 'footer2.xml', 'Revised dormant even'),
          ]),
        ]));
      await when('the pair is compared, the comparison refuses instead of publishing', async () => {
        await expect(compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS)).rejects.toThrow(
          /Reject All section 1 even footer/u,
        );
      });
    },
  );

  test(
    'the projection check refuses a switched even page the comparison does not list',
    async ({ given, when, then }: AllureBddContext) => {
      const [original, revised] = await given('a dormant even footer and a default footer; the revision turns on even and first-page headers and drops the footers', evenPagesTurnedOn);
      const result = await when('the pair is compared', () => compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS));
      const headerChanges = (result.unrepresentedChanges ?? []).filter((change) => change.scope === 'header');
      await then('without the even footer listed, the redline is refused', async () => {
        await expect(assertAncillaryTextBoxStoryProjection(original, revised, result.document, {
          changes: headerChanges,
          comparedPartPaths: new Set(),
        })).rejects.toThrow(/Reject All section 1 even footer/u);
      });
      await then('with the even footer listed, the same redline passes', async () => {
        await expect(assertAncillaryTextBoxStoryProjection(original, revised, result.document, {
          changes: [...headerChanges, { scope: 'footer', kind: 'removed', sectionIndex: 0, role: 'even' }],
          comparedPartPaths: new Set(),
        })).resolves.toBeUndefined();
      });
    },
  );

  test(
    'the projection check refuses a dormant even part that only the original switch shows, even when it is listed',
    async ({ given, when, then }: AllureBddContext) => {
      // Second review of #1676: the even header page differs under the
      // redline's switch and is listed. The even footer page matches there
      // (both show the default footer), but under the original's switch it
      // shows the dormant even footer, which the redline never displays, so
      // its listing cannot hold it to the revised story.
      const [original, revised] = await given('distinct default and even headers and footers; the revision turns even pages off and rewrites the dormant even footer', () =>
        Promise.all([
          packageWith(paragraph('Body'), dormantEvenFooterReferences, dormantEvenFooterParts('Shared original footer'), { settingsContents: EVEN_AND_ODD }),
          packageWith(paragraph('Body'), dormantEvenFooterReferences, dormantEvenFooterParts('Wrong dormant footer')),
        ]));
      const changes = [
        { scope: 'header', kind: 'changed', sectionIndex: 0, role: 'even' },
        { scope: 'footer', kind: 'changed', sectionIndex: 0, role: 'even' },
      ] as const;
      await when('the revised package stands in for the redline', () => undefined);
      await then('with both even slots listed, the redline is refused', async () => {
        await expect(assertAncillaryTextBoxStoryProjection(original, revised, revised, {
          changes: [...changes],
          comparedPartPaths: new Set(),
        })).rejects.toThrow(/Reject All section 1 even header/u);
      });
      await then('with only the even header listed, the redline is refused', async () => {
        await expect(assertAncillaryTextBoxStoryProjection(original, revised, revised, {
          changes: [changes[0]],
          comparedPartPaths: new Set(),
        })).rejects.toThrow(/Reject All section 1 even header/u);
      });
    },
  );

  test(
    'refuses a redline whose dormant even footer would replace the original under the original switch',
    async ({ given, when }: AllureBddContext) => {
      // Second review of #1676, end to end: a text-box edit in the default
      // header reaches the ancillary check, the even header keeps an earlier
      // tracked insertion, and a first-page footer is added.
      const [original, revised] = await given('the dormant even footer case with a header text box, an earlier insertion and a new first-page footer', async () => {
        const raw = await packageWith(
          paragraph('Body, revised'),
          dormantEvenFooterReferences + ref('footer', 'rIdFf', 'first'),
          [...dormantEvenFooterParts('Wrong dormant footer'), part('rIdFf', 'footer', 'footer3.xml', 'New first-page footer')],
          { titlePage: true },
        );
        const archive = await DocxArchive.load(raw);
        archive.setFile('word/header2.xml', (await archive.getFile('word/header2.xml'))!.replace(
          '</w:r>',
          '</w:r><w:ins w:id="7" w:author="Earlier"><w:r><w:t> Added</w:t></w:r></w:ins>',
        ));
        return Promise.all([
          withHeaderTextBox(
            await packageWith(paragraph('Body'), dormantEvenFooterReferences, dormantEvenFooterParts('Shared original footer'), { settingsContents: EVEN_AND_ODD }),
            'Old box',
          ),
          withHeaderTextBox(await archive.save(), 'New box'),
        ]);
      });
      await when('the pair is compared, the comparison refuses instead of publishing', async () => {
        await expect(compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS)).rejects.toThrow(
          /Reject All section 1 even header/u,
        );
      });
    },
  );

  test(
    'the projection check refuses an even page the original switch moves onto a part the redline shows only on the first page',
    async ({ given, when, then }: AllureBddContext) => {
      // Third review of #1676: the even footer page matches under the
      // redline's switch, and the redline shows the listed first-page footer
      // part on the first page. Under the original's switch the even page
      // moves onto that part, so it is not held to its revised story there.
      const [original, revised] = await given('the even footer reference pointed at the first-page footer part while even pages are turned off', sharedFirstFooterInputs);
      await when('the revised package stands in for the redline', () => undefined);
      await then('with both even slots listed, the redline is refused', async () => {
        await expect(assertAncillaryTextBoxStoryProjection(original, revised, revised, {
          changes: [
            { scope: 'header', kind: 'changed', sectionIndex: 0, role: 'even' },
            { scope: 'footer', kind: 'changed', sectionIndex: 0, role: 'even' },
          ],
          comparedPartPaths: new Set(),
        })).rejects.toThrow(/Reject All section 1 even header/u);
      });
    },
  );

  test(
    'refuses a redline whose even footer would show the first-page footer under the original switch',
    async ({ given, when }: AllureBddContext) => {
      // Third review of #1676, end to end: a text-box edit in the default
      // header reaches the ancillary check and the even header keeps an
      // earlier tracked insertion.
      const [original, revised] = await given('the shared first-page footer case with a header text box and an earlier insertion', async () => {
        const [left, right] = await sharedFirstFooterInputs();
        const archive = await DocxArchive.load(right);
        archive.setFile('word/header2.xml', (await archive.getFile('word/header2.xml'))!.replace(
          '</w:r>',
          '</w:r><w:ins w:id="7" w:author="Earlier"><w:r><w:t> Added</w:t></w:r></w:ins>',
        ));
        return Promise.all([withHeaderTextBox(left, 'Old box'), withHeaderTextBox(await archive.save(), 'New box')]);
      });
      await when('the pair is compared, the comparison refuses instead of publishing', async () => {
        await expect(compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS)).rejects.toThrow(
          /Reject All section 1 even header/u,
        );
      });
    },
  );

  test(
    'the projection check still holds a listed part to its revised story on pages whose part the original switch keeps',
    async ({ given, when, then }: AllureBddContext) => {
      // Control for the third review of #1676: the listed default header
      // shows on the first and odd pages under both switches, so it stays
      // held to its revised story there. The even footer page differs under
      // the redline's switch and is listed; under the original's switch it
      // and the even header page move onto the unchanged dormant even parts,
      // which show the original's stories.
      const references =
        ref('header', 'rIdHd') + ref('header', 'rIdHe', 'even') + ref('footer', 'rIdFd') + ref('footer', 'rIdFe', 'even');
      const stories = (defaultHeader: string): Part[] => [
        part('rIdHd', 'header', 'header1.xml', defaultHeader),
        part('rIdHe', 'header', 'header2.xml', 'Original even header'),
        part('rIdFd', 'footer', 'footer1.xml', 'Default footer'),
        part('rIdFe', 'footer', 'footer2.xml', 'Original even footer'),
      ];
      const [original, revised] = await given('distinct default and even stories; the revision turns even pages off and edits the default header', () =>
        Promise.all([
          packageWith(paragraph('Body'), references, stories('Default header'), { settingsContents: EVEN_AND_ODD }),
          packageWith(paragraph('Body'), references, stories('Revised default header')),
        ]));
      const listing = {
        changes: [
          { scope: 'header', kind: 'changed', sectionIndex: 0, role: 'default' },
          { scope: 'header', kind: 'changed', sectionIndex: 0, role: 'even' },
          { scope: 'footer', kind: 'changed', sectionIndex: 0, role: 'even' },
        ] as UnrepresentedStoryParts['changes'],
        comparedPartPaths: new Set<string>(),
      };
      await when('the revised package stands in for the redline', () => undefined);
      await then('the redline passes', async () => {
        await expect(assertAncillaryTextBoxStoryProjection(original, revised, revised, listing)).resolves.toBeUndefined();
      });
      await then('without the default header listed, it is refused', async () => {
        await expect(assertAncillaryTextBoxStoryProjection(original, revised, revised, {
          ...listing,
          changes: listing.changes.filter((change) => change.role !== 'default'),
        })).rejects.toThrow(/Reject All section 1 (first|odd) header/u);
      });
    },
  );
});

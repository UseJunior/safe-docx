/**
 * `unrepresentedChanges` lists only the section and header/footer changes the
 * redline does not carry.
 *
 * `detectUnrepresentedChanges` pairs the two documents' sections by index.
 * After a section break is added or removed, every later index pairs sections
 * the body comparison never aligned, so the positional entries describe
 * differences the redline may carry in full. An entry is dropped only where
 * Reject All of the redline reproduces the original and Accept All the
 * revised document at that index, in that scope (section properties, or the
 * header/footer story each page shows). Every other entry stays: the cases at
 * the end of this file pin shapes that are still not represented.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.5
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.2
 * @see https://github.com/UseJunior/safe-docx/issues/1427
 * @see https://github.com/UseJunior/safe-docx/issues/1181
 * @see https://github.com/UseJunior/safe-docx/issues/1030
 */

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { describe, expect, test } from 'vitest';
import { auditSectPr, DocxArchive, DocxDocument, OOXML, parseXml } from '@usejunior/docx-core';
import { buildDocxFromBodyXml } from '../testing/ooxml-fixtures.js';
import { extractRoundTripComparisonText } from '../fieldComparisonSemantics.js';
import { compareDocumentsAtomizer } from './pipeline.js';
import { compareSourceProjectedFormattingFidelity } from './formattingFidelity.js';
import { acceptAllChanges, rejectAllChanges } from './trackChangesAcceptorAst.js';
import { subtractRepresentedPackageChanges } from './unrepresentedChanges.js';
import {
  isBlankStoryPart,
  pageStorySlots,
  resolveEffectiveStoryBindings,
} from './effectiveStoryBindings.js';

const W_NS = OOXML.W_NS;
const R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const COMPARE_OPTIONS = { author: 'Comparison', date: new Date('2026-11-11T00:00:00.000Z') };
const PORTRAIT = '<w:pgSz w:w="12240" w:h="15840"/>';
const LANDSCAPE = '<w:pgSz w:w="15840" w:h="12240" w:orient="landscape"/>';
const MARGINS = '<w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>';
const schemaScript = fileURLToPath(
  new URL('../../../../scripts/check_emitted_document_schema.mjs', import.meta.url),
);

type Kind = 'header' | 'footer';
interface Part { id: string; kind: Kind; target: string; contentXml: string }

const paragraph = (text: string): string => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const ref = (kind: Kind, id: string, role = 'default'): string =>
  `<w:${kind}Reference w:type="${role}" r:id="${id}"/>`;
/** Every section carries an explicit page size and margins, as Word writes them. */
const sectionEnd = (text: string, sectPr: string): string =>
  `<w:p><w:pPr><w:sectPr>${sectPr}</w:sectPr></w:pPr><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const story = (id: string, kind: Kind, target: string, text: string): Part =>
  ({ id, kind, target, contentXml: paragraph(text) });

async function packageWith(
  body: string,
  finalSectPr: string,
  parts: Part[],
  settingsContents = '',
): Promise<Buffer> {
  const archive = await DocxArchive.load(await buildDocxFromBodyXml(body, [], { namespaces: { r: R_NS } }));
  archive.setDocumentXml((await archive.getDocumentXml()).replace('<w:sectPr/>', `<w:sectPr>${finalSectPr}</w:sectPr>`));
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
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><${root} xmlns:w="${W_NS}" ` +
        `xmlns:v="urn:schemas-microsoft-com:vml">${entry.contentXml}</${root}>`,
    );
  }
  archive.setFile(
    'word/settings.xml',
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:settings xmlns:w="${W_NS}">${settingsContents}</w:settings>`,
  );
  const contentTypes = (await archive.getFile('[Content_Types].xml'))!;
  archive.setFile('[Content_Types].xml', contentTypes.replace('</Types>', parts.map((entry) =>
    `<Override PartName="/word/${entry.target}" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.${entry.kind}+xml"/>`,
  ).join('') + (contentTypes.includes('/word/settings.xml')
    ? ''
    : '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>') +
    '</Types>'));
  return archive.save();
}

type Projection = (xml: string) => string;
const identity: Projection = (xml) => xml;

/** What each first, odd and even page of each section shows, `-` for a blank story. */
async function shownPages(buffer: Buffer, project: Projection = identity): Promise<string[]> {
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

/** Each live section's properties other than header/footer references, in document order. */
async function sectionLayouts(buffer: Buffer, project: Projection = identity): Promise<string[]> {
  const document = parseXml(project(await (await DocxArchive.load(buffer)).getDocumentXml()));
  return Array.from(document.getElementsByTagNameNS(W_NS, 'sectPr'))
    .filter((section) => (section.parentNode as Element | null)?.localName !== 'sectPrChange')
    .map((section) => Array.from(section.childNodes)
      .filter((node): node is Element => node.nodeType === 1)
      .filter((child) => !/Reference$/u.test(child.localName) && child.localName !== 'sectPrChange')
      .map((child) => `${child.localName}${Array.from(child.attributes).map((a) => `|${a.localName}=${a.value}`).sort().join('')}`)
      .join(' '));
}

async function shownAfterDocxCore(buffer: Buffer, mode: 'accept' | 'reject'): Promise<string[]> {
  const document = await DocxDocument.load(buffer);
  if (mode === 'accept') await document.acceptChanges();
  else await document.rejectChanges();
  return shownPages((await document.toBuffer()).buffer);
}

const bodyText = async (buffer: Buffer, project: Projection = identity): Promise<string> =>
  extractRoundTripComparisonText(project(await (await DocxArchive.load(buffer)).getDocumentXml()));

async function assertSchema(buffer: Buffer): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), 'sdx-1427-'));
  try {
    const path = join(directory, 'compared.docx');
    await writeFile(path, buffer);
    const check = spawnSync(process.execPath, [schemaScript, path], { encoding: 'utf8' });
    expect(check.status, check.stdout + check.stderr).toBe(0);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/**
 * The redline reproduces both documents: body text, section layout and the
 * story every page shows, with docx-compare's appliers and docx-core's.
 */
async function expectFaithfulProjections(original: Buffer, revised: Buffer, compared: Buffer): Promise<void> {
  expect(await bodyText(compared, acceptAllChanges)).toBe(await bodyText(revised, acceptAllChanges));
  expect(await bodyText(compared, rejectAllChanges)).toBe(await bodyText(original, rejectAllChanges));
  expect(await sectionLayouts(compared, acceptAllChanges)).toEqual(await sectionLayouts(revised));
  expect(await sectionLayouts(compared, rejectAllChanges)).toEqual(await sectionLayouts(original));
  expect(await shownPages(compared, acceptAllChanges)).toEqual(await shownPages(revised));
  expect(await shownPages(compared, rejectAllChanges)).toEqual(await shownPages(original));
  expect(await shownAfterDocxCore(compared, 'accept')).toEqual(await shownPages(revised));
  expect(await shownAfterDocxCore(compared, 'reject')).toEqual(await shownPages(original));
  await assertSchema(compared);
}

const LAYOUT = PORTRAIT + MARGINS;
const THREE_SECTION_PARTS: Part[] = [
  story('rIdHeaderA', 'header', 'header1.xml', 'Header A'),
  story('rIdFooterA', 'footer', 'footer1.xml', 'Footer A'),
  story('rIdHeaderB', 'header', 'header2.xml', 'Header B'),
  story('rIdFooterB', 'footer', 'footer2.xml', 'Footer B'),
  story('rIdHeaderC', 'header', 'header3.xml', 'Header C'),
  story('rIdFooterC', 'footer', 'footer3.xml', 'Footer C'),
];
const sectionRefs = (letter: string): string => ref('header', `rIdHeader${letter}`) + ref('footer', `rIdFooter${letter}`);

describe('index-shifted section and header/footer entries the redline represents (#1427)', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  test('a deleted last section break whose following section keeps its own stories, plus a body edit, reports nothing', async () => {
    // The #1416 smoke (c) shape, as in the NVCA Stock Purchase Agreement:
    // three sections, each with its own header and footer; the revision
    // deletes the last paragraph-level break and edits the body.
    const body = (firstLine: string, keepBreak: boolean): string =>
      sectionEnd(firstLine, sectionRefs('A') + LAYOUT) +
      (keepBreak ? sectionEnd('Second section.', sectionRefs('B') + LAYOUT) : paragraph('Second section.')) +
      paragraph('Third section.');
    const original = await packageWith(body('First section.', true), sectionRefs('C') + LAYOUT, THREE_SECTION_PARTS);
    const revised = await packageWith(body('First section, amended.', false), sectionRefs('C') + LAYOUT, THREE_SECTION_PARTS);

    const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);

    expect(await sectionLayouts(result.document, rejectAllChanges)).toHaveLength(3);
    expect(await sectionLayouts(result.document, acceptAllChanges)).toHaveLength(2);
    await expectFaithfulProjections(original, revised, result.document);
    expect(result.unrepresentedChanges).toBeUndefined();
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  test('a deleted last section break whose footers show a PAGE field, plus a body edit, reports nothing', async () => {
    // A page-number field reads no other story, so its footers are still
    // compared slot by slot.
    const pageFooter = (id: string, target: string, label: string): Part => ({
      id, kind: 'footer', target,
      contentXml: `<w:p><w:r><w:t xml:space="preserve">${label} page </w:t></w:r><w:r><w:fldChar w:fldCharType="begin"/></w:r>` +
        '<w:r><w:instrText xml:space="preserve"> PAGE \\* MERGEFORMAT </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
        '<w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>',
    });
    const parts = THREE_SECTION_PARTS.map((part) => (part.kind === 'footer' ? pageFooter(part.id, part.target, part.id) : part));
    const body = (firstLine: string, keepBreak: boolean): string =>
      sectionEnd(firstLine, sectionRefs('A') + LAYOUT) +
      (keepBreak ? sectionEnd('Second section.', sectionRefs('B') + LAYOUT) : paragraph('Second section.')) +
      paragraph('Third section.');
    const original = await packageWith(body('First section.', true), sectionRefs('C') + LAYOUT, parts);
    const revised = await packageWith(body('First section, amended.', false), sectionRefs('C') + LAYOUT, parts);

    const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);

    await expectFaithfulProjections(original, revised, result.document);
    expect(result.unrepresentedChanges).toBeUndefined();
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  test('a deleted middle section with its own stories reports none of the later sections', async () => {
    const body = (keepMiddle: boolean): string =>
      sectionEnd('Section A.', sectionRefs('A') + LAYOUT) +
      (keepMiddle ? sectionEnd('Section B.', sectionRefs('B') + LAYOUT) : '') +
      sectionEnd('Section C.', sectionRefs('C') + LAYOUT) +
      paragraph('Final section.');
    const original = await packageWith(body(true), LAYOUT, THREE_SECTION_PARTS);
    const revised = await packageWith(body(false), LAYOUT, THREE_SECTION_PARTS);

    const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);

    await expectFaithfulProjections(original, revised, result.document);
    expect(result.unrepresentedChanges).toBeUndefined();
  });
});

describe('section breaks carried on tracked paragraph marks or w:sectPrChange (#1181)', () => {
  const cases: Array<{ label: string; original: string; revised: string }> = [
    {
      label: 'removed break',
      original: sectionEnd('First part.', LAYOUT) + paragraph('Second part.'),
      revised: paragraph('First part.') + paragraph('Second part.'),
    },
    {
      label: 'added default break',
      original: paragraph('First part.') + paragraph('Second part.'),
      revised: sectionEnd('First part.', LAYOUT) + paragraph('Second part.'),
    },
    {
      label: 'added full break',
      original: paragraph('First part.') + paragraph('Second part.'),
      revised: sectionEnd('First part.', '<w:type w:val="nextPage"/>' + LANDSCAPE + MARGINS + '<w:cols w:space="720"/>') +
        paragraph('Second part.'),
    },
    {
      label: 'page size changed with a snapshot that names every live attribute',
      original: sectionEnd('First part.', LAYOUT) + paragraph('Second part.'),
      revised: sectionEnd('First part.', '<w:pgSz w:w="11906" w:h="16838"/>' + MARGINS) + paragraph('Second part.'),
    },
  ];
  for (const scenario of cases) {
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
    // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
    // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
    test(`${scenario.label}: no section entry`, async () => {
      const original = await packageWith(scenario.original, LAYOUT, []);
      const revised = await packageWith(scenario.revised, LAYOUT, []);

      const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);

      await expectFaithfulProjections(original, revised, result.document);
      expect(result.unrepresentedChanges).toBeUndefined();
    });
  }
});

describe('a footer text-box change carried by native revisions in the footer (#1030)', () => {
  const textBoxFooter = (text: string): Part => ({
    id: 'rIdF',
    kind: 'footer',
    target: 'footer1.xml',
    contentXml:
      '<w:p><w:r><w:pict><v:shape id="tb1" style="width:200pt;height:50pt"><v:textbox><w:txbxContent>' +
      paragraph(text) +
      '</w:txbxContent></v:textbox></v:shape></w:pict></w:r></w:p>',
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  test('the issue repro reports no footer entry', async () => {
    const original = await packageWith(paragraph('Body one.'), ref('footer', 'rIdF') + LAYOUT, [textBoxFooter('Footer box old')]);
    const revised = await packageWith(paragraph('Body one, amended.'), ref('footer', 'rIdF') + LAYOUT, [textBoxFooter('Footer box new')]);

    const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);
    const footer = (await (await DocxArchive.load(result.document)).getFile('word/footer1.xml'))!;
    const textBox = parseXml(footer).getElementsByTagNameNS(W_NS, 'txbxContent').item(0)!;

    expect(textBox.getElementsByTagNameNS(W_NS, 'del').length).toBeGreaterThan(0);
    expect(textBox.getElementsByTagNameNS(W_NS, 'ins').length).toBeGreaterThan(0);
    expect(extractRoundTripComparisonText(acceptAllChanges(footer))).toContain('Footer box new');
    expect(extractRoundTripComparisonText(rejectAllChanges(footer))).toContain('Footer box old');
    await expectFaithfulProjections(original, revised, result.document);
    expect(result.unrepresentedChanges).toBeUndefined();
  });
});

describe('changes the redline still does not carry stay listed', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  test('a header dropped from a surviving section stays listed when a represented break deletion shifts the indexes', async () => {
    // Section B (which inherits its stories) loses its break, which is
    // represented, and the surviving first section drops its header, which
    // no CT_SectPrBase snapshot can restore (#944). (When the removed section
    // owns stories, the package projection check refuses this pair outright.)
    // The dropped header is also the one the final section shows, so slot
    // normalization leaves it alone (#1475).
    const parts = [THREE_SECTION_PARTS[0]!, THREE_SECTION_PARTS[1]!, THREE_SECTION_PARTS[5]!];
    const body = (firstRefs: string, keepB: boolean): string =>
      sectionEnd('Section A.', firstRefs + LAYOUT) +
      (keepB ? sectionEnd('Section B.', LAYOUT) : paragraph('Section B.')) +
      paragraph('Section C.');
    const original = await packageWith(body(sectionRefs('A'), true), ref('footer', 'rIdFooterC') + LAYOUT, parts);
    const revised = await packageWith(body(ref('footer', 'rIdFooterA'), false), ref('footer', 'rIdFooterC') + LAYOUT, parts);

    const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);

    // Reject All keeps the revised first section's missing header, so the
    // redline does not reproduce the original there.
    expect(await shownPages(result.document, rejectAllChanges)).not.toEqual(await shownPages(original));
    expect(result.unrepresentedChanges).toEqual([
      { scope: 'header', kind: 'removed', sectionIndex: 0, role: 'default' },
    ]);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  test('a changed footer field stays listed when a represented break deletion shifts the indexes', async () => {
    // Header/footer stories are redlined only when their field scaffold is
    // unchanged, so a PAGE -> NUMPAGES footer field keeps the revised footer
    // live and unredlined (#1432).
    const field = (instruction: string): string =>
      `<w:p><w:r><w:t xml:space="preserve">Page </w:t></w:r><w:fldSimple w:instr=" ${instruction} "><w:r><w:t>1</w:t></w:r></w:fldSimple></w:p>`;
    const footer = (instruction: string): Part =>
      ({ id: 'rIdF', kind: 'footer', target: 'footer1.xml', contentXml: field(instruction) });
    const original = await packageWith(
      sectionEnd('First part.', LAYOUT) + paragraph('Second part.'),
      ref('footer', 'rIdF') + LAYOUT,
      [footer('PAGE')],
    );
    const revised = await packageWith(
      paragraph('First part.') + paragraph('Second part.'),
      ref('footer', 'rIdF') + LAYOUT,
      [footer('NUMPAGES')],
    );

    const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);

    expect(result.unrepresentedChanges).toEqual(expect.arrayContaining([
      expect.objectContaining({ scope: 'footer' }),
    ]));
    expect((result.unrepresentedChanges ?? []).filter((change) => change.scope === 'section')).toEqual([]);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  test('turning different even pages off is reported, not listed per story, when a represented break deletion shifts the indexes', async () => {
    // settings.xml carries no revision markup; the redline keeps
    // w:evenAndOddHeaders on, as Word does, so Reject All shows every page of
    // the original and the switch itself is reported (#1665).
    const parts: Part[] = [
      story('rIdFooter', 'footer', 'footer1.xml', 'Odd footer'),
      story('rIdEven', 'footer', 'footer2.xml', 'Even footer'),
    ];
    const footers = ref('footer', 'rIdFooter') + ref('footer', 'rIdEven', 'even');
    const original = await packageWith(
      sectionEnd('First part.', LAYOUT) + paragraph('Second part.'),
      footers + LAYOUT,
      parts,
      '<w:evenAndOddHeaders/>',
    );
    const revised = await packageWith(
      paragraph('First part.') + paragraph('Second part.'),
      footers + LAYOUT,
      parts,
    );

    const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);

    expect(await shownPages(result.document, rejectAllChanges)).toEqual(await shownPages(original));
    expect(result.unrepresentedChanges).toEqual([{
      scope: 'settings',
      kind: 'removed',
      sectionIndex: 0,
      setting: { name: 'w:evenAndOddHeaders', partPath: 'word/settings.xml', projection: 'accept' },
    }]);
  });

  for (const [label, before, after] of [
    ['fill', 'style="width:100pt;height:50pt" fillcolor="red"', 'style="width:100pt;height:50pt" fillcolor="blue"'],
    ['height', 'style="width:100pt;height:50pt" fillcolor="red"', 'style="width:100pt;height:200pt" fillcolor="red"'],
  ] as const) {
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
    // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
    // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
    test(`an empty header text box whose ${label} changes stays listed`, async () => {
      // The box shows no text, but its carrier still draws a shape the
      // redline does not track; it must not read as a blank story.
      const header = (shape: string): Part => ({
        id: 'rIdH',
        kind: 'header',
        target: 'header1.xml',
        contentXml: `<w:p><w:r><w:pict><v:rect id="tb" ${shape}><v:textbox><w:txbxContent><w:p/></w:txbxContent></v:textbox></v:rect></w:pict></w:r></w:p>`,
      });
      const original = await packageWith(paragraph('Stable body.'), ref('header', 'rIdH') + LAYOUT, [header(before)]);
      const revised = await packageWith(paragraph('Stable body.'), ref('header', 'rIdH') + LAYOUT, [header(after)]);

      const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);
      const headerXml = (await (await DocxArchive.load(result.document)).getFile('word/header1.xml'))!;

      expect(rejectAllChanges(headerXml)).toContain(after);
      // Listed as the drawing it is (#1438), which accounts for the header.
      expect(result.unrepresentedChanges).toEqual([
        expect.objectContaining({
          scope: 'drawing', kind: 'changed', sectionIndex: 0, role: 'default',
          drawing: expect.objectContaining({ story: 'header', partPath: 'word/header1.xml' }),
        }),
      ]);
    });
  }

  const TALL_EMPTY_HEADERS = [
    ['an exact-height empty line', '<w:p><w:pPr><w:spacing w:line="6000" w:lineRule="exact"/></w:pPr></w:p>'],
    ['paragraph spacing', '<w:p><w:pPr><w:spacing w:before="2000" w:after="2000"/></w:pPr></w:p>'],
    ['many empty paragraphs', '<w:p/>'.repeat(25)],
  ] as const;
  for (const [label, contentXml] of TALL_EMPTY_HEADERS) {
    for (const kind of ['added', 'removed'] as const) {
      // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
      // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
      // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
      test(`a header with no text but ${label} is tracked as content when ${kind} on a surviving section`, async () => {
        // The header shows no text, but its empty paragraphs take up room and
        // push the body down, so a blank story never stands in for it. The
        // section keeps selecting a header in both projections (#1394): its
        // paragraph marks and the last paragraph's properties are tracked, so
        // the side without the header shows one plain empty paragraph, the
        // blank story a section with no header shows (§17.10.5).
        const header: Part = { id: 'rIdH', kind: 'header', target: 'header1.xml', contentXml };
        const withHeader = await packageWith(paragraph('Stable body.'), ref('header', 'rIdH') + LAYOUT, [header]);
        const withoutHeader = await packageWith(paragraph('Stable body.'), LAYOUT, []);
        const [original, revised] = kind === 'added' ? [withoutHeader, withHeader] : [withHeader, withoutHeader];

        const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);

        expect(result.unrepresentedChanges).toBeUndefined();
        await expectFaithfulProjections(original, revised, result.document);
        const archive = await DocxArchive.load(result.document);
        const documentXml = await archive.getDocumentXml();
        const [binding] = auditSectPr(documentXml, await archive.getFile('word/_rels/document.xml.rels')).bindings;
        const partXml = (await archive.getFile(binding!.targetPath))!;
        const shape = (xml: string): { paragraphs: number; spacing: number } => {
          const document = parseXml(xml);
          return {
            paragraphs: document.getElementsByTagNameNS(W_NS, 'p').length,
            spacing: document.getElementsByTagNameNS(W_NS, 'spacing').length,
          };
        };
        const source = shape(`<w:hdr xmlns:w="${W_NS}">${contentXml}</w:hdr>`);
        const [withProjection, withoutProjection] = kind === 'added'
          ? [acceptAllChanges, rejectAllChanges]
          : [rejectAllChanges, acceptAllChanges];
        expect(shape(withProjection(partXml))).toEqual(source);
        expect(shape(withoutProjection(partXml))).toEqual({ paragraphs: 1, spacing: 0 });
      });
    }
  }

  for (const [label, contentXml] of TALL_EMPTY_HEADERS) {
    for (const kind of ['removed', 'added'] as const) {
      // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
      // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
      // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
      test(`a first-page header with no text but ${label} is tracked when ${kind} with a section break and a default header edit`, async () => {
        // The section-aligned story pairing reads a part with no text as no
        // part; its index-based drop used to hide this entry before the
        // package check ran (Codex round 3). The sections are aligned across
        // the break, so the first-page header is tracked as the merged
        // section's slot content and every page matches in full (#1475).
        const withFirst = await packageWith(
          sectionEnd('Section one.', LAYOUT) + paragraph('Body.'),
          ref('header', 'rIdD') + ref('header', 'rIdFirst', 'first') + LAYOUT + '<w:titlePg/>',
          [story('rIdD', 'header', 'header1.xml', 'Old default'),
            { id: 'rIdFirst', kind: 'header', target: 'header2.xml', contentXml }],
        );
        const withoutFirst = await packageWith(
          paragraph('Section one.') + paragraph('Body.'),
          ref('header', 'rIdD') + LAYOUT + '<w:titlePg/>',
          [story('rIdD', 'header', 'header1.xml', 'New default')],
        );
        const [original, revised] = kind === 'removed' ? [withFirst, withoutFirst] : [withoutFirst, withFirst];

        const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);

        expect(result.unrepresentedChanges).toBeUndefined();
        await expectFaithfulProjections(original, revised, result.document);
      });
    }
  }

  for (const [label, space] of [['no-break space', '\u00a0'], ['em space', '\u2003']] as const) {
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
    // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
    // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
    test(`a header ${label} the compared package does not track stays listed`, async () => {
      // Word drops only XML white space from an unpreserved w:t, so a leading
      // ${label} is shown text; an untracked compared package (the revised
      // document itself) must not read as reproducing the original.
      const header = (text: string): Part =>
        ({ id: 'rIdH', kind: 'header', target: 'header1.xml', contentXml: `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>` });
      const original = await DocxArchive.load(
        await packageWith(paragraph('Stable body.'), ref('header', 'rIdH') + LAYOUT, [header(`${space}Draft`)]));
      const revised = await DocxArchive.load(
        await packageWith(paragraph('Stable body.'), ref('header', 'rIdH') + LAYOUT, [header('Draft')]));
      const entry = { scope: 'header', kind: 'changed', sectionIndex: 0, role: 'default' } as const;

      const reported = await subtractRepresentedPackageChanges({
        original: { archive: original },
        revised: { archive: revised },
        compared: { archive: revised },
        changes: [entry],
        scopes: new Set(['header']),
      });

      expect(reported).toEqual([entry]);
    });
  }

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  test('the package check keeps preserved spaces removed from an Office Math run in a header', async () => {
    // Only indentation between WordprocessingML elements is dropped from the
    // story identity; preserved white space in m:t is shown text (Codex round 4).
    const mathRun = (text: string): string =>
      `<m:r><m:rPr><m:nor/></m:rPr><m:t xml:space="preserve">${text}</m:t></m:r>`;
    const header = (runs: string): Part => ({
      id: 'rIdH',
      kind: 'header',
      target: 'header1.xml',
      contentXml: `<w:p><m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math">${runs}</m:oMath></w:p>`,
    });
    const originalBuffer = await packageWith(
      paragraph('Stable body.'), ref('header', 'rIdH') + LAYOUT, [header(mathRun('A') + mathRun('          ') + mathRun('B'))]);
    const revisedBuffer = await packageWith(
      paragraph('Stable body.'), ref('header', 'rIdH') + LAYOUT, [header(mathRun('A') + mathRun('') + mathRun('B'))]);
    const entry = { scope: 'header', kind: 'changed', sectionIndex: 0, role: 'default' } as const;

    const reported = await subtractRepresentedPackageChanges({
      original: { archive: await DocxArchive.load(originalBuffer) },
      revised: { archive: await DocxArchive.load(revisedBuffer) },
      compared: { archive: await DocxArchive.load(revisedBuffer) },
      changes: [entry],
      scopes: new Set(['header']),
    });
    expect(reported).toEqual([entry]);
  });

  const FORMATTING_PARTS = [
    {
      label: 'character style definition',
      path: 'word/styles.xml', target: 'styles.xml', relationship: 'styles', contentType: 'styles+xml',
      runProperties: '<w:rStyle w:val="Logo"/>',
      part: (color: string) => `<w:styles xmlns:w="${W_NS}"><w:style w:type="character" w:styleId="Logo">` +
        `<w:name w:val="Logo"/><w:rPr><w:color w:val="${color}"/></w:rPr></w:style></w:styles>`,
    },
    {
      label: 'theme colour',
      path: 'word/theme/theme1.xml', target: 'theme/theme1.xml', relationship: 'theme', contentType: 'theme+xml',
      contentTypePrefix: 'application/vnd.openxmlformats-officedocument.',
      runProperties: '<w:color w:val="000000" w:themeColor="accent1"/>',
      part: (color: string) => '<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="T">' +
        `<a:themeElements><a:clrScheme name="C"><a:accent1><a:srgbClr val="${color}"/></a:accent1></a:clrScheme></a:themeElements></a:theme>`,
    },
    {
      label: 'theme colour, with the theme reached through a dot-relative target',
      path: 'word/theme/brand.xml', target: './theme/brand.xml', relationship: 'theme', contentType: 'theme+xml',
      contentTypePrefix: 'application/vnd.openxmlformats-officedocument.',
      runProperties: '<w:color w:val="000000" w:themeColor="accent1"/>',
      part: (color: string) => '<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="T">' +
        `<a:themeElements><a:clrScheme name="C"><a:accent1><a:srgbClr val="${color}"/></a:accent1></a:clrScheme></a:themeElements></a:theme>`,
    },
    {
      label: 'font table entry',
      path: 'word/fontTable.xml', target: 'fontTable.xml', relationship: 'fontTable', contentType: 'fontTable+xml',
      runProperties: '<w:rFonts w:ascii="Brand" w:hAnsi="Brand"/>',
      part: (color: string) => `<w:fonts xmlns:w="${W_NS}"><w:font w:name="Brand">` +
        `<w:altName w:val="${color === '000000' ? 'Arial' : 'Courier New'}"/></w:font></w:fonts>`,
    },
  ] as const;
  for (const formatting of FORMATTING_PARTS) {
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
    // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
    // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
    test(`a header whose ${formatting.label} changes stays listed when only its reference allocation differs`, async () => {
      // The header part is the same on both sides, but a definition it
      // depends on changes in a part the redline does not track. Story
      // identity includes those parts (Codex rounds 5 and 6).
      const withPart = async (buffer: Buffer, color: string): Promise<Buffer> => {
        const archive = await DocxArchive.load(buffer);
        archive.setFile(formatting.path,
          `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>${formatting.part(color)}`);
        const rels = (await archive.getFile('word/_rels/document.xml.rels'))!;
        archive.setFile('word/_rels/document.xml.rels', rels.replace('</Relationships>',
          `<Relationship Id="rIdFormatting" Type="${R_NS}/${formatting.relationship}" Target="${formatting.target}"/></Relationships>`));
        const contentTypes = (await archive.getFile('[Content_Types].xml'))!;
        if (!contentTypes.includes(`/${formatting.path}`)) {
          const prefix = 'contentTypePrefix' in formatting
            ? formatting.contentTypePrefix
            : 'application/vnd.openxmlformats-officedocument.wordprocessingml.';
          archive.setFile('[Content_Types].xml', contentTypes.replace('</Types>',
            `<Override PartName="/${formatting.path}" ContentType="${prefix}${formatting.contentType}"/></Types>`));
        }
        return archive.save();
      };
      const header: Part = {
        id: 'rIdH', kind: 'header', target: 'header1.xml',
        contentXml: `<w:p><w:r><w:rPr>${formatting.runProperties}</w:rPr><w:t>Logo</w:t></w:r></w:p>`,
      };
      const body = sectionEnd('Section one.', ref('header', 'rIdH') + LAYOUT) + paragraph('Section two.');
      const original = await withPart(await packageWith(body, LAYOUT, [header]), '000000');
      const revised = await withPart(await packageWith(body, ref('header', 'rIdH') + LAYOUT, [header]), 'FF0000');

      const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);

      expect(result.unrepresentedChanges).toEqual(expect.arrayContaining([
        { scope: 'header', kind: 'added', sectionIndex: 1, role: 'default' },
      ]));
    });
  }

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  test('a header whose default tab stop changes in settings stays listed when only its reference allocation differs', async () => {
    // w:defaultTabStop sets where an automatic tab lands; settings.xml has no
    // revision markup, so the compared package keeps the revised value
    // (Codex round 7).
    const header: Part = {
      id: 'rIdH', kind: 'header', target: 'header1.xml',
      contentXml: '<w:p><w:r><w:t>A</w:t></w:r><w:r><w:tab/></w:r><w:r><w:t>B</w:t></w:r></w:p>',
    };
    const body = sectionEnd('Section one.', ref('header', 'rIdH') + LAYOUT) + paragraph('Section two.');
    const original = await packageWith(body, LAYOUT, [header], '<w:defaultTabStop w:val="720"/>');
    const revised = await packageWith(body, ref('header', 'rIdH') + LAYOUT, [header], '<w:defaultTabStop w:val="2880"/>');

    const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);

    expect(result.unrepresentedChanges).toEqual(expect.arrayContaining([
      { scope: 'header', kind: 'added', sectionIndex: 1, role: 'default' },
    ]));
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  test('a header whose theme changes only by which theme part the document relationship names stays listed', async () => {
    // Both packages hold the same two theme parts; only the relationship
    // target moves from black to red (Codex round 8).
    const theme = (color: string): string =>
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="T">' +
      `<a:themeElements><a:clrScheme name="C"><a:accent1><a:srgbClr val="${color}"/></a:accent1></a:clrScheme></a:themeElements></a:theme>`;
    const withThemes = async (buffer: Buffer, selected: string): Promise<Buffer> => {
      const archive = await DocxArchive.load(buffer);
      archive.setFile('word/theme/black.xml', theme('000000'));
      archive.setFile('word/theme/red.xml', theme('FF0000'));
      const rels = (await archive.getFile('word/_rels/document.xml.rels'))!;
      archive.setFile('word/_rels/document.xml.rels', rels.replace('</Relationships>',
        `<Relationship Id="rIdTheme" Type="${R_NS}/theme" Target="theme/${selected}.xml"/></Relationships>`));
      const contentTypes = (await archive.getFile('[Content_Types].xml'))!;
      archive.setFile('[Content_Types].xml', contentTypes.replace('</Types>',
        ['black', 'red'].map((name) =>
          `<Override PartName="/word/theme/${name}.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>`).join('') +
        '</Types>'));
      return archive.save();
    };
    const header: Part = {
      id: 'rIdH', kind: 'header', target: 'header1.xml',
      contentXml: '<w:p><w:r><w:rPr><w:color w:val="000000" w:themeColor="accent1"/></w:rPr><w:t>Logo</w:t></w:r></w:p>',
    };
    const body = sectionEnd('Section one.', ref('header', 'rIdH') + LAYOUT) + paragraph('Section two.');
    const original = await withThemes(await packageWith(body, LAYOUT, [header]), 'black');
    const revised = await withThemes(await packageWith(body, ref('header', 'rIdH') + LAYOUT, [header]), 'red');

    const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);

    expect(result.unrepresentedChanges).toEqual(expect.arrayContaining([
      { scope: 'header', kind: 'added', sectionIndex: 1, role: 'default' },
    ]));
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  test('w:evenAndOddHeaders turned on in a settings part with a non-default name is reported against that part', async () => {
    // The page check reads the settings part the document relationship
    // names, not a fixed word/settings.xml (Codex round 8); the switch change
    // is reported against that part (#1665).
    const moveSettings = async (buffer: Buffer): Promise<Buffer> => {
      const archive = await DocxArchive.load(buffer);
      archive.setFile('word/brand-settings.xml', (await archive.getFile('word/settings.xml'))!);
      // A stale word/settings.xml stays behind, the same on both sides.
      archive.setFile('word/settings.xml',
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:settings xmlns:w="${W_NS}"/>`);
      const rels = (await archive.getFile('word/_rels/document.xml.rels'))!;
      archive.setFile('word/_rels/document.xml.rels', rels.replace('Target="settings.xml"', 'Target="brand-settings.xml"'));
      const contentTypes = (await archive.getFile('[Content_Types].xml'))!;
      archive.setFile('[Content_Types].xml', contentTypes.replace('</Types>',
        '<Override PartName="/word/brand-settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/></Types>'));
      return archive.save();
    };
    const parts = [
      story('rIdH', 'header', 'header1.xml', 'Header'),
      story('rIdE', 'header', 'header2.xml', 'Even header'),
    ];
    const body = sectionEnd('Section one.', ref('header', 'rIdH') + ref('header', 'rIdE', 'even') + LAYOUT) + paragraph('Section two.');
    const original = await moveSettings(await packageWith(body, LAYOUT, parts));
    const revised = await moveSettings(await packageWith(body, ref('header', 'rIdH') + LAYOUT, parts, '<w:evenAndOddHeaders/>'));

    const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);

    expect(result.unrepresentedChanges).toEqual([{
      scope: 'settings',
      kind: 'added',
      sectionIndex: 0,
      setting: { name: 'w:evenAndOddHeaders', partPath: 'word/brand-settings.xml', projection: 'reject' },
    }]);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  test('a header DOCPROPERTY field whose custom property changes stays listed when only its reference allocation differs', async () => {
    // docProps/custom.xml has no revision markup; the compared package keeps
    // the revised property value the field shows once updated (Codex round 9).
    const withProperty = async (buffer: Buffer, value: string): Promise<Buffer> => {
      const archive = await DocxArchive.load(buffer);
      archive.setFile('docProps/custom.xml',
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties" ' +
        'xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">' +
        `<property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="2" name="Brand"><vt:lpwstr>${value}</vt:lpwstr></property></Properties>`);
      const rootRels = await archive.getFile('_rels/.rels');
      if (rootRels && !rootRels.includes('custom-properties')) {
        archive.setFile('_rels/.rels', rootRels.replace('</Relationships>',
          `<Relationship Id="rIdCustom" Type="${R_NS}/custom-properties" Target="docProps/custom.xml"/></Relationships>`));
      }
      const contentTypes = (await archive.getFile('[Content_Types].xml'))!;
      if (!contentTypes.includes('/docProps/custom.xml')) {
        archive.setFile('[Content_Types].xml', contentTypes.replace('</Types>',
          '<Override PartName="/docProps/custom.xml" ContentType="application/vnd.openxmlformats-officedocument.custom-properties+xml"/></Types>'));
      }
      return archive.save();
    };
    const header: Part = {
      id: 'rIdH', kind: 'header', target: 'header1.xml',
      contentXml: '<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> DOCPROPERTY Brand </w:instrText></w:r>' +
        '<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>Original brand</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>',
    };
    const body = sectionEnd('Section one.', ref('header', 'rIdH') + LAYOUT) + paragraph('Section two.');
    const original = await withProperty(await packageWith(body, LAYOUT, [header]), 'Original brand');
    const revised = await withProperty(await packageWith(body, ref('header', 'rIdH') + LAYOUT, [header]), 'Revised brand');

    const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);

    expect(result.unrepresentedChanges).toEqual(expect.arrayContaining([
      { scope: 'header', kind: 'added', sectionIndex: 1, role: 'default' },
    ]));
  });

  for (const [label, instruction] of [
    ['', '<w:r><w:instrText xml:space="preserve"> LASTSAVEDBY </w:instrText></w:r>'],
    [' split over two runs', '<w:r><w:instrText xml:space="preserve"> LAST</w:instrText></w:r><w:r><w:instrText xml:space="preserve">SAVEDBY </w:instrText></w:r>'],
  ] as const) {
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  test(`a header LASTSAVEDBY field${label} whose last-saved-by property changes stays listed when only its reference allocation differs`, async () => {
    // cp:lastModifiedBy is rewritten on every save and left out of the
    // environment digest, but not while a header field can show it
    // (Codex round 10).
    const withLastSavedBy = async (buffer: Buffer, name: string): Promise<Buffer> => {
      const archive = await DocxArchive.load(buffer);
      archive.setFile('docProps/core.xml',
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" ' +
        `xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Agreement</dc:title><cp:lastModifiedBy>${name}</cp:lastModifiedBy></cp:coreProperties>`);
      return archive.save();
    };
    const header: Part = {
      id: 'rIdH', kind: 'header', target: 'header1.xml',
      contentXml: `<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r>${instruction}` +
        '<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>Alice</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>',
    };
    const body = sectionEnd('Section one.', ref('header', 'rIdH') + LAYOUT) + paragraph('Section two.');
    const original = await withLastSavedBy(await packageWith(body, LAYOUT, [header]), 'Alice');
    const revised = await withLastSavedBy(await packageWith(body, ref('header', 'rIdH') + LAYOUT, [header]), 'Bob');

    const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);

    expect(result.unrepresentedChanges).toEqual(expect.arrayContaining([
      { scope: 'header', kind: 'added', sectionIndex: 1, role: 'default' },
    ]));
  });
  }

  const boundHeader = (xpath: string, prefixMappings: string, shown: string): Part => ({
    id: 'rIdH', kind: 'header', target: 'header1.xml',
    contentXml: `<w:sdt><w:sdtPr><w:dataBinding w:prefixMappings="${prefixMappings}" w:xpath="${xpath}"/><w:text/></w:sdtPr>` +
      `<w:sdtContent><w:p><w:r><w:t>${shown}</w:t></w:r></w:p></w:sdtContent></w:sdt>`,
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  test('a header content control bound to the last-saved-by property stays listed when that property changes and only its reference allocation differs', async () => {
    // A data-bound control shows a document property without any field, so
    // cp:lastModifiedBy stays in the environment digest (Codex round 12).
    const withLastSavedBy = async (buffer: Buffer, name: string): Promise<Buffer> => {
      const archive = await DocxArchive.load(buffer);
      archive.setFile('docProps/core.xml',
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties">' +
        `<cp:lastModifiedBy>${name}</cp:lastModifiedBy></cp:coreProperties>`);
      return archive.save();
    };
    const header = boundHeader('/cp:coreProperties[1]/cp:lastModifiedBy[1]',
      "xmlns:cp='http://schemas.openxmlformats.org/package/2006/metadata/core-properties'", 'Alice');
    const body = sectionEnd('Section one.', ref('header', 'rIdH') + LAYOUT) + paragraph('Section two.');
    const original = await withLastSavedBy(await packageWith(body, LAYOUT, [header]), 'Alice');
    const revised = await withLastSavedBy(await packageWith(body, ref('header', 'rIdH') + LAYOUT, [header]), 'Bob');

    const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);

    expect(result.unrepresentedChanges).toEqual(expect.arrayContaining([
      { scope: 'header', kind: 'added', sectionIndex: 1, role: 'default' },
    ]));
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  test('a header content control bound to a custom XML attribute named rsid stays listed when that attribute changes and only its reference allocation differs', async () => {
    // Only WordprocessingML editing-session ids are left out of the
    // environment; a custom XML attribute that happens to be named rsid is
    // data a bound control shows (Codex round 12).
    const withBrand = async (buffer: Buffer, value: string): Promise<Buffer> => {
      const archive = await DocxArchive.load(buffer);
      archive.setFile('customXml/item1.xml', `<b:brand xmlns:b="urn:review:brand" rsid="${value}"/>`);
      return archive.save();
    };
    const header = boundHeader('/b:brand[1]/@rsid', "xmlns:b='urn:review:brand'", 'Alice');
    const body = sectionEnd('Section one.', ref('header', 'rIdH') + LAYOUT) + paragraph('Section two.');
    const original = await withBrand(await packageWith(body, LAYOUT, [header]), 'Alice');
    const revised = await withBrand(await packageWith(body, ref('header', 'rIdH') + LAYOUT, [header]), 'Bob');

    const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);

    expect(result.unrepresentedChanges).toEqual(expect.arrayContaining([
      { scope: 'header', kind: 'added', sectionIndex: 1, role: 'default' },
    ]));
  });

  for (const [label, xpath, prefixMappings, store] of [
    ['a comment', "/b:brand[1]/b:value[comment()='selected']", "xmlns:b='urn:review:brand'",
      (selected: 'Alice' | 'Bob'): string => `<b:brand xmlns:b="urn:review:brand">${(['Alice', 'Bob'] as const)
        .map((name) => `<b:value>${name === selected ? '<!--selected-->' : ''}${name}</b:value>`).join('')}</b:brand>`],
    ['an element prefix', "/b:brand[1]/*[name()='a:value']", "xmlns:b='urn:review:brand'",
      (selected: 'Alice' | 'Bob'): string => `<b:brand xmlns:b="urn:review:brand" xmlns:a="urn:review:brand">${(['Alice', 'Bob'] as const)
        .map((name) => (name === selected ? `<a:value>${name}</a:value>` : `<b:value>${name}</b:value>`)).join('')}</b:brand>`],
  ] as const) {
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
    // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
    // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
    test(`a header content control whose XPath selects custom XML by ${label} stays listed when the selection moves and only its reference allocation differs`, async () => {
      // A binding's XPath can observe what a canonical form drops, so custom
      // XML is compared by its stored bytes (Codex round 18).
      const withStore = async (buffer: Buffer, selected: 'Alice' | 'Bob'): Promise<Buffer> => {
        const archive = await DocxArchive.load(buffer);
        archive.setFile('customXml/item1.xml', store(selected));
        return archive.save();
      };
      const header = boundHeader(xpath, prefixMappings, 'Alice');
      const body = sectionEnd('Section one.', ref('header', 'rIdH') + LAYOUT) + paragraph('Section two.');
      const original = await withStore(await packageWith(body, LAYOUT, [header]), 'Alice');
      const revised = await withStore(await packageWith(body, ref('header', 'rIdH') + LAYOUT, [header]), 'Bob');

      const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);

      expect(result.unrepresentedChanges).toEqual(expect.arrayContaining([
        { scope: 'header', kind: 'added', sectionIndex: 1, role: 'default' },
      ]));
    });
  }

  for (const extensionType of ['https://example.org/review/webSettings', 'https://example.org/review/styles']) {
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
    // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
    // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
    test(`a custom XML store also named by the extension relationship ${extensionType} keeps its stored bytes when a bound comment-selected value moves`, async () => {
      // Roles are matched by exact relationship type, and a part is
      // normalized only when every relationship naming it has a normalizing
      // role (Codex round 19).
      const withStore = async (buffer: Buffer, selected: 'Alice' | 'Bob'): Promise<Buffer> => {
        const archive = await DocxArchive.load(buffer);
        archive.setFile('customXml/item1.xml', `<b:brand xmlns:b="urn:review:brand">${(['Alice', 'Bob'] as const)
          .map((name) => `<b:value>${name === selected ? '<!--selected-->' : ''}${name}</b:value>`).join('')}</b:brand>`);
        const rels = (await archive.getFile('word/_rels/document.xml.rels'))!;
        archive.setFile('word/_rels/document.xml.rels', rels.replace('</Relationships>',
          `<Relationship Id="rIdData" Type="${R_NS}/customXml" Target="../customXml/item1.xml"/>` +
          `<Relationship Id="rIdExtension" Type="${extensionType}" Target="../customXml/item1.xml"/></Relationships>`));
        return archive.save();
      };
      const header = boundHeader("/b:brand[1]/b:value[comment()='selected']", "xmlns:b='urn:review:brand'", 'Alice');
      const body = sectionEnd('Section one.', ref('header', 'rIdH') + LAYOUT) + paragraph('Section two.');
      const original = await withStore(await packageWith(body, LAYOUT, [header]), 'Alice');
      const revised = await withStore(await packageWith(body, ref('header', 'rIdH') + LAYOUT, [header]), 'Bob');

      const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);

      expect(result.unrepresentedChanges).toEqual(expect.arrayContaining([
        { scope: 'header', kind: 'added', sectionIndex: 1, role: 'default' },
      ]));
    });
  }

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  test('a header content control bound to a w:ins element inside custom XML stays listed when its value changes and only its reference allocation differs', async () => {
    // Accept/Reject All resolves revisions only in the parts that hold them;
    // a w:ins element inside a custom XML store is data (Codex round 17).
    const withData = async (buffer: Buffer, value: string): Promise<Buffer> => {
      const archive = await DocxArchive.load(buffer);
      archive.setFile('customXml/item1.xml',
        `<b:brand xmlns:b="urn:review:brand" xmlns:w="${W_NS}"><w:ins w:id="1" w:author="Data" brand="${value}"/></b:brand>`);
      return archive.save();
    };
    const header = boundHeader('/b:brand[1]/w:ins[1]/@brand', `xmlns:b='urn:review:brand' xmlns:w='${W_NS}'`, 'Alice');
    const body = sectionEnd('Section one.', ref('header', 'rIdH') + LAYOUT) + paragraph('Section two.');
    const original = await withData(await packageWith(body, LAYOUT, [header]), 'Alice');
    const revised = await withData(await packageWith(body, ref('header', 'rIdH') + LAYOUT, [header]), 'Bob');

    const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);

    expect(result.unrepresentedChanges).toEqual(expect.arrayContaining([
      { scope: 'header', kind: 'added', sectionIndex: 1, role: 'default' },
    ]));
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  test('a header content control bound to a w:zoom element inside custom XML stays listed when its value changes and only its reference allocation differs', async () => {
    // View state is left out only of the settings part; the same element
    // inside a custom XML store is data a bound control shows (Codex round 13).
    const withZoom = async (buffer: Buffer, percent: string): Promise<Buffer> => {
      const archive = await DocxArchive.load(buffer);
      archive.setFile('customXml/item1.xml', `<b:brand xmlns:b="urn:review:brand" xmlns:w="${W_NS}"><w:zoom w:percent="${percent}"/></b:brand>`);
      return archive.save();
    };
    const header = boundHeader('/b:brand[1]/w:zoom[1]/@w:percent', `xmlns:b='urn:review:brand' xmlns:w='${W_NS}'`, '100');
    const body = sectionEnd('Section one.', ref('header', 'rIdH') + LAYOUT) + paragraph('Section two.');
    const original = await withZoom(await packageWith(body, LAYOUT, [header]), '100');
    const revised = await withZoom(await packageWith(body, ref('header', 'rIdH') + LAYOUT, [header]), '200');

    const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);

    expect(result.unrepresentedChanges).toEqual(expect.arrayContaining([
      { scope: 'header', kind: 'added', sectionIndex: 1, role: 'default' },
    ]));
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  test('a custom XML store at word/comments.xml bound to a header control stays listed when it changes and only its reference allocation differs', async () => {
    // A part is left out as comments only when a comments relationship names
    // it; here a customXml relationship does (Codex round 13).
    const withStore = async (buffer: Buffer, value: string): Promise<Buffer> => {
      const archive = await DocxArchive.load(buffer);
      archive.setFile('word/comments.xml', `<b:brand xmlns:b="urn:review:brand" brand="${value}"/>`);
      const rels = (await archive.getFile('word/_rels/document.xml.rels'))!;
      archive.setFile('word/_rels/document.xml.rels', rels.replace('</Relationships>',
        `<Relationship Id="rIdData" Type="${R_NS}/customXml" Target="comments.xml"/></Relationships>`));
      return archive.save();
    };
    const header = boundHeader('/b:brand[1]/@brand', "xmlns:b='urn:review:brand'", 'Alice');
    const body = sectionEnd('Section one.', ref('header', 'rIdH') + LAYOUT) + paragraph('Section two.');
    const original = await withStore(await packageWith(body, LAYOUT, [header]), 'Alice');
    const revised = await withStore(await packageWith(body, ref('header', 'rIdH') + LAYOUT, [header]), 'Bob');

    const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);

    expect(result.unrepresentedChanges).toEqual(expect.arrayContaining([
      { scope: 'header', kind: 'added', sectionIndex: 1, role: 'default' },
    ]));
  });

  for (const [label, instruction] of [
    ['REF', ' REF Brand '],
    ['bare bookmark', ' Brand '],
  ] as const) {
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
    // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
    // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
    test(`a header ${label} field whose bookmark moves without a tracked change stays listed when only its reference allocation differs`, async () => {
      // The field shows text from the body, where a bookmark move is not a
      // revision; a header field that reads another story keeps every
      // header/footer entry listed (Codex round 14).
      const brandBody = (bookmarked: 'Alice' | 'Bob'): string => {
        const mark = (text: string): string => (text === bookmarked
          ? `<w:bookmarkStart w:id="7" w:name="Brand"/><w:r><w:t>${text}</w:t></w:r><w:bookmarkEnd w:id="7"/>`
          : `<w:r><w:t>${text}</w:t></w:r>`);
        return `<w:p>${mark('Alice')}<w:r><w:t xml:space="preserve"> </w:t></w:r>${mark('Bob')}</w:p>`;
      };
      const header: Part = {
        id: 'rIdH', kind: 'header', target: 'header1.xml',
        contentXml: `<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve">${instruction}</w:instrText></w:r>` +
          '<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>Alice</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>',
      };
      const body = (bookmarked: 'Alice' | 'Bob'): string =>
        brandBody(bookmarked) + sectionEnd('Section one.', ref('header', 'rIdH') + LAYOUT) + paragraph('Section two.');
      const original = await packageWith(body('Alice'), LAYOUT, [header]);
      const revised = await packageWith(body('Bob'), ref('header', 'rIdH') + LAYOUT, [header]);

      const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);

      expect(result.unrepresentedChanges).toEqual(expect.arrayContaining([
        { scope: 'header', kind: 'added', sectionIndex: 1, role: 'default' },
      ]));
    });
  }

  const withRootRelationship = async (archive: DocxArchive, id: string, type: string, target: string, contentType: string): Promise<void> => {
    const rootRels = (await archive.getFile('_rels/.rels'))!;
    if (!rootRels.includes(`Target="${target}"`)) {
      archive.setFile('_rels/.rels', rootRels.replace('</Relationships>', `<Relationship Id="${id}" Type="${type}" Target="${target}"/></Relationships>`));
    }
    const contentTypes = (await archive.getFile('[Content_Types].xml'))!;
    if (!contentTypes.includes(`PartName="/${target}"`)) {
      archive.setFile('[Content_Types].xml', contentTypes.replace('</Types>', `<Override PartName="/${target}" ContentType="${contentType}"/></Types>`));
    }
  };

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  test('a last-saved-by property no header/footer shows does not keep an allocation-only header entry listed', async () => {
    // cp:lastModifiedBy is rewritten on every save; with no field or binding
    // that shows it, the core properties part the package root names is
    // compared without it.
    const withLastSavedBy = async (buffer: Buffer, name: string): Promise<Buffer> => {
      const archive = await DocxArchive.load(buffer);
      archive.setFile('docProps/core.xml',
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties">' +
        `<cp:lastModifiedBy>${name}</cp:lastModifiedBy></cp:coreProperties>`);
      await withRootRelationship(archive, 'rIdCore', 'http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties',
        'docProps/core.xml', 'application/vnd.openxmlformats-package.core-properties+xml');
      return archive.save();
    };
    const header = story('rIdH', 'header', 'header1.xml', 'Plain header');
    const body = sectionEnd('Section one.', ref('header', 'rIdH') + LAYOUT) + paragraph('Section two.');
    const original = await withLastSavedBy(await packageWith(body, LAYOUT, [header]), 'Alice');
    const revised = await withLastSavedBy(await packageWith(body, ref('header', 'rIdH') + LAYOUT, [header]), 'Bob');

    const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);

    expect((result.unrepresentedChanges ?? []).filter((change) => change.scope === 'header')).toEqual([]);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  test('a header DOCPROPERTY field whose custom property is linked to a moved bookmark stays listed when only its reference allocation differs', async () => {
    // A linked custom property (linkTarget) shows the bookmarked text of
    // another story (Codex round 15).
    const withLinkedProperty = async (buffer: Buffer): Promise<Buffer> => {
      const archive = await DocxArchive.load(buffer);
      archive.setFile('docProps/custom.xml',
        '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties" xmlns:vt="http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes">' +
        '<property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="2" name="Brand" linkTarget="Brand"><vt:lpwstr>Alice</vt:lpwstr></property></Properties>');
      await withRootRelationship(archive, 'rIdCustom', `${R_NS}/custom-properties`,
        'docProps/custom.xml', 'application/vnd.openxmlformats-officedocument.custom-properties+xml');
      return archive.save();
    };
    const mark = (bookmarked: 'Alice' | 'Bob', text: 'Alice' | 'Bob'): string => (text === bookmarked
      ? `<w:bookmarkStart w:id="7" w:name="Brand"/><w:r><w:t>${text}</w:t></w:r><w:bookmarkEnd w:id="7"/>`
      : `<w:r><w:t>${text}</w:t></w:r>`);
    const header: Part = {
      id: 'rIdH', kind: 'header', target: 'header1.xml',
      contentXml: '<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> DOCPROPERTY Brand </w:instrText></w:r>' +
        '<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>Alice</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>',
    };
    const body = (bookmarked: 'Alice' | 'Bob'): string =>
      `<w:p>${mark(bookmarked, 'Alice')}<w:r><w:t xml:space="preserve"> </w:t></w:r>${mark(bookmarked, 'Bob')}</w:p>` +
      sectionEnd('Section one.', ref('header', 'rIdH') + LAYOUT) + paragraph('Section two.');
    const original = await withLinkedProperty(await packageWith(body('Alice'), LAYOUT, [header]));
    const revised = await withLinkedProperty(await packageWith(body('Bob'), ref('header', 'rIdH') + LAYOUT, [header]));

    const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);

    expect(result.unrepresentedChanges).toEqual(expect.arrayContaining([
      { scope: 'header', kind: 'added', sectionIndex: 1, role: 'default' },
    ]));
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  test('a header mc:Choice whose required prefix is rebound stays listed when only its reference allocation differs', async () => {
    // Requires names a namespace by prefix; rebinding the prefix changes
    // which branch Word shows without changing any other character (Codex
    // round 15).
    const withRequiredNamespace = async (buffer: Buffer, uri: string): Promise<Buffer> => {
      const archive = await DocxArchive.load(buffer);
      const xml = (await archive.getFile('word/header1.xml'))!;
      archive.setFile('word/header1.xml', xml.replace('<w:hdr ', `<w:hdr xmlns:req="${uri}" `));
      return archive.save();
    };
    const header: Part = {
      id: 'rIdH', kind: 'header', target: 'header1.xml',
      contentXml: '<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006">' +
        '<mc:Choice Requires="req"><w:p><w:r><w:t>Alice</w:t></w:r></w:p></mc:Choice>' +
        '<mc:Fallback><w:p><w:r><w:t>Bob</w:t></w:r></w:p></mc:Fallback></mc:AlternateContent>',
    };
    const body = sectionEnd('Section one.', ref('header', 'rIdH') + LAYOUT) + paragraph('Section two.');
    const original = await withRequiredNamespace(await packageWith(body, LAYOUT, [header]), 'http://schemas.microsoft.com/office/word/2010/wordml');
    const revised = await withRequiredNamespace(await packageWith(body, ref('header', 'rIdH') + LAYOUT, [header]), 'urn:review:unsupported');

    const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);

    expect(result.unrepresentedChanges).toEqual(expect.arrayContaining([
      { scope: 'header', kind: 'added', sectionIndex: 1, role: 'default' },
    ]));
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  test('a section whose mc:ProcessContent on the document element is removed stays listed beside a tracked page-size change', async () => {
    // ProcessContent declared on w:document decides whether the section's
    // wrapped w:pgMar applies; the w:sectPrChange snapshot cannot restore an
    // ancestor's attribute (Codex round 20).
    const build = async (width: number, processContent: boolean): Promise<Buffer> => {
      const wrapped = '<x:wrapper><w:pgMar w:top="5000" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/></x:wrapper>';
      const archive = await DocxArchive.load(await packageWith(
        sectionEnd('One', `<w:pgSz w:w="${width}" w:h="15840"/>${wrapped}`) + paragraph('Two'), LAYOUT, []));
      const documentXml = (await archive.getDocumentXml())
        .replace('<w:document ', `<w:document xmlns:x="urn:review:ignored" ${processContent ? 'mc:ProcessContent="x:wrapper" ' : ''}`)
        .replace('mc:Ignorable="w14"', 'mc:Ignorable="w14 x"');
      expect(documentXml).toContain('mc:Ignorable="w14 x"');
      archive.setDocumentXml(documentXml);
      return archive.save();
    };
    const original = await build(12240, true);
    const revised = await build(11906, false);

    const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);

    expect(result.unrepresentedChanges).toEqual(expect.arrayContaining([{ scope: 'section', kind: 'changed', sectionIndex: 0 }]));
  });

  // INFO and DOCPROPERTY aliases of the same values are classified by their
  // argument (Codex round 22).
  for (const keyword of ['NUMPAGES', 'SECTIONPAGES', 'NUMWORDS', 'INFO FILESIZE', 'INFO NUMPAGES', 'DOCPROPERTY Bytes', 'DOCPROPERTY Pages']) {
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
    // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
    // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
    test(`a header ${keyword} field does not keep an allocation-only header entry listed when the stories it reads match`, async () => {
      // A page total, statistic or file property is what the reader computes
      // from the other stories, not header content. Reject All and Accept All
      // reproduce the main and note stories, so the entry is represented
      // (#1499; this pinned the opposite after Codex round 21).
      const header: Part = {
        id: 'rIdH', kind: 'header', target: 'header1.xml',
        contentXml: `<w:p><w:r><w:t xml:space="preserve">of </w:t></w:r><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> ${keyword} </w:instrText></w:r>` +
          '<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>2</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>',
      };
      const body = sectionEnd('Section one.', ref('header', 'rIdH') + LAYOUT) + paragraph('Section two.');
      const original = await packageWith(body, LAYOUT, [header]);
      const revised = await packageWith(body, ref('header', 'rIdH') + LAYOUT, [header]);

      const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);

      expect(result.unrepresentedChanges).toBeUndefined();
    });
  }

  for (const [label, nested, stem, suffix] of [
    ['complex', 'complex', 'B', 'ytes'],
    ['complex', 'complex', 'P', 'ages'],
    ['simple', 'simple', 'B', 'ytes'],
    ['simple', 'simple', 'P', 'ages'],
  ] as const) {
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
    // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
    // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
    test(`a header DOCPROPERTY field whose property name ${stem}${suffix} comes from a nested ${label} field does not keep an allocation-only header entry listed when the stories it reads match`, async () => {
      // DOCPROPERTY "B{ DOCVARIABLE Suffix }" names Bytes once the nested
      // field is evaluated. A nested field is read as one that may show
      // another story (Codex rounds 23 and 24), so the entry is dropped only
      // because Reject All and Accept All reproduce those stories (#1499).
      const instr = (text: string): string => `<w:r><w:instrText xml:space="preserve">${text}</w:instrText></w:r>`;
      const char = (type: string): string => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`;
      const inner = nested === 'complex'
        ? `${char('begin')}${instr(' DOCVARIABLE Suffix ')}${char('separate')}<w:r><w:t>${suffix}</w:t></w:r>${char('end')}`
        : `<w:fldSimple w:instr=" DOCVARIABLE Suffix "><w:r><w:t>${suffix}</w:t></w:r></w:fldSimple>`;
      const header: Part = {
        id: 'rIdH', kind: 'header', target: 'header1.xml',
        contentXml: `<w:p>${char('begin')}${instr(` DOCPROPERTY "${stem}`)}${inner}${instr('" ')}${char('separate')}` +
          `<w:r><w:t>2048</w:t></w:r>${char('end')}</w:p>`,
      };
      const body = sectionEnd('Section one.', ref('header', 'rIdH') + LAYOUT) + paragraph('Section two.');
      const original = await packageWith(body, LAYOUT, [header]);
      const revised = await packageWith(body, ref('header', 'rIdH') + LAYOUT, [header]);

      const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);

      expect(result.unrepresentedChanges).toBeUndefined();
    });
  }

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  test('a header altChunk whose target content type changes stays listed when only its reference allocation differs', async () => {
    // The content-type index is not compared as a part, but each part's
    // resolved content type is: it decides whether Word imports the chunk as
    // HTML or as plain text (Codex round 25).
    const withChunk = async (buffer: Buffer, contentType: string): Promise<Buffer> => {
      const archive = await DocxArchive.load(buffer);
      const headerXml = (await archive.getFile('word/header1.xml'))!;
      archive.setFile('word/header1.xml', headerXml.replace('<w:hdr ', `<w:hdr xmlns:r="${R_NS}" `));
      archive.setFile('word/chunk1.html', Buffer.from('<html><body><b>Brand</b></body></html>'));
      archive.setFile('word/_rels/header1.xml.rels',
        `<Relationships xmlns="${PKG_NS}"><Relationship Id="rIdChunk" Type="${R_NS}/aFChunk" Target="chunk1.html"/></Relationships>`);
      const contentTypes = (await archive.getFile('[Content_Types].xml'))!;
      archive.setFile('[Content_Types].xml', contentTypes.replace('</Types>',
        `<Override PartName="/word/chunk1.html" ContentType="${contentType}"/></Types>`));
      return archive.save();
    };
    const header: Part = { id: 'rIdH', kind: 'header', target: 'header1.xml', contentXml: '<w:altChunk r:id="rIdChunk"/><w:p/>' };
    const body = sectionEnd('Section one.', ref('header', 'rIdH') + LAYOUT) + paragraph('Section two.');
    const original = await withChunk(await packageWith(body, LAYOUT, [header]), 'text/html');
    const revised = await withChunk(await packageWith(body, ref('header', 'rIdH') + LAYOUT, [header]), 'text/plain');

    const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);

    expect(result.unrepresentedChanges).toEqual(expect.arrayContaining([
      { scope: 'header', kind: 'added', sectionIndex: 1, role: 'default' },
    ]));
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  test('a numbering picture bullet whose relationship target swaps stays listed when only its reference allocation differs', async () => {
    // numbering.xml names its picture by relationship id; swapping the two
    // targets in numbering.xml.rels changes the bullet without changing any
    // part's bytes (Codex round 11).
    const VML = 'urn:schemas-microsoft-com:vml';
    const withBullets = async (buffer: Buffer, first: string, second: string): Promise<Buffer> => {
      const archive = await DocxArchive.load(buffer);
      archive.setFile('word/media/red.png', Buffer.from('red'));
      archive.setFile('word/media/blue.png', Buffer.from('blue'));
      archive.setFile('word/numbering.xml',
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:numbering xmlns:w="${W_NS}" xmlns:r="${R_NS}" xmlns:v="${VML}">` +
        '<w:numPicBullet w:numPicBulletId="0"><w:pict><v:shape style="width:9pt;height:9pt"><v:imagedata r:id="rIdA"/></v:shape></w:pict></w:numPicBullet>' +
        '<w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:numFmt w:val="bullet"/><w:lvlPicBulletId w:val="0"/></w:lvl></w:abstractNum>' +
        '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>');
      archive.setFile('word/_rels/numbering.xml.rels',
        `<Relationships xmlns="${PKG_NS}"><Relationship Id="rIdA" Type="${R_NS}/image" Target="media/${first}.png"/>` +
        `<Relationship Id="rIdB" Type="${R_NS}/image" Target="media/${second}.png"/></Relationships>`);
      const rels = (await archive.getFile('word/_rels/document.xml.rels'))!;
      archive.setFile('word/_rels/document.xml.rels', rels.replace('</Relationships>',
        `<Relationship Id="rIdNumbering" Type="${R_NS}/numbering" Target="numbering.xml"/></Relationships>`));
      const contentTypes = (await archive.getFile('[Content_Types].xml'))!;
      archive.setFile('[Content_Types].xml', contentTypes.replace('</Types>',
        (contentTypes.includes('Extension="png"') ? '' : '<Default Extension="png" ContentType="image/png"/>') +
        (contentTypes.includes('/word/numbering.xml') ? '' : '<Override PartName="/word/numbering.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml"/>') +
        '</Types>'));
      return archive.save();
    };
    const header: Part = {
      id: 'rIdH', kind: 'header', target: 'header1.xml',
      contentXml: '<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>Logo</w:t></w:r></w:p>',
    };
    const body = sectionEnd('Section one.', ref('header', 'rIdH') + LAYOUT) + paragraph('Section two.');
    const original = await withBullets(await packageWith(body, LAYOUT, [header]), 'red', 'blue');
    const revised = await withBullets(await packageWith(body, ref('header', 'rIdH') + LAYOUT, [header]), 'blue', 'red');

    const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);

    expect(result.unrepresentedChanges).toEqual(expect.arrayContaining([
      { scope: 'header', kind: 'added', sectionIndex: 1, role: 'default' },
    ]));
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  test('a w:titlePg the snapshot cannot undo in Word stays listed', async () => {
    // w:sectPrChange snapshots are applied property by property by Word: a
    // snapshot without w:titlePg leaves the revised title page in place on
    // Reject All, though the appliers restore the original (#1412).
    const original = await packageWith(sectionEnd('First part.', LAYOUT) + paragraph('Second part.'), LAYOUT, []);
    const revised = await packageWith(
      sectionEnd('First part.', LAYOUT + '<w:titlePg/>') + paragraph('Second part.'),
      LAYOUT,
      [],
    );

    const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);
    const documentXml = await (await DocxArchive.load(result.document)).getDocumentXml();

    expect(documentXml).toContain('w:sectPrChange');
    expect(await sectionLayouts(result.document, rejectAllChanges)).toEqual(await sectionLayouts(original));
    expect(result.unrepresentedChanges).toEqual([{ scope: 'section', kind: 'changed', sectionIndex: 0 }]);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  test('an orientation change whose snapshot omits w:orient stays listed', async () => {
    const original = await packageWith(sectionEnd('First part.', LAYOUT) + paragraph('Second part.'), LAYOUT, []);
    const revised = await packageWith(sectionEnd('First part.', LANDSCAPE + MARGINS) + paragraph('Second part.'), LAYOUT, []);

    const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);

    expect(result.unrepresentedChanges).toEqual([{ scope: 'section', kind: 'changed', sectionIndex: 0 }]);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  test('the publication gate refuses a section divergence once the index-shifted entries are gone', async () => {
    // A represented break deletion used to leave index-shifted section
    // entries, and any one of them admitted every section-scope divergence.
    // With those entries dropped, a divergence nothing reports is refused.
    const original = await packageWith(
      sectionEnd('First part.', LAYOUT) + paragraph('Second part.'),
      LAYOUT,
      [],
    );
    const revised = await packageWith(paragraph('First part.') + paragraph('Second part.'), LAYOUT, []);

    await expect(compareDocumentsAtomizer(original, revised, {
      ...COMPARE_OPTIONS,
      taggedTreeFormattingFidelityEvaluator: (originalXml, revisedXml, candidateXml) => {
        const actual = compareSourceProjectedFormattingFidelity(originalXml, revisedXml, candidateXml);
        const divergence = {
          scope: 'section' as const,
          property: 'w:pgSz',
          kind: 'changed' as const,
          expectedValue: '<w:pgSz/>',
          actualValue: '<w:pgSz w:orient="landscape"/>',
          paragraphIndex: -1,
          textSample: '',
          sectionIndex: 0,
        };
        return {
          ...actual,
          score: 0.5,
          reject: { ...actual.reject, score: 0.5, divergences: [divergence] },
        };
      },
    })).rejects.toMatchObject({
      name: 'TaggedPublicationSafetyError',
      failedChecks: ['formattingFidelity'],
    });
  });
});

describe('header/footer fields that read other stories after a section-count change (#1499)', () => {
  const complexField = (instruction: string, result: string): string =>
    '<w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
    `<w:r><w:instrText xml:space="preserve"> ${instruction} </w:instrText></w:r>` +
    `<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>${result}</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>`;
  /** A "Page X of Y" footer row, as NVCA and Common Paper forms carry. */
  const pageOfFooter = (label: string, extra = ''): Part => ({
    id: 'rIdF', kind: 'footer', target: 'footer1.xml',
    contentXml: `<w:p><w:r><w:t xml:space="preserve">${label} Page </w:t></w:r>${complexField('PAGE', '1')}` +
      `<w:r><w:t xml:space="preserve"> of </w:t></w:r>${complexField('NUMPAGES', '2')}${extra}</w:p>`,
  });
  const oneSection = paragraph('First part.') + paragraph('Second part.');
  const twoSections = sectionEnd('First part.', ref('footer', 'rIdF') + LAYOUT) + paragraph('Second part.');

  for (const direction of ['added', 'removed'] as const) {
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
    // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
    // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
    test(`a section break ${direction} beside a NUMPAGES footer whose text is edited reports nothing`, async () => {
      const original = await packageWith(direction === 'added' ? oneSection : twoSections, ref('footer', 'rIdF') + LAYOUT,
        [pageOfFooter('Acme')]);
      const revised = await packageWith(direction === 'added' ? twoSections : oneSection, ref('footer', 'rIdF') + LAYOUT,
        [pageOfFooter('Acme Corp')]);

      const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);

      await expectFaithfulProjections(original, revised, result.document);
      expect(result.unrepresentedChanges).toBeUndefined();
    });
  }

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  test('a NUMPAGES footer whose REF reads a bookmark moved without a tracked change stays listed after a section break is added', async () => {
    // The footer reads the body, where a bookmark move is not a revision:
    // Reject All of the redline does not reproduce the original's body, so
    // the field-reading footer entries are not dropped.
    const brand = (bookmarked: 'Alice' | 'Bob'): string => {
      const mark = (text: string): string => (text === bookmarked
        ? `<w:bookmarkStart w:id="7" w:name="Brand"/><w:r><w:t>${text}</w:t></w:r><w:bookmarkEnd w:id="7"/>`
        : `<w:r><w:t>${text}</w:t></w:r>`);
      return `<w:p>${mark('Alice')}<w:r><w:t xml:space="preserve"> </w:t></w:r>${mark('Bob')}</w:p>`;
    };
    const footer = pageOfFooter('Acme', `<w:r><w:t xml:space="preserve"> </w:t></w:r>${complexField('REF Brand', 'Alice')}`);
    const original = await packageWith(brand('Alice') + oneSection, ref('footer', 'rIdF') + LAYOUT, [footer]);
    const revised = await packageWith(brand('Bob') + twoSections, ref('footer', 'rIdF') + LAYOUT, [footer]);

    const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);

    expect(result.unrepresentedChanges).toEqual(expect.arrayContaining([
      expect.objectContaining({ scope: 'footer', sectionIndex: 1 }),
    ]));
  });

  const NUMPAGES_FOOTER: Part = {
    id: 'rIdF', kind: 'footer', target: 'footer1.xml',
    contentXml: '<w:p><w:fldSimple w:instr=" NUMPAGES "><w:r><w:t>2</w:t></w:r></w:fldSimple></w:p>',
  };
  const noteReference = (id: number): string => `<w:r><w:footnoteReference w:id="${id}"/></w:r>`;
  async function withFootnotes(body: string, notesXml: string): Promise<Buffer> {
    const archive = await DocxArchive.load(await packageWith(body, ref('footer', 'rIdF') + LAYOUT, [NUMPAGES_FOOTER]));
    archive.setFile('word/footnotes.xml', `<w:footnotes xmlns:w="${W_NS}">${notesXml}</w:footnotes>`);
    archive.setFile('word/_rels/document.xml.rels', (await archive.getFile('word/_rels/document.xml.rels'))!
      .replace('</Relationships>', `<Relationship Id="rIdNotes" Type="${R_NS}/footnotes" Target="footnotes.xml"/></Relationships>`));
    archive.setFile('[Content_Types].xml', (await archive.getFile('[Content_Types].xml'))!.replace('</Types>',
      '<Override PartName="/word/footnotes.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml"/></Types>'));
    return archive.save();
  }
  const breakBody = (added: boolean, secondNote: boolean): string =>
    `<w:p><w:r><w:t>First.</w:t></w:r>${noteReference(1)}</w:p>` +
    (added ? sectionEnd('Break.', ref('footer', 'rIdF') + LAYOUT) : paragraph('Break.')) +
    `<w:p><w:r><w:t>Second.</w:t></w:r>${secondNote ? noteReference(2) : ''}</w:p>`;
  const note = (id: number, text: string): string => `<w:footnote w:id="${id}">${paragraph(text)}</w:footnote>`;

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  test('a tracked footnote added beside a section break and a NUMPAGES footer reports nothing', async () => {
    // Reject All leaves the added note definition behind with no reference
    // reaching it; a reader does not lay it out.
    const original = await withFootnotes(breakBody(false, false), note(1, 'First note.'));
    const revised = await withFootnotes(breakBody(true, true), note(1, 'First note.') + note(2, 'Second note.'));

    const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);

    expect(result.unrepresentedChanges).toBeUndefined();
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  test('an untracked footnote separator spacing change keeps the NUMPAGES footer listed after a section break is added', async () => {
    // Separator spacing changes how much of each page the notes take, so
    // the page total the footer shows; the redline does not track it.
    const separator = (after: number): string =>
      `<w:footnote w:type="separator" w:id="-1"><w:p><w:pPr><w:spacing w:after="${after}"/></w:pPr><w:r><w:separator/></w:r></w:p></w:footnote>`;
    const original = await withFootnotes(breakBody(false, false), separator(20) + note(1, 'First note.'));
    const revised = await withFootnotes(breakBody(true, false), separator(10000) + note(1, 'First note.'));

    const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);

    expect(result.unrepresentedChanges).toEqual(expect.arrayContaining([
      expect.objectContaining({ scope: 'footer', sectionIndex: 1 }),
    ]));
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  test('a footnote bookmark whose id alone is renumbered does not keep the NUMPAGES footer listed', async () => {
    const bookmarked = (id: number): string =>
      `<w:footnote w:id="1"><w:p><w:bookmarkStart w:id="${id}" w:name="Cite"/><w:r><w:t>First note.</w:t></w:r><w:bookmarkEnd w:id="${id}"/></w:p></w:footnote>`;
    const original = await withFootnotes(breakBody(false, false), bookmarked(7));
    const revised = await withFootnotes(breakBody(true, false), bookmarked(9));

    const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);

    expect(result.unrepresentedChanges).toBeUndefined();
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  test('a footnote bookmark whose end moves is tracked in the note, so the NUMPAGES footer is not listed', async () => {
    // Swapping only the end ids changes what REF A and REF B read; ids are
    // allocation for the formatting comparison but pair starts with ends.
    // The note no longer reads the same, so it is compared in place and the
    // move is tracked there (#1980): each projection holds its own side's
    // bookmarks, and the footer's REF fields read the same as in each input.
    const footer: Part = {
      id: 'rIdF', kind: 'footer', target: 'footer1.xml',
      contentXml: '<w:p><w:fldSimple w:instr=" NUMPAGES "><w:r><w:t>2</w:t></w:r></w:fldSimple><w:fldSimple w:instr=" REF A "><w:r><w:t>X</w:t></w:r></w:fldSimple></w:p>',
    };
    const notes = (firstEnd: number, secondEnd: number): string =>
      '<w:footnote w:id="1"><w:p><w:bookmarkStart w:id="1" w:name="A"/><w:bookmarkStart w:id="2" w:name="B"/>' +
      `<w:r><w:t>X</w:t></w:r><w:bookmarkEnd w:id="${firstEnd}"/><w:r><w:t>Y</w:t></w:r><w:bookmarkEnd w:id="${secondEnd}"/></w:p></w:footnote>`;
    const build = async (added: boolean, firstEnd: number, secondEnd: number): Promise<Buffer> => {
      const archive = await DocxArchive.load(await withFootnotes(breakBody(added, false), notes(firstEnd, secondEnd)));
      archive.setFile('word/footer1.xml', `<w:ftr xmlns:w="${W_NS}">${footer.contentXml}</w:ftr>`);
      return archive.save();
    };
    const original = await build(false, 1, 2);
    const revised = await build(true, 2, 1);

    const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);

    expect(result.unrepresentedChanges ?? []).toEqual([]);
    /** The text each named bookmark ends after, in a footnotes part. */
    const bookmarkEnds = (xml: string): Record<string, string> => {
      const names = new Map<string, string>();
      const ends: Record<string, string> = {};
      let text = '';
      const visit = (node: Node): void => {
        if (node.nodeType !== 1) return;
        const element = node as Element;
        if (element.localName === 't') text += element.textContent ?? '';
        if (element.localName === 'bookmarkStart') names.set(element.getAttributeNS(W_NS, 'id')!, element.getAttributeNS(W_NS, 'name')!);
        if (element.localName === 'bookmarkEnd') ends[names.get(element.getAttributeNS(W_NS, 'id')!)!] = text;
        Array.from(element.childNodes).forEach(visit);
      };
      visit(parseXml(xml).documentElement!);
      return ends;
    };
    const footnotes = async (docx: Buffer): Promise<string> => (await (await DocxArchive.load(docx)).getFile('word/footnotes.xml'))!;
    const compared = await footnotes(result.document);
    expect(bookmarkEnds(rejectAllChanges(compared))).toEqual(bookmarkEnds(await footnotes(original)));
    expect(bookmarkEnds(acceptAllChanges(compared))).toEqual(bookmarkEnds(await footnotes(revised)));
    expect(bookmarkEnds(await footnotes(original))).toEqual({ A: 'X', B: 'XY' });
    expect(bookmarkEnds(await footnotes(revised))).toEqual({ A: 'XY', B: 'X' });
  });
});

describe('a prefix binding carried with the original content (#1980)', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  test('a section whose mc:Choice required prefix is rebound on the document element is restored by its w:sectPrChange', async () => {
    // The prefix the section's mc:Choice requires is declared on w:document,
    // outside the w:sectPrChange snapshot. The snapshot now declares the
    // original binding itself, so Reject All selects the original's Choice
    // and Accept All the revised Fallback: the change is carried, not listed.
    const MC = 'http://schemas.openxmlformats.org/markup-compatibility/2006';
    const W14 = 'http://schemas.microsoft.com/office/word/2010/wordml';
    const UNSUPPORTED = 'urn:review:unsupported';
    const margin = (top: number): string =>
      `<w:pgMar w:top="${top}" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>`;
    const build = async (width: number, uri: string): Promise<Buffer> => {
      const choice = `<mc:AlternateContent xmlns:mc="${MC}"><mc:Choice Requires="req">${margin(1440)}</mc:Choice>` +
        `<mc:Fallback>${margin(5000)}</mc:Fallback></mc:AlternateContent>`;
      const archive = await DocxArchive.load(await packageWith(
        sectionEnd('One', `<w:pgSz w:w="${width}" w:h="15840"/>${choice}`) + paragraph('Two'), LAYOUT, []));
      archive.setDocumentXml((await archive.getDocumentXml()).replace('<w:document ', `<w:document xmlns:req="${uri}" `));
      return archive.save();
    };
    const original = await build(12240, W14);
    const revised = await build(11906, UNSUPPORTED);

    const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);
    const xml = await (await DocxArchive.load(result.document)).getDocumentXml();
    // The namespace each projection's first section's Choice requires.
    const required = (projected: string): string | null => {
      const sectPr = parseXml(projected).getElementsByTagNameNS(OOXML.W_NS, 'sectPr')[0]!;
      return sectPr.getElementsByTagNameNS(MC, 'Choice')[0]!.lookupNamespaceURI('req');
    };

    expect((result.unrepresentedChanges ?? []).filter((change) => change.scope === 'section')).toEqual([]);
    expect([required(rejectAllChanges(xml)), required(acceptAllChanges(xml))]).toEqual([W14, UNSUPPORTED]);
  });
});

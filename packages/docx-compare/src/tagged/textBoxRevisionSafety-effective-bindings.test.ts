/**
 * The header/footer story checks compare what Word shows after Accept All /
 * Reject All: they project with Word's carry of a removed section boundary's
 * references (#1144) and resolve each displayed section slot through
 * inheritance, with a story that projects to blank read as no story.
 *
 * Every case removes a section boundary whose section's footer holds a text
 * box. Word 16 for Mac Accept All / Reject All of each compared output was run
 * through the local Word oracle (`npm run oracle:word:accept-reject -- --pair`
 * / `--fixture`); its displayed footer per section matched the expectations
 * pinned here (see the PR for #1204).
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.5
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.2
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
 * @see https://github.com/UseJunior/safe-docx/issues/1204
 * @see https://github.com/UseJunior/safe-docx/issues/1144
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
import { extractRoundTripComparisonText } from '../fieldComparisonSemantics.js';
import { compareDocumentsAtomizer as compareDocumentsAtomizerRedacted } from './pipeline.js';
import { acceptAllChanges, rejectAllChanges } from './trackChangesAcceptorAst.js';
import {
  displayedStorySlots,
  isBlankStoryPart,
  resolveEffectiveStoryBindings,
} from './effectiveStoryBindings.js';
import {
  assertAncillaryTextBoxStoryProjection,
  deletedAncillaryStoryOutputPaths,
  rejectedSelectedAncillaryStoryPaths,
  type TextBoxStoryInput,
} from './textBoxRevisionSafety.js';

// These tests read refusal details, which the default errorDetail
// ('redacted') removes; ask for them explicitly.
const compareDocumentsAtomizer: typeof compareDocumentsAtomizerRedacted = (original, revised, options = {}) =>
  compareDocumentsAtomizerRedacted(original, revised, { errorDetail: 'full', ...options });


const W_NS = OOXML.W_NS;
const R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const DATE = 'w:author="Comparison" w:date="2026-11-10T00:00:00Z"';
const COMPARE_OPTIONS = { author: 'Comparison', date: new Date('2026-11-10T00:00:00.000Z') };
const schemaScript = fileURLToPath(
  new URL('../../../../scripts/check_emitted_document_schema.mjs', import.meta.url),
);

interface Part { id: string; kind: 'header' | 'footer'; target: string; xml: string }

const paragraph = (text: string, pPr = ''): string =>
  `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ''}<w:r><w:t>${text}</w:t></w:r></w:p>`;
const reference = (kind: 'header' | 'footer', id: string): string =>
  `<w:${kind}Reference w:type="default" r:id="${id}"/>`;
const sectionParagraph = (text: string, references: string, mark = ''): string =>
  `<w:p><w:pPr>${mark ? `<w:rPr>${mark}</w:rPr>` : ''}<w:sectPr>${references}</w:sectPr></w:pPr>` +
  `<w:r><w:t>${text}</w:t></w:r></w:p>`;

function story(kind: 'header' | 'footer', line: string, box?: string): string {
  const root = kind === 'header' ? 'w:hdr' : 'w:ftr';
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<${root} xmlns:w="${W_NS}" xmlns:v="urn:schemas-microsoft-com:vml">` +
    (box === undefined
      ? ''
      : `<w:p><w:r><w:pict><v:shape id="box1" style="width:200pt;height:40pt"><v:textbox><w:txbxContent>` +
        `${box}</w:txbxContent></v:textbox></v:shape></w:pict></w:r></w:p>`) +
    paragraph(line) + `</${root}>`;
}

async function packageWith(body: string, finalSection: string, parts: Part[], settingsXml?: string): Promise<Buffer> {
  const archive = await DocxArchive.load(
    await buildDocxFromBodyXml(body, [], { namespaces: { r: R_NS, v: 'urn:schemas-microsoft-com:vml' } }),
  );
  archive.setDocumentXml((await archive.getDocumentXml()).replace('<w:sectPr/>', finalSection));
  archive.setFile(
    'word/_rels/document.xml.rels',
    `<Relationships xmlns="${PKG_NS}">` +
      parts.map((part) => `<Relationship Id="${part.id}" Type="${R_NS}/${part.kind}" Target="${part.target}"/>`).join('') +
      (settingsXml === undefined ? '' : `<Relationship Id="rIdSettings" Type="${R_NS}/settings" Target="settings.xml"/>`) +
      `</Relationships>`,
  );
  for (const part of parts) archive.setFile(`word/${part.target}`, part.xml);
  if (settingsXml !== undefined) archive.setFile('word/settings.xml', settingsXml);
  // Word opens a header/footer part only under its own content type.
  const contentTypes = (await archive.getFile('[Content_Types].xml'))!;
  archive.setFile('[Content_Types].xml', contentTypes.replace('</Types>', parts.map((part) =>
    `<Override PartName="/word/${part.target}" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.${part.kind}+xml"/>`,
  ).join('') + (settingsXml === undefined || contentTypes.includes('/word/settings.xml')
    ? ''
    : '<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>') +
    '</Types>'));
  return archive.save();
}

type Projection = (xml: string) => string;

/**
 * What each displayed section slot shows: `<section>:<kind>:<role>=<text>`,
 * with `-` for a blank story. `project` is applied to the document and to
 * every bound part, as Accept All / Reject All would.
 */
async function shownStories(buffer: Buffer, project: Projection = (xml) => xml): Promise<string[]> {
  const archive = await DocxArchive.load(buffer);
  const bindings = resolveEffectiveStoryBindings({
    documentXml: project(await archive.getDocumentXml()),
    relationshipsXml: await archive.getFile('word/_rels/document.xml.rels'),
    settingsXml: await archive.getFile('word/settings.xml'),
  });
  const shown: string[] = [];
  for (const slot of displayedStorySlots(bindings)) {
    const xml = slot.targetPath ? await archive.getFile(slot.targetPath) : null;
    const projected = xml === null ? null : project(xml);
    const text = projected === null || isBlankStoryPart(projected)
      ? '-'
      : Array.from(parseXml(projected).getElementsByTagNameNS(W_NS, 't'))
        .map((text) => text.textContent ?? '').join(' ').trim().replace(/\s+/gu, ' ');
    shown.push(`${slot.sectionOrdinal}:${slot.kind}:${slot.role}=${text}`);
  }
  return shown;
}

/** The same, after docx-core's whole-package Accept All / Reject All. */
async function shownAfterDocxCore(buffer: Buffer, mode: 'accept' | 'reject'): Promise<string[]> {
  const document = await DocxDocument.load(buffer);
  if (mode === 'accept') await document.acceptChanges();
  else await document.rejectChanges();
  return shownStories((await document.toBuffer()).buffer);
}

async function assertSchema(buffer: Buffer): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), 'sdx-1204-'));
  try {
    const path = join(directory, 'compared.docx');
    await writeFile(path, buffer);
    const check = spawnSync(process.execPath, [schemaScript, path], { encoding: 'utf8' });
    expect(check.status, check.stdout + check.stderr).toBe(0);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

function bodyText(xml: string): string {
  return extractRoundTripComparisonText(xml);
}

/**
 * The compared output reproduces, page by page, the footers and headers the
 * revision shows after Accept All and the original shows after Reject All,
 * under both appliers, with the body text and a schema-valid package.
 */
async function expectDisplayedParity(original: Buffer, revised: Buffer, compared: Buffer): Promise<void> {
  const accepted = await shownStories(revised);
  const rejected = await shownStories(original);
  expect(await shownStories(compared, acceptAllChanges)).toEqual(accepted);
  expect(await shownStories(compared, rejectAllChanges)).toEqual(rejected);
  expect(await shownAfterDocxCore(compared, 'accept')).toEqual(accepted);
  expect(await shownAfterDocxCore(compared, 'reject')).toEqual(rejected);
  const documentXml = await (await DocxArchive.load(compared)).getDocumentXml();
  expect(bodyText(acceptAllChanges(documentXml))).toBe(bodyText(await (await DocxArchive.load(revised)).getDocumentXml()));
  expect(bodyText(rejectAllChanges(documentXml))).toBe(bodyText(await (await DocxArchive.load(original)).getDocumentXml()));
  await assertSchema(compared);
}

const BASE_FOOTER: Part = { id: 'rIdFooter0', kind: 'footer', target: 'footer0.xml', xml: story('footer', 'Base footer') };

/**
 * Footer0 on section 0, a boxed footer1 on section 1, and a final section
 * with no references, which inherits footer1 where section 1's boundary
 * exists and footer0 where it does not. `removed` drops the boundary in the
 * revision; `inserted` adds it.
 */
function carriedFooterPair(
  direction: 'removed' | 'inserted',
  footer0: Part = BASE_FOOTER,
  footer1Ending = '',
  wrapFooter1Line: (line: string) => string = (line) => line,
): Promise<[Buffer, Buffer]> {
  const label = direction === 'removed' ? 'Removed' : 'Inserted';
  const line = paragraph(`${label} footer line`);
  const footer1: Part = {
    id: 'rIdFooter1', kind: 'footer', target: 'footer1.xml',
    xml: story('footer', `${label} footer line`, paragraph(`${label} box`))
      .replace(line, wrapFooter1Line(line))
      .replace('</w:ftr>', `${footer1Ending}</w:ftr>`),
  };
  const head = paragraph('Intro') + sectionParagraph('Zero end', reference('footer', 'rIdFooter0')) + paragraph('One body');
  const withBoundary = packageWith(
    head + sectionParagraph('One end', reference('footer', 'rIdFooter1')) + paragraph('Two'),
    '<w:sectPr/>',
    [footer0, footer1],
  );
  const withoutBoundary = packageWith(head + paragraph('One end') + paragraph('Two'), '<w:sectPr/>', [footer0]);
  return Promise.all(direction === 'removed' ? [withBoundary, withoutBoundary] : [withoutBoundary, withBoundary]);
}

/**
 * A section whose boxed footer also holds a table with the given borders,
 * over a final section with no references; `removed` drops the section's
 * boundary in the revision, `inserted` adds it.
 */
function tableFooterPair(direction: 'removed' | 'inserted', borders: string, cellText = ''): Promise<[Buffer, Buffer]> {
  const label = direction === 'removed' ? 'Removed' : 'Inserted';
  const table =
    `<w:tbl><w:tblPr><w:tblBorders>${borders}</w:tblBorders></w:tblPr>` +
    '<w:tblGrid><w:gridCol w:w="1000"/></w:tblGrid><w:tr><w:tc>' +
    (cellText ? paragraph(cellText) : '<w:p/>') + '</w:tc></w:tr></w:tbl>';
  const footer: Part = {
    id: 'rIdTableFooter', kind: 'footer', target: 'footer1.xml',
    xml: story('footer', `${label} footer line`, paragraph(`${label} box`)).replace('</w:ftr>', `${table}<w:p/></w:ftr>`),
  };
  const withBoundary = packageWith(
    paragraph('Stable body') + sectionParagraph('End of section', reference('footer', 'rIdTableFooter')) + paragraph('Final section'),
    '<w:sectPr/>',
    [footer],
  );
  const withoutBoundary = packageWith(paragraph('Stable body') + paragraph('End of section') + paragraph('Final section'), '<w:sectPr/>', []);
  return Promise.all(direction === 'removed' ? [withBoundary, withoutBoundary] : [withoutBoundary, withBoundary]);
}

const SINGLE_BORDERS = '<w:top w:val="single"/><w:bottom w:val="single"/>';
const NIL_BORDERS = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map((edge) => `<w:${edge} w:val="nil"/>`).join('');

const SHARED_FOOTER = (box: string): Part => ({
  id: 'rIdShared', kind: 'footer', target: 'footer1.xml',
  xml: story('footer', 'Shared footer line', paragraph(box)),
});
const SURVIVOR_HEADER: Part = {
  id: 'rIdSurvivorHeader', kind: 'header', target: 'header2.xml',
  xml: story('header', 'Survivor header'),
};
const SURVIVOR_FOOTER: Part = {
  id: 'rIdSurvivorFooter', kind: 'footer', target: 'footer2.xml',
  xml: story('footer', 'Survivor footer'),
};

/**
 * Three sections. The first two share a footer whose text box changes; the
 * revision removes the second section's boundary, so the final section is
 * the survivor. `survivor` sets the final section's own references.
 */
function removedBoundaryPair(survivor: { references: string; parts: readonly Part[] }): Promise<[Buffer, Buffer]> {
  const shared = reference('footer', 'rIdShared');
  return Promise.all([
    packageWith(
      sectionParagraph('First section', shared) + paragraph('Second body') +
        sectionParagraph('Second section end', shared) + paragraph('Third section'),
      `<w:sectPr>${survivor.references}</w:sectPr>`,
      [SHARED_FOOTER('Original box text'), ...survivor.parts],
    ),
    packageWith(
      sectionParagraph('First section', shared) + paragraph('Second body') +
        paragraph('Second section end') + paragraph('Third section'),
      `<w:sectPr>${survivor.references}</w:sectPr>`,
      [SHARED_FOOTER('Revised box text'), ...survivor.parts],
    ),
  ]);
}

const SURVIVOR_VARIANTS = [
  {
    name: 'has no references, so Accept All carries the removed section\'s footer onto it',
    survivor: { references: '', parts: [] as Part[] },
    accepted: [
      '0:header:default=-', '0:footer:default=Revised box text Shared footer line',
      '1:header:default=-', '1:footer:default=Revised box text Shared footer line',
    ],
    rejected: [
      '0:header:default=-', '0:footer:default=Original box text Shared footer line',
      '1:header:default=-', '1:footer:default=Original box text Shared footer line',
      '2:header:default=-', '2:footer:default=Original box text Shared footer line',
    ],
  },
  {
    name: 'has a header of its own, so nothing is carried and its footer stays inherited',
    survivor: { references: reference('header', 'rIdSurvivorHeader'), parts: [SURVIVOR_HEADER] },
    accepted: [
      '0:header:default=-', '0:footer:default=Revised box text Shared footer line',
      '1:header:default=Survivor header', '1:footer:default=Revised box text Shared footer line',
    ],
    rejected: [
      '0:header:default=-', '0:footer:default=Original box text Shared footer line',
      '1:header:default=-', '1:footer:default=Original box text Shared footer line',
      '2:header:default=Survivor header', '2:footer:default=Original box text Shared footer line',
    ],
  },
  {
    name: 'has a header and a footer of its own, so nothing is carried',
    survivor: {
      references: reference('header', 'rIdSurvivorHeader') + reference('footer', 'rIdSurvivorFooter'),
      parts: [SURVIVOR_HEADER, SURVIVOR_FOOTER],
    },
    accepted: [
      '0:header:default=-', '0:footer:default=Revised box text Shared footer line',
      '1:header:default=Survivor header', '1:footer:default=Survivor footer',
    ],
    rejected: [
      '0:header:default=-', '0:footer:default=Original box text Shared footer line',
      '1:header:default=-', '1:footer:default=Original box text Shared footer line',
      '2:header:default=Survivor header', '2:footer:default=Survivor footer',
    ],
  },
] as const;

describe('removed section boundary whose footer holds a changed text box (#1204)', () => {
  for (const variant of SURVIVOR_VARIANTS) {
    // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
    // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
    test(`redlines the text box when the surviving section ${variant.name}`, async () => {
      const [original, revised] = await removedBoundaryPair(variant.survivor);
      const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);
      const archive = await DocxArchive.load(result.document);
      const footer = (await archive.getFile('word/footer1.xml'))!;

      {
        const box = parseXml(footer).getElementsByTagNameNS(W_NS, 'txbxContent').item(0)!;
        expect(Array.from(box.getElementsByTagNameNS(W_NS, 'delText')).map((t) => t.textContent).join('')).toContain('Original');
        expect(Array.from(box.getElementsByTagNameNS(W_NS, 'ins')).length).toBeGreaterThan(0);
      }

      expect(await shownStories(revised)).toEqual(variant.accepted);
      expect(await shownStories(original)).toEqual(variant.rejected);
      expect(await shownStories(result.document, acceptAllChanges)).toEqual(variant.accepted);
      expect(await shownStories(result.document, rejectAllChanges)).toEqual(variant.rejected);
      expect(await shownAfterDocxCore(result.document, 'accept')).toEqual(variant.accepted);
      expect(await shownAfterDocxCore(result.document, 'reject')).toEqual(variant.rejected);

      {
        const documentXml = await archive.getDocumentXml();
        expect(bodyText(acceptAllChanges(documentXml))).toBe(bodyText(await (await DocxArchive.load(revised)).getDocumentXml()));
        expect(bodyText(rejectAllChanges(documentXml))).toBe(bodyText(await (await DocxArchive.load(original)).getDocumentXml()));
        await assertSchema(result.document);
      }
    });
  }
});

describe('the projection check compares displayed stories, not literal references (#1204)', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test('a survivor that names the inherited footer explicitly is the same story graph', async () => {
    // Original: section 1 inherits footer1 from section 0. Revised: one
    // section that names footer1 itself. The compared output keeps the
    // removed boundary on a deleted paragraph mark, and its final section
    // names footer1, so Reject All leaves an explicit reference where the
    // original inherited one. Both show footer1 on every page; Word 16 Accept
    // All / Reject All of this output reproduce the revised / original
    // footers and body text.
    const footerReference = reference('footer', 'rIdShared');
    const [original, revised, compared] = await Promise.all([
        packageWith(
          sectionParagraph('First section', footerReference) + paragraph('Second section'),
          '<w:sectPr/>',
          [SHARED_FOOTER('Original box text')],
        ),
        packageWith(
          paragraph('First section') + paragraph('Second section'),
          `<w:sectPr>${footerReference}</w:sectPr>`,
          [SHARED_FOOTER('Revised box text')],
        ),
        packageWith(
          // The shape the comparison emits for a removed break whose
          // paragraph survives: the text keeps an inserted mark, and an
          // empty paragraph with a deleted mark owns the old w:sectPr.
          paragraph('First section', `<w:rPr><w:ins w:id="4" ${DATE}/></w:rPr>`) +
            `<w:p><w:pPr><w:rPr><w:del w:id="1" ${DATE}/></w:rPr><w:sectPr>${footerReference}</w:sectPr></w:pPr></w:p>` +
            paragraph('Second section'),
          `<w:sectPr>${footerReference}</w:sectPr>`,
          [{
            ...SHARED_FOOTER(''),
            xml: story(
              'footer',
              'Shared footer line',
              `<w:p><w:del w:id="2" ${DATE}><w:r><w:delText>Original</w:delText></w:r></w:del>` +
                `<w:ins w:id="3" ${DATE}><w:r><w:t>Revised</w:t></w:r></w:ins>` +
                `<w:r><w:t xml:space="preserve"> box text</w:t></w:r></w:p>`,
            ),
          }],
        ),
      ]);

    {
      expect(await shownStories(original)).toEqual(await shownStories(compared, rejectAllChanges));
      expect(await shownStories(revised)).toEqual(await shownStories(compared, acceptAllChanges));
      const comparedXml = await (await DocxArchive.load(compared)).getDocumentXml();
      expect(bodyText(acceptAllChanges(comparedXml))).toBe(bodyText(await (await DocxArchive.load(revised)).getDocumentXml()));
      expect(bodyText(rejectAllChanges(comparedXml))).toBe(bodyText(await (await DocxArchive.load(original)).getDocumentXml()));
    }

    await expect(assertAncillaryTextBoxStoryProjection(original, revised, compared)).resolves.toBeUndefined();
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test('a carried story that replaces an inherited footer on Accept All is tracked as content', async () => {
    // Original: footer0 on section 0, a boxed footer1 on section 1, and a
    // final section that inherits footer1. The revision removes section 1's
    // boundary, so its final section inherits footer0. Accept All of the
    // compared output removes the boundary and, as Word does, carries
    // footer1 (all of it a tracked deletion) onto the final section, which
    // would then show a blank footer instead of footer0. A w:sectPrChange
    // cannot hold the reference (#944), so the display change is tracked as
    // content: footer1 also holds footer0's text as a tracked insertion after
    // its own deleted text (#1454).
    const [original, revised] = await carriedFooterPair('removed');

    expect(await shownStories(revised)).toEqual([
      '0:header:default=-', '0:footer:default=Base footer',
      '1:header:default=-', '1:footer:default=Base footer',
    ]);

    const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);

    {
      const footer = parseXml((await (await DocxArchive.load(result.document)).getFile('word/footer1.xml'))!);
      expect(Array.from(footer.getElementsByTagNameNS(W_NS, 'delText')).map((t) => t.textContent).join('')).toContain('Removed footer line');
      const inserted = Array.from(footer.getElementsByTagNameNS(W_NS, 'ins'))
        .flatMap((ins) => Array.from(ins.getElementsByTagNameNS(W_NS, 't'))).map((t) => t.textContent).join('');
      expect(inserted).toBe('Base footer');
    }

    await expectDisplayedParity(original, revised, result.document);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test('a carried story that replaces an inherited footer on Reject All is tracked as content', async () => {
    // The mirror: the revision inserts a section whose boxed footer the final
    // section then inherits. Reject All removes the inserted boundary and
    // carries the new footer (all of it a tracked insertion) onto the final
    // section, which would show a blank footer instead of footer0, so
    // footer1 also holds footer0's text as a tracked deletion ahead of its
    // own inserted text (#1454).
    const [original, revised] = await carriedFooterPair('inserted');

    const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);

    {
      const footer = parseXml((await (await DocxArchive.load(result.document)).getFile('word/footer1.xml'))!);
      expect(Array.from(footer.getElementsByTagNameNS(W_NS, 'delText')).map((t) => t.textContent).join('')).toBe('Base footer');
    }

    await expectDisplayedParity(original, revised, result.document);
  });
});

describe('a displaced story copied into the carried part (#1454)', () => {
  const pageNumberFooter = (): Part => ({
    id: 'rIdFooter0', kind: 'footer', target: 'footer0.xml',
    xml: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:ftr xmlns:w="${W_NS}">` +
      paragraph('Base first', '<w:jc w:val="left"/>') +
      '<w:sdt><w:sdtPr><w:id w:val="7"/><w:docPartObj><w:docPartGallery w:val="Page Numbers (Bottom of Page)"/>' +
      '<w:docPartUnique/></w:docPartObj></w:sdtPr><w:sdtContent>' +
      '<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
      '<w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
      '<w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p></w:sdtContent></w:sdt>' +
      '<w:p><w:pPr><w:jc w:val="right"/></w:pPr></w:p></w:ftr>',
  });
  /** Alignment and text of each paragraph outside a text box. */
  const paragraphLayout = (xml: string): string[] =>
    Array.from(parseXml(xml).getElementsByTagNameNS(W_NS, 'p'))
      .filter((p) => p.getElementsByTagNameNS(W_NS, 'txbxContent').length === 0 &&
        (p.parentNode as Element | null)?.localName !== 'txbxContent')
      .map((p) => {
        const pPr = Array.from(p.childNodes).find((node) => (node as Element).localName === 'pPr') as Element | undefined;
        const jc = pPr && Array.from(pPr.childNodes).find((node) => (node as Element).localName === 'jc') as Element | undefined;
        const text = Array.from(p.getElementsByTagNameNS(W_NS, 't')).map((t) => t.textContent).join('');
        return `${jc?.getAttributeNS(W_NS, 'val') ?? '-'}:${text}`;
      });
  const footerAfterDocxCore = async (buffer: Buffer, mode: 'accept' | 'reject'): Promise<string> => {
    const document = await DocxDocument.load(buffer);
    if (mode === 'accept') await document.acceptChanges();
    else await document.rejectChanges();
    return (await (await DocxArchive.load((await document.toBuffer()).buffer)).getFile('word/footer1.xml'))!;
  };

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test('a page-number footer is copied without its content control, with the final paragraph properties tracked', async () => {
    const [original, revised] = await carriedFooterPair('removed', pageNumberFooter());
    const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);
    const compared = (await (await DocxArchive.load(result.document)).getFile('word/footer1.xml'))!;

    {
      const footer = parseXml(compared);
      expect(footer.getElementsByTagNameNS(W_NS, 'sdt')).toHaveLength(0);
      expect(footer.getElementsByTagNameNS(W_NS, 'pPrChange')).toHaveLength(1);
      expect(Array.from(footer.getElementsByTagNameNS(W_NS, 'instrText')).map((t) => t.textContent).join('')).toBe(' PAGE ');
    }

    await expectDisplayedParity(original, revised, result.document);

    {
      const revisedFooter0 = (await (await DocxArchive.load(revised)).getFile('word/footer0.xml'))!;
      const originalFooter1 = (await (await DocxArchive.load(original)).getFile('word/footer1.xml'))!;
      expect(paragraphLayout(acceptAllChanges(compared))).toEqual(paragraphLayout(revisedFooter0));
      expect(paragraphLayout(rejectAllChanges(compared))).toEqual(paragraphLayout(originalFooter1));
      expect(paragraphLayout(await footerAfterDocxCore(result.document, 'accept'))).toEqual(paragraphLayout(revisedFooter0));
      expect(paragraphLayout(await footerAfterDocxCore(result.document, 'reject'))).toEqual(paragraphLayout(originalFooter1));
    }
  });

  // A story may end in a table (CT_HdrFtr does not require a final
  // paragraph); Word shows the empty paragraph mark after it either way.
  const tableEnding =
    '<w:tbl><w:tblPr><w:tblBorders><w:top w:val="single"/></w:tblBorders></w:tblPr>' +
    '<w:tblGrid><w:gridCol w:w="1000"/></w:tblGrid><w:tr><w:tc><w:p><w:r><w:t>Row</w:t></w:r></w:p></w:tc></w:tr></w:tbl>';
  const tableEndingFooter: Part = {
    id: 'rIdFooter0', kind: 'footer', target: 'footer0.xml',
    xml: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:ftr xmlns:w="${W_NS}">` +
      paragraph('Base footer', '<w:jc w:val="center"/>') + tableEnding + '</w:ftr>',
  };
  for (const { name, pair } of [
    { name: 'a displaced footer ending in a table, across a removed boundary', pair: () => carriedFooterPair('removed', tableEndingFooter) },
    { name: 'a displaced footer ending in a table, across an inserted boundary', pair: () => carriedFooterPair('inserted', tableEndingFooter) },
  ]) {
    // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
    // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
    test(`${name} ends in a paragraph neither projection removes`, async () => {
      const [original, revised] = await (pair)();
      const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);
      {
        const footer = parseXml((await (await DocxArchive.load(result.document)).getFile('word/footer1.xml'))!);
        const last = Array.from(footer.documentElement.childNodes).filter((node) => node.nodeType === 1).at(-1) as Element;
        expect(last.localName).toBe('p');
        const mark = last.getElementsByTagNameNS(W_NS, 'pPr').item(0)?.getElementsByTagNameNS(W_NS, 'rPr').item(0);
        expect(Array.from(mark?.childNodes ?? []).map((node) => (node as Element).localName)).not.toContain('ins');
        expect(Array.from(mark?.childNodes ?? []).map((node) => (node as Element).localName)).not.toContain('del');
      }
      await expectDisplayedParity(original, revised, result.document);
    });
  }

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test('a displaced and a carried footer both ending in a table still fail closed', async () => {
    // Neither half ends in a paragraph that could close the story on both
    // sides; Word never writes such a story, as it always ends one with a
    // paragraph mark.
    const [original, revised] = await carriedFooterPair('removed', tableEndingFooter, tableEnding);
    await expect(compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS)).rejects.toThrow(
      /accept\/reject package projection validation/u,
    );
  });

  // The carried story's last paragraph inside a block content control or
  // custom XML element. Neither element carries a revision marker, so the
  // replacement's final paragraph is kept inside it: Reject All keeps the
  // original's container and Accept All leaves no emptied paragraph in it
  // (#1474).
  const containers = [
    ['a content control', (line: string) => `<w:sdt><w:sdtPr><w:id w:val="300"/></w:sdtPr><w:sdtContent>${line}</w:sdtContent></w:sdt>`, 'sdt'],
    ['custom XML', (line: string) => `<w:customXml w:element="footer">${line}</w:customXml>`, 'customXml'],
    ['a page-number content control', (line: string) =>
      '<w:sdt><w:sdtPr><w:id w:val="301"/><w:docPartObj><w:docPartGallery w:val="Page Numbers (Bottom of Page)"/>' +
      '<w:docPartUnique/></w:docPartObj></w:sdtPr><w:sdtContent>' +
      line.replace('</w:p>', '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r>' +
        '<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>2</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>') +
      '</w:sdtContent></w:sdt>', 'sdt'],
  ] as const;
  for (const direction of ['removed', 'inserted'] as const) {
    for (const [container, wrap, element] of containers) {
      // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
      // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
      // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
      test(`a carried footer ending in ${container}, across ${direction === 'removed' ? 'a removed' : 'an inserted'} boundary, is tracked`, async () => {
        const [original, revised] = await carriedFooterPair(direction, BASE_FOOTER, '', wrap);
        const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);
        await expectDisplayedParity(original, revised, result.document);
        {
          const footer = (await (await DocxArchive.load(result.document)).getFile('word/footer1.xml'))!;
          const [withStory, withoutStory] = direction === 'removed'
            ? [rejectAllChanges(footer), acceptAllChanges(footer)]
            : [acceptAllChanges(footer), rejectAllChanges(footer)];
          expect(parseXml(withStory).getElementsByTagNameNS(W_NS, element)).toHaveLength(1);
          const emptied = Array.from(parseXml(withoutStory).getElementsByTagNameNS(W_NS, 'p'))
            .filter((p) => p.getElementsByTagNameNS(W_NS, 't').length === 0 && p.getElementsByTagNameNS(W_NS, 'txbxContent').length === 0);
          expect(emptied).toHaveLength(0);
        }
      });
    }
  }

  for (const direction of ['removed', 'inserted'] as const) {
    // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
    // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
    test(`a carried footer ending in a data-bound content control, across ${direction === 'removed' ? 'a removed' : 'an inserted'} boundary, still fails closed`, async () => {
      // Word refreshes a bound control's text from its custom XML part, so the
      // displaced copy is never joined into one.
      const wrap = (line: string) => '<w:sdt><w:sdtPr><w:dataBinding w:xpath="/root/title" w:storeItemID="{00000000-0000-0000-0000-000000000001}"/>' +
        `</w:sdtPr><w:sdtContent>${line}</w:sdtContent></w:sdt>`;
      const [original, revised] = await carriedFooterPair(direction, BASE_FOOTER, '', wrap);
      await expect(compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS)).rejects.toThrow();
    });
  }

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test('a displaced footer holding a text box is copied and tracked like a text-only one', async () => {
    // A text box with no relationship reference is self-contained, so the
    // displaced story is copied into the carried part with it (#1500).
    const footer0: Part = { id: 'rIdFooter0', kind: 'footer', target: 'footer0.xml', xml: story('footer', 'Base footer', paragraph('Base box')) };
    const [original, revised] = await carriedFooterPair('removed', footer0);
    const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);
    await expectDisplayedParity(original, revised, result.document);
  });
});

describe('content the projection check must not read as blank (review of PR #1409)', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test('a removed footer whose bordered table is tracked with its rows', async () => {
    // The removed section's footer holds a text box and a bordered table.
    // Accept All carries the footer onto the final section; the text is a
    // tracked deletion, and the table's rows are tracked as deleted
    // (w:trPr/w:del), so the borders go with them and the final section
    // shows the revision's blank footer (#1454).
    const [original, revised] = await tableFooterPair('removed', SINGLE_BORDERS);

    const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);

    {
      const footer = parseXml((await (await DocxArchive.load(result.document)).getFile('word/footer1.xml'))!);
      const rows = Array.from(footer.getElementsByTagNameNS(W_NS, 'tr'));
      expect(rows).toHaveLength(1);
      const trPr = Array.from(rows[0]!.childNodes).find((node) => (node as Element).localName === 'trPr') as Element;
      expect(Array.from(trPr.childNodes).map((node) => (node as Element).localName)).toContain('del');
    }

    await expectDisplayedParity(original, revised, result.document);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test('an inserted footer whose bordered table is tracked with its rows', async () => {
    // The mirror: Reject All carries the inserted section's footer onto the
    // final section, and its rows are tracked as inserted (w:trPr/w:ins).
    const [original, revised] = await tableFooterPair('inserted', SINGLE_BORDERS, 'Cell');
    const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);

    {
      const footer = parseXml((await (await DocxArchive.load(result.document)).getFile('word/footer1.xml'))!);
      const trPr = footer.getElementsByTagNameNS(W_NS, 'trPr').item(0)!;
      expect(Array.from(trPr.childNodes).map((node) => (node as Element).localName)).toContain('ins');
      expect(result.stats.insertedTableRows).toBeGreaterThanOrEqual(1);
    }

    await expectDisplayedParity(original, revised, result.document);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test('control: a removed footer whose table borders are all nil still publishes', async () => {
    // Review round 2 of PR #1409: an unbordered layout table draws nothing
    // once Accept All empties its cells, so it must not read as content.
    const [original, revised] = await tableFooterPair('removed', NIL_BORDERS, 'Cell');

    const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);
    await assertSchema(result.document);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test('turning on different even pages alongside a text-box edit publishes and reports the switch', async () => {
    // The settings part takes no revision, so the redline keeps
    // w:evenAndOddHeaders on, as Word's comparison does, and the switch is
    // reported: Reject All's even pages show no footer where the original
    // showed the default one (#1665). The text-box edit is still checked.
    const footer = (box: string): Part => ({
      id: 'rIdFooter', kind: 'footer', target: 'footer1.xml', xml: story('footer', 'Footer line', paragraph(box)),
    });
    const settingsPart = (contents: string): string =>
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:settings xmlns:w="${W_NS}">${contents}</w:settings>`;
    const [original, revised] = await Promise.all([
        packageWith(paragraph('Body'), `<w:sectPr>${reference('footer', 'rIdFooter')}</w:sectPr>`, [footer('Old box')], settingsPart('')),
        packageWith(
          paragraph('Body'),
          `<w:sectPr>${reference('footer', 'rIdFooter')}</w:sectPr>`,
          [footer('New box')],
          settingsPart('<w:evenAndOddHeaders/>'),
        ),
      ]);

    const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);
    {
      const footerXml = (await (await DocxArchive.load(result.document)).getFile('word/footer1.xml'))!;
      expect(extractRoundTripComparisonText(rejectAllChanges(footerXml))).toContain('Old box');
      expect(extractRoundTripComparisonText(acceptAllChanges(footerXml))).toContain('New box');
      expect((result.unrepresentedChanges ?? []).map((change) => `${change.scope}:${change.kind}`)).toEqual(['settings:added']);
      await assertSchema(result.document);
    }
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test('control: the same text-box edit with the setting unchanged still redlines', async () => {
    const footer = (box: string): Part => ({
      id: 'rIdFooter', kind: 'footer', target: 'footer1.xml', xml: story('footer', 'Footer line', paragraph(box)),
    });
    const settingsPart = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:settings xmlns:w="${W_NS}"><w:evenAndOddHeaders/></w:settings>`;
    const [original, revised] = await Promise.all([
        packageWith(paragraph('Body'), `<w:sectPr>${reference('footer', 'rIdFooter')}</w:sectPr>`, [footer('Old box')], settingsPart),
        packageWith(paragraph('Body'), `<w:sectPr>${reference('footer', 'rIdFooter')}</w:sectPr>`, [footer('New box')], settingsPart),
      ]);

    {
      const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);
      await assertSchema(result.document);
    }
  });
});

describe('lifecycle story selection with the carry applied (#1204)', () => {
  const footer: Part = {
    id: 'rIdStory', kind: 'footer', target: 'footer1.xml',
    xml: story('footer', 'Lifecycle footer line', paragraph('Lifecycle box')),
  };

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test('a reference Reject All only carries from an inserted boundary does not select the story', async () => {
    const compared = await packageWith(
        paragraph('Stable body') + sectionParagraph('Inserted section', reference('footer', 'rIdStory'), `<w:ins w:id="1" ${DATE}/>`) +
          paragraph('Final section'),
        '<w:sectPr/>',
        [footer],
      );
    expect([...await rejectedSelectedAncillaryStoryPaths(compared)]).toEqual(['word/footer1.xml']);
    expect([...await rejectedSelectedAncillaryStoryPaths(compared, { ignoreCarriedReferences: true })]).toEqual([]);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test('a reference Reject All keeps in place still selects the story', async () => {
    const compared = await packageWith(paragraph('Body'), `<w:sectPr>${reference('footer', 'rIdStory')}</w:sectPr>`, [footer]);
    expect([...await rejectedSelectedAncillaryStoryPaths(compared, { ignoreCarriedReferences: true })]).toEqual(['word/footer1.xml']);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test('a removed section\'s story carried onto the final section by Accept All stays representable', async () => {
    const compared = await packageWith(
        paragraph('Stable body') + sectionParagraph('Deleted section', reference('footer', 'rIdStory'), `<w:del w:id="1" ${DATE}/>`) +
          paragraph('Final section'),
        '<w:sectPr/>',
        [footer],
      );
    const story: TextBoxStoryInput = {
      index: 0,
      visualIndex: 0,
      partPath: 'word/footer1.xml',
      container: 'ancillaryPart',
      ancillaryMode: 'deleted',
      selectedSlots: [{ sectionOrdinal: 0, kind: 'footer', role: 'default' }],
      original: compared,
      revised: compared,
    };
    {
      const resolved = await deletedAncillaryStoryOutputPaths(compared, [story]);
      expect(resolved.get(story)).toBe('word/footer1.xml');
    }
    {
      const accepted = acceptAllChanges(await (await DocxArchive.load(compared)).getDocumentXml());
      const references = parseXml(accepted).getElementsByTagNameNS(W_NS, 'footerReference');
      expect(references).toHaveLength(1);
    }
  });
});

const STYLE_NS = 'urn:oasis:names:tc:opendocument:xmlns:style:1.0';
const OFFICE_NS = 'urn:oasis:names:tc:opendocument:xmlns:office:1.0';

/**
 * The footer text LibreOffice's saved ODT shows on each section, in order.
 * LibreOffice maps a DOCX section to a page style: the first paragraph of a
 * section names its master page (`style:master-page-name` on its automatic
 * paragraph style), and that master page's `style:footer` is what the
 * section's pages show. A footer that keeps a table says so, since a table's
 * borders draw without any text.
 */
async function odtFooterPerSection(bytes: Buffer): Promise<string[]> {
  const zip = await JSZip.loadAsync(bytes);
  const content = parseXml((await zip.file('content.xml')!.async('string')));
  const styles = parseXml((await zip.file('styles.xml')!.async('string')));
  const masterOf = new Map<string, string>();
  for (const style of Array.from(content.getElementsByTagNameNS(STYLE_NS, 'style'))) {
    const master = style.getAttributeNS(STYLE_NS, 'master-page-name');
    if (master) masterOf.set(style.getAttributeNS(STYLE_NS, 'name') ?? '', master);
  }
  const footerOf = new Map<string, string>();
  for (const master of Array.from(styles.getElementsByTagNameNS(STYLE_NS, 'master-page'))) {
    const footer = master.getElementsByTagNameNS(STYLE_NS, 'footer').item(0);
    const tables = footer?.getElementsByTagNameNS('urn:oasis:names:tc:opendocument:xmlns:table:1.0', 'table').length ?? 0;
    // LibreOffice can leave a zero-width joiner where it resolved a revision.
    const text = (footer?.textContent ?? '').replace(/\u200d/gu, '').replace(/\s+/gu, ' ').trim();
    footerOf.set(master.getAttributeNS(STYLE_NS, 'name') ?? '', `${text || '-'}${tables > 0 ? ` [${tables} table]` : ''}`);
  }
  const body = content.getElementsByTagNameNS(OFFICE_NS, 'text').item(0)!;
  const sections: string[] = [];
  for (const block of Array.from(body.childNodes) as Element[]) {
    if (block.nodeType !== 1) continue;
    const master = masterOf.get(block.getAttributeNS('urn:oasis:names:tc:opendocument:xmlns:text:1.0', 'style-name') ??
      block.getAttributeNS('urn:oasis:names:tc:opendocument:xmlns:table:1.0', 'style-name') ?? '');
    // The first section uses the default page style unless it names one.
    if (master) sections.push(footerOf.get(master) ?? '?');
    else if (sections.length === 0) sections.push(footerOf.get('Standard') ?? '?');
  }
  return sections;
}

// Explicit opt-in: a requested reader run must fail, never silently skip an
// unusable LibreOffice.
const reader = process.env.SAFE_DOCX_CARRIED_FOOTER_READER_REQUIRED === '1' ? describe : describe.skip;
reader('LibreOffice accepts and rejects a carried footer per section (#1454)', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test('displaced inherited footers and carried bordered tables', async () => {
    const { runLibreOfficeOracle } = await import('../../../docx-core/dist/integration/libreoffice-oracle.js');
    // `owner` is the last section whose footer is the first (or only) page
    // style LibreOffice builds from the changed part; see below.
    const cases: Array<{ label: string; owner: number; pair: [Buffer, Buffer] }> = [
      // Baseline from #1204, untouched by #1454: LibreOffice shows the same
      // section and shared-footer behaviour for a removed boundary whose
      // shared footer's text box changed.
      { label: 'baseline: removed boundary, shared boxed footer (#1204)', owner: 0, pair: await removedBoundaryPair(SURVIVOR_VARIANTS[0].survivor) },
      { label: 'removed boundary displaces footer0', owner: 1, pair: await carriedFooterPair('removed') },
      { label: 'inserted boundary displaces footer0', owner: 1, pair: await carriedFooterPair('inserted') },
      { label: 'removed footer with a bordered table', owner: 0, pair: await tableFooterPair('removed', SINGLE_BORDERS) },
      { label: 'inserted footer with a bordered table', owner: 0, pair: await tableFooterPair('inserted', SINGLE_BORDERS, 'Cell') },
    ];
    for (const { label, owner, pair: [original, revised] } of cases) {
      const compared = (await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS)).document;
      const jobs = [
        { op: 'identity' as const, docx: original, saveAs: 'odt' as const },
        { op: 'identity' as const, docx: revised, saveAs: 'odt' as const },
        { op: 'accept' as const, docx: compared, saveAs: 'odt' as const },
        { op: 'reject' as const, docx: compared, saveAs: 'odt' as const },
      ];
      const packages: Buffer[] = [];
      const capture = (offset: number, bytes: Buffer) => { packages[offset] = bytes; };
      try {
        await runLibreOfficeOracle(jobs, undefined, capture);
      } catch (error) {
        if (!/produced no output/u.test(String(error))) throw error;
        await runLibreOfficeOracle(jobs, undefined, capture);
      }
      const [originalView, revisedView, acceptedView, rejectedView] = (await Promise.all(packages.map(odtFooterPerSection))) as [string[], string[], string[], string[]];
      console.log(`[#1454] ${label}: original=${JSON.stringify(originalView)} revised=${JSON.stringify(revisedView)}` +
        ` accepted=${JSON.stringify(acceptedView)} rejected=${JSON.stringify(rejectedView)}`);
      // LibreOffice does not apply a tracked section boundary as Word does:
      // it keeps the page style a removed boundary started on Accept and
      // drops one on Reject, and a footer part that two page styles share
      // keeps its revisions only in the first, so the second reads as plain
      // text holding both sides (the #1204 baseline shows both). The verdict
      // is therefore the sections up to the one whose page style is the
      // changed part's first, where LibreOffice does apply the revisions.
      const upToOwner = (view: string[]): string[] => view.slice(0, owner + 1);
      expect(upToOwner(acceptedView), `${label} accept`).toEqual(upToOwner(revisedView));
      expect(upToOwner(rejectedView), `${label} reject`).toEqual(upToOwner(originalView));
    }
  }, 600_000);
});

/**
 * Characterisation of the paragraph-mark `w:rPrChange` record built when a
 * carried footer's final paragraph is joined to the final paragraph of the
 * displaced story copied into it (`joinReplacementFinalParagraph`, #1454):
 * the deleted half's mark formatting becomes the record's snapshot on the
 * joined paragraph's mark. Each case pins the record's parent, name, every
 * attribute in order with its namespace and value, and the exact serialised
 * record, with snapshots holding a `w14` child and a foreign-namespace
 * element named `rPrChange`, and an empty one. In the case whose inserted
 * mark rebinds `w`, the record must declare `w` itself, so an attribute
 * outside the WordprocessingML namespace would serialise differently. (The
 * displaced copy is written with the `w` prefix, so a rebinding in it does
 * not reach the record.) Pinned before the record's construction moved to
 * docx-core's emitter.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1911
 */
describe('the paragraph-mark run-property change record of a joined final paragraph (#1911)', () => {
  const W14_NS = 'http://schemas.microsoft.com/office/word/2010/wordml';
  const OTHER_NS = 'urn:example:not-wml';
  const XMLNS_NS = 'http://www.w3.org/2000/xmlns/';
  const namespaceLabel = (uri: string | null): string =>
    uri === W_NS ? 'W' : uri === XMLNS_NS ? 'xmlns' : String(uri);
  const elementChildren = (element: Element): Element[] =>
    Array.from(element.childNodes).filter((node): node is Element => node.nodeType === 1);
  /** Shape and exact text of every WordprocessingML `rPrChange` in `word/footer1.xml`. */
  const records = async (document: Buffer): Promise<{ shapes: string[]; texts: string[] }> => {
    const xml = (await (await DocxArchive.load(document)).getFile('word/footer1.xml'))!;
    const close = '</w:rPrChange>';
    const texts: string[] = [];
    for (let start = xml.indexOf('<w:rPrChange'); start >= 0; start = xml.indexOf('<w:rPrChange', start + 1)) {
      texts.push(xml.slice(start, xml.indexOf(close, start) + close.length));
    }
    return {
      shapes: Array.from(parseXml(xml).getElementsByTagNameNS(W_NS, 'rPrChange')).map((record) => [
        `${(record.parentNode as Element).nodeName}>${record.nodeName}`,
        ...Array.from(record.attributes, (attribute) =>
          `${attribute.name}=${attribute.value}{${namespaceLabel(attribute.namespaceURI)}}`),
        '|',
        ...elementChildren(record).flatMap((snapshot) => [
          snapshot.nodeName,
          ...elementChildren(snapshot).map((child) => `${child.nodeName}{${namespaceLabel(child.namespaceURI)}}`),
        ]),
      ].join(' ')),
      texts,
    };
  };
  const glyphs = `<w:b/><w14:ligatures xmlns:w14="${W14_NS}" w14:val="standard"/><o:rPrChange xmlns:o="${OTHER_NS}"/>`;
  const finalParagraph = (text: string, mark: string): string =>
    `<w:p><w:pPr><w:jc w:val="center"/>${mark}</w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
  /**
   * Footer0 on section 0, a boxed footer1 on section 1, and a final section
   * that inherits footer1 where section 1's boundary exists. `removed`
   * drops the boundary in the revision: footer1's final paragraph is then
   * the deleted half and footer0's copied final paragraph the inserted half;
   * `inserted` adds it, and the halves swap.
   */
  const pair = (footer0Mark: string, footer1Mark: string, direction: 'removed' | 'inserted'): Promise<[Buffer, Buffer]> => {
    const root = (content: string): string =>
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:ftr xmlns:w="${W_NS}" xmlns:v="urn:schemas-microsoft-com:vml">${content}</w:ftr>`;
    const footer0: Part = { id: 'rIdFooter0', kind: 'footer', target: 'footer0.xml', xml: root(finalParagraph('Base footer', footer0Mark)) };
    const footer1: Part = {
      id: 'rIdFooter1', kind: 'footer', target: 'footer1.xml',
      xml: root('<w:p><w:r><w:pict><v:shape id="box1" style="width:200pt;height:40pt"><v:textbox><w:txbxContent>' +
        `${paragraph('Removed box')}</w:txbxContent></v:textbox></v:shape></w:pict></w:r></w:p>` +
        finalParagraph('Removed footer line', footer1Mark)),
    };
    const head = paragraph('Intro') + sectionParagraph('Zero end', reference('footer', 'rIdFooter0')) + paragraph('One body');
    const withBoundary = packageWith(head + sectionParagraph('One end', reference('footer', 'rIdFooter1')) + paragraph('Two'), '<w:sectPr/>', [footer0, footer1]);
    const withoutBoundary = packageWith(head + paragraph('One end') + paragraph('Two'), '<w:sectPr/>', [footer0]);
    return Promise.all(direction === 'removed' ? [withBoundary, withoutBoundary] : [withoutBoundary, withBoundary]);
  };
  const attributes = 'w:id=26{W} w:author=Comparison{W} w:date=2026-11-10T00:00:00Z{W}';
  const attributesText = 'w:id="26" w:author="Comparison" w:date="2026-11-10T00:00:00Z"';
  const glyphShapes = `w:b{W} w14:ligatures{${W14_NS}} o:rPrChange{${OTHER_NS}}`;
  const glyphRecord = (declaration: string): string =>
    `<w:rPrChange ${declaration}${attributesText}><w:rPr>${glyphs}</w:rPr></w:rPrChange>`;
  const CASES: ReadonlyArray<{
    label: string; direction: 'removed' | 'inserted'; footer0Mark: string; footer1Mark: string; shapes: string[]; texts: string[];
  }> = [
    {
      label: 'a removed boundary, marks that format differently',
      direction: 'removed', footer0Mark: '<w:rPr><w:i/></w:rPr>', footer1Mark: `<w:rPr>${glyphs}</w:rPr>`,
      shapes: [`w:rPr>w:rPrChange ${attributes} | w:rPr ${glyphShapes}`],
      texts: [glyphRecord('')],
    },
    {
      label: 'a removed boundary, an inserted half whose mark has no formatting',
      direction: 'removed', footer0Mark: '', footer1Mark: `<w:rPr>${glyphs}</w:rPr>`,
      shapes: [`w:rPr>w:rPrChange ${attributes} | w:rPr ${glyphShapes}`],
      texts: [glyphRecord('')],
    },
    {
      label: 'a removed boundary, a deleted half whose mark has no formatting (empty snapshot)',
      direction: 'removed', footer0Mark: '<w:rPr><w:i/></w:rPr>', footer1Mark: '',
      shapes: [`w:rPr>w:rPrChange ${attributes} | w:rPr`],
      texts: [`<w:rPrChange ${attributesText}><w:rPr/></w:rPrChange>`],
    },
    {
      label: 'an inserted boundary, marks that format differently',
      direction: 'inserted', footer0Mark: `<w:rPr>${glyphs}</w:rPr>`, footer1Mark: '<w:rPr><w:i/></w:rPr>',
      shapes: [`w:rPr>w:rPrChange ${attributes} | w:rPr ${glyphShapes}`],
      texts: [glyphRecord('')],
    },
    {
      // The inserted half is footer1's own paragraph, kept as written, so
      // the record goes under its `x:rPr`.
      label: 'an inserted boundary, an inserted half whose mark rebinds w',
      direction: 'inserted', footer0Mark: `<w:rPr>${glyphs}</w:rPr>`, footer1Mark: `<x:rPr xmlns:x="${W_NS}" xmlns:w="${OTHER_NS}"><x:i/></x:rPr>`,
      shapes: [`x:rPr>w:rPrChange xmlns:w=${W_NS}{xmlns} ${attributes} | w:rPr ${glyphShapes}`],
      texts: [glyphRecord(`xmlns:w="${W_NS}" `)],
    },
  ];
  for (const { label, direction, footer0Mark, footer1Mark, shapes, texts } of CASES) {
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.30
    test(`pins the record of ${label}`, async () => {
      const [original, revised] = await pair(footer0Mark, footer1Mark, direction);
      const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);
      expect(await records(result.document)).toEqual({ shapes, texts });
    });
  }
});

/**
 * Characterisation of the `w:pPrChange` record built when a carried footer's
 * final paragraph is joined to the final paragraph of the displaced story
 * copied into it (`joinReplacementFinalParagraph`, #1454): the deleted
 * half's paragraph properties, without its mark's `w:rPr`, become the
 * record's snapshot on the joined paragraph's `w:pPr` when they differ from
 * the inserted half's. Neither half may carry a `w:sectPr` or a pending
 * `w:pPrChange`; then no record is built. Each case pins the record's
 * parent, name, every attribute in order with its namespace and value, the
 * snapshot's children and the exact serialised record. No case here places
 * a record where `w` is bound to another namespace: in the case with an
 * `x:pPr` that rebinds `w`, the record goes into a `w:pPr` the comparison
 * adds. These cases do not show that no input can place a record there.
 * Each schema-invalid case also pins a digest of the whole result outside
 * the records' content. Every case pins output that the record's
 * construction through docx-core's `createPropertyChangeRecord` leaves
 * unchanged.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1911
 */
describe('the paragraph-property change record of a joined final paragraph (#1911)', () => {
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
  /** Shape and exact text of every WordprocessingML `pPrChange` in `word/footer1.xml`. */
  const records = async (document: Buffer): Promise<{ shapes: string[]; texts: string[] }> => {
    const xml = (await (await DocxArchive.load(document)).getFile('word/footer1.xml'))!;
    return {
      shapes: Array.from(parseXml(xml).getElementsByTagNameNS(W_NS, 'pPrChange')).map((record) => [
        `${(record.parentNode as Element).nodeName}>${record.nodeName}`,
        ...Array.from(record.attributes, (attribute) =>
          `${attribute.name}=${attribute.value}{${namespaceLabel(attribute.namespaceURI)}}`),
        '|',
        ...elementChildren(record).flatMap((snapshot) => [
          snapshot.nodeName,
          ...elementChildren(snapshot).map((child) => `${child.nodeName}{${namespaceLabel(child.namespaceURI)}}`),
        ]),
      ].join(' ')),
      texts: recordTexts(xml),
    };
  };
  /** A final paragraph with the given `w:pPr` (or other properties element) markup. */
  const finalParagraph = (text: string, properties: string): string =>
    `<w:p>${properties}<w:r><w:t>${text}</w:t></w:r></w:p>`;
  /**
   * Footer0 on section 0, a boxed footer1 on section 1, and a final section
   * that inherits footer1 where section 1's boundary exists. `removed`
   * drops the boundary in the revision: footer1's final paragraph is then
   * the deleted half and footer0's copied final paragraph the inserted half;
   * `inserted` adds it, and the halves swap.
   */
  const pair = (footer0Properties: string, footer1Properties: string, direction: 'removed' | 'inserted'): Promise<[Buffer, Buffer]> => {
    const root = (content: string): string =>
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:ftr xmlns:w="${W_NS}" xmlns:v="urn:schemas-microsoft-com:vml">${content}</w:ftr>`;
    const footer0: Part = { id: 'rIdFooter0', kind: 'footer', target: 'footer0.xml', xml: root(finalParagraph('Base footer', footer0Properties)) };
    const footer1: Part = {
      id: 'rIdFooter1', kind: 'footer', target: 'footer1.xml',
      xml: root('<w:p><w:r><w:pict><v:shape id="box1" style="width:200pt;height:40pt"><v:textbox><w:txbxContent>' +
        `${paragraph('Removed box')}</w:txbxContent></v:textbox></v:shape></w:pict></w:r></w:p>` +
        finalParagraph('Removed footer line', footer1Properties)),
    };
    const head = paragraph('Intro') + sectionParagraph('Zero end', reference('footer', 'rIdFooter0')) + paragraph('One body');
    const withBoundary = packageWith(head + sectionParagraph('One end', reference('footer', 'rIdFooter1')) + paragraph('Two'), '<w:sectPr/>', [footer0, footer1]);
    const withoutBoundary = packageWith(head + paragraph('One end') + paragraph('Two'), '<w:sectPr/>', [footer0]);
    return Promise.all(direction === 'removed' ? [withBoundary, withoutBoundary] : [withoutBoundary, withBoundary]);
  };
  const wide = '<w:pStyle w:val="Heading1"/><w:keepNext/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>' +
    '<w:pBdr><w:top w:val="single" w:sz="4" w:space="1" w:color="auto"/></w:pBdr><w:tabs><w:tab w:val="left" w:pos="720"/></w:tabs>' +
    '<w:spacing w:after="120"/><w:ind w:left="720"/><w:jc w:val="both"/><w:outlineLvl w:val="0"/>' +
    `<w14:extra xmlns:w14="${W14_NS}" w14:val="1"/><o:extra xmlns:o="${OTHER_NS}"/>`;
  const wideShapes = `w:pStyle{W} w:keepNext{W} w:numPr{W} w:pBdr{W} w:tabs{W} w:spacing{W} w:ind{W} w:jc{W} w:outlineLvl{W} w14:extra{${W14_NS}} o:extra{${OTHER_NS}}`;
  const attributes = (id: number): string => `w:id=${id}{W} w:author=Comparison{W} w:date=2026-11-10T00:00:00Z{W}`;
  const attributesText = (id: number): string => `w:id="${id}" w:author="Comparison" w:date="2026-11-10T00:00:00Z"`;
  const right = '<w:pPr><w:jc w:val="right"/></w:pPr>';
  const CASES: ReadonlyArray<{
    label: string; direction: 'removed' | 'inserted'; footer0: string; footer1: string; shapes: string[]; texts: string[];
  }> = [
    {
      // The mark's own record is allocated first.
      label: 'a removed boundary, a deleted half with a wide range of properties and a formatted mark',
      direction: 'removed', footer0: '<w:pPr><w:jc w:val="center"/></w:pPr>', footer1: `<w:pPr>${wide}<w:rPr><w:b/></w:rPr></w:pPr>`,
      shapes: [`w:pPr>w:pPrChange ${attributes(27)} | w:pPr ${wideShapes}`],
      texts: [`<w:pPrChange ${attributesText(27)}><w:pPr>${wide}</w:pPr></w:pPrChange>`],
    },
    {
      label: 'an inserted boundary, a deleted half with a wide range of properties and a formatted mark',
      direction: 'inserted', footer0: `<w:pPr>${wide}<w:rPr><w:b/></w:rPr></w:pPr>`, footer1: '<w:pPr><w:jc w:val="center"/></w:pPr>',
      shapes: [`w:pPr>w:pPrChange ${attributes(27)} | w:pPr ${wideShapes}`],
      texts: [`<w:pPrChange ${attributesText(27)}><w:pPr>${wide}</w:pPr></w:pPrChange>`],
    },
    {
      label: 'a removed boundary, an inserted half without properties',
      direction: 'removed', footer0: '', footer1: right,
      shapes: [`w:pPr>w:pPrChange ${attributes(26)} | w:pPr w:jc{W}`],
      texts: [`<w:pPrChange ${attributesText(26)}><w:pPr><w:jc w:val="right"/></w:pPr></w:pPrChange>`],
    },
    {
      label: 'a removed boundary, a deleted half without properties (empty snapshot)',
      direction: 'removed', footer0: right, footer1: '',
      shapes: [`w:pPr>w:pPrChange ${attributes(26)} | w:pPr`],
      texts: [`<w:pPrChange ${attributesText(26)}><w:pPr/></w:pPrChange>`],
    },
    {
      label: 'a removed boundary, a deleted half with empty properties (empty snapshot)',
      direction: 'removed', footer0: right, footer1: '<w:pPr/>',
      shapes: [`w:pPr>w:pPrChange ${attributes(26)} | w:pPr`],
      texts: [`<w:pPrChange ${attributesText(26)}><w:pPr/></w:pPrChange>`],
    },
    {
      // The comparison does not take the x:pPr for the inserted half's
      // properties; it adds a w:pPr of its own, which receives the record.
      label: 'an inserted boundary, an inserted half whose x:pPr rebinds w',
      direction: 'inserted', footer0: right, footer1: `<x:pPr xmlns:x="${W_NS}" xmlns:w="${OTHER_NS}"><x:jc x:val="center"/></x:pPr>`,
      shapes: [`w:pPr>w:pPrChange ${attributes(26)} | w:pPr w:jc{W}`],
      texts: [`<w:pPrChange ${attributesText(26)}><w:pPr><w:jc w:val="right"/></w:pPr></w:pPrChange>`],
    },
    {
      // Likewise the deleted half's x:pPr is not taken for its properties.
      label: 'a removed boundary, a deleted half whose properties use the prefix x',
      direction: 'removed', footer0: right, footer1: `<x:pPr xmlns:x="${W_NS}"><x:jc x:val="center"/><x:rPr><x:b/></x:rPr></x:pPr>`,
      shapes: [`w:pPr>w:pPrChange ${attributes(26)} | w:pPr`],
      texts: [`<w:pPrChange ${attributesText(26)}><w:pPr/></w:pPrChange>`],
    },
    {
      label: 'a removed boundary, a deleted half with a section break (no record)',
      direction: 'removed', footer0: right, footer1: '<w:pPr><w:jc w:val="center"/><w:sectPr><w:pgSz w:w="12240" w:h="15840"/></w:sectPr></w:pPr>',
      shapes: [], texts: [],
    },
    {
      // The deleted half's own record stays; no new record is built.
      label: 'a removed boundary, a deleted half with a pending w:pPrChange',
      direction: 'removed', footer0: right, footer1: '<w:pPr><w:jc w:val="center"/><w:pPrChange w:id="90" w:author="Earlier" w:date="2025-01-01T00:00:00Z"><w:pPr><w:jc w:val="left"/></w:pPr></w:pPrChange></w:pPr>',
      shapes: ['w:pPr>w:pPrChange w:id=90{W} w:author=Earlier{W} w:date=2025-01-01T00:00:00Z{W} | w:pPr w:jc{W}'],
      texts: ['<w:pPrChange w:id="90" w:author="Earlier" w:date="2025-01-01T00:00:00Z"><w:pPr><w:jc w:val="left"/></w:pPr></w:pPrChange>'],
    },
  ];
  for (const { label, direction, footer0, footer1, shapes, texts } of CASES) {
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
    test(`pins the record of ${label}`, async () => {
      const [original, revised] = await pair(footer0, footer1, direction);
      const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);
      expect(await records(result.document)).toEqual({ shapes, texts });
    });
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
  // Schema-invalid paragraph properties on the deleted half (see each case).
  // `joinReplacementFinalParagraph` copies into the record's snapshot every
  // child of the deleted half's w:pPr but a WordprocessingML `rPr`, matched
  // by namespace and local name, so the snapshot keeps a `w:rPrChange`
  // placed directly in `w:pPr` and the foreign elements named `w:rPr`,
  // `w:sectPr`, `w:pPrChange` and `w:rPrChange`. The deleted half's
  // properties do not survive the join anywhere else: Reject All restores
  // those children from the snapshot, and a `w:id` they carry stays in the
  // part.
  const INVALID: ReadonlyArray<{ label: string; footer1: string; shapes: string[]; texts: string[]; outside: string }> = [
    {
      // CT_PPr (wml.xsd) admits `w:rPrChange` only inside its `w:rPr`
      // (CT_ParaRPr), never as a direct child of `w:pPr`.
      label: 'a WordprocessingML w:rPrChange directly in w:pPr',
      footer1: '<w:pPr><w:jc w:val="center"/><w:rPrChange w:id="5" w:author="Earlier" w:date="2025-01-01T00:00:00Z"><w:rPr/></w:rPrChange></w:pPr>',
      shapes: [`w:pPr>w:pPrChange ${attributes(26)} | w:pPr w:jc{W} w:rPrChange{W}`],
      texts: [`<w:pPrChange ${attributesText(26)}><w:pPr><w:jc w:val="center"/><w:rPrChange w:id="5" w:author="Earlier" w:date="2025-01-01T00:00:00Z"><w:rPr/></w:rPrChange></w:pPr></w:pPrChange>`],
      outside: '2070def5f408f6ae2890ad92a35ec1a362ed9f4f6721142c36559d5b639d3b22',
    },
    {
      // CT_PPr (wml.xsd) has no wildcard: elements named w:rPr, w:sectPr,
      // w:pPrChange and w:rPrChange whose `w` is bound to another namespace
      // are not WordprocessingML elements and are not allowed there.
      label: 'elements named w:rPr, w:sectPr, w:pPrChange and w:rPrChange in another namespace',
      footer1: `<w:pPr><w:jc w:val="center"/><w:rPr xmlns:w="${OTHER_NS}"/><w:sectPr xmlns:w="${OTHER_NS}"/><w:pPrChange xmlns:w="${OTHER_NS}"/><w:rPrChange xmlns:w="${OTHER_NS}"/></w:pPr>`,
      shapes: [`w:pPr>w:pPrChange ${attributes(26)} | w:pPr w:jc{W} w:rPr{${OTHER_NS}} w:sectPr{${OTHER_NS}} w:pPrChange{${OTHER_NS}} w:rPrChange{${OTHER_NS}}`],
      texts: [`<w:pPrChange ${attributesText(26)}><w:pPr><w:jc w:val="center"/><w:rPr xmlns:w="${OTHER_NS}"><w:del xmlns:w="${W_NS}" w:id="22" w:author="Comparison" w:date="2026-11-10T00:00:00Z"/></w:rPr><w:sectPr xmlns:w="${OTHER_NS}"/><w:pPrChange xmlns:w="${OTHER_NS}"/><w:rPrChange xmlns:w="${OTHER_NS}"/></w:pPr></w:pPrChange>`],
      outside: '2070def5f408f6ae2890ad92a35ec1a362ed9f4f6721142c36559d5b639d3b22',
    },
  ];
  for (const { label, footer1, shapes, texts, outside } of INVALID) {
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
    test(`pins the record of a removed boundary whose deleted half has ${label}`, async () => {
      const [original, revised] = await pair(right, footer1, 'removed');
      const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);
      expect(await records(result.document)).toEqual({ shapes, texts });
      expect(await outsideRecordContent(result.document)).toBe(outside);
    });
  }
});

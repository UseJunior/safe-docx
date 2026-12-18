import { DocxArchive, parseXml } from '@usejunior/docx-core';
import { buildDocxFromBodyXml, FIELD_INSTRUCTIONS, simpleField } from './ooxml-fixtures.js';
import { extractRoundTripComparisonText } from '../fieldComparisonSemantics.js';
import { resolveEffectiveStoryBindings } from '../tagged/effectiveStoryBindings.js';

const R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const FOOTER_RELATIONSHIP = `${R_NS}/footer`;
const PACKAGE_REL_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

/**
 * A one-section document whose `sectPr` selects a default footer carrying
 * `footerText`; `null` builds the same body with no footer at all.
 *
 * The pair (footer present, footer removed) is the smallest removed-story
 * input: since #754 the redline marks the footer's content as a tracked
 * deletion and reports nothing in `unrepresentedChanges` for it. Use
 * `buildDocxWithTitlePage` for an input that stays unrepresented.
 */
export async function buildDocxWithDefaultFooter(
  bodyText: string,
  footerText: string | null,
): Promise<Buffer> {
  const body = `<w:p><w:r><w:t>${bodyText}</w:t></w:r></w:p>`;
  const base = await buildDocxFromBodyXml(body, [], { namespaces: { r: R_NS } });
  if (footerText === null) return base;
  const archive = await DocxArchive.load(base);
  archive.setDocumentXml((await archive.getDocumentXml()).replace(
    '<w:sectPr/>',
    '<w:sectPr><w:footerReference w:type="default" r:id="rIdFooter"/></w:sectPr>',
  ));
  archive.setFile(
    'word/_rels/document.xml.rels',
    `<Relationships xmlns="${PACKAGE_REL_NS}"><Relationship Id="rIdFooter" Type="${FOOTER_RELATIONSHIP}" Target="footer1.xml"/></Relationships>`,
  );
  archive.setFile(
    'word/footer1.xml',
    `<?xml version="1.0"?><w:ftr xmlns:w="${W_NS}"><w:p><w:r><w:t>${footerText}</w:t></w:r></w:p></w:ftr>`,
  );
  return archive.save();
}

/**
 * A one-section document whose `sectPr` turns a distinct first page
 * (`w:titlePg`) on or off.
 *
 * Turning it on is the smallest input on which `compareDocuments` reports a
 * non-empty `unrepresentedChanges` (#1029): the `w:sectPrChange` snapshot
 * holds the original properties, which have no `w:titlePg`, and Word's Reject
 * All applies a snapshot property by property, keeping a live property the
 * snapshot omits. The difference is therefore reported as
 * `{ scope: 'section', kind: 'changed' }` (#1181). A page-size change no
 * longer serves: its snapshot names every live attribute, so it is
 * represented.
 */
export async function buildDocxWithTitlePage(
  bodyText: string,
  titlePage: boolean,
): Promise<Buffer> {
  const body = `<w:p><w:r><w:t>${bodyText}</w:t></w:r></w:p>`;
  const archive = await DocxArchive.load(await buildDocxFromBodyXml(body));
  archive.setDocumentXml((await archive.getDocumentXml()).replace(
    '<w:sectPr/>',
    `<w:sectPr><w:pgSz w:w="12240" w:h="15840"/>${titlePage ? '<w:titlePg/>' : ''}</w:sectPr>`,
  ));
  return archive.save();
}

/**
 * A page-number footer as Word writes it: a bare simple field, which a reader
 * evaluates whether or not it caches a result, and a simple field holding a
 * cached result.
 */
export const PAGE_NUMBER_FOOTER_PARAGRAPH =
  '<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:t xml:space="preserve">Page </w:t></w:r>' +
  `${simpleField(FIELD_INSTRUCTIONS.PAGE)}<w:r><w:t xml:space="preserve"> of </w:t></w:r>` +
  `${simpleField(FIELD_INSTRUCTIONS.NUMPAGES, '3')}</w:p>`;

/** {@link PAGE_NUMBER_FOOTER_PARAGRAPH} as a footer part. */
export const PAGE_NUMBER_FOOTER_XML =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:ftr xmlns:w="${W_NS}">` +
  `${PAGE_NUMBER_FOOTER_PARAGRAPH}</w:ftr>`;

/**
 * Three paragraphs, `One`, `Two` and `Three`. With `footerXml`, `One` ends a
 * section that selects that default footer and `Two` ends a section with no
 * references, which inherits it, so all three sections show the footer; with
 * `null`, the three paragraphs form one section with no footer.
 */
export async function buildThreeSectionsFooterOnFirst(footerXml: string | null): Promise<Buffer> {
  const paragraph = (text: string, sectPr = ''): string =>
    `<w:p>${sectPr ? `<w:pPr>${sectPr}</w:pPr>` : ''}<w:r><w:t>${text}</w:t></w:r></w:p>`;
  if (footerXml === null) {
    return buildDocxFromBodyXml(paragraph('One') + paragraph('Two') + paragraph('Three'));
  }
  const archive = await DocxArchive.load(await buildDocxFromBodyXml(
    paragraph('One', '<w:sectPr><w:footerReference w:type="default" r:id="rIdFooter"/></w:sectPr>') +
      paragraph('Two', '<w:sectPr/>') +
      paragraph('Three'),
    [],
    { namespaces: { r: R_NS } },
  ));
  archive.setFile(
    'word/_rels/document.xml.rels',
    `<Relationships xmlns="${PACKAGE_REL_NS}"><Relationship Id="rIdFooter" Type="${FOOTER_RELATIONSHIP}" Target="footer1.xml"/></Relationships>`,
  );
  archive.setFile('word/footer1.xml', footerXml);
  return archive.save();
}

/**
 * What the footers of a projected package show: per displayed footer slot
 * (`<section>:<role>`), its visible text and the field instructions left live
 * in it (each `w:fldSimple` instruction and complex-field `w:instrText`,
 * trimmed). A slot with no part reads as blank.
 */
export async function shownFooterSlots(buffer: Buffer, project: (xml: string) => string): Promise<string[]> {
  const archive = await DocxArchive.load(buffer);
  const bindings = resolveEffectiveStoryBindings({
    documentXml: project(await archive.getDocumentXml()),
    relationshipsXml: await archive.getFile('word/_rels/document.xml.rels'),
  });
  const shown: string[] = [];
  for (const slot of bindings.slots) {
    if (!slot.displayed || slot.kind !== 'footer') continue;
    const xml = slot.targetPath ? await archive.getFile(slot.targetPath) : null;
    const projected = xml === null ? null : project(xml);
    const footer = projected === null ? null : parseXml(projected);
    const text = projected === null ? '' : extractRoundTripComparisonText(projected).trim();
    const fields = footer
      ? [
        ...Array.from(footer.getElementsByTagNameNS(W_NS, 'fldSimple'))
          .map((field) => field.getAttributeNS(W_NS, 'instr') ?? ''),
        ...Array.from(footer.getElementsByTagNameNS(W_NS, 'instrText')).map((element) => element.textContent ?? ''),
      ].map((instruction) => instruction.trim())
      : [];
    shown.push(`${slot.sectionOrdinal}:${slot.role}=${JSON.stringify(text)} fields=[${fields.join(',')}]`);
  }
  return shown;
}

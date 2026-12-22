/**
 * The checks that decide which section, header and footer changes are listed
 * as unrepresented look past the ids Word writes on save (`w:rsid*`), and hold
 * a header or footer slot whose story is the same in both inputs to what the
 * finished redline shows there.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.5
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
 * @see https://github.com/UseJunior/safe-docx/issues/1984
 */

import { describe, expect, test } from 'vitest';
import { DocxArchive, OOXML, parseXml } from '@usejunior/docx-core';
import { buildDocxFromBodyXml, buildDocxWithDefaultStoryXml } from '../testing/ooxml-fixtures.js';
import { detectUnrepresentedChanges, subtractRepresentedPackageChanges } from './unrepresentedChanges.js';
import { isRsidAttribute } from './wordSaveMarkers.js';

const W_NS = OOXML.W_NS;
const RELATIONSHIPS_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const BODY = '<w:p><w:r><w:t>Body text.</w:t></w:r></w:p>';
const PAGE = '<w:pgSz w:w="12240" w:h="15840"/>';
const HEADER = { scope: 'header', kind: 'changed', sectionIndex: 0, role: 'default' } as const;
const REVISION = 'w:author="Comparison" w:date="2026-12-21T00:00:00Z"';

const paragraph = (content: string, attributes = ''): string => `<w:p${attributes}>${content}</w:p>`;
const run = (text: string): string => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const deleted = (id: number, text: string): string =>
  `<w:del w:id="${id}" ${REVISION}><w:r><w:delText xml:space="preserve">${text}</w:delText></w:r></w:del>`;
const inserted = (id: number, text: string): string => `<w:ins w:id="${id}" ${REVISION}>${run(text)}</w:ins>`;

const withHeader = async (header: string): Promise<DocxArchive> =>
  DocxArchive.load(await buildDocxWithDefaultStoryXml(BODY, 'header', header));

/** As {@link withHeader}, with a styles part holding `styles` (the children of `w:styles`). */
async function withHeaderAndStyles(header: string, styles: string): Promise<DocxArchive> {
  const archive = await withHeader(header);
  archive.setFile('word/_rels/document.xml.rels', (await archive.getFile('word/_rels/document.xml.rels'))!.replace(
    '</Relationships>',
    `<Relationship Id="rIdStyles" Type="${RELATIONSHIPS_NS}/styles" Target="styles.xml"/></Relationships>`,
  ));
  archive.setFile('[Content_Types].xml', (await archive.getFile('[Content_Types].xml'))!.replace(
    '</Types>',
    '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>',
  ));
  archive.setFile('word/styles.xml', `<w:styles xmlns:w="${W_NS}">${styles}</w:styles>`);
  return archive;
}

/** The checks compare archives as their parts read, so each one is saved and loaded again. */
const reloaded = async (archive: DocxArchive): Promise<DocxArchive> => DocxArchive.load(await archive.save());

describe('isRsidAttribute', () => {
  const attribute = (set: (element: Element) => void, name: string): Attr => {
    const element = parseXml(`<w:p xmlns:w="${W_NS}" xmlns:x="urn:example:extension"/>`).documentElement!;
    set(element);
    return Array.from(element.attributes).find((candidate) => candidate.name === name)!;
  };

  test('reads a WordprocessingML revision-save id, in its namespace or set by its qualified name alone', () => {
    expect(isRsidAttribute(attribute((element) => element.setAttributeNS(W_NS, 'w:rsidR', '00AA0001'), 'w:rsidR'))).toBe(true);
    const unqualified = attribute((element) => element.setAttribute('w:rsidRDefault', '00AA0001'), 'w:rsidRDefault');
    expect(unqualified.namespaceURI).toBeNull();
    expect(isRsidAttribute(unqualified)).toBe(true);
  });

  test('leaves an attribute of another namespace, or with no prefix, as data', () => {
    expect(isRsidAttribute(attribute((element) => element.setAttributeNS('urn:example:extension', 'x:rsidR', '1'), 'x:rsidR'))).toBe(false);
    expect(isRsidAttribute(attribute((element) => element.setAttribute('rsidR', '1'), 'rsidR'))).toBe(false);
  });
});

describe('detectUnrepresentedChanges looks past revision-save ids', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.6.17
  test('in the section properties', async () => {
    const section = (session: string): Promise<DocxArchive> => buildDocxFromBodyXml(BODY).then(async (docx) => {
      const archive = await DocxArchive.load(docx);
      archive.setDocumentXml((await archive.getDocumentXml())
        .replace('<w:sectPr/>', `<w:sectPr w:rsidR="${session}" w:rsidSect="${session}">${PAGE}</w:sectPr>`));
      return reloaded(archive);
    });
    expect(await detectUnrepresentedChanges(await section('00AA0001'), await section('00BB0002'))).toEqual([]);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  test('in a header story, while its text still counts', async () => {
    const header = (session: string, text = 'Draft'): Promise<DocxArchive> =>
      withHeader(paragraph(`<w:r w:rsidRPr="${session}"><w:t>${text}</w:t></w:r>`, ` w:rsidR="${session}" w:rsidRDefault="${session}"`));
    expect(await detectUnrepresentedChanges(await header('00AA0001'), await header('00BB0002'))).toEqual([]);
    expect(await detectUnrepresentedChanges(await header('00AA0001'), await header('00AA0001', 'Final'))).toEqual([HEADER]);
  });
});

describe('subtractRepresentedPackageChanges and a header slot whose story is the same in both inputs', () => {
  const subtract = async (compared: string, changes: Parameters<typeof subtractRepresentedPackageChanges>[0]['changes'] = []) => {
    const draft = await withHeader(paragraph(run('Draft')));
    return subtractRepresentedPackageChanges({
      original: { archive: draft },
      revised: { archive: await withHeader(paragraph(run('Draft'))) },
      compared: { archive: await withHeader(compared) },
      changes,
      alike: [HEADER],
      scopes: new Set(['header']),
    });
  };

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  test('is not listed when the redline shows that story in both projections', async () => {
    expect(await subtract(paragraph(run('Draft')))).toEqual([]);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  test('is listed when only Reject All shows another story there', async () => {
    expect(await subtract(paragraph(run('Draft') + deleted(1, ' gone')))).toEqual([HEADER]);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  test('is listed when only Accept All shows another story there', async () => {
    expect(await subtract(paragraph(run('Draft') + inserted(1, ' added')))).toEqual([HEADER]);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  test('is checked when no section, header or footer change is listed beside it', async () => {
    const outOfScope = { scope: 'footer', kind: 'changed', sectionIndex: 0, role: 'default' } as const;
    const draft = await withHeader(paragraph(run('Draft')));
    expect(await subtractRepresentedPackageChanges({
      original: { archive: draft },
      revised: { archive: draft },
      compared: { archive: await withHeader(paragraph(run('Draft') + deleted(1, ' gone'))) },
      changes: [outOfScope],
      alike: [HEADER],
      scopes: new Set(['header']),
    })).toEqual([outOfScope, HEADER]);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  // @conformance ECMA-376 edition 5, Part 1 § 17.6.17
  test('is listed when the redline has another number of sections, so no slot can be aligned', async () => {
    const draft = await withHeader(paragraph(run('Draft')));
    const twoSections = await withHeader(paragraph(run('Draft')));
    twoSections.setDocumentXml((await twoSections.getDocumentXml()).replace(
      '<w:body>',
      `<w:body><w:p><w:pPr><w:sectPr>${PAGE}</w:sectPr></w:pPr>${run('First section.')}</w:p>`,
    ));
    expect(await subtractRepresentedPackageChanges({
      original: { archive: draft },
      revised: { archive: draft },
      compared: { archive: await reloaded(twoSections) },
      changes: [],
      alike: [HEADER],
      scopes: new Set(['header']),
    })).toEqual([HEADER]);
  });
});

describe('subtractRepresentedPackageChanges looks past revision-save ids in the styles a header is read with', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  // @conformance ECMA-376 edition 5, Part 1 § 17.7.4.17
  test('a tracked header edit is represented though only the revised styles carry revision-save ids', async () => {
    const style = (attributes: string): string =>
      `<w:style w:type="paragraph" w:styleId="Header"${attributes}><w:name w:val="header"/><w:rPr><w:b/></w:rPr></w:style>`;
    const plainStyles = style('');
    const stampedStyles = style(' w:rsidR="00BB0002" w:rsidRDefault="00BB0002"');
    const header = (content: string): string => paragraph(`<w:pPr><w:pStyle w:val="Header"/></w:pPr>${content}`);
    expect(await subtractRepresentedPackageChanges({
      original: { archive: await reloaded(await withHeaderAndStyles(header(run('Draft')), plainStyles)) },
      revised: { archive: await reloaded(await withHeaderAndStyles(header(run('Final')), stampedStyles)) },
      compared: { archive: await reloaded(await withHeaderAndStyles(header(deleted(1, 'Draft') + inserted(2, 'Final')), stampedStyles)) },
      changes: [HEADER],
      scopes: new Set(['header']),
    })).toEqual([]);
  });
});

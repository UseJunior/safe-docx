import { describe, expect, test } from 'vitest';
import JSZip from 'jszip';
import { DocxDocument } from './document.js';
import { DocxZip } from './zip.js';
import { parseXml } from './xml.js';
import { DocxArchive } from '../shared/docx/DocxArchive.js';
import { createRevisionContext } from './track-changes-emitter.js';
import { collectRevisionFidelityParts, assertRevisionFidelity } from './revision_fidelity.js';
import {
  CONVENTIONAL_DOCX_PART_PATHS,
  findRelatedPartPathInRelationships,
  relationshipTargetFrom,
  resolveDocxPartPaths,
  resolveDocxPartPathsSync,
  siblingPartPath,
} from './part-paths.js';

// #1645: docx-core read and wrote the main document, styles, numbering and
// other parts at fixed ZIP paths while comparison found them through
// relationships, so in a package with other part names accept/reject never
// saw the comparison's definition records.

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const PKG_REL = 'http://schemas.openxmlformats.org/package/2006/relationships';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const STRICT_REL = 'http://purl.oclc.org/ooxml/officeDocument/relationships';
const XML_DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const REV = (id: number) => `w:id="${id}" w:author="Comparison" w:date="2026-01-01T00:00:00Z"`;

const STYLES_XML =
  `${XML_DECL}<w:styles xmlns:w="${W}">` +
  '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>' +
  '<w:style w:type="character" w:styleId="Strong"><w:name w:val="Strong"/>' +
  `<w:rPr><w:b/><w:rPrChange ${REV(9001)}><w:rPr><w:i/></w:rPr></w:rPrChange></w:rPr></w:style>` +
  '</w:styles>';

const NUMBERING_XML =
  `${XML_DECL}<w:numbering xmlns:w="${W}">` +
  '<w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/>' +
  '<w:lvlText w:val="%1."/>' +
  `<w:pPr><w:ind w:left="2880" w:hanging="720"/><w:pPrChange ${REV(9002)}><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:pPrChange></w:pPr>` +
  '</w:lvl></w:abstractNum>' +
  '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>' +
  '</w:numbering>';

const COMMENTS_XML =
  `${XML_DECL}<w:comments xmlns:w="${W}">` +
  '<w:comment w:id="0" w:author="Reviewer" w:initials="R"><w:p><w:r><w:t>Existing note</w:t></w:r></w:p></w:comment>' +
  '</w:comments>';

const FOOTNOTES_XML =
  `${XML_DECL}<w:footnotes xmlns:w="${W}">` +
  '<w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>' +
  '<w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>' +
  '<w:footnote w:id="1"><w:p><w:r><w:t>Relocated footnote</w:t></w:r></w:p></w:footnote>' +
  '</w:footnotes>';

const BODY =
  '<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr><w:r><w:t>Numbered item</w:t></w:r></w:p>' +
  '<w:p><w:r><w:rPr><w:rStyle w:val="Strong"/></w:rPr><w:t>Second paragraph</w:t></w:r>' +
  '<w:r><w:footnoteReference w:id="1"/></w:r></w:p>';

type RelatedPart = { type: string; path: string; xml: string; contentType: string };

/**
 * A package whose parts live where the caller says. Unlike the shared
 * fixture builders, the part names and relationships are the subject of the
 * test, so the package is assembled by hand.
 */
async function buildPackage(options: {
  main: string;
  mainRelType?: string;
  related?: RelatedPart[];
  extraFiles?: Record<string, string>;
}): Promise<Buffer> {
  const { main, related = [] } = options;
  const mainDir = main.includes('/') ? main.slice(0, main.lastIndexOf('/') + 1) : '';
  const mainName = main.slice(mainDir.length);
  const zip = new JSZip();
  const overrides = [
    `<Override PartName="/${main}" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>`,
    ...related.map((part) => `<Override PartName="/${part.path}" ContentType="${part.contentType}"/>`),
  ].join('');
  zip.file('[Content_Types].xml',
    `${XML_DECL}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    `<Default Extension="xml" ContentType="application/xml"/>${overrides}</Types>`);
  zip.file('_rels/.rels',
    `${XML_DECL}<Relationships xmlns="${PKG_REL}">` +
    `<Relationship Id="rId1" Type="${options.mainRelType ?? `${REL}/officeDocument`}" Target="${main}"/></Relationships>`);
  zip.file(main,
    `${XML_DECL}<w:document xmlns:w="${W}" xmlns:r="${REL}"><w:body>${BODY}<w:sectPr/></w:body></w:document>`);
  zip.file(`${mainDir}_rels/${mainName}.rels`,
    `${XML_DECL}<Relationships xmlns="${PKG_REL}">` +
    related.map((part, index) => {
      const target = part.path.startsWith(mainDir) ? part.path.slice(mainDir.length) : `/${part.path}`;
      return `<Relationship Id="rId${index + 10}" Type="${part.type}" Target="${target}"/>`;
    }).join('') +
    '</Relationships>');
  for (const part of related) zip.file(part.path, part.xml);
  for (const [path, xml] of Object.entries(options.extraFiles ?? {})) zip.file(path, xml);
  return zip.generateAsync({ type: 'nodebuffer' });
}

const stylesAt = (path: string): RelatedPart => ({
  type: `${REL}/styles`, path, xml: STYLES_XML,
  contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml',
});
const numberingAt = (path: string): RelatedPart => ({
  type: `${REL}/numbering`, path, xml: NUMBERING_XML,
  contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml',
});
const commentsAt = (path: string): RelatedPart => ({
  type: `${REL}/comments`, path, xml: COMMENTS_XML,
  contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml',
});
const footnotesAt = (path: string): RelatedPart => ({
  type: `${REL}/footnotes`, path, xml: FOOTNOTES_XML,
  contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml',
});

/** The relocated layout of the issue: styles and numbering under non-default names. */
const relocatedDefinitions = () => buildPackage({
  main: 'word/document.xml',
  related: [stylesAt('word/custom/styles-alt.xml'), numberingAt('word/lists.xml')],
});

async function partText(buffer: Buffer, path: string): Promise<string | null> {
  return (await JSZip.loadAsync(buffer)).file(path)?.async('string') ?? null;
}

function count(xml: string | null, localName: string): number {
  return xml ? parseXml(xml).getElementsByTagNameNS(W, localName).length : 0;
}

function firstParagraphId(doc: DocxDocument): string {
  doc.insertParagraphBookmarks('part-paths');
  const ids = doc.readParagraphs().paragraphs.map((paragraph) => paragraph.id);
  return ids[0]!;
}

describe('resolveDocxPartPaths', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 11.3.10
  // @conformance ECMA-376 edition 5, Part 1 § 11.3.11
  // @conformance ECMA-376 edition 5, Part 1 § 11.3.12
  test('resolves a conventional package to the conventional names', async () => {
    const zip = await DocxZip.load(await buildPackage({
      main: 'word/document.xml',
      related: [stylesAt('word/styles.xml'), numberingAt('word/numbering.xml')],
    }));
    expect(await resolveDocxPartPaths(zip)).toEqual(CONVENTIONAL_DOCX_PART_PATHS);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 11.3.10
  // @conformance ECMA-376 edition 5, Part 1 § 11.3.11
  // @conformance ECMA-376 edition 5, Part 1 § 11.3.12
  test('follows the main document and definition relationships to non-default names', async () => {
    const zip = await DocxZip.load(await buildPackage({
      main: 'custom/main.xml',
      related: [stylesAt('custom/defs/styles-alt.xml'), numberingAt('word/lists.xml'), commentsAt('custom/notes.xml')],
    }));
    const paths = await resolveDocxPartPaths(zip);
    expect(paths.document).toBe('custom/main.xml');
    expect(paths.documentRels).toBe('custom/_rels/main.xml.rels');
    expect(paths.styles).toBe('custom/defs/styles-alt.xml');
    // An absolute target leaves the main part's directory.
    expect(paths.numbering).toBe('word/lists.xml');
    expect(paths.comments).toBe('custom/notes.xml');
    // Unrelated parts fall back beside the main document part.
    expect(paths.footnotes).toBe('custom/footnotes.xml');
    expect(paths.theme).toBe('custom/theme/theme1.xml');
  });

  // @conformance ECMA-376 edition 5, Part 1 § 11.3.10
  // @conformance ECMA-376 edition 5, Part 1 § 11.3.11
  // @conformance ECMA-376 edition 5, Part 1 § 11.3.12
  test('accepts the Strict officeDocument relationship type', async () => {
    const zip = await DocxZip.load(await buildPackage({ main: 'word/main.xml', mainRelType: `${STRICT_REL}/officeDocument` }));
    expect((await resolveDocxPartPaths(zip)).document).toBe('word/main.xml');
  });

  // @conformance ECMA-376 edition 5, Part 1 § 11.3.10
  // @conformance ECMA-376 edition 5, Part 1 § 11.3.11
  // @conformance ECMA-376 edition 5, Part 1 § 11.3.12
  test('falls back when the package relationships are missing, malformed or name no existing part', async () => {
    const missing = await JSZip.loadAsync(await relocatedDefinitions());
    missing.remove('_rels/.rels');
    const withoutRels = await DocxZip.load(await missing.generateAsync({ type: 'nodebuffer' }));
    expect((await resolveDocxPartPaths(withoutRels)).document).toBe('word/document.xml');
    // The main document's own relationships are still followed.
    expect((await resolveDocxPartPaths(withoutRels)).styles).toBe('word/custom/styles-alt.xml');

    missing.file('_rels/.rels', '<Relationships');
    const malformed = await DocxZip.load(await missing.generateAsync({ type: 'nodebuffer' }));
    expect((await resolveDocxPartPaths(malformed)).document).toBe('word/document.xml');

    const dangling = await DocxZip.load(await buildPackage({
      main: 'word/document.xml',
      related: [stylesAt('word/styles.xml')],
    }));
    dangling.writeText('_rels/.rels',
      `${XML_DECL}<Relationships xmlns="${PKG_REL}"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/absent.xml"/></Relationships>`);
    expect((await resolveDocxPartPaths(dangling)).document).toBe('word/document.xml');
  });

  // @conformance ECMA-376 edition 5, Part 1 § 11.3.10
  // @conformance ECMA-376 edition 5, Part 1 § 11.3.11
  // @conformance ECMA-376 edition 5, Part 1 § 11.3.12
  test('skips a relationship whose target is declared as another kind of part', async () => {
    const zip = await DocxZip.load(await buildPackage({
      main: 'word/document.xml',
      related: [{ ...stylesAt('word/lists.xml'), contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml' }],
    }));
    // A Relationships part (declared through the rels Default) is never the main document.
    zip.writeText('_rels/.rels',
      `${XML_DECL}<Relationships xmlns="${PKG_REL}">` +
      `<Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/_rels/document.xml.rels"/></Relationships>`);
    const paths = await resolveDocxPartPaths(zip);
    expect(paths.document).toBe('word/document.xml');
    // A styles relationship to a part declared as numbering selects nothing.
    expect(paths.styles).toBe('word/styles.xml');

    // A part with no Override (only the generic xml Default) declares nothing and is still selected.
    const undeclared = await JSZip.loadAsync(await buildPackage({ main: 'word/main.xml' }));
    const types = (await undeclared.file('[Content_Types].xml')!.async('string')).replace(/<Override [^>]*\/>/g, '');
    undeclared.file('[Content_Types].xml', types);
    const undeclaredZip = await DocxZip.load(await undeclared.generateAsync({ type: 'nodebuffer' }));
    expect((await resolveDocxPartPaths(undeclaredZip)).document).toBe('word/main.xml');
  });

  // @conformance ECMA-376 edition 5, Part 1 § 11.3.10
  // @conformance ECMA-376 edition 5, Part 1 § 11.3.11
  // @conformance ECMA-376 edition 5, Part 1 § 11.3.12
  test('skips external, unsafe and untyped relationships', () => {
    const relationships =
      `<Relationships xmlns="${PKG_REL}">` +
      `<Relationship Id="rId1" Type="${REL}/styles" Target="https://example.com/styles.xml" TargetMode="External"/>` +
      `<Relationship Id="rId2" Type="${REL}/styles" Target="../../escape.xml"/>` +
      `<Relationship Id="rId3" Type="${REL}/styles"/>` +
      `<Relationship Id="rId4" Type="${REL}/numbering" Target="styles-real.xml"/>` +
      `<Relationship Id="rId5" Type="${REL}/styles" Target="styles-real.xml"/>` +
      '</Relationships>';
    const has = (path: string) => path === 'word/styles-real.xml' || path === 'escape.xml';
    expect(findRelatedPartPathInRelationships(relationships, 'word/document.xml', [`${REL}/styles`], has))
      .toBe('word/styles-real.xml');
    expect(findRelatedPartPathInRelationships(null, 'word/document.xml', [`${REL}/styles`], has)).toBeUndefined();
  });

  // @conformance ECMA-376 edition 5, Part 1 § 11.3.10
  // @conformance ECMA-376 edition 5, Part 1 § 11.3.11
  // @conformance ECMA-376 edition 5, Part 1 § 11.3.12
  test('places fallback parts and relationship targets for a root-level main document', () => {
    expect(siblingPartPath('document.xml', 'styles.xml')).toBe('styles.xml');
    expect(siblingPartPath('word/document.xml', 'theme/theme1.xml')).toBe('word/theme/theme1.xml');
    expect(relationshipTargetFrom('document.xml', 'comments.xml')).toBe('comments.xml');
    expect(relationshipTargetFrom('word/document.xml', 'word/comments.xml')).toBe('comments.xml');
    expect(relationshipTargetFrom('custom/main.xml', 'word/lists.xml')).toBe('../word/lists.xml');
  });

  // @conformance ECMA-376 edition 5, Part 1 § 11.3.10
  // @conformance ECMA-376 edition 5, Part 1 § 11.3.11
  // @conformance ECMA-376 edition 5, Part 1 § 11.3.12
  test('resolves held part text synchronously the same way', async () => {
    const buffer = await buildPackage({ main: 'word/main.xml', related: [stylesAt('word/custom/styles-alt.xml')] });
    const zip = await DocxZip.load(buffer);
    const texts = new Map<string, string>();
    for (const path of zip.listFiles()) texts.set(path, (await zip.readTextOrNull(path))!);
    expect(resolveDocxPartPathsSync((path) => texts.get(path))).toEqual(await resolveDocxPartPaths(zip));
  });

  // @conformance ECMA-376 edition 5, Part 1 § 11.3.10
  // @conformance ECMA-376 edition 5, Part 1 § 11.3.11
  // @conformance ECMA-376 edition 5, Part 1 § 11.3.12
  test('DocxArchive reads definitions through the main document relationships', async () => {
    const archive = await DocxArchive.load(await relocatedDefinitions());
    expect(await archive.getStylesXml()).toBe(STYLES_XML);
    expect(await archive.getNumberingXml()).toBe(NUMBERING_XML);
    expect(await archive.mainDocumentRelatedPartPath('settings')).toBeUndefined();
  });
});

describe('DocxDocument on a package whose main document part is at the package root', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 11.3.10
  // @conformance ECMA-376 edition 5, Part 1 § 11.3.11
  // @conformance ECMA-376 edition 5, Part 1 § 11.3.12
  test('resolves relative targets against the package root and resolves records there', async () => {
    const buffer = await buildPackage({
      main: 'document.xml',
      related: [stylesAt('styles-alt.xml'), numberingAt('defs/lists.xml')],
    });
    const zip = await DocxZip.load(buffer);
    const paths = await resolveDocxPartPaths(zip);
    expect(paths.styles).toBe('styles-alt.xml');
    expect(paths.numbering).toBe('defs/lists.xml');
    expect(paths.footnotes).toBe('footnotes.xml');
    const texts = new Map<string, string>();
    for (const path of zip.listFiles()) texts.set(path, (await zip.readTextOrNull(path))!);
    expect(resolveDocxPartPathsSync((path) => texts.get(path))).toEqual(paths);

    const doc = await DocxDocument.load(buffer);
    expect((await doc.acceptChanges()).propertyChangesResolved).toBe(2);
    const out = (await doc.toBuffer({ cleanBookmarks: false })).buffer;
    expect(count(await partText(out, 'styles-alt.xml'), 'rPrChange')).toBe(0);
    expect(count(await partText(out, 'defs/lists.xml'), 'pPrChange')).toBe(0);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 11.3.10
  // @conformance ECMA-376 edition 5, Part 1 § 11.3.11
  // @conformance ECMA-376 edition 5, Part 1 § 11.3.12
  test('selects a header created beside a root-level main document, so accept/reject reach it', async () => {
    const doc = await DocxDocument.load(await buildPackage({ main: 'document.xml' }));
    const result = await doc.setHeaderFooter({
      kind: 'header', type: 'default', sectionIndex: 0,
      source: { kind: 'content', paragraphs: [{ runs: [{ text: 'Root header' }] }] },
    });
    expect(result.partsCreated).toEqual(['header1.xml']);
    expect(result.partName).toBe('header1.xml');
    expect(await doc.getSelectedHeaderFooterPartPaths()).toEqual(['header1.xml']);
    const reloaded = await DocxDocument.load((await doc.toBuffer({ cleanBookmarks: true })).buffer);
    expect(await reloaded.getSelectedHeaderFooterPartPaths()).toEqual(['header1.xml']);
  });
});

describe('DocxDocument on a package with relocated definition parts', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 11.3.10
  // @conformance ECMA-376 edition 5, Part 1 § 11.3.11
  // @conformance ECMA-376 edition 5, Part 1 § 11.3.12
  test('reads styles and list definitions from the related parts', async () => {
    const doc = await DocxDocument.load(await relocatedDefinitions());
    expect(doc.getStylesModel().byId.has('Strong')).toBe(true);
    expect(doc.getNumberingModel()?.nums.has('1')).toBe(true);
  });

  for (const mode of ['accept', 'reject'] as const) {
    // @conformance ECMA-376 edition 5, Part 1 § 11.3.10
    // @conformance ECMA-376 edition 5, Part 1 § 11.3.11
    // @conformance ECMA-376 edition 5, Part 1 § 11.3.12
    test(`${mode}Changes resolves the records in the related parts and writes them back there`, async () => {
      const doc = await DocxDocument.load(await relocatedDefinitions());
      const result = mode === 'accept' ? await doc.acceptChanges() : await doc.rejectChanges();
      const resolved = 'propertyChangesResolved' in result ? result.propertyChangesResolved : result.propertyChangesReverted;
      expect(resolved).toBe(2);

      const out = (await doc.toBuffer({ cleanBookmarks: false })).buffer;
      const styles = await partText(out, 'word/custom/styles-alt.xml');
      const numbering = await partText(out, 'word/lists.xml');
      expect(count(styles, 'rPrChange')).toBe(0);
      expect(count(numbering, 'pPrChange')).toBe(0);
      expect(count(styles, mode === 'accept' ? 'b' : 'i')).toBe(1);
      expect(numbering).toContain(mode === 'accept' ? 'w:left="2880"' : 'w:left="720"');
      expect(await partText(out, 'word/styles.xml')).toBeNull();
      expect(await partText(out, 'word/numbering.xml')).toBeNull();
    });

    // @conformance ECMA-376 edition 5, Part 1 § 11.3.10
    // @conformance ECMA-376 edition 5, Part 1 § 11.3.11
    // @conformance ECMA-376 edition 5, Part 1 § 11.3.12
    test(`${mode}AIEdits resolves selected records in the related parts`, async () => {
      const doc = await DocxDocument.load(await relocatedDefinitions());
      const { selectedIds } = mode === 'accept'
        ? await doc.acceptAIEdits({ author: 'Comparison' })
        : await doc.rejectAIEdits({ author: 'Comparison' });
      expect([...selectedIds].sort()).toEqual(['9001', '9002']);

      const out = (await doc.toBuffer({ cleanBookmarks: false })).buffer;
      expect(count(await partText(out, 'word/custom/styles-alt.xml'), 'rPrChange')).toBe(0);
      expect(count(await partText(out, 'word/lists.xml'), 'pPrChange')).toBe(0);
      expect(await partText(out, 'word/styles.xml')).toBeNull();
      expect(await partText(out, 'word/numbering.xml')).toBeNull();
    });
  }

  // @conformance ECMA-376 edition 5, Part 1 § 11.3.10
  // @conformance ECMA-376 edition 5, Part 1 § 11.3.11
  // @conformance ECMA-376 edition 5, Part 1 § 11.3.12
  test('seeds revision ids from the related definition parts', async () => {
    const doc = await DocxDocument.load(await relocatedDefinitions());
    const seeds = await doc.getRevisionSeedDocuments();
    const ids = seeds.flatMap((seed) => ['rPrChange', 'pPrChange']
      .flatMap((name) => Array.from(seed.getElementsByTagNameNS(W, name)).map((el) => el.getAttributeNS(W, 'id'))));
    expect(ids).toEqual(expect.arrayContaining(['9001', '9002']));
  });
});

describe('DocxDocument on a package whose main document part has another name', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 11.3.10
  // @conformance ECMA-376 edition 5, Part 1 § 11.3.11
  // @conformance ECMA-376 edition 5, Part 1 § 11.3.12
  test('loads, edits and saves the main document at its related name', async () => {
    const doc = await DocxDocument.load(await buildPackage({
      main: 'word/main.xml',
      related: [stylesAt('word/styles.xml'), numberingAt('word/numbering.xml')],
    }));
    const id = firstParagraphId(doc);
    doc.replaceText({ targetParagraphId: id, findText: 'Numbered item', replaceText: 'Edited item' });

    const out = (await doc.toBuffer({ cleanBookmarks: true })).buffer;
    expect(await partText(out, 'word/document.xml')).toBeNull();
    expect(await partText(out, 'word/main.xml')).toContain('Edited item');

    const reloaded = await DocxDocument.load(out);
    reloaded.insertParagraphBookmarks('reloaded');
    expect(reloaded.readParagraphs().paragraphs.map((p) => p.text)).toContain('Edited item');
    const snapshot = await JSZip.loadAsync(await doc.getMutationSnapshot());
    expect(snapshot.file('word/document.xml')).toBeNull();
    expect(await snapshot.file('word/main.xml')!.async('string')).toContain('Edited item');
  });

  // @conformance ECMA-376 edition 5, Part 1 § 11.3.10
  // @conformance ECMA-376 edition 5, Part 1 § 11.3.11
  // @conformance ECMA-376 edition 5, Part 1 § 11.3.12
  test('checks revision fidelity against the related main document part', async () => {
    const doc = await DocxDocument.load(await buildPackage({ main: 'word/main.xml' }));
    const id = firstParagraphId(doc);
    const source = await doc.getRevisionFidelityParts();
    const edited = doc.fork();
    edited.replaceText({ targetParagraphId: id, findText: 'Numbered item', replaceText: 'Changed item' });
    // An untracked edit leaves the projections apart; with the main part
    // unread the check would compare two missing documents and pass.
    const output = await edited.getRevisionFidelityParts();
    expect(() => assertRevisionFidelity({ source, intended: source, output })).toThrow(/Revision fidelity failed/);
    expect(() => assertRevisionFidelity({ source, intended: source, output: source })).not.toThrow();
    const collected = await collectRevisionFidelityParts({
      listFiles: () => Object.keys(output),
      getFile: (path) => Promise.resolve(output[path] ?? null),
      getFileBuffer: () => Promise.resolve(null),
    });
    expect(Object.keys(collected)).toContain('word/main.xml');
  });

  // @conformance ECMA-376 edition 5, Part 1 § 11.3.10
  // @conformance ECMA-376 edition 5, Part 1 § 11.3.11
  // @conformance ECMA-376 edition 5, Part 1 § 11.3.12
  test('checks revision fidelity on a related XML main part whose name does not end in .xml', async () => {
    const doc = await DocxDocument.load(await buildPackage({ main: 'custom/main.data' }));
    const id = firstParagraphId(doc);
    const source = await doc.getRevisionFidelityParts();
    expect(Object.keys(source)).toContain('custom/main.data');
    const edited = doc.fork();
    edited.replaceText({ targetParagraphId: id, findText: 'Numbered item', replaceText: 'Changed item' });
    const output = await edited.getRevisionFidelityParts();
    expect(() => assertRevisionFidelity({ source, intended: source, output })).toThrow(/Revision fidelity failed/);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 11.3.10
  // @conformance ECMA-376 edition 5, Part 1 § 11.3.11
  // @conformance ECMA-376 edition 5, Part 1 § 11.3.12
  test('refuses fidelity when the main document part is missing', () => {
    const noMain = { '_rels/.rels': `<Relationships xmlns="${PKG_REL}"/>` };
    expect(() => assertRevisionFidelity({ source: noMain, intended: noMain, output: noMain }))
      .toThrow(/projection/);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 11.3.10
  // @conformance ECMA-376 edition 5, Part 1 § 11.3.11
  // @conformance ECMA-376 edition 5, Part 1 § 11.3.12
  test('creates a missing comments or footnotes part at the name its existing relationship targets', async () => {
    const zip = await JSZip.loadAsync(await buildPackage({ main: 'word/document.xml' }));
    zip.file('word/_rels/document.xml.rels',
      `${XML_DECL}<Relationships xmlns="${PKG_REL}">` +
      `<Relationship Id="rId2" Type="${REL}/comments" Target="notes/comments-alt.xml"/>` +
      `<Relationship Id="rId3" Type="${REL}/footnotes" Target="notes/footnotes-alt.xml"/>` +
      '</Relationships>');
    const doc = await DocxDocument.load(await zip.generateAsync({ type: 'nodebuffer' }));
    const id = firstParagraphId(doc);
    await doc.addComment({ paragraphId: id, author: 'Agent', text: 'Connected note' });
    await doc.addFootnote({ paragraphId: id, afterText: 'Numbered', text: 'Connected footnote' });
    const out = (await doc.toBuffer({ cleanBookmarks: true })).buffer;
    expect(await partText(out, 'word/comments.xml')).toBeNull();
    expect(await partText(out, 'word/footnotes.xml')).toBeNull();
    expect(await partText(out, 'word/notes/comments-alt.xml')).toContain('Connected note');
    expect(await partText(out, 'word/notes/footnotes-alt.xml')).toContain('Connected footnote');
    const rels = (await partText(out, 'word/_rels/document.xml.rels'))!;
    expect(rels.split(`Type="${REL}/comments"`).length - 1).toBe(1);
    const reloaded = await DocxDocument.load(out);
    expect((await reloaded.getComments()).map((c) => c.text)).toEqual(['Connected note']);
    // The live session follows the created parts too.
    expect(await doc.getCommentsXmlClone()).not.toBeNull();
    expect(await doc.getFootnotesXmlClone()).not.toBeNull();
    expect(doc.getPartPaths()).toMatchObject({
      document: 'word/document.xml',
      documentRels: 'word/_rels/document.xml.rels',
      comments: 'word/notes/comments-alt.xml',
      footnotes: 'word/notes/footnotes-alt.xml',
    });
  });

  // @conformance ECMA-376 edition 5, Part 1 § 11.3.10
  // @conformance ECMA-376 edition 5, Part 1 § 11.3.11
  // @conformance ECMA-376 edition 5, Part 1 § 11.3.12
  test('getPartPaths reports the conventional names for a conventional package and the related names otherwise', async () => {
    const conventional = await DocxDocument.load(await buildPackage({ main: 'word/document.xml' }));
    expect(conventional.getPartPaths()).toEqual(CONVENTIONAL_DOCX_PART_PATHS);
    const relocated = await DocxDocument.load(await buildPackage({ main: 'custom/main.xml' }));
    expect(relocated.getPartPaths()).toMatchObject({
      document: 'custom/main.xml',
      documentRels: 'custom/_rels/main.xml.rels',
      comments: 'custom/comments.xml',
      footnotes: 'custom/footnotes.xml',
    });
    expect(relocated.fork().getPartPaths()).toEqual(relocated.getPartPaths());
  });

  for (const mode of ['acceptChanges', 'rejectChanges', 'acceptAIEdits', 'rejectAIEdits'] as const) {
    // @conformance ECMA-376 edition 5, Part 1 § 11.3.10
    // @conformance ECMA-376 edition 5, Part 1 § 11.3.11
    // @conformance ECMA-376 edition 5, Part 1 § 11.3.12
    test(`${mode} resolves a tracked footnote created at a dangling relationship's target in the same session`, async () => {
      const zip = await JSZip.loadAsync(await buildPackage({ main: 'word/document.xml' }));
      zip.file('word/_rels/document.xml.rels',
        `${XML_DECL}<Relationships xmlns="${PKG_REL}">` +
        `<Relationship Id="rId3" Type="${REL}/footnotes" Target="notes/footnotes-alt.xml"/></Relationships>`);
      const doc = await DocxDocument.load(await zip.generateAsync({ type: 'nodebuffer' }));
      const id = firstParagraphId(doc);
      await doc.addFootnote({ paragraphId: id, afterText: 'Numbered', text: 'Tracked footnote' },
        createRevisionContext({ author: 'Agent', date: '2026-01-01T00:00:00Z' }));
      if (mode === 'acceptChanges') await doc.acceptChanges();
      else if (mode === 'rejectChanges') await doc.rejectChanges();
      else if (mode === 'acceptAIEdits') await doc.acceptAIEdits({ author: 'Agent' });
      else await doc.rejectAIEdits({ author: 'Agent' });
      const out = (await doc.toBuffer({ cleanBookmarks: true })).buffer;
      expect(count(await partText(out, 'word/notes/footnotes-alt.xml'), 'ins')).toBe(0);
      expect(await partText(out, 'word/footnotes.xml')).toBeNull();
    });
  }

  // @conformance ECMA-376 edition 5, Part 1 § 11.3.10
  // @conformance ECMA-376 edition 5, Part 1 § 11.3.11
  // @conformance ECMA-376 edition 5, Part 1 § 11.3.12
  test('reads related comments and footnotes, and adds comments to the related part', async () => {
    const doc = await DocxDocument.load(await buildPackage({
      main: 'word/main.xml',
      related: [commentsAt('word/notes/comments-alt.xml'), footnotesAt('word/notes/footnotes-alt.xml')],
    }));
    expect((await doc.getComments()).map((c) => c.text)).toEqual(['Existing note']);
    expect((await doc.getFootnotes()).map((f) => f.text)).toEqual(['Relocated footnote']);

    const id = firstParagraphId(doc);
    await doc.addComment({ paragraphId: id, author: 'Agent', text: 'Second note' });
    const out = (await doc.toBuffer({ cleanBookmarks: true })).buffer;
    expect(await partText(out, 'word/comments.xml')).toBeNull();
    expect(count(await partText(out, 'word/notes/comments-alt.xml'), 'comment')).toBe(2);
    expect((await doc.getCommentsXmlClone())!.getElementsByTagNameNS(W, 'comment').length).toBe(2);
    expect((await doc.getFootnotesXmlClone())!.getElementsByTagNameNS(W, 'footnote').length).toBe(3);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 11.3.10
  // @conformance ECMA-376 edition 5, Part 1 § 11.3.11
  // @conformance ECMA-376 edition 5, Part 1 § 11.3.12
  test('creates new comment and footnote parts beside the main document part', async () => {
    const doc = await DocxDocument.load(await buildPackage({ main: 'custom/main.xml' }));
    const id = firstParagraphId(doc);
    await doc.addComment({ paragraphId: id, author: 'Agent', text: 'First note' });
    await doc.addFootnote({ paragraphId: id, afterText: 'Numbered', text: 'New footnote' });
    const out = (await doc.toBuffer({ cleanBookmarks: true })).buffer;

    const rels = (await partText(out, 'custom/_rels/main.xml.rels'))!;
    expect(rels).toContain('Target="comments.xml"');
    expect(rels).toContain('Target="footnotes.xml"');
    expect(await partText(out, 'custom/comments.xml')).toContain('First note');
    expect(await partText(out, 'custom/footnotes.xml')).toContain('New footnote');
    expect(await partText(out, 'word/comments.xml')).toBeNull();
    expect(await partText(out, '[Content_Types].xml')).toContain('PartName="/custom/comments.xml"');

    const reloaded = await DocxDocument.load(out);
    expect((await reloaded.getComments()).map((c) => c.text)).toEqual(['First note']);
    expect((await reloaded.getFootnotes()).map((f) => f.text.trim())).toEqual(['New footnote']);
  });

  const withDanglingOfficeDocument = async (target: string) => {
    const zip = await JSZip.loadAsync(await buildPackage({ main: 'word/document.xml' }));
    zip.file('_rels/.rels',
      `${XML_DECL}<Relationships xmlns="${PKG_REL}">` +
      `<Relationship Id="rId1" Type="${REL}/officeDocument" Target="${target}"/></Relationships>`);
    return DocxDocument.load(await zip.generateAsync({ type: 'nodebuffer' }));
  };

  // @conformance ECMA-376 edition 5, Part 1 § 11.3.10
  // @conformance ECMA-376 edition 5, Part 1 § 11.3.11
  // @conformance ECMA-376 edition 5, Part 1 § 11.3.12
  test('never creates a comments or footnotes part where a dangling officeDocument relationship points, so the main document stays put', async () => {
    const doc = await withDanglingOfficeDocument('word/comments.xml');
    const id = firstParagraphId(doc);
    await doc.addComment({ paragraphId: id, author: 'Agent', text: 'Kept apart' });
    await doc.addFootnote({ paragraphId: id, afterText: 'Numbered', text: 'Also apart' });
    doc.replaceText({ targetParagraphId: id, findText: 'Numbered', replaceText: 'Edited' });
    const out = (await doc.toBuffer({ cleanBookmarks: true })).buffer;
    const main = (await partText(out, 'word/document.xml'))!;
    expect(main).toContain('<w:document');
    expect(main).toContain('Edited');
    expect(await partText(out, 'word/comments.xml')).toBeNull();
    expect(await partText(out, 'word/comments-1.xml')).toContain('Kept apart');
    expect(await partText(out, 'word/footnotes.xml')).toContain('Also apart');
    expect(await partText(out, 'word/_rels/document.xml.rels')).toContain('Target="comments-1.xml"');
    const reloaded = await DocxDocument.load(out);
    expect((await reloaded.getComments()).map((c) => c.text)).toEqual(['Kept apart']);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 11.3.10
  // @conformance ECMA-376 edition 5, Part 1 § 11.3.11
  // @conformance ECMA-376 edition 5, Part 1 § 11.3.12
  test('never creates a header part where a dangling officeDocument relationship points', async () => {
    const doc = await withDanglingOfficeDocument('word/header1.xml');
    const result = await doc.setHeaderFooter({
      kind: 'header', type: 'default', sectionIndex: 0,
      source: { kind: 'content', paragraphs: [{ runs: [{ text: 'Header text' }] }] },
    });
    expect(result.partsCreated).toEqual(['word/header2.xml']);
    const out = (await doc.toBuffer({ cleanBookmarks: true })).buffer;
    expect(await partText(out, 'word/header1.xml')).toBeNull();
    expect(await partText(out, 'word/document.xml')).toContain('<w:document');
  });

  // @conformance ECMA-376 edition 5, Part 1 § 11.3.10
  // @conformance ECMA-376 edition 5, Part 1 § 11.3.11
  // @conformance ECMA-376 edition 5, Part 1 § 11.3.12
  test('connects a new part with its own relationship when the dangling one points at a name another relationship holds', async () => {
    const zip = await JSZip.loadAsync(await buildPackage({ main: 'word/document.xml' }));
    zip.file('word/_rels/document.xml.rels',
      `${XML_DECL}<Relationships xmlns="${PKG_REL}">` +
      `<Relationship Id="rId2" Type="${REL}/comments" Target="notes/shared.xml"/>` +
      `<Relationship Id="rId3" Type="${REL}/footnotes" Target="notes/shared.xml"/>` +
      '</Relationships>');
    const doc = await DocxDocument.load(await zip.generateAsync({ type: 'nodebuffer' }));
    const id = firstParagraphId(doc);
    await doc.addComment({ paragraphId: id, author: 'Agent', text: 'Own comments part' });
    await doc.addFootnote({ paragraphId: id, afterText: 'Numbered', text: 'Own footnotes part' });
    const out = (await doc.toBuffer({ cleanBookmarks: true })).buffer;
    expect(await partText(out, 'word/notes/shared.xml')).toBeNull();
    const rels = (await partText(out, 'word/_rels/document.xml.rels'))!;
    expect(rels).toContain('Target="comments.xml"');
    expect(rels).toContain('Target="footnotes.xml"');
    const reloaded = await DocxDocument.load(out);
    expect((await reloaded.getComments()).map((c) => c.text)).toEqual(['Own comments part']);
    expect((await partText(out, 'word/footnotes.xml'))).toContain('Own footnotes part');
    expect(await reloaded.getFootnotesXmlClone()).not.toBeNull();
  });

  // @conformance ECMA-376 edition 5, Part 1 § 11.3.10
  // @conformance ECMA-376 edition 5, Part 1 § 11.3.11
  // @conformance ECMA-376 edition 5, Part 1 § 11.3.12
  test('does not create a part at the name another kind of part resolves to', async () => {
    // The comments relationship dangles at footnotes.xml, the footnotes part's conventional name.
    const zip = await JSZip.loadAsync(await buildPackage({ main: 'word/document.xml' }));
    zip.file('word/_rels/document.xml.rels',
      `${XML_DECL}<Relationships xmlns="${PKG_REL}">` +
      `<Relationship Id="rId2" Type="${REL}/comments" Target="footnotes.xml"/></Relationships>`);
    const doc = await DocxDocument.load(await zip.generateAsync({ type: 'nodebuffer' }));
    const id = firstParagraphId(doc);
    await doc.addComment({ paragraphId: id, author: 'Agent', text: 'A comment' });
    await doc.addFootnote({ paragraphId: id, afterText: 'Numbered', text: 'A footnote' });
    const out = (await doc.toBuffer({ cleanBookmarks: true })).buffer;
    expect(await partText(out, 'word/comments.xml')).toContain('A comment');
    // footnotes.xml stays free: the dangling comments relationship still names it.
    expect(await partText(out, 'word/footnotes.xml')).toBeNull();
    const footnotes = (await partText(out, 'word/footnotes-1.xml'))!;
    expect(footnotes).toContain('<w:footnotes');
    expect(footnotes).toContain('A footnote');
    const reloaded = await DocxDocument.load(out);
    expect((await reloaded.getComments()).map((c) => c.text)).toEqual(['A comment']);
    const reloadedFootnotes = await reloaded.getFootnotesXmlClone();
    expect(reloadedFootnotes?.documentElement?.localName).toBe('footnotes');
  });

  // @conformance ECMA-376 edition 5, Part 1 § 11.3.10
  // @conformance ECMA-376 edition 5, Part 1 § 11.3.11
  // @conformance ECMA-376 edition 5, Part 1 § 11.3.12
  test('keeps the main document when a created relationships part is where a dangling officeDocument relationship points', async () => {
    const doc = await withDanglingOfficeDocument('word/_rels/comments.xml.rels');
    const id = firstParagraphId(doc);
    await doc.addComment({
      paragraphId: id, author: 'Agent', text: 'link',
      body: [{ runs: [{ text: 'link', hyperlink: { destination: 'https://example.com' } }] }],
    });
    await doc.addComment({ paragraphId: id, author: 'Agent', text: 'second' });
    doc.replaceText({ targetParagraphId: id, findText: 'Numbered', replaceText: 'Edited' });
    const out = (await doc.toBuffer({ cleanBookmarks: true })).buffer;
    expect(await partText(out, 'word/document.xml')).toContain('Edited');
    const commentRels = (await partText(out, 'word/_rels/comments.xml.rels'))!;
    expect(commentRels).toContain('https://example.com');
    expect(commentRels).not.toContain('<w:document');
    expect((await resolveDocxPartPaths(await DocxZip.load(out))).document).toBe('word/document.xml');
  });

  // @conformance ECMA-376 edition 5, Part 1 § 11.3.10
  // @conformance ECMA-376 edition 5, Part 1 § 11.3.11
  // @conformance ECMA-376 edition 5, Part 1 § 11.3.12
  test('labels revision story and definition clones with the related part names', async () => {
    const doc = await DocxDocument.load(await buildPackage({
      main: 'custom/main.xml',
      related: [stylesAt('custom/defs/styles-alt.xml'), numberingAt('word/lists.xml'), footnotesAt('custom/notes/fn.xml')],
    }));
    expect((await doc.getRevisionStoryClones()).map((story) => story.part)).toEqual(['custom/main.xml', 'custom/notes/fn.xml']);
    const definitions = doc.getRevisionDefinitionPartClones();
    expect(definitions.styles?.part).toBe('custom/defs/styles-alt.xml');
    expect(definitions.numbering?.part).toBe('word/lists.xml');
  });

  // @conformance ECMA-376 edition 5, Part 1 § 11.3.10
  // @conformance ECMA-376 edition 5, Part 1 § 11.3.11
  // @conformance ECMA-376 edition 5, Part 1 § 11.3.12
  test('adds a header part beside the main document part', async () => {
    const doc = await DocxDocument.load(await buildPackage({ main: 'custom/main.xml' }));
    const result = await doc.setHeaderFooter({
      kind: 'header', type: 'default', sectionIndex: 0,
      source: { kind: 'content', paragraphs: [{ runs: [{ text: 'Header text' }] }] },
    });
    expect(result.partsCreated).toEqual(['custom/header1.xml']);
    expect(result.packagePartsChanged).toContain('custom/_rels/main.xml.rels');
    const sections = await doc.getHeaderFooterSections();
    expect(sections.sections[0]!.headers.find((h) => h.type === 'default')!.partName).toBe('custom/header1.xml');
    expect(await doc.getSelectedHeaderFooterPartPaths()).toEqual(['custom/header1.xml']);
    const out = (await doc.toBuffer({ cleanBookmarks: true })).buffer;
    expect(await partText(out, 'custom/_rels/main.xml.rels')).toContain('Target="header1.xml"');
  });
});

/**
 * Original-side bookmark renames keep supported field and internal-hyperlink
 * targets synchronized across WordprocessingML stories, including field
 * instructions fragmented over runs.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.6.2
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.5.45
 */

import { describe, expect, test } from 'vitest';
import { DocxArchive, parseXml } from '@usejunior/docx-core';
import { buildDocxFromBodyXml } from '../testing/ooxml-fixtures.js';
import {
  collectBookmarkReferenceNamesInXml,
  collectWordPartBookmarkNames,
  createOriginalBookmarkRenameMap,
  disambiguateOriginalBookmarkIds,
  renameBookmarkTargetsInXml,
  renameOriginalBookmarkTargetsAcrossWordParts,
  writeBookmarkLinksAsAnchors,
} from './bookmarkProjectionCompatibility.js';

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';

function instruction(documentXml: string): string {
  const document = parseXml(documentXml);
  return Array.from(document.getElementsByTagName('*'))
    .filter((element) =>
      element.tagName === 'w:instrText' || element.tagName === 'w:delInstrText')
    .map((element) => element.textContent ?? '')
    .join('');
}

describe('original-side bookmark target compatibility', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.6.2
  // @conformance ECMA-376 edition 5, Part 1 § 17.16.5.45
  // @conformance ECMA-376 edition 5, Part 1 § 17.16.22
  test(
    'disambiguates equal cross-version IDs that name different nested ranges', () => {
      const original = `<w:document xmlns:w="${W_NS}"><w:body><w:p>` +
        '<w:bookmarkStart w:id="101" w:name="Inner"/>' +
        '<w:bookmarkStart w:id="102" w:name="Outer"/>' +
        '<w:r><w:t>Heading</w:t></w:r><w:bookmarkEnd w:id="101"/>' +
        '<w:r><w:t>Body</w:t></w:r><w:bookmarkEnd w:id="102"/>' +
        '</w:p></w:body></w:document>';
      const revised = `<w:document xmlns:w="${W_NS}"><w:body><w:p>` +
        '<w:bookmarkStart w:id="102" w:name="Inner"/>' +
        '<w:r><w:t>Heading</w:t></w:r><w:bookmarkEnd w:id="102"/>' +
        '</w:p></w:body></w:document>';

      const result = disambiguateOriginalBookmarkIds(original, revised);
      const document = parseXml(result.xml);
      const starts = Array.from(document.getElementsByTagName('w:bookmarkStart'));
      const ends = Array.from(document.getElementsByTagName('w:bookmarkEnd'));

      expect(result.remappedRanges).toBe(1);
      expect(starts.map((start) => [start.getAttribute('w:name'), start.getAttribute('w:id')]))
        .toEqual([['Inner', '101'], ['Outer', '103']]);
      expect(ends.map((end) => end.getAttribute('w:id'))).toEqual(['101', '103']);
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.6.2
  // @conformance ECMA-376 edition 5, Part 1 § 17.16.5.45
  // @conformance ECMA-376 edition 5, Part 1 § 17.16.22
  test('does not conflate a malformed duplicate original bookmark ID', () => {
    const original = `<w:document xmlns:w="${W_NS}"><w:body><w:p>` +
      '<w:bookmarkStart w:id="7" w:name="First"/><w:bookmarkEnd w:id="7"/>' +
      '<w:bookmarkStart w:id="7" w:name="Second"/><w:bookmarkEnd w:id="7"/>' +
      '</w:p></w:body></w:document>';
    const revised = `<w:document xmlns:w="${W_NS}"><w:body><w:p>` +
      '<w:bookmarkStart w:id="7" w:name="Revised"/><w:bookmarkEnd w:id="7"/>' +
      '</w:p></w:body></w:document>';

    expect(disambiguateOriginalBookmarkIds(original, revised)).toEqual({
      xml: original,
      remappedRanges: 0,
    });
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.6.2
  // @conformance ECMA-376 edition 5, Part 1 § 17.16.5.45
  // @conformance ECMA-376 edition 5, Part 1 § 17.16.22
  test(
    'rewrites a fragmented PAGEREF and a simple REF with the bookmark',
    () => {
      const renames = new Map([['SharedTarget', '_safe_docx_original_1']]);
      const xml = `<w:document xmlns:w="${W_NS}"><w:body>` +
        '<w:p><w:bookmarkStart w:id="4" w:name="SharedTarget"/>' +
        '<w:r><w:t>Original target</w:t></w:r><w:bookmarkEnd w:id="4"/></w:p>' +
        '<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
        '<w:r><w:instrText xml:space="preserve"> PAGE</w:instrText></w:r>' +
        '<w:r><w:instrText>REF Shared</w:instrText></w:r>' +
        '<w:r><w:instrText xml:space="preserve">Target \\h </w:instrText></w:r>' +
        '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
        '<w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>' +
        '<w:p><w:fldSimple w:instr=" REF SharedTarget \\h "><w:r><w:t>1</w:t></w:r>' +
        '</w:fldSimple></w:p></w:body></w:document>';

      const rewritten = renameBookmarkTargetsInXml(xml, renames);
      const document = parseXml(rewritten.xml);

      expect(rewritten).toMatchObject({ renamedBookmarks: 1, rewrittenFields: 2 });
      expect(document.getElementsByTagName('w:bookmarkStart')[0]
        ?.getAttribute('w:name')).toBe('_safe_docx_original_1');
      expect(instruction(rewritten.xml)).toContain(' PAGEREF _safe_docx_original_1 \\h ');
      expect(document.getElementsByTagName('w:fldSimple')[0]
        ?.getAttribute('w:instr')).toBe(' REF _safe_docx_original_1 \\h ');
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.6.2
  // @conformance ECMA-376 edition 5, Part 1 § 17.16.5.45
  // @conformance ECMA-376 edition 5, Part 1 § 17.16.22
  test('uses one deterministic collision-safe map across independent word stories', () => {
    const renames = createOriginalBookmarkRenameMap(
      ['SharedTarget'],
      new Set(['SharedTarget', '_safe_docx_original_1']),
    );
    const main = renameBookmarkTargetsInXml(
      `<w:document xmlns:w="${W_NS}"><w:body><w:p>` +
        '<w:bookmarkStart w:id="1" w:name="SharedTarget"/><w:bookmarkEnd w:id="1"/>' +
        '</w:p></w:body></w:document>',
      renames,
    );
    const header = renameBookmarkTargetsInXml(
      `<w:hdr xmlns:w="${W_NS}"><w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r>` +
        '<w:r><w:instrText> REF Shared</w:instrText></w:r>' +
        '<w:r><w:instrText>Target </w:instrText></w:r>' +
        '<w:r><w:fldChar w:fldCharType="end"/></w:r></w:p></w:hdr>',
      renames,
    );

    expect([...renames.entries()]).toEqual([['SharedTarget', '_safe_docx_original_2']]);
    expect(main.xml).toContain('w:name="_safe_docx_original_2"');
    expect(instruction(header.xml)).toBe(' REF _safe_docx_original_2 ');
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.6.2
  // @conformance ECMA-376 edition 5, Part 1 § 17.16.5.45
  // @conformance ECMA-376 edition 5, Part 1 § 17.16.22
  test('preserves fragment whitespace and rewrites every supported bookmark reference', () => {
    const sourceName = 'StraddlingRangeAlphaXY';
    const generatedName = '_safe_docx_original_1';
    const renames = new Map([[sourceName, generatedName]]);
    const xml = `<w:document xmlns:w="${W_NS}"><w:body>` +
      `<w:p><w:bookmarkStart w:id="7" w:name="${sourceName}"/>` +
      '<w:r><w:t>Target</w:t></w:r><w:bookmarkEnd w:id="7"/></w:p>' +
      '<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
      '<w:r><w:instrText xml:space="preserve"> REF </w:instrText></w:r>' +
      `<w:r><w:instrText>${sourceName}</w:instrText></w:r>` +
      '<w:r><w:instrText xml:space="preserve"> \\h </w:instrText></w:r>' +
      '<w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>' +
      `<w:p><w:fldSimple w:instr=" NOTEREF ${sourceName} \\h "/></w:p>` +
      `<w:p><w:fldSimple w:instr=" HYPERLINK \\l &quot;${sourceName}&quot; "/></w:p>` +
      `<w:p><w:fldSimple w:instr=" TOC \\b ${sourceName} \\o &quot;1-3&quot; "/></w:p>` +
      `<w:p><w:hyperlink w:anchor="${sourceName}"><w:r><w:t>Jump</w:t></w:r>` +
      '</w:hyperlink></w:p></w:body></w:document>';

    const rewritten = renameBookmarkTargetsInXml(xml, renames);
    const document = parseXml(rewritten.xml);
    const instructionNodes = Array.from(document.getElementsByTagName('w:instrText'));

    expect(rewritten).toMatchObject({
      renamedBookmarks: 1,
      rewrittenFields: 4,
      rewrittenHyperlinks: 1,
    });
    expect(instruction(rewritten.xml)).toBe(` REF ${generatedName} \\h `);
    expect(instructionNodes[1]?.textContent).toBe(`${generatedName} `);
    expect(instructionNodes[1]?.getAttribute('xml:space')).toBe('preserve');
    expect(Array.from(document.getElementsByTagName('w:fldSimple')).map(
      (field) => field.getAttribute('w:instr'),
    )).toEqual([
      ` NOTEREF ${generatedName} \\h `,
      ` HYPERLINK \\l "${generatedName}" `,
      ` TOC \\b ${generatedName} \\o "1-3" `,
    ]);
    expect(document.getElementsByTagName('w:hyperlink')[0]?.getAttribute('w:anchor'))
      .toBe(generatedName);
    expect(collectBookmarkReferenceNamesInXml(rewritten.xml)).toEqual([generatedName]);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.6.2
  // @conformance ECMA-376 edition 5, Part 1 § 17.16.5.45
  // @conformance ECMA-376 edition 5, Part 1 § 17.16.22
  test('applies one bookmark/field map to every WordprocessingML XML part', async () => {
    const archive = await DocxArchive.load(await buildDocxFromBodyXml(
      '<w:p><w:bookmarkStart w:id="1" w:name="SharedTarget"/>' +
      '<w:r><w:t>Target</w:t></w:r><w:bookmarkEnd w:id="1"/></w:p>',
    ));
    archive.setFile(
      'word/header1.xml',
      `<w:hdr xmlns:w="${W_NS}"><w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r>` +
        '<w:r><w:instrText> REF Shared</w:instrText></w:r>' +
        '<w:r><w:instrText>Target </w:instrText></w:r>' +
        '<w:r><w:fldChar w:fldCharType="end"/></w:r></w:p></w:hdr>',
    );
    const renames = createOriginalBookmarkRenameMap(
      ['SharedTarget'],
      await collectWordPartBookmarkNames([archive]),
    );

    const result = await renameOriginalBookmarkTargetsAcrossWordParts(archive, renames);
    const header = await archive.getFile('word/header1.xml');

    expect(result).toEqual({
      renamedBookmarks: 1,
      rewrittenFields: 1,
      rewrittenHyperlinks: 0,
    });
    expect(await archive.getDocumentXml()).toContain('w:name="_safe_docx_original_1"');
    expect(instruction(header ?? '')).toBe(' REF _safe_docx_original_1 ');
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.16.22
  test('renames the bookmark in a relationship and leaves every other target alone', async () => {
    const archive = await DocxArchive.load(await buildDocxFromBodyXml('<w:p/>'));
    archive.setFile('word/_rels/header1.xml.rels', relationshipsXml);
    archive.setFile('word/_rels/header2.xml.rels', relationshipsXml.replace('#SharedTarget', '#Unrelated'));
    const result = await renameOriginalBookmarkTargetsAcrossWordParts(archive, new Map([['SharedTarget', '_safe_docx_original_1']]));
    expect(result).toEqual({ renamedBookmarks: 0, rewrittenFields: 0, rewrittenHyperlinks: 1 });
    expect(targets((await archive.getFile('word/_rels/header1.xml.rels'))!)).toEqual(
      ['#_safe_docx_original_1', '#Other', 'https://example.com/#SharedTarget', '#NoId', null]);
    expect(await archive.getFile('word/_rels/header2.xml.rels')).toBe(relationshipsXml.replace('#SharedTarget', '#Unrelated'));
  });
});

const relationshipsXml = '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
  + ['Id="rId1" Target="#SharedTarget"', 'Id="rId2" Target="#Other"', 'Id="rId3" Target="https://example.com/#SharedTarget" TargetMode="External"', 'Target="#NoId"', 'Id="rId5"']
    .map((attributes) => `<Relationship ${attributes}/>`).join('') + '</Relationships>';

function targets(xml: string): (string | null)[] {
  return Array.from(parseXml(xml).getElementsByTagNameNS('*', 'Relationship')).map((relationship) => relationship.getAttribute('Target'));
}

// @conformance ECMA-376 edition 5, Part 1 § 17.16.22
describe('writeBookmarkLinksAsAnchors', () => {
  const story = (...links: string[]) =>
    `<w:hdr xmlns:w="${W_NS}" xmlns:r="${R_NS}"><w:p>${links.map((attributes) => `<w:hyperlink ${attributes}/>`).join('')}</w:p></w:hdr>`;

  test('writes the bookmark of a relationship as the anchor of its link', () => {
    const written = parseXml(writeBookmarkLinksAsAnchors(story('r:id="rId1"', 'r:id="rId3"', 'r:id="rId2" w:anchor="Own"', 'w:anchor="Plain"'), relationshipsXml));
    expect(Array.from(written.getElementsByTagName('w:hyperlink')).map((link) => [link.getAttribute('r:id') || null, link.getAttribute('w:anchor') || null])).toEqual([
      [null, 'SharedTarget'], ['rId3', null], ['rId2', 'Own'], [null, 'Plain'],
    ]);
  });

  test('returns the story as it is when no link leads to a bookmark', () => {
    const external = story('r:id="rId3"');
    expect(writeBookmarkLinksAsAnchors(external, relationshipsXml)).toBe(external);
    expect(writeBookmarkLinksAsAnchors(external, undefined)).toBe(external);
  });
});

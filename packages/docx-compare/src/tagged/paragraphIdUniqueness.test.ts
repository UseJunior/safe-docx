/**
 * A replaced footnote's deleted and inserted copies can share a w14:paraId;
 * Microsoft Word refuses such a package as corrupt (nvca-coi-2024-to-2025,
 * found by the Word check). The final pass drops every later duplicate and
 * leaves comment paragraphs, which comment metadata is keyed on, alone.
 */

import { describe, expect } from 'vitest';
import { DocxArchive, buildSyntheticDocx } from '@usejunior/docx-core';
import { testAllure } from '../testing/allure-test.js';
import { removeDuplicateParagraphIds } from './paragraphIdUniqueness.js';

const TEST_FEATURE = 'Unique Paragraph Ids';
const test = testAllure.epic('Document Comparison').withLabels({ feature: TEST_FEATURE });
const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml"';
const p = (paraId: string, text: string) => `<w:p w14:paraId="${paraId}" w14:textId="77777777"><w:r><w:t>${text}</w:t></w:r></w:p>`;

async function paraIds(document: Buffer, part: string): Promise<string[]> {
  const xml = (await (await DocxArchive.load(document)).getFile(part))!;
  return [...xml.matchAll(/w14:paraId="([0-9A-F]+)"/gu)].map((match) => match[1]!);
}

describe('removeDuplicateParagraphIds', () => {
  test('keeps the first holder of each paragraph id and drops later duplicates', async () => {
    const archive = await DocxArchive.load(await buildSyntheticDocx({
      paragraphs: ['Body'], footnoteOnParagraph: 0, footnoteText: 'placeholder',
    }));
    archive.setDocumentXml(`<w:document ${NS}><w:body>${p('0000000A', 'Body')}${p('0000000C', 'Clash with comment')}<w:sectPr/></w:body></w:document>`);
    archive.setFile('word/footnotes.xml', `<w:footnotes ${NS}>`
      + `<w:footnote w:id="2">${p('0000000B', 'Deleted copy')}</w:footnote>`
      + `<w:footnote w:id="3">${p('0000000B', 'Inserted copy')}${p('0000000A', 'Clash with body')}</w:footnote>`
      + '</w:footnotes>');
    archive.setFile('word/comments.xml', `<w:comments ${NS}><w:comment w:id="0" w:author="A">${p('0000000C', 'Comment')}</w:comment></w:comments>`);
    const fixed = await removeDuplicateParagraphIds(await archive.save());
    expect(await paraIds(fixed, 'word/comments.xml')).toEqual(['0000000C']);
    expect(await paraIds(fixed, 'word/document.xml')).toEqual(['0000000A']);
    expect(await paraIds(fixed, 'word/footnotes.xml')).toEqual(['0000000B']);
  });

  test('leaves the repeated ids Word writes in a text box\'s mc:Fallback', async () => {
    const archive = await DocxArchive.load(await buildSyntheticDocx({ paragraphs: ['Body'] }));
    const mc = 'xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"';
    archive.setDocumentXml(`<w:document ${NS} ${mc}><w:body><w:p><w:r><mc:AlternateContent>`
      + `<mc:Choice Requires="wps">${p('0000000D', 'Box')}</mc:Choice><mc:Fallback>${p('0000000D', 'Box')}</mc:Fallback>`
      + '</mc:AlternateContent></w:r></w:p><w:sectPr/></w:body></w:document>');
    const document = await archive.save();
    expect(await removeDuplicateParagraphIds(document)).toBe(document);
  });

  test('returns the same buffer when every paragraph id is unique', async () => {
    const document = await buildSyntheticDocx({ paragraphs: ['One', 'Two'] });
    expect(await removeDuplicateParagraphIds(document)).toBe(document);
  });
});

/**
 * A section usually ends in an empty paragraph that holds its `w:sectPr`. The
 * aligner gives every empty paragraph the same key, so a blank line inserted
 * earlier in the section took the break paragraph's place, and an unchanged
 * break was tracked as removed and added. Reject All then left the removed
 * break's header references on the next section, and the comparison was
 * refused (nhs-standard-contract-particulars-full-2024-to-2025, #1666). A
 * comparison refused by the checks is now tried again with breaks aligned to
 * breaks.
 */

import { describe, expect, test } from 'vitest';
import { DocxArchive, parseXml } from '@usejunior/docx-core';
import { buildDocxFromBodyXml } from '@usejunior/docx-core/testing';
import { compareDocuments } from '../index.js';
import { acceptAllChanges, rejectAllChanges } from './trackChangesAcceptorAst.js';

const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const EMPTY = '<w:p/>';
const sectionEnd = (width: number, header?: number) =>
  `<w:p><w:pPr><w:sectPr>${header ? `<w:headerReference w:type="default" r:id="rIdH${header}"/>` : ''}<w:pgSz w:w="${width}" w:h="11906"/></w:sectPr></w:pPr></w:p>`;
const table = (text: string) =>
  `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid><w:tr><w:tc><w:tcPr/>${p(text)}</w:tc></w:tr></w:tbl>`;

/** A document with two headers for `sectionEnd` to refer to. */
async function withHeaders(body: string): Promise<Buffer> {
  const OFFICE = 'http://schemas.openxmlformats.org';
  const archive = await DocxArchive.load(await buildDocxFromBodyXml(body));
  const each = (part: (number: number) => string) => [1, 2].map(part).join('');
  const xml = await archive.getDocumentXml();
  if (!xml.includes('xmlns:r=')) {
    archive.setDocumentXml(xml.replace('<w:document ', `<w:document xmlns:r="${OFFICE}/officeDocument/2006/relationships" `));
  }
  archive.setFile('word/_rels/document.xml.rels', `<Relationships xmlns="${OFFICE}/package/2006/relationships">${each((number) =>
    `<Relationship Id="rIdH${number}" Type="${OFFICE}/officeDocument/2006/relationships/header" Target="header${number}.xml"/>`)}</Relationships>`);
  for (const number of [1, 2]) {
    archive.setFile(`word/header${number}.xml`, `<w:hdr xmlns:w="${OFFICE}/wordprocessingml/2006/main">${p(`Header ${number}`)}</w:hdr>`);
  }
  archive.setFile('[Content_Types].xml', (await archive.getFile('[Content_Types].xml'))!.replace('</Types>', `${each((number) =>
    `<Override PartName="/word/header${number}.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>`)}</Types>`));
  return archive.save();
}

async function compare(original: string, revised: string) {
  return compareFiles(await buildDocxFromBodyXml(original), await buildDocxFromBodyXml(revised));
}

async function compareFiles(original: Buffer, revised: Buffer) {
  const result = await compareDocuments(original, revised, { author: 'Comparator' });
  return { ...result, xml: await (await DocxArchive.load(result.document)).getDocumentXml() };
}

/** The width of every section, and the paragraph that ends it: kept, inserted or deleted. */
function sections(xml: string): string[] {
  return Array.from(parseXml(xml).getElementsByTagName('w:sectPr'))
    .filter((sectPr) => (sectPr.parentNode as Element).tagName !== 'w:sectPrChange')
    .map((sectPr) => {
      const width = sectPr.getElementsByTagName('w:pgSz').item(0)?.getAttribute('w:w') ?? 'last';
      const pPr = sectPr.parentNode as Element;
      const mark = ['w:ins', 'w:del'].find((tag) => pPr.tagName === 'w:pPr' && pPr.getElementsByTagName(tag).length > 0);
      return `${width} ${mark ?? 'kept'}`;
    });
}

/** @conformance ECMA-376 edition 5, Part 1 § 17.6.18 */
describe('the empty paragraph that ends a section', () => {
  for (const change of ['added', 'removed'] as const) {
    test(`stays when a blank line is ${change} before two breaks with their own headers`, async () => {
      const breaks = sectionEnd(16838, 1) + sectionEnd(12240, 2);
      const without = await withHeaders(p('Schedule 4') + breaks + p('Schedule 5'));
      const withBlank = await withHeaders(p('Schedule 4') + EMPTY + breaks + p('Schedule 5'));
      const [original, revised] = change === 'added' ? [without, withBlank] : [withBlank, without];
      const { xml } = await compareFiles(original, revised);
      const kept = ['16838 kept', '12240 kept', 'last kept'];
      expect(sections(xml)).toEqual(kept);
      expect(sections(rejectAllChanges(xml))).toEqual(kept);
      expect(sections(acceptAllChanges(xml))).toEqual(kept);
    });
  }

  // These publish without the preference, which would make them worse.
  test('does not cost the tracked edit in a table before the break', async () => {
    const { xml } = await compare(
      p('Intro') + table('Bravo clause') + sectionEnd(16838) + p('Next'),
      p('Intro') + table('Bravo clause may') + EMPTY + sectionEnd(16838) + p('Next'),
    );
    expect(Array.from(parseXml(xml).getElementsByTagName('w:del')).map((change) => change.textContent).join('')).toBe('');
  });

  test('does not refuse a last blank line moved up before the break', async () => {
    const spaced = `<w:p><w:pPr><w:spacing w:after="120"/></w:pPr><w:r><w:t>Reserved</w:t></w:r></w:p>`;
    const { xml } = await compare(
      p('Schedule 4') + sectionEnd(16838) + spaced + EMPTY,
      p('Schedule 4') + EMPTY + sectionEnd(16838) + spaced,
    );
    expect(sections(rejectAllChanges(xml))).toEqual(['16838 kept', 'last kept']);
  });

  test('keeps its own formatting on Reject All when a blank line is added before it', async () => {
    const formatted = sectionEnd(16838).replace('<w:pPr>', '<w:pPr><w:spacing w:before="480" w:after="480"/><w:ind w:left="720"/>');
    const { xml } = await compare(p('Alpha') + formatted + p('Bravo'), p('Alpha') + EMPTY + formatted + p('Bravo'));
    const end = parseXml(rejectAllChanges(xml)).getElementsByTagName('w:sectPr').item(0)!.parentNode as Element;
    expect(end.getElementsByTagName('w:ind').item(0)?.getAttribute('w:left')).toBe('720');
    expect(end.getElementsByTagName('w:spacing').item(0)?.getAttribute('w:before')).toBe('480');
  });

  test('leaves more of the document unchanged when it can pair with a blank line instead', async () => {
    // Keeping both the break and the blank line would mean tracking the clause between them as moved.
    const { xml } = await compare(
      p('Alpha') + sectionEnd(16838) + p('Bravo clause') + EMPTY + p('Charlie'),
      p('Alpha') + EMPTY + p('Bravo clause') + sectionEnd(16838) + p('Charlie'),
    );
    const tracked = ['w:ins', 'w:del', 'w:moveFrom', 'w:moveTo']
      .flatMap((tag) => Array.from(parseXml(xml).getElementsByTagName(tag))).map((change) => change.textContent).join('');
    expect(tracked).toBe('');
    expect(sections(rejectAllChanges(xml))).toEqual(['16838 kept', 'last kept']);
    expect(sections(acceptAllChanges(xml))).toEqual(['16838 kept', 'last kept']);
  });

  test('is still tracked when the section break itself is added or removed', async () => {
    const without = p('Schedule 4') + EMPTY + p('Schedule 5');
    const withBreak = p('Schedule 4') + sectionEnd(16838) + p('Schedule 5');
    const added = await compare(without, withBreak);
    expect(sections(rejectAllChanges(added.xml))).toEqual(['last kept']);
    expect(sections(acceptAllChanges(added.xml))).toEqual(['16838 kept', 'last kept']);
    const removed = await compare(withBreak, without);
    expect(sections(rejectAllChanges(removed.xml))).toEqual(['16838 kept', 'last kept']);
    expect(sections(acceptAllChanges(removed.xml))).toEqual(['last kept']);
  });
});

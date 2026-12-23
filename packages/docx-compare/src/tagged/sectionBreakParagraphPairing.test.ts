/**
 * A section usually ends in an empty paragraph that holds its `w:sectPr`. The
 * aligner gives every empty paragraph the same key, so a blank line inserted
 * earlier in the section took the break paragraph's place, and an unchanged
 * break was tracked as removed and added. Reject All then left the removed
 * break's header references on the next section, and the comparison was
 * refused (nhs-standard-contract-particulars-full-2024-to-2025, #1666).
 */

import { describe, expect, test } from 'vitest';
import { DocxArchive, parseXml } from '@usejunior/docx-core';
import { buildDocxFromBodyXml } from '@usejunior/docx-core/testing';
import { compareDocuments } from '../index.js';
import { acceptAllChanges, rejectAllChanges } from './trackChangesAcceptorAst.js';

const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
const EMPTY = '<w:p/>';
const sectionEnd = (width: number) =>
  `<w:p><w:pPr><w:sectPr><w:pgSz w:w="${width}" w:h="11906"/></w:sectPr></w:pPr></w:p>`;
const table = (text: string) =>
  `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid><w:tr><w:tc><w:tcPr/>${p(text)}</w:tc></w:tr></w:tbl>`;

async function compare(original: string, revised: string) {
  const result = await compareDocuments(
    await buildDocxFromBodyXml(original), await buildDocxFromBodyXml(revised), { author: 'Comparator' },
  );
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
  test('stays when a blank line is inserted before a replaced table', async () => {
    const { xml } = await compare(
      p('Schedule 4') + table('Old wording entirely') + sectionEnd(16838) + p('Schedule 5'),
      p('Schedule 4') + p('A new note') + EMPTY + table('Something else altogether') + sectionEnd(16838) + p('Schedule 5'),
    );
    expect(sections(xml)).toEqual(['16838 kept', 'last kept']);
    expect(sections(rejectAllChanges(xml))).toEqual(['16838 kept', 'last kept']);
    expect(sections(acceptAllChanges(xml))).toEqual(['16838 kept', 'last kept']);
  });

  test('stays when a blank line is removed before it', async () => {
    const { xml } = await compare(
      p('Schedule 4') + EMPTY + p('An old note') + sectionEnd(16838) + p('Schedule 5'),
      p('Schedule 4') + sectionEnd(16838) + p('Schedule 5'),
    );
    expect(sections(xml)).toEqual(['16838 kept', 'last kept']);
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

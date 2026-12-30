import { describe, expect, test } from 'vitest';
import { OOXML, getParagraphText } from '@usejunior/docx-core';
import { assertSuccess, createTestSessionManager, openSession, registerCleanup } from '../testing/session-test-utils.js';
import type { DocxSession } from '../session/manager.js';
import { insertParagraph } from './insert_paragraph.js';

registerCleanup();

const BY = 'w:author="Other" w:date="2026-01-01T00:00:00Z"';
const RIGHT = '<w:jc w:val="right"/>';
const mark = (name: string) => `<w:rPr><w:${name} w:id="7" ${BY}/></w:rPr>`;
/** What another author left pending on the paragraph that the new one is modelled on: [its properties, its run's]. */
const PENDING: Record<string, readonly [string, string]> = {
  deletion: [mark('del'), ''],
  insertion: [mark('ins'), ''],
  'move away': [mark('moveFrom'), ''],
  'move here': [mark('moveTo'), ''],
  'paragraph formatting': [`<w:pPrChange w:id="7" ${BY}><w:pPr><w:jc w:val="left"/></w:pPr></w:pPrChange>`, ''],
  'mark formatting': [`<w:rPr><w:b/><w:rPrChange w:id="7" ${BY}><w:rPr/></w:rPrChange></w:rPr>`, ''],
  numbering: [`<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/><w:ins w:id="7" ${BY}/></w:numPr>`, ''],
  'text formatting': ['', `<w:rPr><w:b/><w:rPrChange w:id="7" ${BY}><w:rPr/></w:rPrChange></w:rPr>`],
};

/**
 * A new paragraph copies the formatting of the one beside it, not that
 * paragraph's pending changes: those record what their author did there.
 * @see https://github.com/UseJunior/safe-docx/issues/2065
 */
describe.each([undefined, 'Editor'])('insert_paragraph beside another author\'s pending change, author %s', (defaultAiAuthor) => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test.each(Object.entries(PENDING).flatMap(([name, xml]) => (['BEFORE', 'AFTER'] as const).map((position) => ({ name, position, xml }))))(
    '$position a paragraph with a pending $name',
    async ({ position, xml: [paragraphChange, runChange] }) => {
      const { mgr, inputPath: file_path, paraIds } = await openSession([], {
        mgr: createTestSessionManager({ defaultAiAuthor }),
        xml: `<w:document xmlns:w="${OOXML.W_NS}"><w:body><w:p><w:r><w:t>First</w:t></w:r></w:p>`
          + `<w:p><w:pPr>${paragraphChange.startsWith('<w:numPr>') ? `${paragraphChange}${RIGHT}` : `${RIGHT}${paragraphChange}`}</w:pPr><w:r>${runChange}<w:t>Beside</w:t></w:r></w:p>`
          + '<w:p><w:r><w:t>Last</w:t></w:r></w:p><w:sectPr/></w:body></w:document>',
      });
      // The session gets a new document with each edit.
      const find = async (text: string) => {
        const { doc } = (await mgr.getSessionByFilePath(file_path)) as DocxSession;
        return Array.from(doc.getDocumentXmlClone().getElementsByTagNameNS(OOXML.W_NS, 'p'))
          .find((paragraph) => getParagraphText(paragraph) === text)!;
      };
      const before = (await find('Beside')).toString();

      assertSuccess(await insertParagraph(mgr, {
        file_path, positional_anchor_node_id: paraIds[1]!, position, new_string: 'New', instruction: 'add',
      }));

      const added = await find('New');
      const authors = Array.from(added.getElementsByTagNameNS(OOXML.W_NS, '*'))
        .flatMap((element) => element.getAttributeNS(OOXML.W_NS, 'author') ?? []);
      // Tracked: the new mark and the new text, both the editor's.
      expect(authors).toEqual(defaultAiAuthor ? [defaultAiAuthor, defaultAiAuthor] : []);
      expect(added.getElementsByTagNameNS(OOXML.W_NS, 'jc')[0]!.getAttributeNS(OOXML.W_NS, 'val')).toBe('right');
      expect((await find('Beside')).toString()).toBe(before);
    },
  );
});

/**
 * An empty `w:rPr` sets nothing. Copied to the new paragraph, it stayed in the
 * untracked result only, and the tracked insert was refused.
 * @see https://github.com/UseJunior/safe-docx/issues/2063
 */
// @conformance ECMA-376 edition 5, Part 1 § 17.13.5.20
test.each(['BEFORE', 'AFTER'] as const)('a tracked insert %s a paragraph whose mark has an empty w:rPr is accepted', async (position) => {
  const { mgr, inputPath: file_path, paraIds } = await openSession([], {
    mgr: createTestSessionManager({ defaultAiAuthor: 'Editor' }),
    xml: `<w:document xmlns:w="${OOXML.W_NS}"><w:body><w:p><w:pPr>${RIGHT}<w:rPr/></w:pPr><w:r><w:t>Beside</w:t></w:r></w:p>`
      + '<w:p><w:r><w:t>Last</w:t></w:r></w:p><w:sectPr/></w:body></w:document>',
  });
  assertSuccess(await insertParagraph(mgr, {
    file_path, positional_anchor_node_id: paraIds[0]!, position, new_string: 'New', instruction: 'add',
  }));
  const { doc } = (await mgr.getSessionByFilePath(file_path)) as DocxSession;
  expect(doc.readParagraphs().paragraphs.map((paragraph) => paragraph.text))
    .toEqual(position === 'BEFORE' ? ['New', 'Beside', 'Last'] : ['Beside', 'New', 'Last']);
});

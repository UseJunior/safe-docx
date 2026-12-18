import { describe, expect, test } from 'vitest';
import { parseXml } from '../src/primitives/xml.js';
import { OOXML } from '../src/primitives/namespaces.js';
import { getParagraphBookmarkId, insertParagraphBookmarks } from '../src/primitives/bookmarks.js';


function makeDoc(bodyXml: string): Document {
  const xml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:document xmlns:w="${OOXML.W_NS}">` +
    `<w:body>${bodyXml}</w:body>` +
    `</w:document>`;
  return parseXml(xml);
}

describe('Traceability: docx-primitives — Paragraph Bookmarks', () => {
  test(
    'insertParagraphBookmarks mints IDs matching expected pattern',
    async () => {
      let doc!: Document;
      let result: unknown;
      doc = makeDoc('<w:p><w:r><w:t>First</w:t></w:r></w:p><w:p><w:r><w:t>Second</w:t></w:r></w:p>');

      result = insertParagraphBookmarks(doc, 'test-attachment');

      {
        const paras = doc.getElementsByTagNameNS(OOXML.W_NS, 'p');
        for (let i = 0; i < paras.length; i++) {
          const id = getParagraphBookmarkId(paras[i]);
          expect(id).not.toBeNull();
          expect(id).toMatch(/^_bk_[0-9a-f]{10}$/);
        }
      }
    },
  );

  test(
    'getParagraphBookmarkId retrieves minted ID',
    async () => {
      let doc!: Document;
      let id: string | null = null;

      doc = makeDoc('<w:p><w:r><w:t>Test</w:t></w:r></w:p>');
      insertParagraphBookmarks(doc, 'test-attachment');

      {
        const para = doc.getElementsByTagNameNS(OOXML.W_NS, 'p')[0];
        id = getParagraphBookmarkId(para);
              }

      expect(id).not.toBeNull();
      expect(id).toMatch(/^_bk_[0-9a-f]{10}$/);
    },
  );

  test('preserves and resolves a legacy 12-hex paragraph bookmark', () => {
    const legacyId = '_bk_a3f29c10b8e4';
    const doc = makeDoc(
      `<w:p><w:bookmarkStart w:id="1" w:name="${legacyId}"/><w:r><w:t>Legacy</w:t></w:r><w:bookmarkEnd w:id="1"/></w:p>`,
    );

    insertParagraphBookmarks(doc, 'test-attachment');

    const paragraph = doc.getElementsByTagNameNS(OOXML.W_NS, 'p')[0]!;
    expect(getParagraphBookmarkId(paragraph)).toBe(legacyId);
  });
});

import { describe, expect, test } from 'vitest';

import { readFile } from './read_file.js';
import { insertParagraph } from './insert_paragraph.js';
import { openSession, assertSuccess, registerCleanup } from '../testing/session-test-utils.js';
import { firstParaIdFromToon } from '../testing/docx_test_utils.js';


describe('insert_paragraph validation + tag handling', () => {
  registerCleanup();

  test('rejects invalid position values and missing anchors', async () => {
    let opened: Awaited<ReturnType<typeof openSession>>;
    let paraId: string;
    let invalidPosition: Awaited<ReturnType<typeof insertParagraph>>;
    let missingAnchor: Awaited<ReturnType<typeof insertParagraph>>;

    opened = await openSession(['Anchor paragraph']);
    paraId = firstParaIdFromToon(opened.content);
    invalidPosition = await insertParagraph(opened.mgr, {
      file_path: opened.filePath,
      positional_anchor_node_id: paraId,
      new_string: 'new text',
      instruction: 'invalid position test',
      position: 'LEFT',
    });
    {
      expect(invalidPosition.success).toBe(false);
      if (!invalidPosition.success) expect(invalidPosition.error.code).toBe('INVALID_POSITION');
    }
    missingAnchor = await insertParagraph(opened.mgr, {
      file_path: opened.filePath,
      positional_anchor_node_id: '_bk_missing',
      new_string: 'new text',
      instruction: 'missing anchor test',
      position: 'AFTER',
    });
    {
      expect(missingAnchor.success).toBe(false);
      if (!missingAnchor.success) expect(missingAnchor.error.code).toBe('ANCHOR_NOT_FOUND');
    }
  });

  test('returns INSERT_ERROR for malformed inline tags', async () => {
    let opened: Awaited<ReturnType<typeof openSession>>;
    let paraId: string;
    let malformed: Awaited<ReturnType<typeof insertParagraph>>;

    opened = await openSession(['Anchor paragraph']);
    paraId = firstParaIdFromToon(opened.content);
    malformed = await insertParagraph(opened.mgr, {
      file_path: opened.filePath,
      positional_anchor_node_id: paraId,
      new_string: '<b>broken tag',
      instruction: 'malformed tags',
      position: 'AFTER',
    });
    {
      expect(malformed.success).toBe(false);
      if (!malformed.success) {
        expect(malformed.error.code).toBe('UNBALANCED_BOLD_TAGS');
      }
    }
  });

  test('strips hyperlink tags in default mode and inserts clean text', async () => {
    let opened: Awaited<ReturnType<typeof openSession>>;
    let paraId: string;
    let inserted: Awaited<ReturnType<typeof insertParagraph>>;
    let read: Awaited<ReturnType<typeof readFile>>;

    opened = await openSession(['Anchor paragraph']);
    paraId = firstParaIdFromToon(opened.content);
    inserted = await insertParagraph(opened.mgr, {
      file_path: opened.filePath,
      positional_anchor_node_id: paraId,
      new_string: 'Link: <a href="https://example.com">Example</a> and Term',
      instruction: 'strip unsupported tags',
      position: 'AFTER',
    });
    assertSuccess(inserted, 'insert_paragraph default tags');
    {
      read = await readFile(opened.mgr, {
        file_path: opened.filePath,
        node_ids: [String(inserted.new_paragraph_id)],
        format: 'simple',
      });
      assertSuccess(read, 'read inserted');
      const content = String(read.content);
      expect(content).toContain('Link: Example and Term');
      expect(content).not.toContain('<a ');
    }
  });
});

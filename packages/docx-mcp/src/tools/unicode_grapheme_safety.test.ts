import { describe, expect, test } from 'vitest';

import { readFile } from './read_file.js';
import { replaceText } from './replace_text.js';
import { firstParaIdFromToon } from '../testing/docx_test_utils.js';
import {
  assertSuccess,
  openSession,
  registerCleanup,
} from '../testing/session-test-utils.js';

type JsonNode = {
  id: string;
  clean_text: string;
};

async function readCleanTextById(
  mgr: Parameters<typeof readFile>[0],
  filePath: string,
  paragraphId: string,
): Promise<string> {
  const read = await readFile(mgr, {
    file_path: filePath,
    node_ids: [paragraphId],
    format: 'json',
  });
  assertSuccess(read, 'read_file json');
  const nodes = JSON.parse(String(read.content)) as JsonNode[];
  expect(nodes.length).toBe(1);
  return nodes[0]!.clean_text;
}

describe('replace_text: unicode grapheme safety', () => {
  registerCleanup();

  test('replace_text preserves untouched ZWJ emoji, combining marks, and RTL text', async () => {
    let opened: Awaited<ReturnType<typeof openSession>>;
    let paraId: string;
    let after: string;

    {
      const initial = `Lead 👩‍💻 coder Cafe\u0301 says مرحبا بالعالم`;
      opened = await openSession([initial], { prefix: 'safe-docx-unicode-preserve-' });
      paraId = firstParaIdFromToon(opened.content);
    }

    {
      const edited = await replaceText(opened.mgr, {
        file_path: opened.filePath,
        target_paragraph_id: paraId,
        old_string: 'coder',
        new_string: 'engineer',
        instruction: 'replace ascii token without touching unicode graphemes',
      });
      assertSuccess(edited, 'replace_text');
      after = await readCleanTextById(opened.mgr, opened.filePath, paraId);
    }

    {
      expect(after).toBe(`Lead 👩‍💻 engineer Cafe\u0301 says مرحبا بالعالم`);
    }
  });

  test('replace_text replaces a ZWJ emoji grapheme sequence without corruption', async () => {
    const zwj = '👩\u200d💻';
    const toneZwJ = '🧑🏽\u200d💻';
    let opened: Awaited<ReturnType<typeof openSession>>;
    let paraId: string;
    let after: string;

    {
      const xml =
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
        `<w:body>` +
        `<w:p>` +
        `<w:r><w:t>Role: 👩</w:t></w:r>` +
        `<w:r><w:t>\u200d💻, status: active</w:t></w:r>` +
        `</w:p>` +
        `</w:body>` +
        `</w:document>`;
      opened = await openSession([], { xml, prefix: 'safe-docx-unicode-zwj-' });
      paraId = firstParaIdFromToon(opened.content);
    }

    {
      const edited = await replaceText(opened.mgr, {
        file_path: opened.filePath,
        target_paragraph_id: paraId,
        old_string: zwj,
        new_string: toneZwJ,
        instruction: 'replace full zwj grapheme cluster',
      });
      assertSuccess(edited, 'replace_text');
      after = await readCleanTextById(opened.mgr, opened.filePath, paraId);
    }

    expect(after).toBe('Role: 🧑🏽‍💻, status: active');
    expect(after.includes(zwj)).toBe(false);
  });

  test('replace_text replaces decomposed combining sequence deterministically', async () => {
    const decomposed = `Cafe\u0301`;
    let opened: Awaited<ReturnType<typeof openSession>>;
    let paraId: string;
    let after: string;

    {
      opened = await openSession(
        [`Offer for ${decomposed} starts Monday`],
        { prefix: 'safe-docx-unicode-combining-' },
      );
      paraId = firstParaIdFromToon(opened.content);
    }

    {
      const edited = await replaceText(opened.mgr, {
        file_path: opened.filePath,
        target_paragraph_id: paraId,
        old_string: decomposed,
        new_string: 'Café',
        instruction: 'replace decomposed sequence with precomposed form',
      });
      assertSuccess(edited, 'replace_text');
      after = await readCleanTextById(opened.mgr, opened.filePath, paraId);
    }

    expect(after).toBe('Offer for Café starts Monday');
  });
});

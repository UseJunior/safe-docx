import { describe, expect, test } from 'vitest';
import { replaceText } from './replace_text.js';
import { readFile } from './read_file.js';
import { clearFormatting } from './clear_formatting.js';
import {
  assertSuccess,
  openSession,
  registerCleanup,
} from '../testing/session-test-utils.js';


describe('Editing Features', () => {
  registerCleanup();

  const XML_HDR = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>';
  const XML_FTR = '</w:body></w:document>';

  test('matches text across run boundaries', async () => {
    let opened: Awaited<ReturnType<typeof openSession>>;
    let paraId: string;
    let edited: Awaited<ReturnType<typeof replaceText>>;
    let read: Awaited<ReturnType<typeof readFile>>;

    {
      const xml = XML_HDR + '<w:p><w:r><w:t>Hello </w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>World</w:t></w:r></w:p>' + XML_FTR;
      opened = await openSession([], { xml });
      const session = await opened.mgr.getSessionByFilePath(opened.filePath);
      const { nodes } = await session!.doc.buildDocumentView();
      paraId = nodes[0]!.id;
    }
    edited = await replaceText(opened.mgr, {
      file_path: opened.inputPath,
      target_paragraph_id: paraId,
      old_string: 'Hello World',
      new_string: 'Hi Universe',
      instruction: 'test cross-run matching',
    });
    assertSuccess(edited, 'replace across run boundaries');
    read = await readFile(opened.mgr, {
      file_path: opened.inputPath,
      node_ids: [paraId],
      format: 'simple',
    });
    expect(String(read.content)).toContain('Hi Universe');
  });

  test('supports clear_formatting tool', async () => {
    let opened: Awaited<ReturnType<typeof openSession>>;
    let paraId: string;
    let cleared: Awaited<ReturnType<typeof clearFormatting>>;
    let read: Awaited<ReturnType<typeof readFile>>;

    {
      const xml = XML_HDR + '<w:p><w:r><w:rPr><w:b/><w:highlight w:val="yellow"/></w:rPr><w:t>Bold Highlight</w:t></w:r></w:p>' + XML_FTR;
      opened = await openSession([], { xml });
      const session = await opened.mgr.getSessionByFilePath(opened.filePath);
      const { nodes } = await session!.doc.buildDocumentView();
      paraId = nodes[0]!.id;
    }
    cleared = await clearFormatting(opened.mgr, {
      file_path: opened.inputPath,
      paragraph_ids: [paraId],
      clear_bold: true,
      clear_highlight: true,
    });
    assertSuccess(cleared, 'clear_formatting');
    {
      read = await readFile(opened.mgr, {
        file_path: opened.inputPath,
        node_ids: [paraId],
        format: 'json',
      });
      assertSuccess(read, 'read after clear_formatting');
      const responseNodes = JSON.parse(read.content as string);
      const node = responseNodes[0];

      expect(node.body_run_formatting, 'body_run_formatting should be defined').toBeDefined();
      expect(node.body_run_formatting.bold).toBe(false);
      expect(node.body_run_formatting.highlightVal).toBe(false);
    }
  });
});

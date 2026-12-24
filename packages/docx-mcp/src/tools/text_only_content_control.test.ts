import { describe, expect, test } from 'vitest';
import { assertFailure, assertSuccess, createTestSessionManager, openSession, registerCleanup } from '../testing/session-test-utils.js';
import { addComment } from './add_comment.js';
import { addFootnote } from './add_footnote.js';
import { readFile } from './read_file.js';

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const control = (content: string) =>
  `<w:sdt><w:sdtPr><w:alias w:val="Party"/><w:text/></w:sdtPr><w:sdtContent>${content}</w:sdtContent></w:sdt>`;
const XML = '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>'
  + `<w:p>${run('Sold to ')}${control(run('ACME Ltd'))}${run(' today and to nobody else')}</w:p>`
  + control(`<w:p>${run('Block text.')}</w:p>`)
  + '<w:sectPr/></w:body></w:document>';

registerCleanup();

// @conformance ECMA-376 edition 5, Part 1 § 17.5.2.44
describe.each([['no author', null], ['a tracked author', 'Editor']])('content controls that hold only text, with %s', (_name, defaultAiAuthor) => {
  async function open() {
    const { mgr, inputPath: file_path, paraIds } = await openSession([], { mgr: createTestSessionManager({ defaultAiAuthor }), xml: XML });
    const text = async () => {
      const read = await readFile(mgr, { file_path });
      assertSuccess(read);
      return String(read.content);
    };
    return { mgr, file_path, paraIds, before: await text(), text };
  }
  const comment = { author: 'Ed', text: 'Check' };

  test('add_comment warns only when the comment covers more than the requested text', async () => {
    const { mgr, file_path, paraIds } = await open();
    const whole = await addComment(mgr, { file_path, target_paragraph_id: paraIds[0]!, anchor_text: 'ACME Ltd', ...comment });
    assertSuccess(whole);
    expect(whole.warnings).toBeUndefined();
    const part = await addComment(mgr, { file_path, target_paragraph_id: paraIds[0]!, anchor_text: 'ACME', ...comment });
    assertSuccess(part);
    expect(part.warnings).toEqual([expect.stringContaining('covers the whole content control')]);
  });

  test('add_footnote accepts the end of the text and refuses the middle', async () => {
    const { mgr, file_path, paraIds, before, text } = await open();
    assertFailure(await addFootnote(mgr, { file_path, target_paragraph_id: paraIds[0]!, after_text: 'ACME', text: 'Note' }), 'UNSUPPORTED_EDIT');
    expect(await text()).toBe(before);
    assertSuccess(await addFootnote(mgr, { file_path, target_paragraph_id: paraIds[0]!, after_text: 'Ltd', text: 'Note' }));
    expect(await text()).toContain('Sold to ACME Ltd[^1] today');
  });

  test('both tools refuse a paragraph inside the control and name the control', async () => {
    const { mgr, file_path, paraIds, before, text } = await open();
    for (const result of [
      await addComment(mgr, { file_path, target_paragraph_id: paraIds[1]!, ...comment }),
      await addFootnote(mgr, { file_path, target_paragraph_id: paraIds[1]!, text: 'Note' }),
    ]) {
      assertFailure(result, 'UNSUPPORTED_EDIT');
      expect(JSON.stringify(result)).toContain('alias \\"Party\\"');
    }
    expect(await text()).toBe(before);
  });
});

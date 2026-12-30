import { describe, expect, test } from 'vitest';
import { OOXML } from '@usejunior/docx-core';
import { acceptChanges, buildDocxFromBodyXml, rejectChanges } from '@usejunior/docx-core/testing';
import { SessionManager } from '../session/manager.js';
import { batchEdit } from './batch_edit.js';
import { replaceText } from './replace_text.js';

const BY = 'w:author="Other" w:date="2026-01-01T00:00:00Z"';
const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const pending = (name: 'del' | 'moveFrom') =>
  `<w:${name} w:id="5" ${BY}><w:r><w:${name === 'del' ? 'delText' : 't'}>theirs</w:${name === 'del' ? 'delText' : 't'}></w:r></w:${name}>`;
const texts = (xml: Document) => Array.from(xml.getElementsByTagNameNS(OOXML.W_NS, 'p'))
  .map((paragraph) => Array.from(paragraph.getElementsByTagNameNS(OOXML.W_NS, 't')).map((text) => text.textContent).join(''));

/**
 * A paragraph whose live text is all deleted stays while another author's
 * deletion is pending in it, as in Word
 * (scripts/oracle/word/evidence/issue-2140-word-16.118.1.json). Tracked, the
 * mark used to be deleted as well, so the two results differed and the edit was refused.
 * @see https://github.com/UseJunior/safe-docx/issues/2140
 */
describe.each(['Editor', undefined])('replace_text that empties a paragraph beside a pending deletion, author %s', (defaultAiAuthor) => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test.each([
    ['after the text', run('GONE') + pending('del')],
    ['before the text', pending('del') + run('GONE')],
    ['as a move away', run('GONE') + pending('moveFrom')],
    ['inside an insertion with the text', `<w:ins w:id="4" ${BY}>${run('GONE')}${pending('del')}</w:ins>`],
  ])('keeps the paragraph: %s', async (_name, content) => {
    const manager = new SessionManager({ defaultAiAuthor });
    const file_path = '/virtual/pending.docx';
    const { doc } = await manager.createSession(
      await buildDocxFromBodyXml(`<w:p>${run('BEFORE')}</w:p><w:p>${content}</w:p><w:p>${run('AFTER')}</w:p>`), 'pending.docx', file_path);
    const { id } = doc.readParagraphs().paragraphs.find(({ text }) => text.includes('GONE'))!;
    expect(await replaceText(manager, { file_path, target_paragraph_id: id, old_string: 'GONE', new_string: '', instruction: 'Empty it' }))
      .toMatchObject({ success: true });
    const session = await manager.getSessionByFilePath(file_path) as { doc: typeof doc };
    const by = (author: string) => ({ filter: (revision: Element) => revision.getAttributeNS(OOXML.W_NS, 'author') === author });

    const accepted = session.doc.getDocumentXmlClone();
    acceptChanges(accepted);
    expect(texts(accepted)).toEqual(['BEFORE', '', 'AFTER']);

    // The other author's deletion can still be rejected on its own.
    const restored = session.doc.getDocumentXmlClone();
    if (defaultAiAuthor) acceptChanges(restored, by(defaultAiAuthor));
    rejectChanges(restored, { filter: (revision) => revision.getAttributeNS(OOXML.W_NS, 'id') === '5' });
    expect(texts(restored)).toEqual(['BEFORE', 'theirs', 'AFTER']);
    await manager.clearAllSessions();
  });
});

/**
 * Only a deletion that was there before the edit keeps the paragraph. One that
 * an earlier step of the same batch made does not; one that an earlier edit
 * made does, as in Word, where Accept All leaves the paragraph empty.
 */
// @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
test.each([
  ['one batch', ['BEFORE', 'AFTER']],
  ['two edits', ['BEFORE', '', 'AFTER']],
] as const)('emptying a paragraph in two steps: %s', async (how, expected) => {
  const manager = new SessionManager({ defaultAiAuthor: 'Editor' });
  const file_path = '/virtual/two-steps.docx';
  const { doc } = await manager.createSession(
    await buildDocxFromBodyXml(`<w:p>${run('BEFORE')}</w:p><w:p>${run('XX YY')}</w:p><w:p>${run('AFTER')}</w:p>`), 'two-steps.docx', file_path);
  const { id } = doc.readParagraphs().paragraphs.find(({ text }) => text === 'XX YY')!;
  const steps = ['XX ', 'YY'].map((old_string) => ({ target_paragraph_id: id, old_string, new_string: '', instruction: 'Empty it' }));
  if (how === 'one batch') {
    expect(await batchEdit(manager, {
      file_path, steps: steps.map((step, index) => ({ step_id: `step-${index}`, operation: 'replace_text', ...step })),
    })).toMatchObject({ success: true });
  } else {
    for (const step of steps) expect(await replaceText(manager, { file_path, ...step })).toMatchObject({ success: true });
  }
  const session = await manager.getSessionByFilePath(file_path) as { doc: typeof doc };
  const accepted = session.doc.getDocumentXmlClone();
  acceptChanges(accepted);
  expect(texts(accepted)).toEqual(expected);
  const rejected = session.doc.getDocumentXmlClone();
  rejectChanges(rejected);
  expect(texts(rejected)).toEqual(['BEFORE', 'XX YY', 'AFTER']);
  await manager.clearAllSessions();
});

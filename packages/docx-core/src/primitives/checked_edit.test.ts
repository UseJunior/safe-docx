import { describe, expect, it } from 'vitest';
import { buildDocxFromBodyXml } from '../testing/ooxml-fixtures.js';
import { createRevisionContext, type RevisionContext } from '../revisions/emit.js';
import { applyCheckedEdit } from './checked_edit.js';
import { DocxDocument } from './document.js';
import { RevisionFidelityViolation } from './revision_fidelity.js';

async function open(): Promise<{ doc: DocxDocument; id: string }> {
  const doc = await DocxDocument.load(await buildDocxFromBodyXml('<w:p><w:r><w:t>The first paragraph</w:t></w:r></w:p>'));
  doc.insertParagraphBookmarks('checked-edit');
  return { doc, id: doc.readParagraphs().paragraphs[0]!.id };
}
const context = (): RevisionContext => createRevisionContext({ author: 'Editor', date: '2026-01-01T00:00:00Z' });

/** @see https://github.com/UseJunior/safe-docx/issues/1956 */
describe('applyCheckedEdit', () => {
  it('returns the tracked copy and the result, and runs the edit twice', async () => {
    const { doc, id } = await open();
    const ctx = context();
    const before = await doc.getMutationSnapshot();
    const runs: Array<{ doc: DocxDocument; tracked: boolean }> = [];
    const checked = await applyCheckedEdit(doc, ctx, (copy, active) => {
      runs.push({ doc: copy, tracked: active !== undefined });
      copy.replaceText({ targetParagraphId: id, findText: 'first', replaceText: 'second' }, active);
      return runs.length;
    });

    expect(runs.map((run) => run.tracked)).toEqual([true, false]);
    expect(checked.doc).toBe(runs[0]!.doc);
    expect(checked.result).toBe(1);
    expect((await doc.getMutationSnapshot()).equals(before)).toBe(true);
    expect(ctx.idState.nextId).toBeGreaterThan(1);

    const rejected = checked.doc.fork();
    await rejected.rejectChanges();
    expect(rejected.getParagraphTextById(id)).toBe('The first paragraph');
    const accepted = checked.doc.fork();
    await accepted.acceptChanges();
    expect(accepted.getParagraphTextById(id)).toBe('The second paragraph');
  });

  it('refuses an edit that leaves part of its change untracked, and changes nothing', async () => {
    const { doc, id } = await open();
    const ctx = context();
    const before = await doc.getMutationSnapshot();
    await expect(applyCheckedEdit(doc, ctx, (copy, active) => {
      copy.replaceText({ targetParagraphId: id, findText: 'first', replaceText: 'second' }, active);
      copy.replaceText({ targetParagraphId: id, findText: 'paragraph', replaceText: 'clause' });
    })).rejects.toBeInstanceOf(RevisionFidelityViolation);
    expect((await doc.getMutationSnapshot()).equals(before)).toBe(true);
    expect(ctx.idState.nextId).toBe(1);
  });

  it('refuses an edit that cannot be made without tracking', async () => {
    const { doc } = await open();
    await expect(applyCheckedEdit(doc, context(), (_copy, active) => {
      if (!active) throw new Error('needs a context');
    })).rejects.toMatchObject({ failures: [{ location: 'intended-projection' }] });
  });

  it('passes on an error from the tracked edit', async () => {
    const { doc } = await open();
    await expect(applyCheckedEdit(doc, context(), () => { throw new Error('no such text'); })).rejects.toThrow('no such text');
  });
});

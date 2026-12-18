import assert from 'node:assert/strict';
import { buildParagraphIndex, DocxDocument } from '@usejunior/docx-core';
import JSZip from 'jszip';
import type { Scenario } from './mixed-run-fixture.js';

/** Compare characters and direct emphasis, allowing equivalent run splits. */
export async function verifyName(original: Buffer, result: Buffer, scenario: Scenario, edited: boolean) {
  const doc = await DocxDocument.load(result);
  const p = doc.getParagraphs()[0]!;
  const index = buildParagraphIndex(p, { skipTrackedDeletions: true });
  const first = edited ? 'Blue ' : 'Red ';
  const name = first + (edited ? 'Jay' : 'Fox');
  const end = 4 + name.length;
  assert.equal(index.text, 'Pay ' + name + (scenario.includes('R') ? ' now' : '') + '.');
  for (const run of index.runs) {
    const props = Array.from(run.element.childNodes).find(n => n.nodeName === 'w:rPr');
    const enabled = (tag: string) => {
      const el = props && Array.from(props.childNodes).find(n => n.nodeName === 'w:' + tag);
      return !!el && !['false', '0', 'off', 'none'].includes((el as Element).getAttribute('w:val') ?? '');
    };
    for (let i = run.visibleStart; i < run.visibleEnd; i++) {
      assert.equal(enabled('b'), i >= 4 && i < 4 + first.length, 'bold at ' + i);
      assert.equal(enabled('i'), i >= 4 + first.length && i < end, 'italic at ' + i);
      assert.ok(!enabled('u') && !enabled('strike'));
    }
  }
  const anchors = index.nodes.filter(n => n.kind.startsWith('comment-') || n.kind === 'footnote-reference');
  assert.deepEqual(anchors.map(n => [n.kind, n.visibleStart, n.element.getAttribute('w:id')]), [
    ...(scenario.includes('C') ? [['comment-range-start', 4, '1']] : []),
    ...(scenario.includes('F') ? [['footnote-reference', 4 + first.length, '1']] : []),
    ...(scenario.includes('C') ? [['comment-range-end', end, '1'], ['comment-reference', end, '1']] : []),
  ]);
  const revisions = Array.from(p.getElementsByTagName('w:ins'));
  assert.deepEqual(revisions.map(r => [r.getAttribute('w:id'), r.getAttribute('w:author'), r.getAttribute('w:date'), r.textContent]),
    scenario.includes('R') ? [['101', 'Reviewer', '2026-01-01T00:00:00Z', ' now']] : []);
  for (const tag of ['w:del', 'w:rPrChange']) assert.equal(p.getElementsByTagName(tag).length, 0);
  const input = await JSZip.loadAsync(original);
  const output = await JSZip.loadAsync(result);
  for (const part of ['word/comments.xml', 'word/footnotes.xml']) {
    assert.equal(await output.file(part)?.async('string'), await input.file(part)?.async('string'));
  }
}

import { expect } from 'vitest';
import { createRevisionContext, DocxDocument, getParagraphRuns, replaceParagraphTextRange } from '@usejunior/docx-core';
import { testAllure } from '../testing/allure-test.js';
import { mixedRunFixture, scenarios } from '../testing/mixed-run-fixture.js';

const test = testAllure.epic('Document Editing').withLabels({ feature: 'Replacement controls' });

for (const scenario of scenarios) {
  test(`guarded mixed-run replacement in ${scenario}`, async () => {
    const doc = await DocxDocument.load(await mixedRunFixture(scenario));
    const p = doc.getParagraphs()[0]!;
    const before = p.toString();
    const apply = () => replaceParagraphTextRange(p, 4, 11, [
      { text: 'Blue ', addRunProps: { bold: true } },
      { text: 'Jay', addRunProps: { italic: true } },
    ], undefined, { formattingMode: 'explicit', preserveReferences: true });
    if (scenario.includes('X') || scenario.includes('F')) {
      expect(apply).toThrowError(expect.objectContaining(scenario.includes('X')
        ? { code: 'UNSAFE_CONTAINER_BOUNDARY', hint: expect.stringContaining('review') }
        : { code: 'REFERENCE_IN_REPLACEMENT_RANGE', message: expect.stringContaining('footnote 1') }));
      expect(p.toString()).toBe(before);
      return;
    }
    apply();
    const jay = getParagraphRuns(p).find(r => r.text === 'Jay')!.r;
    const value = (name: string) => jay.getElementsByTagName('w:' + name).item(0)?.getAttribute('w:val');
    expect([value('b'), value('i'), value('strike'), value('u')]).toEqual(['0', '1', '0', 'none']);
    expect([value('color'), value('sz')]).toEqual(['234567', '24']);
  });
}

test('a guarded range reports both note kinds but keeps a note at either edge', async () => {
  const doc = await DocxDocument.load(await mixedRunFixture('F'));
  const p = doc.getParagraphs()[0]!;
  const footnote = p.getElementsByTagName('w:footnoteReference').item(0)!;
  const endnote = p.ownerDocument!.createElementNS(footnote.namespaceURI, 'w:endnoteReference');
  endnote.setAttributeNS(footnote.namespaceURI, 'w:id', '2');
  footnote.parentNode!.appendChild(endnote);
  const before = p.toString();
  const options = { preserveReferences: true };
  expect(() => replaceParagraphTextRange(p, 4, 11, 'Blue Jay', undefined, options))
    .toThrow('footnote 1, endnote 2');
  expect(p.toString()).toBe(before);
  replaceParagraphTextRange(p, 8, 11, 'Jay', undefined, options);
  replaceParagraphTextRange(p, 4, 8, 'Blue ', undefined, options);
  expect(p.toString()).toMatch(/Blue .*footnoteReference.*endnoteReference.*Jay/);
});

test('default replacement inherits the predominant run', async () => {
  const doc = await DocxDocument.load(await mixedRunFixture('base'));
  const p = doc.getParagraphs()[0]!;
  replaceParagraphTextRange(p, 4, 11, 'Blue Jay');
  const name = getParagraphRuns(p).find(r => r.text === 'Blue Jay')!;
  expect(name.r.getElementsByTagName('w:b').length).toBe(1);
  expect(name.r.getElementsByTagName('w:i').length).toBe(0);
});

test('selective resolution refuses a nested edit inside a reviewer insertion', async () => {
  const doc = await DocxDocument.load(await mixedRunFixture('CFX'));
  const p = doc.getParagraphs()[0]!;
  replaceParagraphTextRange(p, 8, 11, 'Jay', createRevisionContext({ author: 'Editor' }));
  const nested = p.toString();
  for (const action of ['acceptAIEdits', 'rejectAIEdits'] as const) {
    await expect(doc[action]({ author: 'Editor' })).rejects.toMatchObject({ code: 'AMBIGUOUS_REVISION_OVERLAP' });
    expect(p.toString()).toBe(nested);
  }
});

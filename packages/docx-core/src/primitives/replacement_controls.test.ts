import { expect } from 'vitest';
import { testAllure } from '../testing/allure-test.js';
import { buildDocxFromBodyXml } from '../testing/ooxml-fixtures.js';
import { DocxDocument } from './document.js';
import { getParagraphRuns, replaceParagraphTextRange } from './text.js';

const TEST_FEATURE = 'add-replacement-formatting-controls';
const test = testAllure.epic('Document Comparison').withLabels({ feature: TEST_FEATURE });

async function paragraph(body: string) {
  const doc = await DocxDocument.load(await buildDocxFromBodyXml(`<w:p>${body}</w:p>`));
  return doc.getParagraphs()[0]!;
}

test.openspec('Explicit emphasis replaces inherited emphasis')('turns emphasis off on a plain replacement', async () => {
  testAllure.conformance({ spec: 'ECMA-376', edition: 5, part: 1, section: '17.3.2.40' });
  const p = await paragraph('<w:r><w:rPr><w:b/><w:i/><w:u w:val="double"/><w:strike/></w:rPr><w:t>A</w:t></w:r>');
  replaceParagraphTextRange(p, 0, 1, 'B', undefined, { formattingMode: 'explicit' });
  const run = getParagraphRuns(p)[0]!.r;
  for (const tag of ['b', 'i', 'strike', 'u']) {
    expect(run.getElementsByTagName('w:' + tag).item(0)?.getAttribute('w:val')).toBe(tag === 'u' ? 'none' : '0');
  }
});

test.openspec('Protect interior notes')('guards notes sharing a run and ignores deleted notes', async () => {
  testAllure.conformance({ spec: 'ECMA-376', edition: 5, part: 1, section: '17.11.14' });
  testAllure.conformance({ spec: 'ECMA-376', edition: 5, part: 1, section: '17.11.7' });
  const p = await paragraph(
    '<w:r><w:t>A</w:t><w:endnoteReference w:id="7"/><w:t>B</w:t></w:r>' +
    '<w:del w:id="42" w:author="Reviewer"><w:r><w:footnoteReference w:id="3"/></w:r></w:del>' +
    '<w:r><w:t>C</w:t></w:r>',
  );
  const before = p.toString();
  const options = { preserveReferences: true };
  expect(() => replaceParagraphTextRange(p, 0, 3, 'X', undefined, options)).toThrow('remove endnote 7.');
  expect(p.toString()).toBe(before);
  replaceParagraphTextRange(p, 1, 3, 'Y', undefined, options);
  expect(p.getElementsByTagName('w:endnoteReference').length).toBe(1);
  expect(p.getElementsByTagName('w:footnoteReference').length).toBe(1);
});

test.openspec('Crossing a revision')('does not advise splitting across a reviewer insertion', async () => {
  const p = await paragraph(
    '<w:ins w:id="42" w:author="Reviewer"><w:r><w:t>A</w:t></w:r></w:ins><w:r><w:t>B</w:t></w:r>',
  );
  expect(() => replaceParagraphTextRange(p, 0, 2, 'X')).toThrowError(expect.objectContaining({
    code: 'UNSAFE_CONTAINER_BOUNDARY', hint: expect.stringContaining('selective acceptance'),
  }));
});

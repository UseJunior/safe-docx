import { describe, expect } from 'vitest';
import { testAllure } from '../testing/allure-test.js';
import { parseXml } from '@usejunior/docx-core';
import { wholeParagraphMoveEndpoint } from './taggedTreeSerializer.js';
import type { WmlElement } from '@usejunior/docx-core';

// #1056: a move range whose start is in paragraph P and whose end is a
// body-level marker after later paragraphs spans those paragraphs; it must
// not be classified as P alone (whose containment would pull the end into P
// and shorten the range).
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const test = testAllure.epic('Document Comparison').withLabels({ feature: 'Whole Paragraph Move Endpoint Guard' })
  .conformance({ spec: 'ECMA-376', edition: 5, part: 1, section: '17.13.5.24' });

const body = (inner: string) => parseXml(
  `<w:document xmlns:w="${W}"><w:body>${inner}<w:sectPr/></w:body></w:document>`,
).documentElement as unknown as WmlElement;
const p = (text: string, extra = '') => `<w:p>${extra}<w:r><w:t>${text}</w:t></w:r></w:p>`;
const START = '<w:moveFromRangeStart w:id="1" w:name="m1" w:author="A" w:date="2026-01-01T00:00:00Z"/>';
const END = '<w:moveFromRangeEnd w:id="1"/>';

describe('whole-paragraph move endpoint', () => {
  test('a body-level end right after the paragraph is that paragraph', () => {
    const root = body(p('before') + `<w:p>${START}<w:r><w:t>moved</w:t></w:r></w:p>${END}` + p('after'));
    const endpoint = wholeParagraphMoveEndpoint(root, 'From', 1);
    expect(endpoint?.wholeParagraph).toBe(true);
    expect(endpoint?.paragraph.textContent).toBe('moved');
  });

  test('a body-level end after later paragraphs is not one whole paragraph', () => {
    const root = body(p('before') + `<w:p>${START}<w:r><w:t>first</w:t></w:r></w:p>` + p('second') + END + p('after'));
    expect(wholeParagraphMoveEndpoint(root, 'From', 1)).toBeUndefined();
  });

  test('range boundaries between the paragraph and the end do not break it up', () => {
    const root = body(p('before') + `<w:p>${START}<w:r><w:t>moved</w:t></w:r></w:p><w:bookmarkEnd w:id="9"/>${END}` + p('after'));
    expect(wholeParagraphMoveEndpoint(root, 'From', 1)?.wholeParagraph).toBe(true);
  });
});

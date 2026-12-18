import { describe, expect, test } from 'vitest';
import { parseXml } from './xml.js';
import { OOXML, W } from './namespaces.js';
import { buildParagraphIndex } from './paragraph-index.js';


function paragraph(xml: string): Element {
  const doc = parseXml(`<w:document xmlns:w="${OOXML.W_NS}"><w:body>${xml}</w:body></w:document>`);
  return doc.getElementsByTagNameNS(OOXML.W_NS, W.p).item(0) as Element;
}

describe('buildParagraphIndex', () => {
  test('does not count paragraph tab-stop declarations as visible text', () => {
    const paragraph = parseXml(
      `<w:p xmlns:w="${OOXML.W_NS}"><w:pPr><w:tabs><w:tab w:val="left" w:pos="720"/></w:tabs></w:pPr><w:r><w:t>Email:</w:t><w:tab/></w:r></w:p>`,
    ).documentElement;
    const index = buildParagraphIndex(paragraph);
    expect(index.text).toBe('Email:\t');
    expect(index.nodes.find((node) => (node.element.parentNode as Element | null)?.localName === 'tabs')?.visibleStart).toBe(0);
  });
  test('uses one field-aware traversal for visible and structural coordinates', async () => {
    let index: ReturnType<typeof buildParagraphIndex>;
    {
      index = buildParagraphIndex(paragraph(
        `<w:p>` +
        `<w:bookmarkStart w:id="1" w:name="anchor"/>` +
        `<w:r><w:t>A</w:t></w:r>` +
        `<w:r><w:commentReference w:id="9"/></w:r>` +
        `<w:commentRangeStart w:id="1"/>` +
        `<w:r><w:fldChar w:fldCharType="begin"/></w:r>` +
        `<w:r><w:instrText> REF X </w:instrText></w:r>` +
        `<w:r><w:fldChar w:fldCharType="separate"/><w:t>B</w:t></w:r>` +
        `<w:r><w:fldChar w:fldCharType="end"/></w:r>` +
        `<w:commentRangeEnd w:id="1"/>` +
        `<w:r><w:footnoteReference w:id="2"/></w:r>` +
        `</w:p>`,
      ));
    }
    expect(index.text).toBe('AB');
    expect(index.runs).toHaveLength(7);
    expect(index.runs.map((run) => run.runIndex)).toEqual([0, 1, 2, 3, 4, 5, 6]);
    expect(index.nodes.find((node) => node.kind === 'comment-reference')?.visibleStart).toBe(1);
    expect(index.nodes.find((node) => node.kind === 'comment-range-start')?.visibleStart).toBe(1);
    expect(index.nodes.find((node) => node.kind === 'comment-range-end')?.visibleStart).toBe(2);
    expect(index.nodes.find((node) => node.kind === 'footnote-reference')?.visibleStart).toBe(2);
    expect(index.nodes.find((node) => node.kind === 'bookmark')?.visibleStart).toBe(0);
    expect(index.runs.find((run) => run.visibleText === 'B')?.fieldInstruction).toBe('REF X');
  });

  test('does not descend into nested paragraphs', async () => {
    let index: ReturnType<typeof buildParagraphIndex>;
    index = buildParagraphIndex(paragraph('<w:p><w:r><w:t>Outer</w:t></w:r><w:p><w:r><w:t>Inner</w:t></w:r></w:p></w:p>'));
    expect(index.text).toBe('Outer');
    expect(index.runs).toHaveLength(1);
  });

  test('keeps one coordinate space through revision, hyperlink, and content-control wrappers', async () => {
    let index: ReturnType<typeof buildParagraphIndex>;
    {
      index = buildParagraphIndex(paragraph(
        `<w:p xmlns:r="${OOXML.R_NS}">` +
        `<w:ins w:id="1"><w:r><w:t>A</w:t></w:r></w:ins>` +
        `<w:hyperlink r:id="rId1"><w:r><w:t>B</w:t></w:r><w:commentRangeStart w:id="4"/></w:hyperlink>` +
        `<w:sdt><w:sdtContent><w:r><w:t>C</w:t></w:r></w:sdtContent></w:sdt>` +
        `<w:del w:id="2"><w:r><w:t>D</w:t></w:r></w:del>` +
        `</w:p>`,
      ));
    }
    {
      expect(index.text).toBe('ABCD');
      expect(index.runs.map((run) => [run.runIndex, run.visibleStart, run.visibleEnd])).toEqual([
        [0, 0, 1],
        [1, 1, 2],
        [2, 2, 3],
        [3, 3, 4],
      ]);
      const marker = index.nodes.find((node) => node.kind === 'comment-range-start');
      expect(marker?.visibleStart).toBe(2);
      expect(marker?.runIndex).toBeNull();
    }
  });

  test('lists each complex field with its instruction, whether it has a result, and its markers', async () => {
    let index: ReturnType<typeof buildParagraphIndex>;
    {
      index = buildParagraphIndex(paragraph(
        `<w:p>` +
        `<w:r><w:fldChar w:fldCharType="begin"/></w:r>` +
        `<w:r><w:instrText> REF </w:instrText></w:r>` +
        `<w:r><w:instrText>Sec1 </w:instrText></w:r>` +
        `<w:r><w:fldChar w:fldCharType="separate"/><w:t>Section 1</w:t></w:r>` +
        `<w:r><w:fldChar w:fldCharType="begin"/></w:r>` +
        `<w:r><w:instrText> XE "Alpha" </w:instrText></w:r>` +
        `<w:r><w:fldChar w:fldCharType="end"/></w:r>` +
        `<w:r><w:fldChar w:fldCharType="end"/></w:r>` +
        `<w:r><w:endnoteReference w:id="3"/></w:r>` +
        `<w:r><w:fldChar w:fldCharType="begin"/></w:r>` +
        `<w:r><w:instrText> PAGE </w:instrText></w:r>` +
        `</w:p>`,
      ));
    }
    {
      expect(index.text).toBe('Section 1');
      const fldChars = index.nodes.filter((node) => node.element.localName === W.fldChar);
      expect(index.fields.map((field) => ({
        instruction: field.instruction,
        hasResult: field.hasResult,
        begin: fldChars.indexOf(field.begin),
        end: field.end ? fldChars.indexOf(field.end) : null,
      }))).toEqual([
        { instruction: 'REF Sec1', hasResult: true, begin: 0, end: 4 },
        { instruction: 'XE "Alpha"', hasResult: false, begin: 2, end: 3 },
        { instruction: 'PAGE', hasResult: false, begin: 5, end: null },
      ]);
      expect(index.nodes.filter((node) => node.kind === 'endnote-reference').map((node) => node.visibleStart)).toEqual([9]);
    }
  });

  test('skipTrackedDeletions keeps deleted field markers and instruction text out of field pairing', async () => {
    let xml: string;
    {
      const del = (inner: string): string => `<w:del w:id="9" w:author="R" w:date="2024-01-01T00:00:00Z">${inner}</w:del>`;
      xml =
        `<w:p>` +
        `<w:r><w:fldChar w:fldCharType="begin"/></w:r>` +
        `<w:r><w:instrText> XE </w:instrText></w:r>` +
        del(`<w:r><w:delInstrText>"old"</w:delInstrText></w:r>`) +
        `<w:r><w:instrText>"Alpha" </w:instrText></w:r>` +
        del(`<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>`) +
        `<w:r><w:fldChar w:fldCharType="end"/></w:r>` +
        `</w:p>`;
    }
    {
      const live = buildParagraphIndex(paragraph(xml), { skipTrackedDeletions: true });
      expect(live.fields.map((field) => [field.instruction, field.hasResult, field.end?.element.parentNode?.parentNode?.nodeName])).toEqual([
        ['XE "Alpha"', false, 'w:p'],
      ]);
      const all = buildParagraphIndex(paragraph(xml));
      expect(all.fields.map((field) => [field.instruction, field.hasResult, field.end?.element.parentNode?.parentNode?.nodeName])).toEqual([
        ['XE "old""Alpha"', true, 'w:del'],
      ]);
    }
  });

  test('does not count <w:br/> or <w:tab/> inside w:del or w:moveFrom as visible text', async () => {
    let defaultIndex: ReturnType<typeof buildParagraphIndex>;
    let liveIndex: ReturnType<typeof buildParagraphIndex>;
    {
      const p = paragraph(
        `<w:p>` +
        `<w:r><w:t>A: ___</w:t></w:r>` +
        `<w:del w:id="1" w:author="AI" w:date="2026-01-01T00:00:00Z">` +
          `<w:r><w:br/><w:delText>B: ___</w:delText><w:br/><w:delText>C: </w:delText></w:r>` +
        `</w:del>` +
        `<w:moveFrom w:id="2" w:author="AI" w:date="2026-01-01T00:00:00Z">` +
          `<w:r><w:tab/><w:delText>Moved</w:delText><w:br/></w:r>` +
        `</w:moveFrom>` +
        `<w:ins w:id="3" w:author="AI" w:date="2026-01-01T00:00:00Z">` +
          `<w:r><w:t>___</w:t><w:br/><w:t>B: ______</w:t></w:r>` +
        `</w:ins>` +
        `</w:p>`,
      );
      defaultIndex = buildParagraphIndex(p);
      liveIndex = buildParagraphIndex(p, { skipTrackedDeletions: true });
    }
    expect(defaultIndex.text).toBe('A: ______\nB: ______');
    expect(liveIndex.text).toBe('A: ______\nB: ______');
    expect(liveIndex.runs).toHaveLength(2);
    expect(liveIndex.runs.map((r) => r.visibleText)).toEqual(['A: ___', '___\nB: ______']);
  });
});


import { XMLSerializer } from '@xmldom/xmldom';
import { describe, expect, test } from 'vitest';
import { parseXml } from './xml.js';
import { OOXML, W } from './namespaces.js';
import { SafeDocxError } from './errors.js';
import { getDirectChildrenByName, isW as isWElement } from './dom-helpers.js';
import { createRevisionContext, createRevisionIdState } from '../revisions/emit.js';
import { rejectChanges } from './reject_changes.js';
import { acceptChanges } from './accept_changes.js';
import { mergeRuns } from './merge_runs.js';
import { revisionEvidence, revisionEvidenceCases } from '../testing/revision-evidence.js';
import {
  fldChar,
  instrText,
  resultText,
} from '../testing/ooxml-fixtures.js';
import {
  getParagraphRuns,
  getParagraphText,
  splitRunAtVisibleOffset,
  replaceParagraphTextRange,
  visibleLengthForEl,
  getDirectContentElements,
  formatTrackedInsertionTextRange,
} from './text.js';


const W_NS = OOXML.W_NS;

function makeDoc(bodyXml: string): Document {
  const xml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:document xmlns:w="${W_NS}" xmlns:r="${OOXML.R_NS}">` +
    `<w:body>${bodyXml}</w:body>` +
    `</w:document>`;
  return parseXml(xml);
}

function firstParagraph(doc: Document): Element {
  const p = doc.getElementsByTagNameNS(W_NS, W.p).item(0);
  if (!p) throw new Error('missing paragraph');
  return p as Element;
}

function paragraphAt(doc: Document, index: number): Element {
  const p = doc.getElementsByTagNameNS(W_NS, W.p).item(index);
  if (!p) throw new Error(`missing paragraph at index ${index}`);
  return p as Element;
}

function serialize(node: Node): string {
  return new XMLSerializer().serializeToString(node);
}

// ── getParagraphRuns — field-code state machine ─────────────────────

describe('getParagraphRuns', () => {
  test('extracts simple text runs', async () => {
    let doc: Document;
    let runs: ReturnType<typeof getParagraphRuns>;

    doc = makeDoc('<w:p><w:r><w:t>Hello</w:t></w:r><w:r><w:t> World</w:t></w:r></w:p>');

    runs = getParagraphRuns(firstParagraph(doc));
    expect(runs).toHaveLength(2);
    expect(runs[0]!.text).toBe('Hello');
    expect(runs[1]!.text).toBe(' World');
    expect(runs[0]!.isFieldResult).toBe(false);
    expect(runs[1]!.isFieldResult).toBe(false);
  });

  test('tracks field-code state: begin → IN_FIELD_CODE → separate → IN_FIELD_RESULT → end', async () => {
    let doc: Document;

    {
      doc = makeDoc(
        `<w:p>` +
        `<w:r><w:fldChar w:fldCharType="begin"/></w:r>` +
        `<w:r><w:instrText>REF Clause_1</w:instrText></w:r>` +
        `<w:r><w:fldChar w:fldCharType="separate"/></w:r>` +
        `<w:r><w:t>Visible Result</w:t></w:r>` +
        `<w:r><w:fldChar w:fldCharType="end"/></w:r>` +
        `</w:p>`,
      );
    }

    {
      const runs = getParagraphRuns(firstParagraph(doc));
      expect(runs).toHaveLength(1);
      expect(runs[0]!.text).toBe('Visible Result');
      expect(runs[0]!.isFieldResult).toBe(true);
    }
  });

  test('skips field instruction text (instrText)', async () => {
    let doc: Document;

    {
      doc = makeDoc(
        `<w:p>` +
        `<w:r><w:t>Before </w:t></w:r>` +
        `<w:r><w:fldChar w:fldCharType="begin"/></w:r>` +
        `<w:r><w:instrText>PAGE</w:instrText></w:r>` +
        `<w:r><w:fldChar w:fldCharType="separate"/></w:r>` +
        `<w:r><w:t>3</w:t></w:r>` +
        `<w:r><w:fldChar w:fldCharType="end"/></w:r>` +
        `<w:r><w:t> After</w:t></w:r>` +
        `</w:p>`,
      );
    }

    {
      const runs = getParagraphRuns(firstParagraph(doc));
      expect(runs.map((r) => r.text)).toEqual(['Before ', '3', ' After']);
      expect(runs.map((r) => r.isFieldResult)).toEqual([false, true, false]);
    }
  });

  test('handles w:tab as tab character', async () => {
    let doc: Document;

    doc = makeDoc('<w:p><w:r><w:t>A</w:t><w:tab/><w:t>B</w:t></w:r></w:p>');

    {
      const runs = getParagraphRuns(firstParagraph(doc));
      expect(runs).toHaveLength(1);
      expect(runs[0]!.text).toBe('A\tB');
    }
  });

  test('handles w:br as newline character', async () => {
    let doc: Document;

    doc = makeDoc('<w:p><w:r><w:t>Line1</w:t><w:br/><w:t>Line2</w:t></w:r></w:p>');

    {
      const runs = getParagraphRuns(firstParagraph(doc));
      expect(runs).toHaveLength(1);
      expect(runs[0]!.text).toBe('Line1\nLine2');
    }
  });

  test('handles fldChar and result text in the same run', async () => {
    let doc: Document;

    {
      doc = makeDoc(
        `<w:p>` +
        `<w:r><w:fldChar w:fldCharType="begin"/></w:r>` +
        `<w:r><w:instrText>REF X</w:instrText></w:r>` +
        `<w:r><w:fldChar w:fldCharType="separate"/><w:t>InlineResult</w:t></w:r>` +
        `<w:r><w:fldChar w:fldCharType="end"/></w:r>` +
        `</w:p>`,
      );
    }

    {
      const runs = getParagraphRuns(firstParagraph(doc));
      expect(runs).toHaveLength(1);
      expect(runs[0]!.text).toBe('InlineResult');
      expect(runs[0]!.isFieldResult).toBe(true);
    }
  });

  test('restores the enclosing result identity after a nested field ends', async () => {
    // @conformance ECMA-376 edition 5, Part 1 § 17.16.18
    let doc: Document;

    {
      doc = makeDoc(
        `<w:p>` +
        fldChar('begin') +
        instrText(' IF 1 = 1 ') +
        fldChar('separate') +
        resultText('Outer A') +
        fldChar('begin') +
        instrText(' REF X ') +
        fldChar('separate') +
        resultText('Inner') +
        fldChar('end') +
        resultText('Outer B') +
        fldChar('end') +
        `</w:p>`,
      );
    }

    {
      const runs = getParagraphRuns(firstParagraph(doc));
      expect(runs.map((run) => run.text)).toEqual(['Outer A', 'Inner', 'Outer B']);
      expect(runs[0]!.fieldResultId).toBe(runs[2]!.fieldResultId);
      expect(runs[1]!.fieldResultId).not.toBe(runs[0]!.fieldResultId);
      expect(runs.map((run) => run.fieldInstruction)).toEqual(['IF 1 = 1', 'REF X', 'IF 1 = 1']);
    }
  });

  test('returns empty array for empty paragraph', async () => {
    let doc: Document;

    doc = makeDoc('<w:p></w:p>');

    {
      const runs = getParagraphRuns(firstParagraph(doc));
      expect(runs).toHaveLength(0);
    }
  });

  test('returns empty array for paragraph with only pPr', async () => {
    let doc: Document;

    doc = makeDoc('<w:p><w:pPr><w:jc w:val="center"/></w:pPr></w:p>');

    {
      const runs = getParagraphRuns(firstParagraph(doc));
      expect(runs).toHaveLength(0);
    }
  });

  test('handles paragraph with only tabs and breaks', async () => {
    let doc: Document;

    doc = makeDoc('<w:p><w:r><w:tab/><w:br/></w:r></w:p>');

    {
      const runs = getParagraphRuns(firstParagraph(doc));
      expect(runs).toHaveLength(1);
      expect(runs[0]!.text).toBe('\t\n');
    }
  });
});

// ── getParagraphText ────────────────────────────────────────────────

describe('getParagraphText', () => {
  test('concatenates all visible run texts', async () => {
    let doc: Document;

    doc = makeDoc(
      '<w:p><w:r><w:t>Hello</w:t></w:r><w:r><w:t> World</w:t></w:r></w:p>',
    );

    expect(getParagraphText(firstParagraph(doc))).toBe('Hello World');
  });

  test('returns empty string for empty paragraph', async () => {
    let doc: Document;

    doc = makeDoc('<w:p></w:p>');

    expect(getParagraphText(firstParagraph(doc))).toBe('');
  });
});

// ── visibleLengthForEl ──────────────────────────────────────────────

describe('visibleLengthForEl', () => {
  test('returns text length for w:t', async () => {
    let t: Element;

    {
      const doc = makeDoc('<w:p><w:r><w:t>Hello</w:t></w:r></w:p>');
      t = doc.getElementsByTagNameNS(W_NS, W.t).item(0) as Element;
    }

    expect(visibleLengthForEl(t)).toBe(5);
  });

  test('returns 1 for w:tab', async () => {
    let tab: Element;

    {
      const doc = makeDoc('<w:p><w:r><w:tab/></w:r></w:p>');
      tab = doc.getElementsByTagNameNS(W_NS, W.tab).item(0) as Element;
    }

    expect(visibleLengthForEl(tab)).toBe(1);
  });

  test('returns 1 for w:br', async () => {
    let br: Element;

    {
      const doc = makeDoc('<w:p><w:r><w:br/></w:r></w:p>');
      br = doc.getElementsByTagNameNS(W_NS, W.br).item(0) as Element;
    }

    expect(visibleLengthForEl(br)).toBe(1);
  });

  test('returns 0 for rPr', async () => {
    let rPr: Element;

    {
      const doc = makeDoc('<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>X</w:t></w:r></w:p>');
      rPr = doc.getElementsByTagNameNS(W_NS, W.rPr).item(0) as Element;
    }

    expect(visibleLengthForEl(rPr)).toBe(0);
  });
});

// ── getDirectContentElements ────────────────────────────────────────

describe('getDirectContentElements', () => {
  test('excludes rPr from direct children', async () => {
    let r: Element;

    {
      const doc = makeDoc(
        '<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Hello</w:t><w:tab/></w:r></w:p>',
      );
      r = doc.getElementsByTagNameNS(W_NS, W.r).item(0) as Element;
    }

    {
      const content = getDirectContentElements(r);
      expect(content).toHaveLength(2);
      expect(content[0]!.localName).toBe(W.t);
      expect(content[1]!.localName).toBe(W.tab);
    }
  });
});

// ── splitRunAtVisibleOffset ─────────────────────────────────────────

describe('splitRunAtVisibleOffset', () => {
  test('splits at mid-text position', async () => {
    let doc: Document;
    let r: Element;
    let left: Element;
    let right: Element;

    doc = makeDoc('<w:p><w:r><w:t>Hello World</w:t></w:r></w:p>');
    r = doc.getElementsByTagNameNS(W_NS, W.r).item(0) as Element;

    ({ left, right } = splitRunAtVisibleOffset(r, 5));

    {
      const p = firstParagraph(doc);
      expect(getParagraphText(p)).toBe('Hello World');
      const leftText = left.getElementsByTagNameNS(W_NS, W.t).item(0) as Element;
      const rightText = right.getElementsByTagNameNS(W_NS, W.t).item(0) as Element;
      expect(leftText.textContent).toBe('Hello');
      expect(rightText.textContent).toBe(' World');
    }
  });

  test('splits at tab boundary', async () => {
    let r: Element;
    let left: Element;
    let right: Element;

    {
      const doc = makeDoc('<w:p><w:r><w:t>A</w:t><w:tab/><w:t>B</w:t></w:r></w:p>');
      r = doc.getElementsByTagNameNS(W_NS, W.r).item(0) as Element;
    }

    ({ left, right } = splitRunAtVisibleOffset(r, 1));

    {
      const leftContent = getDirectContentElements(left);
      const rightContent = getDirectContentElements(right);
      expect(leftContent.length).toBeGreaterThan(0);
      expect(rightContent.length).toBeGreaterThan(0);
    }
  });

  test('splits at break boundary', async () => {
    let r: Element;
    let left: Element;
    let right: Element;

    {
      const doc = makeDoc('<w:p><w:r><w:t>X</w:t><w:br/><w:t>Y</w:t></w:r></w:p>');
      r = doc.getElementsByTagNameNS(W_NS, W.r).item(0) as Element;
    }

    ({ left, right } = splitRunAtVisibleOffset(r, 1));

    {
      const leftContent = getDirectContentElements(left);
      const rightContent = getDirectContentElements(right);
      expect(leftContent.length).toBeGreaterThan(0);
      expect(rightContent.length).toBeGreaterThan(0);
    }
  });

  test('split at offset 0 puts all content in right', async () => {
    let r: Element;
    let right: Element;

    {
      const doc = makeDoc('<w:p><w:r><w:t>ABCDE</w:t></w:r></w:p>');
      r = doc.getElementsByTagNameNS(W_NS, W.r).item(0) as Element;
    }

    ({ right } = splitRunAtVisibleOffset(r, 0));

    {
      const rightText = right.getElementsByTagNameNS(W_NS, W.t).item(0) as Element;
      expect(rightText.textContent).toBe('ABCDE');
    }
  });

  test('split at end puts all content in left', async () => {
    let r: Element;
    let left: Element;

    {
      const doc = makeDoc('<w:p><w:r><w:t>ABCDE</w:t></w:r></w:p>');
      r = doc.getElementsByTagNameNS(W_NS, W.r).item(0) as Element;
    }

    ({ left } = splitRunAtVisibleOffset(r, 5));

    {
      const leftText = left.getElementsByTagNameNS(W_NS, W.t).item(0) as Element;
      expect(leftText.textContent).toBe('ABCDE');
    }
  });

  test('zero-length content exactly at the offset goes right by default and left on request (#1096)', async () => {
    const FIELD_RUN =
      '<w:p><w:r><w:fldChar w:fldCharType="begin"/><w:instrText xml:space="preserve"> XE "B" </w:instrText>' +
      '<w:fldChar w:fldCharType="end"/><w:t>AB</w:t></w:r></w:p>';
    const locals = (run: Element): string[] => getDirectContentElements(run).map((el) => el.localName ?? '');
    let byDefault: { left: Element; right: Element };
    let toLeft: { left: Element; right: Element };

    byDefault = { left: firstParagraph(makeDoc(FIELD_RUN)).firstChild as Element, right: null as unknown as Element };
    toLeft = { left: firstParagraph(makeDoc(FIELD_RUN)).firstChild as Element, right: null as unknown as Element };

    byDefault = splitRunAtVisibleOffset(byDefault.left, 0);
    toLeft = splitRunAtVisibleOffset(toLeft.left, 0, 'left');

    expect(locals(byDefault.left)).toEqual([]);
    expect(locals(byDefault.right)).toEqual(['fldChar', 'instrText', 'fldChar', 't']);
    expect(locals(toLeft.left)).toEqual(['fldChar', 'instrText', 'fldChar']);
    expect(locals(toLeft.right)).toEqual(['t']);
  });

  test('preserves rPr formatting in both halves', async () => {
    let r: Element;
    let left: Element;
    let right: Element;

    {
      const doc = makeDoc(
        '<w:p><w:r><w:rPr><w:b/><w:i/></w:rPr><w:t>HelloWorld</w:t></w:r></w:p>',
      );
      r = doc.getElementsByTagNameNS(W_NS, W.r).item(0) as Element;
    }

    ({ left, right } = splitRunAtVisibleOffset(r, 5));

    {
      const leftRPr = left.getElementsByTagNameNS(W_NS, W.rPr).item(0) as Element;
      const rightRPr = right.getElementsByTagNameNS(W_NS, W.rPr).item(0) as Element;
      expect(leftRPr).toBeTruthy();
      expect(rightRPr).toBeTruthy();
      expect(leftRPr.getElementsByTagNameNS(W_NS, W.b).length).toBe(1);
      expect(rightRPr.getElementsByTagNameNS(W_NS, W.b).length).toBe(1);
    }
  });
});

// ── replaceParagraphTextRange ───────────────────────────────────────

describe('replaceParagraphTextRange', () => {
  test('replaces within a single run', async () => {
    let p: Element;

    {
      const doc = makeDoc('<w:p><w:r><w:t>Hello World</w:t></w:r></w:p>');
      p = firstParagraph(doc);
    }

    replaceParagraphTextRange(p, 0, 5, 'Goodbye');

    expect(getParagraphText(p)).toBe('Goodbye World');
  });

  test('replaces across multiple runs', async () => {
    let p: Element;

    {
      const doc = makeDoc(
        `<w:p>` +
        `<w:r><w:rPr><w:b/></w:rPr><w:t>Hello</w:t></w:r>` +
        `<w:r><w:rPr><w:i/></w:rPr><w:t> World</w:t></w:r>` +
        `</w:p>`,
      );
      p = firstParagraph(doc);
    }

    replaceParagraphTextRange(p, 3, 8, 'X');

    expect(getParagraphText(p)).toBe('HelXrld');
  });

  test('preserves formatting from template run', async () => {
    let p: Element;

    {
      const doc = makeDoc(
        '<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Bold Text</w:t></w:r></w:p>',
      );
      p = firstParagraph(doc);
    }

    replaceParagraphTextRange(p, 5, 9, 'Repl');

    {
      expect(getParagraphText(p)).toBe('Bold Repl');
      const serialized = p.toString();
      expect(serialized).toContain('<w:b');
    }
  });

  test('handles replacement with tabs and breaks', async () => {
    let p: Element;

    {
      const doc = makeDoc('<w:p><w:r><w:t>Hello</w:t></w:r></w:p>');
      p = firstParagraph(doc);
    }

    replaceParagraphTextRange(p, 0, 5, 'A\tB\nC');

    expect(getParagraphText(p)).toBe('A\tB\nC');
  });

  test('handles replacement with ReplacementPart array', async () => {
    let p: Element;

    {
      const doc = makeDoc('<w:p><w:r><w:t>Hello World</w:t></w:r></w:p>');
      p = firstParagraph(doc);
    }

    replaceParagraphTextRange(p, 0, 11, [
      { text: 'Part1', addRunProps: { bold: true } },
      { text: 'Part2', addRunProps: { italic: true } },
    ]);

    expect(getParagraphText(p)).toBe('Part1Part2');
  });

  test('throws on invalid range (start > end)', async () => {
    let p: Element;

    {
      const doc = makeDoc('<w:p><w:r><w:t>Hello</w:t></w:r></w:p>');
      p = firstParagraph(doc);
    }

    expect(() => replaceParagraphTextRange(p, 5, 3, 'bad')).toThrow(/Invalid range/);
  });

  test('throws on out-of-bounds range', async () => {
    let p: Element;

    {
      const doc = makeDoc('<w:p><w:r><w:t>Hello</w:t></w:r></w:p>');
      p = firstParagraph(doc);
    }

    expect(() => replaceParagraphTextRange(p, 0, 100, 'bad')).toThrow(/Invalid range/);
  });

  test('edits a cached field result split across multiple runs', async () => {
    // @conformance ECMA-376 edition 5, Part 1 § 17.16.18
    let p: Element;

    {
      const doc = makeDoc(
        `<w:p>` +
        fldChar('begin') +
        instrText(' PAGEREF _Toc1 \\h ', { preserve: true }) +
        fldChar('separate') +
        resultText('1') +
        resultText('2') +
        fldChar('end') +
        `</w:p>`,
      );
      p = firstParagraph(doc);
    }

    replaceParagraphTextRange(p, 0, 2, '13');

    {
      expect(getParagraphText(p)).toBe('13');
      const fldChars = p.getElementsByTagNameNS(W_NS, W.fldChar);
      expect(fldChars).toHaveLength(3);
    }
  });

  test('single-run field result edit is allowed', async () => {
    let p: Element;

    {
      const doc = makeDoc(
        `<w:p>` +
        `<w:r><w:fldChar w:fldCharType="begin"/></w:r>` +
        `<w:r><w:instrText>REF X</w:instrText></w:r>` +
        `<w:r><w:fldChar w:fldCharType="separate"/></w:r>` +
        `<w:r><w:t>Visible</w:t></w:r>` +
        `<w:r><w:fldChar w:fldCharType="end"/></w:r>` +
        `</w:p>`,
      );
      p = firstParagraph(doc);
    }

    replaceParagraphTextRange(p, 0, 7, 'Changed');

    expect(getParagraphText(p)).toBe('Changed');
  });

  test('maps a field-result edit correctly when it begins at a run boundary', async () => {
    // @conformance ECMA-376 edition 5, Part 1 § 17.16.18
    let p: Element;

    {
      const doc = makeDoc(
        `<w:p>` +
        resultText('Section One') +
        fldChar('begin') +
        instrText(' PAGEREF _Toc1 \\h ', { preserve: true }) +
        fldChar('separate') +
        resultText('8') +
        fldChar('end') +
        `</w:p>`,
      );
      p = firstParagraph(doc);
    }

    replaceParagraphTextRange(p, 11, 12, '9');

    expect(getParagraphText(p)).toBe('Section One9');
    expect(p.getElementsByTagNameNS(W_NS, W.fldChar)).toHaveLength(3);
  });

  test('refuses a replacement that crosses into a cached field result', async () => {
    // @conformance ECMA-376 edition 5, Part 1 § 17.16.18
    let p: Element;

    {
      const doc = makeDoc(
        `<w:p>` +
        resultText('One') +
        fldChar('begin') +
        instrText(' PAGEREF _Toc1 \\h ', { preserve: true }) +
        fldChar('separate') +
        resultText('8') +
        fldChar('end') +
        `</w:p>`,
      );
      p = firstParagraph(doc);
    }


    expect(() => replaceParagraphTextRange(p, 0, 4, 'One9')).toThrowError(
      expect.objectContaining({
        code: 'UNSUPPORTED_EDIT',
        message: expect.stringContaining('PAGEREF field result'),
      }),
    );
  });

  test('refuses a cached-result edit when its separator shares the visible run', async () => {
    // @conformance ECMA-376 edition 5, Part 1 § 17.16.18
    let p: Element;

    {
      const doc = makeDoc(
        `<w:p>` +
        `<w:r>` +
        `<w:t>Outside</w:t>` +
        `<w:fldChar w:fldCharType="begin"/>` +
        `<w:instrText> REF X </w:instrText>` +
        `<w:fldChar w:fldCharType="separate"/>` +
        `<w:t>Visible</w:t>` +
        `<w:fldChar w:fldCharType="end"/>` +
        `</w:r>` +
        `</w:p>`,
      );
      p = firstParagraph(doc);
    }


    expect(() => replaceParagraphTextRange(p, 0, 14, 'Changed')).toThrowError(
      expect.objectContaining({ code: 'UNSUPPORTED_EDIT' }),
    );
    expect(p.getElementsByTagNameNS(W_NS, W.fldChar)).toHaveLength(3);
  });

  test('handles empty replacement (deletion)', async () => {
    let p: Element;

    {
      const doc = makeDoc('<w:p><w:r><w:t>Hello World</w:t></w:r></w:p>');
      p = firstParagraph(doc);
    }

    replaceParagraphTextRange(p, 5, 11, '');

    expect(getParagraphText(p)).toBe('Hello');
  });

  test('handles replacement at start of paragraph', async () => {
    let p: Element;

    {
      const doc = makeDoc('<w:p><w:r><w:t>ABCDE</w:t></w:r></w:p>');
      p = firstParagraph(doc);
    }

    replaceParagraphTextRange(p, 0, 3, 'XY');

    expect(getParagraphText(p)).toBe('XYDE');
  });

  test('handles replacement at end of paragraph', async () => {
    let p: Element;

    {
      const doc = makeDoc('<w:p><w:r><w:t>ABCDE</w:t></w:r></w:p>');
      p = firstParagraph(doc);
    }

    replaceParagraphTextRange(p, 3, 5, 'XYZ');

    expect(getParagraphText(p)).toBe('ABCXYZ');
  });
});

describe('replaceParagraphTextRange tracked-change emission', () => {
  test('emits one insertion and one deletion wrapper for a tracked replacement', async () => {
    let p: Element;
    let serialized: string;

    {
      const doc = makeDoc('<w:p><w:r><w:t>Hello world</w:t></w:r></w:p>');
      p = firstParagraph(doc);
    }

    replaceParagraphTextRange(
      p,
      0,
      5,
      'NEW',
      createRevisionContext({
        author: 'SafeDocX AI',
        date: '2026-05-03T14:15:16Z',
        idState: createRevisionIdState(),
      }),
    );
    serialized = serialize(p);

    {
      const insertions = Array.from(p.getElementsByTagNameNS(W_NS, 'ins'));
      const deletions = Array.from(p.getElementsByTagNameNS(W_NS, 'del'));
      expect(insertions).toHaveLength(1);
      expect(deletions).toHaveLength(1);

      const insertion = insertions[0]!;
      const deletion = deletions[0]!;
      expect(insertion.getAttribute('w:id')).toBeTruthy();
      expect(insertion.getAttribute('w:author')).toBe('SafeDocX AI');
      expect(insertion.getAttribute('w:date')).toBe('2026-05-03T14:15:16Z');
      expect(deletion.getAttribute('w:id')).toBeTruthy();
      expect(deletion.getAttribute('w:author')).toBe('SafeDocX AI');
      expect(deletion.getAttribute('w:date')).toBe('2026-05-03T14:15:16Z');
      expect(serialized).toContain('<w:ins ');
      expect(serialized).toContain('<w:del ');
      expect(serialized).toContain('<w:r><w:t>NEW</w:t></w:r>');
      expect(deletion.getElementsByTagNameNS(W_NS, 'delText')).toHaveLength(1);
      expect(deletion.getElementsByTagNameNS(W_NS, W.t)).toHaveLength(0);
    }
  });

  test('emits only an insertion wrapper for pure tracked insertion', async () => {
    let p: Element;

    {
      const doc = makeDoc('<w:p><w:r><w:t>HelloWorld</w:t></w:r></w:p>');
      p = firstParagraph(doc);
    }

    replaceParagraphTextRange(
      p,
      5,
      5,
      'NEW',
      createRevisionContext({
        author: 'SafeDocX AI',
        date: '2026-05-03T14:15:16Z',
        idState: createRevisionIdState(),
      }),
    );

    expect(getParagraphText(p)).toBe('HelloNEWWorld');
    expect(p.getElementsByTagNameNS(W_NS, 'ins')).toHaveLength(1);
    expect(p.getElementsByTagNameNS(W_NS, 'del')).toHaveLength(0);
  });

  test('emits only a deletion wrapper for pure tracked deletion', async () => {
    let p: Element;

    {
      const doc = makeDoc('<w:p><w:r><w:t>Hello world</w:t></w:r></w:p>');
      p = firstParagraph(doc);
    }

    replaceParagraphTextRange(
      p,
      0,
      5,
      '',
      createRevisionContext({
        author: 'SafeDocX AI',
        date: '2026-05-03T14:15:16Z',
        idState: createRevisionIdState(),
      }),
    );

    expect(getParagraphText(p)).toBe(' world');
    expect(p.getElementsByTagNameNS(W_NS, 'ins')).toHaveLength(0);
    expect(p.getElementsByTagNameNS(W_NS, 'del')).toHaveLength(1);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test('marks the paragraph mark deleted when a tracked replacement empties the paragraph', async () => {
    let p: Element;

    {
      const doc = makeDoc(
        '<w:p>' +
          '<w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="7"/></w:numPr></w:pPr>' +
          '<w:r><w:t>Delete this item</w:t></w:r>' +
        '</w:p>',
      );
      p = firstParagraph(doc);
    }

    replaceParagraphTextRange(
      p,
      0,
      'Delete this item'.length,
      '',
      createRevisionContext({
        author: 'SafeDocX AI',
        date: '2026-07-29T12:00:00Z',
        idState: createRevisionIdState(),
      }),
    );

    {
      const pPr = getDirectChildrenByName(p, W.pPr)[0];
      const paragraphRPr = getDirectChildrenByName(pPr!, W.rPr)[0];
      const paragraphMarkDeletion = getDirectChildrenByName(paragraphRPr!, 'del')[0];
      const runDeletion = Array.from(p.childNodes).find(
        (child): child is Element =>
          child.nodeType === 1 &&
          (child as Element).namespaceURI === W_NS &&
          (child as Element).localName === 'del',
      );

      expect(runDeletion).toBeTruthy();
      expect(paragraphMarkDeletion).toBeTruthy();
      expect(paragraphMarkDeletion?.getAttribute('w:author')).toBe('SafeDocX AI');
      expect(paragraphMarkDeletion?.getAttribute('w:id')).not.toBe(runDeletion?.getAttribute('w:id'));
      expect(getDirectChildrenByName(pPr!, W.numPr)[0]).toBeTruthy();
    }
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test('adds paragraph deletion metadata to existing paragraph-mark formatting', async () => {
    let p: Element;

    {
      const doc = makeDoc(
        '<w:p>' +
          '<w:pPr><w:rPr><w:rFonts w:ascii="Georgia"/><w:sz w:val="44"/></w:rPr></w:pPr>' +
          '<w:r><w:rPr><w:rFonts w:ascii="Georgia"/><w:sz w:val="44"/></w:rPr>' +
          '<w:t>Mutual Non-Disclosure Agreement</w:t></w:r>' +
        '</w:p>',
      );
      p = firstParagraph(doc);
    }

    replaceParagraphTextRange(
      p,
      0,
      'Mutual Non-Disclosure Agreement'.length,
      '',
      createRevisionContext({
        author: 'SafeDocX AI',
        date: '2026-07-29T12:00:00Z',
        idState: createRevisionIdState(),
      }),
    );

    {
      const pPr = getDirectChildrenByName(p, W.pPr)[0]!;
      const paragraphRPr = getDirectChildrenByName(pPr, W.rPr)[0]!;
      const paragraphMarkDeletions = getDirectChildrenByName(paragraphRPr, 'del');

      expect(getDirectChildrenByName(paragraphRPr, W.rFonts)).toHaveLength(1);
      expect(getDirectChildrenByName(paragraphRPr, 'sz')).toHaveLength(1);
      expect(paragraphMarkDeletions).toHaveLength(1);
      expect(paragraphMarkDeletions[0]!.getAttribute('w:author')).toBe('SafeDocX AI');
      expect(Array.from(paragraphRPr.children).map((child) => child.localName)).toEqual([
        'del',
        W.rFonts,
        'sz',
      ]);
    }
  });

  test('does not emit rPrChange when explicit replacement formatting leaves run properties unchanged', async () => {
    let p: Element;

    {
      const doc = makeDoc(
        '<w:p><w:r><w:rPr><w:b w:val="1"/></w:rPr><w:t>Hello</w:t></w:r></w:p>',
      );
      p = firstParagraph(doc);
    }

    replaceParagraphTextRange(
      p,
      0,
      5,
      [{ text: 'New', addRunProps: { bold: true } }],
      createRevisionContext({
        author: 'SafeDocX AI',
        date: '2026-05-03T14:15:16Z',
        idState: createRevisionIdState(),
      }),
    );

    expect(p.getElementsByTagNameNS(W_NS, 'ins')).toHaveLength(1);
    expect(p.getElementsByTagNameNS(W_NS, 'del')).toHaveLength(1);
    expect(p.getElementsByTagNameNS(W_NS, 'rPrChange')).toHaveLength(0);
  });

  test('[ADV-RPR-EMISSION-01] emits rPrChange with the prior run properties when replacement formatting changes', async () => {
    let p: Element;
    let rPrChange: Element;

    {
      const doc = makeDoc(
        '<w:p><w:r><w:rPr><w:i/></w:rPr><w:t>Hello</w:t></w:r></w:p>',
      );
      p = firstParagraph(doc);
    }

    replaceParagraphTextRange(
      p,
      0,
      5,
      [{ text: 'New', addRunProps: { bold: true } }],
      createRevisionContext({
        author: 'SafeDocX AI',
        date: '2026-05-03T14:15:16Z',
        idState: createRevisionIdState(),
      }),
    );
    rPrChange = p.getElementsByTagNameNS(W_NS, 'rPrChange').item(0) as Element;

    {
      expect(p.getElementsByTagNameNS(W_NS, 'ins')).toHaveLength(1);
      expect(p.getElementsByTagNameNS(W_NS, 'del')).toHaveLength(1);
      expect(p.getElementsByTagNameNS(W_NS, 'rPrChange')).toHaveLength(1);
      expect(rPrChange.getAttribute('w:id')).toBeTruthy();
      expect(rPrChange.getAttribute('w:author')).toBe('SafeDocX AI');
      expect(rPrChange.getAttribute('w:date')).toBe('2026-05-03T14:15:16Z');

      const previousRPr = rPrChange.getElementsByTagNameNS(W_NS, W.rPr).item(0) as Element;
      expect(previousRPr).toBeTruthy();
      expect(previousRPr.getElementsByTagNameNS(W_NS, W.i)).toHaveLength(1);
      expect(previousRPr.getElementsByTagNameNS(W_NS, W.b)).toHaveLength(0);

      const insertedRun = p.getElementsByTagNameNS(W_NS, 'ins').item(0)!.getElementsByTagNameNS(W_NS, W.r).item(0)!;
      expect(insertedRun.getElementsByTagNameNS(W_NS, W.b)).toHaveLength(1);
    }
    await revisionEvidence('ADV-RPR-EMISSION-01', revisionEvidenceCases({
      elements: ['rPrChange'], operations: ['emit'], story: 'main',
      buildFixture: () => ({ tracked: true, priorItalic: true }),
      run: (fixture) => {
        const input = makeDoc(`<w:p><w:r><w:rPr>${fixture.priorItalic ? '<w:i/>' : '<w:u w:val="single"/>'}</w:rPr><w:t>Hello</w:t></w:r></w:p>`);
        const paragraph = firstParagraph(input);
        replaceParagraphTextRange(
          paragraph,
          0,
          5,
          [{ text: 'New', addRunProps: { bold: true } }],
          fixture.tracked ? createRevisionContext({ author: 'SafeDocX AI', date: '2026-05-03T14:15:16Z', idState: createRevisionIdState() }) : undefined,
        );
        return paragraph;
      },
      observe: (output) => {
        const change = output.getElementsByTagNameNS(W_NS, 'rPrChange').item(0);
        return change?.getAttributeNS(W_NS, 'author') === 'SafeDocX AI' &&
          change.getElementsByTagNameNS(W_NS, W.i).length === 1;
      },
      mutations: () => [
        { name: 'remove-target', apply: (fixture, context) => ({ fixture: { ...fixture, tracked: false }, context }) },
        { name: 'corrupt-target', apply: (fixture, context) => ({ fixture: { ...fixture, priorItalic: false }, context }) },
      ],
    }));
  });

  test('does not emit rPrChange when source rPr only differs by pretty-printing whitespace', async () => {
    let p: Element;

    {
      const doc = makeDoc(
        '<w:p><w:r><w:rPr>\n  <w:b w:val="1"/>\n</w:rPr><w:t>Hello</w:t></w:r></w:p>',
      );
      p = firstParagraph(doc);
    }

    replaceParagraphTextRange(
      p,
      0,
      5,
      [{ text: 'New', addRunProps: { bold: true } }],
      createRevisionContext({
        author: 'SafeDocX AI',
        date: '2026-05-03T14:15:16Z',
        idState: createRevisionIdState(),
      }),
    );

    expect(p.getElementsByTagNameNS(W_NS, 'ins')).toHaveLength(1);
    expect(p.getElementsByTagNameNS(W_NS, 'del')).toHaveLength(1);
    expect(p.getElementsByTagNameNS(W_NS, 'rPrChange')).toHaveLength(0);
  });

  test('does not emit rPrChange when toggle properties differ only by ST_OnOff canonical form', async () => {
    let p: Element;

    {
      const doc = makeDoc('<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Hello</w:t></w:r></w:p>');
      p = firstParagraph(doc);
    }

    replaceParagraphTextRange(
      p,
      0,
      5,
      [{ text: 'New', addRunProps: { bold: true } }],
      createRevisionContext({
        author: 'SafeDocX AI',
        date: '2026-05-03T14:15:16Z',
        idState: createRevisionIdState(),
      }),
    );

    expect(p.getElementsByTagNameNS(W_NS, 'ins')).toHaveLength(1);
    expect(p.getElementsByTagNameNS(W_NS, 'del')).toHaveLength(1);
    expect(p.getElementsByTagNameNS(W_NS, 'rPrChange')).toHaveLength(0);
  });

  test('emits rPrChange when clearHighlight removes a highlight from the source rPr', async () => {
    let p: Element;
    let rPrChange: Element;

    {
      const doc = makeDoc(
        '<w:p><w:r><w:rPr><w:highlight w:val="yellow"/></w:rPr><w:t>Hello</w:t></w:r></w:p>',
      );
      p = firstParagraph(doc);
    }

    replaceParagraphTextRange(
      p,
      0,
      5,
      [{ text: 'New', clearHighlight: true }],
      createRevisionContext({
        author: 'SafeDocX AI',
        date: '2026-05-03T14:15:16Z',
        idState: createRevisionIdState(),
      }),
    );
    rPrChange = p.getElementsByTagNameNS(W_NS, 'rPrChange').item(0) as Element;

    {
      expect(p.getElementsByTagNameNS(W_NS, 'rPrChange')).toHaveLength(1);
      const previousRPr = rPrChange.getElementsByTagNameNS(W_NS, W.rPr).item(0) as Element;
      expect(previousRPr).toBeTruthy();
      expect(previousRPr.getElementsByTagNameNS(W_NS, W.highlight)).toHaveLength(1);
    }
  });

  test('multi-run deletion snapshots the chosen template run rPr in rPrChange', async () => {
    let p: Element;
    let rPrChange: Element;

    {
      const doc = makeDoc(
        '<w:p>' +
          '<w:r><w:rPr><w:i/></w:rPr><w:t>Hello </w:t></w:r>' +
          '<w:r><w:rPr><w:b/></w:rPr><w:t>World</w:t></w:r>' +
        '</w:p>',
      );
      p = firstParagraph(doc);
    }

    replaceParagraphTextRange(
      p,
      0,
      11,
      [{ text: 'New', addRunProps: { bold: true } }],
      createRevisionContext({
        author: 'SafeDocX AI',
        date: '2026-05-03T14:15:16Z',
        idState: createRevisionIdState(),
      }),
    );
    rPrChange = p.getElementsByTagNameNS(W_NS, 'rPrChange').item(0) as Element;

    {
      expect(p.getElementsByTagNameNS(W_NS, 'rPrChange')).toHaveLength(1);
      const previousRPr = rPrChange.getElementsByTagNameNS(W_NS, W.rPr).item(0) as Element;
      expect(previousRPr.getElementsByTagNameNS(W_NS, W.i)).toHaveLength(1);
      expect(previousRPr.getElementsByTagNameNS(W_NS, W.b)).toHaveLength(0);

      const deletion = p.getElementsByTagNameNS(W_NS, 'del').item(0)!;
      const deletedRuns = deletion.getElementsByTagNameNS(W_NS, W.r);
      expect(deletedRuns).toHaveLength(2);
      expect(deletedRuns.item(0)!.getElementsByTagNameNS(W_NS, W.i)).toHaveLength(1);
      expect(deletedRuns.item(1)!.getElementsByTagNameNS(W_NS, W.b)).toHaveLength(1);
    }
  });

  test('preserves per-run formatting inside tracked deletions spanning multiple runs', async () => {
    let p: Element;
    let deletion: Element;

    {
      const doc = makeDoc(
        `<w:p>` +
          `<w:r><w:rPr><w:b/></w:rPr><w:t>Hello</w:t></w:r>` +
          `<w:r><w:t> </w:t></w:r>` +
          `<w:r><w:rPr><w:i/></w:rPr><w:t>world</w:t></w:r>` +
        `</w:p>`,
      );
      p = firstParagraph(doc);
    }

    replaceParagraphTextRange(
      p,
      0,
      11,
      'New text',
      createRevisionContext({
        author: 'SafeDocX AI',
        date: '2026-05-03T14:15:16Z',
        idState: createRevisionIdState(),
      }),
    );
    deletion = p.getElementsByTagNameNS(W_NS, 'del').item(0) as Element;

    {
      const deletedRuns = Array.from(deletion.getElementsByTagNameNS(W_NS, W.r));
      expect(deletedRuns).toHaveLength(3);
      expect(deletedRuns[0]!.getElementsByTagNameNS(W_NS, W.b)).toHaveLength(1);
      expect(deletedRuns[1]!.getElementsByTagNameNS(W_NS, W.rPr)).toHaveLength(0);
      expect(deletedRuns[2]!.getElementsByTagNameNS(W_NS, W.i)).toHaveLength(1);
      expect(Array.from(deletion.getElementsByTagNameNS(W_NS, 'delText')).map((el) => el.textContent)).toEqual([
        'Hello',
        ' ',
        'world',
      ]);
    }
  });

  test('preserves run formatting on partial-run tracked deletion (split path)', async () => {
    let p: Element;
    let deletion: Element;

    {
      const doc = makeDoc(
        `<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>HelloWorld</w:t></w:r></w:p>`,
      );
      p = firstParagraph(doc);
    }

    replaceParagraphTextRange(
      p,
      2,
      8,
      'X',
      createRevisionContext({
        author: 'SafeDocX AI',
        date: '2026-05-03T14:15:16Z',
        idState: createRevisionIdState(),
      }),
    );
    deletion = p.getElementsByTagNameNS(W_NS, 'del').item(0) as Element;

    {
      const deletedRuns = Array.from(deletion.getElementsByTagNameNS(W_NS, W.r));
      expect(deletedRuns).toHaveLength(1);
      expect(deletedRuns[0]!.getElementsByTagNameNS(W_NS, W.b)).toHaveLength(1);
      expect(Array.from(deletion.getElementsByTagNameNS(W_NS, 'delText')).map((el) => el.textContent)).toEqual([
        'lloWor',
      ]);
      expect(getParagraphText(p)).toBe('HeXld');
    }
  });

  test('preserves legacy untracked behavior when revision context is omitted', async () => {
    let p: Element;
    let serialized: string;

    {
      const doc = makeDoc('<w:p><w:r><w:t>Hello world</w:t></w:r></w:p>');
      p = firstParagraph(doc);
    }

    replaceParagraphTextRange(p, 0, 5, 'NEW');
    serialized = serialize(p);

    expect(getParagraphText(p)).toBe('NEW world');
    expect(p.getElementsByTagNameNS(W_NS, 'ins')).toHaveLength(0);
    expect(p.getElementsByTagNameNS(W_NS, 'del')).toHaveLength(0);
    expect(serialized).not.toContain('<w:ins');
    expect(serialized).not.toContain('<w:del');
  });

  test('allocates unique revision IDs across multiple tracked replacements in one document', async () => {
    let doc: Document;
    let ids: number[];

    {
      doc = makeDoc(
        `<w:p><w:r><w:t>Hello world</w:t></w:r></w:p>` +
          `<w:p><w:r><w:t>Second line</w:t></w:r></w:p>`,
      );
      ids = [];
    }

    {
      const ctx = createRevisionContext({
        author: 'SafeDocX AI',
        date: '2026-05-03T14:15:16Z',
        idState: createRevisionIdState(),
      });

      replaceParagraphTextRange(paragraphAt(doc, 0), 0, 5, 'NEW', ctx);
      replaceParagraphTextRange(paragraphAt(doc, 1), 0, 6, 'Other', ctx);

      ids = [
        ...Array.from(doc.getElementsByTagNameNS(W_NS, 'ins')),
        ...Array.from(doc.getElementsByTagNameNS(W_NS, 'del')),
      ].map((el) => Number(el.getAttribute('w:id')));
    }

    expect(ids).toHaveLength(4);
    expect(new Set(ids).size).toBe(4);
    expect(ids.slice().sort((a, b) => a - b)).toEqual([1, 2, 3, 4]);
  });

  test('allows a tracked edit wholly inside an anchored hyperlink', async () => {
    // @conformance ECMA-376 edition 5, Part 1 § 17.16.22
    let p: Element;

    {
      const doc = makeDoc(
        `<w:p>` +
          `<w:r><w:t xml:space="preserve">See Section </w:t></w:r>` +
          `<w:hyperlink w:anchor="_Ref1"><w:r><w:t>4.2(b)(ix)</w:t></w:r></w:hyperlink>` +
          `<w:r><w:t xml:space="preserve"> for details.</w:t></w:r>` +
        `</w:p>`,
      );
      p = firstParagraph(doc);
    }

    replaceParagraphTextRange(
      p,
      12,
      22,
      '4.2(b)(xii)',
      createRevisionContext({
        author: 'SafeDocX AI',
        date: '2026-07-27T12:00:00Z',
        idState: createRevisionIdState(),
      }),
    );

    expect(getParagraphText(p)).toBe('See Section 4.2(b)(xii) for details.');

    {
      const hyperlink = p.getElementsByTagNameNS(W_NS, W.hyperlink).item(0) as Element;
      expect(hyperlink.getAttributeNS(W_NS, 'anchor')).toBe('_Ref1');
      expect(hyperlink.getElementsByTagNameNS(W_NS, W.del)).toHaveLength(1);
      expect(hyperlink.getElementsByTagNameNS(W_NS, 'ins')).toHaveLength(1);
      expect(p.childNodes.item(1)).toBe(hyperlink);
    }
  });

  test('localizes UNSAFE_CONTAINER_BOUNDARY refusal before mutating the paragraph', async () => {
    // @conformance ECMA-376 edition 5, Part 1 § 17.16.22
    let p: Element;
    let beforeXml: string;
    let error: SafeDocxError | null = null;

    {
      const doc = makeDoc(
        `<w:p>` +
          `<w:hyperlink r:id="rId5"><w:r><w:t>Hello</w:t></w:r></w:hyperlink>` +
          `<w:r><w:t> world</w:t></w:r>` +
        `</w:p>`,
      );
      p = firstParagraph(doc);
      beforeXml = serialize(p);
    }

    {
      try {
        replaceParagraphTextRange(
          p,
          0,
          6,
          'NEW',
          createRevisionContext({
            author: 'SafeDocX AI',
            date: '2026-05-03T14:15:16Z',
            idState: createRevisionIdState(),
          }),
        );
      } catch (caught) {
        if (!(caught instanceof SafeDocxError)) throw caught;
        error = caught;
      }
    }

    expect(error?.code).toBe('UNSAFE_CONTAINER_BOUNDARY');
    expect(error?.message).toContain('range [0, 6)');
    expect(error?.message).toContain('at offset 5');
    expect(error?.message).toContain('(w:hyperlink → w:p)');
    expect(error?.message).toContain('[0, 5) in w:hyperlink, "Hello"');
    expect(error?.hint).toContain('each side of offset 5');

    expect(serialize(p)).toBe(beforeXml);
  });
});

// ── findOffsetInRuns (indirect via replaceParagraphTextRange) ────────

describe('findOffsetInRuns (via replaceParagraphTextRange)', () => {
  test('maps offset across multiple runs correctly', async () => {
    let p: Element;

    {
      const doc = makeDoc(
        `<w:p>` +
        `<w:r><w:t>AB</w:t></w:r>` +
        `<w:r><w:t>CD</w:t></w:r>` +
        `<w:r><w:t>EF</w:t></w:r>` +
        `</w:p>`,
      );
      p = firstParagraph(doc);
    }

    replaceParagraphTextRange(p, 2, 4, 'XX');

    expect(getParagraphText(p)).toBe('ABXXEF');
  });

  test('handles offset at run boundaries', async () => {
    let p: Element;

    {
      const doc = makeDoc(
        `<w:p>` +
        `<w:r><w:t>AB</w:t></w:r>` +
        `<w:r><w:t>CD</w:t></w:r>` +
        `</w:p>`,
      );
      p = firstParagraph(doc);
    }

    replaceParagraphTextRange(p, 2, 4, 'YY');

    expect(getParagraphText(p)).toBe('ABYY');
  });
});

// ── replaceParagraphTextRange — embedded object preservation (#739) ──

const MINIMAL_DRAWING =
  '<w:drawing>' +
  '<wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">' +
  '<wp:extent cx="914400" cy="914400"/><wp:docPr id="1" name="Picture 1"/>' +
  '<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">' +
  '<a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
  '<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
  '<pic:nvPicPr><pic:cNvPr id="1" name="Picture 1"/><pic:cNvPicPr/></pic:nvPicPr>' +
  '<pic:blipFill><a:blip r:embed="rId9"/></pic:blipFill>' +
  '<pic:spPr/></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing>';

const MINIMAL_PICT =
  '<w:pict><v:shape xmlns:v="urn:schemas-microsoft-com:vml" id="_s1" style="width:100pt;height:80pt"/></w:pict>';

const MINIMAL_OBJECT =
  '<w:object><v:shape xmlns:v="urn:schemas-microsoft-com:vml" id="_s2" style="width:60pt;height:20pt"/></w:object>';

function embeddedObjectsIn(p: Element, localName: string): Element[] {
  return Array.from(p.getElementsByTagNameNS(W_NS, localName));
}

function isInsideRevisionWrapper(el: Element, stopAt: Element): boolean {
  let cur: Node | null = el.parentNode;
  while (cur && cur !== stopAt) {
    if (
      cur.nodeType === 1 &&
      (cur as Element).namespaceURI === W_NS &&
      ['ins', 'del', 'moveFrom', 'moveTo'].includes((cur as Element).localName ?? '')
    ) {
      return true;
    }
    cur = cur.parentNode;
  }
  return false;
}

function trackedCtx() {
  return createRevisionContext({
    author: 'SafeDocX AI',
    date: '2026-08-15T10:00:00Z',
    idState: createRevisionIdState(),
  });
}

/**
 * Structural fingerprint of a paragraph's direct content, in document order.
 * Embedded content renders as a bracketed tag, live runs as their visible
 * text, and revision wrappers as `del:`/`ins:` plus their concatenated text —
 * so ordering assertions catch reordering that concatenated-text assertions
 * cannot.
 */
function paragraphContentSequence(p: Element): string[] {
  const out: string[] = [];
  const embeddedTag = (el: Element): string | null => {
    for (const local of ['drawing', 'pict', 'object', 'contentPart']) {
      if (el.getElementsByTagNameNS(W_NS, local).length > 0 || (el.namespaceURI === W_NS && el.localName === local)) {
        return `[${local}]`;
      }
    }
    return null;
  };
  for (const child of Array.from(p.childNodes)) {
    if (child.nodeType !== 1) continue;
    const el = child as Element;
    if (el.namespaceURI !== W_NS) continue;
    if (el.localName === W.pPr) continue;
    if (el.localName === W.r) {
      const tag = embeddedTag(el);
      out.push(tag ?? Array.from(el.getElementsByTagNameNS(W_NS, W.t)).map((t) => t.textContent ?? '').join(''));
    } else if (el.localName === 'del') {
      out.push('del:' + Array.from(el.getElementsByTagNameNS(W_NS, 'delText')).map((t) => t.textContent ?? '').join(''));
    } else if (el.localName === 'ins') {
      out.push('ins:' + Array.from(el.getElementsByTagNameNS(W_NS, W.t)).map((t) => t.textContent ?? '').join(''));
    }
  }
  return out;
}

// Word stores a modern text box, with a VML copy for older readers, in
// mc:AlternateContent. Both copies hold paragraphs of their own.
const TEXT_BOX =
  '<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006">' +
  '<mc:Choice xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape" Requires="wps">' +
  '<w:drawing><wps:wsp><wps:txbx><w:txbxContent><w:p><w:r><w:t>Box</w:t></w:r></w:p></w:txbxContent></wps:txbx></wps:wsp></w:drawing></mc:Choice>' +
  '<mc:Fallback><w:pict><w:txbxContent><w:p><w:r><w:t>Box</w:t></w:r></w:p></w:txbxContent></w:pict></mc:Fallback>' +
  '</mc:AlternateContent>';
const EMOJI =
  '<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006">' +
  '<mc:Choice xmlns:w16se="http://schemas.microsoft.com/office/word/2015/wordml/symex" Requires="w16se"><w16se:symEx w16se:font="Segoe UI Emoji" w16se:char="1F60A"/></mc:Choice>' +
  '<mc:Fallback><w:t>\u{1F60A}</w:t></mc:Fallback></mc:AlternateContent>';

/** Visible text of the paragraph's own runs, with `[box]` where an mc:AlternateContent stands. */
function textWithBoxes(p: Element, skipDeleted = true): string {
  const visit = (node: Node): string => Array.from(node.childNodes).map((child) => {
    const el = child as Element;
    if (child.nodeType !== 1 || isWElement(el, W.rPr) || (skipDeleted && isWElement(el, W.del))) return '';
    if (el.localName === 'AlternateContent') return '[box]';
    return isWElement(el, W.t) || isWElement(el, 'delText') ? el.textContent ?? '' : visit(el);
  }).join('');
  return visit(p);
}

// @conformance ECMA-376 edition 5, Part 1 § 17.3.2.25
// @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
// @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
describe('runs that hold mc:AlternateContent', () => {
  test('a split leaves the content on one side only', () => {
    for (const [content, left, right] of [
      [`${TEXT_BOX}<w:t>Hello</w:t>`, '[box]He', 'llo'],
      [`<w:t>Hello</w:t>${TEXT_BOX}`, 'He', 'llo[box]'],
      [`<w:t>He</w:t>${TEXT_BOX}<w:t>llo</w:t>`, 'He', '[box]llo'],
    ]) {
      const run = firstParagraph(makeDoc(`<w:p><w:r>${content}</w:r></w:p>`)).firstChild as Element;
      const split = splitRunAtVisibleOffset(run, 2);
      expect([textWithBoxes(split.left), textWithBoxes(split.right)]).toEqual([left, right]);
    }
  });

  const cases = [
    ['before the text', `<w:r>${TEXT_BOX}<w:t>The Buyer pays.</w:t></w:r>`, '[box]The Seller pays.', '[box]The Buyer pays.'],
    ['after the text', `<w:r><w:t>The Buyer pays.</w:t>${TEXT_BOX}</w:r>`, 'The Seller pays.[box]', 'The Buyer pays.[box]'],
    ['inside the replaced word', `<w:r><w:t>The Buy</w:t>${TEXT_BOX}<w:t>er pays.</w:t></w:r>`, 'The [box]Seller pays.', 'The Buy[box]er pays.'],
    ['alone in a run inside the replaced word', `<w:r><w:t>The Buy</w:t></w:r><w:r>${TEXT_BOX}</w:r><w:r><w:t>er pays.</w:t></w:r>`, 'The [box]Seller pays.', 'The Buy[box]er pays.'],
  ] as const;
  test.each(cases)('a replacement keeps content %s, tracked and untracked', (_name, body, accepted, rejected) => {
    const untracked = firstParagraph(makeDoc(`<w:p>${body}</w:p>`));
    replaceParagraphTextRange(untracked, 4, 9, 'Seller');
    expect(textWithBoxes(untracked)).toBe(accepted);

    const tracked = () => {
      const doc = makeDoc(`<w:p>${body}</w:p>`);
      replaceParagraphTextRange(firstParagraph(doc), 4, 9, 'Seller', trackedCtx());
      return doc;
    };
    const edited = tracked();
    expect(firstParagraph(edited).getElementsByTagName('mc:AlternateContent').length).toBe(1);
    acceptChanges(edited);
    expect(textWithBoxes(firstParagraph(edited))).toBe(accepted);
    const undone = tracked();
    rejectChanges(undone);
    expect(textWithBoxes(firstParagraph(undone))).toBe(rejected);
  });

  test('an emoji counts as text and is replaced with the words around it', () => {
    const body = `<w:p><w:r><w:t>The Buy</w:t>${EMOJI}<w:t>er pays.</w:t></w:r></w:p>`;
    const doc = () => makeDoc(body);
    const beside = doc();
    expect(getParagraphText(firstParagraph(beside))).toBe('The Buy\u{1F60A}er pays.');
    replaceParagraphTextRange(firstParagraph(beside), 12, 16, 'owes');
    expect(getParagraphText(firstParagraph(beside))).toBe('The Buy\u{1F60A}er owes.');
    expect(firstParagraph(beside).getElementsByTagName('mc:AlternateContent').length).toBe(1);

    const untracked = doc();
    replaceParagraphTextRange(firstParagraph(untracked), 4, 11, 'Seller');
    expect(getParagraphText(firstParagraph(untracked))).toBe('The Seller pays.');

    const [accepted, rejected] = [doc(), doc()];
    for (const tracked of [accepted, rejected]) replaceParagraphTextRange(firstParagraph(tracked), 4, 11, 'Seller', trackedCtx());
    acceptChanges(accepted);
    expect(getParagraphText(firstParagraph(accepted))).toBe('The Seller pays.');
    rejectChanges(rejected);
    expect(getParagraphText(firstParagraph(rejected))).toBe('The Buy\u{1F60A}er pays.');
    expect(serialize(rejected)).not.toContain('delText');
  });

  test('blanking the text keeps the content and its paragraph', () => {
    for (const ctx of [undefined, trackedCtx()]) {
      const doc = makeDoc(`<w:p><w:r>${TEXT_BOX}<w:t>Caption</w:t></w:r></w:p><w:p><w:r><w:t>Next</w:t></w:r></w:p>`);
      replaceParagraphTextRange(firstParagraph(doc), 0, 7, '', ctx);
      if (ctx) acceptChanges(doc);
      expect(textWithBoxes(firstParagraph(doc))).toBe('[box]');
    }
  });
});

describe('replaceParagraphTextRange — embedded object preservation', () => {
  test('clean full blanking preserves a drawing-only run between text runs', async () => {
    let p: Element;

    {
      const doc = makeDoc(
        '<w:p>' +
          '<w:r><w:t>before</w:t></w:r>' +
          `<w:r>${MINIMAL_DRAWING}</w:r>` +
          '<w:r><w:t>after</w:t></w:r>' +
        '</w:p>',
      );
      p = firstParagraph(doc);
    }

    replaceParagraphTextRange(p, 0, 'beforeafter'.length, '');

    {
      expect(getParagraphText(p)).toBe('');
      const drawings = embeddedObjectsIn(p, W.drawing);
      expect(drawings).toHaveLength(1);
      expect(isInsideRevisionWrapper(drawings[0]!, p)).toBe(false);
      expect(serialize(p)).toContain('r:embed="rId9"');
    }
  });

  test('clean full blanking of a run carrying both text and a drawing keeps the drawing with its formatting', async () => {
    let p: Element;

    {
      const doc = makeDoc(
        `<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>caption</w:t>${MINIMAL_DRAWING}</w:r></w:p>`,
      );
      p = firstParagraph(doc);
    }

    replaceParagraphTextRange(p, 0, 'caption'.length, '');

    {
      expect(getParagraphText(p)).toBe('');
      const drawings = embeddedObjectsIn(p, W.drawing);
      expect(drawings).toHaveLength(1);
      const keeperRun = drawings[0]!.parentNode as Element;
      expect(keeperRun.localName).toBe(W.r);
      expect(isInsideRevisionWrapper(drawings[0]!, p)).toBe(false);
      const rPr = getDirectChildrenByName(keeperRun, W.rPr)[0];
      expect(rPr).toBeTruthy();
      expect(getDirectChildrenByName(rPr!, W.b)[0]).toBeTruthy();
      expect(serialize(p)).toContain('r:embed="rId9"');
    }
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test('tracked full blanking keeps the drawing live, outside w:del, and keeps the paragraph mark', async () => {
    let p: Element;

    {
      const doc = makeDoc(
        '<w:p>' +
          '<w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>' +
          '<w:r><w:t>before</w:t></w:r>' +
          `<w:r>${MINIMAL_DRAWING}</w:r>` +
          '<w:r><w:t>after</w:t></w:r>' +
        '</w:p>',
      );
      p = firstParagraph(doc);
    }

    replaceParagraphTextRange(p, 0, 'beforeafter'.length, '', trackedCtx());

    {
      const drawings = embeddedObjectsIn(p, W.drawing);
      expect(drawings).toHaveLength(1);
      expect(isInsideRevisionWrapper(drawings[0]!, p)).toBe(false);

      const deletions = embeddedObjectsIn(p, 'del').filter((d) => !isInsideRevisionWrapper(d, p));
      const deletedText = deletions
        .flatMap((d) => Array.from(d.getElementsByTagNameNS(W_NS, 'delText')))
        .map((t) => t.textContent ?? '')
        .join('');
      expect(deletedText).toBe('beforeafter');
      expect(deletions.flatMap((d) => Array.from(d.getElementsByTagNameNS(W_NS, W.drawing)))).toHaveLength(0);

      // The paragraph still visibly carries the image, so its mark must not be deleted.
      const pPr = getDirectChildrenByName(p, W.pPr)[0];
      const markRPr = pPr ? getDirectChildrenByName(pPr, W.rPr)[0] : undefined;
      const markDeletion = markRPr ? getDirectChildrenByName(markRPr, 'del')[0] : undefined;
      expect(markDeletion).toBeUndefined();
    }
  });

  test('tracked replacement of text that follows a drawing in the same run keeps the drawing live before the edit', async () => {
    let doc: Document;
    let p: Element;

    {
      doc = makeDoc(`<w:p><w:r>${MINIMAL_DRAWING}<w:t>caption</w:t></w:r></w:p>`);
      p = firstParagraph(doc);
    }

    replaceParagraphTextRange(p, 0, 'caption'.length, 'new caption', trackedCtx());

    {
      // The drawing leads the matched text, so it sits before the range
      // start (#1096): it is split into its own run and left untouched, and
      // both revision segments follow it.
      const drawings = embeddedObjectsIn(p, W.drawing);
      expect(drawings).toHaveLength(1);
      expect(isInsideRevisionWrapper(drawings[0]!, p)).toBe(false);
      expect(paragraphContentSequence(p)).toEqual(['[drawing]', 'del:caption', 'ins:new caption']);
      rejectChanges(doc);
      expect(paragraphContentSequence(p)).toEqual(['[drawing]', 'caption']);
    }
  });

  test('tracked replacement of a run with co-resident text and drawing keeps the drawing live in original order', async () => {
    let p: Element;

    {
      const doc = makeDoc(`<w:p><w:r><w:t>caption</w:t>${MINIMAL_DRAWING}</w:r></w:p>`);
      p = firstParagraph(doc);
    }

    replaceParagraphTextRange(p, 0, 'caption'.length, 'new caption', trackedCtx());

    {
      expect(getParagraphText(p)).toBe('new caption');
      const drawings = embeddedObjectsIn(p, W.drawing);
      expect(drawings).toHaveLength(1);
      expect(isInsideRevisionWrapper(drawings[0]!, p)).toBe(false);

      const del = p.getElementsByTagNameNS(W_NS, 'del').item(0)!;
      expect(del.getElementsByTagNameNS(W_NS, 'delText').item(0)?.textContent).toBe('caption');
      expect(del.getElementsByTagNameNS(W_NS, W.drawing)).toHaveLength(0);

      // Original order was caption-then-drawing, so the deletion segment must
      // precede the preserved drawing run for reject to restore that order.
      // The insertion sits with the deletion, before the drawing: the range
      // ended at the last matched character, so the drawing that trailed it
      // in the same run is outside the range (#1096) and accept-all keeps
      // the new caption before the image. Before #1096 the insertion landed
      // after the drawing, moving the caption to the other side of the image
      // on accept.
      const sequence = paragraphContentSequence(p);
      expect(sequence).toEqual(['del:caption', 'ins:new caption', '[drawing]']);
    }
  });

  test('clean partial replacement inside a run preserves an interior drawing', async () => {
    let p: Element;

    {
      const doc = makeDoc(`<w:p><w:r><w:t>abc</w:t>${MINIMAL_DRAWING}<w:t>def</w:t></w:r></w:p>`);
      p = firstParagraph(doc);
    }

    replaceParagraphTextRange(p, 1, 5, 'X');

    {
      expect(getParagraphText(p)).toBe('aXf');
      const drawings = embeddedObjectsIn(p, W.drawing);
      expect(drawings).toHaveLength(1);
      expect(isInsideRevisionWrapper(drawings[0]!, p)).toBe(false);
      expect(serialize(p)).toContain('r:embed="rId9"');
    }
  });

  test('tracked partial replacement across runs preserves an intervening drawing-only run', async () => {
    let p: Element;

    {
      const doc = makeDoc(
        '<w:p>' +
          '<w:r><w:t>aaa</w:t></w:r>' +
          `<w:r>${MINIMAL_DRAWING}</w:r>` +
          '<w:r><w:t>bbb</w:t></w:r>' +
        '</w:p>',
      );
      p = firstParagraph(doc);
    }

    replaceParagraphTextRange(p, 2, 4, 'X', trackedCtx());

    {
      expect(getParagraphText(p)).toBe('aaXbb');
      const drawings = embeddedObjectsIn(p, W.drawing);
      expect(drawings).toHaveLength(1);
      expect(isInsideRevisionWrapper(drawings[0]!, p)).toBe(false);
    }
  });

  test('clean full blanking leaves drawing runs before and after the text untouched', async () => {
    let p: Element;

    {
      const doc = makeDoc(
        '<w:p>' +
          `<w:r>${MINIMAL_DRAWING}</w:r>` +
          '<w:r><w:t>text</w:t></w:r>' +
          `<w:r>${MINIMAL_DRAWING}</w:r>` +
        '</w:p>',
      );
      p = firstParagraph(doc);
    }

    replaceParagraphTextRange(p, 0, 'text'.length, '');

    {
      expect(getParagraphText(p)).toBe('');
      const drawings = embeddedObjectsIn(p, W.drawing);
      expect(drawings).toHaveLength(2);
      for (const d of drawings) expect(isInsideRevisionWrapper(d, p)).toBe(false);
    }
  });

  test('clean full blanking preserves a VML w:pict run', async () => {
    let p: Element;

    {
      const doc = makeDoc(
        '<w:p>' +
          '<w:r><w:t>lead</w:t></w:r>' +
          `<w:r>${MINIMAL_PICT}</w:r>` +
          '<w:r><w:t>tail</w:t></w:r>' +
        '</w:p>',
      );
      p = firstParagraph(doc);
    }

    replaceParagraphTextRange(p, 0, 'leadtail'.length, '');

    {
      expect(getParagraphText(p)).toBe('');
      const picts = embeddedObjectsIn(p, W.pict);
      expect(picts).toHaveLength(1);
      expect(isInsideRevisionWrapper(picts[0]!, p)).toBe(false);
    }
  });

  test('tracked full blanking preserves an embedded w:object run', async () => {
    let p: Element;

    {
      const doc = makeDoc(
        '<w:p>' +
          '<w:r><w:t>lead</w:t></w:r>' +
          `<w:r>${MINIMAL_OBJECT}</w:r>` +
          '<w:r><w:t>tail</w:t></w:r>' +
        '</w:p>',
      );
      p = firstParagraph(doc);
    }

    replaceParagraphTextRange(p, 0, 'leadtail'.length, '', trackedCtx());

    {
      const objects = embeddedObjectsIn(p, W.object);
      expect(objects).toHaveLength(1);
      expect(isInsideRevisionWrapper(objects[0]!, p)).toBe(false);
      const del = p.getElementsByTagNameNS(W_NS, 'del').item(0)!;
      expect(del.getElementsByTagNameNS(W_NS, W.object)).toHaveLength(0);
    }
  });

  test('clean full blanking preserves a w:contentPart reference run', async () => {
    let p: Element;

    {
      const doc = makeDoc(
        '<w:p>' +
          '<w:r><w:t>lead</w:t></w:r>' +
          '<w:r><w:contentPart r:id="rId5"/></w:r>' +
          '<w:r><w:t>tail</w:t></w:r>' +
        '</w:p>',
      );
      p = firstParagraph(doc);
    }

    replaceParagraphTextRange(p, 0, 'leadtail'.length, '');

    {
      expect(getParagraphText(p)).toBe('');
      const parts = embeddedObjectsIn(p, W.contentPart);
      expect(parts).toHaveLength(1);
      expect(isInsideRevisionWrapper(parts[0]!, p)).toBe(false);
      expect(serialize(p)).toContain('r:id="rId5"');
    }
  });

  test('rejectChanges restores the exact original order around a preserved drawing', async () => {
    let doc: Document;
    let p: Element;

    {
      doc = makeDoc(
        '<w:p>' +
          '<w:r><w:t>before</w:t></w:r>' +
          `<w:r>${MINIMAL_DRAWING}</w:r>` +
          '<w:r><w:t>after</w:t></w:r>' +
        '</w:p>',
      );
      p = firstParagraph(doc);
    }

    replaceParagraphTextRange(p, 0, 'beforeafter'.length, 'X', trackedCtx());
    // Deletion segments must sit at the removed text's original positions.
    expect(paragraphContentSequence(p)).toEqual(['del:before', '[drawing]', 'del:after', 'ins:X']);
    rejectChanges(doc);

    expect(paragraphContentSequence(p)).toEqual(['before', '[drawing]', 'after']);
    expect(getParagraphText(p)).toBe('beforeafter');
  });

  test('acceptChanges keeps the revised ordering with the drawing live', async () => {
    let doc: Document;
    let p: Element;

    {
      doc = makeDoc(
        '<w:p>' +
          '<w:r><w:t>before</w:t></w:r>' +
          `<w:r>${MINIMAL_DRAWING}</w:r>` +
          '<w:r><w:t>after</w:t></w:r>' +
        '</w:p>',
      );
      p = firstParagraph(doc);
    }

    replaceParagraphTextRange(p, 0, 'beforeafter'.length, 'X', trackedCtx());
    acceptChanges(doc);

    expect(paragraphContentSequence(p)).toEqual(['[drawing]', 'X']);
    expect(getParagraphText(p)).toBe('X');
    expect(embeddedObjectsIn(p, W.drawing)).toHaveLength(1);
  });

  test('rejectChanges restores order across multiple preserved objects in one replaced span', async () => {
    let doc: Document;
    let p: Element;

    {
      doc = makeDoc(
        '<w:p>' +
          '<w:r><w:t>aa</w:t></w:r>' +
          `<w:r>${MINIMAL_DRAWING}</w:r>` +
          '<w:r><w:t>bb</w:t></w:r>' +
          `<w:r>${MINIMAL_PICT}</w:r>` +
          '<w:r><w:t>cc</w:t></w:r>' +
        '</w:p>',
      );
      p = firstParagraph(doc);
    }

    replaceParagraphTextRange(p, 0, 'aabbcc'.length, '', trackedCtx());
    // One deletion segment per contiguous removed stretch, in place.
    expect(paragraphContentSequence(p)).toEqual(['del:aa', '[drawing]', 'del:bb', '[pict]', 'del:cc']);
    rejectChanges(doc);

    expect(paragraphContentSequence(p)).toEqual(['aa', '[drawing]', 'bb', '[pict]', 'cc']);
    expect(getParagraphText(p)).toBe('aabbcc');
  });
});

// ── replaceParagraphTextRange — untracked full blanking removes the paragraph (#740) ──

describe('replaceParagraphTextRange — untracked full blanking (#740)', () => {
  const numbered = (text: string, numId = '1'): string =>
    '<w:p>' +
      `<w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="${numId}"/></w:numPr></w:pPr>` +
      `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>` +
    '</w:p>';
  const THREE_ITEM_LIST = numbered('first item') + numbered('second item') + numbered('third item');

  /** The issue's detection predicate: w:numPr with numId != "0", and no w:t/w:delText text, no embedded content. */
  function orphanNumberedParagraphs(doc: Document): Element[] {
    return Array.from(doc.getElementsByTagNameNS(W_NS, W.p)).filter((p) => {
      const numId = p.getElementsByTagNameNS(W_NS, 'numId').item(0)?.getAttribute('w:val');
      if (!numId || numId === '0') return false;
      const text = ['t', 'delText']
        .flatMap((name) => Array.from(p.getElementsByTagNameNS(W_NS, name)))
        .map((el) => el.textContent ?? '')
        .join('');
      if (text.trim().length > 0) return false;
      const embedded = ['drawing', 'pict', 'object']
        .some((name) => p.getElementsByTagNameNS(W_NS, name).length > 0);
      return !embedded;
    });
  }

  const trackedCtx = () => createRevisionContext({
    author: 'SafeDocX AI',
    date: '2026-09-23T12:00:00Z',
    idState: createRevisionIdState(),
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test('untracked: blanking the middle item of a three-item list leaves two numbered paragraphs', async () => {
    let doc: Document;

    doc = makeDoc(THREE_ITEM_LIST);
    expect(doc.getElementsByTagNameNS(W_NS, W.p)).toHaveLength(3);

    replaceParagraphTextRange(paragraphAt(doc, 1), 0, 'second item'.length, '');

    {
      const paragraphs = Array.from(doc.getElementsByTagNameNS(W_NS, W.p));
      expect(paragraphs).toHaveLength(2);
      expect(paragraphs.map((p) => getParagraphText(p))).toEqual(['first item', 'third item']);
      expect(orphanNumberedParagraphs(doc)).toHaveLength(0);
      expect(serialize(doc)).not.toContain('<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr></w:p>');
    }
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test('tracked: the same blanking keeps the deletion for review and clean-accepts to two numbered paragraphs', async () => {
    let doc: Document;

    doc = makeDoc(THREE_ITEM_LIST);

    replaceParagraphTextRange(paragraphAt(doc, 1), 0, 'second item'.length, '', trackedCtx());

    {
      expect(doc.getElementsByTagNameNS(W_NS, W.p)).toHaveLength(3);
      const middle = paragraphAt(doc, 1);
      expect(Array.from(middle.getElementsByTagNameNS(W_NS, 'delText')).map((t) => t.textContent).join('')).toBe('second item');
      const pPr = getDirectChildrenByName(middle, W.pPr)[0]!;
      expect(getDirectChildrenByName(getDirectChildrenByName(pPr, W.rPr)[0]!, 'del')).toHaveLength(1);
      // The predicate counts w:delText as text, so a correctly tracked deletion is not an orphan.
      expect(orphanNumberedParagraphs(doc)).toHaveLength(0);
    }

    {
      acceptChanges(doc);
      const paragraphs = Array.from(doc.getElementsByTagNameNS(W_NS, W.p));
      expect(paragraphs).toHaveLength(2);
      expect(paragraphs.map((p) => getParagraphText(p))).toEqual(['first item', 'third item']);
      expect(orphanNumberedParagraphs(doc)).toHaveLength(0);
    }
  });

  test('untracked: an image-only paragraph whose text is blanked is not removed', async () => {
    let doc: Document;

    {
      doc = makeDoc(
        numbered('lead') +
        '<w:p>' +
          '<w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>' +
          '<w:r><w:t>Figure caption</w:t></w:r>' +
          `<w:r>${MINIMAL_DRAWING}</w:r>` +
        '</w:p>' +
        numbered('tail'),
      );
    }

    replaceParagraphTextRange(paragraphAt(doc, 1), 0, 'Figure caption'.length, '');

    {
      expect(doc.getElementsByTagNameNS(W_NS, W.p)).toHaveLength(3);
      const middle = paragraphAt(doc, 1);
      expect(getParagraphText(middle)).toBe('');
      expect(embeddedObjectsIn(middle, 'drawing')).toHaveLength(1);
      expect(getDirectChildrenByName(getDirectChildrenByName(middle, W.pPr)[0]!, W.numPr)).toHaveLength(1);
    }
  });

  test('untracked: a paragraph carrying section properties is kept', async () => {
    let doc: Document;

    doc = makeDoc(
      '<w:p><w:pPr><w:sectPr><w:type w:val="nextPage"/></w:sectPr></w:pPr><w:r><w:t>section end</w:t></w:r></w:p>' +
      '<w:p><w:r><w:t>next section</w:t></w:r></w:p>',
    );

    replaceParagraphTextRange(paragraphAt(doc, 0), 0, 'section end'.length, '');

    {
      expect(doc.getElementsByTagNameNS(W_NS, W.p)).toHaveLength(2);
      const first = paragraphAt(doc, 0);
      expect(getParagraphText(first)).toBe('');
      expect(first.getElementsByTagNameNS(W_NS, W.sectPr)).toHaveLength(1);
    }
  });

  test('untracked: a table cell\'s only paragraph is kept', async () => {
    let doc: Document;

    doc = makeDoc(
      '<w:p><w:r><w:t>before</w:t></w:r></w:p>' +
      '<w:tbl><w:tr><w:tc>' + numbered('cell text') + '</w:tc></w:tr></w:tbl>' +
      '<w:p><w:r><w:t>after</w:t></w:r></w:p>',
    );

    replaceParagraphTextRange(paragraphAt(doc, 1), 0, 'cell text'.length, '');

    {
      const cell = doc.getElementsByTagNameNS(W_NS, 'tc').item(0)!;
      const cellParagraphs = Array.from(cell.childNodes).filter((c) => c.nodeType === 1 && isWElement(c as Element, W.p));
      expect(cellParagraphs).toHaveLength(1);
      expect(getParagraphText(cellParagraphs[0] as Element)).toBe('');
    }
  });

  test('untracked: a paragraph that owns bookmark or comment anchors is kept', async () => {
    let doc: Document;

    doc = makeDoc(
      numbered('first') +
      '<w:p>' +
        '<w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>' +
        '<w:bookmarkStart w:id="5" w:name="ClauseRef"/>' +
        '<w:r><w:t>bookmarked</w:t></w:r>' +
        '<w:bookmarkEnd w:id="5"/>' +
      '</w:p>' +
      '<w:p>' +
        '<w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>' +
        '<w:commentRangeStart w:id="3"/>' +
        '<w:r><w:t>commented</w:t></w:r>' +
        '<w:commentRangeEnd w:id="3"/>' +
        '<w:r><w:commentReference w:id="3"/></w:r>' +
      '</w:p>' +
      numbered('last'),
    );

    replaceParagraphTextRange(paragraphAt(doc, 1), 0, 'bookmarked'.length, '');
    replaceParagraphTextRange(paragraphAt(doc, 2), 0, 'commented'.length, '');

    expect(doc.getElementsByTagNameNS(W_NS, W.p)).toHaveLength(4);
    expect(doc.getElementsByTagNameNS(W_NS, 'bookmarkStart')).toHaveLength(1);
    expect(doc.getElementsByTagNameNS(W_NS, 'bookmarkEnd')).toHaveLength(1);
    expect(doc.getElementsByTagNameNS(W_NS, 'commentRangeStart')).toHaveLength(1);
    expect(doc.getElementsByTagNameNS(W_NS, 'commentRangeEnd')).toHaveLength(1);
    expect(doc.getElementsByTagNameNS(W_NS, 'commentReference')).toHaveLength(1);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test('numbered paragraph owning a bookmark is removed on untracked blanking and mark-deleted on tracked blanking (#1222)', async () => {
    let cleanDoc: Document;
    let trackedDoc: Document;
    const xml =
      numbered('first') +
      '<w:p>' +
        '<w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>' +
        '<w:bookmarkStart w:id="5" w:name="_Ref100000001"/>' +
        '<w:r><w:t>bookmarked</w:t></w:r>' +
        '<w:bookmarkEnd w:id="5"/>' +
      '</w:p>' +
      numbered('last');

    cleanDoc = makeDoc(xml);
    trackedDoc = makeDoc(xml);

    {
      replaceParagraphTextRange(paragraphAt(cleanDoc, 1), 0, 'bookmarked'.length, '', undefined, { removeBookmarkedNumberedParagraph: true });
      const ctx = createRevisionContext({ author: 'AI', date: '2026-01-01T00:00:00Z', idState: createRevisionIdState(10) });
      replaceParagraphTextRange(paragraphAt(trackedDoc, 1), 0, 'bookmarked'.length, '', ctx, { removeBookmarkedNumberedParagraph: true });
    }

    {
      expect(cleanDoc.getElementsByTagNameNS(W_NS, W.p)).toHaveLength(2);
      expect(Array.from(cleanDoc.getElementsByTagNameNS(W_NS, W.p)).map(getParagraphText)).toEqual(['first', 'last']);

      const middleTracked = paragraphAt(trackedDoc, 1);
      const pPr = getDirectChildrenByName(middleTracked, W.pPr)[0]!;
      const rPr = getDirectChildrenByName(pPr, W.rPr)[0]!;
      expect(getDirectChildrenByName(rPr, 'del')).toHaveLength(1);
    }
  });

  test('untracked: a partial replacement or a non-empty replacement never removes the paragraph', async () => {
    let doc: Document;

    doc = makeDoc(THREE_ITEM_LIST);

    replaceParagraphTextRange(paragraphAt(doc, 1), 0, 'second'.length, '');
    replaceParagraphTextRange(paragraphAt(doc, 1), 0, ' item'.length, 'replaced');

    {
      const paragraphs = Array.from(doc.getElementsByTagNameNS(W_NS, W.p));
      expect(paragraphs).toHaveLength(3);
      expect(getParagraphText(paragraphs[1]!)).toBe('replaced');
    }
  });
});

// ── replaceParagraphTextRange — w:sym runs inside a replaced range (#1044) ──

describe('replaceParagraphTextRange — symbol runs inside a replaced range (#1044)', () => {

  const CHECKBOX = '<w:sym w:font="Wingdings" w:char="F0A8"/>';
  const CHECKBOX_RUN = `<w:r><w:rPr><w:rFonts w:ascii="Wingdings" w:hAnsi="Wingdings"/></w:rPr>${CHECKBOX}</w:r>`;
  /** The issue's paragraph: text, a sym-only checkbox run, text. The checkbox is one character of the paragraph text (U+F0A8, issue #1046). */
  const ISSUE_TEXT = 'Alpha \uF0A8 Bravo';
  const ISSUE_PARAGRAPH =
    '<w:p>' +
      '<w:r><w:t xml:space="preserve">Alpha </w:t></w:r>' +
      CHECKBOX_RUN +
      '<w:r><w:t xml:space="preserve"> Bravo</w:t></w:r>' +
    '</w:p>';

  const symbolsIn = (p: Element): Element[] => Array.from(p.getElementsByTagNameNS(W_NS, 'sym'));
  const topLevelDeletions = (p: Element): Element[] =>
    Array.from(p.getElementsByTagNameNS(W_NS, 'del')).filter((d) => !isInsideRevisionWrapper(d, p));
  /** Paragraph content in order: live text, `del:` text, `ins:` text, with each w:sym rendered as [sym]. */
  const contentSequence = (p: Element): string[] => {
    const runText = (container: Element, textLocal: string): string =>
      Array.from(container.childNodes)
        .filter((c): c is Element => c.nodeType === 1)
        .flatMap((r) => Array.from(r.childNodes).filter((c): c is Element => c.nodeType === 1))
        .map((el) => (isWElement(el, 'sym') ? '[sym]' : isWElement(el, textLocal) ? el.textContent ?? '' : ''))
        .join('');
    const out: string[] = [];
    for (const child of Array.from(p.childNodes)) {
      if (child.nodeType !== 1) continue;
      const el = child as Element;
      if (isWElement(el, W.pPr)) continue;
      if (isWElement(el, W.r)) {
        out.push(Array.from(el.childNodes).filter((c): c is Element => c.nodeType === 1)
          .map((c) => (isWElement(c, 'sym') ? '[sym]' : isWElement(c, W.t) ? c.textContent ?? '' : '')).join(''));
      } else if (isWElement(el, 'del')) {
        out.push('del:' + runText(el, 'delText'));
      } else if (isWElement(el, 'ins')) {
        out.push('ins:' + runText(el, W.t));
      }
    }
    return out;
  };

  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.30
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  test('tracked: a sym-only run strictly inside the range is wrapped in the same w:del as the text, and reject-all restores it', async () => {
    let doc: Document;
    let p: Element;

    doc = makeDoc(ISSUE_PARAGRAPH);
    p = firstParagraph(doc);
    expect(getParagraphText(p)).toBe(ISSUE_TEXT);

    replaceParagraphTextRange(p, 4, 9, 'X', trackedCtx());

    {
      expect(symbolsIn(p)).toHaveLength(1);
      expect(isInsideRevisionWrapper(symbolsIn(p)[0]!, p)).toBe(true);
      expect(topLevelDeletions(p)).toHaveLength(1);
      expect(topLevelDeletions(p)[0]!.getElementsByTagNameNS(W_NS, 'sym')).toHaveLength(1);
      expect(contentSequence(p)).toEqual(['Alph', 'del:a [sym] B', 'ins:X', 'ravo']);
      // The symbol run kept its symbol-font run properties inside the deletion.
      const symRun = symbolsIn(p)[0]!.parentNode as Element;
      expect(getDirectChildrenByName(getDirectChildrenByName(symRun, W.rPr)[0]!, W.rFonts)[0]?.getAttribute('w:ascii')).toBe('Wingdings');
    }

    rejectChanges(doc);
    expect(getParagraphText(p)).toBe(ISSUE_TEXT);
    expect(symbolsIn(p)).toHaveLength(1);
    expect(isInsideRevisionWrapper(symbolsIn(p)[0]!, p)).toBe(false);
    expect(serialize(p)).toContain(CHECKBOX);
    expect(contentSequence(p).join('')).toBe('Alpha [sym] Bravo');
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.30
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  test('tracked: accept-all yields the intended text with the symbol gone', async () => {
    let doc: Document;
    let p: Element;

    doc = makeDoc(ISSUE_PARAGRAPH);
    p = firstParagraph(doc);

    replaceParagraphTextRange(p, 4, 9, 'X', trackedCtx());
    acceptChanges(doc);

    expect(getParagraphText(p)).toBe('AlphXravo');
    expect(symbolsIn(p)).toHaveLength(0);
    expect(p.getElementsByTagNameNS(W_NS, 'del')).toHaveLength(0);
    expect(p.getElementsByTagNameNS(W_NS, 'ins')).toHaveLength(0);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.30
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  test('clean: the same replace removes the symbol with the range', async () => {
    let p: Element;

    p = firstParagraph(makeDoc(ISSUE_PARAGRAPH));

    replaceParagraphTextRange(p, 4, 9, 'X');

    expect(getParagraphText(p)).toBe('AlphXravo');
    expect(symbolsIn(p)).toHaveLength(0);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.30
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  test('tracked: a sym-only run at the start boundary of the range stays live and outside w:del', async () => {
    let doc: Document;
    let p: Element;

    doc = makeDoc(ISSUE_PARAGRAPH);
    p = firstParagraph(doc);

    replaceParagraphTextRange(p, 7, 9, 'X', trackedCtx());

    expect(symbolsIn(p)).toHaveLength(1);
    expect(isInsideRevisionWrapper(symbolsIn(p)[0]!, p)).toBe(false);
    expect(contentSequence(p)).toEqual(['Alpha ', '[sym]', 'del: B', 'ins:X', 'ravo']);
    rejectChanges(doc);
    expect(contentSequence(p).join('')).toBe('Alpha [sym] Bravo');
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.30
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  test('tracked: a sym-only run at the end boundary of the range stays live and outside w:del', async () => {
    let doc: Document;
    let p: Element;

    doc = makeDoc(ISSUE_PARAGRAPH);
    p = firstParagraph(doc);

    replaceParagraphTextRange(p, 4, 6, 'X', trackedCtx());

    expect(symbolsIn(p)).toHaveLength(1);
    expect(isInsideRevisionWrapper(symbolsIn(p)[0]!, p)).toBe(false);
    expect(contentSequence(p)).toEqual(['Alph', 'del:a ', 'ins:X', '[sym]', ' Bravo']);
    rejectChanges(doc);
    expect(contentSequence(p).join('')).toBe('Alpha [sym] Bravo');
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.30
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  test('tracked: a symbol co-resident with text in one run is deleted with that text', async () => {
    let doc: Document;
    let p: Element;

    {
      doc = makeDoc(`<w:p><w:r><w:t xml:space="preserve">Alpha </w:t>${CHECKBOX}<w:t xml:space="preserve"> Bravo</w:t></w:r></w:p>`);
      p = firstParagraph(doc);
    }

    expect(getParagraphText(p)).toBe(ISSUE_TEXT);
    replaceParagraphTextRange(p, 4, 9, 'X', trackedCtx());

    expect(symbolsIn(p)).toHaveLength(1);
    expect(isInsideRevisionWrapper(symbolsIn(p)[0]!, p)).toBe(true);
    expect(contentSequence(p)).toEqual(['Alph', 'del:a [sym] B', 'ins:X', 'ravo']);
    rejectChanges(doc);
    expect(symbolsIn(p)).toHaveLength(1);
    expect(contentSequence(p).join('')).toBe('Alpha [sym] Bravo');
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.30
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  test('tracked: with a preserved drawing in the range, the symbol is deleted in place and the drawing stays live', async () => {
    let doc: Document;
    let p: Element;

    {
      doc = makeDoc(
        '<w:p>' +
          '<w:r><w:t>aaa</w:t></w:r>' +
          CHECKBOX_RUN +
          `<w:r>${MINIMAL_DRAWING}</w:r>` +
          '<w:r><w:t>bbb</w:t></w:r>' +
        '</w:p>',
      );
      p = firstParagraph(doc);
    }

    expect(getParagraphText(p)).toBe('aaa\uF0A8bbb');
    replaceParagraphTextRange(p, 0, 'aaa\uF0A8bbb'.length, 'ccc', trackedCtx());

    expect(symbolsIn(p)).toHaveLength(1);
    expect(isInsideRevisionWrapper(symbolsIn(p)[0]!, p)).toBe(true);
    expect(embeddedObjectsIn(p, W.drawing)).toHaveLength(1);
    expect(isInsideRevisionWrapper(embeddedObjectsIn(p, W.drawing)[0]!, p)).toBe(false);
    expect(paragraphContentSequence(p)).toEqual(['del:aaa', '[drawing]', 'del:bbb', 'ins:ccc']);
    expect(topLevelDeletions(p)[0]!.getElementsByTagNameNS(W_NS, 'sym')).toHaveLength(1);
    rejectChanges(doc);
    expect(symbolsIn(p)).toHaveLength(1);
    expect(embeddedObjectsIn(p, W.drawing)).toHaveLength(1);
    expect(paragraphContentSequence(p)).toEqual(['aaa', '', '[drawing]', 'bbb']);
    expect(contentSequence(p).join('')).toBe('aaa[sym]bbb');
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.30
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  test('tracked: a run holding both a symbol and a drawing keeps the drawing live and deletes the symbol', async () => {
    let doc: Document;
    let p: Element;

    {
      doc = makeDoc(
        '<w:p>' +
          '<w:r><w:t>aaa</w:t></w:r>' +
          `<w:r><w:rPr><w:rFonts w:ascii="Wingdings" w:hAnsi="Wingdings"/></w:rPr>${CHECKBOX}${MINIMAL_DRAWING}</w:r>` +
          '<w:r><w:t>bbb</w:t></w:r>' +
        '</w:p>',
      );
      p = firstParagraph(doc);
    }

    expect(getParagraphText(p)).toBe('aaa\uF0A8bbb');
    replaceParagraphTextRange(p, 0, 'aaa\uF0A8bbb'.length, 'ccc', trackedCtx());

    {
      expect(symbolsIn(p)).toHaveLength(1);
      expect(isInsideRevisionWrapper(symbolsIn(p)[0]!, p)).toBe(true);
      expect(embeddedObjectsIn(p, W.drawing)).toHaveLength(1);
      expect(isInsideRevisionWrapper(embeddedObjectsIn(p, W.drawing)[0]!, p)).toBe(false);
      expect(paragraphContentSequence(p)).toEqual(['del:aaa', '[drawing]', 'del:bbb', 'ins:ccc']);
      const symRun = symbolsIn(p)[0]!.parentNode as Element;
      expect(getDirectChildrenByName(getDirectChildrenByName(symRun, W.rPr)[0]!, W.rFonts)[0]?.getAttribute('w:ascii')).toBe('Wingdings');
      rejectChanges(doc);
      expect(symbolsIn(p)).toHaveLength(1);
      expect(isInsideRevisionWrapper(symbolsIn(p)[0]!, p)).toBe(false);
      expect(embeddedObjectsIn(p, W.drawing)).toHaveLength(1);
      expect(contentSequence(p).join('')).toBe('aaa[sym]bbb');
    }
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.30
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  test('tracked: full blanking that spans a symbol deletes the paragraph mark, since nothing live remains', async () => {
    let doc: Document;

    doc = makeDoc('<w:p><w:r><w:t>lead</w:t></w:r></w:p>' + ISSUE_PARAGRAPH + '<w:p><w:r><w:t>tail</w:t></w:r></w:p>');

    replaceParagraphTextRange(paragraphAt(doc, 1), 0, ISSUE_TEXT.length, '', trackedCtx());

    {
      const p = paragraphAt(doc, 1);
      expect(isInsideRevisionWrapper(symbolsIn(p)[0]!, p)).toBe(true);
      const pPr = getDirectChildrenByName(p, W.pPr)[0]!;
      expect(getDirectChildrenByName(getDirectChildrenByName(pPr, W.rPr)[0]!, 'del')).toHaveLength(1);
      acceptChanges(doc);
      const paragraphs = Array.from(doc.getElementsByTagNameNS(W_NS, W.p));
      expect(paragraphs).toHaveLength(2);
      expect(doc.getElementsByTagNameNS(W_NS, 'sym')).toHaveLength(0);
    }
  });
});

// ── w:sym in the paragraph raw-offset coordinate space (#1046) ──

describe('w:sym symbol characters in the paragraph text (#1046)', () => {
    const CHECKBOX = '<w:sym w:font="Wingdings" w:char="F0A8"/>';
  const CHECKBOX_RUN = `<w:r><w:rPr><w:rFonts w:ascii="Wingdings" w:hAnsi="Wingdings"/></w:rPr>${CHECKBOX}</w:r>`;
  const symbolsIn = (p: Element): Element[] => Array.from(p.getElementsByTagNameNS(W_NS, 'sym'));
  const trackedCtx = () => createRevisionContext({ author: 'Tester', date: '2026-01-01T00:00:00Z' });

  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.30
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  test('getParagraphRuns returns a sym-only run and getParagraphText includes its character', async () => {
    let p!: Element;
    {
      p = firstParagraph(makeDoc(`<w:p><w:r><w:t xml:space="preserve">Alpha </w:t></w:r>${CHECKBOX_RUN}<w:r><w:t xml:space="preserve"> Bravo</w:t></w:r></w:p>`));
    }
    {
      const runs = getParagraphRuns(p);
      expect(runs.map((run) => run.text)).toEqual(['Alpha ', '\uF0A8', ' Bravo']);
      expect(runs[1]!.r.getElementsByTagNameNS(W_NS, 'sym')).toHaveLength(1);
      expect(getParagraphText(p)).toBe('Alpha \uF0A8 Bravo');
    }
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.30
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  test('a symbol counts one character to every per-element length and splits like a tab', async () => {
    let p!: Element;
    {
      p = firstParagraph(makeDoc(`<w:p><w:r><w:t>ab</w:t>${CHECKBOX}<w:t>cd</w:t></w:r></w:p>`));
    }
    {
      const run = p.getElementsByTagNameNS(W_NS, W.r).item(0) as Element;
      expect(getDirectContentElements(run).map((el) => visibleLengthForEl(el))).toEqual([2, 1, 2]);
      expect(getParagraphText(p)).toBe('ab\uF0A8cd');
      const { left, right } = splitRunAtVisibleOffset(run, 3);
      expect(left.getElementsByTagNameNS(W_NS, 'sym')).toHaveLength(1);
      expect(right.getElementsByTagNameNS(W_NS, 'sym')).toHaveLength(0);
      expect(getParagraphRuns(p).map((r) => r.text)).toEqual(['ab\uF0A8', 'cd']);
    }
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.30
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  test('a symbol without a usable character takes one replacement character', async () => {
    let p!: Element;
    p = firstParagraph(makeDoc(
      '<w:p><w:r><w:t>[</w:t><w:sym w:font="Wingdings"/><w:sym w:char="ABC"/>' +
      '<w:sym w:char="D83D"/><w:sym w:char="0009"/><w:t>]</w:t></w:r></w:p>',
    ));
    expect(getParagraphText(p)).toBe('[\uFFFD\uFFFD\uFFFD\uFFFD]');
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.30
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  test('a symbol inside a tracked deletion or a field instruction is not paragraph text', async () => {
    let p!: Element;
    {
      p = firstParagraph(makeDoc(
        '<w:p><w:r><w:t>a</w:t></w:r>' +
        `<w:del w:id="1" w:author="x" w:date="2026-01-01T00:00:00Z">${CHECKBOX_RUN}</w:del>` +
        fldChar('begin') + `<w:r>${CHECKBOX}</w:r>` + instrText(' SYMBOL ') + fldChar('separate') +
        resultText('b') + fldChar('end') + '</w:p>',
      ));
    }
    expect(getParagraphText(p)).toBe('ab');
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.30
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  test('tracked: an edit after a symbol mid-run lands at the right character and leaves the symbol live', async () => {
    let doc!: Document;
    let p!: Element;
    {
      doc = makeDoc(`<w:p><w:r><w:rPr><w:b/></w:rPr><w:t xml:space="preserve">Alpha </w:t>${CHECKBOX}<w:t xml:space="preserve"> Bravo</w:t></w:r></w:p>`);
      p = firstParagraph(doc);
      expect(getParagraphText(p)).toBe('Alpha \uF0A8 Bravo');
    }
    replaceParagraphTextRange(p, 8, 13, 'Charlie', trackedCtx());
    {
      expect(symbolsIn(p)).toHaveLength(1);
      expect(isInsideRevisionWrapper(symbolsIn(p)[0]!, p)).toBe(false);
      const deleted = Array.from(p.getElementsByTagNameNS(W_NS, 'delText')).map((t) => t.textContent).join('');
      expect(deleted).toBe('Bravo');
      expect(getParagraphText(p)).toBe('Alpha \uF0A8 Charlie');
      const rejected = doc.cloneNode(true) as Document;
      rejectChanges(rejected);
      expect(getParagraphText(firstParagraph(rejected))).toBe('Alpha \uF0A8 Bravo');
      acceptChanges(doc);
      expect(getParagraphText(p)).toBe('Alpha \uF0A8 Charlie');
      expect(symbolsIn(p)).toHaveLength(1);
    }
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.30
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  test('tracked: a deletion spanning a mid-run symbol wraps it in w:del and reject-all restores it', async () => {
    let doc!: Document;
    let p!: Element;
    {
      doc = makeDoc(`<w:p><w:r><w:t xml:space="preserve">Alpha </w:t>${CHECKBOX}<w:t xml:space="preserve"> Bravo</w:t></w:r></w:p>`);
      p = firstParagraph(doc);
    }
    replaceParagraphTextRange(p, 5, 8, '', trackedCtx());
    {
      expect(symbolsIn(p)).toHaveLength(1);
      expect(isInsideRevisionWrapper(symbolsIn(p)[0]!, p)).toBe(true);
      expect(getParagraphText(p)).toBe('AlphaBravo');
      const rejected = doc.cloneNode(true) as Document;
      rejectChanges(rejected);
      expect(getParagraphText(firstParagraph(rejected))).toBe('Alpha \uF0A8 Bravo');
      expect(symbolsIn(firstParagraph(rejected))).toHaveLength(1);
      acceptChanges(doc);
      expect(getParagraphText(p)).toBe('AlphaBravo');
      expect(symbolsIn(p)).toHaveLength(0);
    }
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.30
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  test('tracked: replacing one symbol character with another keeps the rest of the paragraph live', async () => {
    let doc!: Document;
    let p!: Element;
    {
      doc = makeDoc(`<w:p><w:r><w:t xml:space="preserve">Yes </w:t></w:r>${CHECKBOX_RUN}</w:p>`);
      p = firstParagraph(doc);
    }
    replaceParagraphTextRange(p, 4, 5, '\uF0FE', trackedCtx());
    {
      expect(isInsideRevisionWrapper(symbolsIn(p)[0]!, p)).toBe(true);
      expect(getParagraphText(p)).toBe('Yes \uF0FE');
      const inserted = Array.from(p.getElementsByTagNameNS(W_NS, 'ins'))
        .flatMap((ins) => Array.from(ins.getElementsByTagNameNS(W_NS, W.r)));
      expect(inserted).toHaveLength(1);
      expect(serialize(inserted[0]!)).toContain('Wingdings');
      const rejected = doc.cloneNode(true) as Document;
      rejectChanges(rejected);
      expect(symbolsIn(firstParagraph(rejected)).map((sym) => sym.getAttribute('w:char'))).toEqual(['F0A8']);
      expect(getParagraphText(firstParagraph(rejected))).toBe('Yes \uF0A8');
    }
  });

  const contentKinds = (p: Element): string[] =>
    Array.from(p.getElementsByTagNameNS(W_NS, W.r)).flatMap((run) => getDirectContentElements(run).map((el) =>
      el.localName === 'sym' ? `sym:${el.getAttribute('w:font')}:${el.getAttribute('w:char') ?? '-'}` : `${el.localName}:${el.textContent ?? ''}`));

  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.30
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  test('a formatting-only rebuild keeps every symbol and every literal character in its own form', async () => {
    let doc!: Document;
    let p!: Element;
    doc = makeDoc(
      '<w:p><w:r><w:t>A</w:t><w:sym w:font="Wingdings" w:char="0041"/>'
      + '<w:t>\uF0A8</w:t><w:sym w:font="Wingdings" w:char="F0A8"/>'
      + '<w:t>\uFFFD</w:t><w:sym w:font="Wingdings"/></w:r></w:p>',
    );
    p = firstParagraph(doc);
    replaceParagraphTextRange(p, 0, 6, [{ text: 'AA\uF0A8\uF0A8\uFFFD\uFFFD', addRunProps: { bold: true } }], trackedCtx());
    {
      const accepted = doc.cloneNode(true) as Document;
      acceptChanges(accepted);
      const ap = firstParagraph(accepted);
      expect(contentKinds(ap)).toEqual([
        't:A', 'sym:Wingdings:0041', 't:\uF0A8', 'sym:Wingdings:F0A8', 't:\uFFFD', 'sym:Wingdings:-',
      ]);
      expect(serialize(ap)).toContain('<w:b w:val="1"/>');
      const rejected = doc.cloneNode(true) as Document;
      rejectChanges(rejected);
      expect(contentKinds(firstParagraph(rejected))).toEqual([
        't:A', 'sym:Wingdings:0041', 't:\uF0A8', 'sym:Wingdings:F0A8', 't:\uFFFD', 'sym:Wingdings:-',
      ]);
    }
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.30
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  test('a symbol in the unchanged prefix or suffix of a text change keeps its w:sym; one in the changed middle becomes text', async () => {
    let suffixCase!: Element;
    let prefixCase!: Element;
    let middleCase!: Element;
    {
      const xml = '<w:p><w:r><w:t>a</w:t><w:sym w:font="Wingdings" w:char="F0A8"/><w:t>b</w:t></w:r></w:p>';
      suffixCase = firstParagraph(makeDoc(xml));
      prefixCase = firstParagraph(makeDoc(xml));
      middleCase = firstParagraph(makeDoc(xml));
    }
    replaceParagraphTextRange(suffixCase, 0, 3, 'X\uF0A8b');
    replaceParagraphTextRange(prefixCase, 0, 3, 'a\uF0A8Y');
    replaceParagraphTextRange(middleCase, 0, 3, 'X\uF0A8Y');
    expect(contentKinds(suffixCase)).toEqual(['t:X', 'sym:Wingdings:F0A8', 't:b']);
    expect(contentKinds(prefixCase)).toEqual(['t:a', 'sym:Wingdings:F0A8', 't:Y']);
    expect(symbolsIn(middleCase)).toHaveLength(0);
    expect(getParagraphText(middleCase)).toBe('X\uF0A8Y');
  });
});

describe('replaceParagraphTextRange — result-less complex field inside a replaced range (#1082)', () => {

  // A complex field with no cached result: begin, instruction, end, no
  // `separate`. XE (index entry) and TC (table-of-contents entry) have this
  // shape; PAGE is the issue's shared-run example.
  const INSTRUCTIONS: Array<{ name: string; instruction: string }> = [
    { name: 'XE index entry', instruction: ' XE "Alpha" ' },
    { name: 'TC entry', instruction: ' TC "Alpha" \\l 1 ' },
    { name: 'PAGE without a result', instruction: ' PAGE ' },
  ];

  const TEXT_RUN = (s: string): string => `<w:r><w:t xml:space="preserve">${s}</w:t></w:r>`;
  /** Each marker in its own run, between two text runs. Visible text: "Alpha  Bravo". */
  const separateRuns = (instruction: string): string =>
    '<w:p>' +
      TEXT_RUN('Alpha ') +
      fldChar('begin') +
      instrText(instruction, { preserve: true }) +
      fldChar('end') +
      TEXT_RUN(' Bravo') +
    '</w:p>';
  /** All three markers inside one run with the text. Visible text: "Alpha  Bravo". */
  const sharedRun = (instruction: string): string =>
    '<w:p><w:r>' +
      '<w:t xml:space="preserve">Alpha </w:t>' +
      '<w:fldChar w:fldCharType="begin"/>' +
      `<w:instrText xml:space="preserve">${instruction}</w:instrText>` +
      '<w:fldChar w:fldCharType="end"/>' +
      '<w:t xml:space="preserve"> Bravo</w:t>' +
    '</w:r></w:p>';
  const LAYOUTS: Array<{ name: string; build: (instruction: string) => string }> = [
    { name: 'each marker in its own run', build: separateRuns },
    { name: 'markers sharing one run with the text', build: sharedRun },
  ];

  /**
   * Paragraph content in document order: live text, field markers as
   * [begin]/[end], instructions as [instr:…]; content inside w:del or w:ins is
   * prefixed with del:/ins:. `w:delInstrText` is reported as a deleted
   * instruction so a dropped instruction cannot hide behind the rename.
   */
  const fieldSequence = (p: Element): string[] => {
    const out: string[] = [];
    const walk = (node: Node, prefix: string): void => {
      for (const child of Array.from(node.childNodes)) {
        if (child.nodeType !== 1) continue;
        const el = child as Element;
        if (isWElement(el, W.pPr) || isWElement(el, W.rPr)) continue;
        if (isWElement(el, 'del')) { walk(el, 'del:'); continue; }
        if (isWElement(el, 'ins')) { walk(el, 'ins:'); continue; }
        if (isWElement(el, W.t) || isWElement(el, 'delText')) { out.push(prefix + (el.textContent ?? '')); continue; }
        if (isWElement(el, W.fldChar)) { out.push(`${prefix}[${el.getAttribute('w:fldCharType')}]`); continue; }
        if (isWElement(el, W.instrText)) { out.push(`${prefix}[instr:${el.textContent ?? ''}]`); continue; }
        if (isWElement(el, 'delInstrText')) { out.push(`${prefix}[delInstr:${el.textContent ?? ''}]`); continue; }
        walk(el, prefix);
      }
    };
    walk(p, '');
    // Merge adjacent plain-text tokens with the same prefix so run
    // fragmentation does not change the sequence.
    const merged: string[] = [];
    for (const token of out) {
      const last = merged[merged.length - 1];
      const isText = (s: string): boolean => !/^(del:|ins:)?\[/u.test(s);
      const prefixOf = (s: string): string => (s.startsWith('del:') ? 'del:' : s.startsWith('ins:') ? 'ins:' : '');
      if (last !== undefined && isText(last) && isText(token) && prefixOf(last) === prefixOf(token)) {
        merged[merged.length - 1] = last + token.slice(prefixOf(token).length);
      } else {
        merged.push(token);
      }
    }
    return merged;
  };
  const fieldElements = (p: Element): Element[] =>
    ['fldChar', 'instrText', 'delInstrText'].flatMap((local) => Array.from(p.getElementsByTagNameNS(W_NS, local)));

  for (const { name: fieldName, instruction } of INSTRUCTIONS) {
    for (const layout of LAYOUTS) {
      // @conformance ECMA-376 edition 5, Part 1 § 17.16.18
      // @conformance ECMA-376 edition 5, Part 1 § 17.16.13
      // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
      test(`tracked (${fieldName}, ${layout.name}): every field marker in the range is inside w:del, and reject-all restores the complete field`, async () => {
        let doc: Document;
        let p: Element;
        let original: string[];

        {
          doc = makeDoc(layout.build(instruction));
          p = firstParagraph(doc);
          expect(getParagraphText(p)).toBe('Alpha  Bravo');
          original = fieldSequence(p);
          expect(original).toEqual(['Alpha ', '[begin]', `[instr:${instruction}]`, '[end]', ' Bravo']);
        }

        replaceParagraphTextRange(p, 4, 8, 'X', trackedCtx());

        {
          const markers = fieldElements(p);
          expect(markers).toHaveLength(3);
          for (const marker of markers) expect(isInsideRevisionWrapper(marker, p)).toBe(true);
          expect(p.getElementsByTagNameNS(W_NS, W.instrText)).toHaveLength(0);
          expect(fieldSequence(p)).toEqual([
            'Alph',
            'del:a ', 'del:[begin]', `del:[delInstr:${instruction}]`, 'del:[end]', 'del: B',
            'ins:X',
            'ravo',
          ]);
        }

        rejectChanges(doc);
        expect(getParagraphText(p)).toBe('Alpha  Bravo');
        expect(fieldSequence(p)).toEqual(original);
        expect(p.getElementsByTagNameNS(W_NS, 'delInstrText')).toHaveLength(0);
      });

      // @conformance ECMA-376 edition 5, Part 1 § 17.16.18
      // @conformance ECMA-376 edition 5, Part 1 § 17.16.13
      // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
      test(`tracked (${fieldName}, ${layout.name}): accept-all yields the target text with the field gone`, async () => {
        let doc: Document;
        let p: Element;

        doc = makeDoc(layout.build(instruction));
        p = firstParagraph(doc);

        replaceParagraphTextRange(p, 4, 8, 'X', trackedCtx());
        acceptChanges(doc);

        expect(getParagraphText(p)).toBe('AlphXravo');
        expect(fieldSequence(p)).toEqual(['AlphXravo']);
        expect(fieldElements(p)).toHaveLength(0);
        expect(p.getElementsByTagNameNS(W_NS, 'del')).toHaveLength(0);
        expect(p.getElementsByTagNameNS(W_NS, 'ins')).toHaveLength(0);
      });

      // @conformance ECMA-376 edition 5, Part 1 § 17.16.18
      // @conformance ECMA-376 edition 5, Part 1 § 17.16.13
      // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
      test(`tracked (${fieldName}, ${layout.name}): a range that ends before the field leaves the field live`, async () => {
        let doc: Document;
        let p: Element;

        doc = makeDoc(layout.build(instruction));
        p = firstParagraph(doc);

        replaceParagraphTextRange(p, 2, 6, 'X', trackedCtx());

        {
          const markers = fieldElements(p);
          expect(markers).toHaveLength(3);
          for (const marker of markers) expect(isInsideRevisionWrapper(marker, p)).toBe(false);
          expect(fieldSequence(p)).toEqual([
            'Al', 'del:pha ', 'ins:X', '[begin]', `[instr:${instruction}]`, '[end]', ' Bravo',
          ]);
        }

        {
          rejectChanges(doc);
          expect(fieldSequence(p)).toEqual(['Alpha ', '[begin]', `[instr:${instruction}]`, '[end]', ' Bravo']);
        }
      });
    }
  }

  // @conformance ECMA-376 edition 5, Part 1 § 17.16.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.16.13
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  test('tracked (each marker in its own run): a range that starts after the field leaves the field live', async () => {
    let p: Element;

    p = firstParagraph(makeDoc(separateRuns(' XE "Alpha" ')));

    replaceParagraphTextRange(p, 6, 8, 'X', trackedCtx());

    {
      for (const marker of fieldElements(p)) expect(isInsideRevisionWrapper(marker, p)).toBe(false);
      expect(fieldSequence(p)).toEqual([
        'Alpha ', '[begin]', '[instr: XE "Alpha" ]', '[end]', 'del: B', 'ins:X', 'ravo',
      ]);
    }
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.16.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.16.13
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  test('untracked: the clean replace removes the field with the range (the accept-all outcome)', async () => {
    let p: Element;

    p = firstParagraph(makeDoc(separateRuns(' XE "Alpha" ')));

    replaceParagraphTextRange(p, 4, 8, 'X');

    expect(getParagraphText(p)).toBe('AlphXravo');
    expect(fieldElements(p)).toHaveLength(0);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.16.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.16.13
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  test('reject-all renames a restored w:delInstrText back to w:instrText, keeping xml:space', async () => {
    let doc: Document;
    let p: Element;

    doc = makeDoc(
      '<w:p>' +
        TEXT_RUN('Alpha ') +
        '<w:del w:id="1" w:author="Reviewer" w:date="2026-01-01T00:00:00Z">' +
          fldChar('begin') +
          '<w:r><w:delInstrText xml:space="preserve"> XE "Alpha" </w:delInstrText></w:r>' +
          fldChar('end') +
        '</w:del>' +
        TEXT_RUN('Bravo') +
      '</w:p>',
    );
    p = firstParagraph(doc);

    rejectChanges(doc);

    {
      expect(fieldSequence(p)).toEqual(['Alpha ', '[begin]', '[instr: XE "Alpha" ]', '[end]', 'Bravo']);
      const instr = p.getElementsByTagNameNS(W_NS, W.instrText).item(0)!;
      expect(instr.getAttributeNS('http://www.w3.org/XML/1998/namespace', 'space')).toBe('preserve');
      expect(p.getElementsByTagNameNS(W_NS, 'delInstrText')).toHaveLength(0);
    }
  });
});

describe('replaceParagraphTextRange — note reference alone in a styled run inside a replaced range (#1094)', () => {

  const TEXT_RUN = (s: string): string => `<w:r><w:t xml:space="preserve">${s}</w:t></w:r>`;
  /** The shape Word writes: the reference mark alone in a run styled FootnoteReference / EndnoteReference. */
  const styledNoteRun = (local: string, style: string): string =>
    `<w:r><w:rPr><w:rStyle w:val="${style}"/></w:rPr><w:${local} w:id="1"/></w:r>`;
  /** "Alpha", the note reference, " Bravo". Visible text: "Alpha Bravo" (the reference contributes nothing). */
  const issueParagraph = (local: string, style: string): string =>
    `<w:p>${TEXT_RUN('Alpha')}${styledNoteRun(local, style)}${TEXT_RUN(' Bravo')}</w:p>`;

  const NOTES: Array<{ local: string; style: string }> = [
    { local: W.footnoteReference, style: 'FootnoteReference' },
    { local: W.endnoteReference, style: 'EndnoteReference' },
  ];

  /**
   * Paragraph content in document order: text, the reference as [ref], each
   * prefixed with del:/ins: inside a revision wrapper. Adjacent plain-text
   * tokens with the same prefix are merged so run fragmentation from the
   * edit does not change the sequence.
   */
  const noteSequence = (p: Element, local: string): string[] => {
    const out: string[] = [];
    const walk = (node: Node, prefix: string): void => {
      for (const child of Array.from(node.childNodes)) {
        if (child.nodeType !== 1) continue;
        const el = child as Element;
        if (isWElement(el, W.pPr) || isWElement(el, W.rPr)) continue;
        if (isWElement(el, 'del')) { walk(el, 'del:'); continue; }
        if (isWElement(el, 'ins')) { walk(el, 'ins:'); continue; }
        if (isWElement(el, W.t) || isWElement(el, 'delText')) { out.push(prefix + (el.textContent ?? '')); continue; }
        if (isWElement(el, local)) { out.push(`${prefix}[ref]`); continue; }
        walk(el, prefix);
      }
    };
    walk(p, '');
    const merged: string[] = [];
    for (const token of out) {
      const last = merged[merged.length - 1];
      const isText = (s: string): boolean => !s.endsWith('[ref]');
      const prefixOf = (s: string): string => (s.startsWith('del:') ? 'del:' : s.startsWith('ins:') ? 'ins:' : '');
      if (last !== undefined && isText(last) && isText(token) && prefixOf(last) === prefixOf(token)) {
        merged[merged.length -1] = last + token.slice(prefixOf(token).length);
      } else {
        merged.push(token);
      }
    }
    return merged;
  };
  const references = (p: Element, local: string): Element[] => Array.from(p.getElementsByTagNameNS(W_NS, local));
  const styledRunOf = (ref: Element): Element | null => {
    const run = ref.parentNode as Element | null;
    if (!run || !isWElement(run, W.r)) return null;
    const rPr = getDirectChildrenByName(run, W.rPr)[0];
    return rPr && getDirectChildrenByName(rPr, 'rStyle').length === 1 ? run : null;
  };

  for (const { local, style } of NOTES) {
    // @conformance ECMA-376 edition 5, Part 1 § 17.11.14
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
    test(`tracked (w:${local}): a range covering the reference deletes it inside the same w:del as the text, and reject-all equals the original`, async () => {
      let doc: Document;
      let p: Element;

      doc = makeDoc(issueParagraph(local, style));
      p = firstParagraph(doc);
      expect(getParagraphText(p)).toBe('Alpha Bravo');
      expect(noteSequence(p, local)).toEqual(['Alpha', '[ref]', ' Bravo']);

      replaceParagraphTextRange(p, 0, 11, 'Charlie', trackedCtx());

      {
        const refs = references(p, local);
        expect(refs).toHaveLength(1);
        expect(isInsideRevisionWrapper(refs[0]!, p)).toBe(true);
        expect(styledRunOf(refs[0]!)).not.toBeNull();
        expect(noteSequence(p, local)).toEqual(['del:Alpha', 'del:[ref]', 'del: Bravo', 'ins:Charlie']);
        expect(p.getElementsByTagNameNS(W_NS, 'del')).toHaveLength(1);
      }

      {
        rejectChanges(doc);
        expect(getParagraphText(p)).toBe('Alpha Bravo');
        expect(noteSequence(p, local)).toEqual(['Alpha', '[ref]', ' Bravo']);
        const refs = references(p, local);
        expect(refs).toHaveLength(1);
        expect(refs[0]!.getAttribute('w:id')).toBe('1');
        expect(styledRunOf(refs[0]!)).not.toBeNull();
      }
    });

    // @conformance ECMA-376 edition 5, Part 1 § 17.11.14
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
    test(`tracked (w:${local}): accept-all yields the target text with the reference gone`, async () => {
      let doc: Document;
      let p: Element;

      doc = makeDoc(issueParagraph(local, style));
      p = firstParagraph(doc);

      replaceParagraphTextRange(p, 0, 11, 'Charlie', trackedCtx());
      acceptChanges(doc);

      expect(getParagraphText(p)).toBe('Charlie');
      expect(references(p, local)).toHaveLength(0);
      expect(p.getElementsByTagNameNS(W_NS, 'del')).toHaveLength(0);
      expect(p.getElementsByTagNameNS(W_NS, 'ins')).toHaveLength(0);
    });

    // @conformance ECMA-376 edition 5, Part 1 § 17.11.14
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
    test(`tracked (w:${local}): a range that only partly covers the text around the reference still tracks it`, async () => {
      let doc: Document;
      let p: Element;

      doc = makeDoc(issueParagraph(local, style));
      p = firstParagraph(doc);

      replaceParagraphTextRange(p, 3, 8, 'X', trackedCtx());

      {
        const refs = references(p, local);
        expect(refs).toHaveLength(1);
        expect(isInsideRevisionWrapper(refs[0]!, p)).toBe(true);
        expect(noteSequence(p, local)).toEqual(['Alp', 'del:ha', 'del:[ref]', 'del: Br', 'ins:X', 'avo']);
      }

      rejectChanges(doc);
      expect(noteSequence(p, local)).toEqual(['Alpha', '[ref]', ' Bravo']);
    });

    // @conformance ECMA-376 edition 5, Part 1 § 17.11.14
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
    test(`tracked (w:${local}): a range that stops short of the reference leaves it live`, async () => {
      let p: Element;

      p = firstParagraph(makeDoc(issueParagraph(local, style)));

      replaceParagraphTextRange(p, 6, 11, 'Delta', trackedCtx());

      {
        const refs = references(p, local);
        expect(refs).toHaveLength(1);
        expect(isInsideRevisionWrapper(refs[0]!, p)).toBe(false);
        expect(noteSequence(p, local)).toEqual(['Alpha', '[ref]', ' ', 'del:Bravo', 'ins:Delta']);
      }
    });
  }

  // @conformance ECMA-376 edition 5, Part 1 § 17.11.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  test('tracked: the unstyled reference run (the control that already passed) is tracked the same way', async () => {
    let doc: Document;
    let p: Element;

    {
      doc = makeDoc(`<w:p>${TEXT_RUN('Alpha')}<w:r><w:footnoteReference w:id="1"/></w:r>${TEXT_RUN(' Bravo')}</w:p>`);
      p = firstParagraph(doc);
    }

    replaceParagraphTextRange(p, 0, 11, 'Charlie', trackedCtx());

    expect(noteSequence(p, W.footnoteReference)).toEqual(['del:Alpha', 'del:[ref]', 'del: Bravo', 'ins:Charlie']);
    rejectChanges(doc);
    expect(noteSequence(p, W.footnoteReference)).toEqual(['Alpha', '[ref]', ' Bravo']);
  });
});

describe('replaceParagraphTextRange — zero-length content at a range boundary stays outside the range (#1096)', () => {

  const TEXT_RUN = (s: string): string => `<w:r><w:t xml:space="preserve">${s}</w:t></w:r>`;
  const XE = ' XE "B" ';
  /** A result-less XE field: begin, instruction, end, no separate — as inline run content. */
  const XE_MARKERS =
    '<w:fldChar w:fldCharType="begin"/>' +
    `<w:instrText xml:space="preserve">${XE}</w:instrText>` +
    '<w:fldChar w:fldCharType="end"/>';
  const XE_TOKENS = ['[begin]', `[instr:${XE}]`, '[end]'];
  const DEL_XE_TOKENS = ['del:[begin]', `del:[delInstr:${XE}]`, 'del:[end]'];

  /** The issue's paragraph: "Alpha ", then one run holding the field and "Bravo Charlie". Visible text: "Alpha Bravo Charlie". */
  const FIELD_LEADS_RUN = `<w:p>${TEXT_RUN('Alpha ')}<w:r>${XE_MARKERS}<w:t>Bravo Charlie</w:t></w:r></w:p>`;
  /** The field-plus-text run is the first run of the paragraph. */
  const FIELD_LEADS_PARAGRAPH = `<w:p><w:r>${XE_MARKERS}<w:t>Bravo Charlie</w:t></w:r></w:p>`;
  /** Mirror: the field follows the text in the same run, more text after. Visible text: "Alpha Bravo Charlie". */
  const FIELD_TRAILS_RUN = `<w:p><w:r><w:t xml:space="preserve">Alpha Bravo</w:t>${XE_MARKERS}</w:r>${TEXT_RUN(' Charlie')}</w:p>`;
  /** Mirror at the paragraph end: the field-plus-text run is the last run. */
  const FIELD_TRAILS_PARAGRAPH = `<w:p>${TEXT_RUN('Alpha ')}<w:r><w:t>Bravo</w:t>${XE_MARKERS}</w:r></w:p>`;

  const sequence = (p: Element): string[] => {
    const out: string[] = [];
    const walk = (node: Node, prefix: string): void => {
      for (const child of Array.from(node.childNodes)) {
        if (child.nodeType !== 1) continue;
        const el = child as Element;
        if (isWElement(el, W.pPr) || isWElement(el, W.rPr)) continue;
        if (isWElement(el, 'del')) { walk(el, 'del:'); continue; }
        if (isWElement(el, 'ins')) { walk(el, 'ins:'); continue; }
        if (isWElement(el, W.t) || isWElement(el, 'delText')) { out.push(prefix + (el.textContent ?? '')); continue; }
        if (isWElement(el, W.fldChar)) { out.push(`${prefix}[${el.getAttribute('w:fldCharType')}]`); continue; }
        if (isWElement(el, W.instrText)) { out.push(`${prefix}[instr:${el.textContent ?? ''}]`); continue; }
        if (isWElement(el, 'delInstrText')) { out.push(`${prefix}[delInstr:${el.textContent ?? ''}]`); continue; }
        if (isWElement(el, W.footnoteReference)) { out.push(`${prefix}[ref]`); continue; }
        walk(el, prefix);
      }
    };
    walk(p, '');
    const merged: string[] = [];
    for (const token of out) {
      const last = merged[merged.length - 1];
      const isText = (s: string): boolean => !/^(del:|ins:)?\[/u.test(s);
      const prefixOf = (s: string): string => (s.startsWith('del:') ? 'del:' : s.startsWith('ins:') ? 'ins:' : '');
      if (last !== undefined && isText(last) && isText(token) && prefixOf(last) === prefixOf(token)) {
        merged[merged.length - 1] = last + token.slice(prefixOf(token).length);
      } else {
        merged.push(token);
      }
    }
    return merged;
  };
  const fieldElements = (p: Element): Element[] =>
    ['fldChar', 'instrText', 'delInstrText'].flatMap((local) => Array.from(p.getElementsByTagNameNS(W_NS, local)));
  const expectFieldLive = (p: Element): void => {
    const markers = fieldElements(p);
    expect(markers.map((m) => m.localName)).toEqual(['fldChar', 'fldChar', 'instrText']);
    for (const marker of markers) expect(isInsideRevisionWrapper(marker, p)).toBe(false);
  };

  const CASES: Array<{
    name: string;
    paragraph: string;
    start: number;
    end: number;
    original: string[];
    tracked: string[];
    clean: string[];
  }> = [
    {
      name: 'the field leads the run (the issue\'s paragraph)',
      paragraph: FIELD_LEADS_RUN,
      start: 6, end: 11, // "Bravo"
      original: ['Alpha ', ...XE_TOKENS, 'Bravo Charlie'],
      tracked: ['Alpha ', ...XE_TOKENS, 'del:Bravo', 'ins:Delta', ' Charlie'],
      clean: ['Alpha ', ...XE_TOKENS, 'Delta Charlie'],
    },
    {
      name: 'the field leads the first run of the paragraph',
      paragraph: FIELD_LEADS_PARAGRAPH,
      start: 0, end: 5, // "Bravo"
      original: [...XE_TOKENS, 'Bravo Charlie'],
      tracked: [...XE_TOKENS, 'del:Bravo', 'ins:Delta', ' Charlie'],
      clean: [...XE_TOKENS, 'Delta Charlie'],
    },
    {
      name: 'the field trails the run (mirror case)',
      paragraph: FIELD_TRAILS_RUN,
      start: 6, end: 11, // "Bravo"
      original: ['Alpha Bravo', ...XE_TOKENS, ' Charlie'],
      tracked: ['Alpha ', 'del:Bravo', 'ins:Delta', ...XE_TOKENS, ' Charlie'],
      clean: ['Alpha Delta', ...XE_TOKENS, ' Charlie'],
    },
    {
      name: 'the field trails the last run of the paragraph (mirror case)',
      paragraph: FIELD_TRAILS_PARAGRAPH,
      start: 6, end: 11, // "Bravo"
      original: ['Alpha Bravo', ...XE_TOKENS],
      tracked: ['Alpha ', 'del:Bravo', 'ins:Delta', ...XE_TOKENS],
      clean: ['Alpha Delta', ...XE_TOKENS],
    },
  ];

  for (const c of CASES) {
    // @conformance ECMA-376 edition 5, Part 1 § 17.16.18
    // @conformance ECMA-376 edition 5, Part 1 § 17.16.13
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
    test(`tracked, ${c.name}: the field stays live and in place; only the matched text is replaced`, async () => {
      let doc: Document;
      let p: Element;

      doc = makeDoc(c.paragraph);
      p = firstParagraph(doc);
      expect(sequence(p)).toEqual(c.original);

      replaceParagraphTextRange(p, c.start, c.end, 'Delta', trackedCtx());

      expectFieldLive(p);
      expect(sequence(p)).toEqual(c.tracked);

      {
        const accepted = makeDoc(c.paragraph);
        const acceptedP = firstParagraph(accepted);
        replaceParagraphTextRange(acceptedP, c.start, c.end, 'Delta', trackedCtx());
        acceptChanges(accepted);
        expect(sequence(acceptedP)).toEqual(c.clean);
        expectFieldLive(acceptedP);

        rejectChanges(doc);
        expect(sequence(p)).toEqual(c.original);
        expectFieldLive(p);
      }
    });

    // @conformance ECMA-376 edition 5, Part 1 § 17.16.18
    // @conformance ECMA-376 edition 5, Part 1 § 17.16.13
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
    test(`untracked, ${c.name}: the field stays live and in place; only the matched text is replaced`, async () => {
      let p: Element;

      p = firstParagraph(makeDoc(c.paragraph));

      replaceParagraphTextRange(p, c.start, c.end, 'Delta');

      expectFieldLive(p);
      expect(sequence(p)).toEqual(c.clean);
    });
  }

  // @conformance ECMA-376 edition 5, Part 1 § 17.16.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.16.13
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  test('tracked: a range that genuinely spans the field still deletes it, as in #1082', async () => {
    let doc: Document;
    let p: Element;

    doc = makeDoc(FIELD_LEADS_RUN);
    p = firstParagraph(doc);

    replaceParagraphTextRange(p, 4, 11, 'a Delta', trackedCtx());

    {
      const markers = fieldElements(p);
      expect(markers).toHaveLength(3);
      for (const marker of markers) expect(isInsideRevisionWrapper(marker, p)).toBe(true);
      expect(sequence(p)).toEqual(['Alph', 'del:a ', ...DEL_XE_TOKENS, 'del:Bravo', 'ins:a Delta', ' Charlie']);
      rejectChanges(doc);
      expect(sequence(p)).toEqual(['Alpha ', ...XE_TOKENS, 'Bravo Charlie']);
    }
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.16.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.16.13
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  test('tracked: a note reference that leads the run of the matched text stays live (#1094 shape at a #1096 boundary)', async () => {
    let doc: Document;
    let p: Element;
    const paragraph = `<w:p>${TEXT_RUN('Alpha')}<w:r><w:footnoteReference w:id="1"/><w:t xml:space="preserve"> Bravo</w:t></w:r></w:p>`;

    doc = makeDoc(paragraph);
    p = firstParagraph(doc);
    expect(sequence(p)).toEqual(['Alpha', '[ref]', ' Bravo']);

    replaceParagraphTextRange(p, 6, 11, 'Delta', trackedCtx());

    {
      const ref = p.getElementsByTagNameNS(W_NS, W.footnoteReference).item(0)!;
      expect(isInsideRevisionWrapper(ref, p)).toBe(false);
      expect(sequence(p)).toEqual(['Alpha', '[ref]', ' ', 'del:Bravo', 'ins:Delta']);
      rejectChanges(doc);
      expect(sequence(p)).toEqual(['Alpha', '[ref]', ' Bravo']);
    }
  });
});

describe('replaceParagraphTextRange — zero-length markers inside a replaced range stay in place (#1083)', () => {

  // xml:space="preserve" only where the text has edge whitespace, as Word
  // writes it, so the run merge in the reject-all comparison is a no-op on it.
  const TEXT_RUN = (s: string): string =>
    `<w:r><w:t${/^\s|\s$/u.test(s) ? ' xml:space="preserve"' : ''}>${s}</w:t></w:r>`;
  const CRS = '<w:commentRangeStart w:id="0"/>';
  const CRE = '<w:commentRangeEnd w:id="0"/>';
  const REF_RUN = '<w:r><w:commentReference w:id="0"/></w:r>';

  // Every case replaces a range that spans the markers with "X"; the target
  // text is always "AlphXravo".
  const CASES: Array<{ name: string; paragraph: string; start: number; end: number }> = [
    {
      name: 'comment range "Alpha", its reference run inside the range (the issue\'s case 1)',
      paragraph: `<w:p>${CRS}${TEXT_RUN('Alpha')}${CRE}${REF_RUN}${TEXT_RUN(' Bravo')}</w:p>`,
      start: 4, end: 7, // "a B"
    },
    {
      name: 'empty comment range just before the reference, all inside the range',
      paragraph: `<w:p>${TEXT_RUN('Alpha ')}${CRS}${CRE}${REF_RUN}${TEXT_RUN(' Bravo')}</w:p>`,
      start: 4, end: 8, // "a  B"
    },
    {
      name: 'comment reference sharing a run with the following text (the merged-on-open shape)',
      paragraph: `<w:p>${CRS}${TEXT_RUN('Alpha')}${CRE}` +
        '<w:r><w:commentReference w:id="0"/><w:t xml:space="preserve"> Bravo</w:t></w:r></w:p>',
      start: 4, end: 7, // "a B"
    },
    {
      name: 'result-less w:fldSimple (the issue\'s case 2)',
      paragraph: `<w:p>${TEXT_RUN('Alpha ')}<w:fldSimple w:instr=" PAGE "/>${TEXT_RUN(' Bravo')}</w:p>`,
      start: 4, end: 8, // "a  B"
    },
    {
      name: 'bookmark pair inside the range',
      paragraph: `<w:p>${TEXT_RUN('Alpha ')}<w:bookmarkStart w:id="7" w:name="mark"/><w:bookmarkEnd w:id="7"/>${TEXT_RUN(' Bravo')}</w:p>`,
      start: 4, end: 8, // "a  B"
    },
  ];

  const serializer = new XMLSerializer();
  /** Paragraph XML after merging format-identical adjacent runs, so run fragmentation from the edit does not count. */
  const normalizedParagraphXml = (doc: Document): string => {
    mergeRuns(doc);
    return serializer.serializeToString(firstParagraph(doc));
  };
  const LIVE_MARKER_LOCALS = ['commentRangeStart', 'commentRangeEnd', 'commentReference', 'fldSimple', 'bookmarkStart', 'bookmarkEnd'];
  const markers = (p: Element): Element[] =>
    Array.from(p.getElementsByTagNameNS(W_NS, '*')).filter((el) => LIVE_MARKER_LOCALS.includes(el.localName ?? ''));
  const liveIds = (p: Element, local: string): string[] =>
    Array.from(p.getElementsByTagNameNS(W_NS, local))
      .filter((el) => !isInsideRevisionWrapper(el, p))
      .map((el) => el.getAttribute('w:id') ?? '');

  for (const c of CASES) {
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.4.4
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.4.3
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.4.5
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
    test(`tracked (${c.name}): the markers stay live in place, and reject-all equals the original paragraph XML`, async () => {
      let doc: Document;
      let p: Element;
      let originalXml: string;
      let originalMarkers: string[];

      originalXml = normalizedParagraphXml(makeDoc(c.paragraph));
      doc = makeDoc(c.paragraph);
      p = firstParagraph(doc);
      originalMarkers = markers(p).map((el) => el.localName ?? '');
      expect(originalMarkers.length).toBeGreaterThan(0);

      replaceParagraphTextRange(p, c.start, c.end, 'X', trackedCtx());

      {
        expect(markers(p).map((el) => el.localName ?? '')).toEqual(originalMarkers);
        for (const marker of markers(p)) expect(isInsideRevisionWrapper(marker, p)).toBe(false);
      }

      rejectChanges(doc);
      expect(normalizedParagraphXml(doc)).toBe(originalXml);
    });

    // @conformance ECMA-376 edition 5, Part 1 § 17.13.4.4
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.4.3
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.4.5
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
    test(`tracked (${c.name}): accept-all gives the target text and leaves no comment range without its reference`, async () => {
      let doc: Document;
      let p: Element;
      let cleanXml: string;

      {
        const cleanDoc = makeDoc(c.paragraph);
        replaceParagraphTextRange(firstParagraph(cleanDoc), c.start, c.end, 'X');
        cleanXml = normalizedParagraphXml(cleanDoc);
        doc = makeDoc(c.paragraph);
        p = firstParagraph(doc);
      }

      replaceParagraphTextRange(p, c.start, c.end, 'X', trackedCtx());
      acceptChanges(doc);

      expect(getParagraphText(p)).toBe('AlphXravo');
      expect(p.getElementsByTagNameNS(W_NS, 'del')).toHaveLength(0);
      expect(p.getElementsByTagNameNS(W_NS, 'ins')).toHaveLength(0);

      {
        const refs = new Set(liveIds(p, 'commentReference'));
        for (const id of [...liveIds(p, 'commentRangeStart'), ...liveIds(p, 'commentRangeEnd')]) {
          expect(refs.has(id)).toBe(true);
        }
      }

      expect(normalizedParagraphXml(doc)).toBe(cleanXml);
    });
  }

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.4.4
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.4.3
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.4.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  test('tracked: the comment range keeps anchoring the surviving text after accept-all', async () => {
    let doc: Document;
    let p: Element;

    {
      doc = makeDoc(`<w:p>${CRS}${TEXT_RUN('Alpha')}${CRE}${REF_RUN}${TEXT_RUN(' Bravo')}</w:p>`);
      p = firstParagraph(doc);
    }

    replaceParagraphTextRange(p, 4, 7, 'X', trackedCtx());
    acceptChanges(doc);

    {
      const sequence: string[] = [];
      for (const child of Array.from(p.getElementsByTagNameNS(W_NS, '*'))) {
        if (isWElement(child, W.t)) sequence.push(child.textContent ?? '');
        else if (LIVE_MARKER_LOCALS.includes(child.localName ?? '')) sequence.push(`⟨${child.localName}⟩`);
      }
      expect(sequence.join('')).toBe('⟨commentRangeStart⟩Alph⟨commentRangeEnd⟩⟨commentReference⟩Xravo');
    }
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.4.4
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.4.3
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.4.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  test('untracked: a comment reference inside the range is kept, not dropped', async () => {
    let p: Element;

    {
      p = firstParagraph(makeDoc(`<w:p>${TEXT_RUN('Alpha ')}${CRS}${CRE}${REF_RUN}${TEXT_RUN(' Bravo')}</w:p>`));
    }

    replaceParagraphTextRange(p, 4, 8, 'X');

    expect(getParagraphText(p)).toBe('AlphXravo');
    expect(liveIds(p, 'commentReference')).toEqual(['0']);
    expect(liveIds(p, 'commentRangeStart')).toEqual(['0']);
    expect(liveIds(p, 'commentRangeEnd')).toEqual(['0']);
  });
});

describe('replaceParagraphTextRange — blanking a paragraph that carries a bookmark or a comment range (#1098)', () => {

  const INTRO = '<w:p><w:r><w:t>Intro paragraph.</w:t></w:r></w:p>';
  const CLOSING = '<w:p><w:r><w:t>Closing paragraph.</w:t></w:r></w:p>';
  const TARGET_TEXT = 'Alpha Bravo';
  const MARKER_LOCALS = ['bookmarkStart', 'bookmarkEnd', 'commentRangeStart', 'commentRangeEnd', 'commentReference'];

  const CASES: Array<{ name: string; target: string; markers: string[] }> = [
    {
      name: 'a bookmark spanning the whole text (the issue\'s reproduction 1)',
      target: `<w:p><w:bookmarkStart w:id="5" w:name="Sec1"/><w:r><w:t>${TARGET_TEXT}</w:t></w:r><w:bookmarkEnd w:id="5"/></w:p>`,
      markers: ['bookmarkStart', 'bookmarkEnd'],
    },
    {
      name: 'a comment range spanning the whole text, reference run last (the issue\'s reproduction 2)',
      target: `<w:p><w:commentRangeStart w:id="0"/><w:r><w:t>${TARGET_TEXT}</w:t></w:r><w:commentRangeEnd w:id="0"/><w:r><w:commentReference w:id="0"/></w:r></w:p>`,
      markers: ['commentRangeStart', 'commentRangeEnd', 'commentReference'],
    },
  ];

  const serializer = new XMLSerializer();
  /** Body XML after merging format-identical adjacent runs, so run fragmentation from the edit does not count. */
  const normalizedBodyXml = (doc: Document): string => {
    mergeRuns(doc);
    return serializer.serializeToString(doc.getElementsByTagNameNS(W_NS, 'body')[0]!);
  };
  const paragraphs = (doc: Document): Element[] => Array.from(doc.getElementsByTagNameNS(W_NS, W.p));
  /** Live marker tags in the body, in document order, with the paragraph index each sits in. */
  const liveMarkers = (doc: Document): string[] =>
    paragraphs(doc).flatMap((p, index) =>
      Array.from(p.getElementsByTagNameNS(W_NS, '*'))
        .filter((el) => MARKER_LOCALS.includes(el.localName ?? '') && !isInsideRevisionWrapper(el, p))
        .map((el) => `p${index}:${el.localName}`));
  const paragraphMarkDeleted = (p: Element): boolean => {
    const pPr = getDirectChildrenByName(p, W.pPr)[0];
    const rPr = pPr ? getDirectChildrenByName(pPr, W.rPr)[0] : undefined;
    return rPr ? getDirectChildrenByName(rPr, 'del').length > 0 : false;
  };
  const blankMiddle = (doc: Document, tracked: boolean): void => {
    replaceParagraphTextRange(paragraphAt(doc, 1), 0, TARGET_TEXT.length, '', tracked ? trackedCtx() : undefined);
  };

  for (const c of CASES) {
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.6.2
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.6.1
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.4.4
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.4.3
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.4.5
    test(`tracked and clean agree that the paragraph survives (${c.name})`, async () => {
      let trackedDoc: Document;
      let cleanDoc: Document;

      {
        trackedDoc = makeDoc(INTRO + c.target + CLOSING);
        cleanDoc = makeDoc(INTRO + c.target + CLOSING);
        expect(liveMarkers(trackedDoc)).toEqual(c.markers.map((m) => `p1:${m}`));
      }

      blankMiddle(trackedDoc, true);
      blankMiddle(cleanDoc, false);

      {
        expect(paragraphs(cleanDoc)).toHaveLength(3);
        expect(getParagraphText(paragraphAt(cleanDoc, 1))).toBe('');
        expect(liveMarkers(cleanDoc)).toEqual(c.markers.map((m) => `p1:${m}`));
      }

      {
        const middle = paragraphAt(trackedDoc, 1);
        expect(paragraphs(trackedDoc)).toHaveLength(3);
        expect(Array.from(middle.getElementsByTagNameNS(W_NS, 'delText')).map((t) => t.textContent).join('')).toBe(TARGET_TEXT);
        expect(paragraphMarkDeleted(middle)).toBe(false);
        expect(liveMarkers(trackedDoc)).toEqual(c.markers.map((m) => `p1:${m}`));
      }
    });

    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.6.2
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.6.1
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.4.4
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.4.3
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.4.5
    test(`accept-all of the tracked edit equals the untracked edit, markers included (${c.name})`, async () => {
      let trackedDoc: Document;
      let cleanXml: string;

      {
        const cleanDoc = makeDoc(INTRO + c.target + CLOSING);
        blankMiddle(cleanDoc, false);
        cleanXml = normalizedBodyXml(cleanDoc);
        trackedDoc = makeDoc(INTRO + c.target + CLOSING);
      }

      blankMiddle(trackedDoc, true);
      acceptChanges(trackedDoc);

      {
        expect(liveMarkers(trackedDoc)).toEqual(c.markers.map((m) => `p1:${m}`));
        expect(paragraphs(trackedDoc).map((p) => getParagraphText(p))).toEqual(['Intro paragraph.', '', 'Closing paragraph.']);
      }

      expect(normalizedBodyXml(trackedDoc)).toBe(cleanXml);
    });

    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.6.2
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.6.1
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.4.4
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.4.3
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.4.5
    test(`reject-all of the tracked edit equals the original (${c.name})`, async () => {
      let doc: Document;
      let originalXml: string;

      originalXml = normalizedBodyXml(makeDoc(INTRO + c.target + CLOSING));
      doc = makeDoc(INTRO + c.target + CLOSING);

      blankMiddle(doc, true);
      rejectChanges(doc);

      {
        expect(normalizedBodyXml(doc)).toBe(originalXml);
        expect(liveMarkers(doc)).toEqual(c.markers.map((m) => `p1:${m}`));
      }
    });
  }

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.6.2
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.6.1
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.4.4
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.4.3
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.4.5
  test('control: a paragraph with no markers still has its mark deleted, and accept-all merges it away as the untracked edit does', async () => {
    let trackedDoc: Document;
    let cleanDoc: Document;
    const PLAIN = `<w:p><w:r><w:t>${TARGET_TEXT}</w:t></w:r></w:p>`;

    trackedDoc = makeDoc(INTRO + PLAIN + CLOSING);
    cleanDoc = makeDoc(INTRO + PLAIN + CLOSING);

    blankMiddle(trackedDoc, true);
    blankMiddle(cleanDoc, false);

    expect(paragraphs(trackedDoc)).toHaveLength(3);
    expect(paragraphMarkDeleted(paragraphAt(trackedDoc, 1))).toBe(true);

    acceptChanges(trackedDoc);
    expect(paragraphs(cleanDoc).map((p) => getParagraphText(p))).toEqual(['Intro paragraph.', 'Closing paragraph.']);
    expect(normalizedBodyXml(trackedDoc)).toBe(normalizedBodyXml(cleanDoc));
  });
});

describe('replaceParagraphTextRange — blanking a paragraph that holds a deletion (#2140)', () => {
  const before = '<w:p><w:r><w:t>BEFORE</w:t></w:r></w:p>';
  const context = () => createRevisionContext({ author: 'Editor', date: '2026-01-01T00:00:00Z', idState: createRevisionIdState(20) });
  const acceptedTexts = (doc: Document) => {
    acceptChanges(doc);
    return Array.from(doc.getElementsByTagNameNS(W_NS, W.p)).map((p) => getParagraphText(p));
  };

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test.each([true, false])('a deletion that was pending before the edit keeps the paragraph, tracked %s', (tracked) => {
    const doc = makeDoc(`${before}<w:p><w:r><w:t>GONE</w:t></w:r><w:del w:id="5" w:author="Editor" w:date="2025-01-01T00:00:00Z"><w:r><w:delText>earlier</w:delText></w:r></w:del></w:p>`);
    replaceParagraphTextRange(paragraphAt(doc, 1), 0, 4, '', tracked ? context() : undefined);
    expect(acceptedTexts(doc)).toEqual(['BEFORE', '']);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test('deletions of the same edit do not keep it', () => {
    const doc = makeDoc(`${before}<w:p><w:r><w:t>GONE</w:t></w:r></w:p>`);
    const ctx = context();
    replaceParagraphTextRange(paragraphAt(doc, 1), 0, 2, '', ctx);
    replaceParagraphTextRange(paragraphAt(doc, 1), 0, 2, '', ctx);
    expect(acceptedTexts(doc)).toEqual(['BEFORE']);
  });
});

describe('formatTrackedInsertionTextRange (#1225)', () => {
    const REVIEWER = 'w:author="Reviewer" w:date="2026-01-01T00:00:00Z"';
  const ctx = () => createRevisionContext({ author: 'AI', date: '2026-02-01T00:00:00Z', idState: createRevisionIdState(500) });
  const bodyXml = (p: Element) => new XMLSerializer().serializeToString(p);

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
  test('bolds part of an inserted run in place with an rPrChange and no new content revision', async () => {
    let p: Element;
    let applied = false;
    {
      p = firstParagraph(makeDoc(`<w:p><w:ins w:id="1" ${REVIEWER}><w:r><w:t>Alpha Beta</w:t></w:r></w:ins></w:p>`));
    }
    applied = formatTrackedInsertionTextRange(p, 0, 10, [{ length: 5, addRunProps: { bold: true } }, { length: 5 }], ctx());
    {
      expect(applied).toBe(true);
      expect(getParagraphText(p)).toBe('Alpha Beta');
      const xml = bodyXml(p);
      expect(xml.match(/<w:ins /g)).toHaveLength(1);
      expect(xml).not.toContain('<w:del');
      expect(xml).toContain('<w:ins w:id="1" w:author="Reviewer" w:date="2026-01-01T00:00:00Z"><w:r><w:rPr><w:b');
      expect(xml.match(/<w:rPrChange /g)).toHaveLength(1);
      expect(xml).toContain('<w:t xml:space="preserve"> Beta</w:t>');
      rejectChanges(p.ownerDocument!, { filter: (el) => el.localName === 'rPrChange' });
      expect(bodyXml(p)).not.toContain('<w:b');
    }
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
  test('declines without mutating when the range is not inside a tracked insertion', async () => {
    let p: Element;
    let before = '';
    let applied = true;
    {
      p = firstParagraph(makeDoc(`<w:p><w:r><w:t>Plain </w:t></w:r><w:ins w:id="1" ${REVIEWER}><w:r><w:t>Added</w:t></w:r></w:ins></w:p>`));
      before = bodyXml(p);
    }
    applied = formatTrackedInsertionTextRange(p, 0, 11, [{ length: 11, addRunProps: { bold: true } }], ctx());
    expect(applied).toBe(false);
    expect(bodyXml(p)).toBe(before);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
  test('merges a second edit into this actor\'s own rPrChange and keeps the original snapshot', async () => {
    let p: Element;
    {
      p = firstParagraph(makeDoc(`<w:p><w:ins w:id="1" ${REVIEWER}><w:r><w:t>Added</w:t></w:r></w:ins></w:p>`));
      expect(formatTrackedInsertionTextRange(p, 0, 5, [{ length: 5, addRunProps: { bold: true } }], ctx())).toBe(true);
    }
    expect(formatTrackedInsertionTextRange(p, 0, 5, [{ length: 5, addRunProps: { italic: true } }], ctx())).toBe(true);
    {
      const xml = bodyXml(p);
      expect(xml.match(/<w:rPrChange /g)).toHaveLength(1);
      expect(xml).toMatch(/<w:rPrChange [^>]*><w:rPr\/><\/w:rPrChange>/);
      expect(xml).not.toContain('<w:del');
      rejectChanges(p.ownerDocument!, { filter: (el) => el.localName === 'rPrChange' });
      expect(bodyXml(p)).not.toMatch(/<w:[bi] /);
    }
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
  test('drops this actor\'s rPrChange when a later edit restores the original formatting', async () => {
    let p: Element;
    {
      p = firstParagraph(makeDoc(`<w:p><w:ins w:id="1" ${REVIEWER}><w:r><w:t>Added</w:t></w:r></w:ins></w:p>`));
      formatTrackedInsertionTextRange(p, 0, 5, [{ length: 5, addRunProps: { bold: true } }], ctx());
    }
    formatTrackedInsertionTextRange(p, 0, 5, [{ length: 5, addRunProps: { bold: false } }], ctx());
    expect(bodyXml(p)).not.toContain('rPrChange');
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
  test('later edits change the live run properties, never the snapshot inside the rPrChange', async () => {
    let boldRun: Element;
    let highlightRun: Element;
    {
      boldRun = firstParagraph(makeDoc(`<w:p><w:ins w:id="1" ${REVIEWER}><w:r><w:rPr><w:b/></w:rPr><w:t>Bold</w:t></w:r></w:ins></w:p>`));
      highlightRun = firstParagraph(makeDoc(`<w:p><w:ins w:id="1" ${REVIEWER}><w:r><w:rPr><w:highlight w:val="yellow"/></w:rPr><w:t>Mark</w:t></w:r></w:ins></w:p>`));
    }
    formatTrackedInsertionTextRange(boldRun, 0, 4, [{ length: 4, addRunProps: { bold: false } }], ctx());
    formatTrackedInsertionTextRange(boldRun, 0, 4, [{ length: 4, addRunProps: { bold: true } }], ctx());
    formatTrackedInsertionTextRange(highlightRun, 0, 4, [{ length: 4, addRunProps: { bold: true } }], ctx());
    formatTrackedInsertionTextRange(highlightRun, 0, 4, [{ length: 4, clearHighlight: true }], ctx());
    {
      expect(bodyXml(boldRun)).toContain('<w:rPr><w:b w:val="1"/></w:rPr>');
      expect(bodyXml(boldRun)).not.toContain('rPrChange');
      const live = bodyXml(highlightRun);
      expect(live).toMatch(/<w:rPrChange [^>]*><w:rPr><w:highlight w:val="yellow"\/><\/w:rPr><\/w:rPrChange>/);
      expect(live.replace(/<w:rPrChange .*<\/w:rPrChange>/, '')).not.toContain('highlight');
      rejectChanges(highlightRun.ownerDocument!, { filter: (el) => el.localName === 'rPrChange' });
      expect(bodyXml(highlightRun)).toContain('<w:highlight w:val="yellow"/>');
      expect(bodyXml(highlightRun)).not.toContain('<w:b');
    }
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
  test('rejects segments that do not tile the range, before touching the DOM', async () => {
    let p: Element;
    let before = '';
    {
      p = firstParagraph(makeDoc(`<w:p><w:ins w:id="1" ${REVIEWER}><w:r><w:t>Added</w:t></w:r></w:ins></w:p>`));
      before = bodyXml(p);
    }
    {
      for (const segments of [[{ length: 3 }, { length: -1 }, { length: 3 }], [{ length: 2.5 }, { length: 2.5 }], [{ length: 4 }]]) {
        expect(() => formatTrackedInsertionTextRange(p, 0, 5, segments, ctx())).toThrow(SafeDocxError);
      }
      expect(() => formatTrackedInsertionTextRange(p, 0.5, 5.5, [{ length: 5 }], ctx())).toThrow(SafeDocxError);
      expect(bodyXml(p)).toBe(before);
    }
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
  test('declines when an inserted run carries another actor\'s run-property revision', async () => {
    let p: Element;
    let applied = true;
    {
      p = firstParagraph(makeDoc(
        `<w:p><w:ins w:id="1" ${REVIEWER}><w:r><w:rPr><w:i/><w:rPrChange w:id="2" ${REVIEWER}><w:rPr/></w:rPrChange></w:rPr><w:t>Added</w:t></w:r></w:ins></w:p>`,
      ));
    }
    applied = formatTrackedInsertionTextRange(p, 0, 5, [{ length: 5, addRunProps: { bold: true } }], ctx());
    expect(applied).toBe(false);
    expect(bodyXml(p)).not.toContain('<w:b');
  });
});

// ── tracked blanking of a table cell's paragraph (issue #1524) ──────

describe('replaceParagraphTextRange: tracked blanking inside a table cell', () => {
    const cell = (inner: string) => `<w:tbl><w:tr><w:tc><w:tcPr/>${inner}</w:tc></w:tr></w:tbl><w:p/>`;
  const paraMarkDel = (p: Element) => {
    const pPr = getDirectChildrenByName(p, 'pPr')[0];
    const rPr = pPr ? getDirectChildrenByName(pPr, 'rPr')[0] : undefined;
    return rPr ? getDirectChildrenByName(rPr, 'del').length > 0 : false;
  };
  const cellParagraphs = (doc: Document) =>
    Array.from(doc.getElementsByTagNameNS(W_NS, 'tc').item(0)!.childNodes)
      .filter((n): n is Element => n.nodeType === 1 && isWElement(n as Element, 'p'));

  // @conformance ECMA-376 edition 5, Part 1 § 17.4.66
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test('blanking a cell\'s only paragraph deletes its runs but not its paragraph mark', async () => {
    let doc!: Document;
    let p!: Element;
    doc = makeDoc(cell('<w:p><w:r><w:t>Cell text</w:t></w:r></w:p>'));
    p = firstParagraph(doc);
    replaceParagraphTextRange(p, 0, 9, '', trackedCtx());
    {
      expect(p.getElementsByTagNameNS(W_NS, 'delText').item(0)?.textContent).toBe('Cell text');
      expect(paraMarkDel(p)).toBe(false);
      const rejected = doc.cloneNode(true) as Document;
      rejectChanges(rejected);
      expect(cellParagraphs(rejected).map(getParagraphText)).toEqual(['Cell text']);
      acceptChanges(doc);
      expect(cellParagraphs(doc).map(getParagraphText)).toEqual(['']);
    }
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.4.66
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test('blanking one of two cell paragraphs still deletes that paragraph mark', async () => {
    let doc!: Document;
    let p!: Element;
    doc = makeDoc(cell('<w:p><w:r><w:t>First</w:t></w:r></w:p><w:p><w:r><w:t>Second</w:t></w:r></w:p>'));
    p = firstParagraph(doc);
    replaceParagraphTextRange(p, 0, 5, '', trackedCtx());
    expect(paraMarkDel(p)).toBe(true);
    acceptChanges(doc);
    expect(cellParagraphs(doc).map(getParagraphText)).toEqual(['Second']);
  });

  const cellAllParagraphs = (doc: Document) =>
    Array.from(doc.getElementsByTagNameNS(W_NS, 'tc').item(0)!.getElementsByTagNameNS(W_NS, 'p'));
  const wrappers: Array<[string, (inner: string) => string]> = [
    ['a content control', (inner) => `<w:sdt><w:sdtPr/><w:sdtContent>${inner}</w:sdtContent></w:sdt>`],
    ['customXml', (inner) => `<w:customXml w:element="field">${inner}</w:customXml>`],
    ['customXml nested in a content control', (inner) => `<w:sdt><w:sdtPr/><w:sdtContent><w:customXml w:element="field">${inner}</w:customXml></w:sdtContent></w:sdt>`],
  ];
  for (const [name, wrap] of wrappers) {
    // @conformance ECMA-376 edition 5, Part 1 § 17.4.66
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
    test(`blanking a cell's only paragraph wrapped in ${name} keeps its paragraph mark`, async () => {
      let doc!: Document;
      let p!: Element;
      doc = makeDoc(cell(wrap('<w:p><w:r><w:t>Cell text</w:t></w:r></w:p>')));
      p = firstParagraph(doc);
      replaceParagraphTextRange(p, 0, 9, '', trackedCtx());
      expect(paraMarkDel(p)).toBe(false);
      acceptChanges(doc);
      expect(cellAllParagraphs(doc).map(getParagraphText)).toEqual(['']);
    });

    // @conformance ECMA-376 edition 5, Part 1 § 17.4.66
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
    test(`blanking one of two paragraphs wrapped in ${name} still deletes that paragraph mark`, async () => {
      let doc!: Document;
      let p!: Element;
      doc = makeDoc(cell(wrap('<w:p><w:r><w:t>First</w:t></w:r></w:p><w:p><w:r><w:t>Second</w:t></w:r></w:p>')));
      p = firstParagraph(doc);
      replaceParagraphTextRange(p, 0, 5, '', trackedCtx());
      expect(paraMarkDel(p)).toBe(true);
    });

    // @conformance ECMA-376 edition 5, Part 1 § 17.4.66
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
    test(`blanking a paragraph wrapped in ${name} beside a sibling cell paragraph still deletes its mark`, async () => {
      let doc!: Document;
      let p!: Element;
      {
        doc = makeDoc(cell(`${wrap('<w:p><w:r><w:t>First</w:t></w:r></w:p>')}<w:p><w:r><w:t>Second</w:t></w:r></w:p>`));
        p = firstParagraph(doc);
      }
      replaceParagraphTextRange(p, 0, 5, '', trackedCtx());
      expect(paraMarkDel(p)).toBe(true);
    });
  }
});

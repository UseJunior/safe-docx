import { describe, expect, test } from 'vitest';
import { parseXml } from '../src/primitives/xml.js';
import { OOXML, W } from '../src/primitives/namespaces.js';
import { SafeDocxError } from '../src/primitives/errors.js';
import { DocxDocument } from '../src/primitives/document.js';
import { formatParagraphTextRange, getParagraphRuns, getParagraphText, replaceParagraphTextRange } from '../src/primitives/text.js';
import { buildDocxFromBodyXml } from '../src/testing/ooxml-fixtures.js';


function makeDoc(bodyXml: string): Document {
  const xml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:document xmlns:w="${OOXML.W_NS}" xmlns:r="${OOXML.R_NS}">` +
    `<w:body>${bodyXml}</w:body>` +
    `</w:document>`;
  return parseXml(xml);
}

function firstParagraph(doc: Document): Element {
  const p = doc.getElementsByTagNameNS(OOXML.W_NS, W.p).item(0);
  if (!p) throw new Error('missing paragraph');
  return p;
}

describe('text primitives', () => {
  test('DocxDocument formats a bookmarked range and invalidates its cached view', async () => {
    let document!: DocxDocument;
    let paragraphId!: string;
    let cachedNodes!: ReturnType<DocxDocument['buildDocumentView']>['nodes'];
    document = await DocxDocument.load(await buildDocxFromBodyXml(
      '<w:p><w:r><w:rPr><w:highlight w:val="yellow"/></w:rPr><w:t>Complete</w:t></w:r></w:p>',
    ));
    document.insertParagraphBookmarks('coverage-follow-up');
    paragraphId = document.readParagraphs().paragraphs[0]!.id;
    cachedNodes = document.buildDocumentView().nodes;
    document.formatTextAtRange({ targetParagraphId: paragraphId, start: 0, end: 8, format: { highlight: 'none' } });
    expect(document.buildDocumentView().nodes).not.toBe(cachedNodes);
    expect(document.getParagraphs()[0]!.toString()).not.toContain('<w:highlight');
  });

  test('rejects invalid retained-format bounds and missing facade anchors', async () => {
    let document!: DocxDocument;
    let paragraph!: Element;
    document = await DocxDocument.load(await buildDocxFromBodyXml('<w:p><w:r><w:t>Complete</w:t></w:r></w:p>'));
    paragraph = document.getParagraphs()[0]!;
    {
      for (const [start, end] of [[0, 0], [0.5, 2], [-1, 2], [0, 9]]) {
        expect(() => formatParagraphTextRange(paragraph, start, end, { underline: 'single' }))
          .toThrowError(SafeDocxError);
      }
    }
    expect(() => document.formatTextAtRange({
      targetParagraphId: '_bk_missing',
      start: 0,
      end: 8,
      format: { underline: 'single' },
    })).toThrow('Paragraph not found: _bk_missing');
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.3.2.28
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
  test(
      'formats an exact text-preserving range while retaining undeclared properties and fragmentation',
      async () => {
        let paragraph!: Element;
        paragraph = firstParagraph(makeDoc(
          '<w:p>'
          + '<w:r><w:rPr><w:b/><w:highlight w:val="yellow"/></w:rPr><w:t>Com</w:t></w:r>'
          + '<w:r><w:rPr><w:b/><w:highlight w:val="yellow"/></w:rPr><w:t>plete</w:t></w:r>'
          + '<w:r><w:rPr><w:i/></w:rPr><w:t> tail</w:t></w:r>'
          + '</w:p>',
        ));
        formatParagraphTextRange(paragraph, 0, 8, { highlight: 'none', underline: 'single' });
        expect(getParagraphText(paragraph)).toBe('Complete tail');
        {
          const runs = getParagraphRuns(paragraph);
          expect(runs.slice(0, 2).map((run) => run.r.toString())).toEqual([
            expect.stringContaining('<w:b/>'),
            expect.stringContaining('<w:b/>'),
          ]);
          for (const run of runs.slice(0, 2)) {
            expect(run.r.toString()).toContain('<w:u w:val="single"/>');
            expect(run.r.toString()).not.toContain('<w:highlight');
          }
          expect(runs.at(-1)!.r.toString()).toContain('<w:i/>');
        }
      },
    );

  test('rejects an embedded-object range without mutating the paragraph', async () => {
    let paragraph!: Element;
    let before!: string;
    let failure!: unknown;
    paragraph = firstParagraph(makeDoc('<w:p><w:r><w:drawing/><w:t>Complete</w:t></w:r><w:r><w:t> tail</w:t></w:r></w:p>'));
    before = paragraph.toString();
    {
      try {
        formatParagraphTextRange(paragraph, 0, 8, { highlight: 'none' });
      } catch (error) {
        failure = error;
      }
    }
    expect(failure).toMatchObject({ code: 'UNSUPPORTED_EDIT' });
    expect(paragraph.toString()).toBe(before);
  });

  test('preserves intentional xml:space and removes duplicate underline properties', async () => {
    let paragraph!: Element;
    paragraph = firstParagraph(makeDoc(
      '<w:p><w:r><w:rPr><w:u w:val="single"/><w:u w:val="single"/><w:highlight w:val="yellow"/></w:rPr>'
      + '<w:t xml:space="preserve">Complete</w:t></w:r></w:p>',
    ));
    formatParagraphTextRange(paragraph, 0, 8, { underline: 'none', highlight: 'none' });
    {
      const xml = paragraph.toString();
      expect(xml).toContain('xml:space="preserve"');
      expect(xml).not.toContain('<w:u');
      expect(xml).not.toContain('<w:highlight');
      expect(getParagraphText(paragraph)).toBe('Complete');
    }
  });

  test('rejects special run content inside a formatting interval without mutation', async () => {
    const specialElements = [
      '<w:sym w:font="Wingdings" w:char="F0FC"/>',
      '<w:noBreakHyphen/>',
      '<w:softHyphen/>',
      '<w:cr/>',
      '<w:ptab/>',
    ];
    {
      for (const special of specialElements) {
        for (const body of [
          `<w:p><w:r><w:t>Alpha</w:t></w:r><w:r>${special}</w:r><w:r><w:t>beta</w:t></w:r></w:p>`,
          `<w:p><w:r><w:t>Alpha</w:t>${special}<w:t>beta</w:t></w:r></w:p>`,
        ]) {
          const paragraph = firstParagraph(makeDoc(body));
          const before = paragraph.toString();
          expect(() => formatParagraphTextRange(paragraph, 0, 9, { underline: 'single' }))
            .toThrowError(SafeDocxError);
          expect(paragraph.toString()).toBe(before);
        }
      }
    }
  });

  test('uses paragraph-owned run offsets, admits pagination cache, and rejects enclosed empty runs', async () => {
    let withTextBox!: Element;
    withTextBox = firstParagraph(makeDoc(
      '<w:p><w:r><w:drawing><w:txbxContent><w:p><w:r><w:t>Box text</w:t></w:r></w:p></w:txbxContent></w:drawing></w:r>'
      + '<w:r><w:t>Alpha</w:t></w:r><w:r><w:sym w:font="Wingdings" w:char="F0FC"/></w:r><w:r><w:t>beta</w:t></w:r></w:p>',
    ));
    {
      const before = withTextBox.toString();
      expect(() => formatParagraphTextRange(withTextBox, 0, 9, { underline: 'single' }))
        .toThrowError(SafeDocxError);
      expect(withTextBox.toString()).toBe(before);
    }
    {
      for (const extension of [
        '<mc:AlternateContent xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><mc:Fallback><w:drawing/></mc:Fallback></mc:AlternateContent>',
        '<w14:conflictIns xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml"/>',
      ]) {
        const paragraph = firstParagraph(makeDoc(
          `<w:p><w:r><w:t>Alphabeta</w:t>${extension}</w:r></w:p>`,
        ));
        const before = paragraph.toString();
        expect(() => formatParagraphTextRange(paragraph, 0, 9, { underline: 'single' }))
          .toThrowError(SafeDocxError);
        expect(paragraph.toString()).toBe(before);
      }
    }
    {
      const cache = firstParagraph(makeDoc(
        '<w:p><w:r><w:lastRenderedPageBreak/><w:t>Alphabeta</w:t></w:r></w:p>',
      ));
      expect(() => formatParagraphTextRange(cache, 0, 9, { underline: 'single' })).not.toThrow();
      expect(getParagraphText(cache)).toBe('Alphabeta');

      const empty = firstParagraph(makeDoc(
        '<w:p><w:r><w:t>Alpha</w:t></w:r><w:r><w:rPr><w:b/></w:rPr></w:r><w:r><w:t>beta</w:t></w:r></w:p>',
      ));
      const before = empty.toString();
      expect(() => formatParagraphTextRange(empty, 0, 9, { underline: 'single' }))
        .toThrowError(SafeDocxError);
      expect(empty.toString()).toBe(before);

      const emptyText = firstParagraph(makeDoc(
        '<w:p><w:r><w:t>Alpha</w:t></w:r><w:r><w:t/></w:r><w:r><w:t>beta</w:t></w:r></w:p>',
      ));
      const emptyTextBefore = emptyText.toString();
      expect(() => formatParagraphTextRange(emptyText, 0, 9, { underline: 'single' }))
        .toThrowError(SafeDocxError);
      expect(emptyText.toString()).toBe(emptyTextBefore);
    }
  });

  test('extracts paragraph runs and tracks field-result visibility', async () => {
    let doc!: Document;
    let runs!: ReturnType<typeof getParagraphRuns>;
    {
      doc = makeDoc(
        `<w:p>` +
        `<w:r><w:fldChar w:fldCharType="begin"/></w:r>` +
        `<w:r><w:instrText>REF Clause_1</w:instrText></w:r>` +
        `<w:r><w:fldChar w:fldCharType="separate"/><w:t>Visible</w:t></w:r>` +
        `<w:r><w:t> Result</w:t></w:r>` +
        `<w:r><w:fldChar w:fldCharType="end"/></w:r>` +
        `<w:r><w:t> tail</w:t><w:tab/><w:br/></w:r>` +
        `</w:p>`
      );
    }
    runs = getParagraphRuns(firstParagraph(doc));
    expect(runs.map((r) => r.text)).toEqual(['Visible', ' Result', ' tail\t\n']);
    expect(runs.map((r) => r.isFieldResult)).toEqual([true, true, false]);
    expect(getParagraphText(firstParagraph(doc))).toBe('Visible Result tail\t\n');
  });

  test('replaces a cross-run range and applies additive run props', async () => {
    let p!: Element;
    {
      const doc = makeDoc(
        `<w:p>` +
        `<w:r><w:rPr><w:b/></w:rPr><w:t>Hello</w:t></w:r>` +
        `<w:r><w:rPr><w:i/></w:rPr><w:t> world</w:t></w:r>` +
        `</w:p>`
      );
      p = firstParagraph(doc);
    }
    replaceParagraphTextRange(p, 3, 8, [
      {
        text: 'X\tY',
        addRunProps: { underline: true, highlight: true },
      },
    ]);
    expect(getParagraphText(p)).toBe('HelX\tYrld');
    {
      const xml = p.toString();
      expect(xml).toContain('<w:u w:val="single"/>');
      expect(xml).toContain('<w:highlight w:val="yellow"/>');
    }
  });

  test('throws UNSUPPORTED_EDIT when a multi-run edit intersects field results', async () => {
    let p!: Element;
    {
      const doc = makeDoc(
        `<w:p>` +
        `<w:r><w:fldChar w:fldCharType="begin"/></w:r>` +
        `<w:r><w:instrText>REF X</w:instrText></w:r>` +
        `<w:r><w:fldChar w:fldCharType="separate"/><w:t>Visible</w:t></w:r>` +
        `<w:r><w:t> Result</w:t></w:r>` +
        `<w:r><w:fldChar w:fldCharType="end"/></w:r>` +
        `</w:p>`
      );
      p = firstParagraph(doc);
    }
    expect(() => replaceParagraphTextRange(p, 0, 13, 'Updated')).toThrowError(SafeDocxError);
    {
      try {
        replaceParagraphTextRange(p, 0, 13, 'Updated');
      } catch (e: unknown) {
        if (!(e instanceof SafeDocxError)) throw e;
        expect(e.code).toBe('UNSUPPORTED_EDIT');
      }
    }
  });

  test('throws UNSAFE_CONTAINER_BOUNDARY when replacement spans different run containers', async () => {
    let p!: Element;
    {
      const doc = makeDoc(
        `<w:p>` +
        `<w:hyperlink r:id="rId1"><w:r><w:t>Link</w:t></w:r></w:hyperlink>` +
        `<w:r><w:t>Tail</w:t></w:r>` +
        `</w:p>`
      );
      p = firstParagraph(doc);
    }
    expect(() => replaceParagraphTextRange(p, 2, 6, 'Changed')).toThrowError(SafeDocxError);
    {
      try {
        replaceParagraphTextRange(p, 2, 6, 'Changed');
      } catch (e: unknown) {
        if (!(e instanceof SafeDocxError)) throw e;
        expect(e.code).toBe('UNSAFE_CONTAINER_BOUNDARY');
      }
    }
  });
});

import { describe, expect, test } from 'vitest';
import { parseXml } from '../src/primitives/xml.js';
import { OOXML } from '../src/primitives/namespaces.js';
import { rejectChanges } from '../src/primitives/reject_changes.js';
import { getParagraphText } from '../src/primitives/text.js';


const W_NS = OOXML.W_NS;

function makeDoc(bodyXml: string): Document {
  const xml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:document xmlns:w="${W_NS}">` +
    `<w:body>${bodyXml}</w:body>` +
    `</w:document>`;
  return parseXml(xml);
}

function getAllParagraphTexts(doc: Document): string[] {
  const paras = doc.getElementsByTagNameNS(W_NS, 'p');
  const texts: string[] = [];
  for (let i = 0; i < paras.length; i++) {
    texts.push(getParagraphText(paras[i]!));
  }
  return texts;
}

describe('rejectChanges', () => {
  test('should return zero stats for a document with no tracked changes', async () => {
    let doc: Document;
    let result: ReturnType<typeof rejectChanges>;

    doc = makeDoc('<w:p><w:r><w:t>Hello</w:t></w:r></w:p>');

    result = rejectChanges(doc);

    expect(result.insertionsRemoved).toBe(0);
    expect(result.deletionsRestored).toBe(0);
    expect(result.movesReverted).toBe(0);
    expect(result.propertyChangesReverted).toBe(0);
    expect(getAllParagraphTexts(doc)).toEqual(['Hello']);
  });

  test('detects the paragraph mark strictly (pPr/rPr) and ignores w:ins nested in a w:pPrChange snapshot', async () => {
    // Mirrors the AST rejectAllChanges regression: both reject entry points must keep a
    // paragraph whose only w:ins under pPr is inside a w:pPrChange snapshot, and drop one
    // with a direct w:pPr/w:rPr/w:ins mark — proving the two paths behave identically.
    let doc: Document;

    doc = makeDoc(
      '<w:p><w:pPr><w:pPrChange w:id="9" w:author="x" w:date="2024-01-01T00:00:00Z">' +
        '<w:pPr><w:rPr><w:ins w:id="8" w:author="x" w:date="2024-01-01T00:00:00Z"/></w:rPr></w:pPr>' +
        '</w:pPrChange></w:pPr><w:r><w:t>survives</w:t></w:r></w:p>' +
      '<w:p><w:pPr><w:rPr><w:ins w:id="1" w:author="x" w:date="2024-01-01T00:00:00Z"/></w:rPr></w:pPr>' +
        '<w:ins w:id="2" w:author="x" w:date="2024-01-01T00:00:00Z"><w:r><w:t>inserted</w:t></w:r></w:ins></w:p>',
    );

    rejectChanges(doc);

    expect(getAllParagraphTexts(doc)).toEqual(['survives']);
  });

  test('should remove inserted content', async () => {
    let doc: Document;
    let result: ReturnType<typeof rejectChanges>;

    doc = makeDoc(
      '<w:p>' +
        '<w:r><w:t>Original</w:t></w:r>' +
        '<w:ins w:author="Author" w:date="2024-01-01T00:00:00Z">' +
          '<w:r><w:t> added</w:t></w:r>' +
        '</w:ins>' +
      '</w:p>',
    );

    result = rejectChanges(doc);

    expect(result.insertionsRemoved).toBe(1);
    expect(getAllParagraphTexts(doc)).toEqual(['Original']);
  });

  test('should restore deleted text (w:delText -> w:t conversion)', async () => {
    let doc: Document;
    let result: ReturnType<typeof rejectChanges>;

    doc = makeDoc(
      '<w:p>' +
        '<w:r><w:t>Keep</w:t></w:r>' +
        '<w:del w:author="Author" w:date="2024-01-01T00:00:00Z">' +
          '<w:r><w:delText> deleted</w:delText></w:r>' +
        '</w:del>' +
      '</w:p>',
    );

    result = rejectChanges(doc);

    expect(result.deletionsRestored).toBe(1);
    expect(getAllParagraphTexts(doc)).toEqual(['Keep deleted']);

    {
      const delTexts = doc.getElementsByTagNameNS(W_NS, 'delText');
      expect(delTexts.length).toBe(0);
    }
  });

  test('should unwrap moveFrom and remove moveTo content', async () => {
    let doc: Document;
    let result: ReturnType<typeof rejectChanges>;

    doc = makeDoc(
      '<w:p>' +
        '<w:moveFrom w:author="Author">' +
          '<w:r><w:t>moved text</w:t></w:r>' +
        '</w:moveFrom>' +
      '</w:p>' +
      '<w:p>' +
        '<w:moveTo w:author="Author">' +
          '<w:r><w:t>moved text</w:t></w:r>' +
        '</w:moveTo>' +
      '</w:p>',
    );

    result = rejectChanges(doc);

    {
      expect(result.movesReverted).toBeGreaterThanOrEqual(1);
      // The first paragraph should keep the text at original position
      const texts = getAllParagraphTexts(doc);
      expect(texts[0]).toBe('moved text');
    }
  });

  test('should restore original properties from rPrChange', async () => {
    let doc: Document;
    let result: ReturnType<typeof rejectChanges>;

    doc = makeDoc(
      '<w:p><w:r>' +
        '<w:rPr>' +
          '<w:b/>' +
          '<w:rPrChange w:author="Author">' +
            '<w:rPr><w:i/></w:rPr>' +
          '</w:rPrChange>' +
        '</w:rPr>' +
        '<w:t>Formatted</w:t>' +
      '</w:r></w:p>',
    );

    result = rejectChanges(doc);

    {
      expect(result.propertyChangesReverted).toBe(1);
      // After reject, the rPr should contain the original (italic), not current (bold)
      const run = doc.getElementsByTagNameNS(W_NS, 'r')[0]!;
      const rPr = run.getElementsByTagNameNS(W_NS, 'rPr')[0]!;
      expect(rPr.getElementsByTagNameNS(W_NS, 'i').length).toBe(1);
      expect(rPr.getElementsByTagNameNS(W_NS, 'b').length).toBe(0);
    }
  });

  test('should remove parent property element when rPrChange has empty original', async () => {
    let doc: Document;
    let result: ReturnType<typeof rejectChanges>;

    doc = makeDoc(
      '<w:p><w:r>' +
        '<w:rPr>' +
          '<w:b/>' +
          '<w:rPrChange w:author="Author">' +
            '<w:rPr/>' +
          '</w:rPrChange>' +
        '</w:rPr>' +
        '<w:t>Formatted</w:t>' +
      '</w:r></w:p>',
    );

    result = rejectChanges(doc);

    {
      expect(result.propertyChangesReverted).toBe(1);
      // After reject with empty original, rPr should be replaced with the empty clone
      const run = doc.getElementsByTagNameNS(W_NS, 'r')[0]!;
      const rPr = run.getElementsByTagNameNS(W_NS, 'rPr')[0];
      // The rPr should exist but be empty (restored from the empty <w:rPr/> inside rPrChange)
      expect(rPr).toBeDefined();
      expect(rPr!.getElementsByTagNameNS(W_NS, 'b').length).toBe(0);
    }
  });

  test('should remove entirely inserted paragraphs', async () => {
    let doc: Document;
    let result: ReturnType<typeof rejectChanges>;

    doc = makeDoc(
      '<w:p><w:r><w:t>Original</w:t></w:r></w:p>' +
      '<w:p>' +
        '<w:pPr><w:rPr><w:ins w:author="Author"/></w:rPr></w:pPr>' +
        '<w:ins w:author="Author"><w:r><w:t>New paragraph</w:t></w:r></w:ins>' +
      '</w:p>',
    );

    result = rejectChanges(doc);

    expect(result.insertionsRemoved).toBeGreaterThanOrEqual(1);
    expect(getAllParagraphTexts(doc)).toEqual(['Original']);
  });

  test('should return zero stats for empty body', async () => {
    let doc: Document;
    let result: ReturnType<typeof rejectChanges>;

    {
      doc = parseXml(
        `<?xml version="1.0" encoding="UTF-8"?>` +
        `<w:document xmlns:w="${W_NS}"><w:body/></w:document>`,
      );
    }

    result = rejectChanges(doc);

    expect(result.insertionsRemoved).toBe(0);
    expect(result.deletionsRestored).toBe(0);
  });

  test('should handle missing body gracefully', async () => {
    let doc: Document;
    let result: ReturnType<typeof rejectChanges>;

    {
      doc = parseXml(
        `<?xml version="1.0" encoding="UTF-8"?>` +
        `<w:document xmlns:w="${W_NS}"/>`,
      );
    }

    result = rejectChanges(doc);

    expect(result.insertionsRemoved).toBe(0);
  });

  // The run on each side of a revision is ordinary text, so rejecting the revision must keep it.
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.22
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.25
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
  test.each([
    {
      revision: 'an insertion',
      revised: [
        '<w:ins w:id="1" w:author="Author"><w:r><w:t xml:space="preserve">new </w:t></w:r></w:ins>',
      ],
      text: ['before after'],
    },
    {
      revision: 'a deletion',
      revised: [
        '<w:del w:id="1" w:author="Author"><w:r><w:delText xml:space="preserve">old </w:delText></w:r></w:del>',
      ],
      text: ['before old after'],
    },
    {
      revision: 'a property change',
      revised: [
        '<w:r><w:rPr><w:b/><w:rPrChange w:id="1" w:author="Author"><w:rPr/></w:rPrChange></w:rPr><w:t xml:space="preserve">bold </w:t></w:r>',
      ],
      text: ['before bold after'],
    },
    {
      revision: 'a paired move (source paragraph, then destination)',
      // The ordinary runs are inside the ranges, so each one touches the move wrapper.
      ranges: [
        ['<w:moveFromRangeStart w:id="1" w:author="Author" w:date="2024-01-01T00:00:00Z" w:name="move1"/>', '<w:moveFromRangeEnd w:id="1"/>'],
        ['<w:moveToRangeStart w:id="3" w:author="Author" w:date="2024-01-01T00:00:00Z" w:name="move1"/>', '<w:moveToRangeEnd w:id="3"/>'],
      ],
      revised: [
        '<w:moveFrom w:id="2" w:author="Author"><w:r><w:t xml:space="preserve">moved </w:t></w:r></w:moveFrom>',
        '<w:moveTo w:id="4" w:author="Author"><w:r><w:t xml:space="preserve">moved </w:t></w:r></w:moveTo>',
      ],
      text: ['before moved after', 'before after'],
    },
  ])('rejecting $revision keeps the runs before and after it', ({ revised, ranges, text }) => {
    const body = revised
      .map((xml, i) => {
        const [start, end] = ranges?.[i] ?? ['', ''];
        return `<w:p>${start}<w:r><w:t xml:space="preserve">before </w:t></w:r>${xml}<w:r><w:t>after</w:t></w:r>${end}</w:p>`;
      })
      .join('');
    const doc = makeDoc(body);

    rejectChanges(doc);

    expect(getAllParagraphTexts(doc)).toEqual(text);
    const names = Array.from(doc.getElementsByTagNameNS(W_NS, '*')).map((el) => el.localName!);
    // `move` also covers the four range markers of a paired move.
    expect(names.filter((name) => name.startsWith('move') || ['ins', 'del', 'delText', 'rPrChange'].includes(name))).toEqual([]);
  });
});

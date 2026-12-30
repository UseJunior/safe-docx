import { describe, expect, test } from 'vitest';
import { parseXml } from '../src/primitives/xml.js';
import { OOXML } from '../src/primitives/namespaces.js';
import { extractRevisions } from '../src/primitives/extract_revisions.js';
import { insertParagraphBookmarks } from '../src/primitives/bookmarks.js';
import type { Comment } from '../src/primitives/comments.js';

const W_NS = OOXML.W_NS;


function makeDoc(bodyXml: string): Document {
  const xml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:document xmlns:w="${W_NS}">` +
    `<w:body>${bodyXml}</w:body>` +
    `</w:document>`;
  const doc = parseXml(xml);
  // Insert bookmarks to simulate session open behavior
  insertParagraphBookmarks(doc, 'test');
  return doc;
}

describe('extractRevisions', () => {
  test('should return empty result for a document with no tracked changes', async () => {
    let doc: Document;
    let result: ReturnType<typeof extractRevisions>;

    doc = makeDoc('<w:p><w:r><w:t>Hello</w:t></w:r></w:p>');

    result = extractRevisions(doc, []);

    expect(result.total_changes).toBe(0);

    expect(result.changes).toEqual([]);

    expect(result.has_more).toBe(false);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.20
  test('should not list a paragraph that only carries the break of those inserted after it (#2116)', () => {
    const mark = '<w:pPr><w:rPr><w:ins w:id="1" w:author="A"/></w:rPr></w:pPr>';
    const inserted = (text: string) => `<w:ins w:id="2" w:author="A"><w:r><w:t>${text}</w:t></w:r></w:ins>`;
    const stays = '<w:r><w:t>Stays</w:t></w:r>';
    const read = (body: string) =>
      extractRevisions(makeDoc(body), []).changes.map(({ before_text, after_text }) => [before_text, after_text]);
    expect(read(`<w:p>${mark}${stays}</w:p><w:p>${mark}${inserted('One')}</w:p><w:p>${inserted('Two')}</w:p>`))
      .toEqual([['', 'One'], ['', 'Two']]);
    expect(read(`<w:p>${mark}${stays}${inserted(' more')}</w:p><w:p><w:hyperlink w:anchor="a">${inserted('Link')}</w:hyperlink></w:p>`)[0])
      .toEqual(['Stays', 'Stays more']);
    // A split: the text after the inserted break is not inserted.
    expect(read(`<w:p>${mark}${stays}</w:p><w:p><w:r><w:t> too</w:t></w:r></w:p>`)).toEqual([['', 'Stays']]);
  });

  // The mark of an inserted last paragraph is not tracked, so its content alone tells that it is new.
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.20
  test('should list a new last paragraph as inserted whatever holds its text (#2116)', () => {
    const mark = '<w:pPr><w:rPr><w:ins w:id="1" w:author="A"/></w:rPr></w:pPr>';
    const run = '<w:r><w:t>New</w:t></w:r>';
    const inserted = `<w:ins w:id="2" w:author="A">${run}</w:ins>`;
    const read = (last: string) =>
      extractRevisions(makeDoc(`<w:p>${mark}<w:r><w:t>Kept</w:t></w:r></w:p><w:p>${last}</w:p>`), []).changes
        .map(({ before_text, after_text, revisions }) => [before_text, after_text, ...revisions.map(({ type }) => type)]);
    const wrappers: Array<(content: string) => string> = [
      (content) => `<w:hyperlink w:anchor="a">${content}</w:hyperlink>`,
      (content) => `<w:sdt><w:sdtPr><w:id w:val="3"/></w:sdtPr><w:sdtContent>${content}</w:sdtContent></w:sdt>`,
      (content) => `<w:smartTag w:uri="u" w:element="e"><w:smartTagPr/>${content}</w:smartTag>`,
      (content) => `<w:customXml w:uri="u" w:element="e"><w:customXmlPr/>${content}</w:customXml>`,
      (content) => `<w:fldSimple w:instr=" DATE ">${content}</w:fldSimple>`,
      (content) => `<w:bdo w:val="rtl"><w:dir w:val="rtl">${content}</w:dir></w:bdo>`,
      (content) => `<w:hyperlink w:anchor="a"><w:smartTag w:uri="u" w:element="e">${content}</w:smartTag></w:hyperlink>`,
    ];
    for (const wrap of wrappers) {
      expect(read(wrap(inserted)), wrap('')).toEqual([['', 'New', 'INSERTION']]);
      // Text in the wrapper that is not inserted was there before.
      expect(read(wrap(run) + inserted).at(-1)![0], wrap('')).toContain('New');
    }
  });

  // Rejecting it gives the kept words back their own alignment. That is no change of those words.
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
  test('should not take an empty new last paragraph for a change of the words before it (#2116)', () => {
    const mark = '<w:pPr><w:rPr><w:ins w:id="1" w:author="A"/></w:rPr></w:pPr>';
    const kept = '<w:r><w:t>Kept</w:t></w:r>';
    const change = '<w:pPr><w:jc w:val="right"/><w:pPrChange w:id="2" w:author="A"><w:pPr/></w:pPrChange></w:pPr>';
    const read = (body: string) => extractRevisions(makeDoc(body), []).changes
      .map(({ before_text, after_text, revisions }) => [before_text, after_text, ...revisions.map(({ type }) => type)]);
    expect(read(`<w:p>${mark}${kept}</w:p><w:p>${change}</w:p>`)).toEqual([['', '', 'INSERTION', 'FORMAT_CHANGE']]);
    // No inserted break before it: the empty paragraph was there, and so were the words in the second case.
    expect(read(`<w:p>${kept}</w:p><w:p>${change}</w:p>`)).toEqual([['', '', 'FORMAT_CHANGE']]);
    expect(read(`<w:p>${mark}</w:p><w:p>${change}${kept}</w:p>`)).toEqual([['Kept', 'Kept', 'FORMAT_CHANGE']]);
  });

  // Nothing in an empty new last paragraph is tracked: the inserted break that opens it is the one revision there is.
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.20
  test('should list an empty new last paragraph by the inserted break that opens it (#2116)', () => {
    const p = (id: number | undefined, content = '') =>
      `<w:p>${id ? `<w:pPr><w:rPr><w:ins w:id="${id}" w:author="A"/></w:rPr></w:pPr>` : ''}${content}</w:p>`;
    const kept = '<w:r><w:t>Kept</w:t></w:r>';
    const inserted = (id: number, text: string) => `<w:ins w:id="${id}" w:author="A"><w:r>${text && `<w:t>${text}</w:t>`}</w:r></w:ins>`;
    const read = (body: string) => extractRevisions(makeDoc(body), []).changes
      .map(({ before_text, after_text, revisions }) => [before_text, after_text, ...revisions.map(({ type, id }) => `${type} ${id}`)]);
    const table = '<w:tbl><w:tr><w:tc><w:p/></w:tc></w:tr></w:tbl>';
    const blank = (id: number) => ['', '', `INSERTION ${id}`];

    expect(read(p(1, kept) + p(undefined))).toEqual([blank(1)]);
    expect(read(p(1, kept) + p(2) + p(undefined))).toEqual([blank(1), blank(2)]);
    expect(read(p(1, kept) + p(undefined) + table)).toEqual([blank(1)]);
    expect(read(`<w:tbl><w:tr><w:tc>${p(1, kept)}${p(undefined)}</w:tc></w:tr></w:tbl>`)).toEqual([blank(1)]);
    expect(read(p(1, kept) + p(2, inserted(3, 'New')) + p(undefined))).toEqual([['', 'New', 'INSERTION 3'], blank(2)]);
    // After an empty paragraph, too.
    expect(read(p(undefined, kept) + p(1) + p(undefined))).toEqual([blank(1)]);

    // Before more text the breaks do not say which empty paragraph is new, and an old one must not be listed.
    const middle = extractRevisions(makeDoc(p(undefined, kept) + p(7) + p(undefined) + p(undefined, '<w:r><w:t>Tail</w:t></w:r>')), []);
    expect([middle.changes, middle.total_changes, middle.has_more]).toEqual([[], 0, false]);
    const atEnd = extractRevisions(makeDoc(`${p(undefined, kept)}${p(7)}${p(undefined)}<w:sectPr/>`), [], { limit: 1 });
    expect([atEnd.changes.length, atEnd.total_changes, atEnd.has_more]).toEqual([1, 1, false]);
    // Nor does the format change of a new empty paragraph there become one of the words before it.
    const change = '<w:pPr><w:jc w:val="right"/><w:pPrChange w:id="8" w:author="A"><w:pPr/></w:pPrChange></w:pPr>';
    expect(read(`${p(1, kept)}<w:p>${change}</w:p>${p(undefined, '<w:r><w:t>Tail</w:t></w:r>')}`)).toEqual([['', '', 'FORMAT_CHANGE 8']]);

    // A paragraph with an insertion of its own gets no second one.
    expect(read(p(1, kept) + p(undefined, inserted(2, '')))).toEqual([blank(2)]);
    expect(read(p(1, kept) + p(undefined, inserted(2, 'New')))).toEqual([['', 'New', 'INSERTION 2']]);
    // Here the inserted paragraph carries its own break, and the empty one after it was there before.
    expect(read(p(undefined, kept) + p(1, inserted(2, 'New')) + p(undefined))).toEqual([['', 'New', 'INSERTION 2']]);
    // A split paragraph: the text after the breaks was there before.
    expect(read(p(1, kept) + p(2) + p(undefined, kept))).toEqual([['', 'Kept']]);
  });

  test('should extract insertions with before/after text', async () => {
    let doc: Document;
    let result: ReturnType<typeof extractRevisions>;

    doc = makeDoc(
      '<w:p>' +
        '<w:r><w:t>Original</w:t></w:r>' +
        '<w:ins w:author="Alice" w:date="2024-01-01T00:00:00Z">' +
          '<w:r><w:t> added</w:t></w:r>' +
        '</w:ins>' +
      '</w:p>',
    );

    result = extractRevisions(doc, []);

    expect(result.total_changes).toBe(1);

    expect(result.changes[0]!.before_text).toBe('Original');

    expect(result.changes[0]!.after_text).toBe('Original added');

    expect(result.changes[0]!.revisions).toHaveLength(1);
    expect(result.changes[0]!.revisions[0]!.type).toBe('INSERTION');
    expect(result.changes[0]!.revisions[0]!.text).toBe(' added');
    expect(result.changes[0]!.revisions[0]!.author).toBe('Alice');
  });

  test('should extract deletions with before/after text (w:delText restored)', async () => {
    let doc: Document;
    let result: ReturnType<typeof extractRevisions>;

    doc = makeDoc(
      '<w:p>' +
        '<w:r><w:t>Keep</w:t></w:r>' +
        '<w:del w:author="Bob">' +
          '<w:r><w:delText> deleted</w:delText></w:r>' +
        '</w:del>' +
      '</w:p>',
    );

    result = extractRevisions(doc, []);

    expect(result.total_changes).toBe(1);

    expect(result.changes[0]!.before_text).toBe('Keep deleted');

    expect(result.changes[0]!.after_text).toBe('Keep');

    expect(result.changes[0]!.revisions[0]!.type).toBe('DELETION');
    expect(result.changes[0]!.revisions[0]!.text).toBe(' deleted');
  });

  test('should return empty before_text for entirely inserted paragraph', async () => {
    let doc: Document;
    let result: ReturnType<typeof extractRevisions>;

    doc = makeDoc(
      '<w:p><w:r><w:t>Existing</w:t></w:r></w:p>' +
      '<w:p>' +
        '<w:ins w:author="Author">' +
          '<w:r><w:t>New paragraph</w:t></w:r>' +
        '</w:ins>' +
      '</w:p>',
    );

    result = extractRevisions(doc, []);

    expect(result.total_changes).toBe(1);

    {
      const change = result.changes[0]!;
      expect(change.before_text).toBe('');
    }

    {
      const change = result.changes[0]!;
      expect(change.after_text).toBe('New paragraph');
    }
  });

  test('should return empty after_text for entirely deleted paragraph', async () => {
    let doc: Document;
    let result: ReturnType<typeof extractRevisions>;

    doc = makeDoc(
      '<w:p>' +
        '<w:del w:author="Author">' +
          '<w:r><w:delText>Removed paragraph</w:delText></w:r>' +
        '</w:del>' +
      '</w:p>',
    );

    result = extractRevisions(doc, []);

    expect(result.total_changes).toBe(1);

    {
      const change = result.changes[0]!;
      expect(change.before_text).toBe('Removed paragraph');
    }

    {
      const change = result.changes[0]!;
      expect(change.after_text).toBe('');
    }
  });

  test('should extract FORMAT_CHANGE from rPrChange', async () => {
    let doc: Document;
    let result: ReturnType<typeof extractRevisions>;

    doc = makeDoc(
      '<w:p><w:r>' +
        '<w:rPr>' +
          '<w:b/>' +
          '<w:rPrChange w:author="Carol">' +
            '<w:rPr><w:i/></w:rPr>' +
          '</w:rPrChange>' +
        '</w:rPr>' +
        '<w:t>Formatted</w:t>' +
      '</w:r></w:p>',
    );

    result = extractRevisions(doc, []);

    expect(result.total_changes).toBe(1);

    expect(result.changes[0]!.revisions).toHaveLength(1);
    expect(result.changes[0]!.revisions[0]!.type).toBe('FORMAT_CHANGE');
    expect(result.changes[0]!.revisions[0]!.author).toBe('Carol');
  });

  test('should skip unchanged paragraphs', async () => {
    let doc: Document;
    let result: ReturnType<typeof extractRevisions>;

    doc = makeDoc(
      '<w:p><w:r><w:t>No changes here</w:t></w:r></w:p>' +
      '<w:p>' +
        '<w:r><w:t>Has </w:t></w:r>' +
        '<w:ins w:author="Author"><w:r><w:t>insertion</w:t></w:r></w:ins>' +
      '</w:p>' +
      '<w:p><w:r><w:t>Also clean</w:t></w:r></w:p>',
    );

    result = extractRevisions(doc, []);

    expect(result.total_changes).toBe(1);

    expect(result.changes[0]!.para_id).toBeDefined();
  });

  test('should extract changes inside table cells', async () => {
    let doc: Document;
    let result: ReturnType<typeof extractRevisions>;

    doc = makeDoc(
      '<w:tbl><w:tr><w:tc>' +
        '<w:p>' +
          '<w:r><w:t>Cell text</w:t></w:r>' +
          '<w:ins w:author="Author"><w:r><w:t> added</w:t></w:r></w:ins>' +
        '</w:p>' +
      '</w:tc></w:tr></w:tbl>',
    );

    result = extractRevisions(doc, []);

    expect(result.total_changes).toBe(1);
    expect(result.changes[0]!.after_text).toBe('Cell text added');
  });

  test('should associate comments with changed paragraphs', async () => {
    let doc: Document;
    let result: ReturnType<typeof extractRevisions>;

    doc = makeDoc(
      '<w:p>' +
        '<w:r><w:t>Text</w:t></w:r>' +
        '<w:ins w:author="Author"><w:r><w:t> added</w:t></w:r></w:ins>' +
      '</w:p>',
    );

    {
      // Get the paragraph's bookmark ID for the mock comment
      const paras = doc.getElementsByTagNameNS(W_NS, 'p');
      const firstP = paras[0]!;
      const bookmarkStarts = firstP.getElementsByTagNameNS(W_NS, 'bookmarkStart');
      let paraId = '';
      for (let i = 0; i < bookmarkStarts.length; i++) {
        const name = bookmarkStarts[i]!.getAttributeNS(W_NS, 'name') ?? bookmarkStarts[i]!.getAttribute('w:name') ?? '';
        if (name.startsWith('_bk_')) {
          paraId = name;
          break;
        }
      }
      // Check sibling-style bookmarks
      if (!paraId) {
        let prev = firstP.previousSibling;
        while (prev) {
          if (prev.nodeType === 1 && (prev as Element).localName === 'bookmarkStart') {
            const name = (prev as Element).getAttributeNS(W_NS, 'name') ?? (prev as Element).getAttribute('w:name') ?? '';
            if (name.startsWith('_bk_')) { paraId = name; break; }
          }
          prev = prev.previousSibling;
        }
      }

      const comments: Comment[] = [{
        id: 1,
        author: 'Reviewer',
        date: '2024-01-01T00:00:00Z',
        initials: 'R',
        text: 'Nice addition!',
        paragraphId: 'COMMENT_PARA_ID',
        anchoredParagraphId: paraId,
        replies: [],
      }];

      result = extractRevisions(doc, comments);
    }

    expect(result.total_changes).toBe(1);

    expect(result.changes[0]!.comments).toHaveLength(1);
    expect(result.changes[0]!.comments[0]!.author).toBe('Reviewer');
    expect(result.changes[0]!.comments[0]!.text).toBe('Nice addition!');
  });

  test('should paginate with offset and limit', async () => {
    let doc: Document;
    let page1: ReturnType<typeof extractRevisions>;
    let page2: ReturnType<typeof extractRevisions>;

    doc = makeDoc(
      '<w:p><w:r><w:t>A</w:t></w:r><w:ins w:author="X"><w:r><w:t>1</w:t></w:r></w:ins></w:p>' +
      '<w:p><w:r><w:t>B</w:t></w:r><w:ins w:author="X"><w:r><w:t>2</w:t></w:r></w:ins></w:p>' +
      '<w:p><w:r><w:t>C</w:t></w:r><w:ins w:author="X"><w:r><w:t>3</w:t></w:r></w:ins></w:p>',
    );

    page1 = extractRevisions(doc, [], { offset: 0, limit: 2 });

    expect(page1.total_changes).toBe(3);
    expect(page1.changes).toHaveLength(2);
    expect(page1.has_more).toBe(true);

    page2 = extractRevisions(doc, [], { offset: 2, limit: 2 });
    expect(page2.total_changes).toBe(3);
    expect(page2.changes).toHaveLength(1);
    expect(page2.has_more).toBe(false);
  });

  test('should return empty array when offset exceeds total', async () => {
    let doc: Document;
    let result: ReturnType<typeof extractRevisions>;

    doc = makeDoc(
      '<w:p><w:r><w:t>A</w:t></w:r><w:ins w:author="X"><w:r><w:t>1</w:t></w:r></w:ins></w:p>',
    );

    result = extractRevisions(doc, [], { offset: 10 });

    expect(result.total_changes).toBe(1);

    expect(result.changes).toEqual([]);

    expect(result.has_more).toBe(false);
  });

  test('should filter out structurally-empty inserted paragraphs', async () => {
    let doc: Document;
    let result: ReturnType<typeof extractRevisions>;

    doc = makeDoc(
      '<w:p><w:r><w:t>Normal</w:t></w:r></w:p>' +
      '<w:p><w:pPr><w:rPr><w:ins w:id="1" w:author="A" w:date="2024-01-01T00:00:00Z"/></w:rPr></w:pPr></w:p>' +
      '<w:p><w:r><w:t>Also normal</w:t></w:r></w:p>',
    );

    result = extractRevisions(doc, []);

    expect(result.total_changes).toBe(0);
    expect(result.changes).toEqual([]);
  });

  test('should not overlap pages in document order', async () => {
    let doc: Document;
    let page1: ReturnType<typeof extractRevisions>;
    let page2: ReturnType<typeof extractRevisions>;

    doc = makeDoc(
      '<w:p><w:r><w:t>A</w:t></w:r><w:ins w:author="X"><w:r><w:t>1</w:t></w:r></w:ins></w:p>' +
      '<w:p><w:r><w:t>B</w:t></w:r><w:ins w:author="X"><w:r><w:t>2</w:t></w:r></w:ins></w:p>' +
      '<w:p><w:r><w:t>C</w:t></w:r><w:ins w:author="X"><w:r><w:t>3</w:t></w:r></w:ins></w:p>' +
      '<w:p><w:r><w:t>D</w:t></w:r><w:ins w:author="X"><w:r><w:t>4</w:t></w:r></w:ins></w:p>',
    );

    page1 = extractRevisions(doc, [], { offset: 0, limit: 2 });
    page2 = extractRevisions(doc, [], { offset: 2, limit: 2 });

    {
      const page1Ids = new Set(page1.changes.map((c) => c.para_id));
      const page2Ids = new Set(page2.changes.map((c) => c.para_id));

      for (const id of page2Ids) {
        expect(page1Ids.has(id)).toBe(false);
      }
    }
  });
});

// ── Table-row revisions (#868) ──────────────────────────────────────


const ROW_DATE = '2026-01-01T00:00:00Z';

function rowXml(trPrInner: string, cells: string[]): string {
  const trPr = trPrInner ? `<w:trPr>${trPrInner}</w:trPr>` : '';
  const tcs = cells.map((text) => `<w:tc><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`).join('');
  return `<w:tr>${trPr}${tcs}</w:tr>`;
}

describe('extractRevisions — table-row revisions', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.12
  test('should report a row marked deleted in w:trPr with id, author and date', async () => {
    let doc: Document;
    let result: ReturnType<typeof extractRevisions>;

    {
      doc = makeDoc(
        '<w:tbl>' +
          rowXml(`<w:del w:id="7" w:author="R" w:date="${ROW_DATE}"/>`, ['ROWTEXT', 'SECOND']) +
          rowXml('', ['KEEP']) +
        '</w:tbl>',
      );
    }

    result = extractRevisions(doc, []);

    expect(result.total_changes).toBe(1);
    expect(result.changes[0]!.scope).toBe('row');
    expect(result.changes[0]!.para_id).toMatch(/^_bk_/);

    expect(result.changes[0]!.revisions).toEqual([
      { type: 'ROW_DELETION', text: 'ROWTEXT\tSECOND', author: 'R', id: '7', date: ROW_DATE },
    ]);

    expect(result.changes[0]!.before_text).toBe('ROWTEXT\tSECOND');
    expect(result.changes[0]!.after_text).toBe('');
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.17
  test('should report a row marked inserted in w:trPr with id, author and date', async () => {
    let doc: Document;
    let result: ReturnType<typeof extractRevisions>;

    {
      doc = makeDoc(
        '<w:tbl>' +
          rowXml('', ['KEEP']) +
          rowXml(`<w:ins w:id="8" w:author="Alice" w:date="${ROW_DATE}"/>`, ['NEWROW']) +
        '</w:tbl>',
      );
    }

    result = extractRevisions(doc, []);

    expect(result.total_changes).toBe(1);
    expect(result.changes[0]!.scope).toBe('row');

    expect(result.changes[0]!.revisions).toEqual([
      { type: 'ROW_INSERTION', text: 'NEWROW', author: 'Alice', id: '8', date: ROW_DATE },
    ]);

    expect(result.changes[0]!.before_text).toBe('');
    expect(result.changes[0]!.after_text).toBe('NEWROW');
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.37
  test('should report w:trPrChange as a FORMAT_CHANGE on a row record', async () => {
    let doc: Document;
    let result: ReturnType<typeof extractRevisions>;

    {
      doc = makeDoc(
        '<w:tbl>' +
          rowXml(
            `<w:trHeight w:val="480"/>` +
            `<w:trPrChange w:id="9" w:author="Carol" w:date="${ROW_DATE}"><w:trPr><w:trHeight w:val="240"/></w:trPr></w:trPrChange>`,
            ['ROW'],
          ) +
        '</w:tbl>',
      );
    }

    result = extractRevisions(doc, []);

    expect(result.total_changes).toBe(1);
    expect(result.changes[0]!.scope).toBe('row');

    expect(result.changes[0]!.revisions).toEqual([
      { type: 'FORMAT_CHANGE', text: '', author: 'Carol', id: '9', date: ROW_DATE },
    ]);

    expect(result.changes[0]!.before_text).toBe('ROW');
    expect(result.changes[0]!.after_text).toBe('ROW');
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.12
  test('should keep the row record ahead of content revisions inside the row, in document order', async () => {
    let doc: Document;
    let result: ReturnType<typeof extractRevisions>;

    {
      doc = makeDoc(
        '<w:p><w:r><w:t>Intro</w:t></w:r><w:ins w:author="X"><w:r><w:t> one</w:t></w:r></w:ins></w:p>' +
        '<w:tbl><w:tr>' +
          `<w:trPr><w:del w:id="7" w:author="R" w:date="${ROW_DATE}"/></w:trPr>` +
          '<w:tc><w:p><w:r><w:t>Cell</w:t></w:r><w:ins w:id="8" w:author="X"><w:r><w:t> two</w:t></w:r></w:ins></w:p></w:tc>' +
        '</w:tr></w:tbl>',
      );
    }

    result = extractRevisions(doc, []);

    expect(result.total_changes).toBe(3);
    expect(result.changes.map((c) => c.scope ?? 'paragraph')).toEqual(['paragraph', 'row', 'paragraph']);
    expect(result.changes[0]!.revisions[0]!.type).toBe('INSERTION');
    expect(result.changes[1]!.revisions[0]!.type).toBe('ROW_DELETION');
    expect(result.changes[2]!.revisions[0]!.type).toBe('INSERTION');

    expect(result.changes[1]!.para_id).toBe(result.changes[2]!.para_id);

    expect(result.changes[2]!.before_text).toBe('Cell');
    expect(result.changes[2]!.after_text).toBe('');

    expect(result.changes[2]!.revisions[0]).toEqual({ type: 'INSERTION', text: ' two', author: 'X', id: '8' });
    expect(result.changes[0]!.revisions[0]).toEqual({ type: 'INSERTION', text: ' one', author: 'X' });
  });
});

describe('extractRevisions — table-row revisions in wrapped and nested shapes', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.37
  test('should read the text of a cell wrapped in w:sdt when reporting a row property change', async () => {
    let doc: Document;
    let result: ReturnType<typeof extractRevisions>;

    {
      doc = makeDoc(
        '<w:tbl><w:tr>' +
          `<w:trPr><w:trHeight w:val="480"/><w:trPrChange w:id="7" w:author="G" w:date="${ROW_DATE}"><w:trPr><w:trHeight w:val="240"/></w:trPr></w:trPrChange></w:trPr>` +
          '<w:sdt><w:sdtPr/><w:sdtContent>' +
            '<w:tc><w:p><w:r><w:t>WRAPPED-FORMAT</w:t></w:r></w:p></w:tc>' +
          '</w:sdtContent></w:sdt>' +
        '</w:tr></w:tbl>',
      );
    }

    result = extractRevisions(doc, []);

    expect(result.total_changes).toBe(1);
    expect(result.changes[0]!.scope).toBe('row');
    expect(result.changes[0]!.before_text).toBe('WRAPPED-FORMAT');
    expect(result.changes[0]!.after_text).toBe('WRAPPED-FORMAT');
    expect(result.changes[0]!.revisions).toEqual([
      { type: 'FORMAT_CHANGE', text: '', author: 'G', id: '7', date: ROW_DATE },
    ]);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.12
  test('should report the outer row, not the nested row, when the outer row has only a nested table', async () => {
    let doc: Document;
    let result: ReturnType<typeof extractRevisions>;

    {
      doc = makeDoc(
        '<w:tbl><w:tr>' +
          `<w:trPr><w:del w:id="6" w:author="F" w:date="${ROW_DATE}"/></w:trPr>` +
          '<w:tc><w:tbl><w:tr><w:tc><w:p><w:r><w:t>INNER-ONLY</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:tc>' +
        '</w:tr></w:tbl>' +
        '<w:tbl><w:tr>' +
          `<w:trPr><w:trHeight w:val="480"/><w:trPrChange w:id="8" w:author="H" w:date="${ROW_DATE}"><w:trPr><w:trHeight w:val="240"/></w:trPr></w:trPrChange></w:trPr>` +
          '<w:tc><w:tbl><w:tr><w:tc><w:p><w:r><w:t>INNER-TWO</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:tc>' +
        '</w:tr></w:tbl>',
      );
    }

    result = extractRevisions(doc, []);

    expect(result.total_changes).toBe(2);
    expect(result.changes[0]!.scope).toBe('row');
    expect(result.changes[0]!.revisions[0]!.type).toBe('ROW_DELETION');
    expect(result.changes[0]!.revisions[0]!.text).toBe('');
    expect(result.changes[0]!.before_text).toBe('');
    expect(result.changes[0]!.after_text).toBe('');

    expect(result.changes[1]!.scope).toBe('row');
    expect(result.changes[1]!.revisions).toEqual([
      { type: 'FORMAT_CHANGE', text: '', author: 'H', id: '8', date: ROW_DATE },
    ]);
    expect(result.changes[1]!.before_text).toBe('');
    expect(result.changes[1]!.after_text).toBe('');
  });
});

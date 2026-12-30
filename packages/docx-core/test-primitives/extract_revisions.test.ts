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

  // The last mark of a story cannot be removed, so paragraphs inserted there are tracked by the break before each.
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.20
  test('should list the new paragraphs at the end of a story and not the kept one that carries their break (#2116)', () => {
    const mark = '<w:pPr><w:rPr><w:ins w:id="1" w:author="A"/></w:rPr></w:pPr>';
    const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;
    const inserted = (text: string) => `<w:ins w:id="2" w:author="A">${run(text)}</w:ins>`;
    const read = (body: string) => extractRevisions(makeDoc(body), []).changes
      .map(({ before_text, after_text, revisions }) => [before_text, after_text, ...revisions.map(({ type }) => type)]);
    expect(read(`<w:p>${mark}${run('Stays')}</w:p><w:p>${mark}${inserted('One')}</w:p><w:p>${inserted('Two')}</w:p>`))
      .toEqual([['', 'One', 'INSERTION'], ['', 'Two', 'INSERTION']]);
    expect(read(`<w:p>${mark}${run('Stays')}${inserted(' more')}</w:p><w:p>${inserted('New')}</w:p>`))
      .toEqual([['Stays', 'Stays more', 'INSERTION'], ['', 'New', 'INSERTION']]);
    // Whatever holds its text.
    const wrappers: Array<(content: string) => string> = [
      (content) => `<w:hyperlink w:anchor="a">${content}</w:hyperlink>`,
      (content) => `<w:sdt><w:sdtPr><w:id w:val="3"/></w:sdtPr><w:sdtContent>${content}</w:sdtContent></w:sdt>`,
      (content) => `<w:fldSimple w:instr=" DATE ">${content}</w:fldSimple>`,
    ];
    for (const wrap of wrappers) {
      expect(read(`<w:p>${mark}${run('Kept')}</w:p><w:p>${wrap(inserted('New'))}</w:p>`), wrap('')).toEqual([['', 'New', 'INSERTION']]);
    }
    // An empty one holds nothing that could be tracked: the break stands for it, on the paragraph that carries it.
    expect(read(`<w:p>${mark}${run('Kept')}</w:p><w:p/>`)).toEqual([['Kept', 'Kept', 'INSERTION']]);
  });

  // Rejecting it gives the kept words back their own alignment. That is no change of those words.
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
  test('should not take the format change of an empty paragraph for a change of the words that join it (#2116)', () => {
    const mark = (type: 'ins' | 'del') => `<w:pPr><w:rPr><w:${type} w:id="1" w:author="A"/></w:rPr></w:pPr>`;
    const kept = '<w:r><w:t>Kept</w:t></w:r>';
    const change = '<w:pPr><w:jc w:val="right"/><w:pPrChange w:id="2" w:author="A"><w:pPr/></w:pPrChange></w:pPr>';
    const read = (body: string) => extractRevisions(makeDoc(body), []).changes
      .map(({ before_text, after_text, revisions }) => [before_text, after_text, ...revisions.map(({ type }) => type)]);
    expect(read(`<w:p>${mark('ins')}${kept}</w:p><w:p>${change}</w:p>`)).toEqual([['Kept', 'Kept', 'INSERTION'], ['', '', 'FORMAT_CHANGE']]);
    expect(read(`<w:p>${mark('del')}${kept}</w:p><w:p>${change}</w:p>`)).toEqual([['Kept', 'Kept', 'DELETION'], ['', '', 'FORMAT_CHANGE']]);
    expect(read(`<w:p>${kept}</w:p><w:p>${change}</w:p>`)).toEqual([['', '', 'FORMAT_CHANGE']]);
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

/** @see https://github.com/UseJunior/safe-docx/issues/2166 */
describe('extractRevisions — a paragraph whose mark is deleted', () => {
  const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
  const del = (text: string) => `<w:del w:id="5" w:author="A"><w:r><w:delText xml:space="preserve">${text}</w:delText></w:r></w:del>`;
  const ins = (text: string) => `<w:ins w:id="6" w:author="A">${run(text)}</w:ins>`;
  const para = (contents: string) => `<w:p>${contents}</w:p>`;
  /** A paragraph with a deleted mark: its break goes, its content does not. */
  const markDeleted = (contents: string) => para(`<w:pPr><w:rPr><w:del w:id="9" w:author="A"/></w:rPr></w:pPr>${contents}`);
  const cell = (contents: string) => `<w:tbl><w:tr><w:tc>${contents}</w:tc></w:tr></w:tbl>`;
  const link = (contents: string) => `<w:hyperlink w:anchor="a">${contents}</w:hyperlink>`;
  const COMMENT_MARK = '<w:r><w:commentReference w:id="1"/></w:r>';
  const MATH = '<m:oMath xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math"><m:r><m:t>x</m:t></m:r></m:oMath>';

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  const cases: Array<[string, string, Array<[string, string]>]> = [
    ['a paragraph deleted in the middle', markDeleted(run('Kept.')) + para(del('Gone.')) + para(run('Last.')), [['Gone.', '']]],
    ['a paragraph deleted at the end', markDeleted(run('Kept.')) + para(del('Gone.')), [['Gone.', '']]],
    ['a paragraph deleted in a table cell', cell(markDeleted(run('Kept.')) + para(del('Gone.'))), [['Gone.', '']]],
    ['several deleted in a row', markDeleted(run('Kept.')) + markDeleted(del('Gone 1.')) + para(del('Gone 2.')) + para(run('Last.')),
      [['Gone 1.', ''], ['Gone 2.', '']]],
    ['a kept paragraph with its own edit', markDeleted(run('Kept ') + del('old') + ins('new')) + para(del('Gone.')) + para(run('Last.')),
      [['Kept old', 'Kept new'], ['Gone.', '']]],
    ['a new paragraph before a deleted one', markDeleted(ins('New.')) + para(del('Gone.')), [['', 'New.'], ['Gone.', '']]],
    ['a paragraph whose mark and content are both deleted', para(run('Kept.')) + markDeleted(del('Gone.')) + para(run('Last.')), [['Gone.', '']]],
    ['the same with a comment mark left in it', markDeleted(del('Gone.') + COMMENT_MARK) + para(run('Last.')), [['Gone.', '']]],
    ['kept words that stand in a link', markDeleted(link(run('Kept.'))) + para(del('Gone.')), [['Gone.', '']]],
    ['kept words in a link beside deleted ones', para(link(run('Kept')) + del(' gone')), [['Kept gone', 'Kept']]],
    ['two paragraphs joined into one', markDeleted(run('First.')) + para(run(' Second.')), [['First.', 'First. Second.']]],
    ['a deleted mark before a table, where nothing can join', markDeleted(run('Kept.')) + cell(para(run('Cell'))), []],
    ['a kept equation beside deleted words', markDeleted(MATH + del('Gone.')) + para(run('Last.')), [['Gone.', '']]],
  ];

  test.each(cases)('%s', (_, body, expected) => {
    const xml = `<w:document xmlns:w="${W_NS}"><w:body>${body}</w:body></w:document>`;
    // A session gives each paragraph a bookmark; a header or a note may have none.
    for (const doc of [makeDoc(body), parseXml(xml)]) {
      expect(extractRevisions(doc, []).changes.map((change) => [change.before_text, change.after_text])).toEqual(expected);
    }
  });

  test.each([
    ['another with words', para(run(' Second.')), 'First. Second.'],
    ['an empty one, which leaves the text the same', para(''), 'First.'],
    ['one that stays, across a deleted one', markDeleted(del('Gone.')) + para(run(' Last.')), 'First. Last.'],
  ])('a deleted break that joins a kept paragraph to %s is a change', (_, next, joined) => {
    const [change] = extractRevisions(makeDoc(markDeleted(run('First.')) + next), []).changes;
    expect(change).toMatchObject({ before_text: 'First.', after_text: joined, revisions: [{ type: 'DELETION', text: '', author: 'A', id: '9' }] });
  });

  test('kept words are read although the session bookmark goes with the deleted ones', () => {
    const inside = `<w:del w:id="5" w:author="A"><w:bookmarkStart w:id="7" w:name="_bk_1"/><w:r><w:delText>old</w:delText></w:r><w:bookmarkEnd w:id="7"/></w:del>`;
    const doc = parseXml(`<w:document xmlns:w="${W_NS}"><w:body>${para(inside + run(' terms'))}</w:body></w:document>`);
    expect(extractRevisions(doc, []).changes).toMatchObject([{ para_id: '_bk_1', before_text: 'old terms', after_text: ' terms' }]);
  });
});

/** @see https://github.com/UseJunior/safe-docx/issues/2170 */
describe('extractRevisions — a paragraph whose mark is inserted', () => {
  const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
  const del = (text: string) => `<w:del w:id="5" w:author="A"><w:r><w:delText xml:space="preserve">${text}</w:delText></w:r></w:del>`;
  const ins = (text: string) => `<w:ins w:id="6" w:author="A">${run(text)}</w:ins>`;
  const para = (contents: string) => `<w:p>${contents}</w:p>`;
  /** A paragraph with an inserted mark: its break is new, its content need not be. */
  const markInserted = (contents: string) => para(`<w:pPr><w:rPr><w:ins w:id="9" w:author="A"/></w:rPr></w:pPr>${contents}`);
  const cell = (contents: string) => `<w:tbl><w:tr><w:tc>${contents}</w:tc></w:tr></w:tbl>`;
  const link = (contents: string) => `<w:hyperlink w:anchor="a">${contents}</w:hyperlink>`;
  const BREAK = 'INSERTION:';

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.20
  const cases: Array<[string, string, string[][]]> = [
    ['a paragraph split in the middle', markInserted(run('Payment')) + para(run(' terms')), [['Payment terms', 'Payment', BREAK]]],
    ['a split in a table cell', cell(markInserted(run('Payment')) + para(run(' terms'))), [['Payment terms', 'Payment', BREAK]]],
    ['a split with an edit of its own', markInserted(run('Payment') + del(' old') + ins(' new')) + para(run(' terms')),
      [['Payment old terms', 'Payment new', 'INSERTION: new', 'DELETION: old', BREAK]]],
    ['a split whose first half is only deleted words', markInserted(del('Payment')) + para(run(' terms')),
      [['Payment terms', '', 'DELETION:Payment', BREAK]]],
    ['a split in two places', markInserted(run('One')) + markInserted(run(' two')) + para(run(' three')),
      [['One two three', 'One', BREAK], ['One two three', ' two', BREAK]]],
    ['a split with a new paragraph between the halves', markInserted(run('First')) + markInserted(ins('New.')) + para(run(' last')),
      [['First last', 'First', BREAK], ['', 'New.', 'INSERTION:New.']]],
    ['an empty line opened after the words', markInserted(run('Kept.')) + para(''), [['Kept.', 'Kept.', BREAK]]],
    ['a new paragraph before a kept one', markInserted(ins('New.')) + para(run('Kept.')), [['', 'New.', 'INSERTION:New.']]],
    ['a new paragraph with a comment mark that is not tracked',
      markInserted(ins('New.') + '<w:r><w:commentReference w:id="1"/></w:r>') + para(run('Kept.')), [['', 'New.', 'INSERTION:New.']]],
    ['a new last paragraph, whose break the kept one before it carries', markInserted(run('Kept.')) + para(ins('New.')),
      [['', 'New.', 'INSERTION:New.']]],
    ['the same after an edit of the kept one', markInserted(run('Kept') + ins(' more')) + para(link(ins('New.'))),
      [['Kept', 'Kept more', 'INSERTION: more'], ['', 'New.', 'INSERTION:New.']]],
    ['old words in a link beside new ones', para(link(run('Schedule A')) + ins(' applies')),
      [['Schedule A', 'Schedule A applies', 'INSERTION: applies']]],
    ['an empty new paragraph', markInserted('') + para(run('Kept.')), []],
  ];

  test.each(cases)('%s', (_, body, expected) => {
    const xml = `<w:document xmlns:w="${W_NS}"><w:body>${body}</w:body></w:document>`;
    // A session gives each paragraph a bookmark; a header or a note may have none.
    for (const doc of [makeDoc(body), parseXml(xml)]) {
      expect(extractRevisions(doc, []).changes.map((change) =>
        [change.before_text, change.after_text, ...change.revisions.map(({ type, text }) => `${type}:${text}`)])).toEqual(expected);
    }
  });
});

/** @see https://github.com/UseJunior/safe-docx/issues/2171 */
describe('extractRevisions — words deleted inside a pending insertion', () => {
  const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
  const del = (text: string) => `<w:del w:id="5" w:author="B"><w:r><w:delText xml:space="preserve">${text}</w:delText></w:r></w:del>`;

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  test.each([
    ['in the middle', run('A') + del(' B') + run(' C'), ' B'],
    ['at the start', del('A') + run(' B C'), 'A'],
  ])('%s: the inserted words are listed in their order', (_, contents, deleted) => {
    const [change] = extractRevisions(makeDoc(`<w:p><w:ins w:id="6" w:author="A">${contents}</w:ins></w:p>`), []).changes;
    expect(change!.revisions.map(({ type, text }) => [type, text])).toEqual([['INSERTION', 'A B C'], ['DELETION', deleted]]);
  });
});

import { describe, expect, test } from 'vitest';
import { documentXmlFromBodyXml, paragraphWithText } from '../src/testing/ooxml-fixtures.js';
import { assertRevisionFidelity, RevisionFidelityViolation, type RevisionFidelityOptions } from '../src/primitives/revision_fidelity.js';

const parts = (body: string) => ({ 'word/document.xml': documentXmlFromBodyXml(body) });
const run = (text: string) => `<w:r><w:t>${text}</w:t></w:r>`;
const p = (...content: string[]) => `<w:p>${content.join('')}</w:p>`;
const bookmark = (name: string, content: string, id = 5) =>
  `<w:bookmarkStart w:id="${id}" w:name="${name}"/>${content}<w:bookmarkEnd w:id="${id}"/>`;
const start = '<w:commentRangeStart w:id="3"/>';
const end = '<w:commentRangeEnd w:id="3"/>';
const reference = '<w:r><w:commentReference w:id="3"/></w:r>';
const other = paragraphWithText('Other');
const replaced = (before: string, after: string) =>
  `<w:del w:id="91" w:author="Guard"><w:r><w:delText>${before}</w:delText></w:r></w:del><w:ins w:id="92" w:author="Guard">${run(after)}</w:ins>`;

/** The sides that fail when `Old` becomes `New`, given the markup of the three documents. */
function failingSides(source: string, intended: string, output: string, options?: RevisionFidelityOptions): string[] {
  try {
    assertRevisionFidelity({ source: parts(source), intended: parts(intended), output: parts(output) }, options);
    return [];
  } catch (error) {
    if (!(error instanceof RevisionFidelityViolation)) throw error;
    return error.failures.map((failure) => failure.side);
  }
}

// @conformance ECMA-376 edition 5, Part 1 § 17.13.6.2
describe('bookmarks', () => {
  const source = p(bookmark('Clause_4', run('Old')));
  const intended = p(bookmark('Clause_4', run('New')));

  test('a bookmark lost at both ends fails on the side that lost it', () => {
    expect(failingSides(source, intended, p(bookmark('Clause_4', replaced('Old', 'New'))))).toEqual([]);
    expect(failingSides(source, intended, p(replaced('Old', 'New')))).toEqual(['reject', 'accept']);
    expect(failingSides(source, p(run('New')), p(replaced('Old', 'New')))).toEqual(['reject']);
  });

  test('a renamed or moved bookmark fails, and one between paragraphs belongs to the next', () => {
    const two = p(bookmark('Clause_4', run('Old'))) + other;
    expect(failingSides(two, two, p(bookmark('Clause_5', run('Old'))) + other)).toEqual(['reject', 'accept']);
    expect(failingSides(two, two, p(run('Old')) + p(bookmark('Clause_4', run('Other'))))).toEqual(['reject', 'accept']);
    expect(failingSides(two, two, bookmark('Clause_4', p(run('Old'))) + other)).toEqual([]);
    const trailing = p(run('Old')) + bookmark('Clause_4', '');
    expect(failingSides(trailing, trailing, p(run('Old')))).toEqual(['reject', 'accept']);
  });

  test('a bookmark in an otherwise empty document is not lost with the placeholder paragraph', () => {
    expect(failingSides(p(bookmark('Clause_4', '')), p(bookmark('Clause_4', '')), '<w:p/>')).toEqual(['reject', 'accept']);
  });

  test("a session's own bookmarks are left out, and so is every anchor on request", () => {
    for (const name of ['_bk_0123456789', 'edit-1']) {
      expect(failingSides(p(bookmark(name, run('Old'))), p(run('Old')), p(run('Old')))).toEqual([]);
    }
    expect(failingSides(source, intended, p(replaced('Old', 'New')), { checkAnchors: false })).toEqual([]);
  });
});

// @conformance ECMA-376 edition 5, Part 1 § 17.13.4.4
// @conformance ECMA-376 edition 5, Part 1 § 17.13.4.5
describe('comments', () => {
  const commented = p(start, run('Old'), end, reference) + other;

  test('a comment anchor that moved to another paragraph fails', () => {
    expect(failingSides(commented, commented, commented)).toEqual([]);
    expect(failingSides(commented, commented, p(run('Old')) + p(start, run('Other'), end, reference))).toEqual(['reject', 'accept']);
    expect(failingSides(commented, commented, p(start, run('Old')) + p(run('Other'), end, reference))).toEqual(['reject', 'accept']);
    expect(failingSides(commented, commented, p(run('Old')) + other)).toEqual(['reject', 'accept']);
  });

  test('a rejected new comment may leave its range markers, which Word does not show', () => {
    const tracked = p(start, run('Old'), end, `<w:ins w:id="93" w:author="Guard">${reference}</w:ins>`) + other;
    expect(failingSides(p(run('Old')) + other, commented, tracked)).toEqual([]);
  });

  test('only a comment deletion may remove the marks untracked, and Accept All is still compared', () => {
    const plain = p(run('Old')) + other;
    expect(failingSides(commented, plain, plain)).toEqual(['reject']);
    expect(failingSides(commented, plain, plain, { untrackedCommentMarks: true })).toEqual([]);
    expect(failingSides(commented, plain, commented, { untrackedCommentMarks: true })).toEqual(['accept']);
    const bookmarked = p(bookmark('Clause_4', run('Old')), start, end, reference);
    expect(failingSides(bookmarked, p(bookmark('Clause_4', run('Old'))), p(run('Old')), { untrackedCommentMarks: true })).toEqual(['reject', 'accept']);
  });
});

// Each story is read on its own, so a marker after its last paragraph must
// not be taken for one in the story around it.
// @conformance ECMA-376 edition 5, Part 1 § 17.13.6.2
describe('stories other than the body', () => {
  const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
  const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const kept = p(bookmark('Clause_4', run('Old')));
  const lost = p(run('Old'));
  const trailing = lost + bookmark('Clause_4', '');
  const note = (content: string) => ({
    ...parts(p('<w:r><w:footnoteReference w:id="7"/></w:r>') + other),
    'word/footnotes.xml': `<w:footnotes xmlns:w="${W}"><w:footnote w:id="7">${content}</w:footnote></w:footnotes>`,
  });
  const separator = (content: string) => {
    const document = note(lost);
    return { ...document, 'word/footnotes.xml': document['word/footnotes.xml']
      .replace('</w:footnotes>', `<w:footnote w:id="0" w:type="separator">${content}</w:footnote></w:footnotes>`) };
  };
  const header = (content: string) => ({
    'word/document.xml': documentXmlFromBodyXml(
      `${other}<w:sectPr><w:headerReference w:type="default" r:id="rId1"/></w:sectPr>`, { namespaces: { r: R } }),
    'word/_rels/document.xml.rels': `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="${R}/header" Target="header1.xml"/></Relationships>`,
    'word/header1.xml': `<w:hdr xmlns:w="${W}">${content}</w:hdr>`,
  });
  const box = (content: string, after = '') =>
    parts(p(`<w:r><w:pict><w:txbxContent>${content}</w:txbxContent></w:pict></w:r>`, after) + other);
  const cell = (content: string) => parts(`<w:tbl><w:tr><w:tc>${content}</w:tc></w:tr></w:tbl>${other}`);
  const sides = (source: Record<string, string>, output: Record<string, string>) => {
    try {
      assertRevisionFidelity({ source, intended: source, output });
      return [];
    } catch (error) {
      if (!(error instanceof RevisionFidelityViolation)) throw error;
      return [...new Set(error.failures.map((failure) => failure.side))];
    }
  };

  test.each([['a footnote', note], ['a note separator', separator], ['a header', header], ['a text box', box], ['a table cell', cell]])(
    'a bookmark lost from %s fails, in its last paragraph or after it', (_name, story) => {
      for (const source of [kept, trailing]) {
        expect(sides(story(source), story(source))).toEqual([]);
        expect(sides(story(source), story(lost))).toEqual(['reject', 'accept']);
      }
    });

  test('a bookmark moved out of a text box into the paragraph around it fails', () => {
    expect(sides(box(trailing), box(lost, bookmark('Clause_4', '')))).toEqual(['reject', 'accept']);
  });
});

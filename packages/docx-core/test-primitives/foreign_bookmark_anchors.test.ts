import { describe, expect, vi, test } from 'vitest';
import { parseXml } from '../src/primitives/xml.js';
import { OOXML } from '../src/primitives/namespaces.js';
import {
  findParagraphByBookmarkId,
  getParagraphBookmarkId,
  getParagraphBookmarkNames,
  insertParagraphBookmarks,
} from '../src/primitives/bookmarks.js';

function makeDoc(bodyXml: string): Document {
  const xml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:document xmlns:w="${OOXML.W_NS}">` +
    `<w:body>${bodyXml}</w:body>` +
    `</w:document>`;
  return parseXml(xml);
}

/** A paragraph wrapped in a host-owned (non `_bk_`) sibling bookmark. */
function hostBookmarked(name: string, text: string, id: number): string {
  return (
    `<w:bookmarkStart w:id="${id}" w:name="${name}"/>` +
    `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>` +
    `<w:bookmarkEnd w:id="${id}"/>`
  );
}

function paragraphText(p: Element): string {
  const ts = p.getElementsByTagNameNS(OOXML.W_NS, 't');
  let out = '';
  for (let i = 0; i < ts.length; i++) out += ts.item(i)?.textContent ?? '';
  return out;
}

describe('Traceability: document-paragraph-id-stability-and-fingerprint — Foreign Bookmark Anchors', () => {
  test('foreign hits and misses skip the canonical name scan', () => {
    const doc = makeDoc('<w:p/>' + hostBookmarked('_Ref42', 'Target', 1));
    const paragraphs = doc.getElementsByTagNameNS(OOXML.W_NS, 'p');
    const descendants = vi.spyOn(paragraphs.item(0)!, 'getElementsByTagNameNS');
    expect(findParagraphByBookmarkId(doc, '_Ref42')).toBe(paragraphs.item(1));
    expect(findParagraphByBookmarkId(doc, '_RefMissing')).toBeNull();
    expect(descendants).not.toHaveBeenCalledWith(OOXML.W_NS, 'bookmarkStart');
  });

  test(
    'Scenario: a host-owned bookmark resolves as an edit anchor',
    async () => {
      const doc = await makeDoc(
          hostBookmarked('jr_para_aaaa1111', 'First', 1) +
            hostBookmarked('jr_para_bbbb2222', 'Second', 2),
        );

      const found = await findParagraphByBookmarkId(doc, 'jr_para_bbbb2222');

      expect(found).not.toBeNull();
      expect(paragraphText(found as Element)).toBe('Second');
    },
  );

  test(
    'Scenario: host bookmarks disambiguate paragraphs with identical text',
    async () => {
      // Identical text is exactly the case a text-matching bridge cannot resolve.
      const doc = await makeDoc(
          hostBookmarked('jr_para_first', 'Identical text', 1) +
            hostBookmarked('jr_para_second', 'Identical text', 2),
        );

      const [first, second] = await ([
        findParagraphByBookmarkId(doc, 'jr_para_first'),
        findParagraphByBookmarkId(doc, 'jr_para_second'),
      ]);

      expect(first).not.toBeNull();
      expect(second).not.toBeNull();
      expect(first).not.toBe(second);
      expect(paragraphText(first as Element)).toBe('Identical text');
      expect(paragraphText(second as Element)).toBe('Identical text');
    },
  );

  test(
    'Scenario: stacked host and safe-docx bookmarks both resolve to one paragraph',
    async () => {
      const doc = await (() => {
        const d = makeDoc(hostBookmarked('jr_para_stacked', 'Body text', 1));
        insertParagraphBookmarks(d, 'test-attachment');
        return d;
      })();

      {
        const p = doc.getElementsByTagNameNS(OOXML.W_NS, 'p').item(0) as Element;
        const names = getParagraphBookmarkNames(p);
        expect(names).toContain('jr_para_stacked');
        expect(getParagraphBookmarkId(p)).toMatch(/^_bk_[0-9a-f]{10}$/);
      }


      {
        const p = doc.getElementsByTagNameNS(OOXML.W_NS, 'p').item(0) as Element;
        const canonical = getParagraphBookmarkId(p) as string;
        expect(findParagraphByBookmarkId(doc, 'jr_para_stacked')).toBe(
          findParagraphByBookmarkId(doc, canonical),
        );
      }
    },
  );

  test(
    'Scenario: an unknown bookmark name still resolves to nothing',
    async () => {
      const doc = await makeDoc(hostBookmarked('jr_para_known', 'Body', 1));

      const found = await findParagraphByBookmarkId(doc, 'jr_para_does_not_exist');

      expect(found).toBeNull();
    },
  );

  test(
    'Scenario: a zero-length point bookmark next to a paragraph is not its anchor',
    async () => {
      // Bookmarks pair start/end by w:id — adjacency is not ownership.
      // A point bookmark sitting just before a paragraph marks NO paragraph.
      const doc = await makeDoc(
          `<w:bookmarkStart w:id="9" w:name="_RefPoint"/><w:bookmarkEnd w:id="9"/>` +
            hostBookmarked('jr_para_real', 'target', 1),
        );

      const found = await findParagraphByBookmarkId(doc, '_RefPoint');

      expect(found).toBeNull();
    },
  );

  test(
    'Scenario: a bookmark spanning several paragraphs is not any one paragraph\'s anchor',
    async () => {
      const sibling = await makeDoc(
          `<w:bookmarkStart w:id="9" w:name="_TocOuterSpan"/>` +
            `<w:p><w:r><w:t>first</w:t></w:r></w:p>` +
            `<w:p><w:r><w:t>second</w:t></w:r></w:p>` +
            `<w:p><w:r><w:t>third</w:t></w:r></w:p>` +
            `<w:bookmarkEnd w:id="9"/>`,
        );
      const inline = await makeDoc(
          `<w:p><w:bookmarkStart w:id="7" w:name="_TocInlineSpan"/><w:r><w:t>first</w:t></w:r></w:p>` +
            `<w:p><w:r><w:t>second</w:t></w:r></w:p>` +
            `<w:p><w:r><w:t>third</w:t></w:r><w:bookmarkEnd w:id="7"/></w:p>`,
        );

      const [a, b] = await ([
        findParagraphByBookmarkId(sibling, '_TocOuterSpan'),
        findParagraphByBookmarkId(inline, '_TocInlineSpan'),
      ]);

      expect(a).toBeNull();
      expect(b).toBeNull();
    },
  );

  test(
    'Scenario: a foreign bookmark inside one paragraph resolves to it',
    async () => {
      const doc = await makeDoc(
          `<w:p><w:bookmarkStart w:id="4" w:name="jr_para_inline"/><w:r><w:t>inline target</w:t></w:r>` +
            `<w:bookmarkEnd w:id="4"/></w:p><w:p><w:r><w:t>other</w:t></w:r></w:p>`,
        );

      const found = await findParagraphByBookmarkId(doc, 'jr_para_inline');

      expect(found).not.toBeNull();
      expect(paragraphText(found as Element)).toBe('inline target');
    },
  );

  test(
    'Scenario: an unpaired or duplicated bookmark name refuses to resolve',
    async () => {
      const unpaired = await makeDoc(
          `<w:bookmarkStart w:id="3" w:name="jr_para_unpaired"/>` +
            `<w:p><w:r><w:t>orphan</w:t></w:r></w:p><w:bookmarkEnd w:id="99"/>`,
        );
      const duplicated = await makeDoc(hostBookmarked('jr_para_dup', 'first', 1) + hostBookmarked('jr_para_dup', 'second', 2));

      const [a, b] = await ([
        findParagraphByBookmarkId(unpaired, 'jr_para_unpaired'),
        findParagraphByBookmarkId(duplicated, 'jr_para_dup'),
      ]);

      expect(a).toBeNull();
      expect(b).toBeNull();
    },
  );

  test(
    'Scenario: stacked _bk_ names do not move an existing canonical lookup',
    async () => {
      // Regression: widening resolution must not change where a canonical id
      // resolves. Here paragraph 1 carries _bk_target as a NON-reported name.
      const doc = await makeDoc(
          `<w:bookmarkStart w:id="1" w:name="_bk_target"/><w:bookmarkStart w:id="2" w:name="_bk_other"/>` +
            `<w:p><w:r><w:t>first</w:t></w:r></w:p><w:bookmarkEnd w:id="2"/><w:bookmarkEnd w:id="1"/>` +
            `<w:bookmarkStart w:id="3" w:name="_bk_target"/><w:p><w:r><w:t>second</w:t></w:r></w:p>` +
            `<w:bookmarkEnd w:id="3"/>`,
        );

      {
        const ps = doc.getElementsByTagNameNS(OOXML.W_NS, 'p');
        expect(getParagraphBookmarkId(ps.item(0) as Element)).toBe('_bk_other');
        expect(getParagraphBookmarkId(ps.item(1) as Element)).toBe('_bk_target');
      }

      const found = await findParagraphByBookmarkId(doc, '_bk_target');

      expect(paragraphText(found as Element)).toBe('second');
    },
  );

  test(
    'Scenario: a zero-length point bookmark INSIDE a paragraph is not its anchor',
    async () => {
      // A point bookmark marks no content wherever it sits. Measuring the marker
      // positions (rather than the content between them) previously let an
      // inline point resolve to — and mutate — its enclosing paragraph.
      const doc = await makeDoc(
          `<w:p><w:r><w:t>before</w:t></w:r>` +
            `<w:bookmarkStart w:id="5" w:name="_RefPointInside"/><w:bookmarkEnd w:id="5"/>` +
            `<w:r><w:t>after</w:t></w:r></w:p>`,
        );

      const found = await findParagraphByBookmarkId(doc, '_RefPointInside');

      expect(found).toBeNull();
    },
  );

  test(
    'Scenario: an end marker preceding its start does not resolve',
    async () => {
      const doc = await makeDoc(
          `<w:p><w:r><w:t>before</w:t></w:r><w:bookmarkEnd w:id="6"/>` +
            `<w:r><w:t>middle</w:t></w:r><w:bookmarkStart w:id="6" w:name="_RefReversed"/>` +
            `<w:r><w:t>after</w:t></w:r></w:p>`,
        );

      const found = await findParagraphByBookmarkId(doc, '_RefReversed');

      expect(found).toBeNull();
    },
  );

  test(
    'Scenario: two bookmarkStarts sharing one w:id are ambiguous and refused',
    async () => {
      const doc = await makeDoc(
          `<w:bookmarkStart w:id="8" w:name="jr_para_dupid_first"/>` +
            `<w:p><w:r><w:t>first</w:t></w:r></w:p>` +
            `<w:bookmarkStart w:id="8" w:name="jr_para_dupid_second"/>` +
            `<w:p><w:r><w:t>second</w:t></w:r></w:p><w:bookmarkEnd w:id="8"/>`,
        );

      const [a, b] = await ([
        findParagraphByBookmarkId(doc, 'jr_para_dupid_first'),
        findParagraphByBookmarkId(doc, 'jr_para_dupid_second'),
      ]);

      expect(a).toBeNull();
      expect(b).toBeNull();
    },
  );

  test(
    'Scenario: a bookmark closing at a paragraph\'s very start covers no content',
    async () => {
      // Start sits before the paragraph, end is the paragraph's FIRST child, so
      // the range encloses only the w:p boundary — no runs. Intersecting the
      // paragraph's own element position (rather than its children) previously
      // let this claim the paragraph.
      const doc = await makeDoc(
          `<w:bookmarkStart w:id="9" w:name="_RefBoundary"/>` +
            `<w:p><w:bookmarkEnd w:id="9"/><w:r><w:t>victim</w:t></w:r></w:p>`,
        );

      const found = await findParagraphByBookmarkId(doc, '_RefBoundary');

      expect(found).toBeNull();
    },
  );

  test(
    'Scenario: a bookmark wrapping content resolves across attachment shapes',
    async () => {
      // Positive control for the boundary rule above: ranges that really do
      // cover content must still resolve, including partial-run and table cases.
      const partial = await makeDoc(
          `<w:p><w:r><w:t>prefix</w:t></w:r><w:bookmarkStart w:id="7" w:name="Partial"/>` +
            `<w:r><w:t>marked</w:t></w:r><w:bookmarkEnd w:id="7"/><w:r><w:t>suffix</w:t></w:r></w:p>`,
        );
      const cell = await makeDoc(
          `<w:tbl><w:tr><w:tc><w:bookmarkStart w:id="11" w:name="CellPara"/>` +
            `<w:p><w:r><w:t>cell marked</w:t></w:r></w:p><w:bookmarkEnd w:id="11"/></w:tc></w:tr></w:tbl>`,
        );

      const [a, b] = await ([
        findParagraphByBookmarkId(partial, 'Partial'),
        findParagraphByBookmarkId(cell, 'CellPara'),
      ]);

      expect(paragraphText(a as Element)).toBe('prefixmarkedsuffix');
      expect(paragraphText(b as Element)).toBe('cell marked');
    },
  );
});

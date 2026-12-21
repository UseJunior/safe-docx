/**
 * Characterization tests for auxiliaryIdCollision.ts
 *
 * Auxiliary part IDs (`w:id` on comments/footnotes/endnotes) and comment
 * `w14:paraId` values are document-local, so two independently authored inputs
 * routinely reuse the same numbers for different content. This module renumbers
 * / restamps the revised side before comparison so no anchor ever binds to the
 * other document's content. These tests pin that behaviour end-to-end against
 * in-memory archives, covering the collision fast paths, the cross-story anchor
 * rewrite, fresh-ID allocation over the union of both sides, and the comment
 * paraId ancillary-part axis (commentsExtended.xml / commentsIds.xml).
 *
 * @see https://github.com/UseJunior/safe-docx/issues/107
 * @see https://github.com/UseJunior/safe-docx/issues/448
 */

import { describe, expect, test } from 'vitest';
import { DocxArchive } from '@usejunior/docx-core';
import {
  AUXILIARY_PARTS,
  parseEntries,
  renumberCollidingAuxiliaryIds,
  restampCollidingCommentParaIds,
} from './auxiliaryIdCollision.js';


/** Build an in-memory archive seeded with the given part files. */
async function archiveWith(files: Record<string, string>): Promise<DocxArchive> {
  const archive = await DocxArchive.create();
  for (const [path, content] of Object.entries(files)) {
    archive.setFile(path, content);
  }
  return archive;
}

const NS =
  'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" ' +
  'xmlns:w14="http://schemas.openxmlformats.org/office/word/2010/wordml" ' +
  'xmlns:w15="http://schemas.openxmlformats.org/office/word/2012/wordml" ' +
  'xmlns:w16cid="http://schemas.microsoft.com/office/word/2016/wordml/cid"';

function commentsPart(comments: string): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:comments ${NS}>${comments}</w:comments>`;
}

function footnotesPart(footnotes: string): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:footnotes ${NS}>${footnotes}</w:footnotes>`;
}

function documentPart(body: string): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:document ${NS}><w:body>${body}</w:body></w:document>`;
}

/** A comment definition whose text carries an optional paraId. */
function comment(id: string, text: string, paraId?: string): string {
  const paraIdAttr = paraId ? ` w14:paraId="${paraId}"` : '';
  return `<w:comment w:id="${id}"><w:p${paraIdAttr}><w:r><w:t>${text}</w:t></w:r></w:p></w:comment>`;
}

describe('parseEntries', () => {
  test('maps entry elements by w:id and skips entries without one', async () => {
    let xml: string;
    let result: ReturnType<typeof parseEntries>;

    {
      xml = commentsPart(
        `${comment('1', 'first')}${comment('2', 'second')}<w:comment><w:p><w:r><w:t>orphan</w:t></w:r></w:p></w:comment>`
      );
    }

    result = parseEntries(xml, 'w:comment');

    expect([...result.entries.keys()].sort()).toEqual(['1', '2']);

    expect(result.entries.get('1')?.getAttribute('w:id')).toBe('1');
    expect(result.entries.get('2')?.getAttribute('w:id')).toBe('2');
  });
});

describe('AUXILIARY_PARTS descriptor table', () => {
  test('declares the comment part with all three id-bearing anchor tags', async () => {
    let comment: (typeof AUXILIARY_PARTS)[number] | undefined;

    expect(AUXILIARY_PARTS.map((d) => d.label).sort()).toEqual([
      'comment',
      'endnote',
      'footnote',
    ]);

    comment = AUXILIARY_PARTS.find((d) => d.label === 'comment');

    expect(comment?.idBearingTags).toEqual([
      'w:commentReference',
      'w:commentRangeStart',
      'w:commentRangeEnd',
    ]);
  });
});

describe('renumberCollidingAuxiliaryIds', () => {
  test('returns no renumberings when a part is missing on one side', async () => {
    let original: DocxArchive;
    let revised: DocxArchive;
    let result: Awaited<ReturnType<typeof renumberCollidingAuxiliaryIds>>;

    original = await archiveWith({});
    revised = await archiveWith({ 'word/comments.xml': commentsPart(comment('1', 'hello')) });

    result = await renumberCollidingAuxiliaryIds(original, revised);

    expect(result).toEqual([]);
  });

  test('leaves content-identical definitions untouched (byte-stable derived docs)', async () => {
    let original: DocxArchive;
    let revised: DocxArchive;
    let result: Awaited<ReturnType<typeof renumberCollidingAuxiliaryIds>>;
    const identical = commentsPart(comment('1', 'same text'));

    original = await archiveWith({ 'word/comments.xml': identical });
    revised = await archiveWith({ 'word/comments.xml': identical });

    result = await renumberCollidingAuxiliaryIds(original, revised);

    expect(result).toEqual([]);

    expect(await revised.getFile('word/comments.xml')).toBe(identical);
  });

  test('renumbers a colliding comment definition and its document anchors', async () => {
    let original: DocxArchive;
    let revised: DocxArchive;
    let result: Awaited<ReturnType<typeof renumberCollidingAuxiliaryIds>>;

    original = await archiveWith({
      'word/comments.xml': commentsPart(comment('1', 'original note')),
    });
    revised = await archiveWith({
      'word/comments.xml': commentsPart(comment('1', 'revised note')),
      'word/document.xml': documentPart(
        '<w:commentRangeStart w:id="1"/><w:r><w:t>body</w:t></w:r><w:commentRangeEnd w:id="1"/><w:r><w:commentReference w:id="1"/></w:r>'
      ),
    });

    result = await renumberCollidingAuxiliaryIds(original, revised);

    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ label: 'comment', fromId: '1' });
    expect(Number.parseInt(result[0]!.toId, 10)).toBeGreaterThan(1);

    {
      const xml = (await revised.getFile('word/comments.xml'))!;
      const toId = result[0]!.toId;
      expect(xml).toContain(`w:id="${toId}"`);
      expect(xml).not.toContain('w:id="1"');
    }

    {
      const xml = (await revised.getFile('word/document.xml'))!;
      const toId = result[0]!.toId;
      expect(xml).toContain(`<w:commentRangeStart w:id="${toId}"/>`);
      expect(xml).toContain(`<w:commentRangeEnd w:id="${toId}"/>`);
      expect(xml).toContain(`<w:commentReference w:id="${toId}"/>`);
      expect(xml).not.toContain('w:id="1"');
    }
  });

  test('allocates fresh ids above the union of both sides so nothing is reused', async () => {
    let original: DocxArchive;
    let revised: DocxArchive;
    let result: Awaited<ReturnType<typeof renumberCollidingAuxiliaryIds>>;

    {
      original = await archiveWith({
        'word/comments.xml': commentsPart(
          `${comment('1', 'original one')}${comment('9', 'original nine')}`
        ),
      });
      revised = await archiveWith({
        'word/comments.xml': commentsPart(comment('1', 'revised one')),
      });
    }

    result = await renumberCollidingAuxiliaryIds(original, revised);

    expect(result).toHaveLength(1);
    expect(Number.parseInt(result[0]!.toId, 10)).toBeGreaterThanOrEqual(10);
  });

  test('never renumbers footnote separator entries', async () => {
    let original: DocxArchive;
    let revised: DocxArchive;
    let result: Awaited<ReturnType<typeof renumberCollidingAuxiliaryIds>>;
    const separators =
      '<w:footnote w:type="separator" w:id="-1"><w:p/></w:footnote>' +
      '<w:footnote w:type="continuationSeparator" w:id="0"><w:p/></w:footnote>';

    {
      original = await archiveWith({
        'word/footnotes.xml': footnotesPart(
          `${separators}<w:footnote w:id="1"><w:p><w:r><w:t>orig</w:t></w:r></w:p></w:footnote>`
        ),
      });
      revised = await archiveWith({
        'word/footnotes.xml': footnotesPart(
          `${separators}<w:footnote w:id="2"><w:p><w:r><w:t>rev</w:t></w:r></w:p></w:footnote>`
        ),
      });
    }

    result = await renumberCollidingAuxiliaryIds(original, revised);

    expect(result).toEqual([]);

    {
      const xml = (await revised.getFile('word/footnotes.xml'))!;
      expect(xml).toContain('w:id="-1"');
      expect(xml).toContain('w:id="0"');
    }
  });

  test('ignores non-numeric ids and anchors missing w:id when allocating fresh ids', async () => {
    let original: DocxArchive;
    let revised: DocxArchive;
    let result: Awaited<ReturnType<typeof renumberCollidingAuxiliaryIds>>;

    {
      original = await archiveWith({
        'word/comments.xml': commentsPart(
          `${comment('1', 'original note')}<w:comment w:id="not-a-number"><w:p><w:r><w:t>weird</w:t></w:r></w:p></w:comment>`
        ),
      });
      revised = await archiveWith({
        'word/comments.xml': commentsPart(comment('1', 'revised note')),
        // A stray commentReference with no w:id must not derail max-id tracking.
        'word/document.xml': documentPart(
          '<w:commentRangeStart w:id="1"/><w:r><w:t>b</w:t></w:r><w:commentRangeEnd w:id="1"/><w:r><w:commentReference/></w:r>'
        ),
      });
    }

    result = await renumberCollidingAuxiliaryIds(original, revised);

    expect(result).toHaveLength(1);
    expect(Number.parseInt(result[0]!.toId, 10)).toBeGreaterThan(1);
  });

  test('renumbers a colliding footnote definition and its reference in document.xml', async () => {
    let original: DocxArchive;
    let revised: DocxArchive;
    let result: Awaited<ReturnType<typeof renumberCollidingAuxiliaryIds>>;
    const separators =
      '<w:footnote w:type="separator" w:id="-1"><w:p/></w:footnote>' +
      '<w:footnote w:type="continuationSeparator" w:id="0"><w:p/></w:footnote>';

    {
      original = await archiveWith({
        'word/footnotes.xml': footnotesPart(
          `${separators}<w:footnote w:id="1"><w:p><w:r><w:t>original fn</w:t></w:r></w:p></w:footnote>`
        ),
      });
      revised = await archiveWith({
        'word/footnotes.xml': footnotesPart(
          `${separators}<w:footnote w:id="1"><w:p><w:r><w:t>revised fn</w:t></w:r></w:p></w:footnote>`
        ),
        'word/document.xml': documentPart(
          '<w:r><w:footnoteReference w:id="1"/></w:r>'
        ),
      });
    }

    result = await renumberCollidingAuxiliaryIds(original, revised);

    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({ label: 'footnote', fromId: '1' });

    {
      const toId = result[0]!.toId;
      const footnotes = (await revised.getFile('word/footnotes.xml'))!;
      const document = (await revised.getFile('word/document.xml'))!;
      expect(footnotes).toContain(`<w:footnote w:id="${toId}">`);
      expect(document).toContain(`<w:footnoteReference w:id="${toId}"/>`);
      // Separators must be preserved untouched.
      expect(footnotes).toContain('w:id="-1"');
      expect(footnotes).toContain('w:id="0"');
    }
  });

  test('rewrites a colliding comment anchor that lives in a header part', async () => {
    let original: DocxArchive;
    let revised: DocxArchive;
    let result: Awaited<ReturnType<typeof renumberCollidingAuxiliaryIds>>;

    {
      original = await archiveWith({
        'word/comments.xml': commentsPart(comment('1', 'original note')),
      });
      revised = await archiveWith({
        'word/comments.xml': commentsPart(comment('1', 'revised note')),
        'word/header1.xml': `<?xml version="1.0"?>\n<w:hdr ${NS}><w:p><w:commentRangeStart w:id="1"/><w:r><w:t>h</w:t></w:r><w:commentRangeEnd w:id="1"/><w:r><w:commentReference w:id="1"/></w:r></w:p></w:hdr>`,
      });
    }

    result = await renumberCollidingAuxiliaryIds(original, revised);

    expect(result).toHaveLength(1);

    {
      const header = (await revised.getFile('word/header1.xml'))!;
      const toId = result[0]!.toId;
      expect(header).toContain(`<w:commentRangeStart w:id="${toId}"/>`);
      expect(header).toContain(`<w:commentReference w:id="${toId}"/>`);
      expect(header).not.toContain('w:commentRangeStart w:id="1"');
    }
  });

  test('allocates a fresh id above ids that appear only on anchors, not definitions', async () => {
    let original: DocxArchive;
    let revised: DocxArchive;
    let result: Awaited<ReturnType<typeof renumberCollidingAuxiliaryIds>>;

    original = await archiveWith({
      'word/comments.xml': commentsPart(comment('1', 'original note')),
    });
    revised = await archiveWith({
      'word/comments.xml': commentsPart(comment('1', 'revised note')),
      // Definitions top out at id 1, but an anchor references id 77 — the
      // fresh id must clear the anchor space too, not just the definitions.
      'word/document.xml': documentPart(
        '<w:commentRangeStart w:id="1"/><w:r><w:t>x</w:t></w:r><w:commentRangeEnd w:id="1"/><w:r><w:commentReference w:id="77"/></w:r>'
      ),
    });

    result = await renumberCollidingAuxiliaryIds(original, revised);

    expect(result).toHaveLength(1);
    expect(Number.parseInt(result[0]!.toId, 10)).toBeGreaterThanOrEqual(78);
  });

  test('rewrites a colliding comment anchored inside the footnotes story', async () => {
    let original: DocxArchive;
    let revised: DocxArchive;
    let result: Awaited<ReturnType<typeof renumberCollidingAuxiliaryIds>>;

    original = await archiveWith({
      'word/comments.xml': commentsPart(comment('1', 'original note')),
    });
    revised = await archiveWith({
      'word/comments.xml': commentsPart(comment('1', 'revised note')),
      'word/footnotes.xml': footnotesPart(
        '<w:footnote w:id="2"><w:p><w:commentRangeStart w:id="1"/><w:r><w:t>fn</w:t></w:r><w:commentRangeEnd w:id="1"/><w:r><w:commentReference w:id="1"/></w:r></w:p></w:footnote>'
      ),
    });

    result = await renumberCollidingAuxiliaryIds(original, revised);

    expect(result).toHaveLength(1);
    expect(result[0]!.fromId).toBe('1');

    {
      const xml = (await revised.getFile('word/footnotes.xml'))!;
      const toId = result[0]!.toId;
      expect(xml).toContain(`<w:commentRangeStart w:id="${toId}"/>`);
      expect(xml).toContain(`<w:commentReference w:id="${toId}"/>`);
      expect(xml).not.toContain('w:commentRangeStart w:id="1"');
    }
  });
});

describe('restampCollidingCommentParaIds', () => {
  test('returns nothing when the original defines no comments', async () => {
    let original: DocxArchive;
    let revised: DocxArchive;
    let result: Awaited<ReturnType<typeof restampCollidingCommentParaIds>>;

    original = await archiveWith({});
    revised = await archiveWith({
      'word/comments.xml': commentsPart(comment('1', 'rev', '0A0A0A0A')),
    });

    result = await restampCollidingCommentParaIds(original, revised);

    expect(result).toEqual([]);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.8.1
  test('leaves a comment whose copies differ only by a w:proofErr untouched', async () => {
    const plain = comment('1', 'same text', '0A0A0A0A');
    const marked = plain.replace('<w:r>', '<w:proofErr w:type="spellStart"/><w:r>');
    const original = await archiveWith({ 'word/comments.xml': commentsPart(plain) });
    const revised = await archiveWith({ 'word/comments.xml': commentsPart(marked) });

    expect(await renumberCollidingAuxiliaryIds(original, revised)).toEqual([]);
    expect(await restampCollidingCommentParaIds(original, revised)).toEqual([]);
  });

  test('leaves an identical single-owner comment paraId untouched', async () => {
    let original: DocxArchive;
    let revised: DocxArchive;
    let result: Awaited<ReturnType<typeof restampCollidingCommentParaIds>>;
    const identical = commentsPart(comment('1', 'same', '0A0A0A0A'));

    original = await archiveWith({ 'word/comments.xml': identical });
    revised = await archiveWith({ 'word/comments.xml': identical });

    result = await restampCollidingCommentParaIds(original, revised);

    expect(result).toEqual([]);
  });

  test('restamps a colliding paraId across comments, extended, and ids parts', async () => {
    let original: DocxArchive;
    let revised: DocxArchive;
    let result: Awaited<ReturnType<typeof restampCollidingCommentParaIds>>;
    const paraId = '0A0A0A0A';

    {
      original = await archiveWith({
        'word/comments.xml': commentsPart(comment('1', 'original text', paraId)),
      });
      revised = await archiveWith({
        'word/comments.xml': commentsPart(comment('1', 'revised text', paraId)),
        // Two extended rows: the colliding comment itself, plus a reply whose
        // w15:paraIdParent points back at the colliding paraId (so both the
        // paraId and the paraIdParent axes must be rewritten).
        'word/commentsExtended.xml':
          `<?xml version="1.0"?>\n<w15:commentsEx ${NS}>` +
          `<w15:commentEx w15:paraId="${paraId}" w15:done="0"/>` +
          `<w15:commentEx w15:paraId="EEEEEEEE" w15:paraIdParent="${paraId}" w15:done="0"/>` +
          `</w15:commentsEx>`,
        'word/commentsIds.xml': `<?xml version="1.0"?>\n<w16cid:commentsIds ${NS}><w16cid:commentId w16cid:paraId="${paraId}" w16cid:durableId="11111111"/></w16cid:commentsIds>`,
      });
    }

    result = await restampCollidingCommentParaIds(original, revised);

    expect(result).toHaveLength(1);
    expect(result[0]!.fromParaId).toBe(paraId);
    expect(result[0]!.toParaId).toMatch(/^[0-9A-F]{8}$/);
    expect(result[0]!.toParaId).not.toBe('00000000');

    {
      const toParaId = result[0]!.toParaId;
      const comments = (await revised.getFile('word/comments.xml'))!;
      const extended = (await revised.getFile('word/commentsExtended.xml'))!;
      const ids = (await revised.getFile('word/commentsIds.xml'))!;
      expect(comments).toContain(`w14:paraId="${toParaId}"`);
      expect(extended).toContain(`w15:paraId="${toParaId}"`);
      expect(ids).toContain(`w16cid:paraId="${toParaId}"`);
      expect(comments).not.toContain(`w14:paraId="${paraId}"`);
    }

    {
      const toParaId = result[0]!.toParaId;
      const extended = (await revised.getFile('word/commentsExtended.xml'))!;
      expect(extended).toContain(`w15:paraIdParent="${toParaId}"`);
      expect(extended).not.toContain(`w15:paraIdParent="${paraId}"`);
    }
  });

  test('restamps a paraId that only the ancillary parts reference on the revised side', async () => {
    let original: DocxArchive;
    let revised: DocxArchive;
    let result: Awaited<ReturnType<typeof restampCollidingCommentParaIds>>;
    const paraId = '0B0B0B0B';

    {
      original = await archiveWith({
        'word/comments.xml': commentsPart(comment('1', 'original', paraId)),
      });
      revised = await archiveWith({
        // Revised comment paragraph carries a *different*, non-colliding paraId...
        'word/comments.xml': commentsPart(comment('1', 'revised', 'CCCCCCCC')),
        // ...but an ancillary row still references the colliding paraId.
        'word/commentsExtended.xml': `<?xml version="1.0"?>\n<w15:commentsEx ${NS}><w15:commentEx w15:paraId="${paraId}" w15:done="0"/></w15:commentsEx>`,
      });
    }

    result = await restampCollidingCommentParaIds(original, revised);

    expect(result.map((r) => r.fromParaId)).toContain(paraId);

    {
      const restamp = result.find((r) => r.fromParaId === paraId)!;
      const extended = (await revised.getFile('word/commentsExtended.xml'))!;
      expect(extended).toContain(`w15:paraId="${restamp.toParaId}"`);
    }
  });

  test('returns nothing when the original comments carry no paraIds at all', async () => {
    let original: DocxArchive;
    let revised: DocxArchive;
    let result: Awaited<ReturnType<typeof restampCollidingCommentParaIds>>;

    original = await archiveWith({
      'word/comments.xml': commentsPart(comment('1', 'original, unstamped')),
    });
    revised = await archiveWith({
      'word/comments.xml': commentsPart(comment('1', 'revised', '0A0A0A0A')),
    });

    result = await restampCollidingCommentParaIds(original, revised);

    expect(result).toEqual([]);
  });

  test('flags a multi-owner paraId as colliding even when content matches', async () => {
    let original: DocxArchive;
    let revised: DocxArchive;
    let result: Awaited<ReturnType<typeof restampCollidingCommentParaIds>>;
    const paraId = '0C0C0C0C';

    {
      // The revised comment is serializer-identical to original comment "1",
      // so the ONLY reason to restamp is that the original owner set is
      // ambiguous (two comments) — the single-owner content-identity fast path
      // must not fire.
      original = await archiveWith({
        'word/comments.xml': commentsPart(
          `${comment('1', 'shared note', paraId)}${comment('2', 'other note', paraId)}`
        ),
      });
      revised = await archiveWith({
        'word/comments.xml': commentsPart(comment('1', 'shared note', paraId)),
      });
    }

    result = await restampCollidingCommentParaIds(original, revised);

    expect(result).toHaveLength(1);
    expect(result[0]!.fromParaId).toBe(paraId);

    {
      const comments = (await revised.getFile('word/comments.xml'))!;
      expect(comments).toContain(`w14:paraId="${result[0]!.toParaId}"`);
    }
  });

  test('counts a paraId repeated across paragraphs of one comment as a single owner', async () => {
    let original: DocxArchive;
    let revised: DocxArchive;
    let result: Awaited<ReturnType<typeof restampCollidingCommentParaIds>>;
    const paraId = '0D0D0D0D';
    // One comment whose two paragraphs both carry the same paraId. The owner
    // must be recorded ONCE per comment, not once per paragraph — otherwise the
    // single-owner content-identity fast path (length === 1 on both sides)
    // never fires and identical content is needlessly restamped. Both sides
    // ship the identical comment, so the correct result is a no-op.
    const twoParaComment = `<w:comment w:id="1"><w:p w14:paraId="${paraId}"><w:r><w:t>a</w:t></w:r></w:p><w:p w14:paraId="${paraId}"><w:r><w:t>b</w:t></w:r></w:p></w:comment>`;
    const identical = commentsPart(twoParaComment);

    original = await archiveWith({ 'word/comments.xml': identical });
    revised = await archiveWith({ 'word/comments.xml': identical });

    result = await restampCollidingCommentParaIds(original, revised);

    expect(result).toEqual([]);
  });

  test('restamps an ancillary-only paraId when the revised side has no comments.xml', async () => {
    let original: DocxArchive;
    let revised: DocxArchive;
    let result: Awaited<ReturnType<typeof restampCollidingCommentParaIds>>;
    const paraId = '0E0E0E0E';

    {
      original = await archiveWith({
        'word/comments.xml': commentsPart(comment('1', 'original', paraId)),
      });
      revised = await archiveWith({
        'word/commentsExtended.xml': `<?xml version="1.0"?>\n<w15:commentsEx ${NS}><w15:commentEx w15:paraId="${paraId}" w15:done="0"/></w15:commentsEx>`,
      });
    }

    result = await restampCollidingCommentParaIds(original, revised);

    expect(result.map((r) => r.fromParaId)).toContain(paraId);

    {
      const restamp = result.find((r) => r.fromParaId === paraId)!;
      const extended = (await revised.getFile('word/commentsExtended.xml'))!;
      expect(extended).toContain(`w15:paraId="${restamp.toParaId}"`);
    }
  });

  test('treats paraId collisions case-insensitively', async () => {
    let original: DocxArchive;
    let revised: DocxArchive;
    let result: Awaited<ReturnType<typeof restampCollidingCommentParaIds>>;

    original = await archiveWith({
      'word/comments.xml': commentsPart(comment('1', 'original', 'abcd1234')),
    });
    revised = await archiveWith({
      'word/comments.xml': commentsPart(comment('1', 'revised', 'ABCD1234')),
    });

    result = await restampCollidingCommentParaIds(original, revised);

    expect(result).toHaveLength(1);
    expect(result[0]!.fromParaId).toBe('ABCD1234');
  });
});

import { describe, expect, test } from 'vitest';
import JSZip from 'jszip';
import { parseXml, serializeXml } from '../src/primitives/xml.js';
import { OOXML, W } from '../src/primitives/namespaces.js';
import { DocxZip } from '../src/primitives/zip.js';
import { DocxDocument } from '../src/primitives/document.js';
import { bootstrapCommentParts, addComment, addCommentReply, getComments, getComment } from '../src/primitives/comments.js';

const W_NS = OOXML.W_NS;


function makeDocXml(bodyXml: string): string {
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:document xmlns:w="${W_NS}" xmlns:w14="${OOXML.W14_NS}">` +
    `<w:body>${bodyXml}</w:body>` +
    `</w:document>`
  );
}

async function makeDocxBuffer(bodyXml: string, extraFiles?: Record<string, string>): Promise<Buffer> {
  const zip = new JSZip();
  zip.file('word/document.xml', makeDocXml(bodyXml));
  if (extraFiles) {
    for (const [name, text] of Object.entries(extraFiles)) zip.file(name, text);
  }
  return (await zip.generateAsync({ type: 'nodebuffer' })) as Buffer;
}

async function loadZip(buffer: Buffer): Promise<DocxZip> {
  return DocxZip.load(buffer);
}

type CommentFixtureEntry = {
  id: number;
  author: string;
  initials: string;
  text: string;
  paraId: string;
  date?: string;
};

function makeCommentsXml(entries: CommentFixtureEntry[]): string {
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:comments xmlns:w="${W_NS}" xmlns:w14="${OOXML.W14_NS}">` +
    entries
      .map(
        (entry) =>
          `<w:comment w:id="${entry.id}" w:author="${entry.author}" w:date="${entry.date ?? '2025-01-01T00:00:00Z'}" w:initials="${entry.initials}">` +
          `<w:p w14:paraId="${entry.paraId}"><w:r><w:annotationRef/></w:r><w:r><w:t>${entry.text}</w:t></w:r></w:p>` +
          `</w:comment>`,
      )
      .join('') +
    `</w:comments>`
  );
}

function withParagraphBookmark(params: {
  bookmarkId: number;
  name: string;
  paragraphInnerXml: string;
}): string {
  return `<w:bookmarkStart w:id="${params.bookmarkId}" w:name="${params.name}"/><w:p>${params.paragraphInnerXml}</w:p><w:bookmarkEnd w:id="${params.bookmarkId}"/>`;
}

function makeCommentReferenceRun(commentId: number): string {
  return `<w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr><w:commentReference w:id="${commentId}"/></w:r>`;
}

async function loadCommentFixture(params: {
  bodyXml: string;
  comments: CommentFixtureEntry[];
}): Promise<Awaited<ReturnType<typeof getComments>>> {
  const buf = await makeDocxBuffer(params.bodyXml, { 'word/comments.xml': makeCommentsXml(params.comments) });
  const zip = await loadZip(buf);
  const docXml = await zip.readText('word/document.xml');
  const doc = parseXml(docXml);
  return getComments(zip, doc);
}

describe('comments', () => {
  describe('bootstrapCommentParts', () => {
    test('creates all required comment parts when none exist', async () => {
      let zip: DocxZip;
      let result: Awaited<ReturnType<typeof bootstrapCommentParts>>;

      {
        const buf = await makeDocxBuffer('<w:p><w:r><w:t>Hello</w:t></w:r></w:p>');
        zip = await loadZip(buf);
      }

      expect(zip.hasFile('word/comments.xml')).toBe(false);
      expect(zip.hasFile('word/commentsExtended.xml')).toBe(false);
      expect(zip.hasFile('word/people.xml')).toBe(false);
      result = await bootstrapCommentParts(zip);

      expect(result.partsCreated).toContain('word/comments.xml');
      expect(result.partsCreated).toContain('word/commentsExtended.xml');
      expect(result.partsCreated).toContain('word/people.xml');

      expect(zip.hasFile('word/comments.xml')).toBe(true);
      expect(zip.hasFile('word/commentsExtended.xml')).toBe(true);
      expect(zip.hasFile('word/people.xml')).toBe(true);
    });

    test('is idempotent — does not duplicate parts on second call', async () => {
      let zip: DocxZip;
      let first: Awaited<ReturnType<typeof bootstrapCommentParts>>;
      let second: Awaited<ReturnType<typeof bootstrapCommentParts>>;

      {
        const buf = await makeDocxBuffer('<w:p><w:r><w:t>Hello</w:t></w:r></w:p>');
        zip = await loadZip(buf);
        first = await bootstrapCommentParts(zip);
        expect(first.partsCreated.length).toBe(3);
      }

      second = await bootstrapCommentParts(zip);

      expect(second.partsCreated.length).toBe(0);
    });

    test('adds correct Content-Type overrides', async () => {
      let zip: DocxZip;

      {
        const buf = await makeDocxBuffer('<w:p><w:r><w:t>Hello</w:t></w:r></w:p>');
        zip = await loadZip(buf);
      }

      await bootstrapCommentParts(zip);

      {
        const ctXml = await zip.readText('[Content_Types].xml');
        expect(ctXml).toContain('word/comments.xml');
        expect(ctXml).toContain('word/commentsExtended.xml');
        expect(ctXml).toContain('word/people.xml');
      }
    });

    test('adds correct relationship entries', async () => {
      let zip: DocxZip;

      {
        const buf = await makeDocxBuffer('<w:p><w:r><w:t>Hello</w:t></w:r></w:p>');
        zip = await loadZip(buf);
      }

      await bootstrapCommentParts(zip);

      {
        const relsXml = await zip.readText('word/_rels/document.xml.rels');
        expect(relsXml).toContain('comments.xml');
        expect(relsXml).toContain('commentsExtended.xml');
        expect(relsXml).toContain('people.xml');
      }
    });
  });

  describe('addComment', () => {
    test('inserts commentRangeStart/commentRangeEnd markers', async () => {
      let doc: Document;
      let serialized: string;

      {
        const bodyXml = '<w:p><w:r><w:t>Hello World</w:t></w:r></w:p>';
        const buf = await makeDocxBuffer(bodyXml);
        const zip = await loadZip(buf);
        await bootstrapCommentParts(zip);
        const docXml = await zip.readText('word/document.xml');
        doc = parseXml(docXml);
        const p = doc.getElementsByTagNameNS(W_NS, W.p).item(0) as Element;

        await addComment(doc, zip, {
          paragraphEl: p,
          start: 0,
          end: 5,
          author: 'Test Author',
          text: 'A comment',
        });
      }

      serialized = serializeXml(doc);

      expect(serialized).toContain('commentRangeStart');
      expect(serialized).toContain('commentRangeEnd');
    });

    test('inserts commentReference run after range end', async () => {
      let doc: Document;
      let serialized: string;

      {
        const bodyXml = '<w:p><w:r><w:t>Hello World</w:t></w:r></w:p>';
        const buf = await makeDocxBuffer(bodyXml);
        const zip = await loadZip(buf);
        await bootstrapCommentParts(zip);
        const docXml = await zip.readText('word/document.xml');
        doc = parseXml(docXml);
        const p = doc.getElementsByTagNameNS(W_NS, W.p).item(0) as Element;

        await addComment(doc, zip, {
          paragraphEl: p,
          start: 0,
          end: 5,
          author: 'Test Author',
          text: 'A comment',
        });
      }

      serialized = serializeXml(doc);

      expect(serialized).toContain('commentReference');
    });

    test('allocates sequential comment IDs', async () => {
      let r1: Awaited<ReturnType<typeof addComment>>;
      let r2: Awaited<ReturnType<typeof addComment>>;

      {
        const bodyXml = '<w:p><w:r><w:t>Hello World Foo</w:t></w:r></w:p>';
        const buf = await makeDocxBuffer(bodyXml);
        const zip = await loadZip(buf);
        await bootstrapCommentParts(zip);
        const docXml = await zip.readText('word/document.xml');
        const doc = parseXml(docXml);
        const p = doc.getElementsByTagNameNS(W_NS, W.p).item(0) as Element;

        r1 = await addComment(doc, zip, {
          paragraphEl: p,
          start: 0,
          end: 5,
          author: 'Author A',
          text: 'First',
        });
        r2 = await addComment(doc, zip, {
          paragraphEl: p,
          start: 6,
          end: 11,
          author: 'Author B',
          text: 'Second',
        });
      }


      expect(r1.commentId).toBe(0);
      expect(r2.commentId).toBe(1);
    });

    test('comment body includes annotationRef element', async () => {
      let commentsXml: string;

      {
        const bodyXml = '<w:p><w:r><w:t>Hello</w:t></w:r></w:p>';
        const buf = await makeDocxBuffer(bodyXml);
        const zip = await loadZip(buf);
        await bootstrapCommentParts(zip);
        const docXml = await zip.readText('word/document.xml');
        const doc = parseXml(docXml);
        const p = doc.getElementsByTagNameNS(W_NS, W.p).item(0) as Element;

        await addComment(doc, zip, {
          paragraphEl: p,
          start: 0,
          end: 5,
          author: 'Test',
          text: 'Note',
        });

        commentsXml = await zip.readText('word/comments.xml');
      }


      expect(commentsXml).toContain('annotationRef');
      expect(commentsXml).toContain('Note');
    });

    test('adds author to people.xml', async () => {
      let peopleXml: string;

      {
        const bodyXml = '<w:p><w:r><w:t>Hello</w:t></w:r></w:p>';
        const buf = await makeDocxBuffer(bodyXml);
        const zip = await loadZip(buf);
        await bootstrapCommentParts(zip);
        const docXml = await zip.readText('word/document.xml');
        const doc = parseXml(docXml);
        const p = doc.getElementsByTagNameNS(W_NS, W.p).item(0) as Element;

        await addComment(doc, zip, {
          paragraphEl: p,
          start: 0,
          end: 5,
          author: 'Jane Doe',
          text: 'Hi',
        });

        peopleXml = await zip.readText('word/people.xml');
      }


      expect(peopleXml).toContain('Jane Doe');
    });
  });

  describe('addCommentReply', () => {
    test('links reply to parent via commentsExtended.xml paraIdParent', async () => {
      let reply: Awaited<ReturnType<typeof addCommentReply>>;
      let root: Awaited<ReturnType<typeof addComment>>;
      let extXml: string;

      {
        const bodyXml = '<w:p><w:r><w:t>Hello</w:t></w:r></w:p>';
        const buf = await makeDocxBuffer(bodyXml);
        const zip = await loadZip(buf);
        await bootstrapCommentParts(zip);
        const docXml = await zip.readText('word/document.xml');
        const doc = parseXml(docXml);
        const p = doc.getElementsByTagNameNS(W_NS, W.p).item(0) as Element;

        root = await addComment(doc, zip, {
          paragraphEl: p,
          start: 0,
          end: 5,
          author: 'Author',
          text: 'Root',
        });

        reply = await addCommentReply(doc, zip, {
          parentCommentId: root.commentId,
          author: 'Replier',
          text: 'Reply text',
        });

        extXml = await zip.readText('word/commentsExtended.xml');
      }


      expect(reply.parentCommentId).toBe(root.commentId);
      expect(extXml).toContain('paraIdParent');
    });

    // @conformance ECMA-376 edition 5, Part 1 § 17.13.4.5
    test('reply has a reference but no range markers in document body', async () => {
      let beforeStartCount: number;
      let beforeEndCount: number;
      let afterStartCount: number;
      let afterEndCount: number;
      let referenceCount: number;

      {
        const bodyXml = '<w:p><w:r><w:t>Hello</w:t></w:r></w:p>';
        const buf = await makeDocxBuffer(bodyXml);
        const zip = await loadZip(buf);
        await bootstrapCommentParts(zip);
        const docXml = await zip.readText('word/document.xml');
        const doc = parseXml(docXml);
        const p = doc.getElementsByTagNameNS(W_NS, W.p).item(0) as Element;

        const root = await addComment(doc, zip, {
          paragraphEl: p,
          start: 0,
          end: 5,
          author: 'Author',
          text: 'Root',
        });

        // Count range markers before reply
        const beforeXml = serializeXml(doc);
        beforeStartCount = (beforeXml.match(/commentRangeStart/g) ?? []).length;
        beforeEndCount = (beforeXml.match(/commentRangeEnd/g) ?? []).length;

        await addCommentReply(doc, zip, {
          parentCommentId: root.commentId,
          author: 'Replier',
          text: 'Reply',
        });

        // Count range markers after reply
        const afterXml = serializeXml(doc);
        afterStartCount = (afterXml.match(/commentRangeStart/g) ?? []).length;
        afterEndCount = (afterXml.match(/commentRangeEnd/g) ?? []).length;
        referenceCount = (afterXml.match(/<w:commentReference /g) ?? []).length;
      }


      expect(afterStartCount).toBe(beforeStartCount);
      expect(afterEndCount).toBe(beforeEndCount);
      expect(referenceCount).toBe(2);
    });

    test('supports multiple replies to same parent', async () => {
      let root: Awaited<ReturnType<typeof addComment>>;
      let r1: Awaited<ReturnType<typeof addCommentReply>>;
      let r2: Awaited<ReturnType<typeof addCommentReply>>;
      let commentsXml: string;

      {
        const bodyXml = '<w:p><w:r><w:t>Hello</w:t></w:r></w:p>';
        const buf = await makeDocxBuffer(bodyXml);
        const zip = await loadZip(buf);
        await bootstrapCommentParts(zip);
        const docXml = await zip.readText('word/document.xml');
        const doc = parseXml(docXml);
        const p = doc.getElementsByTagNameNS(W_NS, W.p).item(0) as Element;

        root = await addComment(doc, zip, {
          paragraphEl: p,
          start: 0,
          end: 5,
          author: 'Author',
          text: 'Root',
        });

        r1 = await addCommentReply(doc, zip, {
          parentCommentId: root.commentId,
          author: 'Reply1',
          text: 'First reply',
        });

        r2 = await addCommentReply(doc, zip, {
          parentCommentId: root.commentId,
          author: 'Reply2',
          text: 'Second reply',
        });

        commentsXml = await zip.readText('word/comments.xml');
      }


      expect(r1.commentId).not.toBe(r2.commentId);
      expect(r1.parentCommentId).toBe(root.commentId);
      expect(r2.parentCommentId).toBe(root.commentId);

      expect(commentsXml).toContain('First reply');
      expect(commentsXml).toContain('Second reply');
    });
  });

  describe('round-trip', () => {
    test('comment survives toBuffer → reload cycle', async () => {
      let commentsXml: string;

      {
        const bodyXml = '<w:p><w:r><w:t>Hello World</w:t></w:r></w:p>';
        const buf = await makeDocxBuffer(bodyXml);
        const doc = await DocxDocument.load(buf);
        doc.insertParagraphBookmarks('test_attachment');

        const { paragraphs } = doc.readParagraphs();
        expect(paragraphs.length).toBeGreaterThan(0);
        const paraId = paragraphs[0]!.id;
        expect(paraId).toBeTruthy();

        await doc.addComment({
          paragraphId: paraId,
          start: 0,
          end: 5,
          author: 'Round Trip',
          text: 'Survives reload',
        });

        const { buffer } = await doc.toBuffer();

        // Reload and verify
        const reloadedZip = await DocxZip.load(buffer);
        commentsXml = await reloadedZip.readText('word/comments.xml');
      }


      expect(commentsXml).toContain('Survives reload');
      expect(commentsXml).toContain('Round Trip');
    });

    test('DocxDocument.addComment wraps entire paragraph when start and end are omitted', async () => {
      let doc: InstanceType<typeof DocxDocument>;
      let result: Awaited<ReturnType<typeof doc.addComment>>;

      {
        const bodyXml = '<w:p><w:r><w:t>Full paragraph comment</w:t></w:r></w:p>';
        const buf = await makeDocxBuffer(bodyXml);
        doc = await DocxDocument.load(buf);
        doc.insertParagraphBookmarks('test_attachment');
      }

      {
        const { paragraphs } = doc.readParagraphs();
        const paraId = paragraphs[0]!.id;
        result = await doc.addComment({
          paragraphId: paraId,
          author: 'Wrapper Test',
          text: 'No offsets provided',
        });
      }

      {
        expect(result.commentId).toBeGreaterThanOrEqual(0);
        const { buffer } = await doc.toBuffer();
        const reloadedZip = await DocxZip.load(buffer);
        const docXml = await reloadedZip.readText('word/document.xml');
        expect(docXml).toContain('commentRangeStart');
        expect(docXml).toContain('commentRangeEnd');
        const commentsXml = await reloadedZip.readText('word/comments.xml');
        expect(commentsXml).toContain('No offsets provided');
        expect(commentsXml).toContain('Wrapper Test');
      }
    });
  });

  describe('getComments', () => {
    test('returns empty array when no comments.xml exists', async () => {
      let comments: Awaited<ReturnType<typeof getComments>>;

      {
        const buf = await makeDocxBuffer('<w:p><w:r><w:t>Hello</w:t></w:r></w:p>');
        const zip = await loadZip(buf);
        const docXml = await zip.readText('word/document.xml');
        const doc = parseXml(docXml);
        comments = await getComments(zip, doc);
      }


      expect(comments).toEqual([]);
    });

    test('reads comments written by addComment', async () => {
      let zip: DocxZip;
      let doc: Document;
      let comments: Awaited<ReturnType<typeof getComments>>;

      {
        const bodyXml = '<w:p><w:r><w:t>Hello World</w:t></w:r></w:p>';
        const buf = await makeDocxBuffer(bodyXml);
        zip = await loadZip(buf);
        await bootstrapCommentParts(zip);
        const docXml = await zip.readText('word/document.xml');
        doc = parseXml(docXml);
        const p = doc.getElementsByTagNameNS(W_NS, W.p).item(0) as Element;
        await addComment(doc, zip, {
          paragraphEl: p,
          start: 0,
          end: 5,
          author: 'Alice',
          text: 'Nice intro',
          initials: 'A',
        });
      }

      comments = await getComments(zip, doc);

      expect(comments).toHaveLength(1);

      expect(comments[0]!.id).toBe(0);

      expect(comments[0]!.author).toBe('Alice');

      expect(comments[0]!.text).toBe('Nice intro');

      expect(comments[0]!.initials).toBe('A');

      expect(comments[0]!.date).toBeTruthy();

      expect(comments[0]!.paragraphId).toBeTruthy();

      expect(comments[0]!.replies).toEqual([]);
    });

    test('reads multiple comments', async () => {
      let zip: DocxZip;
      let doc: Document;
      let comments: Awaited<ReturnType<typeof getComments>>;

      {
        const bodyXml = '<w:p><w:r><w:t>Hello World Foo</w:t></w:r></w:p>';
        const buf = await makeDocxBuffer(bodyXml);
        zip = await loadZip(buf);
        await bootstrapCommentParts(zip);
        const docXml = await zip.readText('word/document.xml');
        doc = parseXml(docXml);
        const p = doc.getElementsByTagNameNS(W_NS, W.p).item(0) as Element;
        await addComment(doc, zip, { paragraphEl: p, start: 0, end: 5, author: 'Alice', text: 'First comment' });
        await addComment(doc, zip, { paragraphEl: p, start: 6, end: 11, author: 'Bob', text: 'Second comment' });
      }

      comments = await getComments(zip, doc);

      expect(comments).toHaveLength(2);

      expect(comments[0]!.text).toBe('First comment');

      expect(comments[1]!.text).toBe('Second comment');
    });

    test('builds threaded replies from addCommentReply', async () => {
      let zip: DocxZip;
      let doc: Document;
      let comments: Awaited<ReturnType<typeof getComments>>;

      {
        const bodyXml = '<w:p><w:r><w:t>Hello</w:t></w:r></w:p>';
        const buf = await makeDocxBuffer(bodyXml);
        zip = await loadZip(buf);
        await bootstrapCommentParts(zip);
        const docXml = await zip.readText('word/document.xml');
        doc = parseXml(docXml);
        const p = doc.getElementsByTagNameNS(W_NS, W.p).item(0) as Element;
        const root = await addComment(doc, zip, { paragraphEl: p, start: 0, end: 5, author: 'Author', text: 'Root comment' });
        await addCommentReply(doc, zip, { parentCommentId: root.commentId, author: 'Replier', text: 'Reply one' });
        await addCommentReply(doc, zip, { parentCommentId: root.commentId, author: 'Replier2', text: 'Reply two' });
      }

      comments = await getComments(zip, doc);

      expect(comments).toHaveLength(1);

      expect(comments[0]!.text).toBe('Root comment');

      expect(comments[0]!.replies).toHaveLength(2);

      expect(comments[0]!.replies[0]!.text).toBe('Reply one');
      expect(comments[0]!.replies[0]!.author).toBe('Replier');

      expect(comments[0]!.replies[1]!.text).toBe('Reply two');
    });

    test('round-trip: write comments, save, reload, read back', async () => {
      let buffer: Buffer;
      let comments: Awaited<ReturnType<typeof getComments>>;

      {
        const bodyXml = '<w:p><w:r><w:t>Hello World</w:t></w:r></w:p>';
        const buf = await makeDocxBuffer(bodyXml);
        const doc = await DocxDocument.load(buf);
        doc.insertParagraphBookmarks('test_attachment');
        const { paragraphs } = doc.readParagraphs();
        const paraId = paragraphs[0]!.id;
        await doc.addComment({ paragraphId: paraId, start: 0, end: 5, author: 'RoundTrip Author', text: 'Round trip comment' });
        const replyResult = await doc.addCommentReply({ parentCommentId: 0, author: 'Reply Author', text: 'Round trip reply' });
        expect(replyResult.parentCommentId).toBe(0);
        ({ buffer } = await doc.toBuffer());
      }

      {
        const reloaded = await DocxDocument.load(buffer);
        comments = await reloaded.getComments();
      }

      expect(comments).toHaveLength(1);

      expect(comments[0]!.text).toBe('Round trip comment');

      expect(comments[0]!.author).toBe('RoundTrip Author');

      expect(comments[0]!.replies).toHaveLength(1);
      expect(comments[0]!.replies[0]!.text).toBe('Round trip reply');
    });

    test('resolves single-paragraph range metadata without changing existing fields', async () => {
      const commentText = 'Single paragraph note';
      const rangeText = 'Beta';
      let comments: Awaited<ReturnType<typeof getComments>>;

      {
        const bodyXml = withParagraphBookmark({
          bookmarkId: 101,
          name: '_bk_single_range',
          paragraphInnerXml:
            `<w:r><w:t>Alpha </w:t></w:r>` +
            `<w:commentRangeStart w:id="10"/>` +
            `<w:r><w:t>${rangeText}</w:t></w:r>` +
            `<w:commentRangeEnd w:id="10"/>` +
            makeCommentReferenceRun(10) +
            `<w:r><w:t> Gamma</w:t></w:r>`,
        });

        comments = await loadCommentFixture({
          bodyXml,
          comments: [
            { id: 10, author: 'Alice', initials: 'A', text: commentText, paraId: '00000010', date: '2025-02-01T00:00:00Z' },
          ],
        });
      }

      expect(comments).toHaveLength(1);
      expect(comments[0]!.id).toBe(10);
      expect(comments[0]!.author).toBe('Alice');
      expect(comments[0]!.date).toBe('2025-02-01T00:00:00Z');
      expect(comments[0]!.initials).toBe('A');
      expect(comments[0]!.text).toBe(commentText);
      expect(comments[0]!.paragraphId).toBe('00000010');
      expect(comments[0]!.replies).toEqual([]);
      expect(comments[0]!.anchoredParagraphId).toBe('_bk_single_range');
      expect(comments[0]!.endParagraphId).toBe('_bk_single_range');
      expect(comments[0]!.startRunIndex).toBe(1);
      expect(comments[0]!.startCharOffset).toBe(0);
      expect(comments[0]!.endRunIndex).toBe(1);
      expect(comments[0]!.endCharOffset).toBe(rangeText.length);
    });

    test('resolves multi-paragraph range metadata', async () => {
      const firstRangeText = 'First chunk';
      const secondRangeText = 'Second chunk';
      let comments: Awaited<ReturnType<typeof getComments>>;

      {
        const bodyXml =
          withParagraphBookmark({
            bookmarkId: 102,
            name: '_bk_multi_start',
            paragraphInnerXml:
              `<w:r><w:t>Lead </w:t></w:r>` +
              `<w:commentRangeStart w:id="11"/>` +
              `<w:r><w:t>${firstRangeText}</w:t></w:r>`,
          }) +
          withParagraphBookmark({
            bookmarkId: 103,
            name: '_bk_multi_end',
            paragraphInnerXml:
              `<w:r><w:t>${secondRangeText}</w:t></w:r>` +
              `<w:commentRangeEnd w:id="11"/>` +
              makeCommentReferenceRun(11) +
              `<w:r><w:t> tail</w:t></w:r>`,
          });

        comments = await loadCommentFixture({
          bodyXml,
          comments: [
            { id: 11, author: 'Bob', initials: 'B', text: 'Across paragraphs', paraId: '00000011' },
          ],
        });
      }

      expect(comments).toHaveLength(1);
      expect(comments[0]!.anchoredParagraphId).toBe('_bk_multi_start');
      expect(comments[0]!.endParagraphId).toBe('_bk_multi_end');
      expect(comments[0]!.startRunIndex).toBe(1);
      expect(comments[0]!.startCharOffset).toBe(0);
      expect(comments[0]!.endRunIndex).toBe(0);
      expect(comments[0]!.endCharOffset).toBe(secondRangeText.length);
    });

    test('resolves comment ranges across table cell boundaries', async () => {
      const leftCellRange = 'cell';
      const rightCellRange = 'Right cell';
      let comments: Awaited<ReturnType<typeof getComments>>;

      {
        const bodyXml =
          `<w:tbl><w:tr>` +
          `<w:tc>` +
          withParagraphBookmark({
            bookmarkId: 104,
            name: '_bk_table_start',
            paragraphInnerXml:
              `<w:r><w:t>Left </w:t></w:r>` +
              `<w:commentRangeStart w:id="12"/>` +
              `<w:r><w:t>${leftCellRange}</w:t></w:r>`,
          }) +
          `</w:tc>` +
          `<w:tc>` +
          withParagraphBookmark({
            bookmarkId: 105,
            name: '_bk_table_end',
            paragraphInnerXml:
              `<w:r><w:t>${rightCellRange}</w:t></w:r>` +
              `<w:commentRangeEnd w:id="12"/>` +
              makeCommentReferenceRun(12),
          }) +
          `</w:tc>` +
          `</w:tr></w:tbl>`;

        comments = await loadCommentFixture({
          bodyXml,
          comments: [
            { id: 12, author: 'Casey', initials: 'C', text: 'Cross-cell note', paraId: '00000012' },
          ],
        });
      }

      expect(comments).toHaveLength(1);
      expect(comments[0]!.anchoredParagraphId).toBe('_bk_table_start');
      expect(comments[0]!.endParagraphId).toBe('_bk_table_end');
      expect(comments[0]!.startRunIndex).toBe(1);
      expect(comments[0]!.startCharOffset).toBe(0);
      expect(comments[0]!.endRunIndex).toBe(0);
      expect(comments[0]!.endCharOffset).toBe(rightCellRange.length);
    });

    test('keeps comments when commentRangeStart is missing', async () => {
      const legacyText = 'Legacy attachment';
      let comments: Awaited<ReturnType<typeof getComments>>;

      {
        const bodyXml = withParagraphBookmark({
          bookmarkId: 106,
          name: '_bk_missing_start',
          paragraphInnerXml:
            `<w:r><w:t>${legacyText}</w:t></w:r>` +
            `<w:commentRangeEnd w:id="13"/>` +
            makeCommentReferenceRun(13),
        });

        comments = await loadCommentFixture({
          bodyXml,
          comments: [
            { id: 13, author: 'Dana', initials: 'D', text: 'Legacy comment', paraId: '00000013' },
          ],
        });
      }

      expect(comments).toHaveLength(1);
      expect(comments[0]!.anchoredParagraphId).toBeNull();
      expect(comments[0]!.startRunIndex).toBeUndefined();
      expect(comments[0]!.startCharOffset).toBeUndefined();
      expect(comments[0]!.endParagraphId).toBe('_bk_missing_start');
      expect(comments[0]!.endRunIndex).toBe(0);
      expect(comments[0]!.endCharOffset).toBe(legacyText.length);
    });

    test('falls back endParagraphId when commentRangeEnd is missing', async () => {
      let comments: Awaited<ReturnType<typeof getComments>>;

      {
        const bodyXml = withParagraphBookmark({
          bookmarkId: 107,
          name: '_bk_missing_end',
          paragraphInnerXml:
            `<w:r><w:t>Prefix </w:t></w:r>` +
            `<w:commentRangeStart w:id="14"/>` +
            `<w:r><w:t>Open range</w:t></w:r>`,
        });

        comments = await loadCommentFixture({
          bodyXml,
          comments: [
            { id: 14, author: 'Evan', initials: 'E', text: 'Open-ended comment', paraId: '00000014' },
          ],
        });
      }

      expect(comments).toHaveLength(1);
      expect(comments[0]!.anchoredParagraphId).toBe('_bk_missing_end');
      expect(comments[0]!.endParagraphId).toBe('_bk_missing_end');
      expect(comments[0]!.startRunIndex).toBe(1);
      expect(comments[0]!.startCharOffset).toBe(0);
      expect(comments[0]!.endRunIndex).toBeUndefined();
      expect(comments[0]!.endCharOffset).toBeUndefined();
    });

    test('counts every <w:r> in document order — zero-width runs do not shift the index', async () => {
      let comments: Awaited<ReturnType<typeof getComments>>;

      {
        // Layout: <r>A</r><r>(commentReference for c99 only)</r><commentRangeStart c1/><r>B</r>
        // Raw <w:r> indices in document order: 0=A, 1=zero-width-ref, 2=B.
        // The range start marker sits between run 1 and run 2 → start should be {runIndex: 2, charOffset: 0}.
        const bodyXml = withParagraphBookmark({
          bookmarkId: 200,
          name: '_bk_run_index',
          paragraphInnerXml:
            `<w:r><w:t>A</w:t></w:r>` +
            `<w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr><w:commentReference w:id="99"/></w:r>` +
            `<w:commentRangeStart w:id="1"/>` +
            `<w:r><w:t>B</w:t></w:r>` +
            `<w:commentRangeEnd w:id="1"/>` +
            makeCommentReferenceRun(1),
        });

        comments = await loadCommentFixture({
          bodyXml,
          comments: [
            { id: 1, author: 'Frank', initials: 'F', text: 'Range with empty run before it', paraId: '00000020' },
          ],
        });
      }

      expect(comments).toHaveLength(1);
      expect(comments[0]!.anchoredParagraphId).toBe('_bk_run_index');
      // Without the fix: would report startRunIndex=1 (off-by-one over the empty run).
      // With the fix: reports startRunIndex=2 — the third <w:r> in DOM order.
      expect(comments[0]!.startRunIndex).toBe(2);
      expect(comments[0]!.startCharOffset).toBe(0);
      expect(comments[0]!.endRunIndex).toBe(2);
      expect(comments[0]!.endCharOffset).toBe(1);
    });

    test('resolves comments when OOXML uses a non-w namespace prefix', async () => {
      let comments: Awaited<ReturnType<typeof getComments>>;

      {
        // Both document.xml and comments.xml use "x" for the WordprocessingML namespace.
        // Paragraph discovery must be namespace-aware, not literal-tag-name based.
        const bodyXml =
          `<x:bookmarkStart x:id="201" x:name="_bk_alt_prefix"/>` +
          `<x:p>` +
          `<x:commentRangeStart x:id="1"/>` +
          `<x:r><x:t>Hello</x:t></x:r>` +
          `<x:commentRangeEnd x:id="1"/>` +
          `<x:r><x:rPr><x:rStyle x:val="CommentReference"/></x:rPr><x:commentReference x:id="1"/></x:r>` +
          `</x:p>` +
          `<x:bookmarkEnd x:id="201"/>`;

        const docXml =
          `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
          `<x:document xmlns:x="${W_NS}" xmlns:w14="${OOXML.W14_NS}">` +
          `<x:body>${bodyXml}</x:body>` +
          `</x:document>`;

        const commentsXml =
          `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
          `<x:comments xmlns:x="${W_NS}" xmlns:w14="${OOXML.W14_NS}">` +
          `<x:comment x:id="1" x:author="Gina" x:date="2025-01-01T00:00:00Z" x:initials="G">` +
          `<x:p w14:paraId="00000021"><x:r><x:annotationRef/></x:r><x:r><x:t>Alt prefix comment</x:t></x:r></x:p>` +
          `</x:comment>` +
          `</x:comments>`;

        const zip = new JSZip();
        zip.file('word/document.xml', docXml);
        zip.file('word/comments.xml', commentsXml);
        const buf = (await zip.generateAsync({ type: 'nodebuffer' })) as Buffer;
        const dz = await loadZip(buf);
        const doc = parseXml(await dz.readText('word/document.xml'));
        comments = await getComments(dz, doc);
      }

      expect(comments).toHaveLength(1);
      expect(comments[0]!.id).toBe(1);
      expect(comments[0]!.author).toBe('Gina');
      expect(comments[0]!.text).toBe('Alt prefix comment');
      expect(comments[0]!.paragraphId).toBe('00000021');
      expect(comments[0]!.anchoredParagraphId).toBe('_bk_alt_prefix');
      expect(comments[0]!.endParagraphId).toBe('_bk_alt_prefix');
      expect(comments[0]!.startRunIndex).toBe(0);
      expect(comments[0]!.startCharOffset).toBe(0);
      expect(comments[0]!.endRunIndex).toBe(0);
      expect(comments[0]!.endCharOffset).toBe(5);
    });
  });

  describe('getComment', () => {
    test('finds a root comment by ID', async () => {
      let zip: DocxZip;
      let doc: Document;
      let found: Awaited<ReturnType<typeof getComment>>;

      {
        const bodyXml = '<w:p><w:r><w:t>Hello</w:t></w:r></w:p>';
        const buf = await makeDocxBuffer(bodyXml);
        zip = await loadZip(buf);
        await bootstrapCommentParts(zip);
        const docXml = await zip.readText('word/document.xml');
        doc = parseXml(docXml);
        const p = doc.getElementsByTagNameNS(W_NS, W.p).item(0) as Element;
        await addComment(doc, zip, { paragraphEl: p, start: 0, end: 5, author: 'FindMe', text: 'Target comment' });
      }

      found = await getComment(zip, doc, 0);

      expect(found).not.toBeNull();

      expect(found!.text).toBe('Target comment');

      expect(found!.author).toBe('FindMe');
    });

    test('finds a reply comment by ID', async () => {
      let zip: DocxZip;
      let doc: Document;
      let replyId: number;
      let found: Awaited<ReturnType<typeof getComment>>;

      {
        const bodyXml = '<w:p><w:r><w:t>Hello</w:t></w:r></w:p>';
        const buf = await makeDocxBuffer(bodyXml);
        zip = await loadZip(buf);
        await bootstrapCommentParts(zip);
        const docXml = await zip.readText('word/document.xml');
        doc = parseXml(docXml);
        const p = doc.getElementsByTagNameNS(W_NS, W.p).item(0) as Element;
        const root = await addComment(doc, zip, { paragraphEl: p, start: 0, end: 5, author: 'Root', text: 'Root' });
        const reply = await addCommentReply(doc, zip, { parentCommentId: root.commentId, author: 'Reply', text: 'Nested reply' });
        replyId = reply.commentId;
      }

      found = await getComment(zip, doc, replyId);

      expect(found).not.toBeNull();

      expect(found!.text).toBe('Nested reply');
    });

    test('returns null for non-existent ID', async () => {
      let found: Awaited<ReturnType<typeof getComment>>;

      {
        const bodyXml = '<w:p><w:r><w:t>Hello</w:t></w:r></w:p>';
        const buf = await makeDocxBuffer(bodyXml);
        const zip = await loadZip(buf);
        await bootstrapCommentParts(zip);
        const docXml = await zip.readText('word/document.xml');
        const doc = parseXml(docXml);
        found = await getComment(zip, doc, 999);
      }


      expect(found).toBeNull();
    });
  });
});

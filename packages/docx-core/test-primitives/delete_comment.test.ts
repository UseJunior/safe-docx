import { describe, expect, test } from 'vitest';
import JSZip from 'jszip';
import { parseXml, serializeXml } from '../src/primitives/xml.js';
import { OOXML, W } from '../src/primitives/namespaces.js';
import { DocxZip } from '../src/primitives/zip.js';
import {
  addComment,
  addCommentReply,
  bootstrapCommentParts,
  deleteComment,
  getComments,
} from '../src/primitives/comments.js';

const W_NS = OOXML.W_NS;

function makeDocXml(bodyXml: string): string {
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:document xmlns:w="${W_NS}" xmlns:w14="${OOXML.W14_NS}">` +
    `<w:body>${bodyXml}</w:body>` +
    `</w:document>`
  );
}

async function makeDocxBuffer(bodyXml: string): Promise<Buffer> {
  const zip = new JSZip();
  zip.file('word/document.xml', makeDocXml(bodyXml));
  return (await zip.generateAsync({ type: 'nodebuffer' })) as Buffer;
}

async function loadZip(buffer: Buffer): Promise<DocxZip> {
  return DocxZip.load(buffer);
}

describe('deleteComment OpenSpec traceability', () => {
  test
    ('Scenario: delete root comment with no replies', async () => {
      let zip!: DocxZip;
      let doc!: Document;
      let root!: Awaited<ReturnType<typeof addComment>>;

      zip = await loadZip(await makeDocxBuffer('<w:p><w:r><w:t>Hello world</w:t></w:r></w:p>'));
      await bootstrapCommentParts(zip);
      doc = parseXml(await zip.readText('word/document.xml'));

      {
        const paragraph = doc.getElementsByTagNameNS(W_NS, W.p).item(0) as Element;
        root = await addComment(doc, zip, {
          paragraphEl: paragraph,
          start: 0,
          end: 5,
          author: 'Author',
          text: 'Root comment',
        });
      }

      await deleteComment(doc, zip, { commentId: root.commentId });

      {
        const comments = await getComments(zip, doc);
        expect(comments).toEqual([]);

        const serialized = serializeXml(doc);
        expect(serialized).toContain('<w:body>');
      }
    });

  test
    ('Scenario: delete root comment cascade-deletes all descendants', async () => {
      let zip!: DocxZip;
      let doc!: Document;
      let root!: Awaited<ReturnType<typeof addComment>>;

      {
        zip = await loadZip(await makeDocxBuffer('<w:p><w:r><w:t>Hello world</w:t></w:r></w:p>'));
        await bootstrapCommentParts(zip);
        doc = parseXml(await zip.readText('word/document.xml'));
        const paragraph = doc.getElementsByTagNameNS(W_NS, W.p).item(0) as Element;

        root = await addComment(doc, zip, {
          paragraphEl: paragraph,
          start: 0,
          end: 5,
          author: 'Author',
          text: 'Root comment',
        });
        const child = await addCommentReply(doc, zip, {
          parentCommentId: root.commentId,
          author: 'Child',
          text: 'First reply',
        });
        await addCommentReply(doc, zip, {
          parentCommentId: child.commentId,
          author: 'Grandchild',
          text: 'Second reply',
        });
      }

      await deleteComment(doc, zip, { commentId: root.commentId });

      {
        const comments = await getComments(zip, doc);
        expect(comments).toEqual([]);

        const commentsXml = await zip.readText('word/comments.xml');
        expect(commentsXml).not.toContain('Root comment');
        expect(commentsXml).not.toContain('First reply');
        expect(commentsXml).not.toContain('Second reply');
      }
    });

  test
    ('Scenario: delete a leaf reply comment', async () => {
      let zip!: DocxZip;
      let doc!: Document;
      let root!: Awaited<ReturnType<typeof addComment>>;
      let leaf!: Awaited<ReturnType<typeof addCommentReply>>;

      {
        zip = await loadZip(await makeDocxBuffer('<w:p><w:r><w:t>Hello world</w:t></w:r></w:p>'));
        await bootstrapCommentParts(zip);
        doc = parseXml(await zip.readText('word/document.xml'));
        const paragraph = doc.getElementsByTagNameNS(W_NS, W.p).item(0) as Element;

        root = await addComment(doc, zip, {
          paragraphEl: paragraph,
          start: 0,
          end: 5,
          author: 'Author',
          text: 'Root comment',
        });
        leaf = await addCommentReply(doc, zip, {
          parentCommentId: root.commentId,
          author: 'Leaf',
          text: 'Leaf reply',
        });
      }

      await deleteComment(doc, zip, { commentId: leaf.commentId });

      {
        const comments = await getComments(zip, doc);
        expect(comments).toHaveLength(1);
        expect(comments[0]!.text).toBe('Root comment');
        expect(comments[0]!.replies).toEqual([]);
      }
    });

  test
    ('Scenario: delete a non-leaf reply cascades to its descendants', async () => {
      let zip!: DocxZip;
      let doc!: Document;
      let root!: Awaited<ReturnType<typeof addComment>>;
      let nonLeafReply!: Awaited<ReturnType<typeof addCommentReply>>;

      {
        zip = await loadZip(await makeDocxBuffer('<w:p><w:r><w:t>Hello world</w:t></w:r></w:p>'));
        await bootstrapCommentParts(zip);
        doc = parseXml(await zip.readText('word/document.xml'));
        const paragraph = doc.getElementsByTagNameNS(W_NS, W.p).item(0) as Element;

        root = await addComment(doc, zip, {
          paragraphEl: paragraph,
          start: 0,
          end: 5,
          author: 'Author',
          text: 'Root comment',
        });
        nonLeafReply = await addCommentReply(doc, zip, {
          parentCommentId: root.commentId,
          author: 'Reply',
          text: 'Reply level 1',
        });
        await addCommentReply(doc, zip, {
          parentCommentId: nonLeafReply.commentId,
          author: 'Reply',
          text: 'Reply level 2',
        });
      }

      await deleteComment(doc, zip, { commentId: nonLeafReply.commentId });

      {
        const comments = await getComments(zip, doc);
        expect(comments).toHaveLength(1);
        expect(comments[0]!.text).toBe('Root comment');
        expect(comments[0]!.replies).toEqual([]);
      }
    });

  test
    ('Scenario: comment not found returns error', async () => {
      let zip!: DocxZip;
      let doc!: Document;

      {
        zip = await loadZip(await makeDocxBuffer('<w:p><w:r><w:t>Hello world</w:t></w:r></w:p>'));
        await bootstrapCommentParts(zip);
        doc = parseXml(await zip.readText('word/document.xml'));
        const paragraph = doc.getElementsByTagNameNS(W_NS, W.p).item(0) as Element;
        await addComment(doc, zip, {
          paragraphEl: paragraph,
          start: 0,
          end: 5,
          author: 'Author',
          text: 'Root comment',
        });
      }

      await expect(deleteComment(doc, zip, { commentId: 999 })).rejects.toThrow(/not found/i);
    });
});

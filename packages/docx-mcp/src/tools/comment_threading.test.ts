import { describe, expect, test } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import { DocxArchive, DocxZip, OOXML, parseXml } from '@usejunior/docx-core';
import { buildSyntheticDocx, escapeXmlAttr } from '@usejunior/docx-core/testing';
import {
  assertSuccess,
  createTestSessionManager,
  createTrackedTempDir,
  registerCleanup,
} from '../testing/session-test-utils.js';
import { getComments } from './get_comments.js';
import { readFile } from './read_file.js';
import { addComment } from './add_comment.js';
import { deleteComment } from './delete_comment.js';


type Thread = { id: number; text: string; replies: Thread[] };
type ThreadedCommentFixture = {
  id: number; paragraphs: string[]; parentId?: number; rawParentParaId?: string;
  /** Omit the body range markers and the reference (#1353). */
  unanchored?: boolean;
};

function threadContents(comments: Thread[]): Thread[] {
  return comments.map(({ id, text, replies }) => ({ id, text, replies: threadContents(replies) }));
}

async function writeFixture(comments: ThreadedCommentFixture[], mgr = createTestSessionManager()) {
  const zip = await DocxZip.load(await buildSyntheticDocx({
    paragraphs: ['Discussion paragraph.'], commentOnParagraph: 0, commentAncillaryParts: true,
  }));
  // Independently author the issue #1224 shape, including anchors for replies.
  // MS-DOCX §2.5.3.1 identifies each comment and its parent by the last paragraph.
  const paragraphId = (id: number, index: number) =>
    (index === 0 ? 0x10000000 + id : 0x20000000 + id * 16 + index).toString(16).toUpperCase();
  const lastId = new Map(comments.map((comment) =>
    [comment.id, paragraphId(comment.id, comment.paragraphs.length - 1)]));
  const definitions = comments.map((comment) => `<w:comment w:id="${comment.id}" w:author="Author ${comment.id}">`
    + comment.paragraphs.map((text, index) => `<w:p w14:paraId="${paragraphId(comment.id, index)}">`
      + (index === 0 ? '<w:r><w:annotationRef/></w:r>' : '')
      + `<w:r><w:t>${escapeXmlAttr(text)}</w:t></w:r></w:p>`).join('')
    + '</w:comment>').join('');
  const extensions = comments.map((comment) => `<w15:commentEx w15:paraId="${lastId.get(comment.id)}"`
    + (comment.rawParentParaId !== undefined ? ` w15:paraIdParent="${comment.rawParentParaId}"`
      : comment.parentId === undefined ? '' : ` w15:paraIdParent="${lastId.get(comment.parentId)}"`)
    + ' w15:done="0"/>').join('');
  zip.writeText('word/comments.xml', `<w:comments xmlns:w="${OOXML.W_NS}" xmlns:w14="${OOXML.W14_NS}">${definitions}</w:comments>`);
  zip.writeText('word/commentsExtended.xml', `<w15:commentsEx xmlns:w15="${OOXML.W15_NS}">${extensions}</w15:commentsEx>`);
  const anchored = comments.filter((comment) => !comment.unanchored);
  const starts = anchored.map(({ id }) => `<w:commentRangeStart w:id="${id}"/>`).join('');
  const ends = anchored.map(({ id }) => `<w:commentRangeEnd w:id="${id}"/><w:r><w:commentReference w:id="${id}"/></w:r>`).join('');
  zip.writeText('word/document.xml', (await zip.readText('word/document.xml')).replace(
    /<w:p>.*?<\/w:p>/s, `<w:p>${starts}<w:r><w:t>Discussion paragraph.</w:t></w:r>${ends}</w:p>`,
  ));
  const dir = await createTrackedTempDir('safe-docx-comment-threading-');
  const filePath = path.join(dir, 'threaded-comments.docx');
  await fs.writeFile(filePath, await zip.toBuffer());
  return { mgr, filePath };
}

const scenarios: Array<{
  name: string;
  comments: ThreadedCommentFixture[];
  expected: Thread[];
  edges: Array<[number, number]>;
}> = [
  {
    name: 'single-paragraph parent with two replies',
    comments: [
      { id: 0, paragraphs: ['Parent comment.'] },
      { id: 1, paragraphs: ['Reply 1.'], parentId: 0 },
      { id: 2, paragraphs: ['Reply 2.'], parentId: 0 },
    ],
    expected: [{ id: 0, text: 'Parent comment.', replies: [
      { id: 1, text: 'Reply 1.', replies: [] },
      { id: 2, text: 'Reply 2.', replies: [] },
    ] }],
    edges: [[1, 0], [2, 0]],
  },
  {
    name: 'multi-paragraph parent with two replies',
    comments: [
      { id: 0, paragraphs: ['Parent paragraph 1.', 'Parent paragraph 2.'] },
      { id: 1, paragraphs: ['Reply 1.'], parentId: 0 },
      { id: 2, paragraphs: ['Reply 2.'], parentId: 0 },
    ],
    expected: [{ id: 0, text: 'Parent paragraph 1.\nParent paragraph 2.', replies: [
      { id: 1, text: 'Reply 1.', replies: [] },
      { id: 2, text: 'Reply 2.', replies: [] },
    ] }],
    edges: [[1, 0], [2, 0]],
  },
  {
    name: 'multi-paragraph reply with a nested reply and a sibling',
    comments: [
      { id: 0, paragraphs: ['Parent comment.'] },
      { id: 1, paragraphs: ['Reply paragraph 1.', 'Reply paragraph 2.'], parentId: 0 },
      { id: 2, paragraphs: ['Sibling reply.'], parentId: 0 },
      { id: 3, paragraphs: ['Nested reply.'], parentId: 1 },
    ],
    expected: [{ id: 0, text: 'Parent comment.', replies: [
      { id: 1, text: 'Reply paragraph 1.\nReply paragraph 2.', replies: [
        { id: 3, text: 'Nested reply.', replies: [] },
      ] },
      { id: 2, text: 'Sibling reply.', replies: [] },
    ] }],
    edges: [[1, 0], [3, 1], [2, 0]],
  },
];

describe('Word comment threading through MCP tools (#1224)', () => {
  registerCleanup();

  for (const scenario of scenarios) {
    test(`get_comments preserves a ${scenario.name}`, async () => {
      const fixture = await writeFixture(scenario.comments);
      const result = await getComments(fixture.mgr, { file_path: fixture.filePath });

      assertSuccess(result, 'get_comments');
      expect(threadContents(result.comments as Thread[])).toEqual(scenario.expected);
    });

    test(`read_file preserves a ${scenario.name} in TOON and JSON`, async () => {
      const fixture = await writeFixture(scenario.comments);
      const reads = await ({
        toon: await readFile(fixture.mgr, { file_path: fixture.filePath, format: 'toon' }),
        json: await readFile(fixture.mgr, { file_path: fixture.filePath, format: 'json' }),
      });

      {
        assertSuccess(reads.toon, 'read_file(toon)');
        assertSuccess(reads.json, 'read_file(json)');
        const lines = String(reads.toon.content).split('\n');
        expect(lines.filter((line) => line.startsWith('#COMMENT '))).toHaveLength(1);
        const replyEdges = lines.filter((line) => line.startsWith('#REPLY '))
          .map((line) => line.match(/^#REPLY c(\d+) -> c(\d+) /)?.slice(1).map(Number));
        expect(replyEdges).toEqual(scenario.edges);
        expect(reads.toon).not.toHaveProperty('unanchored_orphan_comments');
        expect(reads.json).not.toHaveProperty('unanchored_orphan_comments');

        const nodes = JSON.parse(String(reads.json.content)) as Array<{ comments?: Thread[] }>;
        const comments = nodes.flatMap((node) => node.comments ?? []);
        expect(threadContents(comments)).toEqual(scenario.expected);
      }
    });
  }
});

describe('MCP tools keep a reply whose thread parent cannot be resolved (#1353)', () => {
  registerCleanup();

  // Comment 1's w15:paraIdParent names no comment; comment 2 replies to it.
  const orphanThread: ThreadedCommentFixture[] = [
    { id: 0, paragraphs: ['Root paragraph 1.', 'Root paragraph 2.'] },
    { id: 1, paragraphs: ['Orphaned reply.'], rawParentParaId: 'DEADBEEF' },
    { id: 2, paragraphs: ['Reply to orphan.'], parentId: 1 },
  ];
  const expected: Thread[] = [
    { id: 0, text: 'Root paragraph 1.\nRoot paragraph 2.', replies: [] },
    { id: 1, text: 'Orphaned reply.', replies: [{ id: 2, text: 'Reply to orphan.', replies: [] }] },
  ];

  test('get_comments lists the orphan at the top level with an unresolved_thread_parent diagnostic', async () => {
    const fixture = await writeFixture(orphanThread);
    const result = await getComments(fixture.mgr, { file_path: fixture.filePath });

    {
      assertSuccess(result, 'get_comments');
      const comments = result.comments as Array<Thread & { unresolved_thread_parent?: unknown; replies: Array<{ unresolved_thread_parent?: unknown }> }>;
      expect(threadContents(comments)).toEqual(expected);
      expect(comments[1]!.unresolved_thread_parent).toEqual({ para_id_parent: 'DEADBEEF', reason: 'missing-parent' });
      expect(comments[0]!.unresolved_thread_parent).toBeUndefined();
      expect(comments[1]!.replies[0]!.unresolved_thread_parent).toBeUndefined();
      expect(JSON.stringify(comments[0])).not.toContain('unresolved_thread_parent');
    }
  });

  test('read_file shows the orphan as a #COMMENT with its reply nested in TOON and JSON', async () => {
    const fixture = await writeFixture(orphanThread);
    const reads = await ({
      toon: await readFile(fixture.mgr, { file_path: fixture.filePath, format: 'toon' }),
      json: await readFile(fixture.mgr, { file_path: fixture.filePath, format: 'json' }),
    });

    {
      assertSuccess(reads.toon, 'read_file(toon)');
      assertSuccess(reads.json, 'read_file(json)');
      const lines = String(reads.toon.content).split('\n');
      expect(lines.filter((line) => line.startsWith('#COMMENT ')).map((line) => line.match(/^#COMMENT \S+ c(\d+) /)?.[1]))
        .toEqual(['0', '1']);
      expect(lines.filter((line) => line.startsWith('#REPLY '))
        .map((line) => line.match(/^#REPLY c(\d+) -> c(\d+) /)?.slice(1).map(Number))).toEqual([[2, 1]]);

      const nodes = JSON.parse(String(reads.json.content)) as Array<{ comments?: Thread[] }>;
      expect(threadContents(nodes.flatMap((node) => node.comments ?? []))).toEqual(expected);
    }
  });
  test('read_file reports an orphan with no body anchor of its own in unanchored_orphan_comments', async () => {
    const fixture = await writeFixture(
      orphanThread.map((comment) => (comment.id === 0 ? comment : { ...comment, unanchored: true })),
    );
    const reads = await ({
      toon: await readFile(fixture.mgr, { file_path: fixture.filePath, format: 'toon' }),
      json: await readFile(fixture.mgr, { file_path: fixture.filePath, format: 'json' }),
    });

    {
      for (const [format, read] of [['toon', reads.toon], ['json', reads.json]] as const) {
        assertSuccess(read, `read_file(${format})`);
        const orphans = read.unanchored_orphan_comments as Array<Thread & { unresolved_thread_parent: unknown }>;
        expect(threadContents(orphans), format).toEqual([expected[1]]);
        expect(orphans[0]!.unresolved_thread_parent, format).toEqual({ para_id_parent: 'DEADBEEF', reason: 'missing-parent' });
      }
      const lines = String(reads.toon.content).split('\n');
      expect(lines.filter((line) => /^#(COMMENT|REPLY) /.test(line)).map((line) => line.match(/ c(\d+) /)?.[1])).toEqual(['0']);
    }
  });
  for (const [shape, unanchored, expectDocumentXml] of [
    ['without body range markers', true, false],
    ['with its own body range markers', false, true],
  ] as const) {
    test(`delete_comment on an orphan ${shape} reports word/document.xml only if markers were removed`, async () => {
      const fixture = await writeFixture(
        orphanThread.map((comment) => (comment.id === 0 ? comment : { ...comment, unanchored })),
      );
      const result = await deleteComment(fixture.mgr, { file_path: fixture.filePath, comment_id: 1 });

      {
        assertSuccess(result, 'delete_comment');
        const remaining = await getComments(fixture.mgr, { file_path: fixture.filePath });
        assertSuccess(remaining, 'get_comments');
        expect(threadContents(remaining.comments as Thread[])).toEqual([expected[0]]);
        const session = await fixture.mgr.getSessionByFilePath(fixture.filePath);
        if (!session || session.provider !== 'docx') throw new Error('Expected a DOCX session');
        const entry = session.nonRevisionManifest.find((change) => change.tool === 'delete_comment');
        expect(entry!.parts.includes('word/document.xml')).toBe(expectDocumentXml);
        expect(entry!.parts).toContain('word/comments.xml');
      }
    });
  }
});

describe('what the save report says about the reference of a reply (#2068)', () => {
  const root: ThreadedCommentFixture = { id: 0, paragraphs: ['Root.'] };

  async function replyThenDelete(comments: ThreadedCommentFixture[], defaultAiAuthor: string | null = 'AI') {
    const fixture = await writeFixture(comments, createTestSessionManager({ defaultAiAuthor }));
    const reply = await addComment(fixture.mgr, {
      file_path: fixture.filePath, parent_comment_id: 0, author: 'Reviewer', text: 'Reply.',
    });
    assertSuccess(reply, 'add_comment');
    const deleted = await deleteComment(fixture.mgr, { file_path: fixture.filePath, comment_id: reply.comment_id as number });
    assertSuccess(deleted, 'delete_comment');
    const session = await fixture.mgr.getSessionByFilePath(fixture.filePath);
    if (!session || session.provider !== 'docx') throw new Error('Expected a DOCX session');
    const archive = await DocxArchive.load((await session.doc.toBuffer()).buffer);
    return { reply, entries: session.nonRevisionManifest, body: parseXml(await archive.getDocumentXml()) };
  }

  test('with tracking on, adding the reference is a revision and removing it is not (#2085)', async () => {
    const { reply, entries, body } = await replyThenDelete([root]);

    expect(reply.warnings).toBeUndefined();
    const named = (name: string) => Array.from(body.getElementsByTagName(name));
    expect(named('w:commentReference').map((mark) => mark.getAttribute('w:id'))).toEqual(['0']);
    expect([...named('w:ins'), ...named('w:del')]).toEqual([]);
    expect(entries.map(({ tool }) => tool)).toEqual(['add_comment', 'delete_comment']);
    expect(entries[0]!.parts).not.toContain('word/document.xml');
    expect(entries[0]!.description).toContain('tracked separately');
    expect(entries[1]!.parts).toContain('word/document.xml');
    expect(entries[1]!.description).toContain('This is not a tracked change.');
  });

  test('with tracking off, the main document is listed both times', async () => {
    const { entries } = await replyThenDelete([root], null);

    expect(entries.map(({ tool }) => tool)).toEqual(['add_comment', 'delete_comment']);
    for (const { parts } of entries) expect(parts).toContain('word/document.xml');
    expect(entries[0]!.description).toContain('without tracking');
    expect(entries[1]!.description).toContain('This is not a tracked change.');
  });

  test('a reply to a comment that the main text does not refer to comes with a warning', async () => {
    const { reply } = await replyThenDelete([{ ...root, unanchored: true }]);

    expect(reply.warnings).toEqual([expect.stringContaining('Word will not show this reply')]);
  });

  test('without tracking, a reply that got no reference does not list the main document', async () => {
    const { entries } = await replyThenDelete([{ ...root, unanchored: true }], null);

    expect(entries[0]!.parts).not.toContain('word/document.xml');
    expect(entries[0]!.description).toContain('No part of the document has a reference to this thread');
  });
});

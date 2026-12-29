import path from 'node:path';
import { describe, expect, test } from 'vitest';
import {
  assertFailure,
  assertSuccess,
  openSession,
  registerCleanup,
  createTestSessionManager,
} from '../testing/session-test-utils.js';
import { getComments } from './get_comments.js';
import { addComment } from './add_comment.js';
import { deleteComment } from './delete_comment.js';
import { save } from './save.js';
import { MCP_TOOLS } from '../server.js';

type CommentNode = {
  author?: string;
  replies?: CommentNode[];
};

function commentsList(value: unknown): CommentNode[] {
  return Array.isArray(value) ? (value as CommentNode[]) : [];
}

describe('OpenSpec traceability: add-comment-delete-tool', () => {
  registerCleanup();

  test(
    'Scenario: delete root comment with no replies',
    async () => {
      const opened = await openSession(['Paragraph with a comment.']);

      const added = await addComment(opened.mgr, {
        file_path: opened.inputPath,
        target_paragraph_id: opened.firstParaId,
        author: 'Alice',
        text: 'Root comment to delete.',
      });
      assertSuccess(added, 'add_comment');

      const beforeDelete = await getComments(opened.mgr, { file_path: opened.inputPath });
      assertSuccess(beforeDelete, 'get_comments (before)');
      expect(commentsList(beforeDelete.comments)).toHaveLength(1);

      const result = await deleteComment(opened.mgr, {
        file_path: opened.inputPath,
        comment_id: added.comment_id as number,
      });
      assertSuccess(result, 'delete_comment');
      expect(result.comment_id).toBe(added.comment_id);
      expect(result.resolved_file_path).toBeTruthy();

      const afterDelete = await getComments(opened.mgr, { file_path: opened.inputPath });
      assertSuccess(afterDelete, 'get_comments (after)');
      expect(commentsList(afterDelete.comments)).toHaveLength(0);
    },
  );

  test(
    'Scenario: delete root comment cascades to all replies',
    async () => {
      const opened = await openSession(['Paragraph for cascade test.']);

      const root = await addComment(opened.mgr, {
        file_path: opened.inputPath,
        target_paragraph_id: opened.firstParaId,
        author: 'Alice',
        text: 'Root with replies.',
      });
      assertSuccess(root, 'add_comment (root)');

      const reply = await addComment(opened.mgr, {
        file_path: opened.inputPath,
        parent_comment_id: root.comment_id as number,
        author: 'Bob',
        text: 'Reply to root.',
      });
      assertSuccess(reply, 'add_comment (reply)');

      const beforeDelete = await getComments(opened.mgr, { file_path: opened.inputPath });
      assertSuccess(beforeDelete, 'get_comments (before)');
      const rootBefore = commentsList(beforeDelete.comments)[0];
      expect(rootBefore.replies).toHaveLength(1);

      const result = await deleteComment(opened.mgr, {
        file_path: opened.inputPath,
        comment_id: root.comment_id as number,
      });
      assertSuccess(result, 'delete_comment (cascade)');

      const afterDelete = await getComments(opened.mgr, { file_path: opened.inputPath });
      assertSuccess(afterDelete, 'get_comments (after)');
      expect(commentsList(afterDelete.comments)).toHaveLength(0);
    },
  );

  test(
    'Scenario: delete single leaf reply',
    async () => {
      const opened = await openSession(['Paragraph for reply delete.']);

      const root = await addComment(opened.mgr, {
        file_path: opened.inputPath,
        target_paragraph_id: opened.firstParaId,
        author: 'Alice',
        text: 'Root stays intact.',
      });
      assertSuccess(root, 'add_comment (root)');

      const reply = await addComment(opened.mgr, {
        file_path: opened.inputPath,
        parent_comment_id: root.comment_id as number,
        author: 'Bob',
        text: 'Reply to delete.',
      });
      assertSuccess(reply, 'add_comment (reply)');

      const result = await deleteComment(opened.mgr, {
        file_path: opened.inputPath,
        comment_id: reply.comment_id as number,
      });
      assertSuccess(result, 'delete_comment (reply)');

      const afterDelete = await getComments(opened.mgr, { file_path: opened.inputPath });
      assertSuccess(afterDelete, 'get_comments (after)');
      const comments = commentsList(afterDelete.comments);
      expect(comments).toHaveLength(1);
      expect(comments[0].author).toBe('Alice');
      expect(comments[0].replies).toHaveLength(0);
    },
  );

  test(
    'Scenario: delete non-leaf reply cascades to descendants',
    async () => {
      const opened = await openSession(['Paragraph for deep cascade.']);

      const root = await addComment(opened.mgr, {
        file_path: opened.inputPath,
        target_paragraph_id: opened.firstParaId,
        author: 'Alice',
        text: 'Root comment.',
      });
      assertSuccess(root, 'add_comment (root)');

      const reply1 = await addComment(opened.mgr, {
        file_path: opened.inputPath,
        parent_comment_id: root.comment_id as number,
        author: 'Bob',
        text: 'Middle reply.',
      });
      assertSuccess(reply1, 'add_comment (reply1)');

      const reply2 = await addComment(opened.mgr, {
        file_path: opened.inputPath,
        parent_comment_id: reply1.comment_id as number,
        author: 'Carol',
        text: 'Nested reply.',
      });
      assertSuccess(reply2, 'add_comment (reply2)');

      // Delete the middle reply — should cascade to reply2 but leave root intact
      const result = await deleteComment(opened.mgr, {
        file_path: opened.inputPath,
        comment_id: reply1.comment_id as number,
      });
      assertSuccess(result, 'delete_comment (non-leaf)');

      const afterDelete = await getComments(opened.mgr, { file_path: opened.inputPath });
      assertSuccess(afterDelete, 'get_comments (after)');
      const comments = commentsList(afterDelete.comments);
      expect(comments).toHaveLength(1);
      expect(comments[0].author).toBe('Alice');
      expect(comments[0].replies).toHaveLength(0);
    },
  );

  test(
    'Scenario: comment not found returns error',
    async () => {
      const opened = await openSession(['Paragraph for not-found test.']);

      const result = await deleteComment(opened.mgr, {
        file_path: opened.inputPath,
        comment_id: 999999,
      });
      assertFailure(result, 'COMMENT_NOT_FOUND', 'delete_comment');
    },
  );

  test(
    'Scenario: missing comment_id returns error',
    async () => {
      const opened = await openSession(['Paragraph for missing param.']);

      const result = await deleteComment(opened.mgr, {
        file_path: opened.inputPath,
      });
      assertFailure(result, 'MISSING_PARAMETER', 'delete_comment');
    },
  );

  test(
    'Scenario: missing file_path returns error',
    async () => {
      const mgr = createTestSessionManager();
      const result = await deleteComment(mgr, { comment_id: 0 });
      assertFailure(result, 'MISSING_FILE_PATH', 'delete_comment');
    },
  );

  test(
    'Scenario: delete_comment resolves its session from file_path',
    async () => {
      const opened = await openSession(['Paragraph for file resolution.']);

      const added = await addComment(opened.mgr, {
        file_path: opened.inputPath,
        target_paragraph_id: opened.firstParaId,
        author: 'Tester',
        text: 'File resolution comment.',
      });
      assertSuccess(added, 'add_comment');

      const result = await deleteComment(opened.mgr, {
        file_path: opened.inputPath,
        comment_id: added.comment_id as number,
      });
      assertSuccess(result, 'delete_comment (file_path)');
      expect(result.resolved_file_path).toBeTruthy();
    },
  );

  test('delete_comment tool is registered in MCP_TOOLS', async () => {
    let tool: (typeof MCP_TOOLS)[number] | undefined;
    tool = MCP_TOOLS.find((t) => t.name === 'delete_comment');
    expect(tool).toBeTruthy();
    expect(tool!.annotations.readOnlyHint).toBe(false);
    expect(tool!.annotations.destructiveHint).toBe(true);
  });
});

describe('delete_comment in a tracked session', () => {
  registerCleanup();

  // Reject All does not bring back the marks of a comment the file already
  // held, and the edit check compares them for every other tool.
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.4.4
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.4.5
  test('deletes a comment on a range of text that was already in the file', async () => {
    const opened = await openSession(['Alpha beta gamma'], { mgr: createTestSessionManager({ defaultAiAuthor: null }) });
    assertSuccess(await addComment(opened.mgr, {
      file_path: opened.inputPath, target_paragraph_id: opened.firstParaId, anchor_text: 'beta', author: 'Alice', text: 'Check',
    }));
    const commented = path.join(path.dirname(opened.inputPath), 'commented.docx');
    assertSuccess(await save(opened.mgr, { file_path: opened.inputPath, save_to_local_path: commented }));

    const mgr = createTestSessionManager({ defaultAiAuthor: 'Editor' });
    const before = await getComments(mgr, { file_path: commented });
    assertSuccess(before);
    expect(commentsList(before.comments)).toHaveLength(1);
    assertSuccess(await deleteComment(mgr, { file_path: commented, comment_id: (before.comments as Array<{ id: number }>)[0]!.id }));
    const after = await getComments(mgr, { file_path: commented });
    assertSuccess(after);
    expect(commentsList(after.comments)).toHaveLength(0);
  });
});

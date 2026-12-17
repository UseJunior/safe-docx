import { expect } from 'vitest';
import { itAllure as it } from '../../docx-core/src/testing/allure-test.js';
import { indexSourceEdits } from './source-edits.js';
import type { EditOperation } from './types.js';

it('selects the same source edit as the original search, including precedence and ties', () => {
  const paragraph = { fingerprint: 'f', style: 'Normal', originalText: 'a', revisedText: 'b' };
  const operations: EditOperation[] = [
    { ...paragraph, kind: 'inline-edit', operationId: 'first', id: 'a' },
    { ...paragraph, kind: 'inline-edit', operationId: 'second', id: 'a' },
    { ...paragraph, kind: 'inline-edit', operationId: 'inline', id: 'b' },
    { ...paragraph, kind: 'replace-source', operationId: 'replace', id: 'b', format: 'inherit-source-paragraph' },
    { ...paragraph, kind: 'delete-source', operationId: 'delete', id: 'c', format: 'inherit-source-paragraph' },
    { ...paragraph, kind: 'inline-edit', operationId: 'late', id: 'c' },
    { kind: 'insert-after', operationId: 'insert', anchorId: 'd', revisedText: 'added' },
    { kind: 'delete-table-row', operationId: 'row', anchorId: 'e' },
  ];
  const explicit = new Map(operations
    .filter(op => op.kind === 'replace-source' || op.kind === 'delete-source')
    .map(op => [op.id, op]));
  const edits = indexSourceEdits(operations);
  for (const id of ['a', 'b', 'c', 'd', 'e', 'unchanged']) {
    expect(edits.get(id)).toBe(explicit.get(id) ?? operations.find(op => 'id' in op && op.id === id));
  }
  expect(edits.size).toBe(3);
});

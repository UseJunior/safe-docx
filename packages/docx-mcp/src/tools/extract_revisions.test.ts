import { describe, expect, test } from 'vitest';
import path from 'node:path';
import fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { compareDocuments } from '@usejunior/docx-compare';
import { parseXml } from '@usejunior/docx-core';

import { extractRevisions_tool } from './extract_revisions.js';
import { openDocument } from './open_document.js';
import { replaceText } from './replace_text.js';
import { MCP_TOOLS } from '../server.js';
import {
  assertSuccess,
  assertFailure,
  registerCleanup,
  createTestSessionManager,
  createTrackedTempDir,
  openSession,
} from '../testing/session-test-utils.js';
import { makeMinimalDocx } from '../testing/docx_test_utils.js';
import { type DocxSession } from '../session/manager.js';

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const SIMPLE_FIXTURE_DIR = path.resolve(
  TEST_DIR,
  '../../../docx-compare/src/testing/fixtures/simple-word-change',
);

type RevisionSummary = {
  type?: string;
  text?: string;
  author?: string;
};

type ExtractedChange = {
  para_id?: string;
  before_text?: string;
  after_text?: string;
  revisions?: RevisionSummary[];
  comments?: unknown[];
};

type ExtractedComment = {
  author?: string;
  text?: string;
};

type ExtractRevisionsSuccess = Awaited<ReturnType<typeof extractRevisions_tool>> & {
  success: true;
  changes: ExtractedChange[];
  total_changes: number;
  has_more: boolean;
};

function asExtractRevisionsSuccess(
  result: Awaited<ReturnType<typeof extractRevisions_tool>>,
  label = 'extract_revisions',
): ExtractRevisionsSuccess {
  assertSuccess(result, label);
  return result as ExtractRevisionsSuccess;
}

function asChanges(value: unknown): ExtractedChange[] {
  return Array.isArray(value) ? (value as ExtractedChange[]) : [];
}

function asComments(value: unknown): ExtractedComment[] {
  return Array.isArray(value) ? (value as ExtractedComment[]) : [];
}

async function createRealTrackedChangesFixture(): Promise<string> {
  const [original, revised] = await Promise.all([
    fs.readFile(path.join(SIMPLE_FIXTURE_DIR, 'original.docx')),
    fs.readFile(path.join(SIMPLE_FIXTURE_DIR, 'revised.docx')),
  ]);
  const compared = await compareDocuments(original, revised);
  const tmpDir = await createTrackedTempDir('extract-revisions-real-redline-');
  const outputPath = path.join(tmpDir, 'simple-word-change.tracked.docx');
  await fs.writeFile(outputPath, compared.document);
  return outputPath;
}

describe('extract_revisions tool', () => {
      registerCleanup();

  /** @see https://github.com/UseJunior/safe-docx/issues/2166 */
  test('lists only the paragraph that a comparison deleted, not the one before it', async () => {
    const [original, revised] = await Promise.all([
      makeMinimalDocx(['Kept one.', 'Gone two.', 'Last three.']), makeMinimalDocx(['Kept one.', 'Last three.'])]);
    const redline = path.join(await createTrackedTempDir('extract-revisions-kept-paragraph-'), 'redline.docx');
    await fs.writeFile(redline, (await compareDocuments(original, revised)).document);

    const result = asExtractRevisionsSuccess(await extractRevisions_tool(createTestSessionManager(), { file_path: redline }));

    expect(asChanges(result.changes).map(({ before_text, after_text }) => [before_text, after_text])).toEqual([['Gone two.', '']]);
  });

  // ── Insertion + deletion extraction ──────────────────────────────

  test(
    'Scenario: extracting revisions from a document with insertions and deletions',
    async () => {
      const scenarioId = 'SDX-ER-001';
      const fixture = {
        baseText: 'Original',
        insertedText: 'added',
        insertedAuthor: 'Alice',
        deletedText: 'removed',
        deletedAuthor: 'Bob',
      } as const;

      const docXml = [
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
        `<w:document xmlns:w="${W_NS}">`,
        '  <w:body>',
        '    <w:p>',
        `      <w:r><w:t>${fixture.baseText}</w:t></w:r>`,
        `      <w:ins w:author="${fixture.insertedAuthor}" w:date="2024-01-01T00:00:00Z">`,
        `        <w:r><w:t> ${fixture.insertedText}</w:t></w:r>`,
        '      </w:ins>',
        `      <w:del w:author="${fixture.deletedAuthor}" w:date="2024-01-01T00:00:00Z">`,
        `        <w:r><w:delText> ${fixture.deletedText}</w:delText></w:r>`,
        '      </w:del>',
        '    </w:p>',
        '  </w:body>',
        '</w:document>',
      ].join('\n');
      const xmlDoc = parseXml(docXml);
      const paragraphCount = xmlDoc.getElementsByTagName('w:p').length;
      const insertionCount = xmlDoc.getElementsByTagName('w:ins').length;
      const deletionCount = xmlDoc.getElementsByTagName('w:del').length;
      const xmlRootElement = xmlDoc.documentElement?.nodeName ?? '';

      const expectedBefore = `${fixture.baseText} ${fixture.deletedText}`;
      const expectedAfter = `${fixture.baseText} ${fixture.insertedText}`;

      {

        const { mgr, filePath } = await openSession([], { xml: docXml });
        expect(xmlRootElement).toBe('w:document');
        expect(paragraphCount).toBeGreaterThan(0);
        expect(insertionCount).toBe(1);
        expect(deletionCount).toBe(1);

        const result = await asExtractRevisionsSuccess(await extractRevisions_tool(mgr, { file_path: filePath }));


        const changes = result.changes;
        const change = changes[0];
        const revisions = Array.isArray(change?.revisions) ? change.revisions : [];
        const insertionRevision = revisions.find((revision) => revision.type === 'INSERTION');
        const deletionRevision = revisions.find((revision) => revision.type === 'DELETION');

        expect(Number(result.total_changes ?? -1)).toBe(1);
        expect(changes).toHaveLength(1);
        expect(String(change.before_text ?? '')).toBe(expectedBefore);
        expect(String(change.before_text ?? '')).toContain(fixture.baseText);
        expect(String(change.before_text ?? '')).not.toContain(fixture.insertedText);
        expect(String(change.before_text ?? '')).toContain(fixture.deletedText);
        expect(String(change.after_text ?? '')).toBe(expectedAfter);
        expect(String(change.after_text ?? '')).toContain(fixture.baseText);
        expect(String(change.after_text ?? '')).toContain(fixture.insertedText);
        expect(String(change.after_text ?? '')).not.toContain(fixture.deletedText);

        expect(insertionRevision).toBeDefined();
        expect(String(insertionRevision?.text ?? '').trim()).toBe(fixture.insertedText);
        expect(insertionRevision?.author).toBe(fixture.insertedAuthor);

        expect(deletionRevision).toBeDefined();
        expect(String(deletionRevision?.text ?? '').trim()).toBe(fixture.deletedText);
        expect(deletionRevision?.author).toBe(fixture.deletedAuthor);
      }
    },
  );

  // ── No tracked changes ──────────────────────────────────────────

  test(
    'Scenario: [SDX-ER-002] extracting revisions from a document with no tracked changes',
    async () => {
      const scenarioId = 'SDX-ER-002';


      const { mgr, filePath } = await openSession(['Hello world', 'Second paragraph']);

      let result: ExtractRevisionsSuccess;
      {
        const raw = await extractRevisions_tool(mgr, { file_path: filePath });
        result = asExtractRevisionsSuccess(raw);
      }
      result = result!;

      expect(Number(result.total_changes ?? -1)).toBe(0);
      expect(result.changes.length).toBe(0);
      expect(Boolean(result.has_more)).toBe(false);

                },
  );

  // ── Format changes ──────────────────────────────────────────────

  test(
    'Scenario: property-only changes are included in extraction',
    async () => {
      const docXml =
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<w:document xmlns:w="${W_NS}">` +
        `<w:body>` +
          `<w:p><w:r>` +
            `<w:rPr>` +
              `<w:b/>` +
              `<w:rPrChange w:author="Carol" w:date="2024-01-01T00:00:00Z">` +
                `<w:rPr><w:i/></w:rPr>` +
              `</w:rPrChange>` +
            `</w:rPr>` +
            `<w:t>Formatted text</w:t>` +
          `</w:r></w:p>` +
        `</w:body></w:document>`;

      const { mgr, filePath } = await openSession([], { xml: docXml });

      const result = await extractRevisions_tool(mgr, { file_path: filePath });
      assertSuccess(result, 'extract_revisions');

      {
        expect(result.total_changes).toBe(1);
        const changes = asChanges(result.changes);
        expect(changes).toHaveLength(1);
        const formatRevisions = (changes[0]?.revisions ?? []).filter((r) => r.type === 'FORMAT_CHANGE');
        expect(formatRevisions.length).toBeGreaterThanOrEqual(1);
        expect(formatRevisions[0].author).toBe('Carol');
      }
    },
  );

  // ── Pagination ──────────────────────────────────────────────────

  test(
    'Scenario: paginating through revisions with offset and limit',
    async () => {
      const docXml =
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<w:document xmlns:w="${W_NS}">` +
        `<w:body>` +
          `<w:p><w:r><w:t>A</w:t></w:r><w:ins w:author="X"><w:r><w:t>1</w:t></w:r></w:ins></w:p>` +
          `<w:p><w:r><w:t>B</w:t></w:r><w:ins w:author="X"><w:r><w:t>2</w:t></w:r></w:ins></w:p>` +
          `<w:p><w:r><w:t>C</w:t></w:r><w:ins w:author="X"><w:r><w:t>3</w:t></w:r></w:ins></w:p>` +
        `</w:body></w:document>`;

      const { mgr, filePath } = await openSession([], { xml: docXml });

      const page1 = await extractRevisions_tool(mgr, { file_path: filePath, offset: 0, limit: 2 });
      assertSuccess(page1, 'page1');

      const page2 = await extractRevisions_tool(mgr, { file_path: filePath, offset: 2, limit: 2 });
      assertSuccess(page2, 'page2');

      expect(page1.total_changes).toBe(3);
      expect((asChanges(page1.changes)).length).toBe(2);
      expect(page1.has_more).toBe(true);
      expect(page2.total_changes).toBe(3);
      expect((asChanges(page2.changes)).length).toBe(1);
      expect(page2.has_more).toBe(false);
    },
  );

  // ── Session unchanged after extraction ──────────────────────────

  test(
    'Scenario: session document is unchanged after extraction',
    async () => {
      const docXml =
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<w:document xmlns:w="${W_NS}">` +
        `<w:body>` +
          `<w:p><w:r><w:t>Text</w:t></w:r><w:ins w:author="X"><w:r><w:t> added</w:t></w:r></w:ins></w:p>` +
        `</w:body></w:document>`;

      const { mgr, filePath } = await openSession([], { xml: docXml });

      let revisionBefore: unknown;
      {
        const session = (await mgr.getSessionByFilePath(filePath))!;
        revisionBefore = session.editRevision;
      }

      const result = await extractRevisions_tool(mgr, { file_path: filePath });
      assertSuccess(result, 'extract_revisions');

      {
        const session = (await mgr.getSessionByFilePath(filePath))!;
        expect(session.editRevision).toBe(revisionBefore);
        expect(result.edit_revision).toBe(revisionBefore);
      }
    },
  );

  // ── Missing session context ─────────────────────────────────────

  test(
    'Scenario: missing session context returns error',
    async () => {
      const mgr = await createTestSessionManager();

      const result = await extractRevisions_tool(mgr, {});

      assertFailure(result, 'MISSING_FILE_PATH', 'extract_revisions');
          },
  );

  // ── Validation errors ───────────────────────────────────────────

  test(
    'Scenario: invalid limit is rejected',
    async () => {
      const { mgr, filePath } = await openSession(['Hello']);

      const result = await extractRevisions_tool(mgr, { file_path: filePath, limit: 0 });
      assertFailure(result, 'INVALID_LIMIT', 'extract_revisions');

      const result2 = await extractRevisions_tool(mgr, { file_path: filePath, limit: 501 });
      assertFailure(result2, 'INVALID_LIMIT', 'extract_revisions');
    },
  );

  test(
    'Scenario: invalid offset is rejected',
    async () => {
      const { mgr, filePath } = await openSession(['Hello']);

      const result = await extractRevisions_tool(mgr, { file_path: filePath, offset: -1 });
      assertFailure(result, 'INVALID_OFFSET', 'extract_revisions');
          },
  );

  // ── Cache behavior ─────────────────────────────────────────────

  test(
    'Scenario: repeated extraction at same revision uses cache',
    async () => {
      const docXml =
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<w:document xmlns:w="${W_NS}">` +
        `<w:body>` +
          `<w:p><w:r><w:t>Text</w:t></w:r><w:ins w:author="X"><w:r><w:t> added</w:t></w:r></w:ins></w:p>` +
        `</w:body></w:document>`;

      const { mgr, filePath } = await openSession([], { xml: docXml });

      const result1 = await extractRevisions_tool(mgr, { file_path: filePath });
      assertSuccess(result1, 'first extraction');

      {
        const session = (await mgr.getSessionByFilePath(filePath)) as DocxSession;
        const cache = mgr.getExtractionCache(session);
        expect(cache).not.toBeNull();
      }

      const result2 = await extractRevisions_tool(mgr, { file_path: filePath });
      assertSuccess(result2, 'second extraction');

      expect(result2.total_changes).toBe(result1.total_changes);
    },
  );

  // ── Empty structural paragraphs ─────────────────────────────────

  test(
    'Scenario: structurally-empty inserted paragraphs are filtered out',
    async () => {
      // A paragraph with only pPr/rPr/ins (paragraph-level insertion marker)
      // and no text content — should be excluded from results.
      const docXml =
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<w:document xmlns:w="${W_NS}">` +
        `<w:body>` +
          `<w:p><w:r><w:t>Normal paragraph</w:t></w:r></w:p>` +
          `<w:p><w:pPr><w:rPr><w:ins w:id="1" w:author="Comparison" w:date="2024-01-01T00:00:00Z"/></w:rPr></w:pPr></w:p>` +
          `<w:p><w:r><w:t>Another </w:t></w:r><w:ins w:author="X"><w:r><w:t>edited</w:t></w:r></w:ins></w:p>` +
        `</w:body></w:document>`;

      const { mgr, filePath } = await openSession([], { xml: docXml });

      const result = await extractRevisions_tool(mgr, { file_path: filePath });
      assertSuccess(result, 'extract_revisions');

      {
        // Only the third paragraph (with real content changes) should appear
        expect(result.total_changes).toBe(1);
        const changes = asChanges(result.changes);
        expect(changes).toHaveLength(1);
        expect(changes[0].after_text).toContain('edited');
      }
    },
  );

  // ── Real DOCX regression guard ────────────────────────────────

  test(
    'Scenario: real DOCX redline with tracked changes extracts correctly',
    async () => {
      const fixturePath = await createRealTrackedChangesFixture();

      const mgr = createTestSessionManager();

      const opened = await openDocument(mgr, { file_path: fixturePath });
      assertSuccess(opened, 'open fixture');

      const result = await extractRevisions_tool(mgr, { file_path: fixturePath });
      assertSuccess(result, 'extract_revisions');

      const changes = asChanges(result.changes);
      const totalChanges = result.total_changes as number;

      expect(totalChanges).toBeGreaterThan(0);

      {
        const validTypes = new Set(['INSERTION', 'DELETION', 'MOVE_FROM', 'MOVE_TO', 'FORMAT_CHANGE', 'ROW_INSERTION', 'ROW_DELETION']);
        for (const c of changes) {
          expect(c.para_id).toBeTruthy();
          const revisions = c.revisions ?? [];
          expect(revisions.length).toBeGreaterThan(0);
          for (const r of revisions) {
            expect(typeof r.type).toBe('string');
            if (!r.type) continue;
            expect(validTypes.has(r.type)).toBe(true);
          }
        }
      }

      {
        expect(totalChanges).toBeGreaterThanOrEqual(changes.length);
        if (result.has_more) {
          expect(changes.length).toBe(50); // default limit
        }
      }
    },
  );

  // ── Inserted-only paragraph ────────────────────────────────────

  test(
    'Scenario: inserted-only paragraph has empty before text',
    async () => {
      const docXml =
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<w:document xmlns:w="${W_NS}">` +
        `<w:body>` +
          `<w:p><w:r><w:t>Existing</w:t></w:r></w:p>` +
          `<w:p>` +
            `<w:pPr><w:rPr><w:ins w:id="1" w:author="A" w:date="2024-01-01T00:00:00Z"/></w:rPr></w:pPr>` +
            `<w:ins w:author="A"><w:r><w:t>New paragraph</w:t></w:r></w:ins>` +
          `</w:p>` +
        `</w:body></w:document>`;

      const { mgr, filePath } = await openSession([], { xml: docXml });
      const result = await extractRevisions_tool(mgr, { file_path: filePath });
      assertSuccess(result, 'extract_revisions');

      {
        const changes = asChanges(result.changes);
        expect(changes).toHaveLength(1);
        expect(changes[0].before_text).toBe('');
        expect(changes[0].after_text).toBe('New paragraph');
      }
    },
  );

  // ── Deleted-only paragraph ────────────────────────────────────

  test(
    'Scenario: deleted-only paragraph has empty after text',
    async () => {
      const docXml =
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<w:document xmlns:w="${W_NS}">` +
        `<w:body>` +
          `<w:p><w:r><w:t>Kept</w:t></w:r></w:p>` +
          `<w:p>` +
            `<w:del w:author="A" w:date="2024-01-01T00:00:00Z">` +
              `<w:r><w:delText>Deleted paragraph</w:delText></w:r>` +
            `</w:del>` +
          `</w:p>` +
        `</w:body></w:document>`;

      const { mgr, filePath } = await openSession([], { xml: docXml });
      const result = await extractRevisions_tool(mgr, { file_path: filePath });
      assertSuccess(result, 'extract_revisions');

      {
        const changes = asChanges(result.changes);
        expect(changes).toHaveLength(1);
        expect(changes[0].before_text).toBe('Deleted paragraph');
        expect(changes[0].after_text).toBe('');
      }
    },
  );

  // ── Table cells ───────────────────────────────────────────────

  test(
    'Scenario: changed paragraphs inside table cells are extracted',
    async () => {
      const docXml =
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<w:document xmlns:w="${W_NS}">` +
        `<w:body>` +
          `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol/></w:tblGrid><w:tr><w:tc>` +
            `<w:p><w:r><w:t>Cell </w:t></w:r>` +
            `<w:ins w:author="X"><w:r><w:t>edited</w:t></w:r></w:ins></w:p>` +
          `</w:tc></w:tr></w:tbl>` +
        `</w:body></w:document>`;

      const { mgr, filePath } = await openSession([], { xml: docXml });
      const result = await extractRevisions_tool(mgr, { file_path: filePath });
      assertSuccess(result, 'extract_revisions');

      {
        expect(result.total_changes).toBe(1);
        const changes = asChanges(result.changes);
        expect(changes[0].after_text).toContain('edited');
      }
    },
  );

  // ── Comments ──────────────────────────────────────────────────

  test(
    'Scenario: extracting revisions includes associated comments',
    async () => {
      const commentsXml =
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<w:comments xmlns:w="${W_NS}" xmlns:w15="http://schemas.microsoft.com/office/word/2012/wordml">` +
          `<w:comment w:id="1" w:author="Reviewer" w:date="2024-01-01T00:00:00Z">` +
            `<w:p><w:r><w:t>Please review this change</w:t></w:r></w:p>` +
          `</w:comment>` +
        `</w:comments>`;

      const docXml =
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<w:document xmlns:w="${W_NS}">` +
        `<w:body>` +
          `<w:p>` +
            `<w:commentRangeStart w:id="1"/>` +
            `<w:r><w:t>Original</w:t></w:r>` +
            `<w:ins w:author="X"><w:r><w:t> added</w:t></w:r></w:ins>` +
            `<w:commentRangeEnd w:id="1"/>` +
            `<w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr><w:commentReference w:id="1"/></w:r>` +
          `</w:p>` +
        `</w:body></w:document>`;

      const { mgr, filePath } = await openSession([], {
          xml: docXml,
          extraFiles: { 'word/comments.xml': commentsXml },
        });

      const result = await extractRevisions_tool(mgr, { file_path: filePath });
      assertSuccess(result, 'extract_revisions');

      {
        const changes = asChanges(result.changes);
        expect(changes).toHaveLength(1);
        const comments = asComments(changes[0]?.comments);
        expect(comments.length).toBeGreaterThanOrEqual(1);
        expect(comments[0]?.author).toBe('Reviewer');
        expect(comments[0]?.text).toContain('Please review');
      }
    },
  );

  // ── Offset beyond total ───────────────────────────────────────

  test(
    'Scenario: offset beyond total returns empty page',
    async () => {
      const docXml =
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<w:document xmlns:w="${W_NS}">` +
        `<w:body>` +
          `<w:p><w:r><w:t>A</w:t></w:r><w:ins w:author="X"><w:r><w:t>1</w:t></w:r></w:ins></w:p>` +
        `</w:body></w:document>`;

      const { mgr, filePath } = await openSession([], { xml: docXml });
      const result = await extractRevisions_tool(mgr, { file_path: filePath, offset: 100 });
      assertSuccess(result, 'extract_revisions');

      expect(result.total_changes).toBe(1);
      expect((asChanges(result.changes)).length).toBe(0);
      expect(result.has_more).toBe(false);
    },
  );

  // ── Subsequent pages ──────────────────────────────────────────

  test(
    'Scenario: retrieving subsequent pages with offset',
    async () => {
      const docXml =
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<w:document xmlns:w="${W_NS}">` +
        `<w:body>` +
          `<w:p><w:r><w:t>A</w:t></w:r><w:ins w:author="X"><w:r><w:t>1</w:t></w:r></w:ins></w:p>` +
          `<w:p><w:r><w:t>B</w:t></w:r><w:ins w:author="X"><w:r><w:t>2</w:t></w:r></w:ins></w:p>` +
          `<w:p><w:r><w:t>C</w:t></w:r><w:ins w:author="X"><w:r><w:t>3</w:t></w:r></w:ins></w:p>` +
          `<w:p><w:r><w:t>D</w:t></w:r><w:ins w:author="X"><w:r><w:t>4</w:t></w:r></w:ins></w:p>` +
        `</w:body></w:document>`;

      const { mgr, filePath } = await openSession([], { xml: docXml });

      const page1 = await extractRevisions_tool(mgr, { file_path: filePath, offset: 0, limit: 2 });
      assertSuccess(page1, 'page1');

      const page2 = await extractRevisions_tool(mgr, { file_path: filePath, offset: 2, limit: 2 });
      assertSuccess(page2, 'page2');

      {
        const p1Ids = new Set((asChanges(page1.changes)).map((c) => c.para_id));
        for (const c of asChanges(page2.changes)) {
          expect(p1Ids.has(c.para_id)).toBe(false);
        }
      }
    },
  );

  // ── Cache invalidation on edit ────────────────────────────────

  test(
    'Scenario: new edit invalidates extraction cache',
    async () => {
      const inputParagraphs = ['Hello world', 'Second paragraph'];
      const replaceInstruction = {
        old_string: 'Hello world',
        new_string: 'Hi world',
        instruction: 'cache invalidation test',
      } as const;

      {
        const { mgr, filePath, firstParaId } = await openSession(inputParagraphs);

        const result1 = await extractRevisions_tool(mgr, { file_path: filePath });
        assertSuccess(result1, 'first extraction');
        const rev1 = result1.edit_revision;

        {
            const session = (await mgr.getSessionByFilePath(filePath)) as DocxSession;
            expect(mgr.getExtractionCache(session)).not.toBeNull();
          }

        const editResult = await replaceText(mgr, {
            file_path: filePath,
            target_paragraph_id: firstParaId,
            old_string: replaceInstruction.old_string,
            new_string: replaceInstruction.new_string,
            instruction: replaceInstruction.instruction,
          });
        assertSuccess(editResult, 'replace_text');

        {
            const session = (await mgr.getSessionByFilePath(filePath)) as DocxSession;
            expect(mgr.getExtractionCache(session)).toBeNull();
          }

        const result2 = await extractRevisions_tool(mgr, { file_path: filePath });
        assertSuccess(result2, 'second extraction');

        expect(result2.edit_revision).not.toBe(rev1);

      }
    },
  );

  // ── Two-file comparison then extraction ────────────────────────

  test(
    'Scenario: two-file comparison then extraction workflow',
    async () => {
      const fixturePath = await createRealTrackedChangesFixture();

      const mgr = createTestSessionManager();

      const opened = await openDocument(mgr, { file_path: fixturePath });
      assertSuccess(opened, 'open');

      const result = await extractRevisions_tool(mgr, { file_path: fixturePath });
      assertSuccess(result, 'extract_revisions');

      expect(result.total_changes).toBeGreaterThan(0);
      expect(result.changes).toBeDefined();
      expect(Array.isArray(result.changes)).toBe(true);
    },
  );

  // ── Table-row revisions (#868) ──────────────────────────────────

  test(
    'Scenario: row-level revisions are reported with their identity',
    async () => {
      const date = '2026-01-01T00:00:00Z';
      const docXml =
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<w:document xmlns:w="${W_NS}">` +
        `<w:body>` +
          `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol/><w:gridCol/></w:tblGrid>` +
            `<w:tr><w:trPr><w:del w:id="7" w:author="Reviewer" w:date="${date}"/></w:trPr>` +
              `<w:tc><w:p><w:r><w:t>Gone</w:t></w:r></w:p></w:tc>` +
              `<w:tc><w:p><w:r><w:t>Row</w:t></w:r></w:p></w:tc></w:tr>` +
            `<w:tr><w:tc><w:p><w:r><w:t>Kept</w:t></w:r></w:p></w:tc>` +
              `<w:tc><w:p><w:r><w:t>Row</w:t></w:r></w:p></w:tc></w:tr>` +
            `<w:tr><w:trPr><w:ins w:id="8" w:author="Author" w:date="${date}"/></w:trPr>` +
              `<w:tc><w:p><w:r><w:t>New</w:t></w:r></w:p></w:tc>` +
              `<w:tc><w:p><w:r><w:t>Row</w:t></w:r></w:p></w:tc></w:tr>` +
            `<w:tr><w:trPr><w:trHeight w:val="480"/>` +
              `<w:trPrChange w:id="9" w:author="Formatter" w:date="${date}"><w:trPr><w:trHeight w:val="240"/></w:trPr></w:trPrChange>` +
              `</w:trPr>` +
              `<w:tc><w:p><w:r><w:t>Taller</w:t></w:r></w:p></w:tc>` +
              `<w:tc><w:p><w:r><w:t>Row</w:t></w:r></w:p></w:tc></w:tr>` +
          `</w:tbl>` +
        `</w:body></w:document>`;

      const { mgr, filePath } = await openSession([], { xml: docXml });
      const result = await extractRevisions_tool(mgr, { file_path: filePath });
      assertSuccess(result, 'extract_revisions');
            const changes = asChanges(result.changes) as Array<ExtractedChange & { scope?: string; revisions?: Array<RevisionSummary & { id?: string; date?: string }> }>;

      {
        expect(result.total_changes).toBe(3);
        expect(changes.map((c) => c.scope)).toEqual(['row', 'row', 'row']);
        for (const change of changes) expect(change.para_id).toMatch(/^_bk_/);
      }

      expect(changes[0].revisions).toEqual([
        { type: 'ROW_DELETION', text: 'Gone\tRow', author: 'Reviewer', id: '7', date },
      ]);
      expect(changes[0].before_text).toBe('Gone\tRow');
      expect(changes[0].after_text).toBe('');

      expect(changes[1].revisions).toEqual([
        { type: 'ROW_INSERTION', text: 'New\tRow', author: 'Author', id: '8', date },
      ]);
      expect(changes[1].before_text).toBe('');
      expect(changes[1].after_text).toBe('New\tRow');

      expect(changes[2].revisions).toEqual([
        { type: 'FORMAT_CHANGE', text: '', author: 'Formatter', id: '9', date },
      ]);
      expect(changes[2].before_text).toBe('Taller\tRow');
      expect(changes[2].after_text).toBe('Taller\tRow');
    },
  );

  // ── Tool registration ───────────────────────────────────────────

  test(
    'extract_revisions tool is registered in MCP_TOOLS',
    async () => {
      const tool = MCP_TOOLS.find((t) => t.name === 'extract_revisions');
      expect(tool).toBeTruthy();
      expect(tool!.annotations.readOnlyHint).toBe(true);
      expect(tool!.annotations.destructiveHint).toBe(false);
      expect(tool!.inputSchema.properties).toHaveProperty('file_path');
      expect(tool!.inputSchema.properties).toHaveProperty('offset');
      expect(tool!.inputSchema.properties).toHaveProperty('limit');
    },
  );
});

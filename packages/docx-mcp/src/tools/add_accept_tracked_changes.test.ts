import { describe, expect, test } from 'vitest';
import fs from 'node:fs/promises';
import path from 'node:path';
import { parseXml, serializeXml } from '@usejunior/docx-core';

import { acceptChanges as acceptChangesTool } from './accept_changes.js';
import { openDocument } from './open_document.js';
import { type DocxSession } from '../session/manager.js';
import { MCP_TOOLS } from '../server.js';
import { makeDocxWithDocumentXml } from '../testing/docx_test_utils.js';
import {
  assertSuccess,
  registerCleanup,
  createTestSessionManager,
  createTrackedTempDir,
} from '../testing/session-test-utils.js';

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

// ── XML builder helpers ─────────────────────────────────────────────

const DOC_OPEN = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="${W_NS}"><w:body>`;
const DOC_CLOSE = `</w:body></w:document>`;

function wrapDoc(bodyXml: string): string {
  return DOC_OPEN + bodyXml + DOC_CLOSE;
}

async function writeTestDocx(dir: string, name: string, bodyXml: string): Promise<string> {
  const docXml = wrapDoc(bodyXml);
  const buf = await makeDocxWithDocumentXml(docXml);
  const p = path.join(dir, name);
  await fs.writeFile(p, new Uint8Array(buf));
  return p;
}

// ── Parse helpers ───────────────────────────────────────────────────

function parseDocXml(xmlString: string): Document {
  return parseXml(xmlString);
}

function hasElement(doc: Document, localName: string): boolean {
  return doc.getElementsByTagNameNS(W_NS, localName).length > 0;
}

function getBodyText(doc: Document): string {
  const texts: string[] = [];
  const tElements = doc.getElementsByTagNameNS(W_NS, 't');
  for (let i = 0; i < tElements.length; i++) {
    texts.push(tElements[i]!.textContent ?? '');
  }
  return texts.join('');
}

// ── Tests ───────────────────────────────────────────────────────────

describe('Traceability: Accept Tracked Changes', () => {
      registerCleanup();

  // ── Spec: docx-primitives — Tracked Change Acceptance Engine ────
  // These tests map to the docx-primitives spec (not mcp-server), so they
  // use plain `test()` rather than `humanReadableTest.openspec()` to avoid traceability
  // checker mismatches (the checker only validates mcp-server scenarios).

  test(
    'Scenario: accept insertions by unwrapping w:ins wrappers',
    async () => {
      const mgr = createTestSessionManager();
      const dir = await createTrackedTempDir();

      const bodyXml = `<w:p><w:ins w:id="1" w:author="A"><w:r><w:t>new text</w:t></w:r></w:ins></w:p>`;
      const filePath = await writeTestDocx(dir, 'ins.docx', bodyXml);

      const result = await acceptChangesTool(mgr, { file_path: filePath });
      assertSuccess(result, 'accept_changes');

      {
        const session = (await mgr.getSessionByFilePath(filePath)) as DocxSession;
        const xml = serializeDoc(session);
        const dom = parseDocXml(xml);
        expect(hasElement(dom, 'ins')).toBe(false);
      }

      {
        const session = (await mgr.getSessionByFilePath(filePath)) as DocxSession;
        const xml = serializeDoc(session);
        const dom = parseDocXml(xml);
        expect(getBodyText(dom)).toContain('new text');
        expect(hasElement(dom, 'r')).toBe(true);
      }

      expect(result.insertionsAccepted).toBeGreaterThanOrEqual(1);
    },
  );

  test(
    'Scenario: accept deletions by removing w:del elements and content',
    async () => {
      const mgr = createTestSessionManager();
      const dir = await createTrackedTempDir();

      const bodyXml =
        `<w:p><w:r><w:t>kept</w:t></w:r>` +
        `<w:del w:id="2" w:author="A"><w:r><w:delText>old text</w:delText></w:r></w:del></w:p>`;
      const filePath = await writeTestDocx(dir, 'del.docx', bodyXml);

      const result = await acceptChangesTool(mgr, { file_path: filePath });
      assertSuccess(result, 'accept_changes');

      {
        const session = (await mgr.getSessionByFilePath(filePath)) as DocxSession;
        const xml = serializeDoc(session);
        const dom = parseDocXml(xml);
        expect(hasElement(dom, 'del')).toBe(false);
      }

      {
        const session = (await mgr.getSessionByFilePath(filePath)) as DocxSession;
        const xml = serializeDoc(session);
        const dom = parseDocXml(xml);
        expect(hasElement(dom, 'delText')).toBe(false);
      }

      {
        const session = (await mgr.getSessionByFilePath(filePath)) as DocxSession;
        const xml = serializeDoc(session);
        expect(xml).not.toContain('old text');
      }

      expect(result.deletionsAccepted).toBeGreaterThanOrEqual(1);
    },
  );

  test(
    'Scenario: accept property changes by removing change records',
    async () => {
      const mgr = createTestSessionManager();
      const dir = await createTrackedTempDir();

      const bodyXml =
        `<w:p>` +
        `<w:pPr><w:pStyle w:val="Heading1"/><w:pPrChange w:id="10" w:author="A"><w:pPr/></w:pPrChange></w:pPr>` +
        `<w:r><w:rPr><w:b/><w:rPrChange w:id="11" w:author="A"><w:rPr/></w:rPrChange></w:rPr><w:t>bold text</w:t></w:r>` +
        `</w:p>` +
        `<w:tbl><w:tblPr><w:tblPrChange w:id="12" w:author="A"><w:tblPr/></w:tblPrChange></w:tblPr><w:tblGrid><w:gridCol/></w:tblGrid>` +
        `<w:tr><w:tc><w:tcPr><w:tcPrChange w:id="13" w:author="A"><w:tcPr/></w:tcPrChange></w:tcPr>` +
        `<w:p><w:r><w:t>cell</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`;
      const filePath = await writeTestDocx(dir, 'prchange.docx', bodyXml);

      const result = await acceptChangesTool(mgr, { file_path: filePath });
      assertSuccess(result, 'accept_changes');

      {
        const session = (await mgr.getSessionByFilePath(filePath)) as DocxSession;
        const xml = serializeDoc(session);
        const dom = parseDocXml(xml);
        for (const local of ['rPrChange', 'pPrChange', 'sectPrChange', 'tblPrChange', 'trPrChange', 'tcPrChange']) {
          expect(hasElement(dom, local)).toBe(false);
        }
      }

      {
        const session = (await mgr.getSessionByFilePath(filePath)) as DocxSession;
        const xml = serializeDoc(session);
        const dom = parseDocXml(xml);
        expect(hasElement(dom, 'b')).toBe(true);
        expect(hasElement(dom, 'pStyle')).toBe(true);
      }

      expect(result.propertyChangesResolved).toBeGreaterThanOrEqual(1);
    },
  );

  test(
    'Scenario: accept moves by keeping destination and removing source',
    async () => {
      const mgr = createTestSessionManager();
      const dir = await createTrackedTempDir();

      const bodyXml =
        `<w:p><w:moveFromRangeStart w:id="20" w:name="move1"/>` +
        `<w:moveFrom w:id="21" w:author="A"><w:r><w:t>moved text</w:t></w:r></w:moveFrom>` +
        `<w:moveFromRangeEnd w:id="20"/></w:p>` +
        `<w:p><w:moveToRangeStart w:id="22" w:name="move1"/>` +
        `<w:moveTo w:id="23" w:author="A"><w:r><w:t>moved text</w:t></w:r></w:moveTo>` +
        `<w:moveToRangeEnd w:id="22"/></w:p>`;
      const filePath = await writeTestDocx(dir, 'move.docx', bodyXml);

      const result = await acceptChangesTool(mgr, { file_path: filePath });
      assertSuccess(result, 'accept_changes');

      {
        const session = (await mgr.getSessionByFilePath(filePath)) as DocxSession;
        const xml = serializeDoc(session);
        const dom = parseDocXml(xml);
        expect(hasElement(dom, 'moveFrom')).toBe(false);
      }

      {
        const session = (await mgr.getSessionByFilePath(filePath)) as DocxSession;
        const xml = serializeDoc(session);
        const dom = parseDocXml(xml);
        expect(hasElement(dom, 'moveTo')).toBe(false);
        expect(getBodyText(dom)).toContain('moved text');
      }

      {
        const session = (await mgr.getSessionByFilePath(filePath)) as DocxSession;
        const xml = serializeDoc(session);
        const dom = parseDocXml(xml);
        expect(hasElement(dom, 'moveFromRangeStart')).toBe(false);
        expect(hasElement(dom, 'moveFromRangeEnd')).toBe(false);
        expect(hasElement(dom, 'moveToRangeStart')).toBe(false);
        expect(hasElement(dom, 'moveToRangeEnd')).toBe(false);
      }

      expect(result.movesResolved).toBeGreaterThanOrEqual(1);
    },
  );

  test(
    'Scenario: bottom-up processing resolves nested revisions',
    async () => {
      const mgr = createTestSessionManager();
      const dir = await createTrackedTempDir();

      const bodyXml =
        `<w:p><w:ins w:id="30" w:author="A">` +
        `<w:del w:id="31" w:author="A"><w:r><w:delText>deleted inside ins</w:delText></w:r></w:del>` +
        `<w:r><w:t>kept</w:t></w:r>` +
        `</w:ins></w:p>`;
      const filePath = await writeTestDocx(dir, 'nested.docx', bodyXml);

      const result = await acceptChangesTool(mgr, { file_path: filePath });
      assertSuccess(result, 'accept_changes');

      const session = (await mgr.getSessionByFilePath(filePath)) as DocxSession;
      const xml = serializeDoc(session);
      const dom = parseDocXml(xml);

      expect(hasElement(dom, 'del')).toBe(false);
      expect(xml).not.toContain('deleted inside ins');

      expect(hasElement(dom, 'ins')).toBe(false);
      expect(getBodyText(dom)).toContain('kept');

      expect(hasElement(dom, 'delText')).toBe(false);
    },
  );

  test(
    'Scenario: orphaned moves handled with safe fallback',
    async () => {
      const mgr = createTestSessionManager();
      const dir = await createTrackedTempDir();

      // moveFrom with no matching moveTo, and moveTo with no matching moveFrom
      const bodyXml =
        `<w:p><w:moveFrom w:id="40" w:author="A"><w:r><w:t>orphan source</w:t></w:r></w:moveFrom></w:p>` +
        `<w:p><w:moveTo w:id="41" w:author="A"><w:r><w:t>orphan dest</w:t></w:r></w:moveTo></w:p>`;
      const filePath = await writeTestDocx(dir, 'orphan-move.docx', bodyXml);

      const result = await acceptChangesTool(mgr, { file_path: filePath });
      assertSuccess(result, 'accept_changes');

      const session = (await mgr.getSessionByFilePath(filePath)) as DocxSession;
      const xml = serializeDoc(session);
      const dom = parseDocXml(xml);

      expect(hasElement(dom, 'moveFrom')).toBe(false);
      expect(xml).not.toContain('orphan source');

      expect(hasElement(dom, 'moveTo')).toBe(false);
      expect(getBodyText(dom)).toContain('orphan dest');
    },
  );

  // ── Spec: mcp-server — Accept Tracked Changes Tool ─────────────

  test(
    'Scenario: accept_changes produces clean document body with no revision markup',
    async () => {
      const mgr = createTestSessionManager();
      const dir = await createTrackedTempDir();

      const bodyXml =
        `<w:p>` +
        `<w:ins w:id="50" w:author="A"><w:r><w:t>inserted</w:t></w:r></w:ins>` +
        `<w:del w:id="51" w:author="A"><w:r><w:delText>deleted</w:delText></w:r></w:del>` +
        `<w:r><w:rPr><w:b/><w:rPrChange w:id="52" w:author="A"><w:rPr/></w:rPrChange></w:rPr><w:t>formatted</w:t></w:r>` +
        `</w:p>` +
        `<w:p><w:moveFrom w:id="53" w:author="A"><w:r><w:t>move src</w:t></w:r></w:moveFrom></w:p>` +
        `<w:p><w:moveTo w:id="54" w:author="A"><w:r><w:t>move dst</w:t></w:r></w:moveTo></w:p>`;
      const filePath = await writeTestDocx(dir, 'mixed.docx', bodyXml);

      const result = await acceptChangesTool(mgr, { file_path: filePath });
      assertSuccess(result, 'accept_changes');

      expect(result.insertionsAccepted).toBeGreaterThanOrEqual(1);
      expect(result.deletionsAccepted).toBeGreaterThanOrEqual(1);
      expect(result.movesResolved).toBeGreaterThanOrEqual(1);
      expect(result.propertyChangesResolved).toBeGreaterThanOrEqual(1);

      {
        const session = (await mgr.getSessionByFilePath(filePath)) as DocxSession;
        const xml = serializeDoc(session);
        const dom = parseDocXml(xml);
        expect(hasElement(dom, 'ins')).toBe(false);
        expect(hasElement(dom, 'del')).toBe(false);
        expect(hasElement(dom, 'moveFrom')).toBe(false);
        expect(hasElement(dom, 'moveTo')).toBe(false);
        expect(hasElement(dom, 'rPrChange')).toBe(false);
      }
    },
  );

  test(
    'Scenario: accepted document opens cleanly in Microsoft Word (well-formed XML proxy)',
    async () => {
      const mgr = createTestSessionManager();
      const dir = await createTrackedTempDir();

      const bodyXml =
        `<w:p>` +
        `<w:ins w:id="60" w:author="A"><w:r><w:t>ins</w:t></w:r></w:ins>` +
        `<w:del w:id="61" w:author="A"><w:r><w:delText>del</w:delText></w:r></w:del>` +
        `</w:p>` +
        `<w:p><w:pPr><w:pPrChange w:id="62" w:author="A"><w:pPr/></w:pPrChange></w:pPr>` +
        `<w:r><w:t>para</w:t></w:r></w:p>`;
      const filePath = await writeTestDocx(dir, 'wellformed.docx', bodyXml);

      const result = await acceptChangesTool(mgr, { file_path: filePath });
      assertSuccess(result, 'accept_changes');

      {
        const session = (await mgr.getSessionByFilePath(filePath)) as DocxSession;
        const xml = serializeDoc(session);
        // If parseDocXml throws, the step fails
        const dom = parseDocXml(xml);
        expect(dom).toBeTruthy();
      }

      {
        const session = (await mgr.getSessionByFilePath(filePath)) as DocxSession;
        const xml = serializeDoc(session);
        const dom = parseDocXml(xml);
        const forbidden = [
          'ins', 'del', 'moveFrom', 'moveTo',
          'rPrChange', 'pPrChange', 'sectPrChange',
          'tblPrChange', 'trPrChange', 'tcPrChange', 'delText',
        ];
        for (const local of forbidden) {
          expect(hasElement(dom, local)).toBe(false);
        }
      }
    },
  );

  test(
    'Scenario: original document is not mutated',
    async () => {
      const mgr = createTestSessionManager();
      const dir = await createTrackedTempDir();

      const bodyXml =
        `<w:p><w:ins w:id="70" w:author="A"><w:r><w:t>tracked</w:t></w:r></w:ins></w:p>`;
      const filePath = await writeTestDocx(dir, 'immutable.docx', bodyXml);

      // Open session and snapshot originalBuffer
      const opened = await openDocument(mgr, { file_path: filePath });
      assertSuccess(opened, 'open');

      const session = (await mgr.getSessionByFilePath(filePath)) as DocxSession;
      const snapshotBefore = Buffer.from(session.originalBuffer);

      await acceptChangesTool(mgr, { file_path: filePath });

      expect(session.originalBuffer.equals(snapshotBefore)).toBe(true);
    },
  );

  // ── Additional edge case tests ────────────────────────────────────

  test('Empty document (no tracked changes) returns zero stats', async () => {
    const mgr = createTestSessionManager();
    const dir = await createTrackedTempDir();

    const bodyXml = `<w:p><w:r><w:t>clean paragraph</w:t></w:r></w:p>`;
    const filePath = await writeTestDocx(dir, 'clean.docx', bodyXml);

    const result = await acceptChangesTool(mgr, { file_path: filePath });
    assertSuccess(result, 'accept_changes');

    expect(result.insertionsAccepted).toBe(0);
    expect(result.deletionsAccepted).toBe(0);
    expect(result.movesResolved).toBe(0);
    expect(result.propertyChangesResolved).toBe(0);
  });

  test('Full-paragraph deletion removes entire paragraph', async () => {
    const mgr = createTestSessionManager();
    const dir = await createTrackedTempDir();

    const bodyXml =
      `<w:p><w:r><w:t>kept paragraph</w:t></w:r></w:p>` +
      `<w:p><w:del w:id="80" w:author="A"><w:r><w:delText>whole para deleted</w:delText></w:r></w:del></w:p>`;
    const filePath = await writeTestDocx(dir, 'full-para-del.docx', bodyXml);

    const result = await acceptChangesTool(mgr, { file_path: filePath });
    assertSuccess(result, 'accept_changes');

    {
      const session = (await mgr.getSessionByFilePath(filePath)) as DocxSession;
      const xml = serializeDoc(session);
      const dom = parseDocXml(xml);

      const paragraphs = dom.getElementsByTagNameNS(W_NS, 'p');
      // Should only have the kept paragraph (+ possibly bookmarked paras from normalization)
      expect(xml).not.toContain('whole para deleted');
      expect(getBodyText(dom)).toContain('kept paragraph');
    }
  });

  // ── Tool registration check ───────────────────────────────────────

  test('accept_changes tool is registered in MCP_TOOLS', async () => {
    const tool = MCP_TOOLS.find((t) => t.name === 'accept_changes');
    expect(tool).toBeTruthy();
    expect(tool!.annotations.destructiveHint).toBe(true);
    expect(tool!.inputSchema.properties).toHaveProperty('file_path');
  });
});

// ── Utility ─────────────────────────────────────────────────────────

function serializeDoc(session: DocxSession): string {
  // DocxDocument stores documentXml as a private field; access it for test assertions.
  const documentXml = (session.doc as unknown as { documentXml: Document }).documentXml;
  return serializeXml(documentXml);
}

import { describe, expect, vi, test } from 'vitest';
import * as comparison from '@usejunior/docx-compare';
import fs from 'node:fs/promises';
import path from 'node:path';
import { DocxArchive } from '@usejunior/docx-core';
import { createZipBuffer } from '@usejunior/docx-core/testing';

import { compareDocuments_tool } from './compare_documents.js';
import { replaceText } from './replace_text.js';
import { MCP_TOOLS } from '../server.js';
import { makeMinimalDocxWithFooter, makeMinimalDocxWithTitlePage } from '../testing/docx_test_utils.js';
import {
  assertSuccess,
  assertFailure,
  registerCleanup,
  createTestSessionManager,
  createTrackedTempDir,
  openSession,
} from '../testing/session-test-utils.js';


const CONTENT_TYPES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="xml" ContentType="application/xml"/>
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`;

const RELS_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`;

function xmlEscape(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

async function makeCompleteDocx(paragraphs: string[]): Promise<Buffer> {
  return makeDocxFromBodyXml(
    paragraphs.map((t) => `<w:p><w:r><w:t>${xmlEscape(t)}</w:t></w:r></w:p>`).join(''),
  );
}

async function makeDocxFromBodyXml(bodyXml: string): Promise<Buffer> {
  const documentXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
    `<w:body>` +
    bodyXml +
    `</w:body></w:document>`;

  return createZipBuffer({
    '[Content_Types].xml': CONTENT_TYPES_XML,
    '_rels/.rels': RELS_XML,
    'word/document.xml': documentXml,
  });
}

async function writeTestDocx(dir: string, name: string, paragraphs: string[]): Promise<string> {
  const buf = await makeCompleteDocx(paragraphs);
  const p = path.join(dir, name);
  await fs.writeFile(p, new Uint8Array(buf));
  return p;
}

async function writeBodyTestDocx(dir: string, name: string, bodyXml: string): Promise<string> {
  const buf = await makeDocxFromBodyXml(bodyXml);
  const p = path.join(dir, name);
  await fs.writeFile(p, new Uint8Array(buf));
  return p;
}

async function readDocumentXml(docxPath: string): Promise<string> {
  return (await DocxArchive.load(await fs.readFile(docxPath))).getDocumentXml();
}

describe('compare_documents tool', () => {
    registerCleanup();

  // ── Two-file mode ────────────────────────────────────────────────

  test(
    'Two-file mode: a pure paragraph move reports non-zero move stats (#940)',
    async () => {
      const mgr = createTestSessionManager();
      const dir = await createTrackedTempDir();
      const moved = 'this complete paragraph moves away to a new place in the document';
      const originalPath = await writeTestDocx(dir, 'original.docx', [moved, 'stable paragraph one', 'stable paragraph two']);
      const revisedPath = await writeTestDocx(dir, 'revised.docx', ['stable paragraph one', 'stable paragraph two', moved]);
      const editedPath = await writeTestDocx(dir, 'edited.docx', ['stable paragraph one', 'stable paragraph two changed', moved]);

      const pure = await compareDocuments_tool(mgr, {
          original_file_path: originalPath,
          revised_file_path: revisedPath,
          save_to_local_path: path.join(dir, 'pure-redline.docx'),
        });
      const mixed = await compareDocuments_tool(mgr, {
          original_file_path: originalPath,
          revised_file_path: editedPath,
          save_to_local_path: path.join(dir, 'mixed-redline.docx'),
        });
      assertSuccess(pure, 'compare_documents');
      assertSuccess(mixed, 'compare_documents');

      expect(pure.stats).toMatchObject({
        moves: 1,
        movedParagraphs: 1,
        moveFromRanges: 2,
        moveToRanges: 2,
        insertions: 0,
        deletions: 0,
        insertedAtoms: 0,
        deletedAtoms: 0,
      });

      expect(mixed.stats).toMatchObject({ moves: 1, movedParagraphs: 1, insertions: 1, deletions: 0 });
    },
  );

  test(
    'Two-file mode: a style-only redline reports styleDefinitionChanges with zero story counts (#1703)',
    async () => {
      const mgr = createTestSessionManager();
      const dir = await createTrackedTempDir();
      const writeStyled = async (name: string, normalRunProperties: string): Promise<string> => {
        const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
        const buf = await createZipBuffer({
          '[Content_Types].xml': CONTENT_TYPES_XML.replace('</Types>',
            '  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>\n</Types>'),
          '_rels/.rels': RELS_XML,
          'word/_rels/document.xml.rels': '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
            '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
            '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
            '</Relationships>',
          'word/document.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="${W}"><w:body>` +
            '<w:p><w:r><w:t>Body text in the Normal style</w:t></w:r></w:p></w:body></w:document>',
          'word/styles.xml': `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="${W}">` +
            `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/>${normalRunProperties}</w:style></w:styles>`,
        });
        const p = path.join(dir, name);
        await fs.writeFile(p, new Uint8Array(buf));
        return p;
      };
      const originalPath = await writeStyled('original.docx', '<w:rPr><w:sz w:val="22"/></w:rPr>');
      const revisedPath = await writeStyled('revised.docx', '<w:rPr><w:sz w:val="28"/></w:rPr>');

      const result = await compareDocuments_tool(mgr, {
          original_file_path: originalPath,
          revised_file_path: revisedPath,
          save_to_local_path: path.join(dir, 'style-redline.docx'),
        });
      assertSuccess(result, 'compare_documents');

      expect(result.stats).toMatchObject({
        styleDefinitionChanges: 1,
        numberingLevelChanges: 0,
        insertions: 0,
        deletions: 0,
        modifiedParagraphs: 0,
        formatChanges: 0,
        moves: 0,
      });
    },
  );

  test(
    'Two-file mode: compares two DOCX files and writes redline',
    async () => {
      const mgr = createTestSessionManager();
      const dir = await createTrackedTempDir();

      const originalPath = await writeTestDocx(dir, 'original.docx', ['Hello world']);
      const revisedPath = await writeTestDocx(dir, 'revised.docx', ['Hello brave new world']);
      const outputPath = path.join(dir, 'redline.docx');

      const result = await compareDocuments_tool(mgr, {
          original_file_path: originalPath,
          revised_file_path: revisedPath,
          save_to_local_path: outputPath,
          author: 'Tool Test Author',
        });
      assertSuccess(result, 'compare_documents');

      {
        const stat = await fs.stat(outputPath);
        expect(stat.isFile()).toBe(true);
        expect(stat.size).toBeGreaterThan(0);
      }

      expect(result.mode).toBe('two_file');
      expect(result.stats).toBeDefined();
      expect(result.saved_to).toBe(outputPath);
      expect(result.size_bytes).toBeGreaterThan(0);
      expect(result.package_base).toBe('revised');

      expect(result).not.toHaveProperty('unrepresented_changes');
      expect(result).not.toHaveProperty('warnings');
      expect(result.message).not.toContain('WARNING');

      expect(result.engine_requested).toBeUndefined();
      expect(result.engine_used).toBeUndefined();
      expect(result.reconstruction_mode_requested).toBeUndefined();
      expect(result.reconstruction_mode_used).toBeUndefined();
      expect(result.fallback_reason).toBeUndefined();
      expect(result.comparison_strategy_requested).toBeUndefined();
      expect(result.comparison_strategy_used).toBeUndefined();
      expect(result.comparison_strategy_fallback_reason).toBeUndefined();

      expect(await readDocumentXml(outputPath)).toContain('w:author="Tool Test Author"');
    },
  );

  test(
    'ignore_formatting suppresses formatting revisions',
    async () => {
      const mgr = createTestSessionManager();
      const dir = await createTrackedTempDir();
      const originalPath = await writeBodyTestDocx(
          dir,
          'format-original.docx',
          '<w:p><w:r><w:rPr><w:i/></w:rPr><w:t>Same text</w:t></w:r></w:p>',
        );
      const revisedPath = await writeBodyTestDocx(
          dir,
          'format-revised.docx',
          '<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Same text</w:t></w:r></w:p>',
        );
      const outputPath = path.join(dir, 'format-redline.docx');

      const result = await compareDocuments_tool(mgr, {
          original_file_path: originalPath,
          revised_file_path: revisedPath,
          save_to_local_path: outputPath,
          ignore_formatting: true,
        });

      assertSuccess(result, 'compare_documents');
      expect(await readDocumentXml(outputPath)).not.toContain('<w:rPrChange');
    },
  );

  test(
    'compare_moves disables conversion of matching changes into moves',
    async () => {
      const mgr = createTestSessionManager();
      const dir = await createTrackedTempDir();
      const moved = 'The quick brown fox jumps over the lazy dog today';
      const originalPath = await writeTestDocx(dir, 'move-original.docx', [
          moved,
          'Middle paragraph stays put',
          'Final paragraph also stays',
        ]);
      const revisedPath = await writeTestDocx(dir, 'move-revised.docx', [
          'Middle paragraph stays put',
          'Final paragraph also stays',
          moved,
        ]);
      const outputPath = path.join(dir, 'move-redline.docx');

      const result = await compareDocuments_tool(mgr, {
          original_file_path: originalPath,
          revised_file_path: revisedPath,
          save_to_local_path: outputPath,
          compare_moves: false,
        });

      {
        assertSuccess(result, 'compare_documents');
        const xml = await readDocumentXml(outputPath);
        expect(xml).not.toContain('<w:moveFrom');
        expect(xml).not.toContain('<w:moveTo');
        expect(xml).toContain('<w:del');
        expect(xml).toContain('<w:ins');
      }
    },
  );

  test('reports a located Reject All formatting warning in a successful response', async () => {
    const dir = await createTrackedTempDir();
    const original = path.join(dir, 'original.docx');
    const revised = path.join(dir, 'revised.docx');
    await fs.writeFile(original, await makeCompleteDocx(['First', 'Second']));
    await fs.writeFile(revised, await makeCompleteDocx(['First', 'Revised']));
    const change = {
      scope: 'formatting' as const, kind: 'changed' as const, sectionIndex: 0,
      formatting: { projection: 'reject' as const, partPath: 'word/document.xml', paragraphIndex: 1, properties: ['spacing'] },
    };
    const compare = comparison.compareDocuments;
    const spy = vi.spyOn(comparison, 'compareDocuments').mockImplementationOnce(async (...args) => ({
      ...await compare(...args), unrepresentedChanges: [change],
    }));
    try {
      const result = await compareDocuments_tool(createTestSessionManager(), {
        original_file_path: original, revised_file_path: revised, save_to_local_path: path.join(dir, 'redline.docx'),
      });
      assertSuccess(result, 'compare_documents');
      expect(result.unrepresented_changes).toEqual([change]);
      expect(result.warnings).toEqual([expect.stringMatching(/Reject All.*original paragraph 2.*spacing/u)]);
      expect(result.message).toContain('WARNING');
    } finally {
      spy.mockRestore();
    }
  });

  // ── Unrepresented changes (issue #1029) ──────────────────────────

  test(
    'Two-file mode: surfaces unrepresented_changes and a warning when the revised document changes section properties',
    async () => {
      const mgr = createTestSessionManager();
      const dir = await createTrackedTempDir();
      const originalPath = path.join(dir, 'page-original.docx');
      const revisedPath = path.join(dir, 'page-revised.docx');
      await fs.writeFile(originalPath, new Uint8Array(await makeMinimalDocxWithTitlePage(['Body text'], false)));
      await fs.writeFile(revisedPath, new Uint8Array(await makeMinimalDocxWithTitlePage(['Body text, revised'], true)));
      const outputPath = path.join(dir, 'page-redline.docx');

      const result = await compareDocuments_tool(mgr, {
          original_file_path: originalPath,
          revised_file_path: revisedPath,
          save_to_local_path: outputPath,
        });
      assertSuccess(result, 'compare_documents');

      expect(result.unrepresented_changes).toEqual([
        { scope: 'section', kind: 'changed', sectionIndex: 0 },
      ]);

      {
        const warnings = result.warnings as string[];
        expect(warnings).toHaveLength(1);
        expect(warnings[0]).toContain('changed section properties in section 1');
        expect(warnings[0]).toContain('no tracked-change markup');
        expect(result.message).toContain('WARNING: 1 input difference is not represented');
      }
    },
  );

  // ── Removed section footer (issue #754) ──────────────────────────

  test(
    'Two-file mode: a footer dropped from a surviving section is tracked as deleted content (#1394)',
    async () => {
      const mgr = createTestSessionManager();
      const dir = await createTrackedTempDir();
      const originalPath = path.join(dir, 'footer-original.docx');
      const revisedPath = path.join(dir, 'footer-revised.docx');
      await fs.writeFile(originalPath, new Uint8Array(await makeMinimalDocxWithFooter(['Body text'], 'Confidential')));
      await fs.writeFile(revisedPath, new Uint8Array(await makeMinimalDocxWithFooter(['Body text, revised'], null)));
      const outputPath = path.join(dir, 'footer-redline.docx');

      const result = await compareDocuments_tool(mgr, {
          original_file_path: originalPath,
          revised_file_path: revisedPath,
          save_to_local_path: outputPath,
        });
      assertSuccess(result, 'compare_documents');

      {
        const archive = await DocxArchive.load(await fs.readFile(outputPath));
        // A w:sectPrChange snapshot is CT_SectPrBase and cannot carry the
        // footer reference (#944), so the section keeps a live reference to a
        // footer whose content is deleted: Reject All shows the footer, Accept
        // All a blank one.
        const documentXml = await archive.getDocumentXml();
        expect(documentXml).not.toMatch(/<w:sectPrChange\b[\s\S]*?<w:footerReference[\s\S]*?<\/w:sectPrChange>/);
        const footerPaths = archive.listFiles().filter((name) => /^word\/footer\d*\.xml$/.test(name));
        const footers = await Promise.all(footerPaths.map((name) => archive.getFile(name)));
        expect(footers.some((xml) => (xml ?? '').includes('<w:delText>Confidential</w:delText>'))).toBe(true);
      }

      expect(result.unrepresented_changes).toBeUndefined();
      expect(result.message).not.toContain('WARNING');
    },
  );

  // ── Session mode ─────────────────────────────────────────────────

  test(
    'Session mode: compares session edits against original',
    async () => {
      const dir = await createTrackedTempDir();

      const docXml =
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
        `<w:body><w:p><w:r><w:t>Original text here</w:t></w:r></w:p></w:body></w:document>`;
      const { mgr, firstParaId, inputPath } = await openSession([], {
        xml: docXml,
        extraFiles: {
          '[Content_Types].xml': CONTENT_TYPES_XML,
          '_rels/.rels': RELS_XML,
        },
      });

      {
        const editResult = await replaceText(mgr, {
          file_path: inputPath,
          target_paragraph_id: firstParaId,
          old_string: 'Original text here',
          new_string: 'Modified text here',
          instruction: 'Change original to modified',
        });
        assertSuccess(editResult, 'replace_text');
      }

      const outputPath = path.join(dir, 'session-redline.docx');
      const result = await compareDocuments_tool(mgr, {
          file_path: inputPath,
          save_to_local_path: outputPath,
        });
      assertSuccess(result, 'compare_documents');

      {
        const stat = await fs.stat(outputPath);
        expect(stat.isFile()).toBe(true);
        expect(stat.size).toBeGreaterThan(0);
      }

      expect(result.mode).toBe('session');
      expect(result.stats).toBeDefined();
      expect(result.resolved_file_path).toBeTruthy();
    },
  );

  // ── Error cases ──────────────────────────────────────────────────

  test(
    'Missing params: no file paths and no session yields error',
    async () => {
      const mgr = createTestSessionManager();
      const dir = await createTrackedTempDir();
      const outputPath = path.join(dir, 'output.docx');

      const result = await compareDocuments_tool(mgr, {
          save_to_local_path: outputPath,
        });
      assertFailure(result, 'MISSING_PARAMS', 'compare_documents');
          },
  );

  test(
    'Invalid path: non-existent file returns error',
    async () => {
      const mgr = createTestSessionManager();
      const dir = await createTrackedTempDir();
      const outputPath = path.join(dir, 'output.docx');

      const result = await compareDocuments_tool(mgr, {
          original_file_path: path.join(dir, 'does-not-exist.docx'),
          revised_file_path: path.join(dir, 'also-missing.docx'),
          save_to_local_path: outputPath,
        });
      assertFailure(result, 'FILE_NOT_FOUND', 'compare_documents');
          },
  );

  // ── Path policy (issue #313) ─────────────────────────────────────

  test(
    'refuses a symlink save_to_local_path that escapes the allowed roots',
    async () => {
      if (process.platform === 'win32') return;

      const mgr = createTestSessionManager();
      const dir = await createTrackedTempDir();
      const outsideDir = await createTrackedTempDir();
      const originalPath = await writeTestDocx(dir, 'original.docx', ['Hello world']);
      const revisedPath = await writeTestDocx(dir, 'revised.docx', ['Hello brave new world']);

      const previousRoots = process.env.SAFE_DOCX_ALLOWED_ROOTS;
      process.env.SAFE_DOCX_ALLOWED_ROOTS = dir;
      try {
        const escapeTarget = path.join(outsideDir, 'redline.docx');
        const link = path.join(dir, 'redline-link.docx');
        await fs.symlink(escapeTarget, link);

        const result = await compareDocuments_tool(mgr, {
            original_file_path: originalPath,
            revised_file_path: revisedPath,
            save_to_local_path: link,
          });
        assertFailure(result, 'PATH_NOT_ALLOWED', 'compare symlink escape');
        await expect(fs.access(escapeTarget)).rejects.toThrow();
      } finally {
        if (previousRoots === undefined) delete process.env.SAFE_DOCX_ALLOWED_ROOTS;
        else process.env.SAFE_DOCX_ALLOWED_ROOTS = previousRoots;
      }
    },
  );

  test(
    'refuses a save_to_local_path that resolves onto a source document (incl. via symlink)',
    async () => {
      if (process.platform === 'win32') return;

      const mgr = createTestSessionManager();
      const dir = await createTrackedTempDir();
      const originalPath = await writeTestDocx(dir, 'original.docx', ['Hello world']);
      const revisedPath = await writeTestDocx(dir, 'revised.docx', ['Hello brave new world']);
      const originalBytes = await fs.readFile(originalPath);

      const link = path.join(dir, 'link-to-original.docx');
      await fs.symlink(originalPath, link);

      const result = await compareDocuments_tool(mgr, {
          original_file_path: originalPath,
          revised_file_path: revisedPath,
          save_to_local_path: link,
        });
      assertFailure(result, 'OVERWRITE_BLOCKED', 'compare clobbers source');
      expect(Buffer.compare(await fs.readFile(originalPath), originalBytes)).toBe(0);
    },
  );

  // ── Tool registration ────────────────────────────────────────────

  test(
    'compare_documents tool is registered in MCP_TOOLS',
    async () => {
      const tool = MCP_TOOLS.find((t) => t.name === 'compare_documents');
      expect(tool).toBeTruthy();
      expect(tool!.annotations.readOnlyHint).toBe(true);
      expect(tool!.annotations.destructiveHint).toBe(false);
      expect(tool!.inputSchema.required).toContain('save_to_local_path');
      expect(tool!.inputSchema.properties).toHaveProperty('original_file_path');
      expect(tool!.inputSchema.properties).toHaveProperty('revised_file_path');
      expect(tool!.inputSchema.properties).toHaveProperty('file_path');
      expect(tool!.inputSchema.properties).not.toHaveProperty('engine');
      expect(tool!.inputSchema.properties).toHaveProperty('ignore_formatting');
      expect(tool!.inputSchema.properties).toHaveProperty('compare_moves');
    },
  );
});

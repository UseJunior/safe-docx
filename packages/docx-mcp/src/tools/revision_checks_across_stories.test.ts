import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, test } from 'vitest';

import { acceptChanges } from './accept_changes.js';
import { compareDocuments_tool } from './compare_documents.js';
import { extractRevisions_tool } from './extract_revisions.js';
import { hasTrackedChanges_tool } from './has_tracked_changes.js';
import { openDocument } from './open_document.js';
import { makeMinimalDocxWithFooter } from '../testing/docx_test_utils.js';
import {
  assertSuccess,
  createTestSessionManager,
  createTrackedTempDir,
  openSession,
  registerCleanup,
} from '../testing/session-test-utils.js';
import type { DocxSession } from '../session/manager.js';

// #1643: has_tracked_changes / extract_revisions read only the body, so a
// redline whose only changes sat in a footer, note, comment or definition
// part was reported clean.
const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const REV = (id: number) => `w:id="${id}" w:author="Editor" w:date="2026-01-01T00:00:00Z"`;
const XML_DECL = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

type Json = Record<string, any>;
type Mgr = ReturnType<typeof createTestSessionManager>;

function documentXml(body: string): string {
  return `${XML_DECL}<w:document xmlns:w="${W_NS}" xmlns:r="${R_NS}"><w:body>${body}</w:body></w:document>`;
}

function rels(entries: Array<[id: string, type: string, target: string]>): string {
  return `${XML_DECL}<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    entries.map(([id, type, target]) => `<Relationship Id="${id}" Type="${R_NS}/${type}" Target="${target}"/>`).join('') +
    '</Relationships>';
}

const PLAIN_BODY = '<w:p><w:r><w:t>Body text.</w:t></w:r></w:p>';
const TRACKED_INSERTION = `<w:ins ${REV(41)}><w:r><w:t> added</w:t></w:r></w:ins>`;

async function check(mgr: Mgr, filePath: string, include?: boolean): Promise<{ has: Json; extracted: Json }> {
  const params = include === undefined ? { file_path: filePath } : { file_path: filePath, include_definition_changes: include };
  const has = await hasTrackedChanges_tool(mgr, params) as Json;
  assertSuccess(has as { success: boolean }, 'has_tracked_changes');
  const extracted = await extractRevisions_tool(mgr, params) as Json;
  assertSuccess(extracted as { success: boolean }, 'extract_revisions');
  return { has, extracted };
}

describe('Revision checks across stories', () => {
  registerCleanup();

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  // @conformance ECMA-376 edition 5, Part 1 § 17.11.15
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.4.6
  test(
    'reports a footer-only tracked change with its part and story',
    async () => {
      const { mgr, filePath } = await openSession([], {
        xml: documentXml(`${PLAIN_BODY}<w:sectPr><w:footerReference w:type="default" r:id="rIdF1"/></w:sectPr>`),
        extraFiles: {
          'word/_rels/document.xml.rels': rels([['rIdF1', 'footer', 'footer1.xml']]),
          'word/footer1.xml': `${XML_DECL}<w:ftr xmlns:w="${W_NS}"><w:p><w:r><w:t>Page</w:t></w:r>${TRACKED_INSERTION}</w:p></w:ftr>`,
        },
      });
      const { has, extracted } = await check(mgr, filePath);

      expect(has.has_tracked_changes).toBe(true);
      expect(has.scope).toBe('all_stories');
      expect(has.parts_checked).toEqual(['word/document.xml', 'word/footer1.xml']);
      expect(has.parts_with_changes).toEqual([{ part: 'word/footer1.xml', story: 'footer', total_markers: 1 }]);
      expect(has.marker_stats.insertions).toBe(1);

      expect(extracted.total_changes).toBe(1);
      expect(extracted.parts_checked).toEqual(['word/document.xml', 'word/footer1.xml']);
      expect(extracted.changes[0]).toMatchObject({
        part: 'word/footer1.xml',
        story: 'footer',
        para_id: null,
        before_text: 'Page',
        after_text: 'Page added',
      });
      expect(extracted.changes[0].revisions[0]).toMatchObject({ type: 'INSERTION', text: ' added', id: '41' });
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  // @conformance ECMA-376 edition 5, Part 1 § 17.11.15
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.4.6
  test(
    'reports a footnote-only tracked change with its part and story',
    async () => {
      const { mgr, filePath } = await openSession([], {
        xml: documentXml('<w:p><w:r><w:t>Body text.</w:t></w:r><w:r><w:footnoteReference w:id="1"/></w:r></w:p>'),
        extraFiles: {
          'word/_rels/document.xml.rels': rels([['rIdFn', 'footnotes', 'footnotes.xml']]),
          'word/footnotes.xml': `${XML_DECL}<w:footnotes xmlns:w="${W_NS}">` +
            '<w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>' +
            `<w:footnote w:id="1"><w:p><w:r><w:t>Note</w:t></w:r>${TRACKED_INSERTION}</w:p></w:footnote>` +
            '</w:footnotes>',
        },
      });
      const { has, extracted } = await check(mgr, filePath);

      expect(has.has_tracked_changes).toBe(true);
      expect(has.parts_checked).toContain('word/footnotes.xml');
      expect(has.parts_with_changes).toEqual([{ part: 'word/footnotes.xml', story: 'footnote', total_markers: 1 }]);
      expect(extracted.changes).toHaveLength(1);
      expect(extracted.changes[0]).toMatchObject({ part: 'word/footnotes.xml', story: 'footnote', after_text: 'Note added' });
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  // @conformance ECMA-376 edition 5, Part 1 § 17.11.15
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.4.6
  test(
    'reports a comment-only tracked change with its part and story',
    async () => {
      const { mgr, filePath } = await openSession([], {
        xml: documentXml(
          '<w:p><w:commentRangeStart w:id="0"/><w:r><w:t>Body text.</w:t></w:r><w:commentRangeEnd w:id="0"/>' +
          '<w:r><w:commentReference w:id="0"/></w:r></w:p>',
        ),
        extraFiles: {
          'word/_rels/document.xml.rels': rels([['rIdC', 'comments', 'comments.xml']]),
          'word/comments.xml': `${XML_DECL}<w:comments xmlns:w="${W_NS}">` +
            `<w:comment w:id="0" w:author="Reviewer" w:date="2026-01-01T00:00:00Z"><w:p><w:r><w:t>Check</w:t></w:r>${TRACKED_INSERTION}</w:p></w:comment>` +
            '</w:comments>',
        },
      });
      const { has, extracted } = await check(mgr, filePath);

      expect(has.has_tracked_changes).toBe(true);
      expect(has.parts_with_changes).toEqual([{ part: 'word/comments.xml', story: 'comment', total_markers: 1 }]);
      expect(extracted.changes).toHaveLength(1);
      expect(extracted.changes[0]).toMatchObject({ part: 'word/comments.xml', story: 'comment', after_text: 'Check added' });
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  // @conformance ECMA-376 edition 5, Part 1 § 17.11.15
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.4.6
  test(
    'keeps body-only results and reports the body as the only part checked',
    async () => {
      const { mgr, filePath } = await openSession([], {
        xml: documentXml(
          `<w:p><w:r><w:t>Base</w:t></w:r>${TRACKED_INSERTION}` +
          `<w:del ${REV(42)}><w:r><w:delText> gone</w:delText></w:r></w:del></w:p>`,
        ),
      });
      const { has, extracted } = await check(mgr, filePath);

      expect(has).toMatchObject({
        has_tracked_changes: true,
        scope: 'all_stories',
        include_definition_changes: false,
        parts_checked: ['word/document.xml'],
        definition_parts_not_checked: [],
        definition_changes_skipped: 0,
      });
      expect(has.marker_stats).toMatchObject({ insertions: 1, deletions: 1, total_markers: 2 });
      expect(extracted.total_changes).toBe(1);
      expect(extracted.changes[0]).toMatchObject({
        part: 'word/document.xml',
        story: 'body',
        before_text: 'Base gone',
        after_text: 'Base added',
      });
      expect(extracted.changes[0].para_id).toMatch(/^_bk_/);
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  // @conformance ECMA-376 edition 5, Part 1 § 17.11.15
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.4.6
  test(
    'compare_documents on a footer-only difference yields a redline has_tracked_changes reports',
    async () => {
      const dir = await createTrackedTempDir('revision-checks-footer-compare-');
      const originalPath = path.join(dir, 'original.docx');
      const revisedPath = path.join(dir, 'revised.docx');
      const redlinePath = path.join(dir, 'redline.docx');
      await fs.writeFile(originalPath, new Uint8Array(await makeMinimalDocxWithFooter(['Same body.'], 'Draft footer')));
      await fs.writeFile(revisedPath, new Uint8Array(await makeMinimalDocxWithFooter(['Same body.'], 'Final footer')));

      const mgr = createTestSessionManager();
      const compared = await compareDocuments_tool(mgr, {
        original_file_path: originalPath,
        revised_file_path: revisedPath,
        save_to_local_path: redlinePath,
      });
      assertSuccess(compared, 'compare_documents');
      assertSuccess(await openDocument(mgr, { file_path: redlinePath }), 'open redline');

      const { has, extracted } = await check(mgr, redlinePath);
      expect(has.has_tracked_changes).toBe(true);
      expect(has.parts_with_changes.map((p: Json) => p.part)).toEqual(['word/footer1.xml']);
      expect(extracted.changes.length).toBeGreaterThan(0);
      for (const change of extracted.changes) expect(change).toMatchObject({ part: 'word/footer1.xml', story: 'footer' });
      expect(extracted.changes.map((c: Json) => c.before_text)).toContain('Draft footer');
      expect(extracted.changes.map((c: Json) => c.after_text)).toContain('Final footer');
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  // @conformance ECMA-376 edition 5, Part 1 § 17.11.15
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.4.6
  test(
    'skips a style rPrChange by default and reports it with include_definition_changes',
    async () => {
      const { mgr, filePath } = await openSession([], {
        xml: documentXml(PLAIN_BODY),
        extraFiles: {
          'word/_rels/document.xml.rels': rels([['rIdS', 'styles', 'styles.xml']]),
          'word/styles.xml': `${XML_DECL}<w:styles xmlns:w="${W_NS}">` +
            '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/>' +
            `<w:rPr><w:b/><w:rPrChange ${REV(51)}><w:rPr/></w:rPrChange></w:rPr></w:style></w:styles>`,
        },
      });

      const byDefault = await check(mgr, filePath);
      for (const response of [byDefault.has, byDefault.extracted]) {
        expect(response).toMatchObject({
          scope: 'all_stories',
          include_definition_changes: false,
          parts_checked: ['word/document.xml'],
          definition_parts_not_checked: ['word/styles.xml'],
          definition_changes_skipped: 1,
        });
      }
      expect(byDefault.has.has_tracked_changes).toBe(false);
      expect(byDefault.extracted.total_changes).toBe(0);

      const optedIn = await check(mgr, filePath, true);
      for (const response of [optedIn.has, optedIn.extracted]) {
        expect(response).toMatchObject({
          scope: 'all_stories_and_definitions',
          include_definition_changes: true,
          parts_checked: ['word/document.xml', 'word/styles.xml'],
          definition_parts_not_checked: [],
          definition_changes_skipped: 0,
        });
      }
      expect(optedIn.has.has_tracked_changes).toBe(true);
      expect(optedIn.has.marker_stats).toMatchObject({ rpr_changes: 1, property_markers: 1, total_markers: 1 });
      expect(optedIn.has.parts_with_changes).toEqual([{ part: 'word/styles.xml', story: 'style_definitions', total_markers: 1 }]);
      expect(optedIn.extracted.total_changes).toBe(1);
      expect(optedIn.extracted.changes[0]).toMatchObject({
        para_id: null,
        scope: 'definition',
        part: 'word/styles.xml',
        story: 'style_definitions',
        definition: { kind: 'style', property: 'rPr', style_id: 'Normal' },
      });
      expect(optedIn.extracted.changes[0].revisions[0]).toMatchObject({ type: 'FORMAT_CHANGE', id: '51', author: 'Editor' });
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  // @conformance ECMA-376 edition 5, Part 1 § 17.11.15
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.4.6
  test('counts table-style row and cell property changes by the container they revise', async () => {
    const { mgr, filePath } = await openSession([], {
      xml: documentXml(PLAIN_BODY),
      extraFiles: {
        'word/_rels/document.xml.rels': rels([['rIdS', 'styles', 'styles.xml']]),
        'word/styles.xml': `${XML_DECL}<w:styles xmlns:w="${W_NS}">` +
          '<w:style w:type="table" w:styleId="Grid"><w:name w:val="Grid"/>' +
          `<w:trPr><w:cantSplit/><w:trPrChange ${REV(71)}><w:trPr/></w:trPrChange></w:trPr>` +
          `<w:tcPr><w:noWrap/><w:tcPrChange ${REV(72)}><w:tcPr/></w:tcPrChange></w:tcPr>` +
          '</w:style></w:styles>',
      },
    });
    const byDefault = await check(mgr, filePath);
    expect(byDefault.has.definition_changes_skipped).toBe(2);
    const optedIn = await check(mgr, filePath, true);
    expect(optedIn.has.marker_stats).toMatchObject({ trpr_changes: 1, tcpr_changes: 1, property_markers: 2, total_markers: 2 });
    expect(optedIn.extracted.changes.map((c: Json) => c.definition)).toEqual([
      { kind: 'style', property: 'trPr', style_id: 'Grid' },
      { kind: 'style', property: 'tcPr', style_id: 'Grid' },
    ]);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  // @conformance ECMA-376 edition 5, Part 1 § 17.11.15
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.4.6
  test('reports a table-grid change in a comment or the glossary, which accept_changes resolves', async () => {
    const gridTable = '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr>' +
      `<w:tblGrid><w:gridCol w:w="4000"/><w:tblGridChange ${REV(81)}><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid></w:tblGridChange></w:tblGrid>` +
      '<w:tr><w:tc><w:p><w:r><w:t>Cell</w:t></w:r></w:p></w:tc></w:tr></w:tbl>';
    const stories: Array<[part: string, relType: string, target: string, xml: string, story: string]> = [
      ['word/comments.xml', 'comments', 'comments.xml',
        `${XML_DECL}<w:comments xmlns:w="${W_NS}"><w:comment w:id="0" w:author="Reviewer">${gridTable}<w:p/></w:comment></w:comments>`, 'comment'],
      ['word/glossary/document.xml', 'glossaryDocument', 'glossary/document.xml',
        `${XML_DECL}<w:glossaryDocument xmlns:w="${W_NS}"><w:docParts><w:docPart><w:docPartBody>${gridTable}<w:p/></w:docPartBody></w:docPart></w:docParts></w:glossaryDocument>`, 'glossary'],
    ];
    for (const [part, relType, target, xml, story] of stories) {
      const { mgr, filePath } = await openSession([], {
        xml: documentXml(PLAIN_BODY),
        extraFiles: { 'word/_rels/document.xml.rels': rels([['rIdX', relType, target]]), [part]: xml },
      });
      const { has, extracted } = await check(mgr, filePath);
      expect(has.has_tracked_changes).toBe(true);
      expect(has.marker_stats).toMatchObject({ tblgrid_changes: 1, property_markers: 1, total_markers: 1 });
      expect(has.parts_with_changes).toEqual([{ part, story, total_markers: 1 }]);
      expect(extracted.changes).toHaveLength(1);
      expect(extracted.changes[0]).toMatchObject({ scope: 'table', part, story });

      const accepted = await acceptChanges(mgr, { file_path: filePath }) as Json;
      assertSuccess(accepted as { success: boolean }, 'accept_changes');
      const after = await check(mgr, filePath);
      expect(after.has.has_tracked_changes).toBe(false);
      expect(after.extracted.total_changes).toBe(0);
    }
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  // @conformance ECMA-376 edition 5, Part 1 § 17.11.15
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.4.6
  test('reports a custom XML range in a text-box table cell, whether accept clears it or leaves it in place', async () => {
    const inTextBoxCell = (cellContent: string) =>
      `<w:p><w:r><w:t>Outer</w:t></w:r><w:r><w:pict><w:txbxContent><w:tbl><w:tr><w:tc>${cellContent}</w:tc></w:tr></w:tbl><w:p/></w:txbxContent></w:pict></w:r></w:p>`;
    // Encloses a custom XML container: accept unwraps it and drops the markers.
    const clears = `<w:customXmlInsRangeStart ${REV(91)}/><w:customXml w:element="x"><w:p><w:r><w:t>Tagged</w:t></w:r></w:p></w:customXml><w:customXmlInsRangeEnd w:id="91"/>`;
    // Encloses no container: accept leaves the range in place.
    const stays = `<w:customXmlInsRangeStart ${REV(92)}/><w:p><w:r><w:t>Plain</w:t></w:r></w:p><w:customXmlInsRangeEnd w:id="92"/>`;
    for (const [content, remainsAfterAccept] of [[clears, false], [stays, true]] as const) {
      for (const where of ['body', 'comment'] as const) {
        const opened = where === 'body'
          ? await openSession([], { xml: documentXml(inTextBoxCell(content)) })
          : await openSession([], {
            xml: documentXml(PLAIN_BODY),
            extraFiles: {
              'word/_rels/document.xml.rels': rels([['rIdC', 'comments', 'comments.xml']]),
              'word/comments.xml': `${XML_DECL}<w:comments xmlns:w="${W_NS}"><w:comment w:id="0" w:author="R">${inTextBoxCell(content)}</w:comment></w:comments>`,
            },
          });
        const before = await check(opened.mgr, opened.filePath);
        expect(before.has.marker_stats.custom_xml_range_revisions).toBe(1);
        expect(before.extracted.changes.map((c: Json) => c.scope)).toEqual(['range']);
        assertSuccess(await acceptChanges(opened.mgr, { file_path: opened.filePath }) as { success: boolean }, 'accept_changes');
        const after = await check(opened.mgr, opened.filePath);
        expect(after.has.has_tracked_changes).toBe(remainsAfterAccept);
        expect(after.extracted.total_changes).toBe(remainsAfterAccept ? 1 : 0);
      }
    }
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  // @conformance ECMA-376 edition 5, Part 1 § 17.11.15
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.4.6
  test('reports block-level insertion and move wrappers outside any paragraph, cleared by accept', async () => {
    const blockContent = `<w:ins ${REV(93)}><w:r><w:t>Loose</w:t></w:r></w:ins><w:moveTo ${REV(94)}><w:r><w:t>Moved</w:t></w:r></w:moveTo><w:p><w:r><w:t>Plain</w:t></w:r></w:p>`;
    for (const where of ['body', 'comment'] as const) {
      const opened = where === 'body'
        ? await openSession([], { xml: documentXml(blockContent) })
        : await openSession([], {
          xml: documentXml(PLAIN_BODY),
          extraFiles: {
            'word/_rels/document.xml.rels': rels([['rIdC', 'comments', 'comments.xml']]),
            'word/comments.xml': `${XML_DECL}<w:comments xmlns:w="${W_NS}"><w:comment w:id="0" w:author="R">${blockContent}</w:comment></w:comments>`,
          },
        });
      const before = await check(opened.mgr, opened.filePath);
      expect(before.has.marker_stats).toMatchObject({ insertions: 1, move_to: 1, total_markers: 2 });
      expect(before.extracted.changes.map((c: Json) => [c.scope, c.revisions[0].type, c.revisions[0].text])).toEqual([
        ['block', 'INSERTION', 'Loose'],
        ['block', 'MOVE_TO', 'Moved'],
      ]);
      assertSuccess(await acceptChanges(opened.mgr, { file_path: opened.filePath }) as { success: boolean }, 'accept_changes');
      const after = await check(opened.mgr, opened.filePath);
      expect(after.has.has_tracked_changes).toBe(false);
      expect(after.extracted.total_changes).toBe(0);
    }
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  // @conformance ECMA-376 edition 5, Part 1 § 17.11.15
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.4.6
  test('reports each marker once when block wrappers and text boxes nest, cleared by accept', async () => {
    const bold = `<w:r><w:rPr><w:b/><w:rPrChange ${REV(96)}><w:rPr/></w:rPrChange></w:rPr><w:t>Bold</w:t></w:r>`;
    const content =
      // A block insertion wrapping a run whose text box paragraph carries a formatting change.
      `<w:ins ${REV(95)}><w:r><w:pict><w:txbxContent><w:p>${bold}</w:p></w:txbxContent></w:pict></w:r></w:ins>` +
      // A block insertion directly inside a text box, beside the text box paragraph.
      `<w:p><w:r><w:t>Outer</w:t></w:r><w:r><w:pict><w:txbxContent><w:ins ${REV(97)}><w:r><w:t>Loose</w:t></w:r></w:ins><w:p><w:r><w:t>Keep</w:t></w:r></w:p></w:txbxContent></w:pict></w:r></w:p>`;
    for (const where of ['body', 'comment'] as const) {
      const opened = where === 'body'
        ? await openSession([], { xml: documentXml(content) })
        : await openSession([], {
          xml: documentXml(PLAIN_BODY),
          extraFiles: {
            'word/_rels/document.xml.rels': rels([['rIdC', 'comments', 'comments.xml']]),
            'word/comments.xml': `${XML_DECL}<w:comments xmlns:w="${W_NS}"><w:comment w:id="0" w:author="R">${content}</w:comment></w:comments>`,
          },
        });
      const before = await check(opened.mgr, opened.filePath);
      expect(before.has.marker_stats).toMatchObject({ insertions: 2, rpr_changes: 1, total_markers: 3 });
      const entries = before.extracted.changes.flatMap((c: Json) => c.revisions.map((r: Json) => `${c.scope ?? 'paragraph'}:${r.type}:${r.id}`));
      expect(entries).toEqual(['block:INSERTION:95', 'paragraph:FORMAT_CHANGE:96', 'block:INSERTION:97']);
      expect(entries).toHaveLength(before.has.marker_stats.total_markers);
      assertSuccess(await acceptChanges(opened.mgr, { file_path: opened.filePath }) as { success: boolean }, 'accept_changes');
      const after = await check(opened.mgr, opened.filePath);
      expect(after.has.has_tracked_changes).toBe(false);
      expect(after.extracted.total_changes).toBe(0);
    }
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  // @conformance ECMA-376 edition 5, Part 1 § 17.11.15
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.4.6
  test('reports run property changes and rows that no paragraph owns, cleared by accept', async () => {
    const M = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
    const change = (id: number) => `<w:rPr><w:b/><w:rPrChange ${REV(id)}><w:rPr/></w:rPrChange></w:rPr>`;
    const content =
      // Block-level math inside a text box.
      `<w:p><w:r><w:t>Outer</w:t></w:r><w:r><w:pict><w:txbxContent><m:oMathPara xmlns:m="${M}"><m:oMath><m:r>${change(98)}<m:t>x</m:t></m:r></m:oMath></m:oMathPara><w:p/></w:txbxContent></w:pict></w:r></w:p>` +
      // A block content control's end properties.
      `<w:sdt><w:sdtEndPr>${change(99)}</w:sdtEndPr><w:sdtContent><w:p><w:r><w:t>Keep</w:t></w:r></w:p></w:sdtContent></w:sdt>` +
      // A table row with no cells.
      `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="100"/></w:tblGrid><w:tr><w:trPr><w:ins ${REV(100)}/></w:trPr></w:tr></w:tbl><w:p/>`;
    for (const where of ['body', 'comment'] as const) {
      const opened = where === 'body'
        ? await openSession([], { xml: documentXml(content) })
        : await openSession([], {
          xml: documentXml(PLAIN_BODY),
          extraFiles: {
            'word/_rels/document.xml.rels': rels([['rIdC', 'comments', 'comments.xml']]),
            'word/comments.xml': `${XML_DECL}<w:comments xmlns:w="${W_NS}"><w:comment w:id="0" w:author="R">${content}</w:comment></w:comments>`,
          },
        });
      const before = await check(opened.mgr, opened.filePath);
      expect(before.has.marker_stats.total_markers).toBe(3);
      const entries = before.extracted.changes.flatMap((c: Json) => c.revisions.map((r: Json) => `${c.scope ?? 'paragraph'}:${r.type}:${r.id}`));
      expect(entries).toEqual(['block:FORMAT_CHANGE:98', 'block:FORMAT_CHANGE:99', 'row:ROW_INSERTION:100']);
      assertSuccess(await acceptChanges(opened.mgr, { file_path: opened.filePath }) as { success: boolean }, 'accept_changes');
      const after = await check(opened.mgr, opened.filePath);
      expect(after.has.has_tracked_changes).toBe(false);
      expect(after.extracted.total_changes).toBe(0);
    }
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  // @conformance ECMA-376 edition 5, Part 1 § 17.11.15
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.4.6
  test('labels a result with the edit revision its snapshot was taken at when an edit lands mid-read', async () => {
    const { mgr, filePath } = await openSession([], {
      xml: documentXml(`<w:p><w:r><w:t>Base</w:t></w:r>${TRACKED_INSERTION}</w:p>`),
    });
    const session = (await mgr.getSessionByFilePath(filePath)) as DocxSession;
    const startRevision = session.editRevision;
    const original = session.doc.getComments.bind(session.doc);
    let interleaved = false;
    session.doc.getComments = async () => {
      const comments = await original();
      if (!interleaved) {
        // An accept that lands after the stories were snapshotted.
        interleaved = true;
        await session.doc.acceptChanges();
        session.editRevision += 1;
      }
      return comments;
    };

    const extracted = await extractRevisions_tool(mgr, { file_path: filePath }) as Json;
    assertSuccess(extracted as { success: boolean }, 'extract_revisions');
    expect(interleaved).toBe(true);
    // The snapshot was retaken after the edit, so the result and its label agree.
    expect(extracted.edit_revision).toBe(startRevision + 1);
    expect(extracted.total_changes).toBe(0);
    expect(mgr.getExtractionCache(session)).toMatchObject({ revision: startRevision + 1, changes: [] });
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  // @conformance ECMA-376 edition 5, Part 1 § 17.11.15
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.4.6
  test('reads stories and comments from one document per attempt, even when edits outlast the retries', async () => {
    const { mgr, filePath } = await openSession([], {
      xml: documentXml(`<w:p><w:r><w:t>Base</w:t></w:r>${TRACKED_INSERTION}</w:p>`),
    });
    const session = (await mgr.getSessionByFilePath(filePath)) as DocxSession;
    const startRevision = session.editRevision;
    const calls: Array<[method: string, doc: unknown]> = [];
    // Every story read publishes a new document (as a session edit does), so
    // all three attempts are unstable and the last one is returned uncached.
    const instrument = (doc: DocxSession['doc']): void => {
      const stories = doc.getRevisionStoryClones.bind(doc);
      const comments = doc.getComments.bind(doc);
      doc.getRevisionStoryClones = async () => {
        calls.push(['stories', doc]);
        const result = await stories();
        const next = doc.fork();
        instrument(next);
        session.doc = next;
        session.editRevision += 1;
        return result;
      };
      doc.getComments = async () => {
        calls.push(['comments', doc]);
        return comments();
      };
    };
    instrument(session.doc);

    const extracted = await extractRevisions_tool(mgr, { file_path: filePath }) as Json;
    assertSuccess(extracted as { success: boolean }, 'extract_revisions');
    expect(calls.map(([method]) => method)).toEqual(['stories', 'comments', 'stories', 'comments', 'stories', 'comments']);
    for (let i = 0; i < calls.length; i += 2) expect(calls[i + 1]![1]).toBe(calls[i]![1]);
    expect(extracted.edit_revision).toBe(startRevision + 2);
    expect(session.editRevision).toBe(startRevision + 3);
    expect(mgr.getExtractionCache(session)).toBeNull();
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  // @conformance ECMA-376 edition 5, Part 1 § 17.11.15
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.4.6
  test('has_tracked_changes retakes its snapshot when an edit lands mid-read', async () => {
    const { mgr, filePath } = await openSession([], {
      xml: documentXml(`<w:p><w:r><w:t>Base</w:t></w:r>${TRACKED_INSERTION}</w:p>`),
    });
    const session = (await mgr.getSessionByFilePath(filePath)) as DocxSession;
    const startRevision = session.editRevision;
    const original = session.doc.getRevisionStoryClones.bind(session.doc);
    let interleaved = false;
    session.doc.getRevisionStoryClones = async () => {
      const stories = await original();
      if (!interleaved) {
        interleaved = true;
        await session.doc.acceptChanges();
        session.editRevision += 1;
      }
      return stories;
    };
    const has = await hasTrackedChanges_tool(mgr, { file_path: filePath }) as Json;
    assertSuccess(has as { success: boolean }, 'has_tracked_changes');
    expect(interleaved).toBe(true);
    expect(has).toMatchObject({ edit_revision: startRevision + 1, has_tracked_changes: false });
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  // @conformance ECMA-376 edition 5, Part 1 § 17.11.15
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.4.6
  test(
    'skips a numbering level pPrChange by default and reports it with include_definition_changes',
    async () => {
      const { mgr, filePath } = await openSession([], {
        xml: documentXml(PLAIN_BODY),
        extraFiles: {
          'word/_rels/document.xml.rels': rels([['rIdN', 'numbering', 'numbering.xml']]),
          'word/numbering.xml': `${XML_DECL}<w:numbering xmlns:w="${W_NS}">` +
            '<w:abstractNum w:abstractNumId="3"><w:lvl w:ilvl="0"><w:start w:val="1"/>' +
            `<w:pPr><w:ind w:left="720"/><w:pPrChange ${REV(61)}><w:pPr><w:ind w:left="360"/></w:pPr></w:pPrChange></w:pPr>` +
            '</w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="3"/></w:num></w:numbering>',
        },
      });

      const byDefault = await check(mgr, filePath);
      expect(byDefault.has).toMatchObject({
        has_tracked_changes: false,
        definition_parts_not_checked: ['word/numbering.xml'],
        definition_changes_skipped: 1,
      });
      expect(byDefault.extracted.total_changes).toBe(0);

      const optedIn = await check(mgr, filePath, true);
      expect(optedIn.has.has_tracked_changes).toBe(true);
      expect(optedIn.has.marker_stats).toMatchObject({ ppr_changes: 1, total_markers: 1 });
      expect(optedIn.extracted.changes).toHaveLength(1);
      expect(optedIn.extracted.changes[0]).toMatchObject({
        scope: 'definition',
        part: 'word/numbering.xml',
        story: 'numbering_definitions',
        definition: { kind: 'numbering_level', property: 'pPr', abstract_num_id: '3', ilvl: '0' },
      });
    },
  );
});

/**
 * Regression test for issue #1222: deleting a numbered heading that holds a
 * bookmark (such as a `_Ref*` cross-reference target) must delete the
 * paragraph mark in tracked mode and remove the paragraph in clean mode so
 * following sections renumber in both clean output and accept-all of tracked
 * output, while reject-all restores the original paragraph and bookmark, and
 * the tool response reports any REF fields that targeted the removed
 * paragraph's bookmarks.
 */
import path from 'node:path';
import fs from 'node:fs/promises';
import { describe, expect, test } from 'vitest';
import { DocxArchive, acceptChanges, parseXml, rejectChanges } from '@usejunior/docx-core';
import {
  openSession,
  assertSuccess,
  registerCleanup,
  createTestSessionManager,
} from '../testing/session-test-utils.js';
import { replaceText, type AffectedRefField } from './replace_text.js';
import { readFile } from './read_file.js';
import { batchEdit } from './batch_edit.js';
import { collectTargetingRefFields } from './bookmark_references.js';

const { completeField } = await import(new URL('../../../docx-core/src/testing/ooxml-fixtures.ts', import.meta.url).href);
import { getDocumentOutline } from './get_document_outline.js';
import { save } from './save.js';


const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const CT = 'application/vnd.openxmlformats-officedocument.wordprocessingml';

const EXTRA_PARTS: Record<string, string> = {
  '[Content_Types].xml':
    '<?xml version="1.0" encoding="UTF-8"?>' +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    `<Override PartName="/word/document.xml" ContentType="${CT}.document.main+xml"/>` +
    `<Override PartName="/word/styles.xml" ContentType="${CT}.styles+xml"/>` +
    `<Override PartName="/word/numbering.xml" ContentType="${CT}.numbering+xml"/>` +
    '</Types>',
  'word/_rels/document.xml.rels':
    `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="${R_NS}">` +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
    '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/>' +
    '</Relationships>',
  'word/styles.xml':
    `<?xml version="1.0" encoding="UTF-8"?><w:styles xmlns:w="${W_NS}">` +
    '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>' +
    '<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/>' +
    '<w:pPr><w:numPr><w:ilvl w:val="1"/><w:numId w:val="1"/></w:numPr></w:pPr></w:style>' +
    '</w:styles>',
  'word/numbering.xml':
    `<?xml version="1.0" encoding="UTF-8"?><w:numbering xmlns:w="${W_NS}">` +
    '<w:abstractNum w:abstractNumId="0">' +
    '<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="Article %1"/></w:lvl>' +
    '<w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="decimalZero"/><w:pStyle w:val="Heading2"/><w:lvlText w:val="Section 1.%2"/></w:lvl>' +
    '</w:abstractNum>' +
    '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>' +
    '</w:numbering>',
};

function headingXml(text: string, bookmark?: string): string {
  return (
    '<w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr>' +
    (bookmark ? `<w:bookmarkStart w:id="1" w:name="${bookmark}"/>` : '') +
    `<w:r><w:t>${text}</w:t></w:r>` +
    (bookmark ? '<w:bookmarkEnd w:id="1"/>' : '') +
    '</w:p>'
  );
}

function refFieldXml(name: string, cached: string): string {
  return completeField(` REF ${name} \\n \\t \\h `, cached);
}

function makeDocumentXml(withBookmark: boolean): string {
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="${W_NS}"><w:body>` +
    headingXml('Alpha. The first thing.') +
    headingXml('Bravo. The second thing.', withBookmark ? '_Ref100000001' : undefined) +
    headingXml('Charlie. The third thing.') +
    '<w:p><w:r><w:t xml:space="preserve">As provided in Section </w:t></w:r>' +
    (withBookmark ? refFieldXml('_Ref100000001', '1.02') : '<w:r><w:t>1.02</w:t></w:r>') +
    '<w:r><w:t>.</w:t></w:r></w:p>' +
    '<w:sectPr/></w:body></w:document>'
  );
}

async function loadDocumentXml(outPath: string): Promise<Document> {
  const archive = await DocxArchive.load(await fs.readFile(outPath));
  const xml = await archive.getFile('word/document.xml');
  expect(xml).toBeTruthy();
  return parseXml(xml!);
}

function headingTexts(doc: Document): string[] {
  return Array.from(doc.getElementsByTagNameNS(W_NS, 'p'))
    .filter((p) => {
      const pStyle = p.getElementsByTagNameNS(W_NS, 'pStyle').item(0);
      return pStyle?.getAttribute('w:val') === 'Heading2';
    })
    .map((p) =>
      Array.from(p.getElementsByTagNameNS(W_NS, 't'))
        .map((t) => t.textContent ?? '')
        .join(''),
    );
}

function hasDeletedParagraphMark(p: Element): boolean {
  const pPr = Array.from(p.childNodes).find((c): c is Element => c.nodeType === 1 && (c as Element).localName === 'pPr');
  const rPr = pPr
    ? Array.from(pPr.childNodes).find((c): c is Element => c.nodeType === 1 && (c as Element).localName === 'rPr')
    : undefined;
  return !!rPr && Array.from(rPr.childNodes).some((c) => c.nodeType === 1 && (c as Element).localName === 'del');
}

describe('replace_text — blanking a numbered heading that holds a bookmark (#1222)', () => {
  registerCleanup();

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test('tracked mode: Section 1.02 is removed in clean and accept-all, Section 1.03 becomes 1.02, reject-all restores original, and response reports targeting REF fields', async () => {
    const mgr = createTestSessionManager({ defaultAiAuthor: 'SafeDocX' });
    const session = await openSession([], { mgr, xml: makeDocumentXml(true), extraFiles: EXTRA_PARTS });

    const cleanPath = path.join(session.tmpDir, 'clean.docx');
    const trackedPath = path.join(session.tmpDir, 'tracked.docx');
    let warnings: string[] = [];
    let affectedRefFields: AffectedRefField[] = [];

    {
      const res = await replaceText(mgr, {
        file_path: session.inputPath,
        target_paragraph_id: session.paraIds[1]!,
        old_string: 'Bravo. The second thing.',
        new_string: '',
        instruction: 'Delete Section 1.02',
        on_empty_numbered_paragraph: 'remove_paragraph',
      });
      assertSuccess(res, 'replace_text');
      warnings = (res as { warnings?: string[] }).warnings ?? [];
      affectedRefFields = (res as { affected_ref_fields?: AffectedRefField[] }).affected_ref_fields ?? [];

      assertSuccess(
        await save(mgr, {
          file_path: session.inputPath,
          save_to_local_path: cleanPath,
          tracked_save_to_local_path: trackedPath,
          save_format: 'both',
        }),
        'save both',
      );
    }

    expect(affectedRefFields).toEqual([
      {
        bookmark: '_Ref100000001',
        instruction: 'REF _Ref100000001 \\n \\t \\h',
        paragraph_id: session.paraIds[3]!,
      },
    ]);
    expect(warnings.some((w) => w.includes('_Ref100000001') && w.includes('REF _Ref100000001 \\n \\t \\h'))).toBe(true);

    {
      const outlineRes = await getDocumentOutline(mgr, { file_path: session.inputPath });
      assertSuccess(outlineRes, 'get_document_outline');
      const outline = (outlineRes as { outline?: Array<{ list_label?: string; text: string }> }).outline ?? [];
      expect(outline.map((e) => [e.list_label, e.text])).toEqual([
        ['Section 1.01', 'Alpha. The first thing.'],
        ['Section 1.02', 'Charlie. The third thing.'],
      ]);

      const cleanDoc = await loadDocumentXml(cleanPath);
      expect(headingTexts(cleanDoc)).toEqual([
        'Alpha. The first thing.',
        'Charlie. The third thing.',
      ]);

      const cleanOutlineRes = await getDocumentOutline(createTestSessionManager(), { file_path: cleanPath });
      assertSuccess(cleanOutlineRes, 'get_document_outline on clean output');
      const cleanOutline = (cleanOutlineRes as { outline?: Array<{ list_label?: string; text: string }> }).outline ?? [];
      expect(cleanOutline.map((e) => [e.list_label, e.text])).toEqual([
        ['Section 1.01', 'Alpha. The first thing.'],
        ['Section 1.02', 'Charlie. The third thing.'],
      ]);
    }

    {
      const trackedDoc = await loadDocumentXml(trackedPath);
      const trackedParagraphs = Array.from(trackedDoc.getElementsByTagNameNS(W_NS, 'p'));
      expect(hasDeletedParagraphMark(trackedParagraphs[1]!)).toBe(true);

      const acceptedDoc = await loadDocumentXml(trackedPath);
      acceptChanges(acceptedDoc);
      expect(headingTexts(acceptedDoc)).toEqual([
        'Alpha. The first thing.',
        'Charlie. The third thing.',
      ]);
      expect(acceptedDoc.getElementsByTagNameNS(W_NS, 'bookmarkStart')).toHaveLength(0);

      const rejectedDoc = await loadDocumentXml(trackedPath);
      rejectChanges(rejectedDoc);
      expect(headingTexts(rejectedDoc)).toEqual([
        'Alpha. The first thing.',
        'Bravo. The second thing.',
        'Charlie. The third thing.',
      ]);
      const starts = Array.from(rejectedDoc.getElementsByTagNameNS(W_NS, 'bookmarkStart'));
      expect(starts.map((s) => s.getAttribute('w:name'))).toEqual(['_Ref100000001']);
    }
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test('untracked mode: Section 1.02 is removed on clean save, Section 1.03 becomes 1.02, and response reports targeting REF fields', async () => {
    const mgr = createTestSessionManager({ defaultAiAuthor: null });
    const session = await openSession([], { mgr, xml: makeDocumentXml(true), extraFiles: EXTRA_PARTS });

    const cleanPath = path.join(session.tmpDir, 'untracked-clean.docx');
    let affectedRefFields: AffectedRefField[] = [];

    {
      const res = await replaceText(mgr, {
        file_path: session.inputPath,
        target_paragraph_id: session.paraIds[1]!,
        old_string: 'Bravo. The second thing.',
        new_string: '',
        instruction: 'Delete Section 1.02',
        on_empty_numbered_paragraph: 'remove_paragraph',
      });
      assertSuccess(res, 'replace_text');
      affectedRefFields = (res as { affected_ref_fields?: AffectedRefField[] }).affected_ref_fields ?? [];
      assertSuccess(await save(mgr, { file_path: session.inputPath, save_to_local_path: cleanPath, save_format: 'clean' }), 'save clean');
    }

    {
      expect(affectedRefFields).toHaveLength(1);
      expect(affectedRefFields[0]?.bookmark).toBe('_Ref100000001');

      const cleanDoc = await loadDocumentXml(cleanPath);
      expect(headingTexts(cleanDoc)).toEqual([
        'Alpha. The first thing.',
        'Charlie. The third thing.',
      ]);

      const readRes = await readFile(mgr, { file_path: session.inputPath, format: 'json' });
      assertSuccess(readRes, 'read_file');
      const nodes = JSON.parse(readRes.content as string) as Array<{ list_label: string; clean_text: string }>;
      expect(nodes.filter((n) => n.list_label).map((n) => [n.list_label, n.clean_text])).toEqual([
        ['Section 1.01', 'Alpha. The first thing.'],
        ['Section 1.02', 'Charlie. The third thing.'],
      ]);
    }
  });
});


describe('explicit bookmarked paragraph removal boundaries', () => {
  registerCleanup();
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test('batch removal is deferred and reports the surviving REF field', async () => {
    const mgr = createTestSessionManager({ defaultAiAuthor: 'SafeDocX' });
    const session = await openSession([], { mgr, xml: makeDocumentXml(true), extraFiles: EXTRA_PARTS });
    const result = await batchEdit(mgr, {
      file_path: session.inputPath,
      on_empty_numbered_paragraph: 'remove_paragraph',
      steps: [
        { step_id: 'empty', operation: 'replace_text', target_paragraph_id: session.paraIds[1]!, old_string: 'Bravo. The second thing.', new_string: '', instruction: 'delete heading' },
        { step_id: 'insert', operation: 'insert_paragraph', positional_anchor_node_id: session.paraIds[1]!, new_string: 'New body text.', instruction: 'insert after old heading', position: 'AFTER' },
      ],
    });
    assertSuccess(result, 'batch_edit');
    expect(JSON.stringify(result.warnings)).toContain('_Ref100000001');
    expect(JSON.stringify(result.warnings)).toContain('REF');
    expect(result.completed_step_ids).toEqual(['empty', 'insert']);
  });
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test('an explicit deletion keeps a bookmark whose range ends in a different paragraph', async () => {
    const mgr = createTestSessionManager({ defaultAiAuthor: 'SafeDocX' });
    const xml = makeDocumentXml(true).replace('<w:bookmarkEnd w:id="1"/>', '').replace('<w:r><w:t>Charlie. The third thing.</w:t></w:r>', '<w:r><w:t>Charlie. The third thing.</w:t></w:r><w:bookmarkEnd w:id="1"/>');
    const session = await openSession([], { mgr, xml, extraFiles: EXTRA_PARTS });
    const result = await replaceText(mgr, { file_path: session.inputPath, target_paragraph_id: session.paraIds[1]!, old_string: 'Bravo. The second thing.', new_string: '', instruction: 'delete heading', on_empty_numbered_paragraph: 'remove_paragraph' });
    assertSuccess(result, 'replace_text');
    expect((await mgr.getSessionByFilePath(session.inputPath))!.doc.getParagraphElementById(session.paraIds[1]!)).not.toBeNull();
    expect(JSON.stringify(result.warnings)).toContain('was not removed');
  });
});

describe('review adversarial probes', () => {
 registerCleanup();
 // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
 test('tracked explicit removal preserves a bookmarked section boundary', async () => {
  const mgr=createTestSessionManager({defaultAiAuthor:'SafeDocX'});
  const xml=makeDocumentXml(true).replace('<w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:bookmarkStart','<w:pPr><w:pStyle w:val="Heading2"/><w:sectPr><w:type w:val="nextPage"/></w:sectPr></w:pPr><w:bookmarkStart');
  const session=await openSession([], {mgr,xml,extraFiles:EXTRA_PARTS});
  const result=await replaceText(mgr,{file_path:session.inputPath,target_paragraph_id:session.paraIds[1]!,old_string:'Bravo. The second thing.',new_string:'',instruction:'delete text, protect section',on_empty_numbered_paragraph:'remove_paragraph'});
  assertSuccess(result,'replace_text');
  const live=(await mgr.getSessionByFilePath(session.inputPath))!.doc;
  const p=live.getParagraphElementById(session.paraIds[1]!)!;
  expect(hasDeletedParagraphMark(p)).toBe(false);
  const trackedPath = path.join(session.tmpDir, 'protected-tracked.docx');
  const cleanPath = path.join(session.tmpDir, 'protected-clean.docx');
  assertSuccess(await save(mgr, { file_path:session.inputPath, save_to_local_path:cleanPath, tracked_save_to_local_path:trackedPath, save_format:'both' }), 'save');
  const tracked = await loadDocumentXml(trackedPath);
  const rejected = parseXml(tracked.toString());
  acceptChanges(tracked); rejectChanges(rejected);
  expect(tracked.getElementsByTagNameNS(W_NS,'sectPr')).toHaveLength(2);
  expect(rejected.getElementsByTagNameNS(W_NS,'sectPr')).toHaveLength(2);
  expect((await loadDocumentXml(cleanPath)).getElementsByTagNameNS(W_NS,'sectPr')).toHaveLength(2);
 });
});
describe('review table numbering probe', () => {
 registerCleanup();
 // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
 test('deleted middle numbered paragraph in a multi-paragraph table cell does not advance live numbering', async () => {
  const mgr=createTestSessionManager({defaultAiAuthor:'SafeDocX'});
  const xml=makeDocumentXml(true).replace('<w:body>','<w:body><w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="5000"/></w:tblGrid><w:tr><w:tc><w:tcPr/>').replace('<w:p><w:r><w:t xml:space="preserve">As provided','</w:tc></w:tr></w:tbl><w:p><w:r><w:t xml:space="preserve">As provided');
  const session=await openSession([], {mgr,xml,extraFiles:EXTRA_PARTS});
  const result=await replaceText(mgr,{file_path:session.inputPath,target_paragraph_id:session.paraIds[1]!,old_string:'Bravo. The second thing.',new_string:'',instruction:'remove item',on_empty_numbered_paragraph:'remove_paragraph'});
  assertSuccess(result,'replace_text');
  const read=await readFile(mgr,{file_path:session.inputPath,format:'json'});
  assertSuccess(read,'read_file');
  const nodes=JSON.parse(read.content as string) as Array<{list_label:string;clean_text:string}>;
  expect(nodes.find(n=>n.clean_text.includes('Charlie'))!.list_label).toBe('Section 1.02');
 });
});


describe('bookmark reference instruction normalization', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test('simple and complex implicit targets retain whitespace and switch compatibility', () => {
    const instructions = [' Target ', ' Target \\h ', ' PAGEREF Target ', ' REF "Target" '];
    const body = '<w:p/>' + instructions.map(instruction => `<w:p><w:fldSimple w:instr='${instruction}'><w:r><w:t>cached</w:t></w:r></w:fldSimple></w:p>`).join('')
      + '<w:p>' + completeField(' Target ', 'cached') + '</w:p>';
    const dom = parseXml(`<w:document xmlns:w="${W_NS}"><w:body>${body}</w:body></w:document>`);
    const paragraphs = Array.from(dom.getElementsByTagNameNS(W_NS, 'p'));
    const doc = { getParagraphs: () => paragraphs } as unknown as Parameters<typeof collectTargetingRefFields>[0];
    expect(collectTargetingRefFields(doc, paragraphs[0]!, ['Target'])).toHaveLength(5);
  });
});

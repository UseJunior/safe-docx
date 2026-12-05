import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, expect } from 'vitest';
import { parseXml, readZipText } from '@usejunior/docx-core';
import { type DocxSession } from '../session/manager.js';
import { makeDocxWithDocumentXml } from '../testing/docx_test_utils.js';
import { testAllure } from '../testing/allure-test.js';
import {
  assertSuccess,
  createTestSessionManager,
  createTrackedTempDir,
  registerCleanup,
} from '../testing/session-test-utils.js';
import { acceptChanges } from './accept_changes.js';
import { compareDocuments_tool } from './compare_documents.js';
import { rejectAiEdits } from './reject_ai_edits.js';

// #1586: a compared style-definition change must resolve through the MCP
// accept/reject tools, so reject(compare(A, B)) shows A's styles and
// accept(compare(A, B)) shows B's.
const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const REL_BASE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const test = testAllure.epic('Document Comparison').withLabels({ feature: 'Style definition revisions through MCP tools' })
  .conformance(
    { spec: 'ECMA-376', edition: 5, part: 1, section: '17.7.4.17' },
    { spec: 'ECMA-376', edition: 5, part: 1, section: '17.13.5.29' },
    { spec: 'ECMA-376', edition: 5, part: 1, section: '17.13.5.31' },
  );

const CHANGE_NAMES = ['pPrChange', 'rPrChange', 'trPrChange', 'tcPrChange'];

function stylesXml(normalSize: number, headingSpacingAfter: number): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="${W_NS}">` +
    '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/>' +
    `<w:rPr><w:sz w:val="${normalSize}"/></w:rPr></w:style>` +
    '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/>' +
    `<w:pPr><w:spacing w:after="${headingSpacingAfter}"/></w:pPr><w:rPr><w:b/></w:rPr></w:style>` +
    '</w:styles>';
}

async function makeStyledDocx(normalSize: number, headingSpacingAfter: number): Promise<Buffer> {
  const documentXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:document xmlns:w="${W_NS}"><w:body>` +
    '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Title</w:t></w:r></w:p>' +
    '<w:p><w:r><w:t>Body text that does not change.</w:t></w:r></w:p>' +
    '<w:sectPr/></w:body></w:document>';
  return makeDocxWithDocumentXml(documentXml, {
    '[Content_Types].xml':
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
      `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
      `<Default Extension="xml" ContentType="application/xml"/>` +
      `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>` +
      `<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>` +
      `</Types>`,
    'word/_rels/document.xml.rels':
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Id="rIdStyles" Type="${REL_BASE}/styles" Target="styles.xml"/>` +
      `</Relationships>`,
    'word/styles.xml': stylesXml(normalSize, headingSpacingAfter),
  });
}

function wChild(element: Element | null | undefined, localName: string): Element | undefined {
  return element
    ? Array.from(element.childNodes).find((n): n is Element =>
      n.nodeType === 1 && (n as Element).namespaceURI === W_NS && (n as Element).localName === localName)
    : undefined;
}

function styleSummary(xml: string): { changeRecords: number; normalSize: string | null; headingAfter: string | null } {
  const doc = parseXml(xml);
  const styles = Array.from(doc.getElementsByTagNameNS(W_NS, 'style'));
  const byId = (id: string) => styles.find((s) => s.getAttributeNS(W_NS, 'styleId') === id);
  return {
    changeRecords: CHANGE_NAMES.reduce((sum, name) => sum + doc.getElementsByTagNameNS(W_NS, name).length, 0),
    normalSize: wChild(wChild(byId('Normal'), 'rPr'), 'sz')?.getAttributeNS(W_NS, 'val') ?? null,
    headingAfter: wChild(wChild(byId('Heading1'), 'pPr'), 'spacing')?.getAttributeNS(W_NS, 'after') ?? null,
  };
}

async function compareStyleOnlyChange(): Promise<{ redlinePath: string; dir: string }> {
  const dir = await createTrackedTempDir();
  const originalPath = path.join(dir, 'original.docx');
  const revisedPath = path.join(dir, 'revised.docx');
  const redlinePath = path.join(dir, 'redline.docx');
  await fs.writeFile(originalPath, await makeStyledDocx(22, 120));
  await fs.writeFile(revisedPath, await makeStyledDocx(28, 240));
  const compared = await compareDocuments_tool(createTestSessionManager(), {
    original_file_path: originalPath,
    revised_file_path: revisedPath,
    save_to_local_path: redlinePath,
    author: 'Comparison',
  });
  assertSuccess(compared, 'compare_documents');
  const redlineStyles = styleSummary(await readZipText(await fs.readFile(redlinePath), 'word/styles.xml') ?? '');
  // The redline carries the revised definitions plus one record per changed container.
  expect(redlineStyles).toEqual({ changeRecords: 2, normalSize: '28', headingAfter: '240' });
  return { redlinePath, dir };
}

describe('style-definition revisions through accept_changes / reject_ai_edits (#1586)', () => {
  registerCleanup();

  test('accept_changes on a style-only comparison keeps the revised styles and resolves the records', async () => {
    const { redlinePath } = await compareStyleOnlyChange();
    const manager = createTestSessionManager();
    const result = await acceptChanges(manager, { file_path: redlinePath });
    assertSuccess(result, 'accept_changes');
    expect(result.propertyChangesResolved).toBe(2);

    const session = (await manager.getSessionByFilePath(redlinePath)) as DocxSession;
    const output = (await session.doc.toBuffer()).buffer;
    expect(styleSummary(await readZipText(output, 'word/styles.xml') ?? ''))
      .toEqual({ changeRecords: 0, normalSize: '28', headingAfter: '240' });
  });

  test('reject_ai_edits by the comparison author restores the original styles', async () => {
    const { redlinePath } = await compareStyleOnlyChange();
    const manager = createTestSessionManager();
    const result = await rejectAiEdits(manager, { file_path: redlinePath, author: 'Comparison' });
    assertSuccess(result, 'reject_ai_edits');
    expect(result.propertyChangesReverted).toBe(2);
    expect(result.selected_revision_ids).toHaveLength(2);

    const session = (await manager.getSessionByFilePath(redlinePath)) as DocxSession;
    const output = (await session.doc.toBuffer()).buffer;
    expect(styleSummary(await readZipText(output, 'word/styles.xml') ?? ''))
      .toEqual({ changeRecords: 0, normalSize: '22', headingAfter: '120' });
  });
});

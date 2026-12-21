import { describe, expect, vi, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { buildDocxFromBodyXml, buildDocxWithAncillaryParts } from '../../docx-core/src/testing/ooxml-fixtures.js';
import JSZip from 'jszip';
import { buildDocxFromParts, buildSyntheticDocx, DocxDocument, OOXML, parseXml } from '@usejunior/docx-core';
import { compileMarkdoc, validateMarkdocAgainstSource } from './compile.js';
import { DocxMarkdocError } from './errors.js';
import { exportAdjacentRevisionPairs, exportEditPairs } from './export.js';
import { importDocxToMarkdoc } from './import.js';
import { inspectMarkdocSource } from './inspect.js';
import { parseMarkdoc, requireMarkdoc } from './markdoc.js';
import type { SourceParagraph } from './types.js';


function withBeforeAfterEdit(markdoc: string): string {
  const opening = /\{% para ([^\n]+) %\}\nThe Old Name\./;
  const match = markdoc.match(opening);
  if (!match?.[1]) throw new Error('fixture paragraph not found');
  return markdoc.replace(
    /\{% para ([^\n]+) %\}\nThe Old Name\.\n\{% \/para %\}/,
    `{% change ${match[1]} edit="rename" format="inherit-source-paragraph" %}\n{% before %}\nThe Old Name.\n{% /before %}\n{% after %}\nThe New Name.\n{% /after %}\n{% /change %}`,
  ) + '\n{% rationale for="rename" visibility="internal" %}\nUse the current name.\n{% /rationale %}\n';
}

it('inspection indexes only multi-record reads and preserves document order', async () => {
  const { anchoredSource } = await importDocxToMarkdoc(await buildSyntheticDocx({ paragraphs: ['A', 'B', 'C'] }));
  const build = vi.spyOn(DocxDocument.prototype, 'buildParagraphBookmarkIndex');
  const lookup = vi.spyOn(DocxDocument.prototype, 'getParagraphElementById');
  try {
    const all = await inspectMarkdocSource(anchoredSource);
    expect(all.map(record => record.text)).toEqual(['A', 'B', 'C']);
    const first = all[0]!;
    const last = all[2]!;
    const select = (paragraphIds: string[]) => inspectMarkdocSource(anchoredSource, { paragraphIds });
    expect(await select([last.id, first.id])).toEqual([first, last]);
    expect(build).toHaveBeenCalledTimes(2);
    expect(lookup).not.toHaveBeenCalled();
    expect(await select([])).toEqual([]);
    expect(await select([last.id, last.id])).toEqual([last]);
    expect(build).toHaveBeenCalledTimes(2);
    expect(lookup).toHaveBeenCalledTimes(1);
    await expect(select([first.id, '_bk_missing'])).rejects.toMatchObject({
      code: 'UNKNOWN_INSPECTION_ANCHOR', message: 'Unknown paragraph IDs: _bk_missing',
    });
  } finally {
    build.mockRestore();
    lookup.mockRestore();
  }
});

describe('brownfield Markdoc authoring', () => {
  it('[SDX-MDOC-01][SDX-MDOC-02] imports a complete hash-pinned scaffold without mutating input', async () => {
    const original = await buildSyntheticDocx({ paragraphs: ['The Old Name.', 'Second paragraph.'] });
    const imported = await importDocxToMarkdoc(original);
    expect(imported.anchoredSource.equals(original)).toBe(false);
    expect(imported.source.paragraphs).toBe(2);
    const ir = requireMarkdoc(imported.markdoc);
    expect(ir.scaffold.map((paragraph) => paragraph.originalText)).toEqual(['The Old Name.', 'Second paragraph.']);
    expect(ir.scaffold.every((paragraph) => paragraph.id.startsWith('_bk_'))).toBe(true);
  });

  it('[SDX-MDOC-03][SDX-MDOC-07][SDX-MDOC-13][SDX-MDOC-115] compiles canonical clean states to verified clean and tracked DOCX', async () => {
    const original = await buildSyntheticDocx({ paragraphs: ['The Old Name.', 'Second paragraph.'] });
    const imported = await importDocxToMarkdoc(original);
    const markdoc = withBeforeAfterEdit(imported.markdoc);
    const result = await compileMarkdoc(imported.anchoredSource, markdoc, {
      author: 'Test Author',
      date: new Date('2026-08-12T00:00:00.000Z'),
    });
    expect(result.certificate.passed).toBe(true);
    expect(result.certificate).not.toHaveProperty('tableTopology');
    expect(result.certificate).toMatchObject({ projectionPassed: true, draftCompletenessPassed: true, deliveryReady: true });
    expect(result.certificate.rejectAllEqualsSource).toBe(true);
    expect(result.certificate.acceptAllEqualsClean).toBe(true);
    const clean = await DocxDocument.load(result.clean);
    expect(clean.buildDocumentView().nodes.map((node) => node.raw_text)).toEqual(['The New Name.', 'Second paragraph.']);
    expect(result.ir.rationales).toEqual([{ operationId: 'rename', text: 'Use the current name.', visibility: 'internal' }]);
  });

  it('[SDX-MDOC-05][SDX-MDOC-15] replaces a canonical before/after paragraph and exports an edit pair', async () => {
    const original = await buildSyntheticDocx({ paragraphs: ['Original provision.', 'Context paragraph.'] });
    const imported = await importDocxToMarkdoc(original);
    const paragraph = requireMarkdoc(imported.markdoc).scaffold[0]!;
    const replaceBlock = [
      `{% change id="${paragraph.id}" fingerprint="${paragraph.fingerprint}" style="${paragraph.style}" edit="rewrite" format="inherit-source-paragraph" %}`,
      '{% before %}', 'Original provision.', '{% /before %}',
      '{% after %}', 'Revised provision.', '{% /after %}',
      '{% /change %}',
    ].join('\n');
    const firstBlock = new RegExp(`\\{% para id="${paragraph.id}"[\\s\\S]*?\\{% /para %\\}`);
    const markdoc = imported.markdoc.replace(firstBlock, replaceBlock);
    expect(markdoc).toContain('Original provision.');
    const result = await compileMarkdoc(imported.anchoredSource, markdoc);
    const pairs = exportEditPairs(result.ir, { verified: result.certificate.passed });
    expect(pairs[0]).toMatchObject({ before: 'Original provision.', after: 'Revised provision.', verified: true });
    expect(pairs[0]?.rationales).toEqual([]);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.4.38
  it('[SDX-MDOC-108] edits table-cell text and paragraphs without changing table topology', async () => {
    const original = await buildDocxFromBodyXml(
      '<w:tbl><w:tblPr/>'
      + '<w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="3600"/></w:tblGrid>'
      + '<w:tr><w:tc><w:tcPr><w:tcW w:w="2400" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>Label</w:t></w:r></w:p></w:tc>'
      + '<w:tc><w:tcPr><w:tcW w:w="3600" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>Old value</w:t></w:r></w:p>'
      + '<w:p><w:r><w:t>Remove this line.</w:t></w:r></w:p></w:tc></w:tr>'
      + '</w:tbl>',
    );
    const imported = await importDocxToMarkdoc(original);
    const value = requireMarkdoc(imported.markdoc).scaffold.find((paragraph) => paragraph.originalText === 'Old value');
    if (!value) throw new Error('table value paragraph missing');
    let markdoc = withCanonicalChange(imported.markdoc, 'Old value', 'New value', 'update-cell');
    markdoc = withCanonicalChange(markdoc, 'Remove this line.', '', 'delete-cell-line');
    markdoc += [
      `{% insert-after anchor="${value.id}" edit="insert-cell-line" style-source="${value.id}" %}`,
      '{% after %}', 'Inserted line.', '{% /after %}', '{% /insert-after %}', '',
    ].join('\n');
    const result = await compileMarkdoc(imported.anchoredSource, markdoc, {
      author: 'Test Author',
      date: new Date('2026-09-18T00:00:00.000Z'),
    });

    expect(result.certificate).toMatchObject({
      passed: true,
      rejectAllEqualsSource: true,
      acceptAllEqualsClean: true,
      unsupportedStructures: ['table-grid-operations'],
    });
    const [source, clean, accepted, rejected] = await Promise.all([
      DocxDocument.load(imported.anchoredSource),
      DocxDocument.load(result.clean),
      DocxDocument.load(result.tracked),
      DocxDocument.load(result.tracked),
    ]);
    await Promise.all([accepted.acceptChanges(), rejected.rejectChanges()]);
    expect(clean.buildDocumentView().nodes.map((node) => node.raw_text)).toEqual(['Label', 'New value', 'Inserted line.']);
    expect(accepted.buildDocumentView().nodes.map((node) => node.raw_text)).toEqual(['Label', 'New value', 'Inserted line.']);
    expect(rejected.buildDocumentView().nodes.map((node) => node.raw_text)).toEqual(['Label', 'Old value', 'Remove this line.']);

    const topology = async (buffer: Buffer) => {
      const zip = await JSZip.loadAsync(buffer);
      const xml = parseXml(await zip.file('word/document.xml')!.async('string'));
      return {
        tables: xml.getElementsByTagNameNS('*', 'tbl').length,
        rows: xml.getElementsByTagNameNS('*', 'tr').length,
        cells: xml.getElementsByTagNameNS('*', 'tc').length,
        gridColumns: xml.getElementsByTagNameNS('*', 'gridCol').length,
      };
    };
    const [sourceBuffer, acceptedBuffer, rejectedBuffer] = await Promise.all([
      source.toBuffer({ cleanBookmarks: false }).then((output) => output.buffer),
      accepted.toBuffer({ cleanBookmarks: false }).then((output) => output.buffer),
      rejected.toBuffer({ cleanBookmarks: false }).then((output) => output.buffer),
    ]);
    const sourceTopology = await topology(sourceBuffer);
    expect(await topology(result.clean)).toEqual(sourceTopology);
    expect(await topology(acceptedBuffer)).toEqual(sourceTopology);
    expect(await topology(rejectedBuffer)).toEqual(sourceTopology);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.4.38
  it('[SDX-MDOC-110][SDX-MDOC-112] inserts and deletes complete table rows through canonical Markdoc', async () => {
    const original = await buildDocxFromBodyXml(
      '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/></w:tblGrid>'
      + '<w:tr><w:tc><w:p><w:r><w:t>Keep A</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Keep B</w:t></w:r></w:p></w:tc></w:tr>'
      + '<w:tr><w:tc><w:p><w:r><w:t>Delete A</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Delete B</w:t></w:r></w:p></w:tc></w:tr>'
      + '</w:tbl>',
    );
    const imported = await importDocxToMarkdoc(original);
    const scaffold = requireMarkdoc(imported.markdoc).scaffold;
    const keep = scaffold.find((paragraph) => paragraph.originalText === 'Keep A');
    const remove = scaffold.find((paragraph) => paragraph.originalText === 'Delete A');
    if (!keep || !remove) throw new Error('table row anchors missing');
    const paragraphEditedMarkdoc = withCanonicalChange(imported.markdoc, 'Keep B', 'Kept B', 'edit-existing-cell');
    const markdoc = `${paragraphEditedMarkdoc}\n`
      + `{% insert-table-rows anchor="${keep.id}" position="after" edit="add-rows" %}\n`
      + '{% row %}\n{% cell text="New 1A" /%}\n{% cell text="" /%}\n{% /row %}\n'
      + '{% row %}\n{% cell text="New 2A" /%}\n{% cell text="New 2B" /%}\n{% /row %}\n'
      + '{% /insert-table-rows %}\n'
      + `{% delete-table-row anchor="${remove.id}" edit="remove-row" /%}\n`
      + '{% rationale for="add-rows" visibility="external-facing" %}\nAdd the approved inventory rows.\n{% /rationale %}\n';

    const parsed = requireMarkdoc(markdoc);
    expect(parsed.operations.filter((operation) => operation.kind.includes('table-row'))).toHaveLength(2);
    expect(() => exportEditPairs(parsed)).toThrowError(expect.objectContaining({ code: 'STRUCTURAL_EDIT_PAIR_EXPORT_UNSUPPORTED' }));

    const result = await compileMarkdoc(imported.anchoredSource, markdoc, {
      author: 'Test Author',
      date: new Date('2026-09-20T00:00:00.000Z'),
      rationaleComments: { author: 'Reviewer', initials: 'R' },
      externalComments: true,
    });
    const [accepted, rejected] = await Promise.all([DocxDocument.load(result.tracked), DocxDocument.load(result.tracked)]);
    await Promise.all([accepted.acceptChanges(), rejected.rejectChanges()]);
    expect(result.certificate).toMatchObject({
      passed: true,
      rejectAllEqualsSource: true,
      acceptAllEqualsClean: true,
      tableTopology: {
        sourceRejectAllEqual: true,
        cleanAcceptAllEqual: true,
        unresolvedRowRevisions: { accept: 0, reject: 0 },
        diagnostics: [],
        passed: true,
      },
    });
    const [acceptedOutput, rejectedOutput] = await Promise.all([
      accepted.toBuffer({ cleanBookmarks: false }).then((output) => output.buffer),
      rejected.toBuffer({ cleanBookmarks: false }).then((output) => output.buffer),
    ]);
    const projectedText = async (buffer: Buffer) => {
      const zip = await JSZip.loadAsync(buffer);
      return parseXml(await zip.file('word/document.xml')!.async('string')).documentElement.textContent;
    };
    expect(await projectedText(acceptedOutput)).toContain('Keep AKept BNew 1ANew 2ANew 2B');
    expect(await projectedText(rejectedOutput)).toContain('Keep AKeep BDelete ADelete B');
    const rejectedZip = await JSZip.loadAsync(rejectedOutput);
    const rejectedXml = await rejectedZip.file('word/document.xml')!.async('string');
    expect(rejectedXml).toMatch(/w:name="(?:_bk_|_safe_docx_original_)/u);
    const trackedZip = await JSZip.loadAsync(result.tracked);
    const trackedXml = await trackedZip.file('word/document.xml')!.async('string');
    expect(trackedXml).toContain('commentRangeStart');
    const trackedDocument = parseXml(trackedXml);
    for (const properties of [
      ...Array.from(trackedDocument.getElementsByTagNameNS('*', 'trPr')),
      ...Array.from(trackedDocument.getElementsByTagNameNS('*', 'rPr')),
    ]) {
      const children = Array.from(properties.childNodes)
        .filter((node): node is Element => node.nodeType === 1)
        .map((node) => node.localName);
      expect(children, properties.toString()).not.toContain('commentRangeStart');
      expect(children).not.toContain('commentRangeEnd');
    }
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.4.38
  it('[SDX-MDOC-111] deletes one complete row with inverse tracked projections', async () => {
    const original = await buildDocxFromBodyXml(
      '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2400"/></w:tblGrid>'
      + '<w:tr><w:tc><w:p><w:r><w:t>Delete first.</w:t></w:r></w:p><w:p><w:r><w:t>Delete second.</w:t></w:r></w:p></w:tc></w:tr>'
      + '<w:tr><w:tc><w:p><w:r><w:t>Keep row.</w:t></w:r></w:p></w:tc></w:tr></w:tbl>',
    );
    const imported = await importDocxToMarkdoc(original);
    const anchor = requireMarkdoc(imported.markdoc).scaffold.find((paragraph) => paragraph.originalText === 'Delete first.');
    if (!anchor) throw new Error('deletion anchor missing');
    const markdoc = `${imported.markdoc}\n{% delete-table-row anchor="${anchor.id}" edit="delete-row" /%}\n`;
    const result = await compileMarkdoc(imported.anchoredSource, markdoc, {
      author: 'Test Author', date: new Date('2026-09-20T00:00:00.000Z'),
    });
    const trackedZip = await JSZip.loadAsync(result.tracked);
    const tracked = parseXml(await trackedZip.file('word/document.xml')!.async('string'));
    expect(Array.from(tracked.getElementsByTagNameNS('*', 'trPr')).some((properties) =>
      properties.getElementsByTagNameNS('*', 'del').length > 0)).toBe(true);
    expect(Array.from(tracked.getElementsByTagNameNS('*', 'rPr')).some((properties) =>
      properties.getElementsByTagNameNS('*', 'del').length > 0)).toBe(true);
    expect(Array.from(tracked.getElementsByTagNameNS('*', 'p')).some((paragraph) =>
      Array.from(paragraph.childNodes).some((child) => child.nodeType === 1 && (child as Element).localName === 'del'))).toBe(true);
    expect(tracked.getElementsByTagNameNS('*', 'delText').length).toBeGreaterThan(0);
    expect(result.certificate.tableTopology).toMatchObject({ passed: true, unresolvedRowRevisions: { accept: 0, reject: 0 } });
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.4.38
  it('[SDX-MDOC-113] rejects malformed row batches before artifact construction', async () => {
    const original = await buildDocxFromBodyXml(
      '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/></w:tblGrid>'
      + '<w:tr><w:tc><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>B</w:t></w:r></w:p></w:tc></w:tr></w:tbl>',
    );
    const imported = await importDocxToMarkdoc(original);
    const anchor = requireMarkdoc(imported.markdoc).scaffold[0]!;
    const emptyCells = `${imported.markdoc}\n{% insert-table-rows anchor="${anchor.id}" position="after" edit="empty-cells" %}\n`
      + '{% row %}\n{% cell text="" /%}\n{% cell text="" /%}\n{% /row %}\n{% /insert-table-rows %}\n';
    expect(parseMarkdoc(emptyCells)).toMatchObject({ valid: true });
    const inconsistent = `${imported.markdoc}\n{% insert-table-rows anchor="${anchor.id}" position="after" edit="bad" %}\n`
      + '{% row %}\n{% cell text="one" /%}\n{% cell text="two" /%}\n{% /row %}\n'
      + '{% row %}\n{% cell text="only one" /%}\n{% /row %}\n{% /insert-table-rows %}\n';
    expect(parseMarkdoc(inconsistent)).toMatchObject({ valid: false });
    const strayText = `${imported.markdoc}\n{% insert-table-rows anchor="${anchor.id}" position="after" edit="stray" %}\n`
      + '{% row %}\nnot a cell\n{% cell text="one" /%}\n{% cell text="two" /%}\n{% /row %}\n{% /insert-table-rows %}\n';
    expect(parseMarkdoc(strayText)).toMatchObject({ valid: false });
    const emptyOperation = `${imported.markdoc}\n{% delete-table-row anchor="${anchor.id}" edit="" /%}\n`;
    expect(parseMarkdoc(emptyOperation)).toMatchObject({ valid: false });

    const wrongWidth = `${imported.markdoc}\n{% insert-table-rows anchor="${anchor.id}" position="after" edit="bad-width" %}\n`
      + '{% row %}\n{% cell text="only one" /%}\n{% /row %}\n{% /insert-table-rows %}\n';
    await expect(compileMarkdoc(imported.anchoredSource, wrongWidth)).rejects.toMatchObject({
      code: 'TABLE_ROW_PREFLIGHT_FAILED',
      details: {
        operationId: 'bad-width',
        causeCode: 'INVALID_ARGUMENT',
        causeDetail: { feature: 'occupancy' },
      },
    });

    const allEmptyWithRationale = `${emptyCells}\n{% rationale for="empty-cells" visibility="external-facing" %}\nExplain empty placeholders.\n{% /rationale %}\n`;
    await expect(compileMarkdoc(imported.anchoredSource, allEmptyWithRationale, {
      rationaleComments: { author: 'Reviewer', initials: 'R' },
    })).rejects.toMatchObject({ code: 'RATIONALE_ANCHOR_UNAVAILABLE' });
  });

  it('[SDX-MDOC-109] rejects sole-paragraph deletion and cross-cell formatting sources', async () => {
    const original = await buildDocxFromBodyXml(
      '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/></w:tblGrid>'
      + '<w:tr><w:tc><w:p><w:r><w:t>Required cell paragraph.</w:t></w:r></w:p></w:tc>'
      + '<w:tc><w:p><w:r><w:t>Other cell.</w:t></w:r></w:p></w:tc></w:tr></w:tbl>',
    );
    const imported = await importDocxToMarkdoc(original);
    const [required, other] = requireMarkdoc(imported.markdoc).scaffold;
    if (!required || !other) throw new Error('table cell paragraphs missing');
    const deletion = withCanonicalChange(imported.markdoc, 'Required cell paragraph.', '', 'delete-cell-paragraph');
    await expect(compileMarkdoc(imported.anchoredSource, deletion)).rejects.toMatchObject({
      code: 'UNSUPPORTED_EDIT_STRUCTURE',
    });
    const crossCellInsertion = `${imported.markdoc}\n{% insert-after anchor="${required.id}" edit="cross-cell" style-source="${other.id}" %}\n{% after %}\nInserted.\n{% /after %}\n{% /insert-after %}\n`;
    await expect(compileMarkdoc(imported.anchoredSource, crossCellInsertion)).rejects.toMatchObject({
      code: 'UNSUPPORTED_EDIT_STRUCTURE',
    });
  });

  it('[SDX-MDOC-109] rejects composed deletions that would empty one table cell', async () => {
    const original = await buildDocxFromBodyXml(
      '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2400"/></w:tblGrid><w:tr><w:tc>'
      + '<w:p><w:r><w:t>First direct paragraph.</w:t></w:r></w:p>'
      + '<w:p><w:r><w:t>Second direct paragraph.</w:t></w:r></w:p>'
      + '</w:tc></w:tr></w:tbl>',
    );
    const imported = await importDocxToMarkdoc(original);
    let markdoc = withCanonicalChange(imported.markdoc, 'First direct paragraph.', '', 'delete-first');
    markdoc = withCanonicalChange(markdoc, 'Second direct paragraph.', '', 'delete-second');
    await expect(compileMarkdoc(imported.anchoredSource, markdoc)).rejects.toMatchObject({
      code: 'UNSUPPORTED_EDIT_STRUCTURE',
      message: expect.stringContaining('without a trailing paragraph'),
    });
  });

  it('[SDX-MDOC-109] rejects deletion of the trailing paragraph beside a nested table', async () => {
    const original = await buildDocxFromBodyXml(
      '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2400"/></w:tblGrid><w:tr><w:tc>'
      + '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="1200"/></w:tblGrid><w:tr><w:tc>'
      + '<w:p><w:r><w:t>Nested paragraph.</w:t></w:r></w:p></w:tc></w:tr></w:tbl>'
      + '<w:p><w:r><w:t>Outer trailing paragraph.</w:t></w:r></w:p>'
      + '</w:tc></w:tr></w:tbl>',
    );
    const imported = await importDocxToMarkdoc(original);
    const markdoc = withCanonicalChange(imported.markdoc, 'Outer trailing paragraph.', '', 'delete-trailing');
    await expect(compileMarkdoc(imported.anchoredSource, markdoc)).rejects.toMatchObject({
      code: 'UNSUPPORTED_EDIT_STRUCTURE',
      message: expect.stringContaining('without a trailing paragraph'),
    });
  });

  it('[SDX-MDOC-109] rejects deletion that would expose a nested table as the final cell block', async () => {
    const original = await buildDocxFromBodyXml(
      '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2400"/></w:tblGrid><w:tr><w:tc>'
      + '<w:p><w:r><w:t>Leading paragraph.</w:t></w:r></w:p>'
      + '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="1200"/></w:tblGrid><w:tr><w:tc>'
      + '<w:p><w:r><w:t>Nested paragraph.</w:t></w:r></w:p></w:tc></w:tr></w:tbl>'
      + '<w:p><w:r><w:t>Required trailing paragraph.</w:t></w:r></w:p>'
      + '</w:tc></w:tr></w:tbl>',
    );
    const imported = await importDocxToMarkdoc(original);
    const markdoc = withCanonicalChange(imported.markdoc, 'Required trailing paragraph.', '', 'delete-trailing');
    await expect(compileMarkdoc(imported.anchoredSource, markdoc)).rejects.toMatchObject({
      code: 'UNSUPPORTED_EDIT_STRUCTURE',
      message: expect.stringContaining('without a trailing paragraph'),
    });
  });

  it('[SDX-MDOC-109] rejects edits in vertical-merge continuation cells', async () => {
    const original = await buildDocxFromBodyXml(
      '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2400"/></w:tblGrid>'
      + '<w:tr><w:tc><w:tcPr><w:vMerge w:val="restart"/></w:tcPr><w:p><w:r><w:t>Visible merged text.</w:t></w:r></w:p></w:tc></w:tr>'
      + '<w:tr><w:tc><w:tcPr><w:vMerge/></w:tcPr><w:p><w:r><w:t>Hidden continuation text.</w:t></w:r></w:p></w:tc></w:tr>'
      + '</w:tbl>',
    );
    const imported = await importDocxToMarkdoc(original);
    const markdoc = withCanonicalChange(imported.markdoc, 'Hidden continuation text.', 'Still hidden.', 'edit-continuation');
    await expect(compileMarkdoc(imported.anchoredSource, markdoc)).rejects.toMatchObject({
      code: 'UNSUPPORTED_EDIT_STRUCTURE',
    });
  });

  it('refuses an edit in a paragraph holding a simple-field cross-reference, as for a complex-field one', async () => {
    const target = '<w:p><w:bookmarkStart w:id="1" w:name="_Ref123"/><w:r><w:t>Target clause.</w:t></w:r><w:bookmarkEnd w:id="1"/></w:p>';
    const simple = await importDocxToMarkdoc(await buildDocxFromBodyXml(target
      + '<w:p><w:r><w:t xml:space="preserve">See </w:t></w:r><w:fldSimple w:instr=" REF _Ref123 \\h "><w:r><w:t>Target clause</w:t></w:r></w:fldSimple>'
      + '<w:r><w:t xml:space="preserve"> for terms.</w:t></w:r></w:p>'));
    const complex = await importDocxToMarkdoc(await buildDocxFromBodyXml(target
      + '<w:p><w:r><w:t xml:space="preserve">See </w:t></w:r><w:r><w:fldChar w:fldCharType="begin"/></w:r>'
      + '<w:r><w:instrText xml:space="preserve"> REF _Ref123 \\h </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>'
      + '<w:r><w:t>Target clause</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>'
      + '<w:r><w:t xml:space="preserve"> for terms.</w:t></w:r></w:p>'));
    // A complex-field REF is restored as cross-reference markup whose text an edit cannot change.
    expect(complex.crossReferences.restored).toBe(1);
    const complexParagraph = requireMarkdoc(complex.markdoc).scaffold.find((entry) => entry.originalText.startsWith('See '))!;
    await expect(compileMarkdoc(complex.anchoredSource, withCanonicalChange(complex.markdoc, complexParagraph.originalText, 'See Other clause for terms.', 'edit-field')))
      .rejects.toMatchObject({ code: 'XREF_EDIT_UNSUPPORTED' });
    // A simple-field REF is not restored, so its paragraph is read-only: neither the field text nor the text beside it may change.
    const simpleParagraph = requireMarkdoc(simple.markdoc).scaffold.find((entry) => entry.originalText.startsWith('See '))!;
    for (const after of ['See Other clause for terms.', 'See Target clause for all terms.']) {
      await expect(compileMarkdoc(simple.anchoredSource, withCanonicalChange(simple.markdoc, simpleParagraph.originalText, after, 'edit-simple')))
        .rejects.toMatchObject({ code: 'UNSUPPORTED_EDIT_STRUCTURE', message: expect.stringContaining('fldSimple') });
    }
    for (const imported of [simple, complex]) {
      const plain = withCanonicalChange(imported.markdoc, 'Target clause.', 'Target clause, as amended.', 'edit-target');
      expect((await compileMarkdoc(imported.anchoredSource, plain)).certificate.passed).toBe(true);
    }
    // The simple-field paragraph may still lend its formatting to an insertion after it, and the field is kept as it is.
    const inserted = await compileMarkdoc(simple.anchoredSource, `${simple.markdoc}\n{% insert-after anchor="${simpleParagraph.id}" edit="insert-after-field" %}\n{% after %}\nInserted.\n{% /after %}\n{% /insert-after %}\n`);
    expect(inserted.certificate.passed).toBe(true);
    const cleanXml = await (await JSZip.loadAsync(inserted.clean)).file('word/document.xml')!.async('string');
    const fields = parseXml(cleanXml).getElementsByTagNameNS('http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'fldSimple');
    expect(fields.length).toBe(1);
    expect(fields[0]!.getAttributeNS('http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'instr')).toBe(' REF _Ref123 \\h ');
  });

  it('[SDX-MDOC-63] exports paired rationale records without collapsing visibility', async () => {
    const original = await buildSyntheticDocx({ paragraphs: ['Original provision.'] });
    const imported = await importDocxToMarkdoc(original);
    const paragraph = requireMarkdoc(imported.markdoc).scaffold[0]!;
    const markdoc = imported.markdoc.replace(
      new RegExp(`\\{% para id="${paragraph.id}"[\\s\\S]*?\\{% /para %\\}`),
      `{% change id="${paragraph.id}" fingerprint="${paragraph.fingerprint}" style="${paragraph.style}" edit="rewrite" format="inherit-source-paragraph" %}\n{% before %}\nOriginal provision.\n{% /before %}\n{% after %}\nRevised provision.\n{% /after %}\n{% /change %}`,
    ) + '\n{% rationale for="rewrite" visibility="internal" %}\nPrivate record.\n{% /rationale %}\n{% rationale for="rewrite" visibility="external-facing" %}\nPublic explanation.\n{% /rationale %}\n';
    const pair = exportEditPairs(requireMarkdoc(markdoc))[0]!;
    expect(pair.rationales).toEqual([
      { operationId: 'rewrite', text: 'Private record.', visibility: 'internal' },
      { operationId: 'rewrite', text: 'Public explanation.', visibility: 'external-facing' },
    ]);
    expect(pair).not.toHaveProperty('rationale');
    expect(pair).not.toHaveProperty('visibility');
  });

  it('[SDX-MDOC-04][SDX-MDOC-08] rejects nested revisions and orphan rationale', async () => {
    const original = await buildSyntheticDocx({ paragraphs: ['Text.'] });
    const imported = await importDocxToMarkdoc(original);
    const paragraph = requireMarkdoc(imported.markdoc).scaffold[0]!;
    const invalid = [
      `{% source sha256="${imported.source.sha256}" paragraphs=1 /%}`,
      `{% para id="${paragraph.id}" fingerprint="${paragraph.fingerprint}" style="${paragraph.style}" edit="bad" %}`,
      '{% del %}A {% ins %}nested{% /ins %} edit{% /del %}',
      '{% /para %}',
      '{% rationale for="missing" %}Orphan.{% /rationale %}',
    ].join('\n');
    expect(() => requireMarkdoc(invalid)).toThrow(DocxMarkdocError);
  });

  it('[SDX-MDOC-06][SDX-MDOC-14] fails before output when the source hash drifts', async () => {
    const original = await buildSyntheticDocx({ paragraphs: ['Text.'] });
    const imported = await importDocxToMarkdoc(original);
    const other = await buildSyntheticDocx({ paragraphs: ['Other.'] });
    await expect(compileMarkdoc(other, imported.markdoc)).rejects.toMatchObject({ code: 'SOURCE_HASH_DRIFT' });
  });

  it('rejects a parent-child slice before mutation and returns the last descendant', async () => {
    const imported = await importDocxToMarkdoc(await structuralFixture());
    const [parent] = requireMarkdoc(imported.markdoc).scaffold;
    if (!parent) throw new Error('fixture parent missing');
    const insertion = `${imported.markdoc}\n{% insert-after anchor="${parent.id}" edit="new-section" style-source="${parent.id}" %}\n{% after %}\nNew section.\n{% /after %}\n{% /insert-after %}\n`;
    const validated = await validateMarkdocAgainstSource(imported.anchoredSource, insertion);
    expect(validated.diagnostics).toContainEqual(expect.objectContaining({
      code: 'PARENT_CHILD_SLICE', suggested_anchor_id: validated.ir.scaffold[2]!.id,
    }));
    await expect(compileMarkdoc(imported.anchoredSource, insertion)).rejects.toMatchObject({
      code: 'STRUCTURAL_VALIDATION_FAILED',
    });
  });

  it('requires the NVCA-style Heading2 and HeadingPara2 pair and preserves their boundary', async () => {
    const imported = await importDocxToMarkdoc(await bondedRunInFixture());
    const [headingPeer, bodyPeer, , , parent] = requireMarkdoc(imported.markdoc).scaffold;
    if (!headingPeer || !bodyPeer || !parent) throw new Error('run-in fixture missing');
    const loneHeading = `${imported.markdoc}\n{% insert-after anchor="${parent.id}" edit="heading" style-source="${headingPeer.id}" %}\n{% after %}\n2.1 Additional Representation. The Company shall provide notice.\n{% /after %}\n{% /insert-after %}\n`;
    await expect(compileMarkdoc(imported.anchoredSource, loneHeading)).rejects.toMatchObject({
      code: 'STRUCTURAL_VALIDATION_FAILED',
      details: expect.arrayContaining([expect.objectContaining({ code: 'BONDED_PARAGRAPH_PAIR_REQUIRED' })]),
    });

    // Repeated AFTER insertions reverse at the same anchor, so body is applied
    // first and heading second to produce heading → body in the clean document.
    const paired = `${imported.markdoc}\n{% insert-after anchor="${parent.id}" edit="body" style-source="${bodyPeer.id}" %}\n{% after %}\nThe Company shall provide notice.\n{% /after %}\n{% /insert-after %}\n{% insert-after anchor="${parent.id}" edit="heading" style-source="${headingPeer.id}" %}\n{% after %}\n2.1 Additional Representation.\n{% /after %}\n{% /insert-after %}\n`;
    const result = await compileMarkdoc(imported.anchoredSource, paired);
    const clean = await DocxDocument.load(result.clean);
    expect(clean.buildDocumentView().nodes.slice(-3).map((node) => [node.raw_text, node.paragraph_style_id])).toEqual([
      ['Parent section.', 'Heading1'],
      ['2.1 Additional Representation.', 'Heading2'],
      ['The Company shall provide notice.', 'HeadingPara2'],
    ]);
  });

  it('does not bond an ordinary heading to its repeated follower without a style separator', async () => {
    const imported = await importDocxToMarkdoc(await bondedRunInFixture(false));
    const [headingPeer, , , , parent] = requireMarkdoc(imported.markdoc).scaffold;
    if (!headingPeer || !parent) throw new Error('fixture missing');
    const loneHeading = `${imported.markdoc}\n{% insert-after anchor="${parent.id}" edit="heading" style-source="${headingPeer.id}" %}\n{% after %}\n2.1 Additional Heading.\n{% /after %}\n{% /insert-after %}\n`;
    const result = await compileMarkdoc(imported.anchoredSource, loneHeading);
    expect(result.structuralDiagnostics.filter((item) => item.code.startsWith('BONDED'))).toEqual([]);
  });

  it('[SDX-MDOC-01] preserves source-significant boundary spaces and literal entities', async () => {
    const text = '  # Price * &amp; value  ';
    const original = await buildSyntheticDocx({ paragraphs: [text] });
    const imported = await importDocxToMarkdoc(original);
    expect(imported.markdoc).toContain('&#32;&#32;');
    expect(requireMarkdoc(imported.markdoc).scaffold[0]?.originalText).toBe(text);
    const result = await compileMarkdoc(imported.anchoredSource, imported.markdoc);
    expect(result.certificate.passed).toBe(true);
  });

  it('[SDX-MDOC-01][SDX-MDOC-13] preserves trailing tabs in signature-label paragraphs during untouched replay', async () => {
    // Public form documents commonly use literal tabs as blank signature lines.
    // CommonMark discards them at line boundaries unless import encodes them.
    const original = await buildSyntheticDocx({ paragraphs: ['By:\t\t', 'Address:\t\t\n\t', 'Total Cash \nPurchase Price'] });
    const imported = await importDocxToMarkdoc(original);
    expect(imported.markdoc).toContain('By:&#9;&#9;');
    expect(imported.markdoc).toContain('Address:&#9;&#9;&#10;&#9;');
    expect(imported.markdoc).toContain('Total Cash &#10;Purchase Price');
    expect(requireMarkdoc(imported.markdoc).scaffold.map((paragraph) => paragraph.originalText))
      .toEqual(['By:\t\t', 'Address:\t\t\n\t', 'Total Cash \nPurchase Price']);
    const result = await compileMarkdoc(imported.anchoredSource, imported.markdoc);
    expect(result.certificate).toMatchObject({ rejectAllEqualsSource: true, acceptAllEqualsClean: true, passed: true });
  });

  it('[SDX-MDOC-01][SDX-MDOC-72][SDX-MDOC-81] rejects unsupported public NVCA footnotes atomically', async () => {
    const directory = fileURLToPath(new URL('../../../tests/test_documents/nvca-regression/', import.meta.url));
    for (const name of ['source.docx']) {
      await expect(importDocxToMarkdoc(await readFile(`${directory}${name}`))).rejects.toMatchObject({
        code: 'ANNOTATION_IMPORT_UNSUPPORTED',
        details: { annotationId: 'footnote:2', element: 'w:tab' },
      });
    }
  }, 60_000);

  it('[SDX-MDOC-05][SDX-MDOC-13] applies and verifies paragraph insertion and deletion from stable anchors', async () => {
    const original = await buildSyntheticDocx({ paragraphs: ['Keep.', 'Delete me.', 'Stable tail context.'] });
    const imported = await importDocxToMarkdoc(original);
    const [keep, remove] = requireMarkdoc(imported.markdoc).scaffold;
    if (!keep || !remove) throw new Error('fixture paragraphs missing');
    const deletion = `{% change id="${remove.id}" fingerprint="${remove.fingerprint}" style="${remove.style}" edit="delete" format="inherit-source-paragraph" %}\n{% before %}\nDelete me.\n{% /before %}\n{% after %}\n{% /after %}\n{% /change %}`;
    const removeBlock = new RegExp(`\\{% para id="${remove.id}"[\\s\\S]*?\\{% /para %\\}`);
    const markdoc = `${imported.markdoc.replace(removeBlock, deletion)}\n{% insert-after anchor="${keep.id}" edit="insert" style-source="${keep.id}" %}\n{% after %}\nInserted.\n{% /after %}\n{% /insert-after %}\n`;
    const parsed = parseMarkdoc(markdoc);
    if (!parsed.valid) throw new Error(JSON.stringify(parsed.issues));
    const result = await compileMarkdoc(imported.anchoredSource, markdoc);
    const clean = await DocxDocument.load(result.clean);
    expect(clean.buildDocumentView().nodes.map((node) => node.raw_text)).toEqual(['Keep.', 'Inserted.', 'Stable tail context.']);
    expect(result.certificate).toMatchObject({ rejectAllEqualsSource: true, acceptAllEqualsClean: true, passed: true });
  });

  it('[SDX-MDOC-05][SDX-MDOC-09][SDX-MDOC-13] edits numbered paragraphs without changing list topology', async () => {
    const original = await numberedFixture();
    const imported = await importDocxToMarkdoc(original);
    const [first, second, third] = requireMarkdoc(imported.markdoc).scaffold;
    if (!first || !second || !third) throw new Error('numbered fixture paragraphs missing');

    let markdoc = withCanonicalChange(imported.markdoc, 'First item.', 'First item revised.', 'replace-numbered');
    markdoc = withCanonicalChange(markdoc, 'Second item.', '', 'delete-numbered');
    markdoc += [
      `{% insert-after anchor="${first.id}" edit="insert-numbered" style-source="${first.id}" %}`,
      '{% after %}', 'Inserted item.', '{% /after %}', '{% /insert-after %}', '',
    ].join('\n');

    const parsedNumbered = parseMarkdoc(markdoc);
    if (!parsedNumbered.valid) throw new Error(JSON.stringify(parsedNumbered.issues));
    const result = await compileMarkdoc(imported.anchoredSource, markdoc);
    const clean = await DocxDocument.load(result.clean);
    expect(clean.buildDocumentView().nodes.map((node) => node.raw_text)).toEqual([
      'First item revised.', 'Inserted item.', 'Third item.',
    ]);
    expect(result.certificate).toMatchObject({ rejectAllEqualsSource: true, acceptAllEqualsClean: true, passed: true });

    const sourceTopology = await numberingTopology(imported.anchoredSource);
    const cleanTopology = await numberingTopology(result.clean);
    expect(sourceTopology.map((entry) => entry.signature)).toEqual([
      'ListParagraph|7|0|720|360', 'ListParagraph|7|0|720|360', 'ListParagraph|7|0|720|360',
    ]);
    expect(cleanTopology.map((entry) => entry.signature)).toEqual([
      'ListParagraph|7|0|720|360', 'ListParagraph|7|0|720|360', 'ListParagraph|7|0|720|360',
    ]);
    expect(cleanTopology.map((entry) => entry.text)).toEqual(['First item revised.', 'Inserted item.', 'Third item.']);

    const accepted = await DocxDocument.load(result.tracked);
    const rejected = await DocxDocument.load(result.tracked);
    await accepted.acceptChanges();
    await rejected.rejectChanges();
    expect(await numberingTopology((await accepted.toBuffer({ cleanBookmarks: false })).buffer)).toEqual(cleanTopology);
    expect((await numberingTopology((await rejected.toBuffer({ cleanBookmarks: false })).buffer)).map(({ text, signature }) => ({ text, signature })))
      .toEqual(sourceTopology.map(({ text, signature }) => ({ text, signature })));
  });

  it('[SDX-MDOC-06][SDX-MDOC-14] requires an explicit numbered insertion style source and rejects stale sources', async () => {
    const imported = await importDocxToMarkdoc(await numberedFixture());
    const first = requireMarkdoc(imported.markdoc).scaffold[0]!;
    const insertion = (styleSource = '') => `${imported.markdoc}\n{% insert-after anchor="${first.id}" edit="insert"${styleSource} %}\n{% after %}\nInserted.\n{% /after %}\n{% /insert-after %}\n`;
    await expect(compileMarkdoc(imported.anchoredSource, insertion()))
      .rejects.toMatchObject({ code: 'NUMBERED_INSERT_REQUIRES_STYLE_SOURCE' });
    await expect(compileMarkdoc(imported.anchoredSource, insertion(' style-source="_bk_missing"')))
      .rejects.toMatchObject({ code: 'MISSING_STYLE_SOURCE' });
  });

  it('[SDX-MDOC-06] treats a heading numbered through its paragraph style as a numbered insertion anchor', async () => {
    // The heading carries no direct numPr; its numbering comes from the
    // Heading2 style. Cloning its pPr would still create a numbered heading,
    // so the insertion must name its style source just as for direct numbering.
    const imported = await importDocxToMarkdoc(await styleNumberedHeadingFixture());
    const [heading, body] = requireMarkdoc(imported.markdoc).scaffold;
    const insertion = (styleSource = '') => `${imported.markdoc}\n{% insert-after anchor="${heading!.id}" edit="insert"${styleSource} %}\n{% after %}\nInserted.\n{% /after %}\n{% /insert-after %}\n`;
    await expect(compileMarkdoc(imported.anchoredSource, insertion()))
      .rejects.toMatchObject({ code: 'NUMBERED_INSERT_REQUIRES_STYLE_SOURCE' });
    await expect(compileMarkdoc(imported.anchoredSource, insertion(` style-source="${body!.id}"`))).resolves.toBeDefined();
  });

  it('[SDX-MDOC-16] compares adjacent revisions while retaining only supplied labels', async () => {
    const original = await buildSyntheticDocx({ paragraphs: ['The Old Name.'] });
    const imported = await importDocxToMarkdoc(original);
    const before = requireMarkdoc(imported.markdoc);
    const after = requireMarkdoc(withBeforeAfterEdit(imported.markdoc));
    expect(exportAdjacentRevisionPairs(before, after, { labels: { before: 'ai-draft', after: 'human-correction' } })[0]).toMatchObject({
      before: 'The Old Name.',
      after: 'The New Name.',
      labels: { before: 'ai-draft', after: 'human-correction' },
    });
    expect(exportAdjacentRevisionPairs(before, after)[0]).not.toHaveProperty('actor');
  });

  it('[SDX-MDOC-11] emits selective normalized detail and coalesces equivalent adjacent runs', async () => {
    const original = await buildSyntheticDocx({ paragraphs: ['Alpha beta.'] });
    const imported = await importDocxToMarkdoc(original);
    const source = await DocxDocument.load(imported.anchoredSource);
    const paragraph = source.getParagraphs()[0]!;
    const run = getFirstElement(paragraph, 'r');
    const text = getFirstElement(run, 't');
    text.textContent = 'Alpha ';
    const clone = run.cloneNode(true) as Element;
    getFirstElement(clone, 't').textContent = 'beta.';
    paragraph.appendChild(clone);
    const splitSource = (await source.toBuffer({ cleanBookmarks: false })).buffer;
    const id = source.buildDocumentView().nodes[0]!.id;

    const detail = await inspectMarkdocSource(splitSource, { paragraphIds: [id] });

    expect(detail).toHaveLength(1);
    expect(detail[0]?.normalizedRuns).toEqual([
      expect.objectContaining({ text: 'Alpha beta.', sourceRunCount: 2 }),
    ]);
    expect(detail[0]?.paragraphPropertySha256).toMatch(/^[0-9a-f]{64}$/);
    await expect(inspectMarkdocSource(splitSource, { paragraphIds: ['_bk_missing'] })).rejects.toMatchObject({ code: 'UNKNOWN_INSPECTION_ANCHOR' });
  });

  it('[SDX-MDOC-06][SDX-MDOC-10][SDX-MDOC-14] fails closed on anchor, fingerprint, scaffold, and mixed-format drift', async () => {
    const original = await buildSyntheticDocx({ paragraphs: ['Alpha beta.', 'Context.'] });
    const imported = await importDocxToMarkdoc(original);
    const canonical = withCanonicalChange(imported.markdoc, 'Alpha beta.', 'Alpha revised.');
    await expect(compileMarkdoc(imported.anchoredSource, canonical.replace(/id="_bk_[^"]+"/, 'id="_bk_missing"')))
      .rejects.toMatchObject({ code: 'SCAFFOLD_ORDER_DRIFT' });
    await expect(compileMarkdoc(imported.anchoredSource, canonical.replace(/fingerprint="[^"]+"/, 'fingerprint="sha256:nfkc:stale"')))
      .rejects.toMatchObject({ code: 'FINGERPRINT_DRIFT' });
    const oneBlockRemoved = canonical.replace(/\n\{% para id="[^"]+"[\s\S]*?\{% \/para %\}\n?/, '\n');
    await expect(compileMarkdoc(imported.anchoredSource, oneBlockRemoved)).rejects.toMatchObject({ code: 'SCAFFOLD_DRIFT' });

    const mixed = await DocxDocument.load(imported.anchoredSource);
    const paragraph = mixed.getParagraphs()[0]!;
    const run = getFirstElement(paragraph, 'r');
    const text = getFirstElement(run, 't');
    text.textContent = 'Alpha ';
    const clone = run.cloneNode(true) as Element;
    getFirstElement(clone, 't').textContent = 'beta.';
    const rPr = clone.ownerDocument!.createElementNS('http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'w:rPr');
    rPr.appendChild(clone.ownerDocument!.createElementNS('http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'w:b'));
    clone.insertBefore(rPr, clone.firstChild);
    paragraph.appendChild(clone);
    const mixedBuffer = (await mixed.toBuffer({ cleanBookmarks: false })).buffer;
    const mixedImported = await importDocxToMarkdoc(mixedBuffer);
    // Inserting "-" exactly between "Alpha " (plain) and "beta." (bold) shares
    // no edge character with either side, so the plain/bold choice is
    // genuinely open and must fail closed. (A space-delimited insertion such
    // as "Alpha inserted beta." has an equivalent offset inside the plain run;
    // see insertion-placement.test.ts and #1167.)
    const ambiguous = withCanonicalChange(mixedImported.markdoc, 'Alpha beta.', 'Alpha -beta.');
    await expect(compileMarkdoc(mixedImported.anchoredSource, ambiguous)).rejects.toMatchObject({ code: 'MIXED_FORMATTING_REQUIRES_DETAIL' });
    const mixedChange = withCanonicalChange(mixedImported.markdoc, 'Alpha beta.', 'Alpha inserted beta.');
    const resolved = mixedChange.replace(
      'format="inherit-source-paragraph"',
      'format="inherit-source-paragraph" format-source="Alpha "',
    );
    const resolvedResult = await compileMarkdoc(mixedImported.anchoredSource, resolved);
    const resolvedClean = await DocxDocument.load(resolvedResult.clean);
    expect(runFormatProjection(resolvedClean.getParagraphs()[0]!)).toEqual([
      { text: 'Alpha inserted ', bold: false },
      { text: 'beta.', bold: true },
    ]);
  });

  it('[SDX-MDOC-157] preserves mixed emphasis across localized founding-member edits', async () => {
    const original = await buildSyntheticDocx({ paragraphs: ['Founding Members: Alice and Bob.', 'Context.'] });
    const styled = await DocxDocument.load(original);
    setParagraphRuns(styled.getParagraphs()[0]!, [
      { text: 'Founding Members: ' },
      { text: 'Alice and Bob.', bold: true },
    ]);
    const imported = await importDocxToMarkdoc((await styled.toBuffer({ cleanBookmarks: false })).buffer);
    const markdoc = withCanonicalChange(
      imported.markdoc,
      'Founding Members: Alice and Bob.',
      'Initial Members: Alice and Carol.',
    );
    const result = await compileMarkdoc(imported.anchoredSource, markdoc);
    expect(result.certificate).toMatchObject({ passed: true, rejectAllEqualsSource: true, acceptAllEqualsClean: true });

    const clean = await DocxDocument.load(result.clean);
    expect(runFormatProjection(clean.getParagraphs()[0]!)).toEqual([
      { text: 'Initial Members: ', bold: false },
      { text: 'Alice and Carol.', bold: true },
    ]);
  });

  it('[SDX-MDOC-157] deletes a mixed-format witness line without flattening adjacent content', async () => {
    const original = await buildSyntheticDocx({ paragraphs: ['Operative text.', 'Witness: ____________________', 'Following text.'] });
    const styled = await DocxDocument.load(original);
    setParagraphRuns(styled.getParagraphs()[1]!, [
      { text: 'Witness:', bold: true },
      { text: ' ____________________' },
    ]);
    const imported = await importDocxToMarkdoc((await styled.toBuffer({ cleanBookmarks: false })).buffer);
    const markdoc = withCanonicalChange(imported.markdoc, 'Witness: ____________________', '');
    const result = await compileMarkdoc(imported.anchoredSource, markdoc);
    expect(result.certificate).toMatchObject({ passed: true, rejectAllEqualsSource: true, acceptAllEqualsClean: true });

    const clean = await DocxDocument.load(result.clean);
    expect(clean.buildDocumentView().nodes.map((node) => node.raw_text)).toEqual(['Operative text.', 'Following text.']);
    expect(runFormatProjection(clean.getParagraphs()[0]!)).toEqual([{ text: 'Operative text.', bold: false }]);
    expect(runFormatProjection(clean.getParagraphs()[1]!)).toEqual([{ text: 'Following text.', bold: false }]);
  });

  it('[SDX-MDOC-17][SDX-MDOC-20] separates exact projection from blocked draft completeness and orphan remnants', async () => {
    const original = await buildSyntheticDocx({ paragraphs: ['The Old Name.', 'Legacy certification remains.'] });
    const imported = await importDocxToMarkdoc(original);
    const markdoc = `${withBeforeAfterEdit(imported.markdoc)}
{% requirement id="remove-remnant" satisfied-by="remove-certification" %}
Remove the obsolete certification block as one drafting decision.
{% /requirement %}
{% assert id="no-legacy-remnant" kind="absent" text="Legacy certification" /%}
`;

    const result = await compileMarkdoc(imported.anchoredSource, markdoc);

    expect(result.certificate).toMatchObject({
      passed: false,
      projectionPassed: true,
      draftCompletenessPassed: false,
      deliveryReady: false,
    });
    expect(result.certificate.completeness.requirements).toEqual([
      expect.objectContaining({ id: 'remove-remnant', status: 'blocked', missingOperations: ['remove-certification'] }),
    ]);
    expect(result.certificate.completeness.assertions).toEqual([
      expect.objectContaining({ id: 'no-legacy-remnant', passed: false }),
    ]);
    expect(result.clean).toBeInstanceOf(Buffer);
    expect(result.tracked).toBeInstanceOf(Buffer);
  });

  it('[SDX-MDOC-18] accepts only an explicit human-supplied waiver and records it in the delivery certificate', async () => {
    const original = await buildSyntheticDocx({ paragraphs: ['The Old Name.'] });
    const imported = await importDocxToMarkdoc(original);
    const markdoc = `${withBeforeAfterEdit(imported.markdoc)}
{% requirement id="deferred-decision" satisfied-by="future-operation" %}
Resolve the deferred drafting decision.
{% /requirement %}
{% waiver for="deferred-decision" authority="reviewing-lawyer" %}
The reviewer expressly deferred this decision to a later instrument.
{% /waiver %}
{% assert id="new-name-present" kind="present" text="The New Name." /%}
`;

    const result = await compileMarkdoc(imported.anchoredSource, markdoc);

    expect(result.certificate).toMatchObject({ passed: true, draftCompletenessPassed: true, deliveryReady: true });
    expect(result.certificate.completeness.requirements[0]).toMatchObject({
      status: 'waived',
      waiver: { authority: 'reviewing-lawyer', reason: 'The reviewer expressly deferred this decision to a later instrument.' },
    });
    expect(() => requireMarkdoc(markdoc.replace('The reviewer expressly deferred this decision to a later instrument.', '')))
      .toThrow(DocxMarkdocError);
  });

  it('[SDX-MDOC-19] rejects an incomplete atomic change set before any member can apply', async () => {
    const original = await buildSyntheticDocx({ paragraphs: ['The Old Name.'] });
    const imported = await importDocxToMarkdoc(original);
    const markdoc = `${withBeforeAfterEdit(imported.markdoc)}
{% change-set id="remove-certification-block" edits="rename,remove-witness-line" atomic=true /%}
`;

    await expect(compileMarkdoc(imported.anchoredSource, markdoc)).rejects.toMatchObject({
      code: 'INCOMPLETE_ATOMIC_CHANGE_SET',
      details: { changeSets: [expect.objectContaining({ id: 'remove-certification-block', missingOperations: ['remove-witness-line'] })] },
    });
  });

  it('[SDX-MDOC-19] certifies a complete atomic change set', async () => {
    const original = await buildSyntheticDocx({ paragraphs: ['The Old Name.'] });
    const imported = await importDocxToMarkdoc(original);
    const markdoc = `${withBeforeAfterEdit(imported.markdoc)}
{% change-set id="rename-unit" edits="rename" atomic=true /%}
{% requirement id="rename-required" satisfied-by="rename" %}
Use the current name.
{% /requirement %}
`;

    const result = await compileMarkdoc(imported.anchoredSource, markdoc);
    expect(result.certificate.deliveryReady).toBe(true);
    expect(result.certificate.completeness.changeSets).toEqual([
      { id: 'rename-unit', complete: true, appliedOperations: ['rename'], missingOperations: [] },
    ]);
  });

  it('[SDX-MDOC-158] requires and applies an exact run source for insertion from a mixed numbered paragraph', async () => {
    const original = await buildSyntheticDocx({ paragraphs: ['Defined item — source details.', 'Following text.'] });
    const styled = await DocxDocument.load(original);
    const sourceParagraph = styled.getParagraphs()[0]!;
    setParagraphRuns(sourceParagraph, [
      { text: 'Defined item', bold: true },
      { text: ' — source details.' },
    ]);
    addDirectNumbering(sourceParagraph, '7', '1');
    const imported = await importDocxToMarkdoc((await styled.toBuffer({ cleanBookmarks: false })).buffer);
    const sourceId = requireMarkdoc(imported.markdoc).scaffold[0]!.id;
    const insertion = [
      `{% insert-after anchor="${sourceId}" edit="insert-item" style-source="${sourceId}" %}`,
      '{% after %}', 'Inserted item.', '{% /after %}', '{% /insert-after %}',
    ].join('\n');
    await expect(compileMarkdoc(imported.anchoredSource, `${imported.markdoc}\n${insertion}`))
      .rejects.toMatchObject({ code: 'MIXED_FORMATTING_REQUIRES_DETAIL' });

    const resolved = insertion.replace(
      'style-source="',
      'format-source="Defined item" style-source="',
    );
    const result = await compileMarkdoc(imported.anchoredSource, `${imported.markdoc}\n${resolved}`);
    expect(result.certificate).toMatchObject({ passed: true, rejectAllEqualsSource: true, acceptAllEqualsClean: true });
    const clean = await DocxDocument.load(result.clean);
    expect(clean.buildDocumentView().nodes.map((node) => node.raw_text)).toEqual([
      'Defined item — source details.', 'Inserted item.', 'Following text.',
    ]);
    expect(runFormatProjection(clean.getParagraphs()[1]!)).toEqual([{ text: 'Inserted item.', bold: true }]);
    expect(directChild(directChild(clean.getParagraphs()[1]!, 'pPr')!, 'numPr')?.toString()).toContain('w:numId');
  });
});

function directChild(parent: Element, localName: string): Element | undefined {
  return Array.from(parent.childNodes)
    .find((child): child is Element => child.nodeType === 1 && (child as Element).localName === localName);
}

function addDirectNumbering(paragraph: Element, numId: string, level: string): void {
  const doc = paragraph.ownerDocument!;
  let pPr = directChild(paragraph, 'pPr');
  if (!pPr) {
    pPr = doc.createElementNS('http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'w:pPr');
    paragraph.insertBefore(pPr, paragraph.firstChild);
  }
  const numPr = doc.createElementNS('http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'w:numPr');
  const ilvl = doc.createElementNS('http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'w:ilvl');
  ilvl.setAttribute('w:val', level);
  const number = doc.createElementNS('http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'w:numId');
  number.setAttribute('w:val', numId);
  numPr.appendChild(ilvl);
  numPr.appendChild(number);
  pPr.appendChild(numPr);
}

function setParagraphRuns(paragraph: Element, runs: Array<{ text: string; bold?: boolean }>): void {
  const doc = paragraph.ownerDocument!;
  for (const child of Array.from(paragraph.childNodes)) {
    if (child.nodeType === 1 && (child as Element).localName === 'r') paragraph.removeChild(child);
  }
  for (const item of runs) {
    const run = doc.createElementNS('http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'w:r');
    if (item.bold) {
      const rPr = doc.createElementNS('http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'w:rPr');
      rPr.appendChild(doc.createElementNS('http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'w:b'));
      run.appendChild(rPr);
    }
    const text = doc.createElementNS('http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'w:t');
    if (item.text.startsWith(' ') || item.text.endsWith(' ')) text.setAttribute('xml:space', 'preserve');
    text.textContent = item.text;
    run.appendChild(text);
    paragraph.appendChild(run);
  }
}

function runFormatProjection(paragraph: Element): Array<{ text: string; bold: boolean }> {
  const projected = Array.from(paragraph.childNodes)
    .filter((child): child is Element => child.nodeType === 1 && (child as Element).localName === 'r')
    .map((run) => ({
      text: Array.from(run.getElementsByTagName('*')).filter((el) => el.localName === 't').map((el) => el.textContent ?? '').join(''),
      bold: Array.from(run.getElementsByTagName('*')).some((el) => el.localName === 'b'),
    }))
    .filter((run) => run.text.length > 0);
  return projected.reduce<Array<{ text: string; bold: boolean }>>((result, run) => {
    const previous = result[result.length - 1];
    if (previous?.bold === run.bold) previous.text += run.text;
    else result.push(run);
    return result;
  }, []);
}

function getFirstElement(parent: Element, localName: string): Element {
  const element = Array.from(parent.getElementsByTagName('*')).find((candidate) => candidate.localName === localName);
  if (!element) throw new Error(`Missing ${localName}`);
  return element;
}

function withCanonicalChange(markdoc: string, before: string, after: string, operation = 'change'): string {
  const source = requireMarkdoc(markdoc).scaffold.find((paragraph) => paragraph.originalText === before);
  if (!source) throw new Error(`Fixture paragraph not found: ${before}`);
  const escapedId = source.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const pattern = new RegExp(`\\{% para (id="${escapedId}"[^\\n]*) %\\}[\\s\\S]*?\\{% /para %\\}`);
  const match = markdoc.match(pattern);
  if (!match?.[1]) throw new Error(`Fixture paragraph block not found: ${before}`);
  return markdoc.replace(pattern, [
    `{% change ${match[1]} edit="${operation}" format="inherit-source-paragraph" %}`,
    '{% before %}', before, '{% /before %}',
    '{% after %}', after, '{% /after %}',
    '{% /change %}',
  ].join('\n'));
}

async function numberedFixture(): Promise<Buffer> {
  const paragraph = (text: string) => [
    '<w:p>',
    '<w:pPr><w:pStyle w:val="ListParagraph"/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="7"/></w:numPr><w:ind w:left="720" w:hanging="360"/></w:pPr>',
    `<w:r><w:t>${text}</w:t></w:r>`,
    '</w:p>',
  ].join('');
  return buildDocxFromParts({
    bodyXml: [paragraph('First item.'), paragraph('Second item.'), paragraph('Third item.')].join(''),
    numberingXml: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:abstractNum w:abstractNumId="3"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl></w:abstractNum><w:num w:numId="7"><w:abstractNumId w:val="3"/></w:num></w:numbering>',
  });
}

async function styleNumberedHeadingFixture(): Promise<Buffer> {
  return buildDocxFromParts({
    bodyXml: '<w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:r><w:t>Definitions.</w:t></w:r></w:p><w:p><w:r><w:t>Body text.</w:t></w:r></w:p>',
    stylesXml: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style><w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:pPr><w:numPr><w:numId w:val="7"/></w:numPr><w:outlineLvl w:val="1"/></w:pPr></w:style></w:styles>',
    numberingXml: '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:abstractNum w:abstractNumId="3"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:pStyle w:val="Heading2"/><w:lvlText w:val="Section %1."/></w:lvl></w:abstractNum><w:num w:numId="7"><w:abstractNumId w:val="3"/></w:num></w:numbering>',
  });
}

async function structuralFixture(): Promise<Buffer> {
  const paragraph = (style: string, text: string) => `<w:p><w:pPr><w:pStyle w:val="${style}"/></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
  return buildDocxFromParts({
    bodyXml: [paragraph('Heading1', 'Parent.'), paragraph('Heading2', 'Child.'), paragraph('Heading3', 'Grandchild.'), paragraph('Heading1', 'Sibling.')].join(''),
    stylesXml: headingStylesXml(),
  });
}

async function bondedRunInFixture(runIn = true): Promise<Buffer> {
  // NVCA run-in headings end in a Word style separator: the heading's
  // paragraph mark is hidden with w:specVanish so the body renders inline.
  const separator = '<w:rPr><w:vanish/><w:specVanish/></w:rPr>';
  const paragraph = (style: string, text: string) => `<w:p><w:pPr><w:pStyle w:val="${style}"/>${runIn && style === 'Heading2' ? separator : ''}</w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
  return buildDocxFromParts({
    bodyXml: [
      paragraph('Heading2', 'Existing heading one.'), paragraph('HeadingPara2', 'Existing body one.'),
      paragraph('Heading2', 'Existing heading two.'), paragraph('HeadingPara2', 'Existing body two.'),
      paragraph('Heading1', 'Parent section.'),
    ].join(''),
    stylesXml: headingStylesXml(true),
  });
}

function headingStylesXml(includeRunIn = false): string {
  const style = (id: string, name: string, level?: number) => `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/>${level == null ? '' : `<w:pPr><w:outlineLvl w:val="${level}"/></w:pPr>`}</w:style>`;
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${style('Normal', 'Normal')}${style('Heading1', 'heading 1', 0)}${style('Heading2', 'heading 2', 1)}${style('Heading3', 'heading 3', 2)}${includeRunIn ? style('HeadingPara2', 'Heading Para 2') : ''}</w:styles>`;
}

async function numberingTopology(buffer: Buffer): Promise<Array<{ text: string; signature: string }>> {
  const zip = await JSZip.loadAsync(buffer);
  const xml = await zip.file('word/document.xml')!.async('string');
  const doc = parseXml(xml);
  return Array.from(doc.getElementsByTagNameNS('http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'p'))
    .filter((paragraph) => paragraph.getElementsByTagNameNS('http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'numPr').length > 0)
    .map((paragraph) => {
      const value = (name: string, attribute = 'val') => paragraph
        .getElementsByTagNameNS('http://schemas.openxmlformats.org/wordprocessingml/2006/main', name)[0]
        ?.getAttributeNS('http://schemas.openxmlformats.org/wordprocessingml/2006/main', attribute) ?? '';
      const texts = Array.from(paragraph.getElementsByTagNameNS('http://schemas.openxmlformats.org/wordprocessingml/2006/main', 't'));
      return {
        text: texts.map((node) => node.textContent ?? '').join(''),
        signature: [value('pStyle'), value('numId'), value('ilvl'), value('ind', 'left'), value('ind', 'hanging')].join('|'),
      };
    });
}

/** @see https://github.com/UseJunior/safe-docx/issues/1975 */
describe('README edit examples', () => {
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  const EDIT_TAG = /\{% (?:before|after|change|replace-source|delete-source|insert-before|insert-after|insert-table-rows|insert-table-column|delete-table-row)(?![\w-])/u;
  /** Every README example that edits an imported document. */
  const examples = Array.from(readme.matchAll(/^([ \t]*)```[^\n`]*\n([\s\S]*?)^\1```$/gmu), (match) => match[2]!)
    .filter((example) => EDIT_TAG.test(example));

  const run = (text: string, properties = '') => `<w:r>${properties && `<w:rPr>${properties}</w:rPr>`}<w:t xml:space="preserve">${text}</w:t></w:r>`;
  const paragraph = (runs: string, properties = '') => `<w:p>${properties && `<w:pPr>${properties}</w:pPr>`}${runs}</w:p>`;
  const table = (rows: string[][]) => '<w:tbl><w:tblPr><w:tblW w:w="4800" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/></w:tblGrid>'
    + rows.map((cells) => `<w:tr>${cells.map((text) => `<w:tc><w:tcPr><w:tcW w:w="2400" w:type="dxa"/></w:tcPr>${paragraph(run(text))}</w:tc>`).join('')}</w:tr>`).join('')
    + '</w:tbl>';
  const body = (bodyXml: string) => () => buildDocxFromBodyXml(bodyXml);
  const page = '<w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440" w:header="720" w:footer="720" w:gutter="0"/>';
  const HEADER_PART = 'application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml';
  const HEADER_RELATIONSHIP = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/header';

  interface Context {
    /** Text only this example holds. */
    example: string;
    source: () => Promise<Buffer>;
    /** The source text of the paragraph each placeholder bookmark stands for. */
    anchors: Record<string, string>;
    /** For an example that shows an after state alone: the before state of its edit. */
    before?: string;
  }

  const contexts: Context[] = [
    {
      example: 'edit="update-entity-name"',
      source: body(paragraph(run('The Old Name.'))),
      anchors: { '_bk_...': 'The Old Name.' },
    },
    {
      example: 'edit="update-date"',
      source: () => buildDocxWithAncillaryParts({
        bodyXml: paragraph(run('Body.')),
        sectPrXml: `<w:sectPr><w:headerReference w:type="default" r:id="rIdHeader"/>${page}</w:sectPr>`,
        relationships: [{ id: 'rIdHeader', type: HEADER_RELATIONSHIP, target: 'header1.xml' }],
        parts: [{
          path: 'word/header1.xml', contentType: HEADER_PART,
          xml: `<w:hdr xmlns:w="${OOXML.W_NS}">${paragraph(run('Draft of September 17, 2026'), '<w:pStyle w:val="Header"/>')}</w:hdr>`,
        }],
      }),
      anchors: { '_bk_…': 'Draft of September 17, 2026' },
    },
    {
      example: 'edit="revise-provision"',
      source: body(paragraph(run('The original paragraph.'))),
      anchors: { '_bk_...': 'The original paragraph.' },
    },
    {
      example: 'Dates: {% run-format',
      source: body(paragraph(run('Dates: open.'))),
      anchors: { '_bk_...': 'Dates: open.' },
      before: 'Dates: open.',
    },
    {
      example: 'Status: {% retain-format',
      source: body(paragraph(run('Status: ') + run('Complete', '<w:highlight w:val="yellow"/>'))),
      anchors: { '_bk_...': 'Status: Complete' },
      before: 'Status: Complete',
    },
    {
      example: 'edit="add-item"',
      source: body(paragraph(run('The current item.'), '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="7"/></w:numPr>') + paragraph(run('Tail.'))),
      anchors: { _bk_current_item: 'The current item.' },
    },
    {
      example: 'edit="add-inventory"',
      source: body(table([['Inventory', 'Status'], ['Obsolete', 'Closed']]) + paragraph(run('Tail.'))),
      anchors: { _bk_inventory: 'Inventory', _bk_obsolete: 'Obsolete' },
    },
    {
      example: 'edit="responses"',
      source: () => buildDocxWithAncillaryParts({
        bodyXml: table([['Inventory', 'Status'], ['Widgets', 'Open']]) + paragraph(run('Tail.')),
        sectPrXml: `<w:sectPr>${page}</w:sectPr>`,
      }),
      anchors: { _bk_inventory: 'Inventory' },
    },
    {
      example: 'edit="revise-defined-term"',
      source: body(paragraph(run('The ') + run('Defined Term', '<w:b/>') + run(' applies.'))),
      anchors: { '_bk_...': 'The Defined Term applies.' },
    },
    {
      example: 'edit="blank-date"',
      source: body(paragraph(run('2026-08-12'))),
      anchors: { '_bk_...': '2026-08-12' },
    },
  ];

  const attributes = (source: SourceParagraph) =>
    `${source.story === undefined ? '' : `story="${source.story}" `}id="${source.id}" fingerprint="${source.fingerprint}" style="${source.style}"`;

  /**
   * The example as a reader would use it: only the placeholder identities change
   * to those of the imported document; tags, layout and text stay as printed.
   */
  function applied(example: string, context: Context, markdoc: string): string {
    const { scaffold, storyScaffold = [] } = requireMarkdoc(markdoc);
    // The import already declares its source and stories.
    let edit = example.replace(/^\{% (?:source|story) .*\/%\}\n+/gmu, '');
    let base = markdoc;
    if (context.before !== undefined) {
      edit = `{% change id="_bk_..." fingerprint="..." style="Normal" edit="edit" format="inherit-source-paragraph" %}\n{% before %}\n${context.before}\n{% /before %}\n${edit}{% /change %}\n`;
    }
    for (const [placeholder, text] of Object.entries(context.anchors)) {
      const source = [...scaffold, ...storyScaffold].find((candidate) => candidate.originalText === text);
      if (!source) throw new Error(`No imported paragraph reads ${JSON.stringify(text)}.`);
      const replaced = edit.replace(/(\{% change )(?:story="[^"]*" )?id="([^"]*)" fingerprint="[^"]*" style="[^"]*"/u,
        (tag, open: string, id: string) => id === placeholder ? `${open}${attributes(source)}` : tag);
      if (replaced !== edit) base = base.replace(`{% para ${attributes(source)} %}\n${text}\n{% /para %}\n`, '');
      edit = replaced.replaceAll(`"${placeholder}"`, `"${source.id}"`);
    }
    expect(edit, 'a placeholder is left').not.toMatch(/_bk_(?:\.\.\.|…|current_item|inventory|obsolete)/u);
    return `${base}\n${edit}`;
  }

  it('has one context for each example', () => {
    expect(examples.map((example) => contexts.filter((context) => example.includes(context.example)).map((context) => context.example)))
      .toEqual(contexts.map((context) => [context.example]));
  });

  it.each(contexts)('compiles $example as printed', async (context) => {
    const example = examples.find((candidate) => candidate.includes(context.example))!;
    const imported = await importDocxToMarkdoc(await context.source());
    const result = await compileMarkdoc(imported.anchoredSource, applied(example, context, imported.markdoc));
    expect(result.certificate.passed).toBe(true);
    expect(result.ir.operations.length).toBeGreaterThan(0);
  });
});

/**
 * Table rows in an alignment gap pair by cell-text similarity, never by
 * position alone, and the cells of a paired row pair by grid interval. An
 * edited row beside an inserted row is then an in-cell edit plus one
 * whole-row insertion, and a deleted row beside an unrelated inserted row is
 * a whole-row deletion plus a whole-row insertion rather than in-row edits
 * that carry no row marker. Rows cannot be moved inside a table, so a
 * reordered row is a deletion plus an insertion.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.12
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.17
 * @conformance ECMA-376 edition 5, Part 1 § 17.4.17
 * @see https://github.com/UseJunior/safe-docx/issues/1227
 */

import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { describe, expect, test } from 'vitest';
import { DocxArchive, DocxDocument, parseXml, serializeXml } from '@usejunior/docx-core';
import { buildDocxFromBodyXml } from '../testing/ooxml-fixtures.js';
import { compareDocuments } from '../index.js';
import { acceptAllChanges, extractTextWithParagraphs, rejectAllChanges } from './trackChangesAcceptorAst.js';
import { bodyTableFootprint } from './tableTopologyGuard.js';
import { REAL_CORPUS_ENV } from '../integration/real-corpus-fixtures.js';

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const schemaScript = fileURLToPath(new URL('../../../../scripts/check_emitted_document_schema.mjs', import.meta.url));

// The issue's generator (mkdocx2.py), ported to body XML.
const p = (text: string, bold = false) =>
  `<w:p><w:r>${bold ? '<w:rPr><w:b/></w:rPr>' : ''}<w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const row = (cells: string[], bold = false) =>
  `<w:tr>${cells.map((text) => `<w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr>${p(text, bold)}</w:tc>`).join('')}</w:tr>`;
const table = (rows: Array<[string[], boolean]>, columns = 3) =>
  `<w:tbl><w:tblPr><w:tblW w:w="${columns * 3000}" w:type="dxa"/></w:tblPr><w:tblGrid>` +
  `${'<w:gridCol w:w="3000"/>'.repeat(columns)}</w:tblGrid>${rows.map(([cells, bold]) => row(cells, bold)).join('')}</w:tbl>`;
const issueBody = (paragraphs: string[], rows: Array<[string[], boolean]>) =>
  paragraphs.map((text) => p(text)).join('') + table(rows) + p('After the table, a closing paragraph.');

const base = Array.from({ length: 12 }, (_, index) =>
  `Clause ${index + 1}. The parties agree to the terms in clause ${index + 1} of this sample agreement, ` +
  'which runs for several more words to look like real prose.');
const editedBody = (() => {
  const edited = [...base];
  edited[1] = edited[1]!.replace('agree to the terms', 'agree to the revised terms');
  edited[4] = edited[4]!.replace('several more words', 'a few more words');
  edited.splice(6, 0, 'A newly inserted paragraph that did not exist in the original document at all.');
  edited.splice(9, 0, 'Another inserted paragraph, also new, placed later in the body.');
  edited[11] = edited[11]!.replace('sample agreement', 'sample contract');
  return edited;
})();
const R0: Array<[string[], boolean]> = [
  [['Item', 'Description', 'Price'], true],
  [['A', 'Widgets', '$100'], false],
  [['B', 'Gadgets', '$50'], false],
  [['', 'Total', '$150'], true],
];
const variants: Array<[string, Array<[string[], boolean]>, string]> = [
  ['row appended', [...R0, [['', 'Total with option', '$180'], false]], 'Total with option'],
  ['cell changed', [...R0.slice(0, 3), [['Option', 'Optional extra service, if authorized', '$30'], true],
    [['', 'Total with option', '$180'], false]], 'Optional extra service, if authorized'],
  ['row inserted before Total', [...R0.slice(0, 3), [['Option', 'Optional extra service', '$30'], false],
    [['', 'Total with option', '$180'], true]], 'Optional extra service'],
];

const docx = (body: string) => buildDocxFromBodyXml(body);
const xmlOf = async (buffer: Buffer) => (await DocxArchive.load(buffer)).getDocumentXml();
const directChildren = (parent: Element, name: string) =>
  Array.from(parent.childNodes).filter((node): node is Element =>
    node.nodeType === 1 && (node as Element).namespaceURI === W_NS && (node as Element).localName === name);

interface RowView { marker: string; cells: Array<{ inserted: string; deleted: string; text: string }> }

/** Row markers and per-cell inserted, deleted and current text of the first table. */
function tableView(xml: string, tableIndex = 0): RowView[] {
  const tbl = parseXml(xml).getElementsByTagNameNS(W_NS, 'tbl')[tableIndex]!;
  const textIn = (element: Element, wrapper: 'ins' | 'del') => Array.from(element.getElementsByTagNameNS(W_NS, wrapper))
    .filter((node) => node.parentNode && (node.parentNode as Element).localName !== 'rPr')
    .map((node) => Array.from(node.getElementsByTagNameNS(W_NS, wrapper === 'ins' ? 't' : 'delText'))
      .map((text) => text.textContent).join(''))
    .join(' ');
  return directChildren(tbl, 'tr').map((tr) => {
    const trPr = directChildren(tr, 'trPr')[0];
    const marker = trPr ? ['ins', 'del'].filter((name) => directChildren(trPr, name).length > 0).join(',') : '';
    return {
      marker,
      cells: directChildren(tr, 'tc').map((tc) => ({
        inserted: textIn(tc, 'ins'),
        deleted: textIn(tc, 'del'),
        text: Array.from(tc.getElementsByTagNameNS(W_NS, 't')).map((text) => text.textContent).join(''),
      })),
    };
  });
}

async function assertSchema(buffer: Buffer): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), 'sdx-rowpair-'));
  try {
    const path = join(directory, 'compared.docx');
    await writeFile(path, buffer);
    const check = spawnSync(process.execPath, [schemaScript, path], { encoding: 'utf8' });
    expect(check.status, check.stdout + check.stderr).toBe(0);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/** Accept-all projects to the revised document and reject-all to the original, with both appliers and the table footprint. */
async function assertParity(original: Buffer, revised: Buffer, compared: Buffer): Promise<void> {
  const source = await xmlOf(original);
  const target = await xmlOf(revised);
  const output = await xmlOf(compared);
  const accepted = await DocxDocument.load(compared);
  const rejected = await DocxDocument.load(compared);
  await accepted.acceptChanges();
  await rejected.rejectChanges();
  const coreAccepted = await xmlOf((await accepted.toBuffer()).buffer);
  const coreRejected = await xmlOf((await rejected.toBuffer()).buffer);
  // Inputs may carry their own revisions: compare against their projections.
  const expectedAccept = acceptAllChanges(target);
  const expectedReject = rejectAllChanges(source);
  for (const [projected, expected] of [
    [acceptAllChanges(output), expectedAccept],
    [coreAccepted, expectedAccept],
    [rejectAllChanges(output), expectedReject],
    [coreRejected, expectedReject],
  ] as const) {
    expect(extractTextWithParagraphs(projected)).toBe(extractTextWithParagraphs(expected));
    expect(bodyTableFootprint(projected)).toEqual(bodyTableFootprint(expected));
  }
}

// These cases assert word-level marks, so they pin token-minimal grouping
// explicitly rather than inheriting the readable-semantic default (#1494).
async function compareChecked(originalBody: string, revisedBody: string, detectMoves?: boolean) {
  const original = await docx(originalBody);
  const revised = await docx(revisedBody);
  const result = await compareDocuments(original, revised, {
    revisionGrouping: 'token-minimal',
    ...(detectMoves === undefined ? {} : { detectMoves }),
  });
  await assertParity(original, revised, result.document);
  await assertSchema(result.document);
  return { result, xml: await xmlOf(result.document) };
}

describe('table rows pair by cell-text similarity', () => {
  for (const [name, rows, insertedDescription] of variants) {
    // The issue compared with move detection off (`compare_moves: false`).
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.12
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.17
    // @conformance ECMA-376 edition 5, Part 1 § 17.4.17
    test(`marks the issue generator's ${name} variant per cell and per word`, async () => {
      const { result, xml } = await compareChecked(issueBody(base, R0), issueBody(editedBody, rows), false);
      const view = tableView(xml);
      // Only the truly new row carries a row marker; nothing is deleted.
      expect(view.map((entry) => entry.marker)).toEqual(['', '', '', name === 'row appended' ? '' : 'ins',
        name === 'row appended' ? 'ins' : '']);
      expect(result.stats.insertedTableRows).toBe(1);
      expect(result.stats.deletedTableRows).toBe(0);
      const inserted = view.find((entry) => entry.marker === 'ins')!;
      expect(inserted.cells[1]!.inserted).toBe(insertedDescription);
      // The Total row is edited in place: the changed words, cell by cell.
      const total = view.find((entry) => entry.marker === '' && entry.cells[1]!.text.startsWith('Total'))!;
      if (name === 'row appended') {
        expect(total.cells.map((cell) => [cell.inserted, cell.deleted])).toEqual([['', ''], ['', ''], ['', '']]);
      } else {
        expect(total.cells.map((cell) => [cell.inserted, cell.deleted]))
          .toEqual([['', ''], [' with option', ''], ['$180', '$150']]);
      }
      // Body paragraphs keep word-level marks whatever the table does.
      const paragraphs = Array.from(parseXml(xml).getElementsByTagNameNS(W_NS, 'body')[0]!.childNodes)
        .filter((node): node is Element => (node as Element).localName === 'p');
      const marksIn = (clause: number) => {
        const paragraph = paragraphs.find((entry) => (entry.textContent ?? '').startsWith(`Clause ${clause}.`))!;
        return {
          inserted: Array.from(paragraph.getElementsByTagNameNS(W_NS, 'ins'))
            .map((node) => node.textContent).join(' '),
          deleted: Array.from(paragraph.getElementsByTagNameNS(W_NS, 'delText'))
            .map((node) => node.textContent).join(' '),
        };
      };
      expect(marksIn(2)).toEqual({ inserted: 'revised ', deleted: '' });
      expect(marksIn(10)).toEqual({ inserted: 'contract', deleted: 'agreement' });
      expect(marksIn(5)).toEqual({ inserted: 'a few ', deleted: 'several' });
      expect(result.stats.moves).toBe(0);
      expect(result.stats.modifiedParagraphs).toBeGreaterThanOrEqual(3);
    });
  }

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.12
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.17
  // @conformance ECMA-376 edition 5, Part 1 § 17.4.17
  test('turns a deleted row beside an unrelated inserted row into whole-row revisions', async () => {
    const { result, xml } = await compareChecked(
      table(R0),
      table([R0[0]!, R0[1]!, [['C', 'Gizmos', '$75'], false], R0[3]!]),
    );
    const view = tableView(xml);
    expect(view.map((entry) => entry.marker)).toEqual(['', '', 'del', 'ins', '']);
    expect(view[2]!.cells.map((cell) => cell.deleted)).toEqual(['B', 'Gadgets', '$50']);
    expect(view[3]!.cells.map((cell) => cell.inserted)).toEqual(['C', 'Gizmos', '$75']);
    expect(result.stats).toMatchObject({ insertedTableRows: 1, deletedTableRows: 1 });
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.12
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.17
  // @conformance ECMA-376 edition 5, Part 1 § 17.4.17
  test('turns a reordered row into a deletion plus an insertion', async () => {
    const { xml } = await compareChecked(
      table(R0),
      table([R0[0]!, R0[2]!, R0[1]!, R0[3]!]),
    );
    expect(tableView(xml).map((entry) => entry.marker).sort()).toEqual(['', '', '', 'del', 'ins']);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.12
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.17
  // @conformance ECMA-376 edition 5, Part 1 § 17.4.17
  test('pairs an edited row across an inserted row beside it', async () => {
    const { result, xml } = await compareChecked(
      table(R0),
      table([R0[0]!, [['A', 'Widgets', '$120'], false], [['A2', 'Sprockets', '$20'], false], R0[2]!, R0[3]!]),
    );
    const view = tableView(xml);
    expect(view.map((entry) => entry.marker)).toEqual(['', '', 'ins', '', '']);
    expect(view[1]!.cells.map((cell) => [cell.inserted, cell.deleted])).toEqual([['', ''], ['', ''], ['$120', '$100']]);
    expect(result.stats).toMatchObject({ insertedTableRows: 1, deletedTableRows: 0 });
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.12
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.17
  // @conformance ECMA-376 edition 5, Part 1 § 17.4.17
  test('pairs the cells of a paired row by grid interval, not by equal text', async () => {
    // Text keys would anchor the revised first cell to the original second
    // cell and leave the original first and revised second cells side-only.
    const spanned = (cells: string[]) => `<w:tr>${cells.map((text, index) =>
      `<w:tc><w:tcPr>${index === 0 ? '<w:gridSpan w:val="2"/>' : ''}</w:tcPr>${p(text)}</w:tc>`).join('')}</w:tr>`;
    const grid = `<w:tblGrid>${'<w:gridCol w:w="2000"/>'.repeat(4)}</w:tblGrid>`;
    const tableOf = (rows: string[]) => `<w:tbl><w:tblPr/>${grid}${rows.join('')}</w:tbl>`;
    const { result, xml } = await compareChecked(
      tableOf([spanned(['Heading', 'Kept', 'Third']), spanned(['Alpha beta', 'Gamma delta', 'Shared column'])]),
      tableOf([spanned(['Heading', 'Kept', 'Third']), spanned(['Gamma delta', 'Epsilon zeta', 'Shared column'])]),
    );
    const view = tableView(xml);
    expect(view.map((entry) => entry.marker)).toEqual(['', '']);
    expect(view[1]!.cells.map((cell) => [cell.inserted, cell.deleted]))
      .toEqual([['Gamma delta', 'Alpha beta'], ['Epsilon zeta', 'Gamma delta'], ['', '']]);
    expect(result.stats).toMatchObject({ insertedTableRows: 0, deletedTableRows: 0 });
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.12
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.17
  // @conformance ECMA-376 edition 5, Part 1 § 17.4.17
  test('pairs across positions only rows whose cell skeleton matches', async () => {
    // The edited row merges two cells and a row is inserted beside it: the
    // topology guard owns skeleton changes, so the rows are not paired.
    const merged = `<w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr>${p('A Widgets')}</w:tc>` +
      `<w:tc><w:tcPr/>${p('$100')}</w:tc></w:tr>`;
    const original = await docx(table(R0));
    const revised = await docx(table(R0).replace(row(R0[1]![0], false),
      `${merged}${row(['New', 'Row', '$1'], false)}`));
    const result = await compareDocuments(original, revised);
    await assertParity(original, revised, result.document);
    await assertSchema(result.document);
    expect(tableView(await xmlOf(result.document)).map((entry) => entry.marker)).toEqual(['', 'del', 'ins', 'ins', '', '']);
  });

  /**
   * Rows that share boilerplate (`policy`, `[N] days post-Closing]`) must not
   * pair with each other on that boilerplate alone: two mediocre pairs would
   * outscore the one edited row and show inserted and deleted rows as edits
   * of their neighbours. Shape of the NVCA Investors' Rights Agreement
   * governance-policy table.
   *
   * @see https://github.com/UseJunior/safe-docx/issues/1419
   */
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.12
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.17
  // @conformance ECMA-376 edition 5, Part 1 § 17.4.17
  test('pairs the edited row, not boilerplate-sharing neighbours, in a governance-policy table', async () => {
    const policies: Array<[string, string]> = [
      ['[Investment and cash management policy', '[60] days post-Closing]'],
      ['[Code of conduct', '[60] days post-Closing]'],
      ['[Anti-harassment and discrimination policy', '[60] days post-Closing]'],
      ['[Policies and procedures to promote diversity, equity and inclusion', '[90] days post-Closing]'],
      ['[Policies on executive hiring and independent directors', '[90] days post-Closing]'],
      ['[FCPA policy', '[180] days post-Closing]'],
      ['[Cybersecurity policy', '[180] days post-Closing]'],
    ];
    const governance = (rows: Array<[string, string]>) => `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="6000"/>` +
      `<w:gridCol w:w="3000"/></w:tblGrid>${([['Required Governance Policy', 'Deadline'], ...rows] as Array<[string, string]>)
        .map(([policy, deadline]) => `<w:tr><w:tc>${p(policy)}</w:tc><w:tc>${p(deadline)}</w:tc></w:tr>`).join('')}</w:tbl>`;
    const whistleblower: [string, string] = ['[Whistleblower policy', '[30] days post-Closing]'];
    const fcpa: [string, string] = ['[FCPA policy', '[120] days post-Closing]'];
    const cases: Array<[string, Array<[string, string]>, string[]]> = [
      // Inserted before FCPA, FCPA edited, Cybersecurity replaced by an unrelated row.
      ['unequal gap', [...policies.slice(0, 5), whistleblower, fcpa, ['[Board diversity statement', 'Annual]']],
        ['', '', '', '', '', '', 'ins', '', 'del', 'ins']],
      // Inserted before FCPA, FCPA edited, Cybersecurity deleted: an equal-count gap.
      ['equal-count gap', [...policies.slice(0, 5), whistleblower, fcpa],
        ['', '', '', '', '', '', 'ins', '', 'del']],
    ];
    for (const [name, revisedRows, markers] of cases) {
      const { xml } = await compareChecked(governance(policies), governance(revisedRows));
      const view = tableView(xml);
      expect(view.map((entry) => entry.marker), name).toEqual(markers);
      const edited = view.find((entry) => entry.marker === '' && entry.cells[0]!.text === '[FCPA policy')!;
      expect(edited.cells.map((cell) => [cell.inserted, cell.deleted]), name).toEqual([['', ''], ['120', '180']]);
      expect(view.find((entry) => entry.marker === 'ins' && entry.cells[0]!.text.includes('Whistleblower')), name).toBeDefined();
      expect(view.find((entry) => entry.marker === 'del' && entry.cells[0]!.deleted.includes('Cybersecurity')), name).toBeDefined();
    }
  });

  /**
   * Refusing an early row pair in an equal-count gap must not strand the
   * elements after it that pair by position: a row whose skeleton changed
   * still reaches the table-topology guard, and an edited row inside a
   * row-level content control is still diffed in place.
   *
   * @see https://github.com/UseJunior/safe-docx/issues/1419
   */
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.12
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.17
  // @conformance ECMA-376 edition 5, Part 1 § 17.4.17
  test('keeps later position anchors after refusing a row pair in an equal-count gap', async () => {
    const cells = (policy: string, deadline: string) => `<w:tc>${p(policy)}</w:tc><w:tc>${p(deadline)}</w:tc>`;
    const plain = (policy: string, deadline: string) => `<w:tr>${cells(policy, deadline)}</w:tr>`;
    const governance = (rows: string[]) => `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="6000"/>` +
      `<w:gridCol w:w="3000"/></w:tblGrid>${plain('Required Governance Policy', 'Deadline')}${rows.join('')}</w:tbl>`;
    const fcpa = plain('[FCPA policy', '[180] days post-Closing]');
    const cyber = plain('[Cybersecurity policy', '[180] days post-Closing]');
    const leading = [fcpa, cyber];
    const shifted = [plain('[Whistleblower policy', '[30] days post-Closing]'), plain('[FCPA policy', '[120] days post-Closing]')];

    // A later row merges its cells: it anchors at its own position and is
    // replaced there, the old row deleted then the merged row inserted (#1396).
    const merged = `<w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr>${p('[Audit committee charter [90] days post-Closing]')}</w:tc></w:tr>`;
    const replaced = await compareChecked(
      governance([...leading, plain('[Audit committee charter', '[90] days post-Closing]')]),
      governance([...shifted, merged]),
    );
    // The leading rows still pair by similarity: Whistleblower inserted, FCPA
    // edited, Cybersecurity deleted.
    expect(tableView(replaced.xml).map((entry) => entry.marker)).toEqual(['', 'ins', '', 'del', 'del', 'ins']);

    // A later row sits in a row-level content control: it pairs by position.
    const controlled = (deadline: string) =>
      `<w:sdt><w:sdtPr/><w:sdtContent>${plain('[Audit committee charter', deadline)}</w:sdtContent></w:sdt>`;
    const { xml } = await compareChecked(
      governance([...leading, controlled('[90] days post-Closing]')]),
      governance([...shifted, controlled('[60] days post-Closing]')]),
    );
    expect(tableView(xml).map((entry) => entry.marker)).toEqual(['', 'ins', '', 'del']);
    const controlledRow = parseXml(xml).getElementsByTagNameNS(W_NS, 'sdtContent')[0]!;
    expect(controlledRow.getElementsByTagNameNS(W_NS, 'trPr').length).toBe(0);
    expect(Array.from(controlledRow.getElementsByTagNameNS(W_NS, 'delText')).map((text) => text.textContent).join('')).toBe('90');
    expect(Array.from(controlledRow.getElementsByTagNameNS(W_NS, 'ins'))
      .flatMap((ins) => Array.from(ins.getElementsByTagNameNS(W_NS, 't')).map((text) => text.textContent)).join('')).toBe('60');
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.12
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.17
  // @conformance ECMA-376 edition 5, Part 1 § 17.4.17
  test('pairs an edited row that holds a complete field in another cell', async () => {
    // A field complete within a row cannot be split by pairing the row, so
    // the row is still diffed cell by cell.
    const field = '<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r>' +
      '<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>';
    const tableOf = (deadline: string) => `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="6000"/><w:gridCol w:w="3000"/></w:tblGrid>` +
      `<w:tr><w:tc>${p('Policy')}</w:tc><w:tc>${p('Page')}</w:tc></w:tr>` +
      `<w:tr><w:tc>${p(`Audit committee deadline ${deadline} days`)}</w:tc><w:tc>${field}</w:tc></w:tr></w:tbl>`;
    const { xml, result } = await compareChecked(tableOf('90'), tableOf('60'));
    const view = tableView(xml);
    expect(view.map((entry) => entry.marker)).toEqual(['', '']);
    expect(view[1]!.cells.map((cell) => [cell.inserted, cell.deleted])).toEqual([['60', '90'], ['', '']]);
    expect(result.stats).toMatchObject({ insertedTableRows: 0, deletedTableRows: 0 });
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.12
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.17
  // @conformance ECMA-376 edition 5, Part 1 § 17.4.17
  test('keeps same-position pairing for rows whose cells sit in a cell-level wrapper', async () => {
    // Grid-interval keys do not reach wrapped cells, so such rows never pair
    // across positions; text keys inside the wrapper must not emit w:tc
    // revision wrappers.
    for (const wrapper of ['sdt', 'customXml'] as const) {
      const open = wrapper === 'sdt' ? '<w:sdt><w:sdtPr/><w:sdtContent>' : '<w:customXml w:element="cells">';
      const close = wrapper === 'sdt' ? '</w:sdtContent></w:sdt>' : '</w:customXml>';
      const cell = (text: string) => `<w:tc><w:tcPr/>${p(text)}</w:tc>`;
      const wrapped = (cells: string[]) => `<w:tr>${open}${cell(cells[0]!)}${cell(cells[1]!)}${close}${cell(cells[2]!)}</w:tr>`;
      const grid = `<w:tblGrid>${'<w:gridCol w:w="2000"/>'.repeat(3)}</w:tblGrid>`;
      const tableOf = (rows: string[]) => `<w:tbl><w:tblPr/>${grid}${rows.join('')}</w:tbl>`;
      const heading = row(['Heading', 'Kept', 'Third']);
      await compareChecked(
        tableOf([heading, wrapped(['Alpha beta', 'Gamma delta', 'Shared column'])]),
        tableOf([heading, wrapped(['Gamma delta', 'Epsilon zeta', 'Shared column']), row(['Unrelated', 'New', 'Row'])]),
      );
    }
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.12
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.17
  // @conformance ECMA-376 edition 5, Part 1 § 17.4.17
  test('keeps same-position pairing for rows that already carry a row revision', async () => {
    // A whole-row revision on a row whose w:trPr already holds w:ins or w:del
    // would duplicate the marker.
    for (const marker of ['ins', 'del'] as const) {
      const revised = (cells: string[]) => row(cells).replace('<w:tr>',
        `<w:tr><w:trPr><w:${marker} w:id="90" w:author="Earlier" w:date="2026-01-01T00:00:00Z"/></w:trPr>`);
      // Alone in its gap, and after a dissimilar unrevised row in the same gap.
      for (const leading of [['', ''], [row(['Apple', 'Pear', 'Plum']), row(['Zebra', 'Lion', 'Wolf'])]]) {
        const { xml } = await compareChecked(
          table([R0[0]!]).replace('</w:tbl>',
            `${leading[0]}${revised(['Apple', 'Red', 'Fruit'])}${row(['Kept', 'Row', 'Here'])}</w:tbl>`),
          table([R0[0]!]).replace('</w:tbl>',
            `${leading[1]}${revised(['Zebra', 'Black', 'Animal'])}${row(['Kept', 'Row', 'Here'])}</w:tbl>`),
        );
        for (const trPr of Array.from(parseXml(xml).getElementsByTagNameNS(W_NS, 'trPr'))) {
          expect(directChildren(trPr, marker).length).toBeLessThanOrEqual(1);
        }
      }
    }
  });
});

// Explicit opt-in: a requested reader run must fail, never silently skip an
// unusable LibreOffice or a missing corpus.
const reader = process.env.SAFE_DOCX_TABLE_ROW_READER_REQUIRED === '1' ? describe : describe.skip;
reader('LibreOffice table-row projections on a real document', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.12
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.17
  // @conformance ECMA-376 edition 5, Part 1 § 17.4.17
  test('accepts and rejects an edited row beside an inserted row in the NVCA investors rights agreement', async () => {
    const { runLibreOfficeOracle } = await import('../../../docx-core/dist/integration/libreoffice-oracle.js');
    const corpus = process.env[REAL_CORPUS_ENV];
    const sourcePath = corpus ? join(corpus, 'nvca-investors-rights-agreement', 'source.docx') : '';
    expect(existsSync(sourcePath), `${REAL_CORPUS_ENV} must hold the NVCA corpus`).toBe(true);
    const original = readFileSync(sourcePath);
    const archive = await DocxArchive.load(original);
    const document = parseXml(await archive.getDocumentXml());
    const governance = Array.from(document.getElementsByTagNameNS(W_NS, 'tbl'))
      .find((tbl) => (tbl.textContent ?? '').includes('Required Governance Policy'))!;
    const rows = directChildren(governance, 'tr');
    const conduct = rows.find((entry) => (entry.textContent ?? '').includes('Code of conduct'))!;
    // Edit the deadline cell in place.
    const deadline = Array.from(directChildren(conduct, 'tc')[1]!.getElementsByTagNameNS(W_NS, 't'))
      .find((text) => (text.textContent ?? '').includes('60'))!;
    deadline.textContent = deadline.textContent!.replace('60', '45');
    // Insert an unrelated row after it.
    const added = conduct.cloneNode(true) as Element;
    for (const marker of ['bookmarkStart', 'bookmarkEnd']) {
      for (const node of Array.from(added.getElementsByTagNameNS(W_NS, marker))) node.parentNode!.removeChild(node);
    }
    for (const paragraph of Array.from(added.getElementsByTagNameNS(W_NS, 'p'))) {
      for (const attribute of ['paraId', 'textId']) {
        paragraph.removeAttributeNS('http://schemas.microsoft.com/office/word/2010/wordml', attribute);
      }
    }
    directChildren(added, 'tc').forEach((cell, index) => {
      const texts = Array.from(cell.getElementsByTagNameNS(W_NS, 't'));
      texts.forEach((text, position) => {
        text.textContent = position === 0 ? (index === 0 ? '[Data retention policy' : '[120] days post-Closing]') : '';
      });
    });
    conduct.parentNode!.insertBefore(added, conduct.nextSibling);
    // And an ordinary body edit.
    const bodyText = Array.from(document.getElementsByTagNameNS(W_NS, 't'))
      .find((text) => (text.textContent ?? '').includes('Investors'))!;
    bodyText.textContent = `${bodyText.textContent} (as amended)`;
    archive.setDocumentXml(serializeXml(document));
    const revised = await archive.save();

    const result = await compareDocuments(original, revised);
    await assertParity(original, revised, result.document);
    await assertSchema(result.document);
    const view = tableView(await xmlOf(result.document),
      Array.from(parseXml(await xmlOf(result.document)).getElementsByTagNameNS(W_NS, 'tbl'))
        .findIndex((tbl) => (tbl.textContent ?? '').includes('Required Governance Policy')));
    expect(view.filter((entry) => entry.marker !== '').map((entry) => entry.marker)).toEqual(['ins']);
    expect(view.find((entry) => entry.cells[0]!.text.includes('Code of conduct'))!.cells[1])
      .toMatchObject({ inserted: '45', deleted: '60' });

    const states = await runLibreOfficeOracle([
      { op: 'identity', docx: original, saveAs: 'odt' }, { op: 'identity', docx: revised, saveAs: 'odt' },
      { op: 'accept', docx: result.document, saveAs: 'odt' }, { op: 'reject', docx: result.document, saveAs: 'odt' },
    ]);
    const TABLE = 'urn:oasis:names:tc:opendocument:xmlns:table:1.0';
    const TEXT = 'urn:oasis:names:tc:opendocument:xmlns:text:1.0';
    const project = (content: string) => {
      const parsed = parseXml(content);
      return {
        paragraphs: Array.from(parsed.getElementsByTagName('*'))
          .filter((node) => node.namespaceURI === TEXT && ['p', 'h'].includes(node.localName))
          .map((node) => node.textContent),
        rows: Array.from(parsed.getElementsByTagNameNS(TABLE, 'table')).map((tbl) =>
          Array.from(tbl.getElementsByTagNameNS(TABLE, 'table-row')).map((tr) =>
            Array.from(tr.getElementsByTagNameNS(TABLE, 'table-cell')).map((cell) => cell.textContent))),
      };
    };
    // Every table, row by row and cell by cell, matches LibreOffice's own
    // reading of the revised and original documents. Paragraph text outside
    // tables is compared only for the body edit: LibreOffice recomputes REF
    // field results when it resolves the comparison output, which is not a
    // table-row concern.
    const [originalState, revisedState, acceptedState, rejectedState] = states.map(project);
    expect(acceptedState!.rows).toEqual(revisedState!.rows);
    expect(rejectedState!.rows).toEqual(originalState!.rows);
    const edited = (state: ReturnType<typeof project>) =>
      state.paragraphs.filter((text) => (text ?? '').includes('(as amended)')).length;
    expect(edited(acceptedState!)).toBe(edited(revisedState!));
    expect(edited(acceptedState!)).toBeGreaterThan(0);
    expect(edited(rejectedState!)).toBe(0);
  }, 240000);
});

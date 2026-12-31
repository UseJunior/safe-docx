/**
 * Structural fuzzer: seeded fast-check properties over generated documents
 * (formatted runs, lists, fields, footnotes, merged tables, Unicode, and prior
 * revisions by several authors, one of them the comparison's own author at
 * the comparison's own timestamp) and generated edits (text, formatting,
 * inserts, deletes, moves, cells, rows, list levels, notes).
 *
 * Invariants, on the bytes the comparison returns:
 * - the comparison does not throw on valid input;
 * - the final-package proof holds (Accept → revised, Reject → original under
 *   both acceptors; every story part schema-valid, package wiring intact);
 * - the same inputs give the same parts twice;
 * - a self-compare adds no revision and keeps every prior revision's kind,
 *   author, date and content.
 *
 * Small by default for PR CI. The on-demand oracles workflow sets
 * SAFE_DOCX_FUZZ_RUNS (default 2000); set
 * SAFE_DOCX_FUZZ_SEED to explore beyond the pinned seed. A failure prints the
 * shrunk model and edits; pin it as a named regression case.
 * Production-hardening plan item 0.6.
 */

import { DOMParser, type Element as XmlElement } from '@xmldom/xmldom';
import fc from 'fast-check';
import JSZip from 'jszip';
import { describe, expect, test } from 'vitest';
import { stripXmlLeadingNoise } from '@usejunior/docx-core';
import { compareDocuments } from '../index.js';
import { compareSourceProjectedFormattingFidelity } from '../tagged/formattingFidelity.js';
import { TaggedPublicationSafetyError } from '../tagged/pipeline.js';
import { compareForProof, finalPackageProofFailures, finalPackageSchemaFailure } from '../testing/finalPackageProof.js';
import {
  applyEdits,
  type FuzzDocument,
  FUZZ_AUTHOR,
  FUZZ_DATE,
  fuzzDocument,
  fuzzEdits,
  renderFuzzDocx,
} from '../testing/structuralFuzz.js';

const RUNS = Number(process.env.SAFE_DOCX_FUZZ_RUNS ?? 12);
const SEED = Number(process.env.SAFE_DOCX_FUZZ_SEED ?? 20261205);
const TIMEOUT_MS = Math.max(300_000, RUNS * 20_000);

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const REVISION_ELEMENTS = new Set([
  'ins', 'del', 'moveFrom', 'moveTo', 'rPrChange', 'pPrChange', 'sectPrChange', 'tblPrChange',
  'trPrChange', 'tcPrChange', 'tblGridChange', 'numberingChange', 'cellIns', 'cellDel', 'cellMerge',
]);
const STORY_PARTS = ['word/document.xml', 'word/footnotes.xml'];

async function partsOf(bytes: Uint8Array): Promise<Map<string, string>> {
  const zip = await JSZip.loadAsync(bytes);
  const parts = new Map<string, string>();
  for (const name of Object.keys(zip.files).sort()) {
    if (!zip.files[name]!.dir) parts.set(name, await zip.file(name)!.async('string'));
  }
  return parts;
}

/** Every revision element of the story parts as `part|kind|author|date|text`, sorted. */
async function revisionInventory(bytes: Uint8Array): Promise<string[]> {
  const parts = await partsOf(bytes);
  const inventory: string[] = [];
  for (const part of STORY_PARTS) {
    const xml = parts.get(part);
    if (!xml) continue;
    const document = new DOMParser().parseFromString(stripXmlLeadingNoise(xml), 'text/xml');
    for (const element of Array.from(document.getElementsByTagNameNS(W_NS, '*')) as XmlElement[]) {
      if (!REVISION_ELEMENTS.has(element.localName ?? '')) continue;
      inventory.push([
        part,
        element.localName,
        element.getAttributeNS(W_NS, 'author'),
        element.getAttributeNS(W_NS, 'date'),
        element.textContent ?? '',
      ].join('|'));
    }
  }
  return inventory.sort();
}

describe('structural fuzzer', () => {
  test('generated inputs are themselves schema-valid packages', async () => {
    await fc.assert(
      fc.asyncProperty(fuzzDocument(), async (model) => {
        const failure = await finalPackageSchemaFailure(await renderFuzzDocx(model));
        expect(failure).toBeUndefined();
      }),
      { numRuns: Math.min(RUNS, 10), seed: SEED },
    );
  }, TIMEOUT_MS);

  test('comparison of a document and its edit passes the final-package proof, deterministically', async () => {
    await fc.assert(
      fc.asyncProperty(fuzzDocument(), fuzzEdits(), async (model, edits) => {
        const original = await renderFuzzDocx(model);
        const revisedModel = applyEdits(model, edits);
        const revised = await renderFuzzDocx(revisedModel);
        const first = await compareForProof(original, revised, { author: FUZZ_AUTHOR, date: FUZZ_DATE });
        const failures = await finalPackageProofFailures(original, revised, first.result.document, {
          bookmarkRenames: first.bookmarkRenames,
          unrepresentedChanges: first.result.unrepresentedChanges,
        });
        expect(failures).toEqual([]);
        const second = await compareForProof(original, revised, { author: FUZZ_AUTHOR, date: FUZZ_DATE });
        expect(await partsOf(second.result.document)).toEqual(await partsOf(first.result.document));
      }),
      { numRuns: RUNS, seed: SEED },
    );
  }, TIMEOUT_MS);

  test('a self-compare adds no revision and keeps every prior revision intact', async () => {
    await fc.assert(
      fc.asyncProperty(fuzzDocument(), async (model) => {
        const original = await renderFuzzDocx(model);
        const result = await compareDocuments(original, original, { author: FUZZ_AUTHOR, date: FUZZ_DATE });
        expect(await revisionInventory(result.document)).toEqual(await revisionInventory(original));
      }),
      { numRuns: RUNS, seed: SEED },
    );
  }, TIMEOUT_MS);

  /**
   * Pinned from a shrunk fuzzer counterexample (seed 7). Adjacent tables are
   * schema-valid but Word never saves them, so the generator separates them;
   * this case keeps the shape covered. Exact outcome: a fix must flip it.
   * @see https://github.com/UseJunior/safe-docx/issues/1631
   */
  test('pinned #1631: moving one of two adjacent tables fails closed with rejectParagraphTopology', async () => {
    const paragraph = '<w:p><w:r><w:t>the</w:t></w:r></w:p>';
    const table = '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid>'
      + '<w:tr><w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>the</w:t></w:r></w:p></w:tc></w:tr></w:tbl>';
    const shell = (body: string) => renderFuzzDocx({ blocks: [] } satisfies FuzzDocument, body);
    const original = await shell(paragraph + table + table + paragraph);
    const revised = await shell(table + paragraph + table + paragraph);
    const outcome = await compareDocuments(original, revised, { author: FUZZ_AUTHOR, date: FUZZ_DATE }).then(
      () => 'published',
      (error: unknown) => error instanceof TaggedPublicationSafetyError
        ? `TaggedPublicationSafetyError:${error.failedChecks.join(',')}`
        : `unexpected:${String(error)}`,
    );
    expect(outcome).toBe('TaggedPublicationSafetyError:rejectParagraphTopology');
  }, TIMEOUT_MS);

  /**
   * Pinned from a shrunk fuzzer counterexample (seed 7): a body that ends in a
   * table (no paragraph after it, a shape Word never saves). Deleting the
   * paragraph after a table leaves an empty final paragraph under Accept All,
   * because the final paragraph mark of a body is never removed (Word keeps
   * it too). Documented behaviour, not a defect: the generator renders Word's
   * trailing paragraph, and this keeps the raw shape's outcome exact.
   */
  test('pinned: deleting the paragraph after a final table keeps an empty final paragraph under Accept', async () => {
    const table = '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid>'
      + '<w:tr><w:tc><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>cell</w:t></w:r></w:p></w:tc></w:tr></w:tbl>';
    const shell = (body: string) => renderFuzzDocx({ blocks: [] } satisfies FuzzDocument, body);
    const original = await shell(`${table}<w:p><w:r><w:t>tail</w:t></w:r></w:p>`);
    const revised = await shell(table);
    const result = await compareDocuments(original, revised, { author: FUZZ_AUTHOR, date: FUZZ_DATE });
    const failures = await finalPackageProofFailures(original, revised, result.document, { schema: false });
    expect(failures.map((failure) => failure.check)).toEqual(['fidelity:comparison', 'fidelity:core']);
    for (const failure of failures) {
      expect(failure.detail.trim()).toBe('accept word/document.xml $[1]: expected {"missing":true} actual ["p",[]]');
    }
  }, TIMEOUT_MS);

  /**
   * Pinned from a shrunk fuzzer counterexample (seed 7).
   * Word 16.118 leaves the final paragraph without numbering here (#2058).
   * @see https://github.com/UseJunior/safe-docx/issues/1633
   */
  test('pinned #1633: Reject All keeps the original paragraph formatting when a list precedes a growing final table', async () => {
    const table = (rows: string[]) => ({
      kind: 'table' as const,
      columns: 1,
      rows: rows.map((text) => [{ text, span: 1 as const }]),
      verticalMergeFirstColumn: false,
    });
    const original = await renderFuzzDocx({ blocks: [table(['cell'])] });
    const revisedModel: FuzzDocument = {
      blocks: [{ kind: 'p', runs: [{ text: 'intro', bold: false, italic: false }], listLevel: 0 }, table(['cell', 'row 1 0'])],
    };
    const revised = await renderFuzzDocx(revisedModel);
    const result = await compareDocuments(original, revised, { author: FUZZ_AUTHOR, date: FUZZ_DATE });
    expect(result.unrepresentedChanges?.filter((change) => change.scope === 'formatting') ?? []).toEqual([]);
    const xml = async (bytes: Buffer) => (await JSZip.loadAsync(bytes)).file('word/document.xml')!.async('string');
    const proof = compareSourceProjectedFormattingFidelity(await xml(original), await xml(revised), await xml(result.document));
    expect(proof.accept.score).toBe(1);
    expect(proof.reject.divergences).toEqual([]);
    expect(await finalPackageProofFailures(original, revised, result.document)).toEqual([]);
  }, TIMEOUT_MS);

  /**
   * Pinned from a shrunk fuzzer counterexample (seed 20261230, case 649). The
   * deleted and the inserted text share a paragraph, and both cited the same
   * footnote, a form that Word refuses.
   * @see https://github.com/UseJunior/safe-docx/issues/2183
   */
  test('pinned #2183: a replaced last paragraph with a footnote cites it once per side', async () => {
    const run = (text: string) => ({ text, bold: false, italic: false });
    const model: FuzzDocument = { blocks: [{ kind: 'p', runs: [run('the')], listLevel: 1, note: 'the' }] };
    const original = await renderFuzzDocx(model);
    const revised = await renderFuzzDocx(applyEdits(model, [
      { op: 'editText', block: 0, run: 0, text: '$1,000' },
      { op: 'insert', at: 154620817, block: { kind: 'p', runs: [run('the')], listLevel: 1, field: 'PAGE' } },
    ]));
    const { result, bookmarkRenames } = await compareForProof(original, revised, { author: FUZZ_AUTHOR, date: FUZZ_DATE });
    expect(await finalPackageProofFailures(original, revised, result.document, {
      bookmarkRenames,
      unrepresentedChanges: result.unrepresentedChanges,
    })).toEqual([]);
  }, TIMEOUT_MS);
});

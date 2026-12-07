/**
 * Each input is admitted once, before any archive is opened (openspec change
 * add-docx-compare-v1-contract). Before this, a legacy .doc, a truncated zip
 * or a missing part failed deep in the pipeline with a plain Error, and
 * nothing bounded the inflated size of an entry.
 */

import JSZip from 'jszip';
import { afterEach, beforeEach, describe, expect, vi, type MockInstance } from 'vitest';
import { buildSyntheticDocx, startOperationCounting, stopOperationCounting } from '@usejunior/docx-core';
import { compareDocuments, comparisonErrorInfo, DEFAULT_COMPARISON_LIMITS, DocumentTooLargeError, type ComparisonLimits } from '../index.js';
import { countWordprocessingParagraphs } from '../admission.js';
import { compareDocumentsAtomizer } from '../tagged/pipeline.js';
import { testAllure } from '../testing/allure-test.js';
import { buildDocxFromBodyXml } from '../testing/ooxml-fixtures.js';

const TEST_FEATURE = 'add-docx-compare-v1-contract';

const test = testAllure
  .epic('Document Comparison')
  .withLabels({ feature: TEST_FEATURE, story: 'Input Admission', severity: 'critical' });

let consoleSpies: MockInstance[] = [];

beforeEach(() => {
  consoleSpies = (['error', 'warn', 'log', 'info', 'debug'] as const).map((method) =>
    vi.spyOn(console, method).mockImplementation(() => {}));
});

afterEach(() => {
  for (const spy of consoleSpies) expect(spy, 'console output').not.toHaveBeenCalled();
  vi.restoreAllMocks();
});

const validDocx = () => buildDocxFromBodyXml('<w:p><w:r><w:t>Admitted text.</w:t></w:r></w:p>');

async function rezip(docx: Buffer, edit: (zip: JSZip) => void | Promise<void>): Promise<Buffer> {
  const zip = await JSZip.loadAsync(docx);
  await edit(zip);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

/** Compare `revised` against a valid original and return the failure's code and family. */
async function refusal(revised: unknown, limits?: Partial<ComparisonLimits>) {
  const failure = await compareDocuments(await validDocx(), revised as Buffer, limits ? { limits } : {})
    .then(() => undefined, (error: unknown) => error);
  return { info: comparisonErrorInfo(failure), side: (failure as { detail?: { side?: string } })?.detail?.side };
}

/** Replace every occurrence of one ASCII string with another of the same length. */
function patchAscii(bytes: Buffer, from: string, to: string): Buffer {
  expect(from.length).toBe(to.length);
  const copy = Buffer.from(bytes);
  const needle = Buffer.from(from, 'latin1');
  for (let at = copy.indexOf(needle); at !== -1; at = copy.indexOf(needle, at + 1)) copy.write(to, at, 'latin1');
  return copy;
}

/** Lower the end-of-central-directory entry counts by one (both the on-disk and total fields). */
function lowerDeclaredEntryCount(zip: Buffer): Buffer {
  const patched = Buffer.from(zip);
  const end = patched.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  patched.writeUInt16LE(patched.readUInt16LE(end + 8) - 1, end + 8);
  patched.writeUInt16LE(patched.readUInt16LE(end + 10) - 1, end + 10);
  return patched;
}

describe('input admission', () => {
  test.openspec('a legacy binary document is refused before parsing')(
    'a CFB/OLE2 file is INPUT_IS_CFB',
    async () => {
      const cfb = Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(504)]);
      expect(await refusal(cfb)).toEqual({ info: { code: 'INPUT_IS_CFB', family: 'ComparisonInputError' }, side: 'revised' });
    },
  );

  test.openspec('malformed input produces no console output')(
    'each malformed input yields its documented code and no console output',
    async () => {
      const valid = await validDocx();
      const cases: Array<[string, unknown, string]> = [
        ['a string', 'not bytes', 'INPUT_TYPE_INVALID'],
        ['an empty buffer', Buffer.alloc(0), 'INPUT_NOT_ZIP'],
        ['plain text', Buffer.from('hello, world'), 'INPUT_NOT_ZIP'],
        ['a truncated zip', valid.subarray(0, Math.floor(valid.length / 2)), 'INPUT_ZIP_CORRUPT'],
        ['no [Content_Types].xml', await rezip(valid, (zip) => { zip.remove('[Content_Types].xml'); }), 'INPUT_MISSING_PART'],
        ['no word/document.xml', await rezip(valid, (zip) => { zip.remove('word/document.xml'); }), 'INPUT_MISSING_PART'],
        [
          'two entries named word/document.xml',
          patchAscii(
            await rezip(valid, async (zip) => {
              zip.file('word/documenX.xml', await zip.file('word/document.xml')!.async('string'));
            }),
            'word/documenX.xml',
            'word/document.xml',
          ),
          'INPUT_DUPLICATE_ENTRY',
        ],
        [
          'two entries named word/document.xml, the end record declaring one entry fewer',
          lowerDeclaredEntryCount(patchAscii(
            await rezip(valid, async (zip) => {
              zip.file('word/documenX.xml', await zip.file('word/document.xml')!.async('string'));
            }),
            'word/documenX.xml',
            'word/document.xml',
          )),
          'INPUT_DUPLICATE_ENTRY',
        ],
      ];
      for (const [label, input, code] of cases) {
        expect((await refusal(input)).info?.code, label).toBe(code);
      }
    },
    60_000,
  );

  test.openspec('an over-limit archive is refused')(
    'entry, total, count and ratio limits each refuse with their own code',
    async () => {
      const media = await rezip(await validDocx(), (zip) => { zip.file('word/media/blob.bin', Buffer.alloc(4096, 7)); });
      expect((await refusal(media, { maxEntryBytes: 2048 })).info?.code).toBe('INPUT_ENTRY_TOO_LARGE');
      expect((await refusal(media, { maxTotalBytes: 4096 })).info?.code).toBe('INPUT_TOTAL_TOO_LARGE');
      expect((await refusal(media, { maxEntries: 2 })).info?.code).toBe('INPUT_TOO_MANY_ENTRIES');
      expect((await refusal(media, { maxInputBytes: 100 })).info?.code).toBe('INPUT_TOO_LARGE');
      // 2 MiB of zeros deflates about 1000:1, past the default 500:1.
      const bomb = await rezip(await validDocx(), (zip) => { zip.file('word/media/zeros.bin', Buffer.alloc(2 * 1024 * 1024)); });
      expect((await refusal(bomb)).info?.code).toBe('INPUT_COMPRESSION_RATIO_EXCEEDED');
    },
    60_000,
  );

  test('an entry whose size header lies is stopped on the inflate stream', async () => {
    const payload = Buffer.alloc(3 * 1024 * 1024, 0x41);
    const honest = await rezip(await validDocx(), (zip) => { zip.file('word/media/lie.bin', payload); });
    // Rewrite the declared uncompressed size (local header and central
    // directory) of that entry from 3 MiB to 16 bytes.
    const declared = Buffer.alloc(4);
    declared.writeUInt32LE(payload.length);
    const small = Buffer.alloc(4);
    small.writeUInt32LE(16);
    const lying = Buffer.from(honest);
    for (let at = lying.indexOf(declared); at !== -1; at = lying.indexOf(declared, at + 1)) small.copy(lying, at);
    const { info } = await refusal(lying, { maxEntryBytes: 1024 * 1024, maxCompressionRatio: 1e9 });
    expect(info?.code).toBe('INPUT_ENTRY_TOO_LARGE');
  }, 60_000);

  test('a crafted prolog is scanned in linear time', async () => {
    // Many unterminated processing-instruction openers: exponential for a
    // backtracking pattern, one pass for the scanner.
    const prolog = '<?a?>'.repeat(20_000) + '<?'.repeat(20_000);
    const crafted = await rezip(await validDocx(), (zip) => { zip.file('word/custom.xml', prolog); });
    const started = Date.now();
    await refusal(crafted);
    expect(Date.now() - started).toBeLessThan(10_000);
  }, 60_000);

  test('a main part other than word/document.xml is an UnsupportedContent refusal', async () => {
    const relocated = await rezip(await validDocx(), async (zip) => {
      const rels = await zip.file('_rels/.rels')!.async('string');
      zip.file('_rels/.rels', rels.replace('Target="word/document.xml"', 'Target="word/main.xml"'));
    });
    expect((await refusal(relocated)).info).toEqual({ code: 'MAIN_PART_RELOCATED', family: 'UnsupportedContent' });
    // Single-quoted attributes and spaces around `=` are the same relationship.
    const quoted = await rezip(await validDocx(), async (zip) => {
      const rels = await zip.file('_rels/.rels')!.async('string');
      const spelled = rels.replace(/<Relationship\b[^>]*officeDocument[^>]*\/>/u, (tag) => tag
        .replace(/Target="word\/document\.xml"/u, "Target = 'word/main.xml'")
        .replace(/Type="([^"]*)"/u, "Type='$1'"));
      expect(spelled).toContain("Target = 'word/main.xml'");
      zip.file('_rels/.rels', spelled);
    });
    expect((await refusal(quoted)).info).toEqual({ code: 'MAIN_PART_RELOCATED', family: 'UnsupportedContent' });
  }, 60_000);

  test.openspec('a part with a DOCTYPE or excessive nesting is refused')(
    'a DOCTYPE in the main or a secondary part is XML_DOCTYPE_REFUSED on both entry points',
    async () => {
      // A footnotes part is a secondary story the comparison parses on its own.
      const valid = await buildSyntheticDocx({ paragraphs: ['Body text.'], footnoteOnParagraph: 0, footnoteText: 'Footnote text.' });
      const withDoctype = (part: string) => rezip(valid, async (zip) => {
        const xml = await zip.file(part)!.async('string');
        zip.file(part, xml.replace(/^(<\?xml[^>]*\?>)?/u, '$1<!DOCTYPE root [<!ENTITY term "expanded">]>'));
      });
      // [Content_Types].xml and _rels/.rels are read by best-effort helpers that
      // must not turn the refusal into a fallback.
      for (const part of ['word/document.xml', 'word/footnotes.xml', '[Content_Types].xml', '_rels/.rels']) {
        const input = await withDoctype(part);
        for (const [entry, run] of [
          ['compareDocuments', () => compareDocuments(valid, input)],
          ['compareDocumentsAtomizer', () => compareDocumentsAtomizer(valid, input)],
        ] as const) {
          const failure = await run().then(() => undefined, (error: unknown) => error);
          expect(comparisonErrorInfo(failure), `${part} via ${entry}`).toEqual({ code: 'XML_DOCTYPE_REFUSED', family: 'ComparisonInputError' });
        }
      }
    },
    60_000,
  );

  test.openspec('a part with a DOCTYPE or excessive nesting is refused')(
    'nesting past limits.maxXmlDepth is XML_DEPTH_EXCEEDED, and a higher limit admits it',
    async () => {
      // 150 nested content controls: about 300 levels, past the 256 default.
      const deep = (text: string) => '<w:sdt><w:sdtContent>'.repeat(150)
        + `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>` + '</w:sdtContent></w:sdt>'.repeat(150);
      const [original, revised] = await Promise.all([
        buildDocxFromBodyXml(deep('Nested original text.')),
        buildDocxFromBodyXml(deep('Nested revised text.')),
      ]);
      const failure = await compareDocuments(original, revised).then(() => undefined, (error: unknown) => error);
      expect(comparisonErrorInfo(failure)).toEqual({ code: 'XML_DEPTH_EXCEEDED', family: 'ComparisonInputError' });
      expect(failure).toMatchObject({ reason: 'elementDepth', limit: 256 });
      const admitted = await compareDocuments(original, revised, { date: null, limits: { maxXmlDepth: 1000 } });
      expect(admitted.stats.modifications + admitted.stats.insertions + admitted.stats.deletions).toBeGreaterThan(0);
    },
    120_000,
  );

  test.openspec('a document over the paragraph limit is refused with its counts')(
    'more paragraphs than limits.maxParagraphs is DOCUMENT_TOO_LARGE with both counts, and a higher limit admits it',
    async () => {
      const body = (count: number, word: string) =>
        Array.from({ length: count }, (_, index) => `<w:p><w:r><w:t>${word} paragraph ${index}.</w:t></w:r></w:p>`).join('');
      const [original, revised] = await Promise.all([
        buildDocxFromBodyXml(body(12, 'Original')),
        buildDocxFromBodyXml(body(15, 'Revised')),
      ]);
      for (const [entry, run] of [
        ['compareDocuments', (limits: Partial<ComparisonLimits>) => compareDocuments(original, revised, { limits })],
        ['compareDocumentsAtomizer', (limits: Partial<ComparisonLimits>) => compareDocumentsAtomizer(original, revised, { limits })],
      ] as const) {
        startOperationCounting();
        const failure = await run({ maxParagraphs: 14 }).then(() => undefined, (error: unknown) => error);
        const operations = stopOperationCounting();
        expect(comparisonErrorInfo(failure), entry).toEqual({ code: 'DOCUMENT_TOO_LARGE', family: 'ComparisonInputError' });
        expect(failure, entry).toBeInstanceOf(DocumentTooLargeError);
        // Refused at admission: both inputs admitted once, nothing compared.
        expect(operations['admission.input'], entry).toBe(2);
        expect(Object.keys(operations).filter((name) => !name.startsWith('admission.')), entry).toEqual([]);
        // The default errorDetail is 'redacted': the counts and the limit survive it.
        expect(failure, entry).toMatchObject({
          paragraphs: { original: 12, revised: 15 },
          limit: 14,
          detail: { side: 'revised', paragraphs: { original: 12, revised: 15 }, limit: 14 },
        });
        expect(JSON.stringify(failure), entry).not.toContain('paragraph 3');
      }
      const full = await compareDocuments(original, revised, { limits: { maxParagraphs: 11 }, errorDetail: 'full' })
        .then(() => undefined, (error: unknown) => error as Error);
      expect(full?.message).toBe('The original document has 12 paragraphs, over the 11-paragraph limit (original 12, revised 15).');
      expect((full as DocumentTooLargeError).hint).toContain('--max-old-space-size');
      const admitted = await compareDocuments(original, revised, { date: null, limits: { maxParagraphs: 15 } });
      expect(admitted.stats.insertions).toBeGreaterThan(0);
    },
    60_000,
  );

  test('the paragraph limit has a positive default and is option-checked like every limit', async () => {
    expect(DEFAULT_COMPARISON_LIMITS.maxParagraphs).toBeGreaterThan(1_579);
    const valid = await validDocx();
    await expect(compareDocuments(valid, valid, { limits: { maxParagraphs: 0 } })).rejects.toBeInstanceOf(TypeError);
  });

  test('paragraphs are counted under every prefix bound to the WordprocessingML namespace', () => {
    const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
    // Not counted: w:pPr, w:pStyle, w:proofErr, w:permStart, a p in another namespace.
    expect(countWordprocessingParagraphs(
      `<w:document xmlns:w="${W}" xmlns:o="urn:other"><w:body>` +
      '<w:p><w:pPr><w:pStyle w:val="A"/></w:pPr><w:proofErr w:type="x"/></w:p>' +
      '<w:p/><w:p w:rsidR="1">x</w:p><w:p\n/><w:p\tw:a="b"/><w:permStart w:id="1"/><o:p/>' +
      '<w:tbl><w:tr><w:tc><w:p/></w:tc></w:tr></w:tbl></w:body></w:document>',
    )).toBe(6);
    expect(countWordprocessingParagraphs(`<x:document xmlns:x='${W}'><x:body><x:p/><x:p></x:p></x:body></x:document>`)).toBe(2);
    expect(countWordprocessingParagraphs(`<document xmlns="${W}"><body><p/><pPr/><p>a</p></body></document>`)).toBe(2);
    // Two prefixes bound to the namespace both count; an unbound prefix does not.
    expect(countWordprocessingParagraphs(`<w:document xmlns:w="${W}"><w:body xmlns:v="${W}"><v:p/><w:p/><z:p/></w:body></w:document>`)).toBe(2);
    expect(countWordprocessingParagraphs('<w:document xmlns:w="urn:not-word"><w:p/></w:document>')).toBe(0);
  });

  test('a non-positive limit is option misuse (TypeError)', async () => {
    const valid = await validDocx();
    await expect(compareDocuments(valid, valid, { limits: { maxEntries: 0 } })).rejects.toBeInstanceOf(TypeError);
  });

  test('each public entry point admits each input exactly once', async () => {
    const [original, revised] = await Promise.all([
      validDocx(),
      buildDocxFromBodyXml('<w:p><w:r><w:t>Admitted changed text.</w:t></w:r></w:p>'),
    ]);
    for (const run of [
      () => compareDocuments(original, revised, { date: null }),
      () => compareDocumentsAtomizer(original, revised),
    ]) {
      startOperationCounting();
      try {
        await run();
      } finally {
        expect(stopOperationCounting()['admission.input']).toBe(2);
      }
    }
  }, 60_000);
});

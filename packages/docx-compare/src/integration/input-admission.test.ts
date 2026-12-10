/**
 * Each input is admitted once, before any archive is opened (openspec change
 * add-docx-compare-v1-contract). Before this, a legacy .doc, a truncated zip
 * or a missing part failed deep in the pipeline with a plain Error, and
 * nothing bounded the inflated size of an entry.
 */

import JSZip from 'jszip';
import { afterEach, beforeEach, describe, expect, vi, type MockInstance } from 'vitest';
import { buildSyntheticDocx, parseXml, startOperationCounting, stopOperationCounting } from '@usejunior/docx-core';
import { compareDocuments, comparisonErrorInfo, DEFAULT_COMPARISON_LIMITS, DocumentTooLargeError, type ComparisonLimits } from '../index.js';
import { admitComparisonInputs, countWordprocessingParagraphs, enforceParagraphLimit } from '../admission.js';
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

  test('an entry name that is not a relative package path is INPUT_UNSAFE_ENTRY_NAME', async () => {
    const valid = await validDocx();
    for (const name of ['../evil.xml', '/evil.xml', 'C:/evil.xml', '..\\evil.xml', '/duplicate entry path.xml']) {
      const crafted = await rezip(valid, (zip) => { zip.file(name, '<x/>', { createFolders: false }); });
      expect(await refusal(crafted), name).toEqual({ info: { code: 'INPUT_UNSAFE_ENTRY_NAME', family: 'ComparisonInputError' }, side: 'revised' });
    }
    // A ../word/document.xml stored ahead of the real part loads under the
    // same name, so it is refused as a duplicate before any part is read.
    const source = await JSZip.loadAsync(valid);
    const shadowed = new JSZip();
    shadowed.file('../word/document.xml', '<w:document/>', { createFolders: false });
    for (const file of Object.values(source.files)) {
      if (!file.dir) shadowed.file(file.name, await file.async('uint8array'), { createFolders: false });
    }
    const shadow = await shadowed.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
    expect((await refusal(shadow)).info?.code).toBe('INPUT_DUPLICATE_ENTRY');
  });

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
        // Refused before comparing: both inputs admitted once, and the
        // unchanged-run plan loaded both archives; nothing was compared.
        expect(operations['admission.input'], entry).toBe(2);
        expect(Object.keys(operations).filter((name) => !/^(admission|archive)\./u.test(name)), entry).toEqual([]);
        // The default errorDetail is 'redacted': the counts and the limit survive it.
        expect(failure, entry).toMatchObject({
          paragraphs: { original: 12, revised: 15 },
          limit: 14,
          detail: {
            side: 'revised',
            paragraphs: { original: 12, revised: 15 },
            documentParagraphs: { original: 12, revised: 15 },
            limit: 14,
          },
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

  test('the default refuses 5,001 paragraphs and admits 5,000; the limit is option-checked like every limit', async () => {
    expect(DEFAULT_COMPARISON_LIMITS.maxParagraphs).toBe(5_000);
    const empty = (count: number) => buildDocxFromBodyXml('<w:p/>'.repeat(count));
    const [over, atLimit, small] = await Promise.all([empty(5_001), empty(5_000), validDocx()]);
    // Counted at admission: an archive check on the revised side runs first and wins.
    const notZip = await compareDocuments(over, Buffer.from('not a zip')).then(() => undefined, (error: unknown) => error);
    expect(comparisonErrorInfo(notZip)?.code).toBe('INPUT_NOT_ZIP');
    const refused = await compareDocuments(over, small).then(() => undefined, (error: unknown) => error);
    expect(comparisonErrorInfo(refused)?.code).toBe('DOCUMENT_TOO_LARGE');
    // Admission alone, the paragraph check included: comparing 5,000
    // paragraphs end to end is too slow for this suite.
    const atLimitFirst = await admitComparisonInputs(atLimit, small, undefined);
    expect(atLimitFirst).toMatchObject({ paragraphs: { original: 5_000 }, maxParagraphs: 5_000 });
    expect(() => enforceParagraphLimit(atLimitFirst)).not.toThrow();
    const atLimitSecond = await admitComparisonInputs(small, atLimit, undefined);
    expect(() => enforceParagraphLimit(atLimitSecond)).not.toThrow();
    const overSecond = await admitComparisonInputs(small, over, undefined);
    expect(() => enforceParagraphLimit(overSecond)).toThrow(DocumentTooLargeError);
    // What is compared decides: a reduced count under the limit admits the pair.
    expect(() => enforceParagraphLimit(overSecond, { original: 1, revised: 40 })).not.toThrow();
    const valid = await validDocx();
    await expect(compareDocuments(valid, valid, { limits: { maxParagraphs: 0 } })).rejects.toBeInstanceOf(TypeError);
  }, 60_000);

  test('the refusal names the side over the limit, the original when both are, and redaction keeps exactly its sizes', async () => {
    const body = (count: number) => buildDocxFromBodyXml('<w:p><w:r><w:t>Confidential clause.</w:t></w:r></w:p>'.repeat(count));
    const [three, five] = await Promise.all([body(3), body(5)]);
    const failure = (original: Buffer, revised: Buffer, errorDetail?: 'full') =>
      compareDocuments(original, revised, { limits: { maxParagraphs: 2 }, ...(errorDetail ? { errorDetail } : {}) })
        .then(() => undefined, (error: unknown) => error as DocumentTooLargeError);
    const originalOnly = await failure(five, await body(2));
    expect(originalOnly?.detail).toEqual({
      side: 'original', paragraphs: { original: 5, revised: 2 }, documentParagraphs: { original: 5, revised: 2 }, limit: 2,
    });
    const revisedOnly = await failure(await body(1), three);
    expect(revisedOnly?.detail).toEqual({
      side: 'revised', paragraphs: { original: 1, revised: 3 }, documentParagraphs: { original: 1, revised: 3 }, limit: 2,
    });
    const both = await failure(three, five, 'full');
    expect(both?.message).toBe('The original document has 3 paragraphs, over the 2-paragraph limit (original 3, revised 5).');
    const redacted = await failure(three, five);
    expect(redacted).toBeInstanceOf(DocumentTooLargeError);
    expect(redacted?.message).toBe('DocumentTooLargeError DOCUMENT_TOO_LARGE; detail redacted');
    expect(JSON.parse(JSON.stringify(redacted))).toEqual({
      name: 'DocumentTooLargeError',
      code: 'DOCUMENT_TOO_LARGE',
      family: 'ComparisonInputError',
      hint: expect.stringContaining('--max-old-space-size'),
      detail: {
        side: 'original', paragraphs: { original: 3, revised: 5 }, documentParagraphs: { original: 3, revised: 5 }, limit: 2,
      },
      paragraphs: { original: 3, revised: 5 },
      documentParagraphs: { original: 3, revised: 5 },
      limit: 2,
    });
    expect(JSON.stringify(redacted)).not.toContain('Confidential');
  }, 60_000);

  test('the paragraph count agrees with the XML parser on namespace, lexical and scoping edge cases', () => {
    const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
    const domCount = (xml: string) => parseXml(xml).getElementsByTagNameNS(W, 'p').length;
    const cases: Array<[string, string]> = [
      ['prefixed, self-closing, attributes, whitespace before /, not pPr/pStyle/proofErr/permStart or another namespace',
        `<w:document xmlns:w="${W}" xmlns:o="urn:other"><w:body>` +
        '<w:p><w:pPr><w:pStyle w:val="A"/></w:pPr><w:proofErr w:type="x"/></w:p>' +
        '<w:p/><w:p w:rsidR="1">x</w:p><w:p\n/><w:p\tw:a="b"/><w:permStart w:id="1"/><o:p/>' +
        '<w:tbl><w:tr><w:tc><w:p/></w:tc></w:tr></w:tbl></w:body></w:document>'],
      ['single-quoted declaration', `<x:document xmlns:x='${W}'><x:body><x:p/><x:p></x:p></x:body></x:document>`],
      ['default namespace', `<document xmlns="${W}"><body><p/><pPr/><p>a</p></body></document>`],
      ['two prefixes bound to the namespace, an unbound one', `<w:document xmlns:w="${W}"><w:body xmlns:v="${W}"><v:p/><w:p/></w:body></w:document>`],
      ['a non-ASCII prefix', `<文:document xmlns:文="${W}"><文:body><文:p/><文:p/></文:body></文:document>`],
      ['character references in the namespace URI',
        `<w:document xmlns:w="http&#58;//schemas.openxmlformats.org/wordprocessingml/2006/m&#x61;in"><w:body><w:p/><w:p/></w:body></w:document>`],
      ['tag-shaped text in a comment, CDATA, a processing instruction and an attribute',
        `<w:document xmlns:w="${W}"><w:body><!-- <w:p/> --><w:p><w:r><w:t><![CDATA[<w:p/><w:p>]]></w:t></w:r></w:p>` +
        `<?pi <w:p/> ?><w:p w:x="&lt;w:p/> xmlns:w=&quot;urn:x&quot;" w:y='a > b'/></w:body></w:document>`],
      ['a declaration on a descendant only', `<root><w:body xmlns:w="${W}"><w:p/></w:body><w:p xmlns:w="urn:other"/></root>`],
      ['a prefix rebound to another namespace, then back in scope',
        `<w:document xmlns:w="${W}"><w:body><w:p/><w:sdt xmlns:w="urn:other"><w:p/></w:sdt><w:p/></w:body></w:document>`],
      ['a self-closing element whose declaration must not leak',
        `<w:document xmlns:w="urn:other"><w:body><w:p xmlns:w="${W}"/><w:p/></w:body></w:document>`],
      ['both branches of AlternateContent (counted, as the parser keeps both)',
        `<w:document xmlns:w="${W}" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006"><w:body>` +
        '<mc:AlternateContent><mc:Choice Requires="w14"><w:p/></mc:Choice><mc:Fallback><w:p/></mc:Fallback></mc:AlternateContent>' +
        '</w:body></w:document>'],
      ['the namespace on a non-Word URI', '<w:document xmlns:w="urn:not-word"><w:p/></w:document>'],
    ];
    for (const [label, xml] of cases) {
      expect(countWordprocessingParagraphs(xml), label).toBe(domCount(xml));
    }
    expect(countWordprocessingParagraphs(cases[0]![1])).toBe(6);
  });

  test('on markup the parser recovers instead of refusing, the count is never below the parser\'s', async () => {
    const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
    const lenientDomCount = (xml: string) => {
      // The comparison's parser reports recoverable errors and carries on;
      // this test wants its count, not its diagnostics.
      const silenced = vi.spyOn(console, 'error').mockImplementation(() => {});
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
      try {
        return parseXml(xml).getElementsByTagNameNS(W, 'p').length;
      } catch {
        return 0;
      } finally {
        silenced.mockClear();
        warn.mockClear();
      }
    };
    const cases: Array<[string, string]> = [
      ['an unquoted namespace URI', `<root xmlns:x=${W}><x:p/><x:p/></root>`],
      ['an attribute without a value', `<w:document xmlns:w="${W}"><w:p w:flag/><w:p/></w:document>`],
      ['an unterminated attribute value', `<w:document xmlns:w="${W}"><w:p w:a="1/><w:p/></w:document>`],
      ['a mismatched end tag', `<w:document xmlns:w="${W}"><w:body><w:p></w:r><w:p/></w:body></w:document>`],
      ['an element left open', `<w:document xmlns:w="${W}"><w:body><w:p/><w:p>`],
      ['an unterminated comment', `<w:document xmlns:w="${W}"><w:p/><!-- <w:p/>`],
      // Characters the parser's tag scanner treats as space (U+0080 and
      // controls) or normalizes to a line feed (U+0085, U+2028, U+2029).
      ['U+0080 after the name, quoted binding', `<w:document xmlns:w="${W}"><w:body><w:p\u0080/><w:p\u0080/></w:body></w:document>`],
      ['U+0080 after the name, fallback forced', `<w:document xmlns:w="${W}"><w:body w:flag><w:p\u0080/><w:p\u0080/></w:body></w:document>`],
      ['U+0085, U+2028 and U+2029 after the name', `<w:document xmlns:w="${W}"><w:p\u0085/><w:p\u2028/><w:p\u2029/></w:document>`],
      ['a control character after the name', `<w:document xmlns:w="${W}"><w:p\u0001/><w:p\u001f/></w:document>`],
    ];
    for (const [label, xml] of cases) {
      expect(countWordprocessingParagraphs(xml), label).toBeGreaterThanOrEqual(lenientDomCount(xml));
      expect(countWordprocessingParagraphs(xml), label).toBeGreaterThanOrEqual(2);
    }
    // U+FEFF may end an XML name: a well-formed part must not fall back and
    // count tag-shaped text in a comment.
    const feff = `<w:document xmlns:w="${W}"><x\uFEFF><w:p/><!-- <w:p/><w:p/> --></x\uFEFF></w:document>`;
    expect(lenientDomCount(feff)).toBe(1);
    expect(countWordprocessingParagraphs(feff)).toBe(1);
    // End to end: the recovered paragraphs are not admitted past the limit.
    const unquoted = await rezip(await validDocx(), async (zip) => {
      zip.file('word/document.xml', `<w:document xmlns:w="${W}"><w:body xmlns:x=${W}>` +
        '<x:p><x:r><x:t>One.</x:t></x:r></x:p><x:p><x:r><x:t>Two.</x:t></x:r></x:p></w:body></w:document>');
    });
    expect((await refusal(unquoted, { maxParagraphs: 1 })).info?.code).toBe('DOCUMENT_TOO_LARGE');
    const separated = await rezip(await validDocx(), async (zip) => {
      zip.file('word/document.xml', `<w:document xmlns:w="${W}"><w:body>` +
        '<w:p\u0080><w:r><w:t>One.</w:t></w:r></w:p><w:p\u0080><w:r><w:t>Two.</w:t></w:r></w:p></w:body></w:document>');
    });
    expect((await refusal(separated, { maxParagraphs: 1 })).info?.code).toBe('DOCUMENT_TOO_LARGE');
  });

  test('the paragraph count is linear in the part, however many prefixes it declares', () => {
    const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
    const part = (aliases: number) => '<root ' +
      Array.from({ length: aliases }, (_, index) => `xmlns:a${index}="${W}"`).join(' ') +
      '>' + Array.from({ length: aliases }, (_, index) => `<a${index}:p/>`).join('') + '</root>';
    // 40,000 prefixes over 3.4 MB. A scan per prefix makes 40,000 passes
    // over the part (minutes); one pass takes about 50 ms.
    const xml = part(40_000);
    const started = performance.now();
    expect(countWordprocessingParagraphs(xml)).toBe(40_000);
    expect(performance.now() - started).toBeLessThan(3_000);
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

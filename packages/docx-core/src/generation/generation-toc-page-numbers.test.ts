/**
 * Page-numbered tables of contents (`TableOfContentsFieldSpec.pageNumbers`,
 * `pageReference`, `ParagraphSpec.tableOfContentsBookmark`).
 *
 * A table of contents opened with `pageNumbers` drops the `\n` switch, and
 * each entry ends in a tab and a PAGEREF field naming a hidden `_Toc`
 * bookmark on the paragraph that holds the entry's TC field. Generation
 * cannot lay out pages, so the caller supplies each cached page number (or
 * an empty one). These assertions prove where the bookmark and the field
 * characters are written, and that the shapes a reader cannot resolve are
 * refused before compilation.
 */

import { describe, expect, test } from 'vitest';
import { readZipText } from '../primitives/zip.js';
import { parseXml } from '../primitives/xml.js';
import { generateDocx } from './compile.js';
import { GenerationSpecError } from './errors.js';
import { pageReferenceInstruction, tableOfContentsInstruction } from './emit/run.js';
import { checkGeneratedPackage } from './structural-checks.js';
import type { BlockSpec, DocumentSpec, ParagraphSpec } from './types.js';

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

const TOC_STYLES = [1, 2, 3].map((level) => ({ styleId: `TOC${level}`, name: `toc ${level}`, type: 'paragraph' as const, basedOn: 'Normal' }));

function tocSpec(blocks: BlockSpec[]): DocumentSpec {
  return {
    meta: { title: 'TOC', author: 'safe-docx', createdIso: '2026-01-01T00:00:00Z' },
    styles: TOC_STYLES,
    sections: [{ blocks }],
  };
}

const OPENS = { levels: { from: 1, to: 3 }, pageNumbers: true as const };

const PAGE_NUMBERED_BLOCKS: BlockSpec[] = [
  {
    kind: 'paragraph',
    styleId: 'TOC1',
    tableOfContents: { opens: OPENS },
    runs: [{ kind: 'text', text: '1. Services' }, { kind: 'tab' }, { kind: 'pageReference', bookmark: '_Toc000000001', cachedResult: '2' }],
  },
  {
    kind: 'paragraph',
    styleId: 'TOC2',
    tableOfContents: { closes: true },
    runs: [{ kind: 'text', text: '1.01 Engagement' }, { kind: 'tab' }, { kind: 'pageReference', bookmark: '_Toc000000002', cachedResult: '' }],
  },
  {
    kind: 'paragraph',
    bookmark: 'services',
    tableOfContentsBookmark: '_Toc000000001',
    runs: [{ kind: 'text', text: 'Services.', bold: true }, { kind: 'tableOfContentsEntry', text: '1. Services', level: 1 }],
  },
  {
    kind: 'paragraph',
    tableOfContentsBookmark: '_Toc000000002',
    runs: [{ kind: 'text', text: 'Engagement.' }, { kind: 'tableOfContentsEntry', text: '1.01 Engagement', level: 2 }],
  },
];

/** Each body paragraph as a sequence of tokens: field characters, instructions, text, tabs and named bookmark marks, in order. */
async function paragraphTokens(buffer: Buffer): Promise<string[][]> {
  const document = parseXml((await readZipText(buffer, 'word/document.xml'))!);
  const names = new Map<string, string>();
  return Array.from(document.getElementsByTagNameNS(W_NS, 'p')).map((paragraph) => Array.from(paragraph.getElementsByTagNameNS(W_NS, '*')).flatMap((node) => {
    switch (node.localName) {
      case 'fldChar': return [`<${node.getAttributeNS(W_NS, 'fldCharType')}>`];
      case 'instrText': return [`{${node.textContent}}`];
      case 't': return [node.textContent ?? ''];
      case 'tab': return node.parentNode && (node.parentNode as Element).localName === 'r' ? ['\t'] : [];
      case 'bookmarkStart': {
        const name = node.getAttributeNS(W_NS, 'name') ?? '';
        names.set(node.getAttributeNS(W_NS, 'id') ?? '', name);
        return [`[${name}`];
      }
      case 'bookmarkEnd': return [`${names.get(node.getAttributeNS(W_NS, 'id') ?? '') ?? '?'}]`];
      default: return [];
    }
  }));
}

describe('Page-numbered tables of contents', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.16.5.45
  test(
    'Scenario: a page-numbered table of contents writes page references to table-of-contents bookmarks',
    async () => {
      let buffer!: Buffer;
      buffer = await generateDocx(tocSpec(PAGE_NUMBERED_BLOCKS));

      {
        const [first, last] = await paragraphTokens(buffer);
        expect(tableOfContentsInstruction(OPENS)).toBe(' TOC \\f \\l "1-3" ');
        expect(tableOfContentsInstruction({ levels: OPENS.levels })).toBe(' TOC \\f \\l "1-3" \\n ');
        expect(pageReferenceInstruction({ bookmark: '_Toc000000001' })).toBe(' PAGEREF _Toc000000001 \\h ');
        expect(first).toEqual(['<begin>', '{ TOC \\f \\l "1-3" }', '<separate>', '1. Services', '\t', '<begin>', '{ PAGEREF _Toc000000001 \\h }', '<separate>', '2', '<end>']);
        // An empty cached page writes no result run: the reader fills it when fields update.
        expect(last).toEqual(['1.01 Engagement', '\t', '<begin>', '{ PAGEREF _Toc000000002 \\h }', '<separate>', '<end>', '<end>']);
      }

      {
        const [, , heading, body] = await paragraphTokens(buffer);
        expect(heading).toEqual(['[_Toc000000001', '[services', 'Services.', 'services]', '_Toc000000001]', '<begin>', '{ TC "1. Services" \\l 1 }', '<end>']);
        expect(body).toEqual(['[_Toc000000002', 'Engagement.', '_Toc000000002]', '<begin>', '{ TC "1.01 Engagement" \\l 2 }', '<end>']);
      }

      {
        const result = await checkGeneratedPackage(buffer);
        expect(result.ok, JSON.stringify(result.issues)).toBe(true);
        expect((await generateDocx(tocSpec(PAGE_NUMBERED_BLOCKS))).equals(buffer)).toBe(true);
      }

      {
        const paragraph = (extra: Partial<ParagraphSpec>, runs: ParagraphSpec['runs'] = [{ kind: 'text', text: 'x' }]): ParagraphSpec => ({ kind: 'paragraph', runs, ...extra });
        const entry = (reference: ParagraphSpec['runs'][number], opens: ParagraphSpec['tableOfContents'] = { opens: OPENS, closes: true }) => paragraph({ tableOfContents: opens }, [{ kind: 'text', text: 'A' }, { kind: 'tab' }, reference]);
        const target = paragraph({ tableOfContentsBookmark: '_Toc1' });
        const refused: Array<[string, DocumentSpec]> = [
          ['undeclared bookmark', tocSpec([entry({ kind: 'pageReference', bookmark: '_Toc2', cachedResult: '1' }), target])],
          ['without pageNumbers', tocSpec([entry({ kind: 'pageReference', bookmark: '_Toc1', cachedResult: '1' }, { opens: { levels: { from: 1, to: 3 } }, closes: true }), target])],
          ['pageNumbers not true', tocSpec([entry({ kind: 'pageReference', bookmark: '_Toc1', cachedResult: '1' }, { opens: { levels: { from: 1, to: 3 }, pageNumbers: 'yes' as unknown as true }, closes: true }), target])],
          ['outside a table of contents', tocSpec([paragraph({}, [{ kind: 'pageReference', bookmark: '_Toc1', cachedResult: '1' }]), target])],
          ['in a table cell', tocSpec([target, { kind: 'table', columnWidthsTwips: [2000], rows: [{ cells: [{ blocks: [paragraph({}, [{ kind: 'pageReference', bookmark: '_Toc1', cachedResult: '1' }])] }] }] }])],
          ['in a footer', { ...tocSpec([target]), sections: [{ blocks: [target], footers: { default: { blocks: [paragraph({}, [{ kind: 'pageReference', bookmark: '_Toc1', cachedResult: '1' }])] } } }] }],
          ['cached result with a space', tocSpec([entry({ kind: 'pageReference', bookmark: '_Toc1', cachedResult: '1 2' }), target])],
          ['bookmark name', tocSpec([paragraph({ tableOfContentsBookmark: 'Toc1' })])],
          ['ten digits', tocSpec([paragraph({ tableOfContentsBookmark: '_Toc1234567890' })])],
          ['repeated name', tocSpec([paragraph({ tableOfContentsBookmark: '_Toc1' }), paragraph({ tableOfContentsBookmark: '_TOC1' })])],
          ['on a table-of-contents paragraph', tocSpec([paragraph({ tableOfContentsBookmark: '_Toc1', tableOfContents: { opens: OPENS, closes: true } })])],
          ['in a footer paragraph', { ...tocSpec([paragraph({})]), sections: [{ blocks: [paragraph({})], footers: { default: { blocks: [paragraph({ tableOfContentsBookmark: '_Toc1' })] } } }] }],
        ];
        for (const [name, spec] of refused) {
          await expect(generateDocx(spec), name).rejects.toBeInstanceOf(GenerationSpecError);
        }
        // A table-of-contents bookmark alone, with no other bookmark in the document, still compiles.
        const alone = await generateDocx(tocSpec([entry({ kind: 'pageReference', bookmark: '_Toc1', cachedResult: 'iv' }), target]));
        expect((await checkGeneratedPackage(alone)).ok).toBe(true);
      }
    },
  );
});

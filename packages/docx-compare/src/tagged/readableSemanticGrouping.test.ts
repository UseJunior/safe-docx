/**
 * Readable semantic revision grouping (`revisionGrouping: 'readable-semantic'`).
 *
 * A heavily rewritten paragraph must read as one deletion followed by one
 * insertion per change cluster instead of alternating word by word, even when
 * the paragraph mixes run formatting, while moves, fields, bookmarks and note
 * references stay barriers. Every case checks that Accept All yields the
 * revised text, Reject All the original text, and that the tracked output and
 * both projections validate against the ECMA-376 schema.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1411
 */

import { describe, expect, test } from 'vitest';
import fc from 'fast-check';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { XMLSerializer } from '@xmldom/xmldom';
import { DocxArchive, OOXML, parseXml } from '@usejunior/docx-core';
import { buildSyntheticDocx } from '@usejunior/docx-core/testing';
import { createRevisionContext } from '@usejunior/docx-core/revisions';
import { buildDocxFromBodyXml, completeField } from '../testing/ooxml-fixtures.js';
import { compareDocuments, type CompareRevisionGrouping } from '../index.js';
import {
  acceptAllChanges,
  extractTextWithParagraphs,
  rejectAllChanges,
} from './trackChangesAcceptorAst.js';
import { groupReadableSemanticRevisions } from './readableSemanticGrouping.js';

const W_NS = OOXML.W_NS;
const SCHEMA_GATE = fileURLToPath(
  new URL('../../../../scripts/check_emitted_document_schema.mjs', import.meta.url),
);
const DATE = new Date('2026-11-10T00:00:00Z');

const HIGHLIGHT = '<w:rPr><w:highlight w:val="yellow"/></w:rPr>';
const BOLD = '<w:rPr><w:b/></w:rPr>';
const ITALIC = '<w:rPr><w:i/></w:rPr>';

function run(text: string, properties = ''): string {
  return `<w:r>${properties}<w:t xml:space="preserve">${text}</w:t></w:r>`;
}

function paragraph(...runs: string[]): string {
  return `<w:p>${runs.join('')}</w:p>`;
}

/**
 * A package with footnote scaffolding from `buildSyntheticDocx` whose single
 * body paragraph is replaced by `bodyXml` (which carries the reference).
 */
async function footnotedDocx(bodyXml: string): Promise<Buffer> {
  const archive = await DocxArchive.load(await buildSyntheticDocx({
    paragraphs: ['placeholder'],
    footnoteOnParagraph: 0,
    footnoteText: 'Note text.',
  }));
  const document = parseXml(await archive.getDocumentXml());
  const body = document.getElementsByTagNameNS(W_NS, 'body')[0]!;
  const replacement = parseXml(`<w:body xmlns:w="${W_NS}">${bodyXml}</w:body>`).documentElement;
  const original = body.getElementsByTagNameNS(W_NS, 'p')[0]!;
  for (const child of Array.from(replacement.childNodes)) {
    body.insertBefore(document.importNode(child, true), original);
  }
  body.removeChild(original);
  archive.setDocumentXml(new XMLSerializer().serializeToString(document));
  return archive.save();
}

async function documentXml(docx: Buffer): Promise<string> {
  return (await DocxArchive.load(docx)).getDocumentXml();
}

function bodyParagraphs(xml: string): Element[] {
  const body = parseXml(xml).getElementsByTagNameNS(W_NS, 'body')[0]!;
  return Array.from(body.childNodes)
    .filter((node): node is Element => node.nodeType === 1 && (node as Element).localName === 'p');
}

function childLocalNames(element: Element): string[] {
  return Array.from(element.childNodes)
    .filter((node): node is Element => node.nodeType === 1)
    .map((node) => node.localName)
    .filter((name) => name !== 'pPr');
}

function wrapperCount(xml: string): number {
  const document = parseXml(xml);
  return document.getElementsByTagNameNS(W_NS, 'ins').length + document.getElementsByTagNameNS(W_NS, 'del').length;
}

function wrapperTexts(element: Element, localName: 'del' | 'ins'): string[] {
  return Array.from(element.getElementsByTagNameNS(W_NS, localName)).map((wrapper) => wrapper.textContent ?? '');
}

/** Text of runs carrying the given direct run property, in document order. */
function formattedRunTexts(xml: string, property: 'b' | 'i' | 'highlight'): string[] {
  return Array.from(parseXml(xml).getElementsByTagNameNS(W_NS, 'r'))
    .filter((runElement) => Array.from(runElement.childNodes).some((child) =>
      child.nodeType === 1 && (child as Element).localName === 'rPr' &&
      Array.from(child.childNodes).some((grand) =>
        grand.nodeType === 1 && (grand as Element).localName === property)))
    .map((runElement) => runElement.textContent ?? '');
}

function isInsideRevision(element: Element): boolean {
  for (let node = element.parentNode; node; node = node.parentNode) {
    if (node.nodeType === 1 && ['ins', 'del'].includes((node as Element).localName)) return true;
  }
  return false;
}

function expectSchemaValid(variants: Array<[string, string]>): void {
  const dir = mkdtempSync(join(tmpdir(), 'sdx-1411-readable-semantic-'));
  try {
    for (const [name, xml] of variants) writeFileSync(join(dir, `${name}.xml`), xml);
    const gate = spawnSync(process.execPath, [SCHEMA_GATE, dir], { encoding: 'utf8' });
    expect(gate.status, `${gate.stdout}\n${gate.stderr}`).toBe(0);
    expect(gate.stdout).toContain(`${variants.length} of ${variants.length} document.xml instances validate`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

interface ComparedPair {
  tracked: string;
  accepted: string;
  rejected: string;
  originalXml: string;
  revisedXml: string;
}

async function compareGrouped(
  originalDocx: Buffer,
  revisedDocx: Buffer,
  revisionGrouping: CompareRevisionGrouping = 'readable-semantic',
): Promise<ComparedPair> {
  const result = await compareDocuments(originalDocx, revisedDocx, { date: DATE, revisionGrouping });
  const tracked = await documentXml(result.document);
  return {
    tracked,
    accepted: acceptAllChanges(tracked),
    rejected: rejectAllChanges(tracked),
    originalXml: await documentXml(originalDocx),
    revisedXml: await documentXml(revisedDocx),
  };
}

/**
 * Accept All must reproduce the revised document's accepted text and Reject
 * All the original document's rejected text (identical to the plain text when
 * an input carries no tracked changes of its own).
 */
function expectExactProjections(pair: ComparedPair): void {
  expect(extractTextWithParagraphs(pair.accepted)).toBe(extractTextWithParagraphs(acceptAllChanges(pair.revisedXml)));
  expect(extractTextWithParagraphs(pair.rejected)).toBe(extractTextWithParagraphs(rejectAllChanges(pair.originalXml)));
  expectSchemaValid([['tracked', pair.tracked], ['accepted', pair.accepted], ['rejected', pair.rejected]]);
}

const ISSUE_ORIGINAL =
  'This Agreement is made by Alpha Holdings LLC, a Texas limited liability company located at 1 Main Street, and Beta Fund, LP, a Texas limited partnership.';
const ISSUE_REVISED_RUNS = [
  run('This Agreement is made by Gamma Fund LP, a Delaware limited partnership, '),
  run('[NAME OF GENERAL PARTNER]', HIGHLIGHT),
  run(', a Delaware limited liability company, and Alpha Holdings LLC, a Delaware limited liability company located at 1 Main Street.'),
];

describe('readable semantic revision grouping (#1411)', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  test(
    'groups the issue repro into one deletion followed by one insertion',
    async () => {
      const originalDocx = await buildDocxFromBodyXml(paragraph(run(ISSUE_ORIGINAL)));
      const revisedDocx = await buildDocxFromBodyXml(paragraph(...ISSUE_REVISED_RUNS));
      const minimal = await compareGrouped(originalDocx, revisedDocx, 'token-minimal');
      const readable = await compareGrouped(originalDocx, revisedDocx);

      expect(wrapperCount(minimal.tracked)).toBeGreaterThan(20);
      {
        const [p] = bodyParagraphs(readable.tracked);
        expect(childLocalNames(p!)).toEqual(['r', 'del', 'ins', 'r']);
        expect(wrapperTexts(p!, 'del')).toEqual([
          'Alpha Holdings LLC, a Texas limited liability company located at 1 Main Street, and Beta Fund, LP, a Texas limited partnership',
        ]);
        expect(wrapperTexts(p!, 'ins')).toEqual([
          'Gamma Fund LP, a Delaware limited partnership, [NAME OF GENERAL PARTNER], a Delaware limited liability company, and Alpha Holdings LLC, a Delaware limited liability company located at 1 Main Street',
        ]);
      }
      expect(formattedRunTexts(readable.tracked, 'highlight')).toEqual(['[NAME OF GENERAL PARTNER]']);
      expect(formattedRunTexts(readable.accepted, 'highlight')).toEqual(['[NAME OF GENERAL PARTNER]']);
      expect(formattedRunTexts(readable.rejected, 'highlight')).toEqual([]);
      expectExactProjections(minimal);
      expectExactProjections(readable);
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  test(
    'groups a cluster spanning bold defined terms and keeps each run formatting',
    async () => {
      const originalDocx = await buildDocxFromBodyXml(paragraph(
          run('This Agreement is made by Alpha Holdings LLC (the “'),
          run('Company', BOLD),
          run('”), a Texas limited liability company, on the date below.'),
        ));
      const revisedDocx = await buildDocxFromBodyXml(paragraph(
          run('This Agreement is made by Gamma Fund LP (the “'),
          run('Partnership', BOLD),
          run('”), a Delaware limited partnership, on the date below.'),
        ));
      const readable = await compareGrouped(originalDocx, revisedDocx);

      {
        const [p] = bodyParagraphs(readable.tracked);
        expect(childLocalNames(p!)).toEqual(['r', 'del', 'ins', 'r']);
        expect(wrapperTexts(p!, 'del')).toEqual(['Alpha Holdings LLC (the “Company”), a Texas limited liability company']);
        expect(wrapperTexts(p!, 'ins')).toEqual(['Gamma Fund LP (the “Partnership”), a Delaware limited partnership']);
      }
      expect(formattedRunTexts(readable.tracked, 'b')).toEqual(['Company', 'Partnership']);
      expect(formattedRunTexts(readable.accepted, 'b')).toEqual(['Partnership']);
      expect(formattedRunTexts(readable.rejected, 'b')).toEqual(['Company']);
      expectExactProjections(readable);
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  test(
    'absorbs an unchanged word whose formatting changed, keeping each side formatting',
    async () => {
      const originalDocx = await buildDocxFromBodyXml(paragraph(
          run('Signed by Alpha Holdings '),
          run('and'),
          run(' Beta Fund today.'),
        ));
      const revisedDocx = await buildDocxFromBodyXml(paragraph(
          run('Signed by Gamma Partners '),
          run('and', ITALIC),
          run(' Delta Trust today.'),
        ));
      const readable = await compareGrouped(originalDocx, revisedDocx);

      {
        const [p] = bodyParagraphs(readable.tracked);
        expect(childLocalNames(p!)).toEqual(['r', 'del', 'ins', 'r']);
        expect(wrapperTexts(p!, 'del')).toEqual(['Alpha Holdings and Beta Fund']);
        expect(wrapperTexts(p!, 'ins')).toEqual(['Gamma Partners and Delta Trust']);
        expect(parseXml(readable.tracked).getElementsByTagNameNS(W_NS, 'rPrChange')).toHaveLength(0);
      }
      expect(formattedRunTexts(readable.accepted, 'i')).toEqual(['and']);
      expect(formattedRunTexts(readable.rejected, 'i')).toEqual([]);
      expectExactProjections(readable);
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  test(
    'absorbs a, an, the and as between replacements but keeps a multi-word anchor',
    async () => {
      const originalDocx = await buildDocxFromBodyXml(paragraph(run(
          'The Seller shall deliver a notice to the Buyer as agent for an Affiliate, and the parties agree to the terms set out in this Agreement.',
        )));
      const revisedDocx = await buildDocxFromBodyXml(paragraph(run(
          'The Purchaser must provide a statement to the Vendor as trustee for an Investor, and the parties agree to the terms set out in this Agreement.',
        )));
      const minimal = await compareGrouped(originalDocx, revisedDocx, 'token-minimal');
      const readable = await compareGrouped(originalDocx, revisedDocx);

      {
        const [p] = bodyParagraphs(minimal.tracked);
        const plain = Array.from(p!.childNodes)
          .filter((node): node is Element => node.nodeType === 1 && (node as Element).localName === 'r')
          .map((node) => node.textContent ?? '');
        expect(plain).toEqual(expect.arrayContaining([' a ', ' to the ', ' as ', ' for an ']));
      }
      {
        const [p] = bodyParagraphs(readable.tracked);
        expect(childLocalNames(p!)).toEqual(['r', 'del', 'ins', 'r']);
        expect(wrapperTexts(p!, 'del')).toEqual(['Seller shall deliver a notice to the Buyer as agent for an Affiliate']);
        expect(wrapperTexts(p!, 'ins')).toEqual(['Purchaser must provide a statement to the Vendor as trustee for an Investor']);
        const anchors = Array.from(p!.childNodes)
          .filter((node): node is Element => node.nodeType === 1 && (node as Element).localName === 'r')
          .map((node) => node.textContent ?? '');
        expect(anchors).toEqual(['The ', ', and the parties agree to the terms set out in this Agreement.']);
      }
      expectExactProjections(readable);
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  test(
    'keeps a bookmark, a field and a note reference outside the grouped clusters',
    async () => {
      const barrierCases: Array<{ name: string; barrier: string; localName: string; build: (body: string) => Promise<Buffer> }> = [
        {
          name: 'bookmark',
          barrier: '<w:bookmarkStart w:id="0" w:name="Parties"/><w:bookmarkEnd w:id="0"/>',
          localName: 'bookmarkStart',
          build: (body) => buildDocxFromBodyXml(body),
        },
        {
          name: 'field',
          barrier: completeField(' PAGE ', '1'),
          localName: 'fldChar',
          build: (body) => buildDocxFromBodyXml(body),
        },
        {
          name: 'note reference',
          barrier: '<w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteReference w:id="1"/></w:r>',
          localName: 'footnoteReference',
          build: footnotedDocx,
        },
      ];
      for (const barrierCase of barrierCases) {
        const originalDocx = await barrierCase.build(paragraph(run('Alpha Holdings LLC, a Texas company'), barrierCase.barrier, run('Beta Fund LP, a Texas partnership')));
        const revisedDocx = await barrierCase.build(paragraph(run('Gamma Fund LP, a Delaware partnership'), barrierCase.barrier, run('Delta Trust, a Delaware trust')));
        const readable = await compareGrouped(originalDocx, revisedDocx);

        {
          const [p] = bodyParagraphs(readable.tracked);
          const barriers = Array.from(p!.getElementsByTagNameNS(W_NS, barrierCase.localName));
          expect(barriers.length).toBeGreaterThan(0);
          for (const barrier of barriers) expect(isInsideRevision(barrier)).toBe(false);
          expect(wrapperTexts(p!, 'del')).toEqual(['Alpha Holdings LLC, a Texas company', 'Beta Fund LP, a Texas partnership']);
          expect(wrapperTexts(p!, 'ins')).toEqual(['Gamma Fund LP, a Delaware partnership', 'Delta Trust, a Delaware trust']);
        }
        expectExactProjections(readable);
      }
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  test(
    'keeps a pre-existing tracked insertion outside the grouped clusters',
    async () => {
      const preserved = '<w:ins w:id="90" w:author="Alice" w:date="2026-01-01T00:00:00Z"><w:r><w:t xml:space="preserve"> and </w:t></w:r></w:ins>';
      const originalDocx = await buildDocxFromBodyXml(paragraph(run('Alpha Holdings LLC, a Texas company'), preserved, run('Beta Fund LP, a Texas partnership')));
      const revisedDocx = await buildDocxFromBodyXml(paragraph(run('Gamma Fund LP, a Delaware partnership'), preserved, run('Delta Trust, a Delaware trust')));
      const readable = await compareGrouped(originalDocx, revisedDocx);

      {
        const [p] = bodyParagraphs(readable.tracked);
        const authored = Array.from(p!.getElementsByTagNameNS(W_NS, 'ins'))
          .filter((wrapper) => wrapper.getAttributeNS(W_NS, 'author') === 'Alice');
        expect(authored.map((wrapper) => wrapper.textContent)).toEqual([' and ']);
        expect((authored[0]!.parentNode as Element).localName).toBe('p');
        expect(wrapperTexts(p!, 'del')).toEqual(['Alpha Holdings LLC, a Texas company', 'Beta Fund LP, a Texas partnership']);
      }
      expectExactProjections(readable);
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  test(
    'keeps a pre-existing formatting revision outside the grouped clusters',
    async () => {
      const authored = '<w:rPr><w:i/><w:rPrChange w:id="90" w:author="Alice" w:date="2026-01-01T00:00:00Z"><w:rPr><w:b/></w:rPr></w:rPrChange></w:rPr>';
      const originalDocx = await buildDocxFromBodyXml(paragraph(run('Signed by Alpha Holdings '), run('and', authored), run(' Beta Fund today.')));
      const revisedDocx = await buildDocxFromBodyXml(paragraph(run('Signed by Gamma Partners '), run('and', authored), run(' Delta Trust today.')));
      const readable = await compareGrouped(originalDocx, revisedDocx);

      {
        const changes = Array.from(parseXml(readable.tracked).getElementsByTagNameNS(W_NS, 'rPrChange'));
        expect(changes.map((change) => [
          change.getAttributeNS(W_NS, 'author'),
          change.getAttributeNS(W_NS, 'date'),
          change.parentNode!.parentNode!.textContent,
        ])).toEqual([['Alice', '2026-01-01T00:00:00Z', 'and']]);
        expect(isInsideRevision(changes[0]!)).toBe(false);
      }
      {
        const [p] = bodyParagraphs(readable.tracked);
        expect(wrapperTexts(p!, 'del')).toEqual(['Alpha Holdings', 'Beta Fund']);
        expect(wrapperTexts(p!, 'ins')).toEqual(['Gamma Partners', 'Delta Trust']);
      }
      expectExactProjections(readable);
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  test(
    'keeps Accept All and Reject All exact for random mixed-format rewrites',
    async () => {
      const words = ['a', 'an', 'the', 'as', 'Alpha', 'Beta', 'Fund', 'LLC', 'Texas', 'Delaware', 'company', ',', '.', 'shall', 'notice'];
      const word = fc.constantFrom(...words);
      const segment = fc.record({
        text: fc.array(word, { minLength: 1, maxLength: 4 }).map((parts) => parts.join(' ')),
        format: fc.constantFrom('', BOLD, ITALIC, HIGHLIGHT),
      });
      const side = fc.array(segment, { minLength: 1, maxLength: 6 });
      const pairs = await fc.sample(fc.tuple(side, side), { numRuns: 25, seed: 1411 });
      {
        const variants: Array<[string, string]> = [];
        for (const [index, [before, after]] of pairs.entries()) {
          const body = (segments: typeof before): string =>
            paragraph(...segments.map(({ text, format }, index) => run(`${index > 0 ? ' ' : ''}${text}`, format)));
          const pair = await compareGrouped(
            await buildDocxFromBodyXml(body(before)),
            await buildDocxFromBodyXml(body(after)),
          );
          expect(extractTextWithParagraphs(pair.accepted)).toBe(extractTextWithParagraphs(pair.revisedXml));
          expect(extractTextWithParagraphs(pair.rejected)).toBe(extractTextWithParagraphs(pair.originalXml));
          for (const property of ['b', 'i', 'highlight'] as const) {
            expect(formattedRunTexts(pair.accepted, property).join('')).toBe(formattedRunTexts(pair.revisedXml, property).join(''));
            expect(formattedRunTexts(pair.rejected, property).join('')).toBe(formattedRunTexts(pair.originalXml, property).join(''));
          }
          variants.push([`tracked-${index}`, pair.tracked], [`accepted-${index}`, pair.accepted], [`rejected-${index}`, pair.rejected]);
        }
        expectSchemaValid(variants);
      }
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  test(
    'treats a rendered page-break cache marker as part of the text it sits in',
    async () => {
      const originalDocx = await buildDocxFromBodyXml(paragraph(run(ISSUE_ORIGINAL)));
      const revisedDocx = await buildDocxFromBodyXml(paragraph(
          ISSUE_REVISED_RUNS[0]!,
          `<w:r>${HIGHLIGHT}<w:lastRenderedPageBreak/><w:t>[NAME OF GENERAL PARTNER]</w:t></w:r>`,
          ISSUE_REVISED_RUNS[2]!,
        ));
      const readable = await compareGrouped(originalDocx, revisedDocx);

      {
        const markers = Array.from(parseXml(readable.tracked).getElementsByTagNameNS(W_NS, 'lastRenderedPageBreak'));
        expect(markers).toHaveLength(1);
        const wrapper = markers[0]!.parentNode!.parentNode as Element;
        expect(wrapper.localName).toBe('ins');
        expect(wrapper.textContent).toContain('Gamma Fund LP, a Delaware limited partnership, [NAME OF GENERAL PARTNER], a Delaware');
      }
      {
        const names = childLocalNames(bodyParagraphs(readable.tracked)[0]!);
        for (let index = 1; index < names.length; index++) {
          if (['ins', 'del'].includes(names[index]!)) expect(names[index]).not.toBe(names[index - 1]);
        }
      }
      expectExactProjections(readable);
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  test(
    'gives the readable-semantic redline when no grouping is requested and rejects unknown values',
    async () => {
      const originalDocx = await buildDocxFromBodyXml(paragraph(run(ISSUE_ORIGINAL)));
      const revisedDocx = await buildDocxFromBodyXml(paragraph(...ISSUE_REVISED_RUNS));
      const defaulted = await documentXml((await compareDocuments(originalDocx, revisedDocx, { date: DATE })).document);
      const readable = await compareGrouped(originalDocx, revisedDocx, 'readable-semantic');

      expect(defaulted).toBe(readable.tracked);
      await expect(compareDocuments(originalDocx, revisedDocx, {
        revisionGrouping: 'readable-whitespace' as CompareRevisionGrouping,
      })).rejects.toThrow(TypeError);
    },
  );
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  test(
    'groups a rewritten footnote like the body when no grouping is requested (#1526)',
    async () => {
      const footnoteDocx = (footnoteText: string) => buildSyntheticDocx({
        paragraphs: ['Body text.'],
        footnoteOnParagraph: 0,
        footnoteText,
      });
      const originalDocx = await footnoteDocx(ISSUE_ORIGINAL);
      const revisedDocx = await footnoteDocx('This Agreement is made by Gamma Fund LP, a Delaware limited partnership, [NAME OF GENERAL PARTNER], a Delaware limited liability company, and Alpha Holdings LLC, a Delaware limited liability company located at 1 Main Street.');
      const footnotesOf = async (revisionGrouping?: CompareRevisionGrouping) => {
        const result = await compareDocuments(originalDocx, revisedDocx, {
          date: DATE,
          ...(revisionGrouping ? { revisionGrouping } : {}),
        });
        const xml = await (await DocxArchive.load(result.document)).getFile('word/footnotes.xml');
        if (!xml) throw new Error('comparison emitted no footnotes part');
        return xml;
      };
      const defaulted = await footnotesOf();
      const readable = await footnotesOf('readable-semantic');
      const minimal = await footnotesOf('token-minimal');

      expect(defaulted).toBe(readable);
      expect(wrapperCount(readable)).toBeLessThan(wrapperCount(minimal));
      expect(extractTextWithParagraphs(acceptAllChanges(readable)))
        .toBe(extractTextWithParagraphs(acceptAllChanges(minimal)));
      expect(extractTextWithParagraphs(rejectAllChanges(readable)))
        .toBe(extractTextWithParagraphs(rejectAllChanges(minimal)));
    },
  );
});

/**
 * Characterisation of the wrapper the grouping creates when a cluster has no
 * comparison wrapper of one kind to reuse: element name, attribute order and
 * values, and where the `w` declaration falls in a part with another prefix.
 * Pinned before its construction moved to docx-core's emitter.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1911
 */
describe('readable semantic grouping: created wrappers (#1911)', () => {
  const CREATED = 'w:id="40" w:author="Comparator" w:date="2026-11-10T00:00:00Z" data-cmp="1"';
  const group = (prefix: string, kind: 'ins' | 'del'): string => {
    const text = kind === 'ins' ? 't' : 'delText';
    const wrapper = (id: number, value: string): string =>
      `<${prefix}:${kind} ${prefix}:id="${id}" ${prefix}:author="A" ${prefix}:date="D" data-cmp="1">` +
      `<${prefix}:r><${prefix}:${text}>${value}</${prefix}:${text}></${prefix}:r></${prefix}:${kind}>`;
    const document = parseXml(
      `<${prefix}:p xmlns:${prefix}="${W_NS}">${wrapper(1, 'one')}` +
      `<${prefix}:r><${prefix}:t xml:space="preserve"> </${prefix}:t></${prefix}:r>${wrapper(2, 'two')}</${prefix}:p>`,
    );
    let next = 40;
    const context = createRevisionContext({ author: 'Comparator', date: '2026-11-10T00:00:00Z' });
    expect(groupReadableSemanticRevisions(document.documentElement as never, {
      allocateRevision: () => ({ id: next++, context }),
      comparisonRevisionAttribute: 'data-cmp',
      operationProvenanceAttribute: 'data-op',
    })).toBe(1);
    return new XMLSerializer().serializeToString(document);
  };

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  test('creates the deletion an insert-equal-insert cluster lacks', () => {
    expect(group('w', 'ins')).toBe(
      `<w:p xmlns:w="${W_NS}"><w:del ${CREATED}><w:r><w:delText xml:space="preserve"> </w:delText></w:r></w:del>` +
      '<w:ins w:id="1" w:author="A" w:date="D" data-cmp="1"><w:r><w:t xml:space="preserve">one two</w:t></w:r></w:ins></w:p>',
    );
    expect(group('x', 'ins')).toBe(
      `<x:p xmlns:x="${W_NS}"><w:del xmlns:w="${W_NS}" ${CREATED}><x:r><w:delText xml:space="preserve"> </w:delText></x:r></w:del>` +
      '<x:ins x:id="1" x:author="A" x:date="D" data-cmp="1"><x:r><x:t xml:space="preserve">one two</x:t></x:r></x:ins></x:p>',
    );
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  test('creates the insertion a delete-equal-delete cluster lacks', () => {
    expect(group('w', 'del')).toBe(
      `<w:p xmlns:w="${W_NS}"><w:del w:id="1" w:author="A" w:date="D" data-cmp="1"><w:r><w:delText xml:space="preserve">one two</w:delText></w:r></w:del>` +
      `<w:ins ${CREATED}><w:r><w:t xml:space="preserve"> </w:t></w:r></w:ins></w:p>`,
    );
    expect(group('x', 'del')).toBe(
      `<x:p xmlns:x="${W_NS}"><x:del x:id="1" x:author="A" x:date="D" data-cmp="1"><x:r><x:delText xml:space="preserve">one two</x:delText></x:r></x:del>` +
      `<w:ins xmlns:w="${W_NS}" ${CREATED}><x:r><x:t xml:space="preserve"> </x:t></x:r></w:ins></x:p>`,
    );
  });
});

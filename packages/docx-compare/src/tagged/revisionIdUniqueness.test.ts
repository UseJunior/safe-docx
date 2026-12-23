/**
 * Every revision in a compared document has its own identifier, across the
 * main story, headers, footers and notes together (#1466).
 *
 * A partial edit of a run splits the run into fragments, and each fragment
 * repeats the run's properties, including a pending `w:rPrChange` the
 * original carries. The run kept from the revised document carries the same
 * pending record, and a header or footer compared on its own can hold a
 * pending identifier the main story also holds from the other document. Each
 * copy is still its own revision record.
 *
 * Each case checks identifier uniqueness over every story part, the
 * emitted-document schema gate, Accept All against the revised document and
 * Reject All against the original with docx-compare's applier and docx-core's
 * `acceptChanges`/`rejectChanges`, and that resolving only the comparison's
 * revisions (selected by identifier) gives back each input with its pending
 * records.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
 * @see https://github.com/UseJunior/safe-docx/issues/1466
 */

import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { describe, expect, test } from 'vitest';
import { DocxArchive, OOXML, parseXml, serializeXml } from '@usejunior/docx-core';
import { acceptChanges, rejectChanges } from '@usejunior/docx-core/testing';
import { compareDocuments } from '../index.js';
import { buildDocxFromBodyXml } from '../testing/ooxml-fixtures.js';
import {
  duplicateRevisionIdsInPackage,
  duplicateRevisionIdsInXml,
  revisionIdOccurrences,
} from '../testing/revisionIdUniqueness.js';
import { compareDocumentsAtomizer } from './pipeline.js';
import { renumberDuplicateRevisionIds, renumberDuplicateRevisionIdsAcrossParts } from './revisionMarkup.js';
import { acceptAllChanges, rejectAllChanges } from './trackChangesAcceptorAst.js';


const W_NS = OOXML.W_NS;
const R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const COMPARE_OPTIONS = { author: 'Comparison', date: new Date('2026-11-14T00:00:00.000Z') };
const LOAD_SENSITIVE_TIMEOUT_MS = 30_000;
const schemaScript = fileURLToPath(
  new URL('../../../../scripts/check_emitted_document_schema.mjs', import.meta.url),
);

const prior = (id: number | string): string =>
  `<w:rPrChange w:id="${id}" w:author="Prior" w:date="2026-11-01T00:00:00Z"><w:rPr><w:i/></w:rPr></w:rPrChange>`;
const run = (text: string, rPr = ''): string => `<w:r>${rPr}<w:t xml:space="preserve">${text}</w:t></w:r>`;
const paragraph = (content: string): string => `<w:p>${content}</w:p>`;
const pendingRun = (text: string, id: number | string = 71, live = '<w:b/>'): string => run(text, `<w:rPr>${live}${prior(id)}</w:rPr>`);

const isW = (node: Node | null | undefined, name: string): boolean =>
  !!node && node.nodeType === 1 && (node as Element).namespaceURI === W_NS && (node as Element).localName === name;
const childrenOf = (element: Element): Element[] =>
  Array.from(element.childNodes).filter((child): child is Element => child.nodeType === 1);

/** A property element with its pending records (author and snapshot; never IDs or dates). */
function describeElement(element: Element, withRecords: boolean): string {
  const attributes = Array.from(element.attributes)
    .filter((attribute) => !['id', 'date', 'space'].includes(attribute.localName ?? '') &&
      !(attribute.localName ?? '').startsWith('rsid'))
    .map((attribute) => `${attribute.localName}=${attribute.value}`).sort().join(',');
  const children = childrenOf(element)
    .filter((child) => withRecords || child.localName !== 'rPrChange')
    .map((child) => describeElement(child, withRecords)).join('');
  return `${element.localName}[${attributes}](${children})`;
}

/**
 * Each paragraph of a story part as segments of equal run properties, so a
 * different run split reads the same.
 */
function storyView(xml: string, withRecords = false): string[] {
  const root = parseXml(xml).documentElement;
  return Array.from(root.getElementsByTagNameNS(W_NS, 'p')).map((p) => {
    const segments: Array<[string, string]> = [];
    for (const r of Array.from(p.getElementsByTagNameNS(W_NS, 'r'))) {
      const rPr = childrenOf(r).find((child) => isW(child, 'rPr'));
      const signature = rPr ? childrenOf(rPr)
        .filter((child) => withRecords || child.localName !== 'rPrChange')
        .map((child) => describeElement(child, withRecords)).join('') : '';
      const content = childrenOf(r)
        .filter((child) => isW(child, 't') || isW(child, 'delText'))
        .map((child) => child.textContent ?? '').join('');
      if (!content) continue;
      const last = segments[segments.length - 1];
      if (last && last[0] === signature) last[1] += content;
      else segments.push([signature, content]);
    }
    return segments.map(([rPr, content]) => `<${rPr}>${content}`).join('|');
  }).filter((line) => line !== '');
}

type Applier = 'ast' | 'core';
function project(xml: string, projection: 'accept' | 'reject', applier: Applier): string {
  if (applier === 'ast') return projection === 'accept' ? acceptAllChanges(xml) : rejectAllChanges(xml);
  const document = parseXml(xml);
  if (projection === 'accept') acceptChanges(document);
  else rejectChanges(document);
  return serializeXml(document);
}

/**
 * Resolve only the comparison's revisions with docx-core's selective
 * applier, selected by identifier: unique identifiers make each selection
 * name exactly one revision.
 */
function projectComparisonLayerById(xml: string, projection: 'accept' | 'reject'): string {
  const ids = new Set(Array.from(parseXml(xml).getElementsByTagNameNS(W_NS, '*'))
    .filter((element) => element.getAttributeNS(W_NS, 'author') === COMPARE_OPTIONS.author)
    .map((element) => element.getAttributeNS(W_NS, 'id')));
  const document = parseXml(xml);
  const filter = (element: Element): boolean => ids.has(element.getAttributeNS(W_NS, 'id'));
  if (projection === 'accept') acceptChanges(document, { filter });
  else rejectChanges(document, { filter });
  return serializeXml(document);
}

async function assertSchema(buffer: Buffer): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), 'sdx-1466-'));
  try {
    const path = join(directory, 'compared.docx');
    await writeFile(path, buffer);
    const check = spawnSync(process.execPath, [schemaScript, path], { encoding: 'utf8' });
    expect(check.status, check.stdout + check.stderr).toBe(0);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

/** A one-section document whose default footer holds `footerXml` paragraphs. */
async function buildWithFooter(
  bodyXml: string,
  footerXml: string,
  footerPart = 'footer1.xml',
  relationshipPrefix = '',
): Promise<Buffer> {
  const pr = relationshipPrefix ? `${relationshipPrefix}:` : '';
  const prefixDeclaration = relationshipPrefix ? `:${relationshipPrefix}` : '';
  const base = await buildDocxFromBodyXml(bodyXml, [], { namespaces: { r: R_NS } });
  const archive = await DocxArchive.load(base);
  archive.setDocumentXml((await archive.getDocumentXml()).replace(
    '<w:sectPr/>',
    '<w:sectPr><w:footerReference w:type="default" r:id="rIdFooter"/></w:sectPr>',
  ));
  archive.setFile(
    'word/_rels/document.xml.rels',
    `<${pr}Relationships xmlns${prefixDeclaration}="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<${pr}Relationship Id="rIdFooter" Type="${R_NS}/footer" Target="${footerPart}"/></${pr}Relationships>`,
  );
  archive.setFile(`word/${footerPart}`, `<?xml version="1.0"?><w:ftr xmlns:w="${W_NS}">${footerXml}</w:ftr>`);
  return archive.save();
}

interface Case {
  name: string;
  original: () => Promise<Buffer>;
  revised: () => Promise<Buffer>;
  footerPart?: string;
}

const cases: readonly Case[] = [
  {
    name: 'one word in the middle of a run with a pending record is replaced',
    original: () => buildDocxFromBodyXml(paragraph(pendingRun('The quick brown fox jumps'))),
    revised: () => buildDocxFromBodyXml(paragraph(pendingRun('The quick red fox jumps'))),
  },
  {
    name: 'two separate words of a run with a pending record are replaced',
    original: () => buildDocxFromBodyXml(paragraph(pendingRun('Alpha beta gamma delta epsilon', 71, ''))),
    revised: () => buildDocxFromBodyXml(paragraph(pendingRun('Alpha BETA gamma DELTA epsilon', 71, ''))),
  },
  {
    name: 'a footer run with a pending record is partly edited beside an ordinary body edit',
    original: () => buildWithFooter(paragraph(run('Body one')), paragraph(pendingRun('Footer quick brown fox'))),
    revised: () => buildWithFooter(paragraph(run('Body two')), paragraph(pendingRun('Footer quick red fox'))),
  },
  {
    name: 'the body and the footer each split a run with its own pending record',
    original: () => buildWithFooter(paragraph(pendingRun('Body quick brown')), paragraph(pendingRun('Footer quick brown fox', 72))),
    revised: () => buildWithFooter(paragraph(pendingRun('Body quick red')), paragraph(pendingRun('Footer quick red fox', 72))),
  },
  {
    name: 'the revised body and the deleted original footer text hold the same pending identifier',
    original: () => buildWithFooter(paragraph(run('Body keep')), paragraph(pendingRun('Footer old words'))),
    revised: () => buildWithFooter(paragraph(run('Body keep')) + paragraph(pendingRun('New text')), paragraph(run('Footer new'))),
  },
  {
    name: 'the same collision sits in a footer part with an unconventional file name',
    original: () => buildWithFooter(paragraph(run('Body keep')), paragraph(pendingRun('Footer old words')), 'footer-custom.xml'),
    revised: () => buildWithFooter(paragraph(run('Body keep')) + paragraph(pendingRun('New text')), paragraph(run('Footer new')), 'footer-custom.xml'),
    footerPart: 'word/footer-custom.xml',
  },
  {
    name: 'the unconventionally named footer is linked through a namespace-prefixed relationship',
    original: () => buildWithFooter(paragraph(run('Body keep')), paragraph(pendingRun('Footer old words')), 'footer-custom.xml', 'pr'),
    revised: () => buildWithFooter(paragraph(run('Body keep')) + paragraph(pendingRun('New text')), paragraph(run('Footer new')), 'footer-custom.xml', 'pr'),
    footerPart: 'word/footer-custom.xml',
  },
];

async function partXml(buffer: Buffer, part: string): Promise<string | null> {
  return (await DocxArchive.load(buffer)).getFile(part);
}

describe('revision identifiers stay unique when the comparison splits or combines pending revisions (#1466)', { timeout: LOAD_SENSITIVE_TIMEOUT_MS }, () => {
  for (const item of cases) {
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
    test(`gives every revision its own identifier when ${item.name}`, async () => {
      const [original, revised] = await (async () => {
        const inputs = [await item.original(), await item.revised()] as const;
        for (const input of inputs) expect(await duplicateRevisionIdsInPackage(input)).toEqual([]);
        return inputs;
      })();
      const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);
      const storyParts = ['word/document.xml', item.footerPart ?? 'word/footer1.xml'];

      {
        expect(result.unrepresentedChanges).toBeUndefined();
        expect(await duplicateRevisionIdsInPackage(result.document)).toEqual([]);
        const all: string[] = [];
        for (const part of storyParts) {
          const xml = await partXml(result.document, part);
          if (xml !== null) all.push(...revisionIdOccurrences(xml, part).map(({ id }) => id));
        }
        expect(new Set(all).size, 'no identifier is shared between the main story and the footer').toBe(all.length);
        await assertSchema(result.document);
      }

      {
        for (const part of storyParts) {
          const comparedXml = await partXml(result.document, part);
          if (comparedXml === null) continue;
          const originalXml = (await partXml(original, part))!;
          const revisedXml = (await partXml(revised, part))!;
          for (const applier of ['ast', 'core'] as const) {
            expect(storyView(project(comparedXml, 'accept', applier)), `${part} ${applier}`)
              .toEqual(storyView(project(revisedXml, 'accept', applier)));
            expect(storyView(project(comparedXml, 'reject', applier)), `${part} ${applier}`)
              .toEqual(storyView(project(originalXml, 'reject', applier)));
          }
        }
      }

      {
        for (const part of storyParts) {
          const comparedXml = await partXml(result.document, part);
          if (comparedXml === null) continue;
          expect(storyView(projectComparisonLayerById(comparedXml, 'reject'), true), part)
            .toEqual(storyView((await partXml(original, part))!, true));
          expect(storyView(projectComparisonLayerById(comparedXml, 'accept'), true), part)
            .toEqual(storyView((await partXml(revised, part))!, true));
        }
      }
    });
  }

  for (const [shape, container] of [
    ['content control', `<w:sdt><w:sdtPr/><w:sdtContent>${paragraph(run('Inside the control'))}</w:sdtContent></w:sdt>`],
    ['custom XML element', `<w:customXml w:element="sample">${paragraph(run('Inside the element'))}</w:customXml>`],
  ] as const) {
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.4
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.5
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.6
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.7
    test(`gives the custom XML range around a whole inserted or deleted ${shape} one integer identifier of its own`, async () => {
      // A kept paragraph with a pending record puts an input identifier in the document too.
      const plain = await buildDocxFromBodyXml(paragraph(pendingRun('Kept text')) + paragraph(run('After')));
      const withContainer = await buildDocxFromBodyXml(paragraph(pendingRun('Kept text')) + container + paragraph(run('After')));
      for (const [kind, original, revised] of [['Ins', plain, withContainer], ['Del', withContainer, plain]] as const) {
        const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);
        expect(await duplicateRevisionIdsInPackage(result.document)).toEqual([]);
        const xml = (await partXml(result.document, 'word/document.xml'))!;
        const document = parseXml(xml);
        const starts = Array.from(document.getElementsByTagNameNS(W_NS, `customXml${kind}RangeStart`));
        const ends = Array.from(document.getElementsByTagNameNS(W_NS, `customXml${kind}RangeEnd`));
        expect(starts, `${kind} range starts`).toHaveLength(1);
        expect(ends, `${kind} range ends`).toHaveLength(1);
        const id = starts[0]!.getAttributeNS(W_NS, 'id');
        // ST_DecimalNumber: an integer, written as the comparison allocated it.
        expect(Number.isSafeInteger(Number(id)) && Number(id) >= 0 && String(Number(id)) === id,
          `customXml${kind}RangeStart w:id "${id}" is a non-negative integer`).toBe(true);
        expect(ends[0]!.getAttributeNS(W_NS, 'id'), 'the range end repeats the start identifier').toBe(id);
        const others = revisionIdOccurrences(xml)
          .filter((occurrence) => occurrence.name !== `customXml${kind}RangeStart`);
        expect(others.length, 'the comparison wrote other revisions').toBeGreaterThan(0);
        expect(others.map((occurrence) => occurrence.id), 'no other revision shares the range identifier')
          .not.toContain(id);
      }
    });
  }

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
  test('renumbers a repeated revision and the range end that closes it, keeping the first copy', async () => {
    const xml = await (`<w:body xmlns:w="${W_NS}">` +
      paragraph(pendingRun('one') + pendingRun('two')) +
      paragraph('<w:moveFromRangeStart w:id="5" w:name="m"/><w:moveFrom w:id="6">' + run('moved') + '</w:moveFrom><w:moveFromRangeEnd w:id="5"/>') +
      paragraph('<w:moveToRangeStart w:id="5" w:name="m"/><w:moveTo w:id="7">' + run('moved') + '</w:moveTo><w:moveToRangeEnd w:id="5"/>') +
      '</w:body>');
    const renumbered = await (() => {
      const document = parseXml(xml);
      let next = 100;
      const count = renumberDuplicateRevisionIds(document.documentElement, () => next++);
      return { count, xml: serializeXml(document) };
    })();
    {
      expect(duplicateRevisionIdsInXml(xml)).not.toEqual([]);
      expect(renumbered.count).toBe(2);
      expect(duplicateRevisionIdsInXml(renumbered.xml)).toEqual([]);
      expect(revisionIdOccurrences(renumbered.xml).map(({ name, id }) => `${name}#${id}`)).toEqual([
        'rPrChange#71', 'rPrChange#100', 'moveFromRangeStart#5', 'moveFrom#6', 'moveToRangeStart#101', 'moveTo#7',
      ]);
      const document = parseXml(renumbered.xml);
      expect(document.getElementsByTagNameNS(W_NS, 'moveFromRangeEnd')[0]!.getAttributeNS(W_NS, 'id')).toBe('5');
      expect(document.getElementsByTagNameNS(W_NS, 'moveToRangeEnd')[0]!.getAttributeNS(W_NS, 'id')).toBe('101');
    }
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
  test('pairs a range end with its start by decimal value when renumbering', async () => {
    const xml = await (`<w:body xmlns:w="${W_NS}">` +
      paragraph('<w:moveFromRangeStart w:id="5" w:name="m"/><w:moveFrom w:id="6">' + run('moved') + '</w:moveFrom><w:moveFromRangeEnd w:id="5"/>') +
      paragraph('<w:moveToRangeStart w:id="05" w:name="m"/><w:moveTo w:id="7">' + run('moved') + '</w:moveTo><w:moveToRangeEnd w:id="5"/>') +
      '</w:body>');
    const renumbered = await (() => {
      const document = parseXml(xml);
      let next = 100;
      renumberDuplicateRevisionIds(document.documentElement, () => next++);
      return parseXml(serializeXml(document));
    })();
    expect(renumbered.getElementsByTagNameNS(W_NS, 'moveToRangeStart')[0]!.getAttributeNS(W_NS, 'id')).toBe('100');
    expect(renumbered.getElementsByTagNameNS(W_NS, 'moveToRangeEnd')[0]!.getAttributeNS(W_NS, 'id')).toBe('100');
    expect(renumbered.getElementsByTagNameNS(W_NS, 'moveFromRangeEnd')[0]!.getAttributeNS(W_NS, 'id')).toBe('5');
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
  test('keeps the comparison revision identifier against a copy in another part', async () => {
    const input = await buildWithFooter(
        paragraph(pendingRun('Body text')),
        paragraph(`<w:ins w:id="71" w:author="${COMPARE_OPTIONS.author}" w:date="2026-11-14T00:00:00Z">${run('Footer')}</w:ins>`),
        'footer-custom.xml',
      );
    const output = await renumberDuplicateRevisionIdsAcrossParts(input, (element) => element.getAttributeNS(W_NS, 'author') === COMPARE_OPTIONS.author);
    {
      expect(await duplicateRevisionIdsInPackage(input)).not.toEqual([]);
      expect(await duplicateRevisionIdsInPackage(output)).toEqual([]);
      expect(revisionIdOccurrences((await partXml(output, 'word/footer-custom.xml'))!)
        .map(({ name, id }) => `${name}#${id}`)).toEqual(['ins#71']);
      expect(revisionIdOccurrences((await partXml(output, 'word/document.xml'))!)
        .map(({ name, id }) => `${name}#${id}`)).not.toContain('rPrChange#71');
    }
  });

  // The comparison hands each identifier it picked to docx-core's builders as
  // one the caller holds; a builder that allocated it again would refuse an
  // identifier at or past 2^53, which the comparison picks above an input
  // revision at 2^53 - 1.
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  test('publishes a comparison when an input revision holds the identifier 2^53 - 1', async () => {
    const priorInsertion = paragraph(
      `<w:ins w:id="${Number.MAX_SAFE_INTEGER}" w:author="Prior" w:date="2026-11-01T00:00:00Z">${run('Prior insertion')}</w:ins>`,
    );
    const original = await buildDocxFromBodyXml(priorInsertion + paragraph(run('Second paragraph stays.')));
    const revised = await buildDocxFromBodyXml(
      priorInsertion + paragraph(run('Second paragraph stays, changed.')) + paragraph(run('A new paragraph.')),
    );
    const result = await compareDocuments(original, revised, COMPARE_OPTIONS);
    const ids = revisionIdOccurrences((await partXml(result.document, 'word/document.xml'))!).map(({ id }) => id);
    expect(ids).toContain(String(Number.MAX_SAFE_INTEGER));
    expect(ids.length, 'the comparison wrote revisions of its own').toBeGreaterThan(1);
    expect(await duplicateRevisionIdsInPackage(result.document)).toEqual([]);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
  test('still renumbers when another revision holds an identifier past 2^53', async () => {
    const huge = '9007199254740993';
    const input = await buildWithFooter(
        paragraph(pendingRun('Body text')) + paragraph(pendingRun('Large identifier', huge)),
        paragraph(`<w:ins w:id="71" w:author="${COMPARE_OPTIONS.author}" w:date="2026-11-14T00:00:00Z">${run('Footer')}</w:ins>`),
        'footer-custom.xml',
      );
    const output = await renumberDuplicateRevisionIdsAcrossParts(input, (element) => element.getAttributeNS(W_NS, 'author') === COMPARE_OPTIONS.author);
    {
      expect(await duplicateRevisionIdsInPackage(output)).toEqual([]);
      const body = revisionIdOccurrences((await partXml(output, 'word/document.xml'))!).map(({ id }) => id);
      expect(body).toContain(huge);
      expect(body).not.toContain('71');
      // The fresh identifier is an ordinary one, above the largest exact identifier (71).
      expect(body.filter((id) => id !== huge).every((id) => Number(id) > 71 && Number.isSafeInteger(Number(id)))).toBe(true);
    }
  });
});

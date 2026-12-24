/**
 * A side-only bookmark or comment range inside a changed span must not stop
 * word-level refinement: the unchanged text after the boundary stays live
 * text, exactly as it does when the boundary is absent.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.4.4
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.6.2
 * @see https://github.com/UseJunior/safe-docx/issues/1022
 */

import { DocxArchive, parseXml } from '@usejunior/docx-core';
import { describe, expect, test } from 'vitest';
import { buildDocxFromBodyXml } from '../testing/ooxml-fixtures.js';
import { compareDocumentsAtomizer } from './pipeline.js';
import { acceptAllChanges, rejectAllChanges } from './trackChangesAcceptorAst.js';


const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const DATE = new Date('2026-07-28T12:00:00Z');

interface Boundary { start: string; end: string; after?: string }

const BOUNDARIES: Record<string, Boundary> = {
  none: { start: '', end: '' },
  bookmark: {
    start: '<w:bookmarkStart w:id="7" w:name="Clause"/>',
    end: '<w:bookmarkEnd w:id="7"/>',
  },
  'comment range': {
    start: '<w:commentRangeStart w:id="3"/>',
    end: '<w:commentRangeEnd w:id="3"/>',
  },
  'comment range with reference mark': {
    start: '<w:commentRangeStart w:id="3"/>',
    end: '<w:commentRangeEnd w:id="3"/>',
    after: '<w:r><w:commentReference w:id="3"/></w:r>',
  },
};

function bracketed(boundary: Boundary, prefix: string, middle: string, suffix: string): string {
  return '<w:p>' +
    `<w:r><w:t xml:space="preserve">${prefix}</w:t></w:r>` +
    boundary.start +
    `<w:r><w:t xml:space="preserve">${middle}</w:t></w:r>` +
    boundary.end + (boundary.after ?? '') +
    `<w:r><w:t xml:space="preserve">${suffix}</w:t></w:r>` +
    '</w:p>';
}

const plain = (text: string): string => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;

async function compare(
  originalBody: string,
  revisedBody: string,
  revisionGrouping?: 'readable-whitespace',
): Promise<string> {
  const result = await compareDocumentsAtomizer(
    await buildDocxFromBodyXml(originalBody),
    await buildDocxFromBodyXml(revisedBody),
    { date: DATE, ...(revisionGrouping ? { revisionGrouping } : {}) },
  );
  expect(result.engine).toBe('tagged-tree');
  return (await DocxArchive.load(result.document)).getDocumentXml();
}

function body(xml: string): Element {
  return parseXml(xml).getElementsByTagNameNS(W_NS, 'body')[0]!;
}

/** Text of each revision wrapper, e.g. `del:beta gamma`, in document order. */
function textRevisions(xml: string): string[] {
  return Array.from(body(xml).getElementsByTagName('*'))
    .filter((element) => element.namespaceURI === W_NS && ['ins', 'del'].includes(element.localName))
    .map((wrapper) => `${wrapper.localName}:${wrapper.textContent ?? ''}`)
    .filter((entry) => !entry.endsWith(':'));
}

/**
 * Projection signature: paragraph text with range boundaries inlined. A
 * bookmark end is labelled with the name of the start sharing its id, so the
 * signature checks pairing without depending on serializer renumbering.
 */
function projection(xml: string): string {
  const out: string[] = [];
  const nameById = new Map(Array.from(body(xml).getElementsByTagNameNS(W_NS, 'bookmarkStart'))
    .map((start) => [start.getAttributeNS(W_NS, 'id'), start.getAttributeNS(W_NS, 'name')]));
  const visit = (node: Node): void => {
    for (const child of Array.from(node.childNodes)) {
      if (child.nodeType !== 1) continue;
      const element = child as Element;
      const name = element.localName;
      if (name === 't') out.push(element.textContent ?? '');
      else if (name === 'p' && out.length > 0) { out.push('¶'); visit(element); }
      else if (name === 'bookmarkStart') out.push(`[${element.getAttributeNS(W_NS, 'name')}:`);
      else if (name === 'bookmarkEnd') out.push(`:${nameById.get(element.getAttributeNS(W_NS, 'id')) ?? '?'}]`);
      else if (name === 'commentRangeStart') out.push('[C');
      else if (name === 'commentRangeEnd') out.push('C]');
      else if (name === 'commentReference') out.push('(ref)');
      else visit(element);
    }
  };
  visit(body(xml));
  return out.join('');
}

describe('range boundaries inside a refined run gap (#1022)', () => {
  const kinds = Object.keys(BOUNDARIES).filter((kind) => kind !== 'none');

  for (const kind of kinds) {
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.4.4
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.6.2
    test(`deleted span with a ${kind} keeps the unchanged suffix live`, async () => {
      const boundary = BOUNDARIES[kind]!;
      const originalBody = await bracketed(boundary, 'alpha ', 'beta gamma', ' omega');
      const revisedBody = plain('alpha new omega');

      const [xml, baseline] = await ([
        await compare(originalBody, revisedBody),
        await compare(bracketed(BOUNDARIES.none!, 'alpha ', 'beta gamma', ' omega'), revisedBody),
      ]);

      expect(textRevisions(baseline)).toEqual(['del:beta gamma', 'ins:new']);
      expect(textRevisions(xml)).toEqual(textRevisions(baseline));

      {
        for (const entry of textRevisions(xml)) expect(entry).not.toContain('omega');
      }

      {
        expect(projection(rejectAllChanges(xml))).toBe(projection(`<w:document xmlns:w="${W_NS}"><w:body>${originalBody}</w:body></w:document>`));
        expect(projection(acceptAllChanges(xml))).toBe('alpha new omega');
      }
    });
  }

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.4.4
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.6.2
  test('an inserted bookmark around inserted words keeps the unchanged suffix live', async () => {
    const originalBody = await plain('alpha beta gamma omega');
    const revisedBody = bracketed(BOUNDARIES.bookmark!, 'alpha ', 'new', ' omega');
    const xml = await compare(originalBody, revisedBody);

    expect(textRevisions(xml)).toEqual(['del:beta gamma', 'ins:new']);
    expect(projection(acceptAllChanges(xml))).toBe('alpha [Clause:new:Clause] omega');
    expect(projection(rejectAllChanges(xml))).toBe('alpha beta gamma omega');
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.4.4
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.6.2
  test('a bookmark whose span keeps a common word stays between the same characters', async () => {
    const originalBody = await bracketed(BOUNDARIES.bookmark!, 'alpha ', 'beta gamma', ' omega');
    const xml = await compare(originalBody, plain('alpha beta delta omega'));

    expect(textRevisions(xml)).toEqual(['del:gamma', 'ins:delta']);
    expect(projection(rejectAllChanges(xml))).toBe('alpha [Clause:beta gamma:Clause] omega');
    expect(projection(acceptAllChanges(xml))).toBe('alpha beta delta omega');
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.4.4
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.6.2
  test('a bookmark boundary inside a word falls back without corrupting projections', async () => {
    const originalBody = await bracketed(BOUNDARIES.bookmark!, 'alpha be', 'ta gamma', ' omega');
    const xml = await compare(originalBody, plain('alpha new omega'));

    expect(projection(rejectAllChanges(xml))).toBe('alpha be[Clause:ta gamma:Clause] omega');
    expect(projection(acceptAllChanges(xml))).toBe('alpha new omega');
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.4.4
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.6.2
  test('nested deleted bookmarks keep their order and pairing', async () => {
    const originalBody = await ('<w:p>' +
      '<w:r><w:t xml:space="preserve">alpha </w:t></w:r><w:bookmarkStart w:id="1" w:name="Outer"/>' +
      '<w:r><w:t xml:space="preserve">beta </w:t></w:r><w:bookmarkStart w:id="2" w:name="Inner"/>' +
      '<w:r><w:t>gamma</w:t></w:r><w:bookmarkEnd w:id="2"/>' +
      '<w:r><w:t xml:space="preserve"> delta</w:t></w:r><w:bookmarkEnd w:id="1"/>' +
      '<w:r><w:t xml:space="preserve"> omega</w:t></w:r></w:p>');
    const xml = await compare(originalBody, plain('alpha new omega'));

    expect(textRevisions(xml).join('|')).not.toContain('omega');
    expect(textRevisions(xml).at(-1)).toBe('ins:new');
    expect(projection(rejectAllChanges(xml)))
      .toBe('alpha [Outer:beta [Inner:gamma:Inner] delta:Outer] omega');
    expect(projection(acceptAllChanges(xml))).toBe('alpha new omega');
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.4.4
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.6.2
  test('an inserted comment range with its reference mark around a kept word', async () => {
    const revisedBody = '<w:p><w:r><w:t xml:space="preserve">alpha </w:t></w:r>' +
      '<w:commentRangeStart w:id="3"/><w:r><w:t>beta delta</w:t></w:r><w:commentRangeEnd w:id="3"/>' +
      '<w:r><w:commentReference w:id="3"/></w:r><w:r><w:t xml:space="preserve"> omega</w:t></w:r></w:p>';
    const originalBody = await plain('alpha beta gamma omega');
    const xml = await compare(originalBody, revisedBody);

    expect(textRevisions(xml)).toEqual(['del:gamma', 'ins:delta']);
    expect(projection(acceptAllChanges(xml))).toBe('alpha [Cbeta deltaC](ref) omega');
    expect(projection(rejectAllChanges(xml))).toBe('alpha beta gamma omega');
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.4.4
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.6.2
  test('readable-whitespace grouping does not fold a boundary into a text wrapper', async () => {
    const originalBody = await bracketed(BOUNDARIES.bookmark!, 'The ', 'old red', ' term.');
    const xml = await compare(originalBody, plain('The new blue term.'), 'readable-whitespace');

    {
      expect(textRevisions(xml)).toEqual(['del:old red', 'ins:new blue']);
      for (const tag of ['bookmarkStart', 'bookmarkEnd']) {
        const wrapper = body(xml).getElementsByTagNameNS(W_NS, tag)[0]!.parentNode as Element;
        expect(wrapper.localName).toBe('del');
        expect(wrapper.getElementsByTagNameNS(W_NS, 'r')).toHaveLength(0);
      }
      expect(projection(rejectAllChanges(xml))).toBe('The [Clause:old red:Clause] term.');
      expect(projection(acceptAllChanges(xml))).toBe('The new blue term.');
    }
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.4.4
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.6.2
  test('whole-paragraph deletion still hoists the bookmark outside its content wrappers', async () => {
    const deleted = bracketed(BOUNDARIES.bookmark!, 'alpha ', 'beta gamma', ' omega');
    // Not the last paragraph: that one keeps its break (pipeline-deleted-story-end.test.ts).
    const xml = await compare(plain('keep') + deleted + plain('last'), plain('keep') + plain('last'));

    const paragraph = body(xml).getElementsByTagNameNS(W_NS, 'p')[1]!;
    {
      const children = Array.from(paragraph.childNodes)
        .filter((node): node is Element => node.nodeType === 1)
        .map((element) => element.localName);
      expect(children).toEqual(['pPr', 'del', 'bookmarkStart', 'del', 'bookmarkEnd', 'del']);
    }
    expect(projection(rejectAllChanges(xml))).toBe('keep¶alpha [Clause:beta gamma:Clause] omega¶last');
    expect(projection(acceptAllChanges(xml))).toBe('keep¶last');
  });
});

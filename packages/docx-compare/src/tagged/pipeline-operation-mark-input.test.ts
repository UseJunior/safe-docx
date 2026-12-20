/**
 * When a caller gives revision attribution ranges, the comparison marks each
 * revision wrapper it generates for an attributed operation with a private
 * attribute holding the operation id. Revision grouping treats a marked
 * element as a barrier, and after the story is serialized the comparison
 * reads the marks back, reports each operation's first and last revision, and
 * removes them.
 *
 * An input element can carry an attribute of the same name. Read as the
 * comparison's own mark, a run carrying it stopped readable grouping from
 * merging two nearby changes even without attribution ranges; with ranges, an
 * input carrier on a paragraph, run or another author's revision failed the
 * comparison, and so did document text that merely contains the attribute's
 * name (#1953). Each serialization now marks operations with a name no input
 * element of that story carries, so an input's attribute is an unknown
 * attribute like any other: kept and compared. Each case below runs the pair
 * once with the attribute's real name and once with a neutral name, and
 * requires the same result after renaming it back.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
 * @see https://github.com/UseJunior/safe-docx/issues/1953
 */

import { describe, expect, test } from 'vitest';
import { DocxArchive, parseXml, serializeXml } from '@usejunior/docx-core';
import { buildDocxFromBodyXml, buildDocxWithDefaultHeaderXml } from '../testing/ooxml-fixtures.js';
import { compareDocuments } from '../index.js';
import type { RevisionAttributionRange, RevisionGroupingPolicy } from '../compare-types.js';
import { compareDocumentsAtomizer } from './pipeline.js';
import { compareWithRevisionAttribution } from '../markdoc.js';

const MARK = 'data-safe-docx-operation';
const NEUTRAL = 'data-other-operation';
const OPERATION = 'opA';
const PRIOR_DATE = '2020-01-01T00:00:00Z';
const date = new Date(Date.UTC(2026, 0, 1));
const GROUPINGS: readonly RevisionGroupingPolicy[] = ['readable-semantic', 'token-minimal'];
/** Every grouping the option accepts, for cases that run only with ranges. */
const ALL_GROUPINGS: readonly RevisionGroupingPolicy[] = ['readable-semantic', 'token-minimal', 'readable-whitespace'];
const VALUES = [OPERATION, 'another operation', ''];
const RANGES: RevisionAttributionRange[] = [{
  operationId: OPERATION, side: 'revised', startParagraphId: OPERATION, start: 0, endParagraphId: OPERATION, end: 3,
}];

const paragraph = (text: string, attr = '') => `<w:p${attr}><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
/** The attributed paragraph: its bookmark names the range's anchor; its first word changes. */
const anchored = (changed: boolean) => `<w:p><w:bookmarkStart w:id="90" w:name="${OPERATION}"/>`
  + `<w:r><w:t xml:space="preserve">${changed ? 'New' : 'Old'} text here.</w:t></w:r><w:bookmarkEnd w:id="90"/></w:p>`;
const attribute = (name: string, value: string | null) => (value === null ? '' : ` ${name}="${value}"`);

type Parts = Record<string, string>;
interface Outcome { error?: string; parts?: Parts; meta?: string; stats?: Record<string, unknown>; attributions?: unknown }
interface Extra { revisionGrouping?: RevisionGroupingPolicy; ranges?: RevisionAttributionRange[]; viaMarkdoc?: boolean }

const run = async (original: Buffer, revised: Buffer, extra: Extra = {}): Promise<Outcome> => {
  try {
    const common = { author: 'Reviewer', date, errorDetail: 'full' as const };
    const result = extra.viaMarkdoc
      ? await compareWithRevisionAttribution(original, revised, { ...common, revisionAttributionRanges: extra.ranges ?? [] })
      : extra.ranges
      ? await compareDocumentsAtomizer(original, revised, {
        ...common, revisionGrouping: extra.revisionGrouping, revisionAttributionRanges: extra.ranges,
      })
      : await compareDocuments(original, revised, {
        ...common, revisionGrouping: extra.revisionGrouping as 'readable-semantic' | 'token-minimal' | undefined,
      });
    const archive = await DocxArchive.load(result.document);
    const parts: Parts = {};
    for (const name of archive.listFiles().filter((file) => file.endsWith('.xml')).sort()) {
      parts[name] = (await archive.getFile(name))!;
    }
    const attributions = 'revisionAttributions' in result ? result.revisionAttributions ?? null : null;
    return {
      parts,
      stats: result.stats as unknown as Record<string, unknown>,
      attributions,
      meta: JSON.stringify({
        stats: result.stats,
        unrepresentedChanges: result.unrepresentedChanges ?? null,
        diagnostics: result.diagnostics ?? null,
        attributions,
      }),
    };
  } catch (error) {
    return { error: `${(error as Error).name}: ${(error as Error).message}` };
  }
};

/** Every part with attribute `from` renamed to `to`, so two runs can be compared. */
const renamed = (parts: Parts, from: string, to: string): Parts => Object.fromEntries(Object.entries(parts).map(([part, xml]) => {
  const document = parseXml(xml);
  for (const element of Array.from(document.getElementsByTagName('*'))) {
    if (!element.hasAttribute(from)) continue;
    const value = element.getAttribute(from)!;
    element.removeAttribute(from);
    element.setAttribute(to, value);
  }
  return [part, serializeXml(document)];
}));

type Build = (which: 'real' | 'neutral') => Promise<[Buffer, Buffer]>;

/** Run one pair with the mark's name and with a neutral name; require the same outcome. */
const expectLikeNeutral = async (
  build: Build,
  label: string,
  extra: Extra = {},
  names: readonly (readonly [string, string])[] = [[MARK, NEUTRAL]],
): Promise<Outcome> => {
  const marked = await run(...await build('real'), extra);
  const neutral = await run(...await build('neutral'), extra);
  expect(marked.error, label).toBe(neutral.error);
  expect(marked.meta, label).toBe(neutral.meta);
  let neutralParts = neutral.parts ?? {};
  for (const [real, other] of names) neutralParts = renamed(neutralParts, other, real);
  expect(marked.parts ?? {}, label).toEqual(neutralParts);
  return marked;
};

const sides = ['both', 'original', 'revised'] as const;
/** `make(changed, attr)` for each side the attribute is placed on. */
const sideCases = (make: (changed: boolean, attr: string) => string, value: string) =>
  sides.map((side) => ({
    side,
    build: (async (which) => [
      await buildDocxFromBodyXml(make(false, side === 'revised' ? '' : attribute(which === 'real' ? MARK : NEUTRAL, value))),
      await buildDocxFromBodyXml(make(true, side === 'original' ? '' : attribute(which === 'real' ? MARK : NEUTRAL, value))),
    ]) as Build,
  }));

/** Elements in a part carrying `name`, as [localName, value]. */
const carriers = (xml: string, name: string): Array<[string, string]> =>
  Array.from(parseXml(xml).getElementsByTagName('*'))
    .filter((element) => element.hasAttribute(name))
    .map((element) => [element.localName, element.getAttribute(name)!]);

const range = (operationId: string, side: 'original' | 'revised', start: number, end: number): RevisionAttributionRange =>
  ({ operationId, side, startParagraphId: OPERATION, start, endParagraphId: OPERATION, end });
/** A paragraph whose bookmark names the range's anchor, holding `text`. */
const anchoredText = (text: string) => `<w:p><w:bookmarkStart w:id="90" w:name="${OPERATION}"/>`
  + `<w:r><w:t xml:space="preserve">${text}</w:t></w:r><w:bookmarkEnd w:id="90"/></w:p>`;
/** Attributes in any part whose name starts with the mark's name but is not the input's own attribute. */
const foreignMarks = (parts: Parts): string[] => Object.entries(parts).flatMap(([part, xml]) =>
  Array.from(parseXml(xml).getElementsByTagName('*')).flatMap((element) => Array.from(element.attributes)
    .filter((attr) => attr.name.startsWith(MARK) && attr.name !== MARK)
    .map((attr) => `${part} ${element.localName} ${attr.name}`)));
interface Attribution { operationId: string; startRevision: { type: string; id: string }; endRevision: { type: string; id: string } }
/** For each attribution, the text of the revisions from its start to its end revision in document order. */
const attributedText = (xml: string, attributions: Attribution[]): Record<string, string> => {
  const revisions = Array.from(parseXml(xml).getElementsByTagName('*'))
    .filter((element) => ['ins', 'del', 'moveFrom', 'moveTo'].includes(element.localName));
  const at = (revision: { type: string; id: string }) =>
    revisions.findIndex((element) => element.localName === revision.type && element.getAttribute('w:id') === revision.id);
  return Object.fromEntries(attributions.map((entry) => {
    const [start, end] = [at(entry.startRevision), at(entry.endRevision)];
    expect(start, entry.operationId).toBeGreaterThanOrEqual(0);
    expect(end, entry.operationId).toBeGreaterThanOrEqual(start);
    return [entry.operationId, revisions.slice(start, end + 1).map((element) => element.textContent ?? '').join('|')];
  }));
};

/** Hosts for the attribute, beside an attributed paragraph whose first word changes. */
const HOSTS: Record<string, (changed: boolean, attr: string) => string> = {
  paragraph: (c, a) => anchored(c) + paragraph('Bystander paragraph.', a),
  run: (c, a) => anchored(c) + `<w:p><w:r${a}><w:t>Bystander run.</w:t></w:r></w:p>`,
  ins: (c, a) => anchored(c)
    + `<w:p><w:ins w:id="5" w:author="Prior" w:date="${PRIOR_DATE}"${a}><w:r><w:t>Prior insertion.</w:t></w:r></w:ins></w:p>`,
  del: (c, a) => anchored(c)
    + `<w:p><w:r><w:t xml:space="preserve">Kept </w:t></w:r><w:del w:id="6" w:author="Prior" w:date="${PRIOR_DATE}"${a}>`
    + '<w:r><w:delText>prior deletion.</w:delText></w:r></w:del></w:p>',
};

describe('input elements carrying the operation mark name (#1953)', () => {
  test('without attribution ranges, a run carrying the name does not stop readable grouping', async () => {
    const make = (c: boolean, a: string) =>
      `<w:p><w:r${a}><w:t xml:space="preserve">${c ? 'alpha ONE b TWO omega' : 'alpha one b two omega'}</w:t></w:r></w:p>`;
    for (const revisionGrouping of GROUPINGS) {
      for (const value of VALUES) {
        for (const { side, build } of sideCases(make, value)) {
          const label = `${revisionGrouping} ${JSON.stringify(value)} ${side}`;
          const outcome = await expectLikeNeutral(build, label, { revisionGrouping });
          if (revisionGrouping === 'readable-semantic') {
            expect(outcome.stats, label).toMatchObject({ insertions: 1, deletions: 1 });
          }
          if (side !== 'original') {
            const kept = carriers(outcome.parts!['word/document.xml']!, MARK);
            expect(kept.length, label).toBeGreaterThan(0);
            expect(kept.every(([, kept]) => kept === value), label).toBe(true);
          }
        }
      }
    }
  }, 60_000);

  test('without attribution ranges, the name on a paragraph, w:ins and w:del is kept and compared', async () => {
    for (const [host, make] of Object.entries(HOSTS)) {
      for (const value of VALUES) {
        for (const { side, build } of sideCases(make, value)) {
          const outcome = await expectLikeNeutral(build, `${host} ${JSON.stringify(value)} ${side}`);
          expect(outcome.error, host).toBeUndefined();
        }
      }
    }
  }, 60_000);

  test('with attribution ranges, an input carrier on a paragraph, run, w:ins or w:del is not an operation mark', async () => {
    for (const revisionGrouping of GROUPINGS) {
      for (const [host, make] of Object.entries(HOSTS)) {
        for (const value of VALUES) {
          for (const { side, build } of sideCases(make, value)) {
            const label = `${revisionGrouping} ${host} ${JSON.stringify(value)} ${side}`;
            const outcome = await expectLikeNeutral(build, label, { revisionGrouping, ranges: RANGES });
            expect(outcome.error, label).toBeUndefined();
            expect((outcome.attributions as Array<{ operationId: string }>).map((entry) => entry.operationId), label)
              .toEqual([OPERATION]);
            if (side !== 'original') {
              expect(carriers(outcome.parts!['word/document.xml']!, MARK), label).toContainEqual([host === 'paragraph' ? 'p' : host === 'run' ? 'r' : host, value]);
            }
          }
        }
      }
    }
  }, 60_000);

  test('with attribution ranges, the attributed revisions are the ones the comparison generated', async () => {
    const make = HOSTS.ins!;
    const outcome = await run(
      await buildDocxFromBodyXml(make(false, attribute(MARK, OPERATION))),
      await buildDocxFromBodyXml(make(true, attribute(MARK, OPERATION))),
      { ranges: RANGES },
    );
    expect(outcome.error).toBeUndefined();
    const [attribution] = outcome.attributions as Array<{ startRevision: { id: string }; endRevision: { id: string } }>;
    expect(attribution!.startRevision.id).not.toBe('5');
    expect(attribution!.endRevision.id).not.toBe('5');
  });

  // With attribution ranges, a comparison fails when a nested story (a
  // header, footer or text box) is changed, whatever the attribute's name
  // ("names an unavailable paragraph attribution anchor"). That failure is
  // separate from this change, so the header case runs without ranges.
  test('a header run carrying the name does not stop readable grouping', async () => {
    const header = (changed: boolean, name: string) =>
      `<w:p><w:r${attribute(name, OPERATION)}><w:t xml:space="preserve">`
      + `${changed ? 'alpha ONE b TWO omega' : 'alpha one b two omega'}</w:t></w:r></w:p>`;
    for (const revisionGrouping of GROUPINGS) {
      const outcome = await expectLikeNeutral(async (which) => {
        const name = which === 'real' ? MARK : NEUTRAL;
        return [
          await buildDocxWithDefaultHeaderXml(paragraph('Body.'), header(false, name)),
          await buildDocxWithDefaultHeaderXml(paragraph('Body.'), header(true, name)),
        ];
      }, `header ${revisionGrouping}`, { revisionGrouping });
      expect(outcome.error).toBeUndefined();
      const kept = carriers(outcome.parts!['word/header1.xml']!, MARK);
      expect(kept.length, revisionGrouping).toBeGreaterThan(0);
      expect(kept.every(([localName, value]) => localName === 'r' && value === OPERATION), revisionGrouping).toBe(true);
      if (revisionGrouping === 'readable-semantic') {
        const header1 = parseXml(outcome.parts!['word/header1.xml']!);
        expect(header1.getElementsByTagName('w:ins').length).toBe(1);
        expect(header1.getElementsByTagName('w:del').length).toBe(1);
      }
    }
  });

  test('inputs carrying the name and its first suffixed form compare like neutral names', async () => {
    const make = (c: boolean, a: string, b: string) => anchored(c)
      + `<w:p><w:r${a}><w:t>One host.</w:t></w:r><w:r${b}><w:rPr><w:i/></w:rPr><w:t xml:space="preserve"> Two host.</w:t></w:r></w:p>`;
    const build: Build = async (which) => {
      const [one, two] = which === 'real' ? [MARK, `${MARK}-1`] : [NEUTRAL, `${NEUTRAL}-1`];
      return [
        await buildDocxFromBodyXml(make(false, attribute(one, OPERATION), attribute(two, OPERATION))),
        await buildDocxFromBodyXml(make(true, attribute(one, OPERATION), attribute(two, OPERATION))),
      ];
    };
    for (const ranges of [undefined, RANGES]) {
      const outcome = await expectLikeNeutral(build, `suffixed ranges=${Boolean(ranges)}`, { ranges }, [[MARK, NEUTRAL], [`${MARK}-1`, `${NEUTRAL}-1`]]);
      expect(outcome.error).toBeUndefined();
    }
  });

  test('with attribution ranges, document text naming the attribute is not a leaked mark', async () => {
    const make = (c: boolean, text: string) => anchored(c) + paragraph(`The text ${text} is only text.`);
    /** Every part with text `from` in its text nodes replaced by `to`. */
    const retexted = (parts: Parts, from: string, to: string): Parts => Object.fromEntries(Object.entries(parts).map(([part, xml]) => {
      const document = parseXml(xml);
      const visit = (node: Node): void => {
        if (node.nodeType === 3) node.nodeValue = (node.nodeValue ?? '').split(from).join(to);
        Array.from(node.childNodes).forEach(visit);
      };
      visit(document);
      return [part, serializeXml(document)];
    }));
    for (const revisionGrouping of GROUPINGS) {
      const extra = { revisionGrouping, ranges: RANGES };
      const outcome = await run(await buildDocxFromBodyXml(make(false, MARK)), await buildDocxFromBodyXml(make(true, MARK)), extra);
      const neutral = await run(await buildDocxFromBodyXml(make(false, NEUTRAL)), await buildDocxFromBodyXml(make(true, NEUTRAL)), extra);
      expect(outcome.error, revisionGrouping).toBe(neutral.error);
      expect(outcome.meta, revisionGrouping).toBe(neutral.meta);
      expect(outcome.parts ?? {}, revisionGrouping).toEqual(retexted(neutral.parts ?? {}, NEUTRAL, MARK));
      expect(outcome.error).toBeUndefined();
      expect(parseXml(outcome.parts!['word/document.xml']!).documentElement.textContent).toContain(MARK);
    }
  });

  test('with attribution ranges, a whole paragraph or table row inside a range is marked under the chosen name', async () => {
    const before = (a: string) => `<w:p${a}><w:r><w:t>Before.</w:t></w:r></w:p>`;
    const after = paragraph('After.');
    const table = (rows: string) => '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="1500"/></w:tblGrid>'
      + `<w:tr><w:tc>${paragraph('Keep')}</w:tc></w:tr>${rows}</w:tbl>`;
    const shapes: Record<string, { make: (changed: boolean, attr: string) => string; ranges: RevisionAttributionRange[] }> = {
      'inserted paragraph': {
        make: (c, a) => before(a) + (c ? anchoredText('Inserted whole paragraph.') : '') + after,
        ranges: [range(OPERATION, 'revised', 0, 8)],
      },
      'deleted paragraph': {
        make: (c, a) => before(a) + (c ? '' : anchoredText('Deleted whole paragraph.')) + after,
        ranges: [range(OPERATION, 'original', 0, 8)],
      },
      'inserted table row': {
        make: (c, a) => before(a) + table(c ? `<w:tr><w:tc>${anchoredText('Added row.')}</w:tc></w:tr>` : '') + after,
        ranges: [range(OPERATION, 'revised', 0, 5)],
      },
    };
    for (const revisionGrouping of ALL_GROUPINGS) {
      for (const [shape, { make, ranges }] of Object.entries(shapes)) {
        for (const { side, build } of sideCases(make, OPERATION)) {
          const label = `${revisionGrouping} ${shape} ${side}`;
          const outcome = await expectLikeNeutral(build, label, { revisionGrouping, ranges });
          expect(outcome.error, label).toBeUndefined();
          expect((outcome.attributions as Array<{ operationId: string }>).map((entry) => entry.operationId), label)
            .toEqual([OPERATION]);
          expect(foreignMarks(outcome.parts!), label).toEqual([]);
        }
      }
    }
  }, 120_000);

  test('with attribution ranges under readable-whitespace, two operations a space apart keep their own revisions', async () => {
    const make = (c: boolean, a: string) => `<w:p><w:bookmarkStart w:id="90" w:name="${OPERATION}"/>`
      + (c
        ? '<w:r><w:t xml:space="preserve">The </w:t></w:r><w:r><w:t>new</w:t></w:r><w:r><w:t xml:space="preserve"> </w:t></w:r>'
          + '<w:r><w:t>blue</w:t></w:r><w:r><w:t xml:space="preserve"> term.</w:t></w:r>'
        : '<w:r><w:t xml:space="preserve">The old red term.</w:t></w:r>')
      + `<w:bookmarkEnd w:id="90"/></w:p>${paragraph('Bystander paragraph.', a)}`;
    const ranges = [range('A', 'revised', 4, 7), range('B', 'revised', 8, 12)];
    for (const { side, build } of sideCases(make, OPERATION)) {
      const label = `readable-whitespace ${side}`;
      const outcome = await expectLikeNeutral(build, label, { revisionGrouping: 'readable-whitespace', ranges });
      expect(outcome.error, label).toBeUndefined();
      expect(foreignMarks(outcome.parts!), label).toEqual([]);
      const inserted = attributedText(outcome.parts!['word/document.xml']!, outcome.attributions as Attribution[]);
      expect(Object.keys(inserted), label).toEqual(['A', 'B']);
      expect(inserted.A, label).toContain('new');
      expect(inserted.A, label).not.toContain('blue');
      expect(inserted.B, label).toContain('blue');
      expect(inserted.B, label).not.toContain('new');
    }
  });

  test('through compareWithRevisionAttribution, an input carrier compares like a neutral name', async () => {
    const make = (c: boolean, a: string) => anchored(c) + paragraph('Bystander paragraph.', a);
    for (const { side, build } of sideCases(make, OPERATION)) {
      const outcome = await expectLikeNeutral(build, `markdoc ${side}`, { ranges: RANGES, viaMarkdoc: true });
      expect(outcome.error, side).toBeUndefined();
      expect((outcome.attributions as Array<{ operationId: string }>).map((entry) => entry.operationId), side).toEqual([OPERATION]);
      expect(foreignMarks(outcome.parts!), side).toEqual([]);
    }
  });
});

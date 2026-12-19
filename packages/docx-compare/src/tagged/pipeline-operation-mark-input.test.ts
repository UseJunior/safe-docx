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

const MARK = 'data-safe-docx-operation';
const NEUTRAL = 'data-other-operation';
const OPERATION = 'opA';
const PRIOR_DATE = '2020-01-01T00:00:00Z';
const date = new Date(Date.UTC(2026, 0, 1));
const GROUPINGS: readonly RevisionGroupingPolicy[] = ['readable-semantic', 'token-minimal'];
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
interface Extra { revisionGrouping?: RevisionGroupingPolicy; ranges?: RevisionAttributionRange[] }

const run = async (original: Buffer, revised: Buffer, extra: Extra = {}): Promise<Outcome> => {
  try {
    const common = { author: 'Reviewer', date, errorDetail: 'full' as const };
    const result = extra.ranges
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
  });

  test('without attribution ranges, the name on a paragraph, w:ins and w:del is kept and compared', async () => {
    for (const [host, make] of Object.entries(HOSTS)) {
      for (const value of VALUES) {
        for (const { side, build } of sideCases(make, value)) {
          const outcome = await expectLikeNeutral(build, `${host} ${JSON.stringify(value)} ${side}`);
          expect(outcome.error, host).toBeUndefined();
        }
      }
    }
  });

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

  // A comparison with attribution ranges and a header fails for any input
  // ("names an unavailable paragraph attribution anchor"), so the header
  // case runs without ranges.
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
});

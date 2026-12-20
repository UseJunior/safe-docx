/**
 * When word refinement keeps text of a run whose text and formatting both
 * changed, the comparison marks each retained fragment (it carries this
 * comparison's `w:rPrChange`) with a private attribute, counts adjacent marked
 * fragments as one format change after the story is serialized, and removes
 * the mark.
 *
 * An input element can carry an attribute of the same name. Read as the
 * comparison's own mark, an unchanged run carrying it was counted as a format
 * change, and the attribute was stripped from input elements in the output
 * (#1953). Each serialization now marks fragments with a name no input
 * element of that story carries, so an input's attribute is an unknown
 * attribute like any other: kept and compared. Each case below runs the pair
 * once with the attribute's real name and once with a neutral name, and
 * requires the same result after renaming it back.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.2.25
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
 * @see https://github.com/UseJunior/safe-docx/issues/1953
 */

import { describe, expect, test } from 'vitest';
import { DocxArchive, parseXml, serializeXml } from '@usejunior/docx-core';
import { buildDocxFromBodyXml, buildDocxWithDefaultHeaderXml, buildDocxWithNoteXml } from '../testing/ooxml-fixtures.js';
import { compareDocuments, type CompareOptions } from '../index.js';

const MARK = 'data-safe-docx-comparison-format-fragment';
const NEUTRAL = 'data-other-fragment';
const PRIOR_DATE = '2020-01-01T00:00:00Z';
const date = new Date(Date.UTC(2026, 0, 1));

const paragraph = (text: string, attr = '') => `<w:p${attr}><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const first = (changed: boolean) => paragraph(changed ? 'First paragraph changed.' : 'First paragraph.');
const last = paragraph('Last paragraph.');
const attribute = (name: string, value: string | null) => (value === null ? '' : ` ${name}="${value}"`);
const fmtRun = (props: string, text: string, attr = '') =>
  `<w:r${attr}><w:rPr>${props}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;

type Parts = Record<string, string>;
interface Outcome { error?: string; parts?: Parts; meta?: string; stats?: Record<string, unknown> }

const run = async (original: Buffer, revised: Buffer, extra: CompareOptions = {}): Promise<Outcome> => {
  try {
    const result = await compareDocuments(original, revised, { author: 'Reviewer', date, errorDetail: 'full', ...extra });
    const archive = await DocxArchive.load(result.document);
    const parts: Parts = {};
    for (const name of archive.listFiles().filter((file) => file.endsWith('.xml')).sort()) {
      parts[name] = (await archive.getFile(name))!;
    }
    return {
      parts,
      stats: result.stats as unknown as Record<string, unknown>,
      meta: JSON.stringify({
        stats: result.stats,
        unrepresentedChanges: result.unrepresentedChanges ?? null,
        diagnostics: result.diagnostics ?? null,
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
  extra: CompareOptions = {},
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

/** Elements in the document part carrying `name`. */
const carriers = (xml: string, name: string): Element[] =>
  Array.from(parseXml(xml).getElementsByTagName('*')).filter((element) => element.hasAttribute(name));

const VALUES = ['', '1', 'an arbitrary value'];

describe('input elements carrying the format-fragment mark name (#1953)', () => {
  test('an unchanged run carrying the name is not a format change and keeps the attribute', async () => {
    const make = (c: boolean, a: string) => first(c) + `<w:p><w:r${a}><w:t>Run host words here.</w:t></w:r></w:p>` + last;
    for (const value of VALUES) {
      for (const { side, build } of sideCases(make, value)) {
        const outcome = await expectLikeNeutral(build, `${JSON.stringify(value)} ${side}`);
        if (side !== 'both') continue;
        expect(outcome.stats, value).toMatchObject({ formatChanges: 0, formatChangeAtoms: 0 });
        const kept = carriers(outcome.parts!['word/document.xml']!, MARK);
        expect(kept.map((element) => [element.localName, element.getAttribute(MARK)]), value).toEqual([['r', value]]);
      }
    }
  });

  test('a run whose text and formatting change counts its own format change exactly once', async () => {
    const make = (c: boolean, a: string) =>
      `<w:p>${c ? fmtRun('<w:b/>', 'alpha gamma', a) : fmtRun('<w:i/>', 'alpha beta', a)}</w:p>` + last;
    for (const value of VALUES) {
      for (const { side, build } of sideCases(make, value)) {
        const outcome = await expectLikeNeutral(build, `${JSON.stringify(value)} ${side}`);
        expect(outcome.stats, `${value} ${side}`).toMatchObject({ insertions: 1, deletions: 1, formatChanges: 1, formatChangeAtoms: 2 });
      }
    }
  });

  test('a run with a prior w:rPrChange carrying the name, on the run and on the record', async () => {
    const record = (a: string) => `<w:rPrChange w:id="53" w:author="Prior" w:date="${PRIOR_DATE}"${a}><w:rPr/></w:rPrChange>`;
    const onRun = (c: boolean, a: string) => first(c) + `<w:p><w:r${a}><w:rPr><w:b/>${record('')}</w:rPr><w:t>Bold now.</w:t></w:r></w:p>` + last;
    const onRecord = (c: boolean, a: string) => `<w:p><w:r><w:rPr>${c ? '<w:i/>' : ''}<w:b/>${record(a)}</w:rPr>`
      + `<w:t>${c ? 'Bold now and edited later.' : 'Bold now and later.'}</w:t></w:r></w:p>` + last;
    for (const [label, make] of [['run', onRun], ['record', onRecord]] as const) {
      for (const value of VALUES) {
        for (const { side, build } of sideCases(make, value)) {
          const outcome = await expectLikeNeutral(build, `${label} ${JSON.stringify(value)} ${side}`);
          expect(outcome.error, label).toBeUndefined();
          if (label === 'run' && side === 'both') expect(outcome.stats, value).toMatchObject({ formatChanges: 0 });
        }
      }
    }
  }, 60_000);

  test('the name on a paragraph and on w:rPr', async () => {
    const hosts: Record<string, (c: boolean, a: string) => string> = {
      paragraph: (c, a) => first(c) + paragraph('Bystander.', a) + last,
      rPr: (c, a) => first(c) + `<w:p><w:r><w:rPr${a}><w:b/></w:rPr><w:t>Bold bystander.</w:t></w:r></w:p>` + last,
    };
    for (const [host, make] of Object.entries(hosts)) {
      for (const value of VALUES) {
        for (const { side, build } of sideCases(make, value)) {
          const outcome = await expectLikeNeutral(build, `${host} ${JSON.stringify(value)} ${side}`);
          if (side === 'both') expect(outcome.stats, host).toMatchObject({ formatChanges: 0 });
        }
      }
    }
  }, 60_000);

  test('an unchanged header run carrying the name is compared like one carrying a neutral attribute', async () => {
    const header = (changed: boolean, name: string) =>
      paragraph(changed ? 'Header edited.' : 'Header.') + `<w:p><w:r${attribute(name, '1')}><w:t>Header bystander.</w:t></w:r></w:p>`;
    const outcome = await expectLikeNeutral(async (which) => {
      const name = which === 'real' ? MARK : NEUTRAL;
      return [
        await buildDocxWithDefaultHeaderXml(paragraph('Body.'), header(false, name)),
        await buildDocxWithDefaultHeaderXml(paragraph('Body.'), header(true, name)),
      ];
    }, 'header');
    expect(outcome.stats).toMatchObject({ formatChanges: 0 });
    expect(carriers(outcome.parts!['word/header1.xml']!, MARK)).toHaveLength(1);
  });

  test('inputs carrying the name and its first suffixed form compare like neutral names', async () => {
    const make = (c: boolean, a: string, b: string) => first(c)
      + `<w:p><w:r${a}><w:t>One host.</w:t></w:r><w:r${b}><w:rPr><w:i/></w:rPr><w:t xml:space="preserve"> Two host.</w:t></w:r></w:p>`
      + `<w:p>${c ? fmtRun('<w:b/>', 'alpha gamma') : fmtRun('<w:i/>', 'alpha beta')}</w:p>` + last;
    const build: Build = async (which) => {
      const [one, two] = which === 'real' ? [MARK, `${MARK}-1`] : [NEUTRAL, `${NEUTRAL}-1`];
      return [
        await buildDocxFromBodyXml(make(false, attribute(one, '1'), attribute(two, '1'))),
        await buildDocxFromBodyXml(make(true, attribute(one, '1'), attribute(two, '1'))),
      ];
    };
    const outcome = await expectLikeNeutral(build, 'suffixed', {}, [[MARK, NEUTRAL], [`${MARK}-1`, `${NEUTRAL}-1`]]);
    expect(outcome.stats).toMatchObject({ formatChanges: 1, formatChangeAtoms: 2 });
  });

  test("the comparison's own refined format changes beside forged ones count as without them", async () => {
    const make = (c: boolean, a: string) =>
      `<w:p>${c ? fmtRun('<w:b/>', 'alpha gamma') : fmtRun('<w:i/>', 'alpha beta')}<w:r${a}><w:t xml:space="preserve"> forged </w:t></w:r>`
      + `${c ? fmtRun('<w:b/>', 'delta zeta') : fmtRun('<w:i/>', 'delta epsilon')}</w:p>`
      + `<w:p><w:r${a}><w:t>Forged bystander.</w:t></w:r></w:p>` + last;
    for (const revisionGrouping of ['readable-semantic', 'token-minimal'] as const) {
      for (const ignoreFormatting of [false, true]) {
        const extra: CompareOptions = { revisionGrouping, ignoreFormatting };
        const label = `${revisionGrouping} ignoreFormatting=${ignoreFormatting}`;
        const plain = await run(await buildDocxFromBodyXml(make(false, '')), await buildDocxFromBodyXml(make(true, '')), extra);
        if (!ignoreFormatting) expect(plain.stats, label).toMatchObject({ formatChanges: 2 });
        for (const { side, build } of sideCases(make, '1')) {
          const outcome = await expectLikeNeutral(build, `${label} ${side}`, extra);
          if (side === 'both') expect(outcome.stats, label).toEqual(plain.stats);
        }
      }
    }
  }, 60_000);

  test('a footnote or endnote with a refined format change keeps only the input marks', async () => {
    /** `localName name=value "text"` for each attribute in the part whose name starts with the mark's name. */
    const markedAttributes = (xml: string): string[] => Array.from(parseXml(xml).getElementsByTagName('*'))
      .flatMap((element) => Array.from(element.attributes)
        .filter((attr) => attr.name.startsWith(MARK))
        .map((attr) => `${element.localName} ${attr.name}=${attr.value} "${element.textContent}"`));
    /** Authors of every w:rPrChange in the part. */
    const formatChangeAuthors = (xml: string): string[] => Array.from(parseXml(xml).getElementsByTagName('w:rPrChange'))
      .map((element) => element.getAttribute('w:author') ?? '');
    const note = (changed: boolean, attr: string) =>
      `<w:p>${changed ? fmtRun('<w:b/>', 'alpha gamma') : fmtRun('<w:i/>', 'alpha beta')}`
      + `<w:r${attr}><w:t xml:space="preserve"> Run host.</w:t></w:r></w:p>`;
    for (const kind of ['footnote', 'endnote'] as const) {
      for (const side of sides) {
        const build: Build = async (which) => {
          const attr = attribute(which === 'real' ? MARK : NEUTRAL, '1');
          return [
            await buildDocxWithNoteXml(paragraph('Body.'), kind, note(false, side === 'revised' ? '' : attr)),
            await buildDocxWithNoteXml(paragraph('Body.'), kind, note(true, side === 'original' ? '' : attr)),
          ];
        };
        const label = `${kind} ${side}`;
        const outcome = await expectLikeNeutral(build, label);
        expect(outcome.error, label).toBeUndefined();
        const xml = outcome.parts![`word/${kind}s.xml`]!;
        const expected = [`r ${MARK}=1 " Run host."`];
        const found = markedAttributes(xml);
        if (side === 'original') expect(expected, label).toEqual(expect.arrayContaining(found));
        else expect(found, label).toEqual(expected);
        expect(formatChangeAuthors(xml), label).toContain('Reviewer');
      }
    }
  });
});

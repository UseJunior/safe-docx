/**
 * The comparison marks the revision records it creates with a private
 * attribute and later reads that mark back, to tell its own records from the
 * tracked changes the inputs already hold (another author's `w:ins`, a
 * paragraph-mark or row marker, a `w:rPrChange`). Statistics count only
 * marked records, and the regrouping of its own changes only touches marked
 * wrappers.
 *
 * An input element can carry an attribute of the same name. A schema-valid
 * document cannot, but nothing stops a producer writing one. Read as the
 * comparison's own mark, it absorbed another author's insertion into the
 * comparison's revision (losing that author's id, name and date), raised the
 * insertion, deletion and move-range counts, made a changed header be left
 * uncompared, and failed one comparison with an internal error (#1953).
 *
 * Each serialization now marks its records with a name no input element of
 * that story carries, so an input's attribute is an unknown attribute like
 * any other: kept and compared. Each case below runs the pair once with the
 * attribute's real name and once with a neutral name, and requires the same
 * result after renaming it back.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
 * @see https://github.com/UseJunior/safe-docx/issues/1953
 */

import { describe, expect, test } from 'vitest';
import { DocxArchive, parseXml, serializeXml } from '@usejunior/docx-core';
import { buildDocxFromBodyXml, buildDocxWithDefaultHeaderXml, buildDocxWithNoteXml } from '../testing/ooxml-fixtures.js';
import { compareDocuments, type CompareOptions } from '../index.js';

const W_MAIN = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const MARK = 'data-safe-docx-comparison-revision';
const NEUTRAL = 'data-other-revision';
const PRIOR_DATE = '2020-01-01T00:00:00Z';
const date = new Date(Date.UTC(2026, 0, 1));

const paragraph = (text: string, attr = '') => `<w:p${attr}><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
const first = (changed: boolean) => paragraph(changed ? 'First paragraph changed.' : 'First paragraph.');
const last = paragraph('Last paragraph.');
const prior = (kind: 'ins' | 'del', id: number, attr: string, inner: string) =>
  `<w:${kind} w:id="${id}" w:author="Prior" w:date="${PRIOR_DATE}"${attr}>${inner}</w:${kind}>`;
const attribute = (name: string, value: string) => (name && value ? ` ${name}="${value}"` : '');

type Parts = Record<string, string>;
interface Outcome {
  error?: string;
  parts?: Parts;
  meta?: string;
  stats?: Record<string, unknown>;
}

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

type Build = (name: string) => Promise<[Buffer, Buffer]>;
const bodies = (original: (name: string) => string, revised: (name: string) => string): Build =>
  async (name) => [await buildDocxFromBodyXml(original(name)), await buildDocxFromBodyXml(revised(name))];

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
  let markedParts = marked.parts ?? {};
  for (const [real] of names) markedParts = renamed(markedParts, real, real);
  expect(markedParts, label).toEqual(neutralParts);
  return marked;
};

const sides = ['both', 'original', 'revised'] as const;
/** `make(changed, attr)` for each side the attribute is placed on. */
const sideCases = (make: (changed: boolean, attr: string) => string, value: string) =>
  sides.map((side) => ({
    side,
    build: bodies(
      (which) => make(false, side === 'revised' ? '' : attribute(which === 'real' ? MARK : NEUTRAL, value)),
      (which) => make(true, side === 'original' ? '' : attribute(which === 'real' ? MARK : NEUTRAL, value)),
    ),
  }));

const revisions = (xml: string): string[] => Array.from(parseXml(xml).getElementsByTagNameNS(W_MAIN, '*'))
  .filter((element) => (element.localName === 'ins' || element.localName === 'del')
    && !['rPr', 'trPr'].includes((element.parentNode as Element | null)?.localName ?? ''))
  .map((element) => `${element.localName}#${element.getAttributeNS(W_MAIN, 'id')} ${element.getAttributeNS(W_MAIN, 'author')}`
    + ` ${element.getAttributeNS(W_MAIN, 'date')} "${element.textContent}"`);

describe('input elements carrying the comparison-revision mark name (#1953)', () => {
  test("another author's w:ins and w:del inside a changed paragraph keep their id, author and date", async () => {
    const make = (kind: 'ins' | 'del') => (changed: boolean, attr: string) =>
      `<w:p><w:r><w:t xml:space="preserve">${changed ? 'Alpha beta changed gamma ' : 'Alpha beta gamma '}</w:t></w:r>`
      + prior(kind, 50, attr, kind === 'ins' ? '<w:r><w:t>prior insert</w:t></w:r>' : '<w:r><w:delText>prior delete</w:delText></w:r>')
      + `<w:r><w:t xml:space="preserve">${changed ? ' tail edited.' : ' tail.'}</w:t></w:r></w:p>` + last;
    for (const kind of ['ins', 'del'] as const) {
      for (const { side, build } of sideCases(make(kind), '1')) {
        const outcome = await expectLikeNeutral(build, `${kind} ${side}`);
        if (side !== 'both') continue;
        const text = kind === 'ins' ? 'prior insert' : 'prior delete';
        expect(revisions(outcome.parts!['word/document.xml']!), kind)
          .toContain(`${kind}#50 Prior ${PRIOR_DATE} "${text}"`);
        expect(outcome.stats, kind).toMatchObject({ insertions: 2, deletions: 0 });
      }
    }
  });

  test('prior revisions in an unchanged paragraph, on a paragraph mark, on a row and without content count like a neutral attribute', async () => {
    const cases: Record<string, (changed: boolean, attr: string) => string> = {
      'prior w:ins in an unchanged paragraph': (c, a) => first(c)
        + `<w:p><w:r><w:t xml:space="preserve">Kept </w:t></w:r>${prior('ins', 50, a, '<w:r><w:t>prior insert</w:t></w:r>')}</w:p>` + last,
      'prior w:del in an unchanged paragraph': (c, a) => first(c)
        + `<w:p><w:r><w:t xml:space="preserve">Kept </w:t></w:r>${prior('del', 50, a, '<w:r><w:delText>prior delete</w:delText></w:r>')}</w:p>` + last,
      'prior paragraph-mark w:ins': (c, a) => first(c)
        + `<w:p><w:pPr><w:rPr>${prior('ins', 51, a, '')}</w:rPr></w:pPr><w:r><w:t>Marked.</w:t></w:r></w:p>` + last,
      'prior row-insertion marker': (c, a) => first(c)
        + '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid><w:gridCol w:w="1500"/></w:tblGrid>'
        + `<w:tr><w:trPr>${prior('ins', 52, a, '')}</w:trPr><w:tc><w:tcPr><w:tcW w:w="1500" w:type="dxa"/></w:tcPr>${paragraph('Cell')}</w:tc></w:tr></w:tbl>` + last,
      'prior content-free w:ins': (c, a) => first(c)
        + `<w:p><w:r><w:t>Kept</w:t></w:r>${prior('ins', 50, a, '<w:r><w:rPr><w:b/></w:rPr></w:r>')}</w:p>` + last,
    };
    for (const [label, make] of Object.entries(cases)) {
      for (const { side, build } of sideCases(make, '1')) {
        const outcome = await expectLikeNeutral(build, `${label} ${side}`);
        if (side === 'both') {
          expect(outcome.stats, label).toMatchObject({ insertions: 1, deletions: 0, insertedTableRows: 0, modifiedParagraphs: 1 });
        }
      }
    }
  }, 60_000);

  test('mark values on an unchanged paragraph and run leave statistics, including move ranges, unchanged', async () => {
    const hosts: Record<string, (changed: boolean, attr: string) => string> = {
      paragraph: (c, a) => first(c) + paragraph('Bystander.', a) + last,
      run: (c, a) => first(c) + `<w:p><w:r${a}><w:t>Run host.</w:t></w:r></w:p>` + last,
    };
    for (const [host, make] of Object.entries(hosts)) {
      for (const value of ['1', 'moveFrom', 'moveTo', 'ins']) {
        for (const { side, build } of sideCases(make, value)) {
          const outcome = await expectLikeNeutral(build, `${host} ${value} ${side}`);
          if (side === 'both') {
            expect(outcome.stats, `${host} ${value}`)
              .toMatchObject({ insertions: 1, deletions: 0, moveFromRanges: 0, moveToRanges: 0 });
          }
        }
      }
    }
  }, 60_000);

  test("a prior w:rPrChange carrying the name on a run whose text and formatting change compares without an internal error", async () => {
    const make = (c: boolean, a: string) => `<w:p><w:r><w:rPr>${c ? '<w:i/>' : ''}<w:b/>`
      + `<w:rPrChange w:id="53" w:author="Prior" w:date="${PRIOR_DATE}"${a}><w:rPr/></w:rPrChange></w:rPr>`
      + `<w:t>${c ? 'Bold now and edited later.' : 'Bold now and later.'}</w:t></w:r></w:p>` + last;
    for (const { side, build } of sideCases(make, '1')) {
      const outcome = await expectLikeNeutral(build, side);
      expect(outcome.error, side).toBeUndefined();
    }
  });

  test('a changed header carrying the name is compared like one carrying a neutral attribute', async () => {
    const header = (changed: boolean, name: string) =>
      paragraph(changed ? 'Header edited.' : 'Header.') + paragraph('Bystander.', attribute(name, 'moveTo'));
    const outcome = await expectLikeNeutral(async (which) => {
      const name = which === 'real' ? MARK : NEUTRAL;
      return [
        await buildDocxWithDefaultHeaderXml(paragraph('Body.'), header(false, name)),
        await buildDocxWithDefaultHeaderXml(paragraph('Body.'), header(true, name)),
      ];
    }, 'header');
    expect(outcome.meta).not.toContain('storyPartLeftUncompared');
    expect(parseXml(outcome.parts!['word/header1.xml']!).getElementsByTagNameNS(W_MAIN, 'ins').length).toBeGreaterThan(0);
  });

  test('inputs carrying the name and its first suffixed form compare like neutral names', async () => {
    const make = (c: boolean, a: string, b: string) => first(c)
      + `<w:p><w:r><w:t xml:space="preserve">Kept </w:t></w:r>${prior('ins', 50, a, '<w:r><w:t>prior insert</w:t></w:r>')}</w:p>`
      + paragraph('Bystander.', b) + last;
    const build: Build = async (which) => {
      const [one, two] = which === 'real' ? [MARK, `${MARK}-1`] : [NEUTRAL, `${NEUTRAL}-1`];
      return [
        await buildDocxFromBodyXml(make(false, attribute(one, '1'), attribute(two, 'moveTo'))),
        await buildDocxFromBodyXml(make(true, attribute(one, '1'), attribute(two, 'moveTo'))),
      ];
    };
    const outcome = await expectLikeNeutral(build, 'suffixed', {}, [[MARK, NEUTRAL], [`${MARK}-1`, `${NEUTRAL}-1`]]);
    expect(outcome.stats).toMatchObject({ insertions: 1, deletions: 0, moveToRanges: 0 });
  });

  test("the comparison's own revisions and moves beside forged ones are counted and grouped as without them", async () => {
    const moved = paragraph('The Supplier shall maintain insurance cover with a reputable insurer for the full term of this agreement and for six years after it ends.');
    const filler = Array.from({ length: 4 }, (_, index) => paragraph(`Clause ${index} covers obligation number ${index} in full.`)).join('');
    const forged = (a: string) => `<w:p><w:r><w:t xml:space="preserve">Kept </w:t></w:r>${prior('ins', 50, a, '<w:r><w:t>prior insert</w:t></w:r>')}</w:p>`
      + paragraph('Bystander.', a.replace('"1"', '"moveTo"'));
    const make = (c: boolean, a: string) => c
      ? paragraph('The quick red fox jumped over one lazy cat today.') + forged(a) + filler + moved
      : paragraph('The quick brown fox jumps over the lazy dog today.') + moved + forged(a) + filler;
    for (const revisionGrouping of ['readable-semantic', 'token-minimal'] as const) {
      const plain = await run(await buildDocxFromBodyXml(make(false, '')), await buildDocxFromBodyXml(make(true, '')),
        { detectMoves: true, revisionGrouping });
      expect(plain.stats?.moves, revisionGrouping).toBeGreaterThan(0);
      for (const { side, build } of sideCases(make, '1')) {
        const outcome = await expectLikeNeutral(build, `${revisionGrouping} ${side}`, { detectMoves: true, revisionGrouping });
        if (side === 'both') expect(outcome.stats, revisionGrouping).toEqual(plain.stats);
      }
    }
  });

  test('a changed footnote or endnote carrying the name keeps only the input marks and gains the comparison revision', async () => {
    const hosts: Record<string, (attr: string) => string> = {
      "another author's w:ins": (a) => prior('ins', 50, a, '<w:r><w:t>prior insert</w:t></w:r>'),
      'a plain run': (a) => `<w:r${a}><w:t>Run host.</w:t></w:r>`,
    };
    /** `localName name=value "text"` for each attribute in the part whose name starts with the mark's name. */
    const markedAttributes = (xml: string): string[] => Array.from(parseXml(xml).getElementsByTagName('*'))
      .flatMap((element) => Array.from(element.attributes)
        .filter((attr) => attr.name.startsWith(MARK))
        .map((attr) => `${element.localName} ${attr.name}=${attr.value} "${element.textContent}"`));
    for (const kind of ['footnote', 'endnote'] as const) {
      for (const [host, inner] of Object.entries(hosts)) {
        const note = (changed: boolean, attr: string) =>
          `<w:p><w:r><w:t xml:space="preserve">${changed ? 'Note text edited here. ' : 'Note text here. '}</w:t></w:r>${inner(attr)}</w:p>`;
        for (const side of sides) {
          const build: Build = async (which) => {
            const attr = attribute(which === 'real' ? MARK : NEUTRAL, '1');
            return [
              await buildDocxWithNoteXml(paragraph('Body.'), kind, note(false, side === 'revised' ? '' : attr)),
              await buildDocxWithNoteXml(paragraph('Body.'), kind, note(true, side === 'original' ? '' : attr)),
            ];
          };
          const label = `${kind} ${host} ${side}`;
          const outcome = await expectLikeNeutral(build, label);
          expect(outcome.error, label).toBeUndefined();
          const xml = outcome.parts![`word/${kind}s.xml`]!;
          const hostElement = host === 'a plain run' ? 'r' : 'ins';
          const hostText = host === 'a plain run' ? 'Run host.' : 'prior insert';
          // The revised input's mark always reaches the output; the original's
          // survives only where its element is kept (a prior w:ins is).
          const expected = [`${hostElement} ${MARK}=1 "${hostText}"`];
          const found = markedAttributes(xml);
          if (side === 'original') expect(expected, label).toEqual(expect.arrayContaining(found));
          else expect(found, label).toEqual(expected);
          expect(revisions(xml).filter((entry) => entry.includes(' Reviewer ')).length, label).toBeGreaterThan(0);
        }
      }
    }
  });
});

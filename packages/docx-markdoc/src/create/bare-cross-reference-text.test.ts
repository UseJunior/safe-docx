import { mkdtemp, open, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { afterEach, describe, expect } from 'vitest';
import { testAllure } from '../../../docx-core/src/testing/allure-test.js';
import { commandHelp } from '../cli-help.js';
import { runCli } from '../cli-run.js';
import { lintCreationSource, runCreateCommand } from './cli-create.js';
import { createDocumentFromMarkdoc } from './create.js';
import { lowerCreationMarkdoc } from './lower.js';

const TEST_FEATURE = 'add-created-bare-xref-text-warning';
const test = testAllure.epic('DOCX Markdoc').withLabels({
  feature: TEST_FEATURE,
  story: 'Issue 1711 warning on section references typed as plain text',
  severity: 'normal',
});

/** The issue's repro. */
const REPRO = [
  '---',
  'heading-numbers: legal',
  '---',
  '# Sample Services Agreement',
  '',
  '## Services {% #art-services %}',
  '',
  '### Delivery {% #sec-delivery %}',
  '',
  'As set out in Section 1.01, and see {% xref to="sec-delivery" /%}.',
  '',
].join('\n');
/** The repro with its plain-text reference replaced by the markup the warning suggests. */
const FIXED = REPRO.replace('Section 1.01,', '{% xref to="sec-delivery" /%},');

/** The bare-reference warnings of a source, lowered with the scan on, as --warn-on-bare-xref runs it (#1741). */
function scanned(source: string) {
  return lowerCreationMarkdoc(source, undefined, {}, { scanBareReferences: true }).bareReferences;
}

/** The bare references of a source, as `[text, line, suggestion]`. */
function bare(source: string): Array<[string, number | undefined, string | undefined]> {
  return scanned(source).map((warning) => [warning.text, warning.line, warning.suggestion]);
}

/** A legal-numbered body under one Article and two Sections, with `body` as the last paragraph. */
function legal(body: string): string {
  return [
    '---',
    'heading-numbers: legal',
    '---',
    '# Agreement',
    '',
    '## Services {% #art-services %}',
    '',
    '### Delivery {% #sec-delivery %}',
    '',
    '1. First clause {% #first-clause %}',
    '',
    '### Payment',
    '',
    body,
    '',
  ].join('\n');
}

const scratch: string[] = [];
afterEach(async () => {
  await Promise.all(scratch.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});
async function scratchDir(): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'mdoc-barexref-'));
  scratch.push(directory);
  return directory;
}
async function sourceFile(source: string, name = 'agreement.mdoc'): Promise<string> {
  const file = path.join(await scratchDir(), name);
  await writeFile(file, source);
  return file;
}

async function run(argv: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  let stdout = '';
  let stderr = '';
  const code = await runCli(argv, { stdout: (text) => { stdout += text; }, stderr: (text) => { stderr += text; } });
  return { code, stdout, stderr };
}

async function documentXml(docx: Buffer): Promise<string> {
  return (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string');
}

describe('Traceability: warning on section references typed as plain text', () => {
  test.openspec('[SDX-MDOC-BAREXREF-01] the issue repro warns once and names sec-delivery')(
    'Scenario: the issue repro warns once and names sec-delivery',
    async () => {
      const file = await sourceFile(REPRO);
      const linted = await run(['validate', '--create', file, '--warn-on-bare-xref']);
      expect(linted.code).toBe(0);
      expect(linted.stderr).toBe('warning XREF_BARE_TEXT: "Section 1.01" is plain text and will not follow renumbering; did you mean {% xref to="sec-delivery" /%}? (line 10)\n');
      const result = JSON.parse(linted.stdout) as { valid: boolean; warnings: unknown[] };
      expect(result.valid).toBe(true);
      expect(result.warnings).toEqual([{
        code: 'XREF_BARE_TEXT',
        message: '"Section 1.01" is plain text and will not follow renumbering; did you mean {% xref to="sec-delivery" /%}?',
        line: 10,
        text: 'Section 1.01',
        targets: ['sec-delivery'],
        suggestion: '{% xref to="sec-delivery" /%}',
      }]);

      // The suggestion, pasted in, leaves nothing to report, and the JSON has no warnings key.
      const fixed = await run(['validate', '--create', await sourceFile(FIXED), '--warn-on-bare-xref']);
      expect(fixed).toMatchObject({ code: 0, stderr: '' });
      expect(JSON.parse(fixed.stdout)).not.toHaveProperty('warnings');
    },
  );

  test.openspec('[SDX-MDOC-BAREXREF-02] create warns on stderr and the outputs are unchanged by the warning')(
    'Scenario: create warns on stderr and the outputs are unchanged by the warning',
    async () => {
      const file = await sourceFile(REPRO);
      const outputDir = path.join(path.dirname(file), 'out');
      const created = await run(['create', file, outputDir, '--no-pdf', '--warn-on-bare-xref']);
      expect(created.code).toBe(0);
      expect(created.stderr).toBe('warning XREF_BARE_TEXT: "Section 1.01" is plain text and will not follow renumbering; did you mean {% xref to="sec-delivery" /%}? (line 10)\n');
      expect(created.stdout).toMatch(/^created agreement\.docx: /u);

      // No auto-conversion: the text stays text, beside the one REF field the source asked for.
      const docx = await readFile(path.join(outputDir, 'agreement.docx'));
      const xml = await documentXml(docx);
      expect(xml).toContain('As set out in Section 1.01, and see ');
      expect(xml.match(/ REF /gu)).toHaveLength(1);
      // The published DOCX is the library build of the same source, byte for byte.
      expect(docx.equals((await createDocumentFromMarkdoc(REPRO)).docx)).toBe(true);
      // The certificate does not record the warning either.
      expect(await readFile(path.join(outputDir, 'agreement.verification.json'), 'utf8')).not.toContain('XREF_BARE_TEXT');
    },
    60_000,
  );

  test.openspec('[SDX-MDOC-BAREXREF-03] --fail-on-bare-xref fails with every reference and writes nothing')(
    'Scenario: --fail-on-bare-xref fails with every reference and writes nothing',
    async () => {
      const file = await sourceFile(REPRO);
      const expected = 'ERROR XREF_BARE_TEXT: "Section 1.01" is plain text and will not follow renumbering; did you mean {% xref to="sec-delivery" /%}? (--fail-on-bare-xref; nothing was written) (line 10)\n';

      const linted = await run(['validate', '--create', file, '--fail-on-bare-xref']);
      expect(linted).toEqual({ code: 1, stdout: '', stderr: expected });

      const outputDir = path.join(path.dirname(file), 'nested', 'out');
      const created = await run(['create', file, outputDir, '--no-pdf', '--fail-on-bare-xref']);
      expect(created).toEqual({ code: 1, stdout: '', stderr: expected });
      // Not even the output directory was made.
      expect(await readdir(path.dirname(file))).toEqual(['agreement.mdoc']);

      // A source changed to hold a bare reference after the early check (here, as the build takes its lock) still
      // fails, and nothing is published: the build checks the source it read.
      // The second source would also fail verification (an internal note's text is in the body); the bare reference
      // is reported first, so no failure report is written either.
      const failsVerification = [
        'Prices are firm. The {% ntd id="p" %}price{% /ntd %} holds. See Section 1.01.',
        '',
        '{% rationale for="p" visibility="internal" %}Prices are firm.{% /rationale %}',
        '',
      ].join('\n');
      for (const changed of [REPRO, failsVerification]) {
        const racing = await sourceFile(FIXED);
        const raced = await runCreateCommand([racing, path.join(path.dirname(racing), 'nested', 'out'), '--no-pdf', '--fail-on-bare-xref'], {
          fileOps: { open: (async (...args: Parameters<typeof open>) => { await writeFile(racing, changed); return open(...args); }) as typeof open },
        }).then(() => undefined, (error: { code?: string }) => error.code);
        expect(raced).toBe('XREF_BARE_TEXT');
        expect(await readdir(path.dirname(racing))).toEqual(['agreement.mdoc']);
      }

      // The library option checks the source's own lowering, before the diagnostic transform could drop the warnings.
      const library = await createDocumentFromMarkdoc(REPRO, { failOnBareXref: true, transformLowering: (lowering) => ({ ...lowering, bareReferences: [] }) })
        .then(() => undefined, (error: { code?: string }) => error.code);
      expect(library).toBe('XREF_BARE_TEXT');

      // A clean source builds the same bytes with the flag as without it.
      const clean = await sourceFile(FIXED);
      const plain = await run(['create', clean, path.join(path.dirname(clean), 'plain'), '--no-pdf']);
      const strict = await run(['create', clean, path.join(path.dirname(clean), 'strict'), '--no-pdf', '--fail-on-bare-xref']);
      expect(plain).toMatchObject({ code: 0, stderr: '' });
      expect(strict).toMatchObject({ code: 0, stderr: '' });
      const bytes = async (directory: string) => readFile(path.join(path.dirname(clean), directory, 'agreement.docx'));
      expect((await bytes('plain')).equals(await bytes('strict'))).toBe(true);

      // A clause range is one reference to a range, not a bare first endpoint, even when strict.
      const range = await sourceFile(legal('See Section 1.01(a) \u2013 (c).'));
      expect(await run(['validate', '--create', range, '--fail-on-bare-xref'])).toMatchObject({ code: 0, stderr: '' });

      // The flag belongs to creation sources only, and both commands document it.
      const brownfield = await run(['validate', file, '--fail-on-bare-xref']);
      expect(brownfield.code).toBe(1);
      expect(brownfield.stderr).toContain('--fail-on-bare-xref applies only with --create.');
      expect(commandHelp('validate')).toContain('--fail-on-bare-xref');
      expect(commandHelp('create')).toContain('--fail-on-bare-xref');
    },
    90_000,
  );

  test.openspec('[SDX-MDOC-BAREXREF-04] what is scanned and what matches')(
    'Scenario: what is scanned and what matches',
    async () => {
      // A number no target renders still warns, with no suggestion; it may name another document, which can stay as
      // typed, and literal silences it.
      const unmatched = scanned(legal('Under Section 9.01, Section 14.8.1 and Article VII.'));
      expect(unmatched.map((warning) => [warning.text, warning.targets, warning.suggestion])).toEqual([
        ['Section 9.01', [], undefined],
        ['Section 14.8.1', [], undefined],
        ['Article VII', [], undefined],
      ]);
      expect(unmatched[0]!.message).toBe('"Section 9.01" is plain text and will not follow renumbering, and no heading, list item or run-in paragraph with a {% #id %} has that number. If it names another document, it can stay as typed ({% literal %} silences this warning); if it means a part of this document, mark that part with {% #id %} and use {% xref %}.');

      // Article and clause numbers resolve to the heading definition's full numbers; the word's case is set aside.
      expect(bare(legal('See ARTICLE I, section 1.01(a) and SECTION 1.01.'))).toEqual([
        ['ARTICLE I', 14, '{% xref to="art-services" /%}'],
        ['section 1.01(a)', 14, '{% xref to="first-clause" /%}'],
        ['SECTION 1.01', 14, '{% xref to="sec-delivery" /%}'],
      ]);

      // Formatting and anchors are read through, and the line follows soft and hard breaks.
      expect(bare(legal('See **Section** 1.01 and\n{% u %}Section 1.01{% /u %}.\\\nAlso Section\u00a01.01.'))).toEqual([
        ['Section 1.01', 14, '{% xref to="sec-delivery" /%}'],
        ['Section 1.01', 15, '{% xref to="sec-delivery" /%}'],
        ['Section 1.01', 16, '{% xref to="sec-delivery" /%}'],
      ]);

      // Footnotes, table cells, quotes and headings are scanned.
      const places = legal([
        'Text{% fnref id="n" /%}.',
        '',
        '{% footnote id="n" %}See Section 1.01.{% /footnote %}',
        '',
        '> Quoted Section 1.01.',
        '',
        '{% table %}',
        '* Term',
        '---',
        '* Section 1.01',
        '{% /table %}',
      ].join('\n'));
      expect(bare(places).map(([text, line]) => [text, line])).toEqual([['Section 1.01', 16], ['Section 1.01', 18], ['Section 1.01', 23]]);

      // Not scanned: xref, literal, fill-in, TOC entry and esign content, rationale notes and frontmatter.
      const skipped = [
        '---',
        'heading-numbers: legal',
        'footer: Section 1.01 footer',
        '---',
        '# Agreement',
        '',
        '## Services {% #art-services %}',
        '',
        '### Delivery {% #sec-delivery %}',
        '',
        'See {% literal %}Section 1.01 of the Credit Agreement{% /literal %} and {% fill %}Section 1.02{% /fill %} and {% ntd id="term" %}the term{% /ntd %}.',
        '',
        '{% rationale for="term" visibility="internal" %}Compare Section 1.01.{% /rationale %}',
        '',
      ].join('\n');
      expect(bare(skipped)).toEqual([]);

      // Plural, range, statute and word forms are not references; none of them throws. A match never stops short
      // inside a longer citation it cannot finish.
      expect(bare(legal('Sections 1.01 and 1.02, Sections 1.01-1.03, Section 1.01\u20131.02, Section 409A, Regulations Section 1.704-1(b)(2), subsection 1.01, Article Ice, Article IV\u00e9, Article I.1, Section 1.01a, Section 1.01(a)word.'))).toEqual([]);
      // Clause parts in capitals or digits belong to the reference.
      expect(bare(legal('See Section 1.01(a)(A) and Section 3.03(1).')).map(([text]) => text)).toEqual(['Section 1.01(a)(A)', 'Section 3.03(1)']);
      // Skipped content that spans lines still counts toward the line of what follows it.
      expect(bare(legal('{% literal %}External\ntext{% /literal %} and Section 1.01.'))).toEqual([['Section 1.01', 15, '{% xref to="sec-delivery" /%}']]);
      // So does a tag split over lines, which leaves no break in the syntax tree; a sentence-final Article is one.
      expect(bare(legal('See {% xref\n to="sec-delivery" /%} and Section 1.01, then Article I.'))).toEqual([
        ['Section 1.01', 15, '{% xref to="sec-delivery" /%}'],
        ['Article I', 15, '{% xref to="art-services" /%}'],
      ]);
      // Each match takes the line of its own text, past split tags, repeats, skipped copies and split numbers.
      expect(bare(legal([
        'See {% xref',
        'to="sec-delivery" /%} and {% literal %}external Section 1.01{% /literal %}',
        'and Section 1.01, then Section 1.01,',
        'then Section 1.01 and Section 1.**01**.',
      ].join('\n'))).map(([text, line]) => [text, line])).toEqual([['Section 1.01', 16], ['Section 1.01', 16], ['Section 1.01', 17], ['Section 1.01', 17]]);
      // Text inside an earlier tag's attributes, and Markdown escapes, do not move a match off its line.
      expect(bare(legal('See {% xref to="sec-delivery" /%}\n**section** 1.01 and {% xref\nto="sec-delivery" /%} \\[see Section 1.01\\].'))
        .map(([text, line]) => [text, line])).toEqual([['section 1.01', 15], ['Section 1.01', 16]]);
      // A non-breaking or Unicode hyphen, a minus sign or a dash before a digit continues a citation or range;
      // an em dash as punctuation does not.
      expect(bare(legal('Regulations Section 1.704\u20111(b)(2), Section 1.01\u20101.02, Section 1.01\u22121.02, Section 1.01\u20141.02, Section 1.01\u20152.'))).toEqual([]);
      expect(bare(legal('See Section 1.01 \u2013 1.03, Section 1.01 - 1.03, Article IV\u2014VI and Article I \u2013 III.'))).toEqual([]);
      expect(bare(legal('See Section 1.01\u2014the delivery clause, and Article I \u2014 In general.')).map(([text]) => text)).toEqual(['Section 1.01', 'Article I']);
      expect(bare(legal('See Section 1.01(a) \u2013 (c), Section 1.01(a)\u2013(c), Section 1.01(a) - (c) and Section 1.01(a)(i) \u2014 (iii).'))).toEqual([]);
      expect(bare(legal('See Section 1.01 \u2014 (a) the delivery clause.')).map(([text]) => text)).toEqual(['Section 1.01']);
      // The word may not end another word, in any script.
      expect(bare(legal('See pr\u00e9Section 1.01 and xSection 1.01.'))).toEqual([]);

      // A note-to-draft anchor may hold an xref (#1776): a reference in one gets markup, and the markup builds.
      const anchored = legal('See {% ntd id="term" %}Section 1.01{% /ntd %}.\n\n{% rationale for="term" visibility="internal" %}Check.{% /rationale %}');
      const [inAnchor] = scanned(anchored);
      expect(inAnchor).toMatchObject({ text: 'Section 1.01', targets: ['sec-delivery'], line: 14, suggestion: '{% xref to="sec-delivery" /%}' });
      expect(inAnchor!.message).toBe('"Section 1.01" is plain text and will not follow renumbering; did you mean {% xref to="sec-delivery" /%}?');
      expect(scanned(anchored.replace('Section 1.01{% /ntd %}', `${inAnchor!.suggestion!}{% /ntd %}`))).toEqual([]);
      expect((await createDocumentFromMarkdoc(anchored.replace('Section 1.01{% /ntd %}', `${inAnchor!.suggestion!}{% /ntd %}`))).certificate.passed).toBe(true);
      // A reference crossing an anchor's edge gets no markup: the field would have to go wholly inside or outside the note.
      const straddling = legal('See {% ntd id="term" %}under Section{% /ntd %} 1.01 today.\n\n{% rationale for="term" visibility="internal" %}Check.{% /rationale %}');
      const [acrossEdge] = scanned(straddling);
      expect(acrossEdge).toMatchObject({ text: 'Section 1.01', targets: ['sec-delivery'] });
      expect(acrossEdge).not.toHaveProperty('suggestion');
      expect(acrossEdge!.message).toBe('"Section 1.01" is plain text and will not follow renumbering; it is the number of {% #sec-delivery %}, but it crosses the edge of a {% ntd %} anchor; move the edge so the reference sits wholly inside or outside the anchor, then use an {% xref %}.');
      // Where an xref cannot stand, the warning names the target and says why, with no markup to paste.
      const listed = legal('{% toc /%}').replace('### Payment', '### Payment under Section 1.01');
      expect(scanned(listed).map((warning) => [warning.text, warning.suggestion, warning.message.includes('listed by {% toc /%}')])).toEqual([['Section 1.01', undefined, true]]);
      const shown = legal('See {% xref to="payment" show="text" /%}.').replace('### Payment', '### Payment under Section 1.01 {% #payment %}');
      expect(scanned(shown).map((warning) => [warning.text, warning.suggestion, warning.message.includes('show="text"')])).toEqual([['Section 1.01', undefined, true]]);
      // An undotted number is reported only when a target renders it.
      expect(bare(legal('Section 3 of the Act and Article 2.'))).toEqual([]);
    },
    30_000,
  );

  test.openspec('[SDX-MDOC-BAREXREF-05] list and run-in numbers resolve and the suggestion builds')(
    'Scenario: list and run-in numbers resolve and the suggestion builds',
    async () => {
      // A numbered list item renders "2(b)", which an xref after the typed word replaces.
      const list = [
        '# Agreement',
        '',
        '1. Definitions',
        '2. Closing',
        '   1. Deliveries',
        '   2. Price adjustment {% #price-adjustment %}',
        '',
        'The price is set out in Section 2(b), not Section 2(c) or Section 3.',
        '',
      ].join('\n');
      expect(bare(list)).toEqual([['Section 2(b)', 8, 'Section {% xref to="price-adjustment" /%}']]);

      // A run-in section renders "2.01" (no word), and a run-in article "2".
      const runIn = [
        '# Agreement',
        '',
        '{% run-in-paragraph level="article" heading="Services" #services /%}',
        '',
        '{% run-in-paragraph level="section" heading="Engagement" #engagement %}',
        'Under Section 1.01 and Article 1, and Section 1.02.',
        '{% /run-in-paragraph %}',
        '',
      ].join('\n');
      expect(bare(runIn)).toEqual([
        ['Section 1.01', 6, 'Section {% xref to="engagement" /%}'],
        ['Article 1', 6, 'Article {% xref to="services" /%}'],
        ['Section 1.02', 6, undefined],
      ]);

      // Each suggestion, pasted over the typed reference, builds and leaves only what had no target.
      const pasted = runIn
        .replace('Section 1.01', 'Section {% xref to="engagement" /%}')
        .replace('Article 1,', 'Article {% xref to="services" /%},');
      expect(bare(pasted)).toEqual([['Section 1.02', 6, undefined]]);
      const built = await createDocumentFromMarkdoc(pasted);
      expect(built.certificate.passed).toBe(true);
      expect(built.text).toContain('Under Section 1.01 and Article 1, and Section 1.02.');
      const fixedList = await createDocumentFromMarkdoc(list.replace('Section 2(b)', 'Section {% xref to="price-adjustment" /%}'));
      expect(fixedList.certificate.passed).toBe(true);
      expect(fixedList.text).toContain('The price is set out in Section 2(b), not');
    },
    60_000,
  );

  test.openspec('[SDX-MDOC-BAREXREF-06] by default nothing is scanned and nothing is reported')(
    'Scenario: by default nothing is scanned and nothing is reported',
    async () => {
      const file = await sourceFile(REPRO);

      // validate --create: exit 0, nothing on stderr, and the JSON is the --warn-on-bare-xref JSON without its warnings key.
      const linted = await run(['validate', '--create', file]);
      expect(linted).toMatchObject({ code: 0, stderr: '' });
      const result = JSON.parse(linted.stdout) as Record<string, unknown>;
      expect(result).not.toHaveProperty('warnings');
      const warnedResult = JSON.parse((await run(['validate', '--create', file, '--warn-on-bare-xref'])).stdout) as Record<string, unknown>;
      expect(warnedResult.warnings).toHaveLength(1);
      delete warnedResult.warnings;
      expect(result).toEqual(warnedResult);

      // create: exit 0, nothing on stderr, and the same DOCX bytes as under --warn-on-bare-xref.
      const plain = await run(['create', file, path.join(path.dirname(file), 'plain'), '--no-pdf']);
      const warned = await run(['create', file, path.join(path.dirname(file), 'warned'), '--no-pdf', '--warn-on-bare-xref']);
      expect(plain).toMatchObject({ code: 0, stderr: '' });
      expect(warned.code).toBe(0);
      expect(warned.stderr).toContain('warning XREF_BARE_TEXT');
      const bytes = async (directory: string) => readFile(path.join(path.dirname(file), directory, 'agreement.docx'));
      expect((await bytes('plain')).equals(await bytes('warned'))).toBe(true);

      // The library scans nothing either unless asked.
      expect(lowerCreationMarkdoc(REPRO).bareReferences).toEqual([]);
      expect((await createDocumentFromMarkdoc(REPRO)).lowering.bareReferences).toEqual([]);
      expect(await lintCreationSource(file)).not.toHaveProperty('warnings');

      // An xref naming no target is an error in every mode.
      const unknown = await sourceFile(REPRO.replace('to="sec-delivery"', 'to="nope"'), 'unknown.mdoc');
      for (const flags of [[], ['--warn-on-bare-xref']]) {
        const failed = await run(['validate', '--create', unknown, ...flags]);
        expect(failed.code).toBe(1);
        expect(failed.stderr).toContain('ERROR XREF_UNKNOWN_ID: {% xref to="nope" /%} names no {% #nope %} target.');
      }
    },
    90_000,
  );

  test.openspec('[SDX-MDOC-BAREXREF-07] --warn-on-bare-xref reports the warnings and exits 0')(
    'Scenario: --warn-on-bare-xref reports the warnings and exits 0',
    async () => {
      const source = legal('As set out in Section 1.01 and Section 2.01 of the Credit Agreement.');
      const file = await sourceFile(source);
      const expected = [
        'warning XREF_BARE_TEXT: "Section 1.01" is plain text and will not follow renumbering; did you mean {% xref to="sec-delivery" /%}? (line 14)',
        'warning XREF_BARE_TEXT: "Section 2.01" is plain text and will not follow renumbering, and no heading, list item or run-in paragraph with a {% #id %} has that number. If it names another document, it can stay as typed ({% literal %} silences this warning); if it means a part of this document, mark that part with {% #id %} and use {% xref %}. (line 14)',
        '',
      ].join('\n');

      const linted = await run(['validate', '--create', file, '--warn-on-bare-xref']);
      expect(linted).toMatchObject({ code: 0, stderr: expected });
      const warnings = (JSON.parse(linted.stdout) as { warnings: Array<{ text: string }> }).warnings;
      expect(warnings.map((warning) => warning.text)).toEqual(['Section 1.01', 'Section 2.01']);

      const created = await run(['create', file, path.join(path.dirname(file), 'out'), '--no-pdf', '--warn-on-bare-xref']);
      expect(created).toMatchObject({ code: 0, stderr: expected });

      // The library options report the same warnings.
      expect((await createDocumentFromMarkdoc(source, { warnOnBareXref: true })).lowering.bareReferences).toEqual(warnings);
      expect((await lintCreationSource(file, { warnOnBareXref: true })).warnings).toEqual(warnings);

      // With the warnings on, literal is one way to silence a reference to another document.
      const literal = await sourceFile(source.replace('Section 2.01 of the Credit Agreement', '{% literal %}Section 2.01 of the Credit Agreement{% /literal %}'), 'literal.mdoc');
      const silenced = await run(['validate', '--create', literal, '--warn-on-bare-xref']);
      expect(silenced.code).toBe(0);
      expect(silenced.stderr.trimEnd().split('\n')).toEqual([expected.split('\n')[0]]);

      // --warn-on-bare-xref belongs to creation sources only, and both commands document it.
      const brownfield = await run(['validate', file, '--warn-on-bare-xref']);
      expect(brownfield.code).toBe(1);
      expect(brownfield.stderr).toContain('--warn-on-bare-xref applies only with --create.');
      expect(commandHelp('validate')).toContain('--warn-on-bare-xref');
      expect(commandHelp('create')).toContain('--warn-on-bare-xref');
      // The opt-in is named for what it does; there is no general --strict flag.
      for (const argv of [['validate', '--create', file, '--strict'], ['create', file, path.join(path.dirname(file), 'never'), '--strict']]) {
        const refused = await run(argv);
        expect(refused.code).toBe(1);
        expect(refused.stderr).toContain('Unknown option --strict.');
      }
    },
    90_000,
  );
});

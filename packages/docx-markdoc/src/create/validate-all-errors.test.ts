import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect } from 'vitest';
import { testAllure } from '../../../docx-core/src/testing/allure-test.js';
import { formatCliError } from '../cli-options.js';
import { runCli } from '../cli-run.js';
import { CreationValidationError, DocxMarkdocError } from '../errors.js';
import { lintCreationSource } from './cli-create.js';
import { createDocumentFromMarkdoc } from './create.js';
import { lowerCreationMarkdoc } from './lower.js';
import { parseCreationFrontmatter } from './validate.js';

const TEST_FEATURE = 'update-creation-validation-report-all-errors';
const test = testAllure.epic('DOCX Markdoc').withLabels({
  feature: TEST_FEATURE,
  story: 'Issue 1746 creation validation reports every error in one run',
  severity: 'normal',
});

/** The issue's repro: an xref to a missing id on line 8, HTML on line 10 and an image on line 12. */
const REPRO = [
  '---',
  'title: Repro',
  '---',
  '# Agreement',
  '',
  'Opening paragraph.',
  '',
  'See {% xref to="missing-clause" /%} for details.',
  '',
  'Some <b>bold</b> text.',
  '',
  '![Logo](logo.png)',
  '',
].join('\n');

const scratch: string[] = [];
afterEach(async () => {
  await Promise.all(scratch.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});
async function scratchDir(): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'mdoc-allerrors-'));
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

/** The error a source's creation checks throw, or undefined when it lowers. */
function loweringError(source: string, options: Parameters<typeof lowerCreationMarkdoc>[3] = {}): CreationValidationError | undefined {
  try {
    lowerCreationMarkdoc(source, undefined, {}, options);
    return undefined;
  } catch (error) {
    if (error instanceof CreationValidationError) return error;
    throw error;
  }
}

/** Each issue as `[code, line]`. */
function codes(error: CreationValidationError | undefined): Array<[string, number | undefined]> {
  return (error?.issues ?? []).map((issue) => [issue.code, issue.line]);
}

/** The stderr lines, empty lines dropped. */
function lines(text: string): string[] {
  return text.split('\n').filter(Boolean);
}

describe('creation validation reports every error in one run', () => {
  test.openspec('[SDX-MDOC-ALLERR-01] the issue repro reports all three errors in source order and create writes nothing')(
    'Scenario: the issue repro reports all three errors in source order, and create writes nothing',
    async () => {
      const file = await sourceFile(REPRO);
      const linted = await run(['validate', '--create', file]);
      expect(linted.code).toBe(1);
      expect(linted.stdout).toBe('');
      const printed = lines(linted.stderr);
      expect(printed).toHaveLength(3);
      expect(printed[0]).toMatch(/^ERROR XREF_UNKNOWN_ID: .* \(line 8\)$/u);
      expect(printed[1]).toMatch(/^ERROR UNSUPPORTED_HTML: .* \(line 10\)$/u);
      expect(printed[2]).toMatch(/^ERROR UNSUPPORTED_CREATION_SYNTAX: .* \(line 12\)$/u);

      const output = path.join(path.dirname(file), 'out');
      const before = (await readdir(path.dirname(file))).sort();
      const created = await run(['create', file, output, '--no-pdf']);
      expect(created.code).toBe(1);
      expect(created.stderr).toBe(linted.stderr);
      expect((await readdir(path.dirname(file))).sort()).toEqual(before);
    },
    30_000,
  );

  test.openspec('[SDX-MDOC-ALLERR-02] the first error found stays the error code message and details')(
    'Scenario: the library error keeps the first error found as its code, message and details and lists every issue',
    async () => {
      const error = loweringError(REPRO);
      expect(error).toBeInstanceOf(CreationValidationError);
      expect(error).toBeInstanceOf(DocxMarkdocError);
      // The checks run block by block, then the document-wide ones: the HTML on line 10 is found first.
      expect(error!.code).toBe('UNSUPPORTED_HTML');
      expect(error!.message).toMatch(/^HTML is not supported .* \(line 10\)$/u);
      expect(error!.details).toEqual({ line: 10 });
      expect(codes(error)).toEqual([['XREF_UNKNOWN_ID', 8], ['UNSUPPORTED_HTML', 10], ['UNSUPPORTED_CREATION_SYNTAX', 12]]);
      // Each issue's message is its own, without the line suffix the CLI adds back.
      expect(error!.issues.every((issue) => !/\(line \d+\)$/u.test(issue.message))).toBe(true);
      expect(error!.notRun).toEqual([]);

      await expect(lintCreationSource(await sourceFile(REPRO))).rejects.toMatchObject({ code: 'UNSUPPORTED_HTML', issues: error!.issues });
      await expect(createDocumentFromMarkdoc(REPRO)).rejects.toMatchObject({ code: 'UNSUPPORTED_HTML', issues: error!.issues });

      // A source with one error prints exactly the line it always printed.
      const single = loweringError('# Agreement\n\nSome <b>bold</b> text.\n');
      expect(single!.issues).toHaveLength(1);
      expect(formatCliError(single, false)).toBe(`ERROR UNSUPPORTED_HTML: ${single!.message}`);
    },
  );

  test.openspec('[SDX-MDOC-ALLERR-03] frontmatter body and structure errors are all reported')(
    'Scenario: every bad frontmatter line, body error and page-break or section error is reported, frontmatter first',
    async () => {
      const source = [
        '---',
        'titel: Agreement',
        'fill-ins: square',
        'date: yesterday',
        '---',
        '# Agreement',
        '',
        '{% page-break /%}',
        '',
        '{% page-break /%}',
        '',
        '- one {% #bullet-one %}',
        '- two <i>',
        '- three',
        '',
        '{% center %}{% fill %}{% /fill %}{% /center %}',
        '',
        'See {% xref to="bullet-one" /%} and {% xref to="nowhere" /%}.',
        '',
      ].join('\n');
      const error = loweringError(source);
      expect(codes(error)).toEqual([
        // The unknown key's message names its line; each value error ends with its line (#1830).
        ['UNSUPPORTED_CREATION_FRONTMATTER', undefined],
        ['UNSUPPORTED_CREATION_FRONTMATTER', 3],
        ['UNSUPPORTED_CREATION_FRONTMATTER', 4],
        ['DUPLICATE_PAGE_BREAK', 10],
        ['UNSUPPORTED_HTML', 13],
        ['INVALID_FILL_IN', 16],
        ['XREF_TARGET_NOT_NUMBERED', 18],
        ['XREF_UNKNOWN_ID', 18],
      ]);
      // The frontmatter lines in their order: the unknown key (with its likely meaning), then each bad value.
      expect(error!.issues[0]!.message).toMatch(/^Unsupported frontmatter line 2: 'titel: Agreement'\. Did you mean 'title'\?/u);
      expect(error!.issues[1]!.message).toMatch(/^fill-ins must be markup or brackets, got 'square'\./u);
      expect(error!.issues[2]!.message).toMatch(/^date must be YYYY-MM-DD/u);
      // fill-ins failed, so the bracket checks did not run, and the error says so.
      expect(error!.notRun.map((entry) => entry.message)).toEqual([expect.stringMatching(/^fill-ins could not be read/u)]);
      // The CLI prints each issue on its line, then the note.
      const printed = lines(formatCliError(error, false));
      expect(printed).toHaveLength(9);
      expect(printed[3]).toMatch(/^ERROR DUPLICATE_PAGE_BREAK: Two consecutive \{% page-break \/%\} tags\. \(line 10\)$/u);
      expect(printed[8]).toMatch(/^NOTE CREATION_CHECKS_NOT_RUN: fill-ins could not be read/u);

      // parseCreationFrontmatter, part of the library API, throws every bad line too.
      let thrown: unknown;
      try {
        parseCreationFrontmatter('titel: Agreement\nfill-ins: square\ndate: yesterday');
      } catch (caught) {
        thrown = caught;
      }
      expect(thrown).toBeInstanceOf(CreationValidationError);
      expect((thrown as CreationValidationError).code).toBe('UNSUPPORTED_CREATION_FRONTMATTER');
      expect((thrown as CreationValidationError).message).toMatch(/^Unsupported frontmatter line 2/u);
      expect((thrown as CreationValidationError).issues).toHaveLength(3);
    },
  );

  test.openspec('[SDX-MDOC-ALLERR-04] a Markdoc parse error stops the later checks and says so')(
    'Scenario: a Markdoc parse error is reported with a note that the grammar checks did not run, and nothing is guessed',
    async () => {
      const source = [
        '---',
        'titel: Agreement',
        '---',
        '# Agreement',
        '',
        '{% center %}Unclosed',
        '',
        'Some <b>bold</b> text.',
        '',
      ].join('\n');
      const error = loweringError(source, { scanBareReferences: true });
      const found = codes(error).map(([code]) => code);
      expect(found[0]).toBe('UNSUPPORTED_CREATION_FRONTMATTER');
      expect(found.slice(1).length).toBeGreaterThan(0);
      expect(found.slice(1).every((code) => code === 'INVALID_CREATION_MARKDOC')).toBe(true);
      // The HTML after the unclosed tag is not checked: the tree it sits in is not the one the author meant.
      expect(found).not.toContain('UNSUPPORTED_HTML');
      expect(error!.notRun.map((entry) => entry.message)).toEqual([
        expect.stringMatching(/^Markdoc could not parse the source, so the creation grammar checks did not run/u),
        expect.stringMatching(/^The plain-text reference scan .* did not run/u),
      ]);
      const file = await sourceFile(source);
      const linted = await run(['validate', '--create', file]);
      expect(linted.code).toBe(1);
      expect(lines(linted.stderr).at(-1)).toMatch(/^NOTE CREATION_CHECKS_NOT_RUN: Markdoc could not parse the source/u);
    },
  );

  test.openspec('[SDX-MDOC-ALLERR-05] a check that depends on an earlier one stops and one bad thing gives one error')(
    'Scenario: dependent checks stop for their node, so one problem is reported once and not again as its consequences',
    async () => {
      // An xref whose own options are wrong is reported once, not again as naming no target.
      expect(codes(loweringError('# A\n\nSee {% xref to="nowhere" show="title" /%}.\n'))).toEqual([['INVALID_CROSS_REFERENCE', 3]]);
      // An xref with a malformed id is reported once.
      expect(codes(loweringError('# A\n\nSee {% xref to="Bad_Id" /%}.\n'))).toEqual([['INVALID_CROSS_REFERENCE', 3]]);
      // An id refused for where it stands is not reported again by the xref that names it.
      expect(codes(loweringError('# A\n\nA paragraph. {% #para %}\n\nSee {% xref to="para" /%}.\n'))).toEqual([['ID_PLACEMENT', 3]]);
      // A footnote without an id is refused once, and pairs with nothing.
      expect(codes(loweringError('# A\n\n{% footnote %}Note.{% /footnote %}\n'))).toEqual([['INVALID_FOOTNOTE', 3]]);
      // A run-in paragraph with a bad level takes no place in the outline, so the section after it is not refused.
      expect(codes(loweringError('# A\n\n{% run-in-paragraph level="chapter" heading="One" %}Text.{% /run-in-paragraph %}\n\n{% run-in-paragraph level="article" heading="Two" %}Text.{% /run-in-paragraph %}\n\n{% run-in-paragraph level="section" heading="Three" %}Text.{% /run-in-paragraph %}\n')))
        .toEqual([['INVALID_RUN_IN_PARAGRAPH', 3]]);
      // A heading level past ### is refused once, under heading numbers too.
      expect(codes(loweringError('---\nheading-numbers: legal\n---\n# A\n\n## One\n\n#### Deep\n'))).toEqual([['UNSUPPORTED_HEADING_LEVEL', 8]]);
      // One text run with HTML in it is one error; the next paragraph is checked on its own.
      expect(codes(loweringError('# A\n\nSome <b>bold</b> and <i>italic</i>.\n\nMore <u>text</u>.\n'))).toEqual([['UNSUPPORTED_HTML', 3], ['UNSUPPORTED_HTML', 5]]);
      // Sibling tags in one paragraph are checked on their own: each bad xref is reported.
      const twoXrefs = loweringError('# A\n\n1. Item {% #item %}\n\nSee {% xref to="item" show="wrong" /%} and {% xref to="item" format="wrong" /%}.\n');
      expect(twoXrefs!.issues.map((issue) => issue.message)).toEqual([
        expect.stringMatching(/show must be "number" or "text", got "wrong"/u),
        expect.stringMatching(/format must be "section", got "wrong"/u),
      ]);
      // An empty fill-in is one error, not also an empty block; a bad tag's text is not checked again.
      expect(codes(loweringError('# A\n\n{% fill %}{% /fill %}\n'))).toEqual([['INVALID_FILL_IN', 3]]);
      // A footnote reference refused where it sits is not paired; the ordinary one still is.
      expect(codes(loweringError('# A\n\nText{% fnref id="gone" /%} and {% literal %}x{% fnref id="inside" /%}{% /literal %}.\n')))
        .toEqual([['INVALID_FOOTNOTE', 3], ['FOOTNOTE_REFERENCE_WITHOUT_BODY', 3]]);
      // A footnote body whose one reference was refused where it sits is not also reported as never referenced.
      expect(codes(loweringError('# A\n\nText {% literal %}x{% fnref id="inside" /%}{% /literal %}.\n\n{% footnote id="inside" %}\nNote.\n{% /footnote %}\n')))
        .toEqual([['INVALID_FOOTNOTE', 3]]);
      // A bracket count missing a failed text run judges no later bracket: one HTML error, no unmatched ']'.
      expect(codes(loweringError('---\nfill-ins: brackets\n---\n# A\n\n<b> [**label**]\n'))).toEqual([['UNSUPPORTED_HTML', 6]]);
      // A lone page break is one problem: dangling, not also an empty document.
      expect(codes(loweringError('{% page-break /%}\n'))).toEqual([['DANGLING_PAGE_BREAK', 1]]);
      expect(codes(loweringError(''))).toEqual([['EMPTY_CREATION_DOCUMENT', undefined]]);
      // A page break the grammar refused is not also read as a dangling one.
      expect(codes(loweringError('{% page-break extra=true /%}\n'))).toEqual([['UNSUPPORTED_CREATION_ATTRIBUTE', 1]]);
      // A text xref the grammar refuses does not also refuse a comment on its target.
      const refusedText = loweringError('---\nnotes: comments\n---\n# A {% #target %}{% ntd id="c" %}Heading{% /ntd %}\n\n{% rationale for="c" visibility="external-facing" %}Why.{% /rationale %}\n\nSee {% xref to="target" show="text" number="bare" /%}.\n');
      expect(codes(refusedText).map(([code]) => code)).toEqual(['INVALID_CROSS_REFERENCE']);
      // Nor does one refused only for where it sits (under bold), for an attribute, or inside a link the walk refuses.
      const boldText = loweringError('---\nnotes: comments\n---\n# A {% #target %}{% ntd id="c" %}Heading{% /ntd %}\n\n{% rationale for="c" visibility="external-facing" %}Why.{% /rationale %}\n\nSee **{% xref to="target" show="text" /%}**.\n');
      expect(codes(boldText).map(([code]) => code)).toEqual(['INVALID_CROSS_REFERENCE']);
      const notedTarget = '---\nnotes: comments\n---\n# A {% #target %}{% ntd id="c" %}Heading{% /ntd %}\n\n{% rationale for="c" visibility="external-facing" %}Why.{% /rationale %}\n\n';
      expect(codes(loweringError(`${notedTarget}See {% xref to="target" show="text" extra="bad" /%}.\n`)).map(([code]) => code)).toEqual(['UNSUPPORTED_CREATION_ATTRIBUTE']);
      expect(codes(loweringError(`${notedTarget}See [the {% xref to="target" show="text" /%}](https://example.com).\n`)).map(([code]) => code)).toEqual(['UNSUPPORTED_CREATION_SYNTAX']);
      // Nor one the grammar never reaches, in a refused block; a text xref the grammar accepts still refuses the comment.
      expect(codes(loweringError(`${notedTarget}#### Deep {% xref to="target" show="text" /%}\n`))).toEqual([['UNSUPPORTED_HEADING_LEVEL', 8]]);
      expect(codes(loweringError(`${notedTarget}See {% xref to="target" show="text" /%}.\n`)).map(([code]) => code)).toEqual(['INVALID_NTD']);
      // A literal heading number whose id collides is one error; the other headings keep their numbers and ids.
      expect(codes(loweringError('---\nheading-numbers: legal\n---\n# Agreement\n\n## ARTICLE I Intro\n\n## ARTICLE II Terms\n\nSee {% xref to="art-1" /%}.\n\n1. A clause. {% #art-2 %}\n\nSome <b>bold</b>.\n')))
        .toEqual([['DUPLICATE_ID', 8], ['UNSUPPORTED_HTML', 14]]);
      // A text xref refused against its target does not refuse a comment on it either.
      expect(codes(loweringError('# Agreement\n\n1. {% ntd id="c" %}First{% /ntd %} {% xref to="other" /%}. {% #target %}\n2. Second. {% #other %}\n\n{% rationale for="c" visibility="external-facing" %}Why.{% /rationale %}\n\nSee {% xref to="target" show="text" /%}.\n')).map(([code]) => code))
        .toEqual(['XREF_TEXT_TARGET_UNSUPPORTED']);
      // A reference to an id two targets claim is not checked against either.
      expect(codes(loweringError('---\nheading-numbers: legal\n---\n# Agreement\n\n## ARTICLE I Terms\n\nSee {% xref to="art-1" /%}.\n\n1. A clause. {% #art-1 %}\n'))).toEqual([['DUPLICATE_ID', 6]]);
      // Id collisions do not hold back a literal number on another heading; any other error defers it, with a note.
      const literal = '---\nheading-numbers: legal\n---\n# Agreement\n\n## ARTICLE I First\n\n## ARTICLE II Second\n\n## ARTICLE V Third\n\n## ARTICLE IV Fourth\n\nSee {% xref to="art-4" /%}.\n\n1. Alpha. {% #art-1 %}\n2. Beta. {% #art-2 %}\n';
      expect(codes(loweringError(literal))).toEqual([['DUPLICATE_ID', 6], ['DUPLICATE_ID', 8], ['HEADING_NUMBER_MISMATCH', undefined]]);
      const deferred = loweringError(`${literal}\nSome <b>bold</b>.\n`);
      expect(codes(deferred).map(([code]) => code)).toEqual(['DUPLICATE_ID', 'DUPLICATE_ID', 'UNSUPPORTED_HTML']);
      expect(deferred!.notRun.map((entry) => entry.message)).toEqual([expect.stringMatching(/literal number/u)]);
      // A redundant break before a section and an empty section are two problems: fixing either leaves the other.
      expect(codes(loweringError('{% page-break /%}\n\n{% section /%}\n\nBody.\n'))).toEqual([['PAGE_BREAK_BEFORE_SECTION', 3], ['EMPTY_CREATION_SECTION', 3]]);
      expect(codes(loweringError('Body.\n\n{% section /%}\n\n{% page-break /%}\n\n{% section /%}\n\nNext.\n'))).toEqual([['PAGE_BREAK_BEFORE_SECTION', 7], ['EMPTY_CREATION_SECTION', 7]]);
      // A frontmatter footer that failed is not reported again as missing by footer-align.
      expect(codes(loweringError('---\nfooter:\nfooter-align: left\n---\n# A\n'))).toEqual([['UNSUPPORTED_CREATION_FRONTMATTER', 2]]);
      // A running-text rule is skipped only for the keys it reads: a bad header-align leaves footer-align's need checked.
      const running = loweringError('---\nheader-align: nowhere\nfooter-align: right\n---\n# A\n');
      expect(running!.issues.map((issue) => issue.message)).toEqual([
        expect.stringMatching(/^header-align must be left, center or right, got 'nowhere'\./u),
        expect.stringMatching(/^footer-align needs footer text/u),
      ]);
    },
  );

  test.openspec('[SDX-MDOC-ALLERR-06] a frontmatter value later checks depend on stops them and says so')(
    'Scenario: an unreadable heading-numbers or notes line stops the checks that depend on it, with a note',
    async () => {
      const numbered = [
        '---',
        'heading-numbers: lgeal',
        '---',
        '# Agreement',
        '',
        '## Services {% #art-services %}',
        '',
        'See {% xref to="art-services" /%} and {% xref to="nowhere" /%}.',
        '',
        'Some <b>bold</b> text.',
        '',
      ].join('\n');
      const error = loweringError(numbered);
      // Not XREF_TARGET_NOT_NUMBERED: whether the heading is numbered is unknown. An unknown id is still reported.
      expect(codes(error)).toEqual([['UNSUPPORTED_CREATION_FRONTMATTER', 2], ['XREF_UNKNOWN_ID', 8], ['UNSUPPORTED_HTML', 10]]);
      expect(error!.notRun.map((entry) => entry.message)).toEqual([expect.stringMatching(/^heading-numbers could not be read/u)]);
      // A misspelt key the check takes for heading-numbers counts too.
      expect(codes(loweringError(numbered.replace('heading-numbers: lgeal', 'heading-number: legal'))).map(([code]) => code))
        .toEqual(['UNSUPPORTED_CREATION_FRONTMATTER', 'XREF_UNKNOWN_ID', 'UNSUPPORTED_HTML']);

      const notes = [
        '---',
        'notes: margin',
        '---',
        '# Agreement',
        '',
        'Deliver within {% ntd id="term" %}30 days{% /ntd %}.',
        '',
        '{% rationale for="term" visibility="external-facing" %}Confirm the period.{% /rationale %}',
        '',
        'Some <b>bold</b> text.',
        '',
      ].join('\n');
      const notesError = loweringError(notes);
      expect(codes(notesError)).toEqual([['UNSUPPORTED_CREATION_FRONTMATTER', 2], ['UNSUPPORTED_HTML', 10]]);
      expect(notesError!.notRun.map((entry) => entry.message)).toEqual([expect.stringMatching(/^notes could not be read, so the notes to draft were not checked/u)]);
    },
  );

  test.openspec('[SDX-MDOC-ALLERR-07] notes to draft that fail leave the rest of the source checked')(
    'Scenario: a note-to-draft error is reported with the independent errors in the rest of the source',
    async () => {
      const source = [
        '# Agreement',
        '',
        'Deliver within {% ntd id="term" %}30 days{% /ntd %}.',
        '',
        '{% rationale for="other" visibility="external-facing" %}Confirm the period.{% /rationale %}',
        '',
        'Some <b>bold</b> text.',
        '',
        'See {% xref to="nowhere" /%}.',
        '',
      ].join('\n');
      const error = loweringError(source);
      // Every note error is reported (#1829): the anchor with no rationale as well as the rationale naming no anchor.
      expect(codes(error)).toEqual([['NTD_WITHOUT_RATIONALE', 3], ['ORPHAN_RATIONALE', 5], ['UNSUPPORTED_HTML', 7], ['XREF_UNKNOWN_ID', 9]]);
      expect(error!.code).toBe('ORPHAN_RATIONALE');
      expect(error!.notRun).toEqual([]);
      // An anchor without text is one error: its paragraph is not reported again as empty once the notes are set aside.
      // An anchor whose only text is an xref keeps the xref, which is still checked.
      expect(codes(loweringError('# A\n\n{% ntd id="a" %}{% xref to="missing" /%}{% /ntd %}\n')).map(([code]) => code)).toContain('XREF_UNKNOWN_ID');
      expect(codes(loweringError('# A\n\n{% ntd id="empty" %}{% /ntd %}\n\n{% rationale for="empty" visibility="external-facing" %}Note.{% /rationale %}\n')))
        .toEqual([['INVALID_NTD', 3]]);
    },
  );

  test.openspec('[SDX-MDOC-ALLERR-08] bare-reference flags keep their behaviour and say when the scan did not run')(
    'Scenario: --warn-on-bare-xref and --fail-on-bare-xref behave as before on a clean source and note the scan on a failing one',
    async () => {
      const clean = [
        '---',
        'heading-numbers: legal',
        '---',
        '# Agreement',
        '',
        '## Services {% #art-services %}',
        '',
        '### Delivery {% #sec-delivery %}',
        '',
        'As set out in Section 1.01, and see {% xref to="sec-delivery" /%}.',
        '',
      ].join('\n');
      const cleanFile = await sourceFile(clean);
      const plain = await run(['validate', '--create', cleanFile]);
      expect(plain.code).toBe(0);
      expect(plain.stderr).toBe('');
      const warned = await run(['validate', '--create', cleanFile, '--warn-on-bare-xref']);
      expect(warned.code).toBe(0);
      expect(lines(warned.stderr)).toEqual([expect.stringMatching(/^warning XREF_BARE_TEXT: .* \(line 10\)$/u)]);
      const failing = await run(['validate', '--create', cleanFile, '--fail-on-bare-xref']);
      expect(failing.code).toBe(1);
      expect(lines(failing.stderr)).toEqual([expect.stringMatching(/^ERROR XREF_BARE_TEXT: .* \(line 10\)$/u)]);

      // With errors, the scan cannot run; the errors are reported and the note says so. Without a flag, no note.
      const broken = await sourceFile(`${clean}\nSome <b>bold</b> text.\n`);
      const withFlag = await run(['validate', '--create', broken, '--fail-on-bare-xref']);
      expect(withFlag.code).toBe(1);
      expect(lines(withFlag.stderr)).toEqual([
        expect.stringMatching(/^ERROR UNSUPPORTED_HTML: .* \(line 12\)$/u),
        expect.stringMatching(/^NOTE CREATION_CHECKS_NOT_RUN: The plain-text reference scan/u),
      ]);
      const withoutFlag = await run(['validate', '--create', broken]);
      expect(lines(withoutFlag.stderr)).toEqual([expect.stringMatching(/^ERROR UNSUPPORTED_HTML: .* \(line 12\)$/u)]);
      // create prints the same lines as validate --create, the note included, for either flag.
      const out = path.join(await scratchDir(), 'out');
      const created = await run(['create', broken, out, '--no-pdf', '--warn-on-bare-xref']);
      const validated = await run(['validate', '--create', broken, '--warn-on-bare-xref']);
      expect(created.code).toBe(1);
      expect(created.stderr).toBe(validated.stderr);
      expect(lines(created.stderr)[1]).toMatch(/^NOTE CREATION_CHECKS_NOT_RUN: The plain-text reference scan/u);
    },
    30_000,
  );
});

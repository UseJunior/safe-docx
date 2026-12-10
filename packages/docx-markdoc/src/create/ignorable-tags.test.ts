import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { afterEach, describe, expect } from 'vitest';
import { parseXml, serializeXml } from '@usejunior/docx-core';
import { testAllure } from '../../../docx-core/src/testing/allure-test.js';
import { creationGrammarHelp } from '../cli-help.js';
import { runCli } from '../cli-run.js';
import { formatPullReport } from './cli-pull.js';
import { lintCreationSource } from './cli-create.js';
import { createDocumentFromMarkdoc } from './create.js';
import { removeIgnorableTags } from './ignorable-tags.js';
import { lowerCreationMarkdoc } from './lower.js';
import { comparePdfWords, projectSourceText } from './oracle.js';
import { pullCreationEdits } from './pull.js';

const TEST_FEATURE = 'add-created-ignorable-tags';
const test = testAllure.epic('DOCX Markdoc').withLabels({
  feature: TEST_FEATURE,
  story: 'Issue 1800 ignorable x- tags in creation sources',
  severity: 'critical',
});

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

/** The issue's sample. */
const SAMPLE = [
  '# Sample Supply Agreement',
  '',
  '{% x-source-page n=12 file="precedent-a" /%}',
  '',
  'The Buyer may place orders. {% x-source-page n=13 /%}Each order is binding once accepted.',
  '',
  '1. Delivery is DAP. {% x-reviewed by="tooling" /%}',
  '',
].join('\n');

/** The sample with the tags removed by hand, the block tag's line with them. */
const SAMPLE_WITHOUT_TAGS = [
  '# Sample Supply Agreement',
  '',
  'The Buyer may place orders. Each order is binding once accepted.',
  '',
  '1. Delivery is DAP.',
  '',
].join('\n');

/**
 * A synthetic agreement with ignorable tags at block level, inline, in the title and numbered headings (before a
 * literal number's text and beside an id), in a plain-text reference auto-xref links, in a footnote, a list item, a
 * table cell, a note-to-draft anchor and its rationale, self-closing and paired, inline and around whole blocks.
 */
const EVERYWHERE = [
  '---',
  'heading-numbers: legal',
  'auto-xref: true',
  'x-version: 2',
  '---',
  '# Sample Supply Agreement {% x-title-check /%}',
  '',
  '{% toc /%}',
  '',
  '{% x-source-page n=1 file="precedent-a" /%}',
  '',
  '## ARTICLE I — Definitions {% x-source-page n=2 /%}',
  '',
  '### Section 1.01 {% x-reviewed /%}Defined Terms.',
  '',
  'Terms used in Section {% x-ref-check /%}2.01 have the meanings given here.{% fnref id="n1" /%}',
  '',
  '{% footnote id="n1" %}',
  'See Section 2.01 {% x-note-source n=4 /%} for the {% x-span %}order{% /x-span %} process.',
  '{% /footnote %}',
  '',
  '## ARTICLE II — Supply',
  '',
  '### Section 2.01 Orders. {% x-reviewed by="tooling" /%} {% #orders %}',
  '',
  '{% x-block from="precedent-b" %}',
  'The Buyer may place {% ntd id="q" %}orders {% x-anchor-note /%}at any time{% /ntd %} under {% xref to="orders" /%}.',
  '',
  '{% rationale for="q" visibility="external-facing" %}',
  'Confirm {% x-rationale-source /%} the ordering window.',
  '{% /rationale %}',
  '{% /x-block %}',
  '',
  '1. Delivery is DAP. {% x-reviewed by="tooling" /%}',
  '{% x-between-items /%}',
  '2. {% x-risk level=2 %}Risk passes on delivery.{% /x-risk %}',
  '',
  '{% table %}',
  '* Party {% x-cell n=1 /%}',
  '* Address',
  '---',
  '* {% x-cell %}Acme Manufacturing, Inc.{% /x-cell %}',
  '* Attention: Jane Doe {% x-cell n=2 /%}',
  '{% /table %}',
  '',
].join('\n');

/** {@link EVERYWHERE} with each tag removed by hand, as the README's rule says. */
const EVERYWHERE_WITHOUT_TAGS = [
  '---',
  'heading-numbers: legal',
  'auto-xref: true',
  'x-version: 2',
  '---',
  '# Sample Supply Agreement',
  '',
  '{% toc /%}',
  '',
  '## ARTICLE I — Definitions',
  '',
  '### Section 1.01 Defined Terms.',
  '',
  'Terms used in Section 2.01 have the meanings given here.{% fnref id="n1" /%}',
  '',
  '{% footnote id="n1" %}',
  'See Section 2.01 for the order process.',
  '{% /footnote %}',
  '',
  '## ARTICLE II — Supply',
  '',
  '### Section 2.01 Orders. {% #orders %}',
  '',
  'The Buyer may place {% ntd id="q" %}orders at any time{% /ntd %} under {% xref to="orders" /%}.',
  '',
  '{% rationale for="q" visibility="external-facing" %}',
  'Confirm the ordering window.',
  '{% /rationale %}',
  '',
  '1. Delivery is DAP.',
  '',
  '2. Risk passes on delivery.',
  '',
  '{% table %}',
  '* Party',
  '* Address',
  '---',
  '* Acme Manufacturing, Inc.',
  '* Attention: Jane Doe',
  '{% /table %}',
  '',
].join('\n');

/** Every part of a package as text, by name. */
async function parts(docx: Buffer): Promise<Record<string, string>> {
  const zip = await JSZip.loadAsync(docx);
  const out: Record<string, string> = {};
  for (const name of Object.keys(zip.files).sort()) if (!zip.files[name]!.dir) out[name] = await zip.files[name]!.async('string');
  return out;
}

async function failure(source: string): Promise<{ code?: string; message: string; details?: unknown }> {
  const error = await createDocumentFromMarkdoc(source).then(() => undefined, (caught: { code?: string; message: string; details?: unknown }) => caught);
  expect(error, source).toBeDefined();
  return error!;
}

async function run(argv: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  let stdout = '';
  let stderr = '';
  const code = await runCli(argv, { stdout: (text) => { stdout += text; }, stderr: (text) => { stderr += text; } });
  return { code, stdout, stderr };
}

/** Replace the text of the first w:t that reads `from`. */
async function editText(docx: Buffer, from: string, to: string): Promise<Buffer> {
  const zip = await JSZip.loadAsync(docx);
  const document = parseXml(await zip.file('word/document.xml')!.async('string'));
  const text = Array.from(document.getElementsByTagNameNS(W, 't')).find((node) => node.textContent === from);
  expect(text, from).toBeDefined();
  text!.textContent = to;
  zip.file('word/document.xml', serializeXml(document));
  return zip.generateAsync({ type: 'nodebuffer' });
}

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});
async function scratchDir(): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), 'mdoc-xtags-'));
  directories.push(directory);
  return directory;
}

describe('ignorable x- tags in creation sources (#1800)', () => {
  test.openspec('[SDX-MDOC-XTAG-01] the issue sample builds byte-identical to the source without its x- tags')(
    'Scenario: the issue sample builds byte-identical to the source without its x- tags',
    async () => {
      const created = await createDocumentFromMarkdoc(SAMPLE);
      const without = await createDocumentFromMarkdoc(SAMPLE_WITHOUT_TAGS);
      expect(created.certificate.passed).toBe(true);
      expect(created.readback.paragraphs).toEqual(['Sample Supply Agreement', 'The Buyer may place orders. Each order is binding once accepted.', 'Delivery is DAP.']);
      // No empty paragraph where the block-level tag stood: the same parts, byte for byte.
      expect(await parts(created.docx)).toEqual(await parts(without.docx));
      expect(created.docx.equals(without.docx)).toBe(true);
      // The certificate still records the source as given.
      expect(created.certificate.sourceSha256).not.toBe(without.certificate.sourceSha256);
      expect(removeIgnorableTags(SAMPLE)).toEqual({
        source: ['# Sample Supply Agreement', '', '', '', 'The Buyer may place orders. Each order is binding once accepted.', '', '1. Delivery is DAP.', ''].join('\n'),
        removed: 3,
      });
    },
  );

  test.openspec('[SDX-MDOC-XTAG-02] the whitespace around a removed tag follows one rule and line numbers are kept')(
    'Scenario: the whitespace around a removed tag follows one rule and line numbers are kept',
    async () => {
      const removed = (source: string) => removeIgnorableTags(source).source;
      // After a space or at the start of a line, a tag takes the spaces after it; at the end of its line, those before.
      expect(removed('word {% x-a /%}word\n')).toBe('word word\n');
      expect(removed('word {% x-a /%} word\n')).toBe('word word\n');
      expect(removed('word {% x-a /%}\t  word\n')).toBe('word word\n');
      expect(removed('word{% x-a /%} word\n')).toBe('word word\n');
      expect(removed('word{% x-a /%}word\n')).toBe('wordword\n');
      expect(removed('{% x-a /%} Word\n')).toBe('Word\n');
      expect(removed('word {% x-a /%}\nnext\n')).toBe('word\nnext\n');
      expect(removed('word {% x-a /%}  \nnext\n')).toBe('word  \nnext\n');
      expect(removed('word {% x-a /%} {% x-b /%} word\n')).toBe('word word\n');
      expect(removed('a {% x-b %} kept {% /x-b %} b\n')).toBe('a kept b\n');
      expect(removed('a {% x-b %}kept{% /x-b %}b\n')).toBe('a keptb\n');
      // A lone backtick is text: a code span never reaches past its paragraph.
      expect(removed('It`s {% x-a /%}here.\n\nNext ` mark {% x-b /%}here.\n')).toBe('It`s here.\n\nNext ` mark here.\n');
      // A line that held only tags, next to a blank line, is left empty; between two lines of text it is joined to
      // them and an empty line goes after their block, so later blocks keep their lines. CRLF endings are kept.
      expect(removed('Para one.\n\n  {% x-a /%} {% x-b n=1 /%}\nPara two.\n')).toBe('Para one.\n\n\nPara two.\n');
      expect(removed('Para one.\n  {% x-a /%} {% x-b n=1 /%}\nPara two.\n\n## Next\n')).toBe('Para one.\nPara two.\n\n\n## Next\n');
      expect(removed('Para one.\r\n{% x-a /%}\r\nPara two.\r\n')).toBe('Para one.\r\nPara two.\r\n\r\n');
      expect(removed('## Heading\n{% x-a /%}\nText.\n')).toBe('## Heading\n\nText.\n');
      expect(removed('A {% x-a\r\n n=1 /%} B\r\n')).toBe('A \r\nB\r\n');
      // Each of these builds exactly as the source the rule gives.
      for (const source of ['Before {% x-a /%}word after.\n', 'Before {% x-a /%} word after.\n', 'Before{% x-a /%}word.\n', 'One.\n{% x-a /%}\nTwo.\n', '- First\n  {% x-a %}\n  Second\n  {% /x-a %}\n']) {
        expect((await createDocumentFromMarkdoc(source)).docx.equals((await createDocumentFromMarkdoc(removed(source))).docx), source).toBe(true);
      }
      expect((await createDocumentFromMarkdoc('Before {% x-a /%} word after.\n')).readback.paragraphs).toEqual(['Before word after.']);
      // A tag line inside a paragraph or a list item leaves it one paragraph, as the source without the line reads.
      expect((await createDocumentFromMarkdoc('One.\n{% x-a /%}\nTwo.\n')).readback.paragraphs).toEqual(['One. Two.']);
      expect((await createDocumentFromMarkdoc('- First\n  {% x-a %}\n  Second\n  {% /x-a %}\n')).readback.paragraphs).toEqual(['First Second']);
      // Where joining would change how the source reads (two quotes either side of the line would become one), the
      // line is left empty instead.
      expect(removed('> A\n{% x-a /%}\n> B\n')).toBe('> A\n\n> B\n');
      expect((await createDocumentFromMarkdoc('> A\n{% x-a /%}\n> B\n')).readback.paragraphs).toEqual(['A', 'B']);
      // So is a line whose join would make a list's "2." text of the paragraph before it.
      expect(removed('Para.\n{% x-a /%}\n2. Item.\n')).toBe('Para.\n\n2. Item.\n');
      // Backticks in two headings are text, not a code span across them.
      expect((await createDocumentFromMarkdoc('## A ` {% x-a /%}\n## B `\n')).readback.paragraphs).toEqual(['A `', 'B `']);

      // An error after a tag is reported on its line in the source as written.
      const late = await failure(['# Agreement', '', '{% x-a /%}', '', 'Text {% x-b /%} here.', '', '{% fnref id="missing" /%}', ''].join('\n'));
      expect(late.message).toContain('line 7');
    },
  );

  test.openspec('[SDX-MDOC-XTAG-03] x- tags are accepted everywhere text is and every reader of the source sets them aside')(
    'Scenario: x- tags are accepted everywhere text is and every reader of the source sets them aside',
    async () => {
      const options = { notes: { mode: 'comments' as const }, warnOnBareXref: true };
      const created = await createDocumentFromMarkdoc(EVERYWHERE, options);
      const without = await createDocumentFromMarkdoc(EVERYWHERE_WITHOUT_TAGS, options);
      expect(created.certificate.passed).toBe(true);
      expect(await parts(created.docx)).toEqual(await parts(without.docx));
      expect(created.docx.equals(without.docx)).toBe(true);
      expect(created.readback.paragraphs).toContain('Delivery is DAP.');
      expect(created.readback.paragraphs).toContain('Risk passes on delivery.');
      expect(created.readback.paragraphs).toContain('Acme Manufacturing, Inc.');
      expect(created.readback.paragraphs).toContain('The Buyer may place orders at any time under Section 2.01.');
      expect(created.readback.footnotes.map((note) => note.join('').trim())).toEqual(['See Section 2.01 for the order process.']);
      expect(created.readback.tableOfContents?.entries.map((entry) => entry.text)).toEqual(['ARTICLE I Definitions', 'Section 1.01 Defined Terms.', 'ARTICLE II Supply', 'Section 2.01 Orders.']);
      // auto-xref reads through a tag inside a reference: "Section {% x-… /%}2.01" links as "Section 2.01" does.
      const document = parseXml((await parts(created.docx))['word/document.xml']!);
      const instructions = Array.from(document.getElementsByTagNameNS(W, 'instrText')).map((node) => node.textContent ?? '');
      expect(instructions.filter((instruction) => instruction.trim().startsWith('REF ')).length).toBeGreaterThanOrEqual(2);
      expect(created.lowering.autoCrossReferences).toEqual(without.lowering.autoCrossReferences);
      expect(created.lowering.bareReferences).toEqual(without.lowering.bareReferences);
      // Without auto-xref, --warn-on-bare-xref reads through a tag the same way, on the source's own line.
      const bare = ['---', 'heading-numbers: legal', '---', '## Definitions', '', '### Terms', '', '{% x-a /%}', 'See Section {% x-b /%}1.01 for the terms.', ''].join('\n');
      expect(lowerCreationMarkdoc(bare, undefined, {}, { scanBareReferences: true }).bareReferences.map((warning) => [warning.line, warning.text])).toEqual([[9, 'Section 1.01']]);

      // The source oracle and the PDF word check expect the text without the tags.
      // Exactly as the source with the tags removed by the rule (its lines are the source's own), and, lines aside, as
      // the source written without them.
      const project = (source: string, skip = '') => JSON.stringify(projectSourceText(source, { reader: 'libreoffice', notes: options.notes }), (key, value: unknown) => (key === skip ? undefined : value));
      expect(project(EVERYWHERE)).toBe(project(removeIgnorableTags(EVERYWHERE).source));
      const withoutLines = (source: string) => project(source, 'line');
      expect(withoutLines(EVERYWHERE)).toBe(withoutLines(EVERYWHERE_WITHOUT_TAGS));
      const expected = projectSourceText(SAMPLE, { reader: 'libreoffice' });
      const page = 'Sample Supply Agreement\nThe Buyer may place orders. Each order is binding once accepted.\n1. Delivery is DAP.\n';
      expect(comparePdfWords(expected, [page]).passed).toBe(true);
      expect(comparePdfWords(expected, [page.replace('orders. Each', 'orders. x-source-page Each')]).passed).toBe(false);

      // The lowering reads the same blocks, and validate --create admits the source.
      expect(lowerCreationMarkdoc(EVERYWHERE, undefined, options.notes).projection).toEqual(lowerCreationMarkdoc(EVERYWHERE_WITHOUT_TAGS, undefined, options.notes).projection);
      const directory = await scratchDir();
      await writeFile(path.join(directory, 'everywhere.mdoc'), EVERYWHERE);
      await expect(lintCreationSource(path.join(directory, 'everywhere.mdoc'), { notes: options.notes })).resolves.toMatchObject({ valid: true });
      const cli = await run(['validate', '--create', path.join(directory, 'everywhere.mdoc')]);
      expect(cli.code).toBe(0);
      expect(JSON.parse(cli.stdout)).toMatchObject({ grammar: 'creation', valid: true });
    },
  );

  test.openspec('[SDX-MDOC-XTAG-04] a paired x- tag keeps its content and a malformed or misspelled tag still fails')(
    'Scenario: a paired x- tag keeps its content and a malformed or misspelled tag still fails',
    async () => {
      // The content of a paired tag is kept, formatting and tags inside it included.
      const paired = (await createDocumentFromMarkdoc('Keep {% x-a %}**every** word of {% xref to="h" show="text" /%}{% /x-a %} here.\n\n## Heading {% #h %}\n')).readback.paragraphs;
      expect(paired).toEqual(['Keep every word of Heading here.', 'Heading']);
      // Attributes are not checked beyond parsing as Markdoc.
      expect((await createDocumentFromMarkdoc('Text {% x-a n=1 flag=true list=[1, 2] map={a: "b"} note="%}" /%}here.\n')).readback.paragraphs).toEqual(['Text here.']);

      // A misspelled tag of the grammar does not start x-: still refused, inline and at block level.
      expect(await failure('See {% xreff to="a" /%}.\n')).toMatchObject({ code: 'UNSUPPORTED_CREATION_SYNTAX' });
      expect(await failure('{% xreff to="a" /%}\n')).toMatchObject({ code: 'UNSUPPORTED_CREATION_TAG' });
      // x- must be followed by an ASCII letter or digit; X- is admitted as for frontmatter keys.
      expect(await failure('Text {% x-_a /%}.\n')).toMatchObject({ code: 'UNSUPPORTED_CREATION_SYNTAX' });
      expect((await createDocumentFromMarkdoc('Text {% X-Note-1 /%}here.\n')).readback.paragraphs).toEqual(['Text here.']);

      // An unclosed or mismatched pair is a Markdoc parse error, not a tag to drop: nothing is removed.
      expect(removeIgnorableTags('Text {% x-a %}open.\n')).toEqual({ source: 'Text {% x-a %}open.\n', removed: 0 });
      expect(await failure('Text {% x-a %}open.\n')).toMatchObject({ message: expect.stringContaining('missing closing') });
      expect(await failure('Text {% x-a %}open.{% /x-b %}\n')).toMatchObject({ message: expect.stringContaining('missing') });
      expect(await failure('Text {% x-a n= /%} here.\n')).toBeDefined();

      // A removal that would change how the rest of the source reads removes nothing: text that would become
      // frontmatter or a link definition is never dropped.
      for (const source of ['{% x-a %}---\ntitle: Keep this text\n---{% /x-a %}\n\nBody.\n', '{% x-a /%} [word]: somewhere\n\nBody.\n']) {
        expect(removeIgnorableTags(source), source).toEqual({ source, removed: 0 });
        expect(await failure(source), source).toMatchObject({ code: 'IGNORABLE_TAG_UNREAD' });
      }

      // A tag Markdoc does not read (in an escape) is text; one the scan cannot place is reported, never dropped silently.
      expect((await createDocumentFromMarkdoc('Text \\{% x-a /%} stays.\n')).readback.paragraphs).toEqual(['Text {% x-a /%} stays.']);
      expect(removeIgnorableTags('Code `{% x-a /%}` here.\n').removed).toBe(0);
      // Markdoc reads a tag inside a code fence, which create refuses; the scan skips code, so it removes nothing.
      const indented = await failure('Text {% x-a /%}here.\n\n```\n{% x-b /%}\n```\n');
      expect(indented).toMatchObject({ code: 'IGNORABLE_TAG_UNREAD' });
      expect((indented as { issues?: { code: string }[] }).issues?.map((issue) => issue.code)).toContain('UNSUPPORTED_CREATION_SYNTAX');
    },
  );

  test.openspec('[SDX-MDOC-XTAG-05] pull leaves the tags out of a pulled source and says so')(
    'Scenario: pull leaves the tags out of a pulled source and says so',
    async () => {
      const base = await createDocumentFromMarkdoc(SAMPLE);
      expect(await pullCreationEdits({ source: SAMPLE, base, edited: base.docx })).toMatchObject({ complete: true, diagnostics: [], changes: [], ignorableTagsDropped: 0 });

      const edited = await editText(base.docx, 'Delivery is DAP.', 'Delivery is FCA.');
      const pulled = await pullCreationEdits({ source: SAMPLE, base, edited });
      expect(pulled.complete).toBe(true);
      expect(pulled.diagnostics).toEqual([]);
      expect(pulled.ignorableTagsDropped).toBe(3);
      expect(pulled.pulledSource).toBe(removeIgnorableTags(SAMPLE).source.replace('Delivery is DAP.', 'Delivery is FCA.'));
      expect((await createDocumentFromMarkdoc(pulled.pulledSource!)).docx.equals((await createDocumentFromMarkdoc(SAMPLE.replace('DAP', 'FCA'))).docx)).toBe(true);

      const report = { edited: 'edited.docx', source: 'sample.mdoc', certificate: 'sample.verification.json', changes: pulled.changes, diagnostics: pulled.diagnostics, complete: true, ignorableTagsDropped: 3 };
      const lines = formatPullReport(report, true).split('\n');
      expect(lines.filter((line) => line.startsWith('NOTE IGNORABLE_TAGS_NOT_CARRIED: 3 ignorable'))).toHaveLength(1);
      expect(formatPullReport({ ...report, ignorableTagsDropped: undefined }, true)).not.toContain('IGNORABLE_TAGS_NOT_CARRIED');
    },
  );

  test.openspec('[SDX-MDOC-XTAG-06] create --help names the ignorable tag namespace')(
    'Scenario: create --help names the ignorable tag namespace',
    async () => {
      const help = creationGrammarHelp().join('\n');
      expect(help).toContain('{% x-<name> ... /%}');
      expect(help).toContain('{% x-<name> %}...{% /x-<name> %}');
    },
  );
});

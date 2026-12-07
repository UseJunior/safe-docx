import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { afterEach, describe, expect } from 'vitest';
import { testAllure } from '../../../docx-core/src/testing/allure-test.js';
import { creationGrammarHelp } from '../cli-help.js';
import { runCli } from '../cli-run.js';
import { createDocumentFromMarkdoc } from './create.js';
import { lowerCreationMarkdoc } from './lower.js';
import { pullCreationEdits } from './pull.js';
import { parseCreationFrontmatter } from './validate.js';

const TEST_FEATURE = 'add-created-frontmatter-metadata-keys';
const test = testAllure.epic('DOCX Markdoc').withLabels({
  feature: TEST_FEATURE,
  story: 'Issue 1707 unrendered x- metadata keys in creation frontmatter',
  severity: 'critical',
});

/** The issue's repro, with its bookkeeping keys moved into the x- namespace. */
const WITH_METADATA = [
  '---',
  'title: Sample Services Agreement',
  'x-version: 3',
  'x-description: Placeholder agreement for testing',
  '---',
  '# Sample Services Agreement',
  '',
  'The Provider will provide the Services.',
  '',
].join('\n');
/** The same source without the two x- lines. */
const WITHOUT_METADATA = WITH_METADATA.replace('x-version: 3\n', '').replace('x-description: Placeholder agreement for testing\n', '');

async function failure(source: string): Promise<{ code?: string; message: string } | undefined> {
  return createDocumentFromMarkdoc(source).then(() => undefined, (caught: { code?: string; message: string }) => caught);
}

const scratch: string[] = [];
afterEach(async () => {
  await Promise.all(scratch.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});
async function scratchDir(): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'mdoc-fmmeta-'));
  scratch.push(directory);
  return directory;
}

async function run(argv: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  let stdout = '';
  let stderr = '';
  const code = await runCli(argv, { stdout: (text) => { stdout += text; }, stderr: (text) => { stderr += text; } });
  return { code, stdout, stderr };
}

/** Replace text in every header part and in word/document.xml. */
async function editDocument(docx: Buffer, body: [string, string], header: [string, string]): Promise<Buffer> {
  const zip = await JSZip.loadAsync(docx);
  const document = await zip.file('word/document.xml')!.async('string');
  expect(document).toContain(body[0]);
  zip.file('word/document.xml', document.replace(body[0], body[1]));
  let headers = 0;
  for (const name of Object.keys(zip.files).filter((entry) => /^word\/header\d+\.xml$/u.test(entry))) {
    const xml = await zip.file(name)!.async('string');
    if (!xml.includes(header[0])) continue;
    zip.file(name, xml.replace(header[0], header[1]));
    headers++;
  }
  expect(headers).toBeGreaterThan(0);
  return zip.generateAsync({ type: 'nodebuffer' });
}

describe('Traceability: unrendered x- metadata keys in creation frontmatter', () => {
  test.openspec('[SDX-MDOC-FMMETA-01] x- metadata keys build the same bytes as the source without them')(
    'Scenario: x- metadata keys build the same bytes as the source without them',
    async () => {
      const withMetadata = await createDocumentFromMarkdoc(WITH_METADATA);
      const withoutMetadata = await createDocumentFromMarkdoc(WITHOUT_METADATA);
      expect(withMetadata.certificate.passed).toBe(true);
      expect(withoutMetadata.certificate.passed).toBe(true);
      expect(Buffer.compare(withMetadata.docx, withoutMetadata.docx)).toBe(0);

      // Nothing of the x- keys reaches the parsed frontmatter or the certificate's copy of it.
      expect(parseCreationFrontmatter('title: Sample Services Agreement\nx-version: 3\nx-description: Placeholder agreement for testing')).toEqual({ title: 'Sample Services Agreement' });
      expect(withMetadata.certificate.frontmatter).toEqual(withoutMetadata.certificate.frontmatter);

      // The namespace takes any one-line value, an empty one included, either case of the prefix, digits and underscores, and never shadows a real key.
      expect(parseCreationFrontmatter('X-Reviewed-By: J. Roe\nx-2: \nx-notes:\nx-doc_id: a: b\nx-title: Not the title')).toEqual({});
      const shadowed = await createDocumentFromMarkdoc(`---\nx-title: Not the title\nx-date: 2030-01-01\n---\n${WITHOUT_METADATA.split('---\n')[2]}`);
      expect(shadowed.certificate.frontmatter).toEqual({});
      const docProps = await (await JSZip.loadAsync(shadowed.docx)).file('docProps/core.xml')!.async('string');
      expect(docProps).not.toContain('Not the title');
      expect(docProps).not.toContain('2030');

      // The real metadata keys still change the bytes, so the comparison above can tell a difference.
      const titled = await createDocumentFromMarkdoc(WITHOUT_METADATA.replace('title: Sample Services Agreement', 'title: Another Agreement'));
      expect(Buffer.compare(titled.docx, withoutMetadata.docx)).not.toBe(0);
    },
    60_000,
  );

  test.openspec('[SDX-MDOC-FMMETA-02] a misspelled or unknown real key still fails, with a hint')(
    'Scenario: a misspelled or unknown real key still fails, with a hint',
    async () => {
      const body = '\nThe Provider will provide the Services.\n';
      for (const key of ['titel', 'Title']) {
        const caught = await failure(`---\n${key}: X\n---\n${body}`);
        expect(caught?.code, key).toBe('UNSUPPORTED_CREATION_FRONTMATTER');
        expect(caught?.message, key).toContain(`Unsupported frontmatter line 2: '${key}: X'. Did you mean 'title'?`);
        expect(caught?.message, key).not.toContain(`x-${key}`);
      }
      for (const key of ['description', 'version']) {
        const caught = await failure(`---\ntitle: X\n${key}: 3\n---\n${body}`);
        expect(caught?.code, key).toBe('UNSUPPORTED_CREATION_FRONTMATTER');
        expect(caught?.message, key).not.toContain('Did you mean');
        expect(caught?.message, key).toContain(`To keep it as metadata that is never rendered, write it as 'x-${key}: 3'.`);
      }
      // The hint is the whole rewritten line, so a space before the colon does not survive into it, and pasting it builds.
      const spaced = await failure(`---\nversion : 3\n---\n${body}`);
      expect(spaced?.message).toContain("write it as 'x-version: 3'.");
      expect((await createDocumentFromMarkdoc(`---\nx-version: 3\n---\n${body}`)).certificate.passed).toBe(true);
      // A value holding U+2028 or U+2029 (one frontmatter line, but not matched by a regex '.') keeps both hints, and the rewrite builds.
      expect((await failure(`---\ntitel: A\u2029B\n---\n${body}`))?.message).toContain("Did you mean 'title'?");
      expect((await failure(`---\nversion : A\u2028B\n---\n${body}`))?.message).toContain("write it as 'x-version: A\u2028B'.");
      expect((await createDocumentFromMarkdoc(`---\nx-version: A\u2028B\n---\n${body}`)).certificate.passed).toBe(true);
      // Underscores, case and longer keys: two edits are allowed from eight characters on.
      expect((await failure(`---\nlast_modified_by: X\n---\n${body}`))?.message).toContain("Did you mean 'last-modified-by'?");
      expect((await failure(`---\nheadr-alin: right\n---\n${body}`))?.message).toContain("Did you mean 'header-align'?");
      // One edit from a six-character key is a near miss; a far miss gets no guess.
      expect((await failure(`---\nautor: X\n---\n${body}`))?.message).toContain("Did you mean 'author'?");
      expect((await failure(`---\nfooters-colour: red\n---\n${body}`))?.message).not.toContain('Did you mean');
      // An x- line without a name after the prefix is not metadata, and the message says what is.
      for (const line of ['x-: X', 'x-_a: X', 'x- version: 3']) {
        const caught = await failure(`---\n${line}\n---\n${body}`);
        expect(caught?.code, line).toBe('UNSUPPORTED_CREATION_FRONTMATTER');
        expect(caught?.message, line).toContain('Keys starting x- and an ASCII letter or digit (x-version: 3) are metadata that is never rendered.');
      }
      // A key whose x- spelling would itself be refused is not offered it.
      for (const line of ['_owner: Alice', '-owner: Alice']) {
        const caught = await failure(`---\n${line}\n---\n${body}`);
        expect(caught?.code, line).toBe('UNSUPPORTED_CREATION_FRONTMATTER');
        expect(caught?.message, line).not.toContain('write it as');
        expect(caught?.message, line).toContain('Keys starting x- and an ASCII letter or digit (x-version: 3) are metadata that is never rendered.');
      }
      // The prefix and name are ASCII: a non-ASCII letter after x- is not metadata.
      expect((await failure(`---\nx-\u00e9quipe: A\n---\n${body}`))?.code).toBe('UNSUPPORTED_CREATION_FRONTMATTER');
      // An x- value is still source text: the source-wide control-character check refuses it, before parsing, with its line.
      expect(await failure(`---\ntitle: X\nx-note: before\u0001after\n---\n${body}`)).toMatchObject({ code: 'INVALID_CHARACTER', message: expect.stringContaining('(line 3)') });
      // Non-ASCII text in an x- value is fine.
      expect(parseCreationFrontmatter('x-note: caf\u00e9 \u65e5\u672c --- {% broken %} # "quoted"')).toEqual({});
      // A line that is not key: value at all keeps the plain message.
      expect((await failure(`---\njust words\n---\n${body}`))?.message).toMatch(/^Unsupported frontmatter line 2: 'just words'\. Allowed keys: .*\. Keys starting x- /u);
      // The issue's repro as written still fails, on its first unknown key.
      expect(await failure(WITH_METADATA.replace('x-version', 'version').replace('x-description', 'description'))).toMatchObject({ code: 'UNSUPPORTED_CREATION_FRONTMATTER', message: expect.stringContaining("line 3: 'version: 3'") });
      // create --help documents the namespace.
      expect(creationGrammarHelp().join('\n')).toMatch(/^ {2}x-<name> +<one-line text, or empty>: metadata .*only the source-wide character check applies/mu);
    },
    60_000,
  );

  test.openspec('[SDX-MDOC-FMMETA-03] validate --create admits x- keys exactly as create does')(
    'Scenario: validate --create admits x- keys exactly as create does',
    async () => {
      const directory = await scratchDir();
      const good = path.join(directory, 'good.mdoc');
      const typo = path.join(directory, 'typo.mdoc');
      await writeFile(good, WITH_METADATA);
      await writeFile(typo, WITH_METADATA.replace('x-version: 3', 'x-version: 3\ntitel: Typo'));

      const linted = await run(['validate', '--create', good]);
      expect(linted.code, linted.stderr).toBe(0);
      expect(JSON.parse(linted.stdout).frontmatter).toEqual({ title: 'Sample Services Agreement' });
      expect(lowerCreationMarkdoc(WITH_METADATA).frontmatter).toEqual(lowerCreationMarkdoc(WITHOUT_METADATA).frontmatter);
      const created = await run(['create', good, path.join(directory, 'out'), '--no-pdf']);
      expect(created.code, created.stderr).toBe(0);
      expect((await readdir(path.join(directory, 'out'))).some((name) => name.endsWith('.docx'))).toBe(true);

      const lintedTypo = await run(['validate', '--create', typo]);
      expect(lintedTypo.code).toBe(1);
      expect(lintedTypo.stderr).toMatch(/^ERROR UNSUPPORTED_CREATION_FRONTMATTER: Unsupported frontmatter line 4: 'titel: Typo'\. Did you mean 'title'\?/u);
      const createdTypo = await run(['create', typo, path.join(directory, 'typo-out'), '--no-pdf']);
      expect(createdTypo.code).toBe(1);
      expect(createdTypo.stderr).toBe(lintedTypo.stderr);
    },
    60_000,
  );

  test.openspec('[SDX-MDOC-FMMETA-04] pull keeps x- metadata lines')(
    'Scenario: pull keeps x- metadata lines',
    async () => {
      const source = WITH_METADATA.replace('x-version: 3\n', 'x-version: 3\nheader: Draft\n');
      const base = await createDocumentFromMarkdoc(source);
      expect(base.certificate.passed).toBe(true);
      const edited = await editDocument(base.docx, ['Provider will provide', 'Provider shall provide'], ['Draft', 'Final']);
      const pulled = await pullCreationEdits({ source, base, edited });
      expect(pulled.diagnostics).toEqual([]);
      expect(pulled.complete).toBe(true);
      expect(pulled.pulledSource).toBe(source.replace('header: Draft', 'header: Final').replace('Provider will provide', 'Provider shall provide'));
      for (const line of ['x-version: 3', 'x-description: Placeholder agreement for testing']) expect(pulled.pulledSource!.split('\n')).toContain(line);
      const rebuilt = await createDocumentFromMarkdoc(pulled.pulledSource!);
      expect(rebuilt.certificate.passed).toBe(true);
      // Pulled source and the same source without its x- lines still build the same bytes.
      const stripped = pulled.pulledSource!.split('\n').filter((line) => !line.startsWith('x-')).join('\n');
      expect(Buffer.compare(rebuilt.docx, (await createDocumentFromMarkdoc(stripped)).docx)).toBe(0);
    },
    60_000,
  );
});

import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [mode, option, ...extra] = process.argv.slice(2);
if ((mode !== 'ordinary' && mode !== 'full') || extra.length || (option && option !== '--built')) {
  throw new Error('Expected ordinary or full workspace test mode with optional --built');
}

const npmEntry = process.env.npm_execpath;

function run(args, env = process.env) {
  const result = spawnSync(npmEntry ? process.execPath : 'npm', npmEntry ? [npmEntry, ...args] : args, {
    stdio: 'inherit',
    env,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

// Keep independent editor and long corpus runs in coverage and full CI.
// Ordinary testing retains the in-process replay and archive safety tests.
const ordinaryFilters = {
  '@usejunior/docx-core': [
    '--exclude', 'src/integration/issue-*-libreoffice-*.test.ts',
    '--testNamePattern', '^(?!.*ILPA corpus inplace results are stable across runs)',
  ],
  '@usejunior/docx-markdoc': [
    '--testNamePattern', '^(?!.*(?:real LibreOffice|LibreOffice and Poppler|rendered:))',
  ],
  '@usejunior/docx-render-verifier': [
    '--testNamePattern', '^(?!.*renderer verifier real LibreOffice)',
  ],
  '@usejunior/odf-core': [
    '--exclude', 'src/**/lo_*.test.ts',
    '--testNamePattern', '^(?!.*saved .odt opens in LibreOffice)',
  ],
};

const schemaCorpus = mode === 'full' ? mkdtempSync(join(tmpdir(), 'safe-docx-schema-')) : undefined;
if (schemaCorpus) {
  console.log(`Emitted schema corpus: ${schemaCorpus}`);
  run(['run', 'test:coverage:reporter']);
}
if (!option) run(['run', 'build']);

for (const entry of readdirSync('packages', { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;
  const manifest = `packages/${entry.name}/package.json`;
  if (!existsSync(manifest)) continue;
  const { name, scripts } = JSON.parse(readFileSync(manifest, 'utf8'));
  if (!scripts?.['test:run']) continue;
  const script = mode === 'full' && scripts['test:coverage']
    ? (scripts['test:coverage:built'] ? 'test:coverage:built' : 'test:coverage')
    : (scripts['test:built'] ? 'test:built' : 'test:run');
  const filters = mode === 'ordinary' ? ordinaryFilters[name] : undefined;
  const args = ['run', script, '--workspace', name, ...(filters ? ['--', ...filters] : [])];
  run(args, schemaCorpus ? { ...process.env, SDX_SCHEMA_CORPUS_DIR: schemaCorpus } : process.env);
}

if (mode === 'full') {
  run(['run', 'coverage:packages:check']);
  run(['run', 'check:emitted-schema', '--', schemaCorpus]);
  rmSync(schemaCorpus, { recursive: true });
  run(['run', 'oracle:word:test']);
  run(['run', 'check:real-corpus'], {
    ...process.env,
    NODE_OPTIONS: process.env.NODE_OPTIONS ?? '--max-old-space-size=8192',
  });
}

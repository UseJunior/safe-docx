#!/usr/bin/env node
/**
 * Fetch the editing eval's documents from the SuperDoc docx-corpus and verify
 * each against the sha256 pinned in corpus.manifest.json.
 *
 *   node packages/docx-mcp/benchmarks/editing-cleanroom/fetch-corpus.mjs --cache <dir>
 *
 * Files land in <dir>/<sha256>.docx. A cached file whose hash still matches
 * is reused; a download whose hash does not match is deleted and reported,
 * and the script exits non-zero. The documents are never committed: the
 * corpus is ODC-By metadata over third-party web documents, so the repo keeps
 * only the manifest (corpus id, URL, hash, why it was picked).
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const argv = process.argv.slice(2);
const cacheIndex = argv.indexOf('--cache');
if (cacheIndex < 0 || !argv[cacheIndex + 1]) {
  console.error('usage: fetch-corpus.mjs --cache <dir>');
  process.exit(2);
}
const cache = path.resolve(argv[cacheIndex + 1]);
mkdirSync(cache, { recursive: true });
const manifest = JSON.parse(readFileSync(path.join(here, 'corpus.manifest.json'), 'utf8'));
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

let failed = 0;
for (const doc of manifest.documents) {
  const file = path.join(cache, `${doc.sha256}.docx`);
  if (existsSync(file) && sha256(readFileSync(file)) === doc.sha256) {
    console.log(`cached ${doc.id} ${doc.sha256.slice(0, 12)}`);
    continue;
  }
  try {
    const response = await fetch(doc.url);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const bytes = Buffer.from(await response.arrayBuffer());
    const got = sha256(bytes);
    if (got !== doc.sha256) throw new Error(`sha256 mismatch: expected ${doc.sha256}, got ${got}`);
    writeFileSync(`${file}.part`, bytes);
    renameSync(`${file}.part`, file);
    console.log(`fetched ${doc.id} ${doc.sha256.slice(0, 12)} (${bytes.length} bytes)`);
  } catch (error) {
    failed += 1;
    rmSync(`${file}.part`, { force: true });
    console.error(`FAILED ${doc.id} ${doc.url}: ${error.message}`);
  }
}
if (failed) {
  console.error(`${failed} of ${manifest.documents.length} documents failed to fetch or verify`);
  process.exitCode = 1;
} else {
  console.log(`${manifest.documents.length} documents verified in ${cache}`);
}

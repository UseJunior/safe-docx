#!/usr/bin/env node

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(SCRIPT_DIR, '..');
const MANIFEST_PATH = join(
  PROJECT_ROOT,
  'packages/docx-compare/src/integration/real-corpus-manifest.json',
);
const PAIRS_MANIFEST_PATH = join(
  PROJECT_ROOT,
  'packages/docx-compare/src/integration/real-corpus-pairs-manifest.json',
);
const destinationRoot = process.argv[2];

if (!destinationRoot) {
  console.error(
    'Usage: node scripts/prepare_real_comparison_corpus.mjs <corpus-cache-directory>',
  );
  process.exit(2);
}

const manifest = JSON.parse(readFileSync(MANIFEST_PATH, 'utf8'));
const pairsManifest = JSON.parse(readFileSync(PAIRS_MANIFEST_PATH, 'utf8'));

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

async function downloadWithRetry(entry) {
  let lastError;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const response = await fetch(entry.sourceUrl);
      if (!response.ok) {
        throw new Error(`HTTP ${response.status} ${response.statusText}`);
      }
      return Buffer.from(await response.arrayBuffer());
    } catch (error) {
      lastError = error;
      console.warn(
        `[real-comparison-corpus] ${entry.id} download attempt ${attempt}/3 failed: ${error}`,
      );
    }
  }
  throw lastError;
}

for (const entry of manifest) {
  const destination = join(destinationRoot, entry.id, 'source.docx');
  if (existsSync(destination)) {
    const cached = readFileSync(destination);
    if (sha256(cached) === entry.sha256) {
      console.log(`[real-comparison-corpus] verified cached ${entry.id}`);
      continue;
    }
    console.warn(
      `[real-comparison-corpus] cached ${entry.id} failed SHA-256 verification; downloading again`,
    );
  }

  console.log(`[real-comparison-corpus] downloading ${entry.id}`);
  const downloaded = await downloadWithRetry(entry);
  const actualSha256 = sha256(downloaded);
  if (actualSha256 !== entry.sha256) {
    throw new Error(
      `${entry.id} SHA-256 mismatch: expected ${entry.sha256}, received ${actualSha256}`,
    );
  }
  mkdirSync(dirname(destination), { recursive: true });
  writeFileSync(destination, downloaded);
  console.log(`[real-comparison-corpus] cached verified ${entry.id}`);
}

// Authored before/after pairs (production-hardening plan item 0.3). Files are
// fetched one at a time: the Internet Archive refuses parallel downloads and
// was intermittently unavailable while the pins were taken, so each file
// tries every listed mirror with backoff before the run fails.
const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

async function downloadFromMirrors(label, urls, expectedSha256) {
  const failures = [];
  for (const url of urls) {
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        const response = await fetch(url);
        if (!response.ok) throw new Error(`HTTP ${response.status} ${response.statusText}`);
        const bytes = Buffer.from(await response.arrayBuffer());
        const actual = sha256(bytes);
        // A wrong hash from one mirror is not retried there: try the next.
        if (actual !== expectedSha256) {
          failures.push(`${url}: SHA-256 ${actual}`);
          break;
        }
        return bytes;
      } catch (error) {
        failures.push(`${url} attempt ${attempt}/3: ${error}`);
        console.warn(`[real-comparison-corpus] ${label} ${url} attempt ${attempt}/3 failed: ${error}`);
        if (attempt < 3) await sleep(2000 * attempt);
      }
    }
  }
  throw new Error(`${label}: no mirror served SHA-256 ${expectedSha256}:\n  ${failures.join('\n  ')}`);
}

for (const pair of pairsManifest) {
  for (const side of ['original', 'revised']) {
    const label = `pairs/${pair.id}/${side}`;
    const destination = join(destinationRoot, 'pairs', pair.id, `${side}.docx`);
    if (existsSync(destination) && sha256(readFileSync(destination)) === pair[side].sha256) {
      console.log(`[real-comparison-corpus] verified cached ${label}`);
      continue;
    }
    console.log(`[real-comparison-corpus] downloading ${label}`);
    const downloaded = await downloadFromMirrors(label, pair[side].urls, pair[side].sha256);
    mkdirSync(dirname(destination), { recursive: true });
    writeFileSync(destination, downloaded);
    console.log(`[real-comparison-corpus] cached verified ${label}`);
  }
}

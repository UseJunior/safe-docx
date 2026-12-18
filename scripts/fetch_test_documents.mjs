#!/usr/bin/env node
/**
 * Downloads the pinned commit of the test-document repository into a cache
 * and verifies it against its manifest, then prints the directory:
 *
 *   SAFE_DOCX_TEST_DOCUMENTS_DIR=$(node scripts/fetch_test_documents.mjs)
 *   node scripts/fetch_test_documents.mjs --from-dir <checkout>   # verify a local copy
 *
 * A token is sent only when one is present (SAFE_DOCX_TEST_DOCUMENTS_TOKEN,
 * then GH_TOKEN, then GITHUB_TOKEN). Nothing depends on whether the repository
 * is private or public.
 *
 * Exit codes: 0 verified; 1 verification failed (hash/size mismatch, unsafe
 * path, unlisted file, link or special file); 2 usage error (including a
 * token with a non-default API base); 3 set unavailable (pin not configured,
 * no access, network failure).
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const PIN_PATH = join(PROJECT_ROOT, 'packages/docx-core/src/testing/document-checks/test-documents.pin.json');
export const TOKEN_ENV_VARS = ['SAFE_DOCX_TEST_DOCUMENTS_TOKEN', 'GH_TOKEN', 'GITHUB_TOKEN'];
export const CACHE_ENV = 'SAFE_DOCX_TEST_DOCUMENTS_CACHE';
export const API_BASE_ENV = 'SAFE_DOCX_TEST_DOCUMENTS_API_BASE';
/** Per-source files that live under sources/ but are not manifest entries. */
export const SOURCE_METADATA_FILES = ['LICENSE', 'source.json'];

export class VerificationError extends Error {}
export class UnavailableError extends Error {}
export class UsageError extends Error {}

export const DEFAULT_API_BASE = 'https://api.github.com';

export function parseArgs(argv) {
  const opts = { fromDir: null, pin: PIN_PATH };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const value = () => {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) throw new Error(`${arg} needs a value`);
      i += 1;
      return next;
    };
    if (arg === '--from-dir') opts.fromDir = value();
    else if (arg === '--pin') opts.pin = value();
    else throw new Error(`unknown argument ${arg}`);
  }
  return opts;
}

export function readPin(path) {
  const pin = JSON.parse(readFileSync(path, 'utf8'));
  if (typeof pin.repository !== 'string' || !/^[\w.-]+\/[\w.-]+$/.test(pin.repository)) {
    throw new VerificationError(`pin ${path}: "repository" must be owner/name`);
  }
  if (!/^[0-9a-f]{40}$/.test(pin.pinnedCommitSha ?? '')) throw new VerificationError(`pin ${path}: "pinnedCommitSha" must be 40 lowercase hex`);
  if (!/^[0-9a-f]{64}$/.test(pin.manifestSha256 ?? '')) throw new VerificationError(`pin ${path}: "manifestSha256" must be 64 lowercase hex`);
  if (/^0+$/.test(pin.pinnedCommitSha) || /^0+$/.test(pin.manifestSha256)) {
    throw new UnavailableError(
      `pin ${path} holds placeholder all-zero values; set the real commit SHA and manifest SHA-256 of ${pin.repository} before fetching`,
    );
  }
  return pin;
}

export function tokenFromEnv(env) {
  for (const name of TOKEN_ENV_VARS) {
    if (env[name]) return env[name];
  }
  return null;
}

export function defaultCacheRoot(env) {
  return env[CACHE_ENV] || join(homedir(), '.cache', 'safe-docx', 'test-documents');
}

export function sha256File(path) {
  return new Promise((resolveHash, reject) => {
    const hash = createHash('sha256');
    createReadStream(path).on('data', (c) => hash.update(c)).on('error', reject).on('end', () => resolveHash(hash.digest('hex')));
  });
}

/** Reject absolute paths, backslashes, drive letters, empty segments, `.` and `..`. */
export function isSafeRelativePath(path) {
  if (typeof path !== 'string' || path.length === 0) return false;
  if (path.startsWith('/') || path.includes('\\') || /^[a-zA-Z]:/.test(path) || path.includes('\0')) return false;
  return path.split('/').every((seg) => seg !== '' && seg !== '.' && seg !== '..');
}

/** The one place that knows where the manifest keeps its file entries. */
export function manifestFileEntries(manifest) {
  if (!manifest || !Array.isArray(manifest.files)) throw new VerificationError('manifest.json has no "files" array');
  return manifest.files;
}

function walk(dir, rel, out) {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const relPath = rel ? `${rel}/${name}` : name;
    const st = lstatSync(full);
    if (st.isSymbolicLink()) throw new VerificationError(`symbolic link in document set: ${relPath}`);
    // Refuse FIFOs, sockets and devices here, before the per-source
    // metadata exception can exempt one of them from the unlisted check.
    if (st.isDirectory()) walk(full, relPath, out);
    else if (st.isFile()) out.push(relPath);
    else throw new VerificationError(`not a regular file or directory: ${relPath}`);
  }
}

function lstatOrNull(path) {
  try { return lstatSync(path); } catch { return null; }
}

/** Refuse a symbolic link or anything but the expected kind at `path`. */
function requireKind(path, label, kind) {
  const st = lstatOrNull(path);
  if (!st) throw new VerificationError(`missing ${label}`);
  if (st.isSymbolicLink()) throw new VerificationError(`symbolic link refused: ${label}`);
  if (kind === 'dir' ? !st.isDirectory() : !st.isFile()) throw new VerificationError(`not a ${kind === 'dir' ? 'directory' : 'regular file'}: ${label}`);
  return st;
}

function isSourceMetadata(relPath) {
  const parts = relPath.split('/');
  return parts.length === 3 && parts[0] === 'sources' && SOURCE_METADATA_FILES.includes(parts[2]);
}

/**
 * Verify a document-set directory. With `expectedManifestSha256`, the
 * manifest's own hash must match it. Every manifest entry must exist with the
 * listed size and SHA-256, and nothing unlisted may exist under sources/
 * except each source folder's LICENSE and source.json.
 */
export async function verifySetDir(dir, { expectedManifestSha256 = null } = {}) {
  // lstat before reading anything: no links, no special files.
  requireKind(dir, 'set directory', 'dir');
  const manifestPath = join(dir, 'manifest.json');
  requireKind(manifestPath, 'manifest.json', 'file');
  if (lstatOrNull(join(dir, 'sources'))) requireKind(join(dir, 'sources'), 'sources', 'dir');
  if (expectedManifestSha256) {
    const actual = await sha256File(manifestPath);
    if (actual !== expectedManifestSha256) {
      throw new VerificationError(`manifest.json SHA-256 mismatch: expected ${expectedManifestSha256}, got ${actual}`);
    }
  }
  let manifest;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
  } catch (error) {
    throw new VerificationError(`manifest.json does not parse: ${error.message}`);
  }
  const entries = manifestFileEntries(manifest);
  const listed = new Set();
  for (const entry of entries) {
    if (!isSafeRelativePath(entry.path) || !entry.path.startsWith('sources/')) {
      throw new VerificationError(`unsafe manifest path: ${JSON.stringify(entry.path)}`);
    }
    if (listed.has(entry.path)) throw new VerificationError(`duplicate manifest path: ${entry.path}`);
    listed.add(entry.path);
    const segments = entry.path.split('/');
    for (let i = 1; i < segments.length; i += 1) {
      requireKind(join(dir, ...segments.slice(0, i)), segments.slice(0, i).join('/'), 'dir');
    }
    const full = join(dir, ...segments);
    const st = requireKind(full, entry.path, 'file');
    if (st.size !== entry.size) throw new VerificationError(`size mismatch for ${entry.path}: manifest ${entry.size}, file ${st.size}`);
    const hash = await sha256File(full);
    if (hash !== entry.sha256) throw new VerificationError(`hash mismatch for ${entry.path}: manifest ${entry.sha256}, file ${hash}`);
  }
  // Entry types are checked over the whole set (no links, FIFOs, sockets or
  // devices anywhere). A top-level .git is skipped so --from-dir works on a
  // git checkout. The unlisted-file rule stays scoped to sources/.
  const present = [];
  for (const name of readdirSync(dir)) {
    if (name === '.git') continue;
    const st = lstatSync(join(dir, name));
    if (st.isSymbolicLink()) throw new VerificationError(`symbolic link in document set: ${name}`);
    if (st.isDirectory()) walk(join(dir, name), name, present);
    else if (!st.isFile()) throw new VerificationError(`not a regular file or directory: ${name}`);
  }
  const unlisted = present.filter((p) => p.startsWith('sources/') && !listed.has(p) && !isSourceMetadata(p));
  if (unlisted.length > 0) {
    throw new VerificationError(`unlisted file(s) under sources/: ${unlisted.slice(0, 5).join(', ')}${unlisted.length > 5 ? ' …' : ''}`);
  }
  return { fileCount: entries.length };
}

/** A token is sent only to the default API base, or to a loopback host (tests). */
export function tokenAllowedFor(apiBase) {
  if (apiBase === DEFAULT_API_BASE) return true;
  try {
    const host = new URL(apiBase).hostname;
    return host === '127.0.0.1' || host === 'localhost';
  } catch {
    return false;
  }
}

export async function downloadTarball({ repository, sha, token, apiBase = DEFAULT_API_BASE, fetchImpl = fetch }) {
  if (token && !tokenAllowedFor(apiBase)) {
    throw new UsageError(`refusing to send a token to the non-default API base ${apiBase}`);
  }
  const url = `${apiBase}/repos/${repository}/tarball/${sha}`;
  const headers = { Accept: 'application/vnd.github+json', 'User-Agent': 'safe-docx-test-documents-fetch' };
  if (token) headers.Authorization = `Bearer ${token}`;
  let response;
  try {
    // Node's fetch drops Authorization on a cross-origin redirect.
    response = await fetchImpl(url, { headers, redirect: 'follow' });
  } catch (error) {
    // Log only the error's name and cause code, never a raw message.
    throw new UnavailableError(`download failed: ${error?.name ?? 'Error'}${error?.cause?.code ? ` (${error.cause.code})` : ''}`);
  }
  if (!response.ok) {
    if (!token && [401, 403, 404].includes(response.status)) {
      throw new UnavailableError(
        `download of ${repository}@${sha} returned HTTP ${response.status}. The repository may be private: ` +
        `set one of ${TOKEN_ENV_VARS.join(', ')} to a token with read access.`,
      );
    }
    throw new UnavailableError(`download of ${repository}@${sha} returned HTTP ${response.status}`);
  }
  return new Uint8Array(await response.arrayBuffer());
}

/** List and extract a .tar.gz with the system tar, refusing unsafe member names and links. */
export function extractTarball(tarballPath, destDir) {
  const list = spawnSync('tar', ['-tzf', tarballPath], { encoding: 'utf8', maxBuffer: 1 << 30 });
  if (list.status !== 0) throw new VerificationError(`tar could not list the archive: ${list.stderr.trim()}`);
  const names = list.stdout.split('\n').filter(Boolean);
  // Entry types, before extracting: only regular files and directories.
  const verbose = spawnSync('tar', ['-tvzf', tarballPath], { encoding: 'utf8', maxBuffer: 1 << 30 });
  if (verbose.status !== 0) throw new VerificationError(`tar could not list the archive: ${verbose.stderr.trim()}`);
  const lines = verbose.stdout.split('\n').filter(Boolean);
  if (lines.length !== names.length) throw new VerificationError('tar listings disagree; refusing the archive');
  lines.forEach((line, i) => {
    if (names[i] === 'pax_global_header') return;
    const type = line[0];
    if ((type !== '-' && type !== 'd') || / link to /.test(line) || / -> /.test(line)) {
      throw new VerificationError(`unsupported tarball entry type for ${JSON.stringify(names[i])}: only regular files and directories are allowed`);
    }
  });
  const roots = new Set();
  for (const name of names) {
    // GitHub tarballs carry a pax_global_header entry with the commit id.
    if (name === 'pax_global_header') continue;
    const trimmed = name.replace(/\/$/, '');
    if (!isSafeRelativePath(trimmed)) throw new VerificationError(`unsafe path in tarball: ${JSON.stringify(name)}`);
    roots.add(trimmed.split('/')[0]);
  }
  if (roots.size !== 1) throw new VerificationError(`tarball must hold exactly one top-level directory, found ${roots.size}`);
  const [root] = roots;
  mkdirSync(destDir, { recursive: true });
  const extract = spawnSync('tar', ['-xzf', tarballPath, '-C', destDir, '--strip-components=1', root], { encoding: 'utf8', maxBuffer: 1 << 30 });
  if (extract.status !== 0) throw new VerificationError(`tar could not extract the archive: ${extract.stderr.trim()}`);
  walk(destDir, '', []); // refuses any symbolic link in the extracted tree
}

export async function fetchTestDocuments({ env = process.env, pinPath = PIN_PATH, fetchImpl = fetch, log = (m) => process.stderr.write(`${m}\n`) } = {}) {
  const pin = readPin(pinPath);
  const apiBase = env[API_BASE_ENV] || DEFAULT_API_BASE;
  const token = tokenFromEnv(env);
  if (token && !tokenAllowedFor(apiBase)) {
    throw new UsageError(`refusing to send a token to the non-default API base ${apiBase}`);
  }
  const cacheRoot = defaultCacheRoot(env);
  const finalDir = join(cacheRoot, pin.pinnedCommitSha);
  if (lstatOrNull(finalDir)) {
    log(`cache hit ${finalDir}; re-verifying`);
    try {
      await verifySetDir(finalDir, { expectedManifestSha256: pin.manifestSha256 });
      return finalDir;
    } catch (error) {
      if (!(error instanceof VerificationError)) throw error;
      log(`cache entry failed verification (${error.message}); removing it and fetching again`);
      rmSync(finalDir, { recursive: true, force: true });
    }
  }
  mkdirSync(cacheRoot, { recursive: true });
  const work = join(cacheRoot, `.tmp-${pin.pinnedCommitSha}-${process.pid}-${Date.now()}`);
  mkdirSync(work, { recursive: true });
  try {
    log(`downloading ${pin.repository}@${pin.pinnedCommitSha}${token ? ' with a token' : ''}`);
    const bytes = await downloadTarball({ repository: pin.repository, sha: pin.pinnedCommitSha, token, apiBase, fetchImpl });
    const tarballPath = join(work, 'set.tar.gz');
    writeFileSync(tarballPath, bytes);
    const extracted = join(work, 'set');
    extractTarball(tarballPath, extracted);
    await verifySetDir(extracted, { expectedManifestSha256: pin.manifestSha256 });
    try {
      renameSync(extracted, finalDir);
    } catch (error) {
      if (!lstatOrNull(finalDir)) throw error;
      // A concurrent fetch won the rename: verify its copy before using it.
      await verifySetDir(finalDir, { expectedManifestSha256: pin.manifestSha256 });
    }
    return finalDir;
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

export async function main(argv = process.argv.slice(2), env = process.env) {
  let opts;
  try {
    opts = parseArgs(argv);
  } catch (error) {
    process.stderr.write(`fetch_test_documents: ${error.message}\n`);
    return 2;
  }
  try {
    let dir;
    if (opts.fromDir) {
      dir = resolve(opts.fromDir);
      const { fileCount } = await verifySetDir(dir);
      process.stderr.write(`verified ${fileCount} file(s) in ${dir}\n`);
    } else {
      dir = await fetchTestDocuments({ env, pinPath: opts.pin });
    }
    process.stdout.write(`${dir}\n`);
    return 0;
  } catch (error) {
    process.stderr.write(`fetch_test_documents: ${error.message}\n`);
    if (error instanceof UsageError) return 2;
    return error instanceof UnavailableError ? 3 : 1;
  }
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : '';
if (invokedPath === fileURLToPath(import.meta.url)) {
  main().then((code) => { process.exitCode = code; });
}

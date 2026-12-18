import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import {
  TOKEN_ENV_VARS,
  UnavailableError,
  UsageError,
  VerificationError,
  extractTarball,
  fetchTestDocuments,
  isSafeRelativePath,
  readPin,
  tokenFromEnv,
  verifySetDir,
} from './fetch_test_documents.mjs';

const sha = (data) => createHash('sha256').update(data).digest('hex');
const COMMIT = 'a'.repeat(40);
const quiet = () => {};

function scratch() {
  return mkdtempSync(join(tmpdir(), 'fetch-test-documents-'));
}

/** Build a fake set checkout; returns { dir, manifestSha }. */
function buildSet(root, files = { 'sources/demo/a.docx': 'AAA', 'sources/demo/b.docx': 'BB' }) {
  mkdirSync(root, { recursive: true });
  const entries = [];
  for (const [path, content] of Object.entries(files)) {
    const full = join(root, ...path.split('/'));
    mkdirSync(join(full, '..'), { recursive: true });
    writeFileSync(full, content);
    entries.push({ path, sha256: sha(content), size: Buffer.byteLength(content), format: 'docx', container: 'zip', encrypted: false, mainPart: null, source: {} });
  }
  writeFileSync(join(root, 'sources/demo/LICENSE'), 'license');
  writeFileSync(join(root, 'sources/demo/source.json'), '{}');
  writeFileSync(join(root, 'README.md'), 'readme');
  const manifest = JSON.stringify({ schemaVersion: 1, sources: [], files: entries });
  writeFileSync(join(root, 'manifest.json'), manifest);
  return { dir: root, manifestSha: sha(manifest) };
}

function tarballOf(parent, topName) {
  const out = join(parent, 'repo.tar.gz');
  const r = spawnSync('tar', ['-czf', out, '-C', parent, topName]);
  assert.equal(r.status, 0);
  return readFileSync(out);
}

function writePin(dir, commit, manifestSha) {
  const path = join(dir, 'pin.json');
  writeFileSync(path, JSON.stringify({ repository: 'Owner/test-docs', pinnedCommitSha: commit, manifestSha256: manifestSha }));
  return path;
}

async function withServer(handler, fn) {
  const requests = [];
  const server = createServer((req, res) => { requests.push(req); handler(req, res); });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  try {
    return await fn(`http://127.0.0.1:${server.address().port}`, requests);
  } finally {
    await new Promise((r) => server.close(r));
  }
}

test('an all-zero pin is refused with a clear message', () => {
  const dir = scratch();
  try {
    const pin = writePin(dir, '0'.repeat(40), '0'.repeat(64));
    assert.throws(() => readPin(pin), (e) => e instanceof UnavailableError && /placeholder all-zero/.test(e.message));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the committed pin is well-formed', () => {
  const pin = readPin(new URL('../packages/docx-core/src/testing/document-checks/test-documents.pin.json', import.meta.url).pathname);
  assert.equal(pin.repository, 'UseJunior/safe-docx-test-documents');
});

test('token precedence: dedicated variable, then GH_TOKEN, then GITHUB_TOKEN, else none', () => {
  assert.deepEqual(TOKEN_ENV_VARS, ['SAFE_DOCX_TEST_DOCUMENTS_TOKEN', 'GH_TOKEN', 'GITHUB_TOKEN']);
  assert.equal(tokenFromEnv({ GITHUB_TOKEN: 'c', GH_TOKEN: 'b', SAFE_DOCX_TEST_DOCUMENTS_TOKEN: 'a' }), 'a');
  assert.equal(tokenFromEnv({ GITHUB_TOKEN: 'c', GH_TOKEN: 'b' }), 'b');
  assert.equal(tokenFromEnv({ GITHUB_TOKEN: 'c' }), 'c');
  assert.equal(tokenFromEnv({}), null);
});

test('path safety rejects absolute paths and parent segments', () => {
  for (const bad of ['/etc/passwd', '../x', 'a/../b', 'a//b', 'C:/x', 'a\\b', '', './a']) assert.equal(isSafeRelativePath(bad), false, bad);
  assert.equal(isSafeRelativePath('sources/x/y.docx'), true);
});

test('verification passes a good set and allows per-source LICENSE and source.json', async () => {
  const dir = scratch();
  try {
    const { manifestSha } = buildSet(join(dir, 'set'));
    assert.deepEqual(await verifySetDir(join(dir, 'set'), { expectedManifestSha256: manifestSha }), { fileCount: 2 });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('verification fails on a hash mismatch, a size mismatch, an unlisted file, a manifest mismatch and an unsafe path', async () => {
  const dir = scratch();
  try {
    const set = join(dir, 'set');
    const { manifestSha } = buildSet(set);
    await assert.rejects(verifySetDir(set, { expectedManifestSha256: 'f'.repeat(64) }), /manifest.json SHA-256 mismatch/);

    writeFileSync(join(set, 'sources/demo/a.docx'), 'AAB');
    await assert.rejects(verifySetDir(set, { expectedManifestSha256: manifestSha }), (e) => e instanceof VerificationError && /hash mismatch/.test(e.message));
    writeFileSync(join(set, 'sources/demo/a.docx'), 'AAAA');
    await assert.rejects(verifySetDir(set), /size mismatch/);
    writeFileSync(join(set, 'sources/demo/a.docx'), 'AAA');

    writeFileSync(join(set, 'sources/demo/extra.docx'), 'x');
    await assert.rejects(verifySetDir(set), /unlisted file/);
    rmSync(join(set, 'sources/demo/extra.docx'));

    symlinkSync('/etc/hosts', join(set, 'sources/demo/link'));
    await assert.rejects(verifySetDir(set), /symbolic link/);
    rmSync(join(set, 'sources/demo/link'));

    const traversal = join(dir, 'traversal');
    buildSet(traversal);
    const manifest = JSON.parse(readFileSync(join(traversal, 'manifest.json'), 'utf8'));
    manifest.files[0].path = 'sources/../../outside.docx';
    writeFileSync(join(traversal, 'manifest.json'), JSON.stringify(manifest));
    await assert.rejects(verifySetDir(traversal), /unsafe manifest path/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('extraction refuses a tarball member with a parent segment', () => {
  const dir = scratch();
  try {
    mkdirSync(join(dir, 'top'));
    writeFileSync(join(dir, 'evil'), 'x');
    const out = join(dir, 'evil.tar.gz');
    // bsdtar and GNU tar both store the name verbatim with -P.
    const r = spawnSync('tar', ['-czPf', out, '-C', join(dir, 'top'), '../evil']);
    assert.equal(r.status, 0);
    assert.throws(() => extractTarball(out, join(dir, 'dest')), /unsafe path in tarball/);
    assert.equal(existsSync(join(dir, 'dest', 'evil')), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('download, verify and cache through a local server; auth only with a token; cache hit skips download', async () => {
  const dir = scratch();
  try {
    const top = `Owner-test-docs-${COMMIT.slice(0, 7)}`;
    const { manifestSha } = buildSet(join(dir, top));
    const tarball = tarballOf(dir, top);
    const pin = writePin(dir, COMMIT, manifestSha);
    const cache = join(dir, 'cache');
    await withServer((req, res) => {
      if (req.url === `/repos/Owner/test-docs/tarball/${COMMIT}`) { res.writeHead(302, { Location: '/codeload/x.tar.gz' }); res.end(); return; }
      if (req.url === '/codeload/x.tar.gz') { res.writeHead(200); res.end(tarball); return; }
      res.writeHead(404); res.end();
    }, async (base, requests) => {
      const env = { SAFE_DOCX_TEST_DOCUMENTS_CACHE: cache, SAFE_DOCX_TEST_DOCUMENTS_API_BASE: base };
      const out = await fetchTestDocuments({ env, pinPath: pin, log: quiet });
      assert.equal(out, join(cache, COMMIT));
      assert.equal(readFileSync(join(out, 'sources/demo/a.docx'), 'utf8'), 'AAA');
      assert.equal(requests[0].headers.authorization, undefined);
      const count = requests.length;
      await fetchTestDocuments({ env, pinPath: pin, log: quiet });
      assert.equal(requests.length, count, 'cache hit must not download');

      rmSync(out, { recursive: true });
      await fetchTestDocuments({ env: { ...env, GH_TOKEN: 'tok' }, pinPath: pin, log: quiet });
      assert.equal(requests[count].headers.authorization, 'Bearer tok');
    });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a tampered download fails verification and leaves no cache entry', async () => {
  const dir = scratch();
  try {
    const top = 'Owner-test-docs-x';
    const { manifestSha } = buildSet(join(dir, top));
    writeFileSync(join(dir, top, 'sources/demo/b.docx'), 'XX');
    const tarball = tarballOf(dir, top);
    const pin = writePin(dir, COMMIT, manifestSha);
    const cache = join(dir, 'cache');
    await withServer((req, res) => { res.writeHead(200); res.end(tarball); }, async (base) => {
      await assert.rejects(
        fetchTestDocuments({ env: { SAFE_DOCX_TEST_DOCUMENTS_CACHE: cache, SAFE_DOCX_TEST_DOCUMENTS_API_BASE: base }, pinPath: pin, log: quiet }),
        /hash mismatch for sources\/demo\/b.docx/,
      );
      assert.equal(existsSync(join(cache, COMMIT)), false);
    });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('404 without a token says the repository may be private and names the variables', async () => {
  const dir = scratch();
  try {
    const pin = writePin(dir, COMMIT, 'b'.repeat(64));
    await withServer((req, res) => { res.writeHead(404); res.end(); }, async (base) => {
      await assert.rejects(
        fetchTestDocuments({ env: { SAFE_DOCX_TEST_DOCUMENTS_CACHE: join(dir, 'c'), SAFE_DOCX_TEST_DOCUMENTS_API_BASE: base }, pinPath: pin, log: quiet }),
        (e) => e instanceof UnavailableError && /may be private/.test(e.message) && TOKEN_ENV_VARS.every((v) => e.message.includes(v)),
      );
    });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a symlinked sources directory or manifest is refused before anything is read', async () => {
  const dir = scratch();
  try {
    const real = join(dir, 'real');
    buildSet(real);
    const viaSources = join(dir, 'via-sources');
    mkdirSync(viaSources);
    writeFileSync(join(viaSources, 'manifest.json'), readFileSync(join(real, 'manifest.json')));
    symlinkSync(join(real, 'sources'), join(viaSources, 'sources'));
    await assert.rejects(verifySetDir(viaSources), /symbolic link refused: sources/);

    const viaManifest = join(dir, 'via-manifest');
    buildSet(viaManifest);
    rmSync(join(viaManifest, 'manifest.json'));
    symlinkSync(join(real, 'manifest.json'), join(viaManifest, 'manifest.json'));
    await assert.rejects(verifySetDir(viaManifest), /symbolic link refused: manifest.json/);

    const viaComponent = join(dir, 'via-component');
    buildSet(viaComponent);
    rmSync(join(viaComponent, 'sources/demo'), { recursive: true });
    symlinkSync(join(real, 'sources/demo'), join(viaComponent, 'sources/demo'));
    await assert.rejects(verifySetDir(viaComponent), /symbolic link refused: sources\/demo/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a tarball holding a symbolic link is refused before extraction', () => {
  const dir = scratch();
  try {
    mkdirSync(join(dir, 'top'));
    symlinkSync('/etc/hosts', join(dir, 'top', 'link'));
    const out = join(dir, 'link.tar.gz');
    assert.equal(spawnSync('tar', ['-czf', out, '-C', dir, 'top']).status, 0);
    assert.throws(() => extractTarball(out, join(dir, 'dest')), /unsupported tarball entry type/);
    assert.equal(existsSync(join(dir, 'dest')), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a cache entry that fails verification is removed and fetched again', async () => {
  const dir = scratch();
  try {
    const top = 'Owner-test-docs-y';
    const { manifestSha } = buildSet(join(dir, top));
    const tarball = tarballOf(dir, top);
    const pin = writePin(dir, COMMIT, manifestSha);
    const cache = join(dir, 'cache');
    const stale = buildSet(join(cache, COMMIT), { 'sources/demo/a.docx': 'ZZZ' });
    assert.notEqual(stale.manifestSha, manifestSha);
    await withServer((req, res) => { res.writeHead(200); res.end(tarball); }, async (base, requests) => {
      const out = await fetchTestDocuments({ env: { SAFE_DOCX_TEST_DOCUMENTS_CACHE: cache, SAFE_DOCX_TEST_DOCUMENTS_API_BASE: base }, pinPath: pin, log: quiet });
      assert.equal(requests.length, 1);
      assert.equal(readFileSync(join(out, 'sources/demo/a.docx'), 'utf8'), 'AAA');
    });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a token is never sent to a non-default, non-loopback API base', async () => {
  const dir = scratch();
  try {
    const pin = writePin(dir, COMMIT, 'b'.repeat(64));
    await assert.rejects(
      fetchTestDocuments({ env: { GH_TOKEN: 'secret-value-9f3', SAFE_DOCX_TEST_DOCUMENTS_CACHE: join(dir, 'c'), SAFE_DOCX_TEST_DOCUMENTS_API_BASE: 'https://example.invalid' }, pinPath: pin, log: quiet }),
      (e) => e instanceof UsageError && !e.message.includes('secret-value-9f3'),
    );
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a redirect to a different origin does not receive the Authorization header', async () => {
  const dir = scratch();
  try {
    const top = 'Owner-test-docs-z';
    const { manifestSha } = buildSet(join(dir, top));
    const tarball = tarballOf(dir, top);
    const pin = writePin(dir, COMMIT, manifestSha);
    await withServer((req, res) => { res.writeHead(200); res.end(tarball); }, async (codeload, codeloadRequests) => {
      await withServer((req, res) => { res.writeHead(302, { Location: `${codeload}/archive.tar.gz` }); res.end(); }, async (api, apiRequests) => {
        await fetchTestDocuments({ env: { GH_TOKEN: 'tok', SAFE_DOCX_TEST_DOCUMENTS_CACHE: join(dir, 'c'), SAFE_DOCX_TEST_DOCUMENTS_API_BASE: api }, pinPath: pin, log: quiet });
        assert.equal(apiRequests[0].headers.authorization, 'Bearer tok');
        assert.equal(codeloadRequests.length, 1);
        assert.equal(codeloadRequests[0].headers.authorization, undefined);
      });
    });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a FIFO at a source LICENSE is refused, and a cache hit holding one is fetched again', { skip: process.platform === 'win32' }, async (t) => {
  const dir = scratch();
  try {
    const top = 'Owner-test-docs-f';
    const { manifestSha } = buildSet(join(dir, top));
    const tarball = tarballOf(dir, top);
    const pin = writePin(dir, COMMIT, manifestSha);
    const cache = join(dir, 'cache');
    const cached = buildSet(join(cache, COMMIT));
    assert.equal(cached.manifestSha, manifestSha);
    const license = join(cache, COMMIT, 'sources/demo/LICENSE');
    rmSync(license);
    const mk = spawnSync('mkfifo', [license]);
    if (mk.error || mk.status !== 0) { t.skip('mkfifo unavailable'); return; }
    await assert.rejects(verifySetDir(join(cache, COMMIT), { expectedManifestSha256: manifestSha }),
      (e) => e instanceof VerificationError && /not a regular file or directory: sources\/demo\/LICENSE/.test(e.message));
    await withServer((req, res) => { res.writeHead(200); res.end(tarball); }, async (base, requests) => {
      const out = await fetchTestDocuments({ env: { SAFE_DOCX_TEST_DOCUMENTS_CACHE: cache, SAFE_DOCX_TEST_DOCUMENTS_API_BASE: base }, pinPath: pin, log: quiet });
      assert.equal(requests.length, 1, 'a cache entry holding a FIFO must not be a cache hit');
      assert.equal(readFileSync(join(out, 'sources/demo/LICENSE'), 'utf8'), 'license');
    });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a FIFO at the set root is refused; a top-level .git is skipped', { skip: process.platform === 'win32' }, async (t) => {
  const dir = scratch();
  try {
    const set = join(dir, 'set');
    const { manifestSha } = buildSet(set);
    mkdirSync(join(set, '.git'));
    const gitFifo = spawnSync('mkfifo', [join(set, '.git', 'pipe')]);
    if (gitFifo.error || gitFifo.status !== 0) { t.skip('mkfifo unavailable'); return; }
    await verifySetDir(set, { expectedManifestSha256: manifestSha });
    spawnSync('mkfifo', [join(set, 'extra.fifo')]);
    await assert.rejects(verifySetDir(set, { expectedManifestSha256: manifestSha }),
      (e) => e instanceof VerificationError && /not a regular file or directory: extra\.fifo/.test(e.message));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

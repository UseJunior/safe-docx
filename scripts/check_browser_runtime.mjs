/** Browser import-graph guard and execution smoke. No Node polyfills are provided. */
import { build } from 'esbuild';
import { builtinModules } from 'node:module';
import { createContext, runInContext } from 'node:vm';
import { createHash as nodeHash } from 'node:crypto';
import nodePath from 'node:path';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// This check deliberately runs the BUILT packages (what ships), not src/. A fresh
// worktree has no dist/, and static imports of it would fail at link time with a
// bare ERR_MODULE_NOT_FOUND that reads like a real failure. Check first, then load.
const repoRoot = fileURLToPath(new URL('..', import.meta.url));
const requiredBuildOutputs = [
  'packages/docx-core/dist/index.js',
  'packages/docx-core/dist/node.js',
  'packages/docx-core/dist/runtime/hash.js',
  'packages/docx-core/dist/runtime/posix.js',
  'packages/docx-compare/dist/index.js',
  'packages/docx-compare/dist/node.js',
  'packages/docx-compare/dist/tagged/relationshipIdCollision.js',
];
const missingBuildOutputs = requiredBuildOutputs.filter(path => !existsSync(nodePath.join(repoRoot, path)));
if (missingBuildOutputs.length > 0) {
  console.error([
    'check_browser_runtime: built package output is missing. This check tests the built packages, not src/.',
    ...missingBuildOutputs.map(path => `  missing: ${path}`),
    'Build them first (also needed once in every fresh worktree):',
    '  npm run build -w @usejunior/docx-core -w @usejunior/docx-compare',
  ].join('\n'));
  process.exit(1);
}

// Present is not enough: in a long-lived worktree, dist/ may predate your src/ edits
// (or a branch switch), and this check would then pass on code you are not running.
// Compare the oldest required output with the newest compiled input, where "compiled
// input" follows each package's own tsconfig.build.json include/exclude, so editing a
// test or src/testing/ fixture does not demand a rebuild. Node 20 has no fs.globSync,
// hence the small glob matcher (enough for the `**/` and `*` patterns used there).
const globToRegExp = glob => new RegExp('^' + glob.split('/').map(part =>
  part === '**' ? '\u0000' : part.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*'),
).join('/').replace(/\u0000\//g, '(?:.*/)?').replace(/\/\u0000$/, '(?:/.*)?') + '$');
const listFiles = dir => readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
  const path = nodePath.join(dir, entry.name);
  return entry.isDirectory() ? listFiles(path) : [path];
});
const newestBuildInput = { path: null, mtimeMs: 0 };
for (const pkg of ['packages/docx-core', 'packages/docx-compare']) {
  const config = JSON.parse(readFileSync(nodePath.join(repoRoot, pkg, 'tsconfig.build.json'), 'utf8'));
  const include = (config.include ?? ['src/**/*']).map(globToRegExp);
  const exclude = (config.exclude ?? []).map(globToRegExp);
  for (const file of listFiles(nodePath.join(repoRoot, pkg, 'src'))) {
    const relative = nodePath.relative(nodePath.join(repoRoot, pkg), file).split(nodePath.sep).join('/');
    if (!/\.(?:ts|tsx|mts|cts)$/.test(relative)) continue;
    if (!include.some(re => re.test(relative)) || exclude.some(re => re.test(relative))) continue;
    const { mtimeMs } = statSync(file);
    if (mtimeMs > newestBuildInput.mtimeMs) Object.assign(newestBuildInput, { path: `${pkg}/${relative}`, mtimeMs });
  }
}
const oldestBuildOutputMs = Math.min(...requiredBuildOutputs.map(path => statSync(nodePath.join(repoRoot, path)).mtimeMs));
if (newestBuildInput.mtimeMs > oldestBuildOutputMs) {
  console.error([
    'check_browser_runtime: built package output is older than its source, so this check would test stale code.',
    `  newer source: ${newestBuildInput.path}`,
    'Rebuild (a branch switch also makes this necessary):',
    '  npm run build -w @usejunior/docx-core -w @usejunior/docx-compare',
  ].join('\n'));
  process.exit(1);
}

const { hashPortable: hash, createHash } = await import('../packages/docx-core/dist/runtime/hash.js');
const { posix } = await import('../packages/docx-core/dist/runtime/posix.js');
const nodeCore = await import('@usejunior/docx-core');
const { compareDocuments: nodeCompare } = await import('@usejunior/docx-compare');

// Differential checks include both padding boundaries, multi-block data, UTF-8,
// unpaired surrogates, binary subarrays and incremental updates.
for (const algorithm of ['sha256', 'sha1']) {
  for (const length of [0,1,55,56,63,64,65,119,120,127,128,1024,1000000]) {
    const bytes = Uint8Array.from({ length: length + 6 }, (_, i) => (i * 131 + length) % 256).subarray(3, length + 3);
    assert.equal(hash(bytes, algorithm), nodeHash(algorithm).update(bytes).digest('hex'));
  }
  for (const text of ['', 'abc', 'ﬁve\0dollars 😀 漢字', '\ud800', '\udfff']) {
    assert.equal(hash(text, algorithm), nodeHash(algorithm).update(text).digest('hex'));
    assert.equal(createHash(algorithm).update(text).update('\0').update(new Uint8Array([255, 0])).digest('hex'),
      nodeHash(algorithm).update(text).update('\0').update(new Uint8Array([255, 0])).digest('hex'));
  }
}
for (const path of ['', '.', '..', '/', '//', '//a', '///a', 'a/', 'a//b', '../a/../b/', '/a/../../b', '.hidden', 'a/..', 'a/b.xml.rels', 'word/_rels/document.xml.rels']) {
  for (const method of ['normalize', 'dirname', 'basename', 'extname']) {
    assert.equal(posix[method](path), nodePath.posix[method](path), `${method}(${path})`);
  }
  for (const other of ['word/document.xml', '../media/image.png', '', '/', 'word/']) {
    assert.equal(posix.join(path, other), nodePath.posix.join(path, other));
    assert.equal(posix.relative(path, other), nodePath.posix.relative('/' + path, '/' + other));
  }
}

const builtins = new Set(builtinModules.flatMap(name => [name, `node:${name}`]));
const browserBuild = contents => build({
  stdin: { contents, resolveDir: process.cwd() },
  platform: 'browser', format: 'iife', bundle: true, write: false, metafile: true,
  // Check every reachable import even if tree shaking could hide it today.
  treeShaking: false,
  plugins: [{ name: 'forbid-node-builtins', setup(builder) {
    builder.onResolve({ filter: /.*/ }, args => {
      if (builtins.has(args.path)) throw new Error(`Node built-in in browser graph: ${args.path} imported by ${args.importer}`);
    });
  } }],
});
const result = await browserBuild(`import * as core from '@usejunior/docx-core';
    import * as compare from '@usejunior/docx-compare';
    import { importRelationshipTarget } from './packages/docx-compare/dist/tagged/relationshipIdCollision.js';
    import { toBase64 } from './packages/docx-core/dist/runtime/bytes.js';
    globalThis.runtime = { core, compare, importRelationshipTarget, toBase64 };`);
// The entries for callers who install only @usejunior/safe-docx, bundled on their own.
const safeDocxResult = await browserBuild(`
    import * as safeDocxCompare from '@usejunior/safe-docx/compare';
    globalThis.safeDocxCompare = safeDocxCompare;`);
const safeDocxEditResult = await browserBuild(`
    import * as safeDocxEdit from '@usejunior/safe-docx/edit';
    globalThis.safeDocxEdit = safeDocxEdit;`);
const safeDocxEditInputs = Object.keys(safeDocxEditResult.metafile.inputs);
assert.ok(safeDocxEditInputs.includes('packages/safe-docx/edit.js'), 'safe-docx/edit is in its own bundle');
assert.deepEqual(safeDocxEditInputs.filter(path => /packages\/docx-(mcp|compare)\/|@modelcontextprotocol/.test(path)), [],
  '@usejunior/safe-docx/edit must load neither the MCP server nor comparison');
const safeDocxInputs = Object.keys(safeDocxResult.metafile.inputs);
assert.ok(safeDocxInputs.includes('packages/safe-docx/compare.js'), 'safe-docx/compare is in its own bundle');
assert.deepEqual(safeDocxInputs.filter(path => /packages\/docx-mcp\/|@modelcontextprotocol/.test(path)), [],
  '@usejunior/safe-docx/compare must not load the MCP server');
const browserErrors = [];
const context = createContext({ TextEncoder, TextDecoder, Uint8Array, ArrayBuffer, DataView, setTimeout, clearTimeout, structuredClone,
  console: { ...console, error: (...args) => browserErrors.push(args.map(String).join(' ')) } });
const pairPaths = ['tests/test_documents/text-box/source.docx', 'tests/test_documents/text-box/revised.docx'];
const pair = await Promise.all(pairPaths.map(path => readFile(path)));
const expected = await nodeCompare(pair[0], pair[1], { author: 'Differential', date: null });
const expectedArchive = await nodeCore.DocxArchive.load(expected.document);
context.differentialPair = pair.map(bytes => new Uint8Array(bytes));
context.expectedParts = Object.fromEntries(await Promise.all(expectedArchive.listFiles().sort().map(async path =>
  [path, Buffer.from(await expectedArchive.getFileBuffer(path)).toString('base64')])));
context.expectedStats = JSON.stringify(expected.stats);
context.expectedWarnings = JSON.stringify(expected.unrepresentedChanges);

context.imageFixture = new Uint8Array(await readFile('tests/test_documents/open-agreements/mutual-nda.docx'));
if (process.argv[2]) context.realFixture = new Uint8Array(await readFile(process.argv[2]));
context.self = context;
context.window = context;
runInContext(result.outputFiles[0].text, context);
runInContext(safeDocxResult.outputFiles[0].text, context);
runInContext(safeDocxEditResult.outputFiles[0].text, context);
await runInContext(`(async () => {
  if (typeof Buffer !== 'undefined' || typeof process !== 'undefined' || typeof require !== 'undefined') throw Error('Node global leaked');
  const {core, compare} = runtime;
  const spec = text => ({sections: [{blocks: [{kind: 'paragraph', runs: [{kind:'text', text}]}]}]});
  const original = await core.generateDocx(spec('Original contract text.'));
  const doc = await core.DocxDocument.load(original);
  doc.insertParagraphBookmarks('browser');
  const id = doc.readParagraphs().paragraphs[0].id;
  doc.replaceText({targetParagraphId:id, findText:'Original', replaceText:'Revised'});
  const edited = (await doc.toBuffer()).buffer;
  const reopened = await core.DocxDocument.load(edited);
  if (!reopened.readParagraphs().paragraphs[0].text.includes('Revised')) throw Error('Edit lost');
  const revised = await core.generateDocx(spec('Revised contract text.'));
  const result = await compare.compareDocuments(original, revised, {author:'Browser', date:null, revisionFidelity:true});
  const zip = await core.DocxArchive.load(result.document);
  const xml = await zip.getDocumentXml();
  if (!xml.includes('w:ins') || !xml.includes('w:del')) throw Error('Missing redline');
  if (!compare.acceptAllChanges(xml).includes('Revised')) throw Error('Accept failed');
  if (!compare.rejectAllChanges(xml).includes('Original')) throw Error('Reject failed');
  const differential = await compare.compareDocuments(differentialPair[0], differentialPair[1], {author:'Differential', date:null});
  const differentialArchive = await core.DocxArchive.load(differential.document);
  const names = differentialArchive.listFiles().sort();
  if (JSON.stringify(names) !== JSON.stringify(Object.keys(expectedParts))) throw Error('Browser/Node package parts differ');
  for (const path of names) {
    if (runtime.toBase64(await differentialArchive.getFileBuffer(path)) !== expectedParts[path]) throw Error('Browser/Node part bytes differ: ' + path);
  }
  if (JSON.stringify(differential.stats) !== expectedStats || JSON.stringify(differential.unrepresentedChanges) !== expectedWarnings) throw Error('Browser/Node comparison evidence differs');
  console.log('PASS: browser and native Node comparison part bytes, stats and warnings are identical.');
  const viaSafeDocx = await safeDocxCompare.compareDocuments(differentialPair[0], differentialPair[1], {author:'Differential', date:null});
  if (runtime.toBase64(viaSafeDocx.document) !== runtime.toBase64(differential.document)) throw Error('safe-docx/compare result differs');
  let refusal;
  try { await safeDocxCompare.compareDocuments(new Uint8Array(4), differentialPair[1]); } catch (error) { refusal = error; }
  if (!(refusal instanceof safeDocxCompare.ComparisonError) || safeDocxCompare.comparisonErrorInfo(refusal)?.code !== 'INPUT_NOT_ZIP') throw Error('safe-docx/compare refusal is not classified');
  console.log('PASS: @usejunior/safe-docx/compare, bundled alone without docx-mcp, gives the same redline.');
  const toEdit = await safeDocxEdit.DocxDocument.load(original);
  toEdit.insertParagraphBookmarks('browser');
  const targetParagraphId = toEdit.readParagraphs().paragraphs[0].id;
  const tracking = safeDocxEdit.createRevisionContext({author:'Browser', date:null,
    idState: safeDocxEdit.inferStartingRevisionIdState(...await toEdit.getRevisionSeedDocuments())});
  const {doc: trackedDoc} = await safeDocxEdit.applyCheckedEdit(toEdit, tracking, (copy, revisions) =>
    copy.replaceText({targetParagraphId, findText:'Original', replaceText:'Revised'}, revisions));
  const trackedXml = await (await core.DocxArchive.load((await trackedDoc.toBuffer()).buffer)).getDocumentXml();
  if (!/<w:del .*>Original<\\/w:delText>.*<w:ins .*>Revised<\\/w:t>/s.test(trackedXml)) throw Error('safe-docx/edit wrote no tracked change: ' + trackedXml);
  console.log('PASS: @usejunior/safe-docx/edit, bundled alone, makes a tracked, checked edit.');
  // Exercise binary relationship imports and auxiliary XML decoding with a real image-bearing DOCX.
  const mediaArchive = await core.DocxArchive.load(imageFixture);
  const mediaPath = mediaArchive.listFiles().find(path => path.startsWith('word/media/') && !path.endsWith('/'));
  const media = await mediaArchive.getFileBuffer(mediaPath);
  const changedMedia = new Uint8Array(media.length + 1);
  changedMedia.set(media);
  changedMedia[media.length] = 1;
  mediaArchive.setFile(mediaPath, changedMedia);
  let assetRefusal;
  try { await compare.compareDocuments(imageFixture, await mediaArchive.save(), {author:'Browser image', revisionFidelity:true}); } catch (error) { assetRefusal = error; }
  if (assetRefusal?.code !== 'REVISION_FIDELITY_VIOLATION') throw Error('Unreversible side-story asset swap was not refused');
  await compare.compareDocuments(imageFixture, await mediaArchive.save(), {author:'Browser image', revisionFidelity:false});
  const importedTarget = await runtime.importRelationshipTarget(
    await core.DocxArchive.load(imageFixture), 'word/header1.xml',
    {target:'media/image1.png', targetMode:null}, mediaArchive, 'word/header1.xml');
  if (importedTarget === 'media/image1.png') throw Error('Image collision reused changed bytes');
  const importedBytes = await mediaArchive.getFileBuffer('word/' + importedTarget);
  if (importedBytes.length !== media.length || !importedBytes.every((byte, index) => byte === media[index])) throw Error('Imported image bytes changed');
  const stillChanged = await mediaArchive.getFileBuffer(mediaPath);
  if (stillChanged.length !== changedMedia.length) throw Error('Existing image bytes changed');
  console.log('PASS: image-bearing real DOCX compares changed binary payloads without Buffer methods.');
  if (typeof realFixture !== 'undefined') {
    const real = await core.DocxDocument.load(realFixture);
    real.insertParagraphBookmarks('runtime-smoke');
    const paragraph = real.readParagraphs().paragraphs[0];
    real.replaceText({targetParagraphId:paragraph.id, findText:paragraph.text, replaceText:paragraph.text + ' Runtime smoke.'});
    const changed = (await real.toBuffer()).buffer;
    const comparison = await compare.compareDocuments(realFixture, changed, {author:'Runtime smoke', date:null, revisionFidelity:true});
    const realXml = await (await core.DocxArchive.load(comparison.document)).getDocumentXml();
    if (!realXml.includes('w:ins') || !compare.acceptAllChanges(realXml).includes('Runtime smoke.')) throw Error('Real DOCX comparison lost edit');
    if (compare.rejectAllChanges(realXml).includes('Runtime smoke.')) throw Error('Real DOCX reject retained edit');
    console.log('PASS: real DOCX browser edit/save/compare accept/reject (' + realFixture.length + ' input bytes).');
  }
  return {original:original.length, edited:edited.length, compared:result.document.length};
})()`, context);
assert.deepEqual(browserErrors, [], 'Browser console errors must never be silently swallowed');
console.log('PASS: browser bundle excludes Node built-ins; generation, edit/save/reopen and compare accept/reject execute without Node globals.');
console.log('PASS: SHA-256/SHA-1 bytes match node:crypto; POSIX package paths match node:path.');

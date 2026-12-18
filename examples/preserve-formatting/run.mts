import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DocxDocument, createRevisionContext, inferStartingRevisionIdState, replaceParagraphTextRange,
} from '@usejunior/docx-core';
import { mixedRunFixture, splitNameSteps } from '../../packages/docx-mcp/src/testing/mixed-run-fixture.js';
import { verifyName } from '../../packages/docx-mcp/src/testing/verify-mixed-run.js';

const dir = resolve(process.argv[2] ?? '.tmp/preserve-formatting');
await mkdir(dir, { recursive: true });
const path = (name: string) => join(dir, name);
const cli = fileURLToPath(new URL('../../packages/safe-docx/bin/safe-docx.js', import.meta.url));
function command(...args: string[]) {
  return JSON.parse(execFileSync(process.execPath, [cli, ...args], { encoding: 'utf8' }));
}

// The comment covers both words. The reviewer inserted " now" after the name.
const original = await mixedRunFixture('CFR');
await writeFile(path('original.docx'), original);
const { content } = command('read-file', path('original.docx'), '--format', 'json');
const steps = splitNameSteps(JSON.parse(content)[0].id);
await writeFile(path('steps.json'), JSON.stringify(steps, null, 2) + '\n');
for (const format of ['clean', 'tracked']) {
  command('batch-edit', path('original.docx'), '--plan-file-path', path('steps.json'),
    '--save-format', format, '-o', path(format + '.docx'));
}
await verifyName(original, await readFile(path('clean.docx')), 'CFR', true);

// Resolve only this example's edits. Leave the reviewer insertion intact.
const tracked = await readFile(path('tracked.docx'));
for (const accept of [true, false]) {
  const doc = await DocxDocument.load(tracked);
  const author = Array.from(doc.getParagraphs()[0]!.getElementsByTagName('w:ins'))
    .map(el => el.getAttribute('w:author')).find(a => a && a !== 'Reviewer');
  assert(author);
  if (accept) await doc.acceptAIEdits({ author });
  else await doc.rejectAIEdits({ author });
  const { buffer } = await doc.toBuffer();
  await verifyName(original, buffer, 'CFR', accept);
  await writeFile(path(accept ? 'accepted.docx' : 'rejected.docx'), buffer);
}

// In this fixture "Pay " precedes the seven-character name. The same edit
// must stop if a note or a reviewer insertion falls inside that range.
for (const scenario of ['C', 'CFR', 'CFX'] as const) {
  const source = await mixedRunFixture(scenario);
  const doc = await DocxDocument.load(source);
  const p = doc.getParagraphs()[0]!;
  const ctx = createRevisionContext({
    author: 'Example', idState: inferStartingRevisionIdState(...await doc.getRevisionSeedDocuments()),
  });
  const replace = () => replaceParagraphTextRange(p, 4, 11, [
    { text: 'Blue ', addRunProps: { bold: true } },
    { text: 'Jay', addRunProps: { italic: true } },
  ], ctx, { formattingMode: 'explicit', preserveReferences: true });
  if (scenario !== 'C') {
    const code = scenario === 'CFR' ? 'REFERENCE_IN_REPLACEMENT_RANGE' : 'UNSAFE_CONTAINER_BOUNDARY';
    assert.throws(replace, { code });
    console.log('Stopped safely', code);
    continue;
  }
  await writeFile(path('without-note.docx'), source);
  replace();
  await writeFile(path('explicit-tracked.docx'), (await doc.toBuffer()).buffer);
  await doc.acceptAIEdits({ author: 'Example' });
  const { buffer } = await doc.toBuffer();
  await verifyName(source, buffer, scenario, true);
  await writeFile(path('explicit-clean.docx'), buffer);
}
console.log('Verified mixed-run examples in', dir);

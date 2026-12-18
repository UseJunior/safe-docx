import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect } from 'vitest';
import { DocxDocument } from '@usejunior/docx-core';
import { createProgram } from './index.js';
import { testAllure } from '../testing/allure-test.js';
import { createTrackedTempDir, registerCleanup } from '../testing/session-test-utils.js';
import { mixedRunFixture, scenarios, splitNameSteps } from '../testing/mixed-run-fixture.js';
import { verifyName } from '../testing/verify-mixed-run.js';

registerCleanup();
const TEST_FEATURE = 'add-replacement-formatting-controls';
const test = testAllure.epic('Document Editing').withLabels({ feature: TEST_FEATURE });

async function cli(...args: string[]) {
  const out: string[] = [];
  const err: string[] = [];
  const program = createProgram({ write: line => out.push(line), writeError: line => err.push(line) });
  try {
    await program.parseAsync(['node', 'safe-docx', ...args]);
  } catch (error) {
    throw new Error(err.join('\n') || String(error));
  }
  return JSON.parse(out.join('\n'));
}

for (const scenario of scenarios) {
  test(`CLI mixed-run round trip in ${scenario}`, async () => {
    const dir = await createTrackedTempDir();
    const original = await mixedRunFixture(scenario);
    const input = join(dir, 'original.docx');
    await writeFile(input, original);
    const replace = ['replace-text', input, '--para', 'Target', '--old', 'Red Fox', '--new',
      '<b>Blue </b><i>Jay</i>', '--instruction', 'Rename', '--formatting-mode', 'explicit', '--preserve-references', 'true'];
    const blocked = join(dir, 'blocked.docx');
    const revision = scenario.includes('X');
    const note = scenario.includes('F');
    if (revision || note) {
      await expect(cli(...replace, '-o', blocked, '--save-format', 'tracked'))
        .rejects.toThrow(revision ? 'UNSAFE_CONTAINER_BOUNDARY' : 'REFERENCE_IN_REPLACEMENT_RANGE');
      await expect(readFile(blocked)).rejects.toMatchObject({ code: 'ENOENT' });
      expect(await readFile(input)).toEqual(original);
      if (revision) return;
    }
    const { content } = await cli('read-file', input, '--format', 'json');
    const steps = splitNameSteps(JSON.parse(content)[0].id);
    const plan = join(dir, 'steps.json');
    await writeFile(plan, JSON.stringify(steps));
    const args = note ? ['batch-edit', input, '--plan-file-path', plan] : replace;
    for (const format of ['clean', 'tracked']) {
      const path = join(dir, format + '.docx');
      await cli(...args, '-o', path, '--save-format', format);
      const bytes = await readFile(path);
      if (format === 'clean') {
        await verifyName(original, bytes, scenario, true);
        continue;
      }
      for (const accept of [true, false]) {
        const doc = await DocxDocument.load(bytes);
        const author = Array.from(doc.getParagraphs()[0]!.getElementsByTagName('w:ins'))
          .map(el => el.getAttribute('w:author')).find(a => a && a !== 'Reviewer');
        expect(author).toBeTruthy();
        if (accept) await doc.acceptAIEdits({ author: author! });
        else await doc.rejectAIEdits({ author: author! });
        await verifyName(original, (await doc.toBuffer()).buffer, scenario, accept);
      }
    }
  });
}

test.openspec('Explicit emphasis in a batch')('explicit batch steps clear untagged emphasis and independently set underline and strike', async () => {
  const dir = await createTrackedTempDir();
  const input = join(dir, 'input.docx');
  await writeFile(input, await mixedRunFixture('base'));
  const { content } = await cli('read-file', input, '--format', 'json');
  const steps = splitNameSteps(JSON.parse(content)[0].id);
  const plan = join(dir, 'steps.json');
  await writeFile(plan, JSON.stringify([{
    ...steps[1], formatting_mode: 'explicit', new_string: 'R<u><strike>uby</strike></u>',
  }]));
  const output = join(dir, 'clean.docx');
  await cli('batch-edit', input, '--plan-file-path', plan, '-o', output, '--save-format', 'clean');
  const p = (await DocxDocument.load(await readFile(output))).getParagraphs()[0]!;
  const runs = Array.from(p.getElementsByTagName('w:r'));
  const values = (text: string) => ['b', 'u', 'strike'].map(tag =>
    runs.find(r => r.textContent === text)?.getElementsByTagName('w:' + tag).item(0)?.getAttribute('w:val'));
  expect(values('R')).toEqual(['0', 'none', '0']);
  expect(values('uby')).toEqual(['0', 'single', '1']);
});

test.openspec('Protected replacement')('a guarded batch refuses an interior anchor before saving any steps', async () => {
  const dir = await createTrackedTempDir();
  const input = join(dir, 'input.docx');
  await writeFile(input, await mixedRunFixture('CFR'));
  const { content } = await cli('read-file', input, '--format', 'json');
  const steps = splitNameSteps(JSON.parse(content)[0].id);
  const plan = join(dir, 'steps.json');
  await writeFile(plan, JSON.stringify([
    { ...steps[0], old_string: 'Pay', new_string: 'Send' },
    { ...steps[1], old_string: 'Red Fox', new_string: 'Blue Jay' },
  ]));
  const output = join(dir, 'clean.docx');
  await expect(cli('batch-edit', input, '--plan-file-path', plan, '-o', output, '--save-format', 'clean'))
    .rejects.toThrow('REFERENCE_IN_REPLACEMENT_RANGE');
  await expect(readFile(output)).rejects.toMatchObject({ code: 'ENOENT' });
});

test('omitting formatting mode keeps the additive template and literal strike markup', async () => {
  const dir = await createTrackedTempDir();
  const input = join(dir, 'input.docx');
  await writeFile(input, await mixedRunFixture('base'));
  const output = join(dir, 'clean.docx');
  await cli('replace-text', input, '--para', 'Target', '--old', 'Red Fox',
    '--new', '<b>Blue </b><i>Jay</i><strike>!</strike>', '--instruction', 'Rename',
    '-o', output, '--save-format', 'clean');
  const p = (await DocxDocument.load(await readFile(output))).getParagraphs()[0]!;
  expect(p.textContent).toBe('Pay Blue Jay<strike>!</strike>.');
  const jay = Array.from(p.getElementsByTagName('w:r')).find(r => r.textContent === 'Jay')!;
  expect(jay.getElementsByTagName('w:b').length).toBe(1);
  expect(jay.getElementsByTagName('w:i').length).toBe(1);
});

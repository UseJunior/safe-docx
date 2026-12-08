/**
 * A comparison writes nothing to the console (openspec change
 * add-docx-compare-v1-contract). xmldom reports recoverable problems such as
 * an undefined entity through docx-core's parseXml, which prints them by
 * default; inside a comparison they are routed away from the caller's stderr.
 */

import JSZip from 'jszip';
import { afterEach, describe, expect, vi } from 'vitest';
import { compareDocuments } from '../index.js';
import { testAllure } from '../testing/allure-test.js';
import { buildDocxFromBodyXml } from '../testing/ooxml-fixtures.js';

const TEST_FEATURE = 'add-docx-compare-v1-contract';

const test = testAllure
  .epic('Document Comparison')
  .withLabels({ feature: TEST_FEATURE, story: 'Quiet Parsing', severity: 'normal' });

afterEach(() => {
  vi.restoreAllMocks();
});

/** Replace one part's text in a package. */
async function withPart(docx: Buffer, path: string, edit: (xml: string) => string): Promise<Buffer> {
  const zip = await JSZip.loadAsync(docx);
  zip.file(path, edit(await zip.file(path)!.async('string')));
  return zip.generateAsync({ type: 'nodebuffer' });
}

function spyOnConsole() {
  return (['error', 'warn', 'log', 'info', 'debug'] as const).map((method) =>
    vi.spyOn(console, method).mockImplementation(() => {}));
}

describe('quiet parsing', () => {
  test('a recoverable XML problem in an input writes nothing to the console', async () => {
    const original = await buildDocxFromBodyXml('<w:p><w:r><w:t>Alpha beta</w:t></w:r></w:p>');
    // An undefined entity: xmldom reports an error-level diagnostic and parses on.
    const revised = await withPart(
      await buildDocxFromBodyXml('<w:p><w:r><w:t>Alpha gamma</w:t></w:r></w:p>'),
      'word/document.xml',
      (xml) => xml.replace('Alpha gamma', 'Alpha&nbsp;gamma'),
    );
    const spies = spyOnConsole();
    const stderr = vi.spyOn(process.stderr, 'write');
    const stdout = vi.spyOn(process.stdout, 'write');

    await compareDocuments(original, revised, { author: 'Quiet', date: null });

    for (const spy of [...spies, stderr, stdout]) expect(spy).not.toHaveBeenCalled();
  }, 60_000);

  test('the default console reporting outside a comparison is unchanged', async () => {
    const { parseXml } = await import('@usejunior/docx-core');
    const [consoleError] = spyOnConsole();
    parseXml('<a>&nbsp;</a>');
    expect(consoleError).toHaveBeenCalledOnce();
  });
});

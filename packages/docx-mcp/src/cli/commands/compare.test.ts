import fs from 'node:fs/promises';
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import {
  makeMinimalDocx,
  makeMinimalDocxWithFooter,
  makeMinimalDocxWithTitlePage,
} from '../../testing/docx_test_utils.js';
import { createTrackedTempDir, registerCleanup } from '../../testing/session-test-utils.js';
import { runCompareCommand } from './compare.js';

registerCleanup();

describe('safe-docx compare command', () => {
  test('publishes the fixed revised-based tagged result', async () => {
    const tmpDir = await createTrackedTempDir('safe-docx-compare-default-');
    const originalPath = path.join(tmpDir, 'original.docx');
    const revisedPath = path.join(tmpDir, 'revised.docx');
    await Promise.all([
      fs.writeFile(originalPath, await makeMinimalDocx(['Original text'])),
      fs.writeFile(revisedPath, await makeMinimalDocx(['Revised text'])),
    ]);

    let result: Awaited<ReturnType<typeof runCompareCommand>>;
    result = await runCompareCommand({ originalPath, revisedPath });

    expect(result.package_base).toBe('revised');
    expect(result.output).toBe(path.join(tmpDir, 'revised.REDLINE.docx'));
    expect((await fs.stat(result.output)).isFile()).toBe(true);

    expect(result).not.toHaveProperty('unrepresented_changes');
    expect(result).not.toHaveProperty('warnings');
  });

  test('surfaces unrepresented changes and warnings when the revised document changes section properties (#1029)', async () => {
    const tmpDir = await createTrackedTempDir('safe-docx-compare-unrepresented-');
    const originalPath = path.join(tmpDir, 'original.docx');
    const revisedPath = path.join(tmpDir, 'revised.docx');
    await Promise.all([
      fs.writeFile(originalPath, await makeMinimalDocxWithTitlePage(['Body text'], false)),
      fs.writeFile(revisedPath, await makeMinimalDocxWithTitlePage(['Body text, revised'], true)),
    ]);

    let result: Awaited<ReturnType<typeof runCompareCommand>>;
    result = await runCompareCommand({ originalPath, revisedPath });

    expect(result.unrepresented_changes).toEqual([
      { scope: 'section', kind: 'changed', sectionIndex: 0 },
    ]);

    expect(result.warnings).toHaveLength(1);
    expect(result.warnings![0]).toContain('changed section properties in section 1');
    expect(result.warnings![0]).toContain('no tracked-change markup');
  });

  test('tracks a footer the revised document drops from a surviving section, with no warning (#1394)', async () => {
    const tmpDir = await createTrackedTempDir('safe-docx-compare-removed-footer-');
    const originalPath = path.join(tmpDir, 'original.docx');
    const revisedPath = path.join(tmpDir, 'revised.docx');
    await Promise.all([
      fs.writeFile(originalPath, await makeMinimalDocxWithFooter(['Body text'], 'Confidential')),
      fs.writeFile(revisedPath, await makeMinimalDocxWithFooter(['Body text, revised'], null)),
    ]);

    let result: Awaited<ReturnType<typeof runCompareCommand>>;
    result = await runCompareCommand({ originalPath, revisedPath });

    // CT_SectPrBase cannot carry the footer reference (#944), so the section
    // keeps a footer whose content is a tracked deletion: nothing is left
    // unrepresented to warn about.
    expect(result.unrepresented_changes).toBeUndefined();
    expect(result.warnings ?? []).toHaveLength(0);
  });
});

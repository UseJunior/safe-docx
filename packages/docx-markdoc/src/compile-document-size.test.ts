/**
 * compile passes docx-compare's paragraph limit through and keeps its typed
 * refusal: a document too large to compare is DOCUMENT_TOO_LARGE with its
 * sizes, even when a rationale must be materialized, never recast as a
 * rationale-anchor failure (#1725).
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1725
 */
import { describe, expect } from 'vitest';
import { buildSyntheticDocx } from '@usejunior/docx-core';
import { testAllure } from '../../docx-core/src/testing/allure-test.js';
import { compileMarkdoc } from './compile.js';
import { importDocxToMarkdoc } from './import.js';
import { requireMarkdoc } from './markdoc.js';

const test = testAllure.epic('Document Comparison').withLabels({ feature: 'Compile Document Size Limit' });

function replaceOperation(markdoc: string, before: string, after: string): string {
  const paragraph = requireMarkdoc(markdoc).scaffold.find((item) => item.originalText === before);
  if (!paragraph) throw new Error(`Synthetic paragraph not found: ${before}`);
  const block = new RegExp(`\\{% para id="${paragraph.id}"[\\s\\S]*?\\{% /para %\\}`);
  return markdoc.replace(block, [
    `{% change id="${paragraph.id}" fingerprint="${paragraph.fingerprint}" style="${paragraph.style}" edit="edit" format="inherit-source-paragraph" %}`,
    '{% before %}', before, '{% /before %}',
    '{% after %}', after, '{% /after %}',
    '{% /change %}',
  ].join('\n'));
}

describe('compile: document size limit', () => {
  test('maxParagraphs reaches the comparison, and its refusal survives rationale materialization', async () => {
    const source = await buildSyntheticDocx({ paragraphs: ['Alpha term.', 'Gamma term.', 'Delta term.'] });
    const imported = await importDocxToMarkdoc(source);
    const markdoc = replaceOperation(imported.markdoc, 'Alpha term.', 'Beta term.')
      + '\n{% rationale for="edit" visibility="external-facing" %}\nSynthetic explanation.\n{% /rationale %}\n';
    const identity = { author: 'Synthetic Revision Author', date: new Date('2026-08-16T14:30:00.000Z'), rationaleComments: { author: 'Synthetic Reviewer', initials: 'SR' } };
    const refusal = await compileMarkdoc(imported.anchoredSource, markdoc, { ...identity, maxParagraphs: 2 })
      .then(() => undefined, (error: unknown) => error);
    expect(refusal).toMatchObject({ code: 'DOCUMENT_TOO_LARGE', limit: 2, paragraphs: { original: 3, revised: 3 } });
    const compiled = await compileMarkdoc(imported.anchoredSource, markdoc, { ...identity, maxParagraphs: 3 });
    expect(compiled.tracked.length).toBeGreaterThan(0);
  }, 60_000);
});

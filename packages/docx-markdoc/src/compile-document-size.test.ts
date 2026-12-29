/**
 * Only a new table column is still tracked by comparing whole documents, so
 * only that compile passes on docx-compare's paragraph limit and its typed
 * refusal, DOCUMENT_TOO_LARGE with its sizes, never recast as a
 * rationale-anchor failure (#1725). Every other operation writes its own
 * revisions and has no such limit (#1957).
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1725
 */
import { describe, expect, test } from 'vitest';
import { buildDocxFromBodyXml, buildSyntheticDocx } from '@usejunior/docx-core/testing';
import { compileMarkdoc } from './compile.js';
import { importDocxToMarkdoc } from './import.js';
import { requireMarkdoc } from './markdoc.js';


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
  test('a text change has no paragraph limit; a table column keeps the comparison refusal, also with a rationale', async () => {
    const source = await buildSyntheticDocx({ paragraphs: ['Alpha term.', 'Gamma term.', 'Delta term.'] });
    const imported = await importDocxToMarkdoc(source);
    const markdoc = replaceOperation(imported.markdoc, 'Alpha term.', 'Beta term.')
      + '\n{% rationale for="edit" visibility="external-facing" %}\nSynthetic explanation.\n{% /rationale %}\n';
    const identity = { author: 'Synthetic Revision Author', date: new Date('2026-08-16T14:30:00.000Z'), rationaleComments: { author: 'Synthetic Reviewer', initials: 'SR' } };
    const compiled = await compileMarkdoc(imported.anchoredSource, markdoc, { ...identity, maxParagraphs: 2 });
    expect(compiled.certificate.passed).toBe(true);

    const cell = '<w:tc><w:tcPr><w:tcW w:w="2400" w:type="dxa"/></w:tcPr><w:p><w:r><w:t>Cell</w:t></w:r></w:p></w:tc>';
    const table = await importDocxToMarkdoc(await buildDocxFromBodyXml(
      `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2400"/></w:tblGrid><w:tr>${cell}</w:tr></w:tbl><w:p><w:r><w:t>After.</w:t></w:r></w:p>`,
    ));
    const anchor = requireMarkdoc(table.markdoc).scaffold.find((item) => item.originalText === 'Cell')!.id;
    const column = `${table.markdoc}\n{% insert-table-column anchor="${anchor}" width-twips=1200 edit="edit" %}\n{% column-cell text="New" /%}\n{% /insert-table-column %}\n`
      + '\n{% rationale for="edit" visibility="external-facing" %}\nSynthetic explanation.\n{% /rationale %}\n';
    await expect(compileMarkdoc(table.anchoredSource, column, { ...identity, maxParagraphs: 1 }))
      .rejects.toMatchObject({ code: 'DOCUMENT_TOO_LARGE', limit: 1, paragraphs: { original: 2, revised: 3 } });
  }, 60_000);
});

import { describe, expect, it } from 'vitest';
import { DocxDocument } from '@usejunior/docx-core';
import { buildSyntheticDocx } from '@usejunior/docx-core/testing';
import { compileMarkdoc } from './compile.js';
import { importDocxToMarkdoc } from './import.js';
import { parseMarkdoc, requireMarkdoc } from './markdoc.js';
import type { MarkdocEditIR } from './types.js';

const header = `{% source sha256="${'a'.repeat(64)}" paragraphs=1 /%}\n`;
const changeOpen = '{% change id="_bk_1" fingerprint="sha256:nfkc:x" style="Normal" edit="edit" format="inherit-source-paragraph" %}';
const change = (...body: string[]) => [header, changeOpen, ...body, '{% /change %}'].join('\n');
const insert = (tag: 'insert-after' | 'insert-before', ...body: string[]) =>
  [header, `{% ${tag} anchor="_bk_1" edit="add" %}`, ...body, `{% /${tag} %}`].join('\n');

/** The edits a file declares; the before/after layout must never show in them. */
const edits = (markdoc: string): Pick<MarkdocEditIR, 'scaffold' | 'operations'> => {
  const { scaffold, operations } = requireMarkdoc(markdoc);
  return { scaffold, operations };
};
const codes = (markdoc: string) => parseMarkdoc(markdoc).issues.map((entry) => entry.code);

const multiLine = change('{% before %}', 'Old text.', '{% /before %}', '{% after %}', 'New text.', '{% /after %}');

/** @see https://github.com/UseJunior/safe-docx/issues/1975 */
describe('one-line before/after state blocks', () => {
  it.each([
    ['both on one line each', change('{% before %}Old text.{% /before %}', '{% after %}New text.{% /after %}')],
    ['separated by a blank line', change('{% before %}Old text.{% /before %}', '', '{% after %}New text.{% /after %}')],
    ['both on the same line', change('{% before %}Old text.{% /before %} {% after %}New text.{% /after %}')],
    ['only before on one line', change('{% before %}Old text.{% /before %}', '{% after %}', 'New text.', '{% /after %}')],
    ['only after on one line', change('{% before %}', 'Old text.', '{% /before %}', '{% after %}New text.{% /after %}')],
    ['indented', change('  {% before %}Old text.{% /before %}', '  {% after %}New text.{% /after %}')],
    ['padded inside the tags', change('{% before %} Old text.  {% /before %}', '{% after %}\u00a0New text.\t{% /after %}')],
    ['with CRLF line endings', change('{% before %} Old text. {% /before %}', '{% after %} New text. {% /after %}').replaceAll('\n', '\r\n')],
  ])('reads a change %s as the multi-line form', (_name, markdoc) => {
    expect(edits(markdoc)).toEqual(edits(multiLine));
  });

  it.each(['insert-after', 'insert-before'] as const)('reads a one-line %s as the multi-line form', (tag) => {
    expect(edits(insert(tag, '{% after %}New text.{% /after %}')))
      .toEqual(edits(insert(tag, '{% after %}', 'New text.', '{% /after %}')));
  });

  it('keeps inline formatting offsets, wrapped lines and encoded edge spaces', () => {
    for (const after of [
      'Due: {% run-format underline="single" %}____{% /run-format %}.',
      '{% retain-format highlight="none" %}Old{% /retain-format %} text.',
      'First line\nsecond line.',
      '&#32;Encoded edges.&#32;',
    ]) {
      expect(edits(change('{% before %}Old text.{% /before %}', `{% after %}${after}{% /after %}`)), after)
        .toEqual(edits(change('{% before %}', 'Old text.', '{% /before %}', '{% after %}', after, '{% /after %}')));
    }
    const padded = change('{% before %}Old text.{% /before %}', '{% after %} &#32;Edges.&#32; {% /after %}');
    expect(edits(padded).scaffold[0]!.revisedText).toBe(' Edges. ');
  });

  it('counts a one-line insertion as one block for edit-level formatting', () => {
    const formatted = (...body: string[]) => insert('insert-after', ...body).replace('edit="add"', 'edit="add" underline="single"');
    expect(edits(formatted('{% after %}New text.{% /after %}')))
      .toEqual(edits(formatted('{% after %}', 'New text.', '{% /after %}')));
  });

  it.each(['{% after %}{% /after %}', '{% after %} {% /after %}'])('reads the empty after state %s as a deletion', (after) => {
    expect(edits(change('{% before %}Old text.{% /before %}', after)))
      .toEqual(edits(change('{% before %}', 'Old text.', '{% /before %}', '{% after %}', '{% /after %}')));
  });

  it.each([
    ['before the first state', change('Lost {% before %}Old.{% /before %}', '{% after %}New.{% /after %}')],
    ['between states on one line', change('{% before %}Old.{% /before %} lost {% after %}New.{% /after %}')],
    ['after the last state', change('{% before %}Old.{% /before %}', '{% after %}New.{% /after %} lost')],
    ['on its own line', change('{% before %}Old.{% /before %}', 'lost', '{% after %}New.{% /after %}')],
    ['in its own paragraph', change('{% before %}Old.{% /before %}', '', 'lost', '', '{% after %}New.{% /after %}')],
    ['as an encoded space', change('{% before %}Old.{% /before %}&#32;{% after %}New.{% /after %}')],
    ['as a no-break space', change('{% before %}Old.{% /before %}\u00a0{% after %}New.{% /after %}')],
    ['in a tag', change('{% before %}Old.{% /before %}', '{% run-format underline="single" %}lost{% /run-format %}', '{% after %}New.{% /after %}')],
    ['as code', change('{% before %}Old.{% /before %} `lost`', '{% after %}New.{% /after %}')],
    ['in an insertion', insert('insert-after', 'lost {% after %}New.{% /after %}')],
    ['beside multi-line states', change('{% before %}', 'Old.', '{% /before %}', 'lost', '{% after %}', 'New.', '{% /after %}')],
  ])('still rejects operative text %s', (_name, markdoc) => {
    expect(codes(markdoc)).toContain('TEXT_OUTSIDE_STATE');
  });

  it('rejects a one-line state with a line break just inside a tag', () => {
    expect(codes(change('{% before %}Old.{% /before %} {% after %}', 'New.{% /after %}'))).toContain('TEXT_OUTSIDE_STATE');
    expect(codes(change('{% before %}Old.{% /before %}', '{% after %}New.', '\u00a0{% /after %}'))).toContain('TEXT_OUTSIDE_STATE');
  });

  it('rejects a link definition, which Markdown would drop, wherever it stands in an edit', () => {
    const definition = '[lost]: http://lost.example "words"';
    const states = ['{% before %}Old.{% /before %}', '{% after %}New.{% /after %}'];
    const multiLineStates = ['{% before %}', 'Old.', '{% /before %}', '{% after %}', 'New.', '{% /after %}'];
    for (const [markdoc, line] of [
      [change(definition, ...states), 4],
      [change(...states, '', definition), 7],
      [change(states[0]!, '', definition, '', states[1]!), 6],
      [insert('insert-after', definition, states[1]!), 4],
      [change(definition, ...multiLineStates), 4],
      [change(...multiLineStates.slice(0, 4), definition, '{% /after %}'), 8],
    ] as const) {
      expect(parseMarkdoc(markdoc).issues, markdoc).toEqual(expect.arrayContaining([
        expect.objectContaining({ code: 'UNSUPPORTED_TEXT_SYNTAX', line, message: expect.stringContaining('link definition') }),
      ]));
    }
    const kept = '\\[kept]: http://kept.example';
    expect(edits(change('{% before %}', 'Old.', '{% /before %}', '{% after %}', kept, '{% /after %}')).scaffold[0]!.revisedText)
      .toBe('[kept]: http://kept.example');
  });

  it('rejects states wrapped in Markdown and names the accepted layouts', () => {
    for (const markdoc of [
      change('- {% before %}Old.{% /before %}', '- {% after %}New.{% /after %}'),
      change('**{% before %}Old.{% /before %}**', '{% after %}New.{% /after %}'),
    ]) {
      const found = parseMarkdoc(markdoc).issues.find((entry) => entry.code === 'TEXT_OUTSIDE_STATE');
      expect(found?.message).toContain('{% after %}Text.{% /after %}');
      expect(found?.message).toContain('own lines');
    }
  });

  it('applies the state rules to one-line states', () => {
    const before = '{% before %}Old.{% /before %}';
    const after = '{% after %}New.{% /after %}';
    expect(codes(change(before))).toContain('INVALID_CHANGE_STATES');
    expect(codes(change(before, after, after))).toContain('INVALID_CHANGE_STATES');
    expect(codes(insert('insert-after', before, after))).toContain('INVALID_INSERT_STATES');
    expect(codes(change(before, '{% after %}{% before %}Hidden{% /before %}{% /after %}'))).toContain('UNSUPPORTED_TEXT_SYNTAX');
    expect(codes(change(before, '{% after %}**Bold**{% /after %}'))).toContain('UNSUPPORTED_TEXT_SYNTAX');
    expect(codes(change('{% before %}{% run-format underline="single" %}Old.{% /run-format %}{% /before %}', after))).toContain('RUN_FORMAT_OUTSIDE_AFTER');
  });

  it('compiles the forms from the report', async () => {
    const imported = await importDocxToMarkdoc(await buildSyntheticDocx({ paragraphs: ['First paragraph.', 'Second paragraph.'] }));
    const second = requireMarkdoc(imported.markdoc).scaffold[1]!;
    const attributes = `id="${second.id}" fingerprint="${second.fingerprint}" style="${second.style}"`;
    const changed = imported.markdoc.replace(`{% para ${attributes} %}\nSecond paragraph.\n{% /para %}`, [
      `{% change ${attributes} edit="revise" format="inherit-source-paragraph" %}`,
      '{% before %}Second paragraph.{% /before %}',
      '{% after %}Second, revised.{% /after %}',
      '{% /change %}',
    ].join('\n'));
    expect(changed).not.toBe(imported.markdoc);
    const inserted = `${changed}\n{% insert-after anchor="${second.id}" edit="add" %}\n{% after %}The new paragraph.{% /after %}\n{% /insert-after %}\n`;
    const result = await compileMarkdoc(imported.anchoredSource, inserted);
    expect(result.certificate.passed).toBe(true);
    expect((await DocxDocument.load(result.clean)).getParagraphs().map((paragraph) => paragraph.textContent))
      .toEqual(['First paragraph.', 'Second, revised.', 'The new paragraph.']);
  });
});

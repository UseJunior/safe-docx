import { describe, expect, test } from 'vitest';
import { DocxDocument, OOXML } from '@usejunior/docx-core';
import { buildDocxWithAncillaryParts } from '@usejunior/docx-core/testing';
import { compileMarkdoc } from './compile.js';
import { importDocxToMarkdoc } from './import.js';

const KINDS = {
  footnote: { part: 'footnotes', mark: '<w:footnoteRef/>', reference: '<w:footnoteReference w:id="2"/>', range: false },
  comment: { part: 'comments', mark: '<w:annotationRef/>', reference: '<w:commentReference w:id="2"/>', range: true },
} as const;
type Kind = keyof typeof KINDS;

async function noted(kind: Kind, content: string): Promise<Buffer> {
  const { part, reference, range } = KINDS[kind];
  const [start, end] = range ? ['<w:commentRangeStart w:id="2"/>', '<w:commentRangeEnd w:id="2"/>'] : ['', ''];
  return buildDocxWithAncillaryParts({
    bodyXml: `<w:p>${start}<w:r><w:t>Body</w:t></w:r>${end}<w:r>${reference}</w:r></w:p>`,
    sectPrXml: '<w:sectPr/>',
    relationships: [{ id: 'rIdN', type: `${OOXML.R_NS}/${part}`, target: `${part}.xml` }],
    parts: [{
      path: `word/${part}.xml`,
      contentType: `application/vnd.openxmlformats-officedocument.wordprocessingml.${part}+xml`,
      xml: `<w:${part} xmlns:w="${OOXML.W_NS}"><w:${kind} w:id="2" w:author="Other" w:initials="O"><w:p>${content}</w:p></w:${kind}></w:${part}>`,
    }],
  });
}

/**
 * Import skipped the whole run with the mark. A comment or footnote lost the
 * text in that run when the unedited Markdoc was compiled (#2081).
 * @conformance ECMA-376 edition 5, Part 1 § 17.11.13
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.4.2
 */
describe('a note whose number mark shares a run with its text', () => {
  const text = (content: string) => `<w:t xml:space="preserve">${content}</w:t>`;
  const shapes: Record<string, (mark: string) => string> = {
    'one run': (mark) => `<w:r>${mark}${text('Old text.')}</w:r>`,
    'one run, with a space after the mark': (mark) => `<w:r>${mark}${text(' Old text.')}</w:r>`,
    'text that continues in another run': (mark) => `<w:r>${mark}${text('Old')}</w:r><w:r>${text(' ')}</w:r><w:r>${text('text.')}</w:r>`,
  };
  for (const kind of ['footnote', 'comment'] as const) {
    for (const [shape, content] of Object.entries(shapes)) {
      test(`${kind}: ${shape}, is imported and survives a round trip`, async () => {
        const imported = await importDocxToMarkdoc(await noted(kind, content(KINDS[kind].mark)));
        const body = imported.annotations[0]!.body.map((paragraph) => paragraph.runs.map((run) => run.text).join('')).join('\n');
        expect(body.trim()).toBe('Old text.');
        const { tracked } = await compileMarkdoc(imported.anchoredSource, imported.markdoc, { annotationPresentation: { unspecified: { as: kind } } });
        const document = await DocxDocument.load(tracked);
        const notes = kind === 'footnote' ? await document.getFootnotes() : await document.getComments();
        expect(notes.map((note) => note.text.trim())).toEqual(['Old text.']);
        // Compile writes one space after a footnote's number; the source's own must not be added to it.
        if (kind === 'footnote') expect(notes[0]!.text).not.toMatch(/^\s{2}/u);
      }, 30_000);
    }
  }

  /** Compile writes one space after the number, so import takes exactly one space, the separator, from the text. */
  for (const [shape, content, compiled] of [
    ['two spaces after the mark', `<w:r><w:footnoteRef/>${text('  Old text.')}</w:r>`, '  Old text.'],
    ['text before the mark', `<w:r>${text(' A')}</w:r><w:r><w:footnoteRef/>${text(' Old text.')}</w:r>`, '  A Old text.'],
  ] as const) {
    test(`footnote: ${shape}, keeps its other spaces`, async () => {
      const imported = await importDocxToMarkdoc(await noted('footnote', content));
      const { tracked } = await compileMarkdoc(imported.anchoredSource, imported.markdoc, { annotationPresentation: { unspecified: { as: 'footnote' } } });
      expect((await (await DocxDocument.load(tracked)).getFootnotes()).map((note) => note.text)).toEqual([compiled]);
    }, 30_000);
  }
});

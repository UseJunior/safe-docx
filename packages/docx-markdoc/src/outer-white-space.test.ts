import { describe, expect, test } from 'vitest';
import { DocxArchive, DocxDocument, OOXML, parseXml } from '@usejunior/docx-core';
import { buildDocxFromBodyXml, buildDocxWithAncillaryParts } from '@usejunior/docx-core/testing';
import { compileMarkdoc } from './compile.js';
import { importDocxToMarkdoc } from './import.js';
import { requireMarkdoc } from './markdoc.js';

/**
 * The Markdoc parser drops white space at the ends of a paragraph, and not only
 * ordinary spaces. Import protected those alone, so a comment or footnote lost
 * a no-break space, and a body paragraph with one could not be compiled (#2092).
 */
const TEXTS: Record<string, string> = {
  'a no-break space at the start': '\u00a0Old text.',
  'a no-break space at the end': 'Old text.\u00a0',
  'only a no-break space': '\u00a0',
  'a no-break space and a space': '\u00a0 Old text. \u00a0',
  'a no-break space beside a tab': '\t\u00a0Old text.\u00a0\t',
  'an em space': '\u2003Old text.\u2003',
  'an ideographic space': '\u3000Old text.',
  'ordinary spaces': '  Old text.  ',
  'a no-break space before what looks like a list': '\u00a01. Old text.',
};
const run = (text: string, properties = '') =>
  `<w:r>${properties}${text.split('\t').map((part) => (part ? `<w:t xml:space="preserve">${part}</w:t>` : '')).join('<w:tab/>')}</w:r>`;

const KINDS = {
  footnote: { part: 'footnotes', mark: `<w:r><w:footnoteRef/></w:r>${run(' ')}`, reference: '<w:footnoteReference w:id="2"/>', start: '', end: '' },
  comment: { part: 'comments', mark: '<w:r><w:annotationRef/></w:r>', reference: '<w:commentReference w:id="2"/>', start: '<w:commentRangeStart w:id="2"/>', end: '<w:commentRangeEnd w:id="2"/>' },
} as const;

async function noted(kind: keyof typeof KINDS, content: string, mark: string = KINDS[kind].mark): Promise<Buffer> {
  const { part, reference, start, end } = KINDS[kind];
  return buildDocxWithAncillaryParts({
    bodyXml: `<w:p>${start}${run('Body')}${end}<w:r>${reference}</w:r></w:p>`,
    sectPrXml: '<w:sectPr/>',
    relationships: [{ id: 'rIdN', type: `${OOXML.R_NS}/${part}`, target: `${part}.xml` }],
    parts: [{
      path: `word/${part}.xml`,
      contentType: `application/vnd.openxmlformats-officedocument.wordprocessingml.${part}+xml`,
      xml: `<w:${part} xmlns:w="${OOXML.W_NS}"><w:${kind} w:id="2" w:author="Other" w:initials="O"><w:p>${mark}${content}</w:p></w:${kind}></w:${part}>`,
    }],
  });
}

/** The document after an import and a compile without edits. */
async function compiled(kind: keyof typeof KINDS, docx: Buffer): Promise<Buffer> {
  const imported = await importDocxToMarkdoc(docx);
  return (await compileMarkdoc(imported.anchoredSource, imported.markdoc, { annotationPresentation: { unspecified: { as: kind } } })).tracked;
}

async function roundTrip(kind: keyof typeof KINDS, content: string): Promise<string[]> {
  const document = await DocxDocument.load(await compiled(kind, await noted(kind, content)));
  return (kind === 'footnote' ? await document.getFootnotes() : await document.getComments()).map((note) => note.text);
}

describe('white space at the ends of a paragraph survives import and compile', () => {
  for (const [name, text] of Object.entries(TEXTS)) {
    // Import does not list a blank body paragraph; it stays as the source has it.
    if (text.trim()) test(`body: ${name}`, async () => {
      const imported = await importDocxToMarkdoc(await buildDocxFromBodyXml(`<w:p>${run(text)}</w:p><w:p>${run('Next.')}</w:p>`));
      expect(requireMarkdoc(imported.markdoc).scaffold.map((paragraph) => paragraph.originalText)).toEqual([text, 'Next.']);
      expect((await compileMarkdoc(imported.anchoredSource, imported.markdoc)).certificate.passed).toBe(true);
    }, 30_000);

    if (text.includes('\t')) continue; // Import refuses a tab in a note.
    // Compile writes one space between a footnote's number and its text.
    test(`footnote: ${name}`, async () => {
      expect(await roundTrip('footnote', run(text))).toEqual([` ${text}`]);
    }, 30_000);

    test(`comment: ${name}`, async () => {
      expect(await roundTrip('comment', run(text))).toEqual([text]);
    }, 30_000);
  }

  // The text is read from the part: getComments leaves the run of the mark out.
  test('comment: a no-break space in the run of the mark does not grow', async () => {
    let docx = await noted('comment', run('Old text.'), '<w:r><w:annotationRef/><w:t xml:space="preserve">\u00a0</w:t></w:r>');
    for (let round = 0; round < 2; round += 1) {
      docx = await compiled('comment', docx);
      const comments = parseXml(await (await DocxArchive.load(docx)).getFile('word/comments.xml') ?? '');
      expect(comments.documentElement!.textContent).toBe('\u00a0Old text.');
    }
  }, 30_000);

  test('header and table cell: a no-break space at both ends', async () => {
    const text = '\u00a0Old text.\u00a0';
    const source = await buildDocxWithAncillaryParts({
      bodyXml: `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="5000"/></w:tblGrid><w:tr><w:tc><w:p>${run(text)}</w:p></w:tc></w:tr></w:tbl><w:p>${run('Next.')}</w:p>`,
      sectPrXml: '<w:sectPr><w:headerReference w:type="default" r:id="rIdH"/></w:sectPr>',
      relationships: [{ id: 'rIdH', type: `${OOXML.R_NS}/header`, target: 'header1.xml' }],
      parts: [{
        path: 'word/header1.xml',
        contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml',
        xml: `<w:hdr xmlns:w="${OOXML.W_NS}"><w:p>${run(text)}</w:p></w:hdr>`,
      }],
    });
    const imported = await importDocxToMarkdoc(source);
    expect(imported.markdoc.split('\n').filter((line) => line === '&#160;Old text.&#160;')).toHaveLength(2);
    expect((await compileMarkdoc(imported.anchoredSource, imported.markdoc)).certificate.passed).toBe(true);
  }, 30_000);

  test('comment: a no-break space at the end of a bold run', async () => {
    expect(await roundTrip('comment', `${run('\u00a0Old\u00a0', '<w:rPr><w:b/></w:rPr>')}${run('text.')}`)).toEqual(['\u00a0Old\u00a0text.']);
  }, 30_000);
});

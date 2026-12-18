import { describe, expect, test } from 'vitest';
import JSZip from 'jszip';
import { OOXML } from '../src/primitives/namespaces.js';
import { parseXml } from '../src/primitives/xml.js';
import { getFootnote, getFootnotes } from '../src/primitives/footnotes.js';
import { DocxZip } from '../src/primitives/zip.js';
import { parseStylesXml } from '../src/primitives/styles.js';

// One TEST_FEATURE per file; this file covers the structured-footnote model
// upgrade (multi-paragraph bodies + run-level formatting + plural refs).

function makeDocumentXml(bodyXml: string): string {
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:document xmlns:w="${OOXML.W_NS}" xmlns:r="${OOXML.R_NS}">` +
    `<w:body>${bodyXml}</w:body>` +
    `</w:document>`
  );
}

function bookmarkedParagraph(id: string, innerXml: string): string {
  return (
    `<w:p>` +
    `<w:bookmarkStart w:id="0" w:name="${id}"/>` +
    innerXml +
    `<w:bookmarkEnd w:id="0"/>` +
    `</w:p>`
  );
}

/** A paragraph carrying a footnote reference to `noteId`. */
function refParagraph(bookmarkId: string, text: string, noteId: number): string {
  return bookmarkedParagraph(
    bookmarkId,
    `<w:r><w:t>${text}</w:t></w:r>` +
      `<w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteReference w:id="${noteId}"/></w:r>`,
  );
}

function footnotesXml(footnoteEntries: string): string {
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:footnotes xmlns:w="${OOXML.W_NS}" xmlns:w14="${OOXML.W14_NS}">` +
    `<w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>` +
    `<w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>` +
    footnoteEntries +
    `</w:footnotes>`
  );
}

/** A footnote body paragraph with the auto-number glyph run + a body text run. */
function footnoteBodyParagraph(bodyRunsXml: string): string {
  return (
    `<w:p><w:pPr><w:pStyle w:val="FootnoteText"/></w:pPr>` +
    `<w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteRef/></w:r>` +
    `<w:r><w:t xml:space="preserve"> </w:t></w:r>` +
    bodyRunsXml +
    `</w:p>`
  );
}

async function loadZip(files: Record<string, string>): Promise<DocxZip> {
  const zip = new JSZip();
  for (const [name, content] of Object.entries(files)) zip.file(name, content);
  const buffer = (await zip.generateAsync({ type: 'nodebuffer' })) as Buffer;
  return DocxZip.load(buffer);
}

const STYLES_XML =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
  `<w:styles xmlns:w="${OOXML.W_NS}"></w:styles>`;

describe('structured footnote model', () => {
  test(
    'Zero user footnotes yields empty result',
    async () => {
      const documentXml = await makeDocumentXml(bookmarkedParagraph('_bk_a', '<w:r><w:t>Body.</w:t></w:r>'));
      const notes = await (async () => {
        const zip = await loadZip({ 'word/document.xml': documentXml });
        return getFootnotes(zip, parseXml(documentXml));
      })();
      expect(notes).toEqual([]);
    },
  );

  test('single footnote exposes paragraphs and plural refs',
    async () => {
      const files = await (async () => {
        const documentXml = makeDocumentXml(refParagraph('_bk_anchor', 'See note', 1));
        const fnXml = footnotesXml(
          `<w:footnote w:id="1">${footnoteBodyParagraph('<w:r><w:t>Alpha body.</w:t></w:r>')}</w:footnote>`,
        );
        return { documentXml, fnXml };
      })();
      const note = await (async () => {
        const zip = await loadZip({
          'word/document.xml': files.documentXml,
          'word/footnotes.xml': files.fnXml,
          'word/styles.xml': STYLES_XML,
        });
        return getFootnote(zip, parseXml(files.documentXml), 1, parseStylesXml(parseXml(STYLES_XML)));
      })();
      expect(note).not.toBeNull();
      expect(note!.id).toBe(1);
      expect(note!.displayNumber).toBe(1);
      // The leading separator space run (Word's number+space+text shape) is
      // faithfully retained, exactly as extractFootnoteText has always done.
      expect(note!.text).toBe(' Alpha body.');
      expect(note!.anchoredParagraphId).toBe('_bk_anchor');
      expect(note!.refParagraphIds).toEqual(['_bk_anchor']);
      expect(note!.paragraphs).toHaveLength(1);
      expect(note!.paragraphs[0]).toMatchObject({ text: ' Alpha body.', style: 'FootnoteText' });
    },
  );

  test(
    'Multi-paragraph footnote body preserved',
    async () => {
      const files = await (async () => {
        const documentXml = makeDocumentXml(refParagraph('_bk_anchor', 'See', 1));
        const fnXml = footnotesXml(
          `<w:footnote w:id="1">` +
            footnoteBodyParagraph('<w:r><w:t>First para.</w:t></w:r>') +
            `<w:p><w:pPr><w:pStyle w:val="FootnoteText"/></w:pPr><w:r><w:t>Second para.</w:t></w:r></w:p>` +
            `</w:footnote>`,
        );
        return { documentXml, fnXml };
      })();
      const note = await (async () => {
        const zip = await loadZip({
          'word/document.xml': files.documentXml,
          'word/footnotes.xml': files.fnXml,
        });
        return getFootnote(zip, parseXml(files.documentXml), 1);
      })();
      expect(note!.paragraphs).toHaveLength(2);
      // First paragraph carries the separator space run; the second is a bare
      // continuation paragraph with no glyph/space.
      expect(note!.paragraphs.map((p) => p.text)).toEqual([' First para.', 'Second para.']);
      expect(note!.text).toBe(' First para.\nSecond para.');
    },
  );

  test(
    'Footnote-internal run formatting preserved',
    async () => {
      const files = await (async () => {
        const documentXml = makeDocumentXml(refParagraph('_bk_anchor', 'See', 1));
        const body =
          `<w:r><w:t xml:space="preserve">plain </w:t></w:r>` +
          `<w:r><w:rPr><w:b/></w:rPr><w:t>bold</w:t></w:r>` +
          `<w:r><w:t xml:space="preserve"> </w:t></w:r>` +
          `<w:r><w:rPr><w:i/></w:rPr><w:t>italic</w:t></w:r>`;
        const fnXml = footnotesXml(
          `<w:footnote w:id="1">${footnoteBodyParagraph(body)}</w:footnote>`,
        );
        return { documentXml, fnXml };
      })();
      const note = await (async () => {
        const zip = await loadZip({
          'word/document.xml': files.documentXml,
          'word/footnotes.xml': files.fnXml,
        });
        return getFootnote(zip, parseXml(files.documentXml), 1);
      })();
      {
        const tagged = note!.paragraphs[0]!.tagged_text;
        expect(tagged).toContain('<b>bold</b>');
        expect(tagged).toContain('<i>italic</i>');
        expect(note!.paragraphs[0]!.text).toBe(' plain bold italic');
      }
    },
  );

  test('footnote tags carry font and size only where declared above the document defaults (#753)',
    async () => {
      const files = await (async () => {
        const documentXml = makeDocumentXml(refParagraph('_bk_anchor', 'See', 1));
        const body =
          `<w:r><w:t xml:space="preserve">inherited </w:t></w:r>` +
          `<w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/></w:rPr><w:t>arial</w:t></w:r>` +
          `<w:r><w:rPr><w:rStyle w:val="Sans"/><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman"/></w:rPr><w:t>restated</w:t></w:r>`;
        const fnXml = footnotesXml(`<w:footnote w:id="1">${footnoteBodyParagraph(body)}</w:footnote>`);
        const stylesXml =
          `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
          `<w:styles xmlns:w="${OOXML.W_NS}">` +
          `<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman"/>` +
          `<w:sz w:val="24"/></w:rPr></w:rPrDefault></w:docDefaults>` +
          `<w:style w:type="paragraph" w:styleId="FootnoteText"><w:rPr><w:sz w:val="18"/></w:rPr></w:style>` +
          `<w:style w:type="character" w:styleId="Sans"><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/></w:rPr></w:style>` +
          `</w:styles>`;
        return { documentXml, fnXml, stylesXml };
      })();
      const note = await (async () => {
        const zip = await loadZip({
          'word/document.xml': files.documentXml,
          'word/footnotes.xml': files.fnXml,
        });
        return getFootnote(zip, parseXml(files.documentXml), 1, parseStylesXml(parseXml(files.stylesXml)));
      })();
      {
        const tagged = note!.paragraphs[0]!.tagged_text;
        // Only the run that restates the default font directly, over a style
        // that would otherwise show through, carries it.
        expect(tagged.match(/face="Times New Roman"/g)).toHaveLength(1);
        expect(tagged).toContain('face="Times New Roman">restated');
        expect(tagged).toContain('face="Arial"');
        expect(tagged).toContain('size="9"');
        expect(tagged).not.toContain('size="12"');
      }
    },
  );

  test(
    'Reference paragraph ids are an array',
    async () => {
      const files = await (async () => {
        const documentXml = makeDocumentXml(
          refParagraph('_bk_first', 'First anchor', 1) + refParagraph('_bk_second', 'Second anchor', 1),
        );
        const fnXml = footnotesXml(
          `<w:footnote w:id="1">${footnoteBodyParagraph('<w:r><w:t>Shared note.</w:t></w:r>')}</w:footnote>`,
        );
        return { documentXml, fnXml };
      })();
      const note = await (async () => {
        const zip = await loadZip({
          'word/document.xml': files.documentXml,
          'word/footnotes.xml': files.fnXml,
        });
        return getFootnote(zip, parseXml(files.documentXml), 1);
      })();
      expect(note!.refParagraphIds).toEqual(['_bk_first', '_bk_second']);
      expect(note!.anchoredParagraphId).toBe('_bk_first');
    },
  );

  test('footnote containing a nested footnote reference reads cleanly',
    async () => {
      const files = await (async () => {
        const documentXml = makeDocumentXml(refParagraph('_bk_anchor', 'See', 1));
        const nestedBody =
          `<w:r><w:t xml:space="preserve">outer </w:t></w:r>` +
          `<w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteReference w:id="2"/></w:r>`;
        const fnXml = footnotesXml(
          `<w:footnote w:id="1">${footnoteBodyParagraph(nestedBody)}</w:footnote>` +
            `<w:footnote w:id="2">${footnoteBodyParagraph('<w:r><w:t>inner note.</w:t></w:r>')}</w:footnote>`,
        );
        return { documentXml, fnXml };
      })();
      const notes = await (async () => {
        const zip = await loadZip({
          'word/document.xml': files.documentXml,
          'word/footnotes.xml': files.fnXml,
        });
        return getFootnotes(zip, parseXml(files.documentXml));
      })();
      {
        const byId = new Map(notes.map((n) => [n.id, n]));
        // Outer body text is the separator space + "outer "; the nested
        // footnoteReference glyph run contributes no text.
        expect(byId.get(1)!.text).toBe(' outer ');
        expect(byId.get(2)!.text).toBe(' inner note.');
      }
    },
  );
});

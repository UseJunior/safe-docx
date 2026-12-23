import { describe, expect, test } from 'vitest';
import JSZip from 'jszip';
import { DOMParser } from '@xmldom/xmldom';
import { buildSyntheticDocx } from '@usejunior/docx-core/testing';
import { compareDocumentsAtomizer, noteDefinitionRequiresCollisionSafeFallback } from './pipeline.js';
import { acceptAllChanges, rejectAllChanges } from './trackChangesAcceptorAst.js';
import { duplicateRevisionIdsInPackage } from '../testing/revisionIdUniqueness.js';


async function resultParts(docx: Buffer) {
  const zip = await JSZip.loadAsync(docx);
  const read = async (path: string): Promise<string | null> =>
    (await zip.file(path)?.async('string')) ?? null;
  return {
    documentXml: await read('word/document.xml'),
    footnotesXml: await read('word/footnotes.xml'),
    endnotesXml: await read('word/endnotes.xml'),
    contentTypesXml: await read('[Content_Types].xml'),
    relsXml: await read('word/_rels/document.xml.rels'),
  };
}

async function replaceUserFootnoteContent(docx: Buffer, content: string): Promise<Buffer> {
  const zip = await JSZip.loadAsync(docx);
  const path = 'word/footnotes.xml';
  const xml = await zip.file(path)!.async('string');
  zip.file(
    path,
    xml.replace(
      /(<w:footnote w:id="1">)[\s\S]*?(<\/w:footnote>)/,
      `$1${content}$2`,
    ),
  );
  return zip.generateAsync({ type: 'nodebuffer' });
}

async function addSecondFootnote(docx: Buffer, text: string): Promise<Buffer> {
  const zip = await JSZip.loadAsync(docx);
  const documentPath = 'word/document.xml';
  const documentXml = await zip.file(documentPath)!.async('string');
  zip.file(
    documentPath,
    documentXml.replace(
      '</w:p>',
      '<w:r><w:footnoteReference w:id="2"/></w:r></w:p>',
    ),
  );
  const footnotePath = 'word/footnotes.xml';
  const footnotesXml = await zip.file(footnotePath)!.async('string');
  zip.file(
    footnotePath,
    footnotesXml.replace(
      '</w:footnotes>',
      `<w:footnote w:id="2"><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:footnote>` +
        '</w:footnotes>',
    ),
  );
  return zip.generateAsync({ type: 'nodebuffer' });
}

describe('pipeline auxiliary note publication', () => {
  test('rebuild creates referenced footnote and endnote parts with package metadata', async () => {
    let original: Buffer;
    let revised: Buffer;
    let result: Awaited<ReturnType<typeof compareDocumentsAtomizer>>;

    original = await buildSyntheticDocx({ paragraphs: ['Stable body text'] });
    revised = await buildSyntheticDocx({
      paragraphs: ['Stable body text'],
      footnoteOnParagraph: 0,
      footnoteText: 'Inserted footnote definition',
      endnoteOnParagraph: 0,
      endnoteText: 'Inserted endnote definition',
    });

    result = await compareDocumentsAtomizer(original, revised, {
      author: 'Pipeline test',
      date: new Date('2025-01-01T00:00:00Z'),
    });

    {
      const parts = await resultParts(result.document);
      expect(parts.documentXml).toContain('<w:ins');
      expect(parts.documentXml).toContain('<w:footnoteReference w:id="1"');
      expect(parts.documentXml).toContain('<w:endnoteReference w:id="1"');
    }

    {
      const parts = await resultParts(result.document);
      expect(parts.footnotesXml).toContain('Inserted footnote definition');
      expect(parts.footnotesXml).toContain('w:type="separator"');
      expect(parts.footnotesXml).toContain('w:type="continuationSeparator"');
      expect(parts.endnotesXml).toContain('Inserted endnote definition');
      expect(parts.endnotesXml).toContain('w:type="separator"');
      expect(parts.endnotesXml).toContain('w:type="continuationSeparator"');
    }

    {
      const parts = await resultParts(result.document);
      expect(parts.contentTypesXml).toContain('PartName="/word/footnotes.xml"');
      expect(parts.contentTypesXml).toContain('PartName="/word/endnotes.xml"');
      expect(parts.relsXml).toContain('Target="footnotes.xml"');
      expect(parts.relsXml).toContain('Target="endnotes.xml"');
      expect(result.ancillaryFieldEvidence).toMatchObject({
        status: 'passed',
      });
    }
  });

  test('rebuild compares corresponding collision-renumbered footnote definitions in place', async () => {
    let original: Buffer;
    let revised: Buffer;
    let result: Awaited<ReturnType<typeof compareDocumentsAtomizer>>;

    original = await buildSyntheticDocx({
      paragraphs: ['Original body'],
      footnoteOnParagraph: 0,
      footnoteText: 'Original footnote definition',
    });
    revised = await buildSyntheticDocx({
      paragraphs: ['Revised body'],
      footnoteOnParagraph: 0,
      footnoteText: 'Revised footnote definition',
    });

    result = await compareDocumentsAtomizer(original, revised, {
      moveDetection: { detectMoves: false },
    });

    {
      const parts = await resultParts(result.document);
      expect(parts.footnotesXml?.match(/<w:footnote\b/g)).toHaveLength(3);
      expect(parts.footnotesXml).toContain('<w:del');
      expect(parts.footnotesXml).toContain('<w:delText>Original</w:delText>');
      expect(parts.footnotesXml).toContain('<w:ins');
      expect(parts.footnotesXml).toContain('<w:t>Revised</w:t>');
      // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
      // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
    }

    {
      const parts = await resultParts(result.document);
      expect(acceptAllChanges(parts.documentXml!).match(/<w:footnoteReference w:id="2"/g))
        .toHaveLength(1);
      expect(rejectAllChanges(parts.documentXml!).match(/<w:footnoteReference w:id="2"/g))
        .toHaveLength(1);
      expect(parts.footnotesXml).toMatch(/<w:footnote w:id="2"/);
      expect(result.stats.insertions).toBeGreaterThan(0);
      expect(result.stats.deletions).toBeGreaterThan(0);
    }
  });

  test('rebuild keeps structurally unrelated colliding footnotes distinct', async () => {
    let original: Buffer;
    let revised: Buffer;
    let result: Awaited<ReturnType<typeof compareDocumentsAtomizer>>;

    original = await buildSyntheticDocx({
      paragraphs: ['Original note anchor', 'Stable paragraph'],
      footnoteOnParagraph: 0,
      footnoteText: 'Original independent definition',
    });
    revised = await buildSyntheticDocx({
      paragraphs: ['Stable paragraph', 'Revised note anchor'],
      footnoteOnParagraph: 1,
      footnoteText: 'Revised independent definition',
    });

    result = await compareDocumentsAtomizer(original, revised, {
      moveDetection: { detectMoves: false },
    });

    {
      const parts = await resultParts(result.document);
      expect(parts.footnotesXml).toContain('Original independent definition');
      expect(parts.footnotesXml).toContain('Revised independent definition');
      expect(parts.footnotesXml).toMatch(/<w:footnote w:id="1"/);
      expect(parts.footnotesXml).toMatch(/<w:footnote w:id="2"/);
      expect(parts.documentXml).toMatch(/<w:footnoteReference w:id="1"/);
      expect(parts.documentXml).toMatch(/<w:footnoteReference w:id="2"/);
    }
  });

  test('inplace compares a corresponding definition under the revised collision-safe id', async () => {
    let original: Buffer;
    let revised: Buffer;
    let result: Awaited<ReturnType<typeof compareDocumentsAtomizer>>;

    original = await buildSyntheticDocx({
      paragraphs: ['Aligned body'],
      footnoteOnParagraph: 0,
      footnoteText: 'Before note text',
    });
    revised = await buildSyntheticDocx({
      paragraphs: ['Aligned body'],
      footnoteOnParagraph: 0,
      footnoteText: 'After note text',
    });

    result = await compareDocumentsAtomizer(original, revised, {
      moveDetection: { detectMoves: false },
    });

    {
      const parts = await resultParts(result.document);
      expect(parts.footnotesXml?.match(/<w:footnote\b/g)).toHaveLength(3);
      expect(parts.footnotesXml).toMatch(/<w:footnote w:id="2"/);
      expect(parts.footnotesXml).not.toMatch(/<w:footnote w:id="1"/);
      expect(parts.footnotesXml).toContain('<w:delText>Before</w:delText>');
      expect(parts.footnotesXml).toContain('<w:t>After</w:t>');
      // The aligned position is stable; only its definition is redlined.
      // Duplicate tracked anchors can make readers discard that shared body.
      expect(parts.documentXml?.match(/<w:footnoteReference w:id="2"/g)).toHaveLength(1);
      const acceptedDocument = acceptAllChanges(parts.documentXml!);
      const rejectedDocument = rejectAllChanges(parts.documentXml!);
      expect(acceptedDocument.match(/<w:footnoteReference w:id="2"/g)).toHaveLength(1);
      expect(rejectedDocument.match(/<w:footnoteReference w:id="2"/g)).toHaveLength(1);
      const projectedText = (xml: string): string => Array.from(
        new DOMParser().parseFromString(xml, 'application/xml').getElementsByTagName('w:t'),
        (text) => text.textContent ?? '',
      ).join('');
      expect(projectedText(acceptAllChanges(parts.footnotesXml!))).toBe('After note text');
      expect(projectedText(rejectAllChanges(parts.footnotesXml!))).toBe('Before note text');
    }
  });

  test('nested note references and non-hyperlink relationships retain the collision-safe fallback', () => {
    const parseEntry = (content: string) => new DOMParser().parseFromString(
      `<w:footnote xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">${content}</w:footnote>`,
      'application/xml',
    ).documentElement as unknown as Element;
    // Fields, hyperlinks and comment anchors compare in place (#1389).
    expect(noteDefinitionRequiresCollisionSafeFallback(parseEntry('<w:p><w:fldSimple w:instr=" PAGE "><w:r><w:t>7</w:t></w:r></w:fldSimple></w:p>'))).toBe(false);
    expect(noteDefinitionRequiresCollisionSafeFallback(parseEntry('<w:p><w:hyperlink r:id="rId7"><w:r><w:t>source</w:t></w:r></w:hyperlink></w:p>'))).toBe(false);
    expect(noteDefinitionRequiresCollisionSafeFallback(parseEntry('<w:p><w:commentRangeStart w:id="3"/><w:r><w:t>noted</w:t></w:r><w:commentRangeEnd w:id="3"/><w:r><w:commentReference w:id="3"/></w:r></w:p>'))).toBe(false);
    expect(noteDefinitionRequiresCollisionSafeFallback(parseEntry('<w:p><w:r><w:footnoteReference w:id="4"/></w:r></w:p>'))).toBe(true);
    expect(noteDefinitionRequiresCollisionSafeFallback(parseEntry('<w:p><w:drawing r:embed="rId8"/></w:p>'))).toBe(true);
    expect(noteDefinitionRequiresCollisionSafeFallback(parseEntry('<w:p><w:r><w:t>plain</w:t></w:r></w:p>'))).toBe(false);
  });

  test('rsid-split two-run definitions do not duplicate retained text', async () => {
    let original: Buffer;
    let revised: Buffer;
    let result: Awaited<ReturnType<typeof compareDocumentsAtomizer>>;

    original = await buildSyntheticDocx({
      paragraphs: ['Aligned body'],
      footnoteOnParagraph: 0,
      footnoteText: 'placeholder',
    });
    revised = await buildSyntheticDocx({
      paragraphs: ['Aligned body'],
      footnoteOnParagraph: 0,
      footnoteText: 'placeholder',
    });
    original = await replaceUserFootnoteContent(
      original,
      '<w:p><w:r w:rsidR="00000001"><w:t>Shared </w:t></w:r>' +
        '<w:r w:rsidR="00000002"><w:t>before</w:t></w:r></w:p>',
    );
    revised = await replaceUserFootnoteContent(
      revised,
      '<w:p><w:r w:rsidR="00000003"><w:t>Shared </w:t></w:r>' +
        '<w:r w:rsidR="00000004"><w:t>after</w:t></w:r></w:p>',
    );

    result = await compareDocumentsAtomizer(original, revised, {
      moveDetection: { detectMoves: false },
    });

    {
      const parts = await resultParts(result.document);
      expect(parts.footnotesXml?.match(/Shared /g)).toHaveLength(1);
      expect(parts.footnotesXml).toContain('<w:delText>before</w:delText>');
      expect(parts.footnotesXml).toContain('<w:t>after</w:t>');
      expect(parts.footnotesXml?.match(/<w:footnote\b/g)).toHaveLength(3);
    }
  });

  test('unrepresentable table-to-paragraph definitions retain collision-safe definitions', async () => {
    let original: Buffer;
    let revised: Buffer;
    let result: Awaited<ReturnType<typeof compareDocumentsAtomizer>>;

    original = await buildSyntheticDocx({
      paragraphs: ['Aligned body'],
      footnoteOnParagraph: 0,
      footnoteText: 'placeholder',
    });
    revised = await buildSyntheticDocx({
      paragraphs: ['Aligned body'],
      footnoteOnParagraph: 0,
      footnoteText: 'placeholder',
    });
    original = await replaceUserFootnoteContent(
      original,
      '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Original table note</w:t></w:r></w:p></w:tc></w:tr></w:tbl>',
    );
    revised = await replaceUserFootnoteContent(
      revised,
      '<w:p><w:r><w:t>Revised paragraph note</w:t></w:r></w:p>',
    );

    result = await compareDocumentsAtomizer(original, revised, {
      moveDetection: { detectMoves: false },
    });

    {
      const parts = await resultParts(result.document);
      expect(parts.footnotesXml).toContain('Original table note');
      expect(parts.footnotesXml).toContain('Revised paragraph note');
      expect(parts.footnotesXml).toMatch(/<w:footnote w:id="1"/);
      expect(parts.footnotesXml).toMatch(/<w:footnote w:id="2"/);
      expect(parts.documentXml).toMatch(/<w:footnoteReference w:id="1"/);
      expect(parts.documentXml).toMatch(/<w:footnoteReference w:id="2"/);
    }
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.11.14
  test('an edited footnote keeps one reference when the word before it goes', async () => {
    const withWord = async (docx: Buffer): Promise<Buffer> => {
      const zip = await JSZip.loadAsync(docx);
      const xml = await zip.file('word/document.xml')!.async('string');
      zip.file('word/document.xml', xml.replace('<w:footnoteReference', '<w:t xml:space="preserve"> extra</w:t><w:footnoteReference'));
      return zip.generateAsync({ type: 'nodebuffer' });
    };
    const note = (footnoteText: string): Promise<Buffer> =>
      buildSyntheticDocx({ paragraphs: ['Stable body'], footnoteOnParagraph: 0, footnoteText });
    const result = await compareDocumentsAtomizer(await withWord(await note('Original note')), await note('Revised note'), {
      moveDetection: { detectMoves: false },
    });
    const parts = await resultParts(result.document);
    const document = new DOMParser().parseFromString(parts.documentXml!, 'text/xml');
    expect(document.getElementsByTagName('w:footnoteReference')).toHaveLength(1);
    expect(Array.from(document.getElementsByTagName('w:delText')).map((element) => element.textContent)).toEqual([' extra']);
  });

  test('two edited footnotes in one aligned paragraph reconcile by anchor ordinal', async () => {
    let original: Buffer;
    let revised: Buffer;
    let result: Awaited<ReturnType<typeof compareDocumentsAtomizer>>;

    original = await buildSyntheticDocx({
      paragraphs: ['Stable body'],
      footnoteOnParagraph: 0,
      footnoteText: 'Original first note',
    });
    revised = await buildSyntheticDocx({
      paragraphs: ['Stable body'],
      footnoteOnParagraph: 0,
      footnoteText: 'Revised first note',
    });
    original = await addSecondFootnote(original, 'Original second note');
    revised = await addSecondFootnote(revised, 'Revised second note');

    result = await compareDocumentsAtomizer(original, revised, {
      moveDetection: { detectMoves: false },
    });

    {
      // Each definition's revisions keep their own identifiers (#1466).
      expect(await duplicateRevisionIdsInPackage(result.document)).toEqual([]);
      const parts = await resultParts(result.document);
      const document = new DOMParser().parseFromString(parts.documentXml!, 'text/xml');
      const references = Array.from(document.getElementsByTagName('w:footnoteReference'));
      expect(references.map((reference) => reference.getAttribute('w:id'))).toEqual(['1', '2']);
      for (const reference of references) {
        for (let node = reference.parentNode; node; node = node.parentNode) {
          expect(['w:ins', 'w:del']).not.toContain(node.nodeName);
        }
      }

      const footnotes = new DOMParser().parseFromString(parts.footnotesXml!, 'text/xml');
      const userNotes = Array.from(footnotes.getElementsByTagName('w:footnote'))
        .filter((note) => !note.getAttribute('w:type'));
      expect(userNotes.map((note) => note.getAttribute('w:id'))).toEqual(['1', '2']);
      const projected = (xml: string) => Array.from(
        new DOMParser().parseFromString(xml, 'text/xml').getElementsByTagName('w:footnote'),
      ).filter((note) => !note.getAttribute('w:type')).map((note) => note.textContent);
      expect(projected(acceptAllChanges(parts.footnotesXml!))).toEqual(['Revised first note', 'Revised second note']);
      expect(projected(rejectAllChanges(parts.footnotesXml!))).toEqual(['Original first note', 'Original second note']);
    }
  });
});

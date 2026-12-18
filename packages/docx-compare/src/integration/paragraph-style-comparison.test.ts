import {
  DocxArchive,
  childElements,
  extractRevisions,
  findChildByTagName,
  insertParagraphBookmarks,
  parseXml,
} from '@usejunior/docx-core';
import { describe, expect, test } from 'vitest';
import { compareDocuments as compareDocumentsPublic } from '../index.js';
import { compareDocumentsAtomizer as compareDocuments } from '../tagged/pipeline.js';
import { buildDocxFromBodyXml } from '../testing/ooxml-fixtures.js';
import {
  acceptAllChanges,
  rejectAllChanges,
} from '../tagged/trackChangesAcceptorAst.js';
import { parseDocumentXml } from '../tagged/xmlToWmlElement.js';

const AUTHOR = 'Paragraph Style Comparison';
const DATE = new Date('2026-07-28T16:00:00Z');
function styledParagraph(style: string | null, runXml: string): string {
  const pPr = style === null ? '' : `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>`;
  return `<w:p>${pPr}${runXml}</w:p>`;
}

function textRun(text: string): string {
  return `<w:r><w:t>${text}</w:t></w:r>`;
}

async function documentXml(docx: Buffer): Promise<string> {
  return (await DocxArchive.load(docx)).getDocumentXml();
}

async function compareBodies(
  originalBody: string,
  revisedBody: string,
  options: { ignoreFormatting?: boolean } = {},
) {
  const original = await buildDocxFromBodyXml(originalBody);
  const revised = await buildDocxFromBodyXml(revisedBody);
  // ignoreFormatting is an option of the public entry point, which maps it
  // onto the pipeline's formatDetection.
  const result = options.ignoreFormatting
    ? await compareDocumentsPublic(original, revised, { ignoreFormatting: true, author: AUTHOR, date: DATE })
    : await compareDocuments(original, revised, {
      formatDetection: { detectFormatChanges: true },
      author: AUTHOR,
      date: DATE,
    });
  return {
    result,
    xml: await documentXml(result.document),
  };
}

function firstParagraph(xml: string): Element {
  const paragraph = parseDocumentXml(xml).getElementsByTagName('w:p').item(0);
  if (!paragraph) throw new Error('document has no paragraph');
  return paragraph;
}

function directStyle(pPr: Element | null): string | null {
  const style = pPr
    ? childElements(pPr).find((child) => child.tagName === 'w:pStyle')
    : undefined;
  return style?.getAttribute('w:val') ?? null;
}

function liveStyle(xml: string): string | null {
  return directStyle(findChildByTagName(firstParagraph(xml), 'w:pPr'));
}

function paragraphPropertyChanges(xml: string): Element[] {
  return Array.from(parseDocumentXml(xml).getElementsByTagName('w:pPrChange'));
}

function snapshotStyle(change: Element): string | null {
  return directStyle(findChildByTagName(change, 'w:pPr'));
}

describe('direct paragraph style comparison', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
  test('tagged publication reports row and cell direct-property revisions in public stats', async () => {
    const table = (row: string, cell: string) =>
      `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="5000"/></w:tblGrid>` +
      `<w:tr>${row}<w:tc>${cell}<w:p><w:r><w:t>same</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`;
    const original = await buildDocxFromBodyXml(table('', ''));
    const revised = await buildDocxFromBodyXml(table(
      '<w:trPr><w:tblHeader/></w:trPr>',
      '<w:tcPr><w:shd w:fill="FFFF00"/></w:tcPr>',
    ));

    const result = await compareDocuments(original, revised, {
      author: AUTHOR,
      date: DATE,
    });

    expect(result.stats.formatChanges).toBe(2);
    expect(result.stats.formatChangeAtoms).toBe(2);
    const publishedXml = await documentXml(result.document);
    const published = parseDocumentXml(publishedXml);
    const emittedPropertyRevisions = [
      ...Array.from(published.getElementsByTagName('w:trPrChange')),
      ...Array.from(published.getElementsByTagName('w:tcPrChange')),
    ];
    expect(emittedPropertyRevisions).toHaveLength(result.stats.formatChanges);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
  test('counts every word-split atom in one direct-run formatting range', async () => {
    const original = await buildDocxFromBodyXml(
      '<w:p><w:r><w:rPr><w:i/></w:rPr><w:t>Alpha beta</w:t></w:r></w:p>',
    );
    const revised = await buildDocxFromBodyXml(
      '<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Alpha beta</w:t></w:r></w:p>',
    );

    const result = await compareDocuments(original, revised, {
      author: AUTHOR, date: DATE,
    });

    expect(result.stats.formatChanges).toBe(1);
    expect(result.stats.formatChangeAtoms).toBe(3);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
  test(
    'tracks one paragraph change for fragmented non-empty text',
    async () => {
      const original = await styledParagraph('Heading1', textRun('Same ') + textRun('text'));
      const revised = await styledParagraph('Normal', textRun('Same text'));

      const compared = await compareBodies(original, revised);
        expect(compared.result.stats.formatChanges).toBe(1);
        expect(compared.result.stats.formatChangeAtoms).toBe(1);
        expect(compared.result.stats.insertions).toBe(1);
        expect(compared.result.stats.deletions).toBe(1);
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
  test(
    'tracks an empty paragraph style change without delete-insert markup',
    async () => {
      const original = await styledParagraph('Heading1', '');
      const revised = await styledParagraph('Normal', '');

      const compared = await compareBodies(original, revised);
        expect(compared.result.stats.formatChanges).toBe(1);
        expect(compared.result.stats.insertions).toBe(0);
        expect(compared.result.stats.deletions).toBe(0);
        expect(compared.xml).not.toMatch(/<w:rPr><w:(?:ins|del)\b/);
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
  test(
    'deduplicates a direct style change across many text atoms',
    async () => {
      const original = await styledParagraph(
          'Heading1',
          ['One', ' ', 'two', ' ', 'three'].map(textRun).join(''),
        );
      const revised = await styledParagraph(
          'Normal',
          ['One', ' ', 'two', ' ', 'three'].map(textRun).join(''),
        );

      const compared = await compareBodies(original, revised);
      expect(compared.result.stats.formatChanges).toBe(1);
      expect(paragraphPropertyChanges(compared.xml)).toHaveLength(1);
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
  test(
    'emits revised live style and an extractable original snapshot',
    async () => {
      const original = await styledParagraph('Heading1', textRun('Reversible'));
      const revised = await styledParagraph('Normal', textRun('Reversible'));

      const compared = await compareBodies(original, revised);
      const changes = paragraphPropertyChanges(compared.xml);
        expect(liveStyle(compared.xml)).toBe('Normal');
        expect(changes).toHaveLength(1);
        expect(snapshotStyle(changes[0]!)).toBe('Heading1');
        expect(changes[0]!.getAttribute('w:author')).toBe(AUTHOR);
        expect(changes[0]!.getAttribute('w:date')).toBe('2026-07-28T16:00:00Z');
        expect(changes[0]!.getAttribute('w:id')).not.toBe('');
        expect(liveStyle(acceptAllChanges(compared.xml))).toBe('Normal');
        expect(liveStyle(rejectAllChanges(compared.xml))).toBe('Heading1');
        {
          const doc = parseXml(compared.xml);
          insertParagraphBookmarks(doc, 'paragraph-style-test');
          const extracted = extractRevisions(doc, []);
          expect(extracted.total_changes).toBe(1);
          expect(extracted.changes[0]!.revisions).toEqual([
            expect.objectContaining({
              type: 'FORMAT_CHANGE',
              author: AUTHOR,
            }),
          ]);
        }
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
  test(
    'tracks direct style addition and removal',
    async () => {
      const cases = await ([
        { original: null, revised: 'Normal' },
        { original: 'Heading1', revised: null },
      ] as const);

      for (const pair of cases) {
        const compared = await compareBodies(
            styledParagraph(pair.original, textRun('Same')),
            styledParagraph(pair.revised, textRun('Same')),
          );
          expect(liveStyle(acceptAllChanges(compared.xml))).toBe(pair.revised);
          expect(liveStyle(rejectAllChanges(compared.xml))).toBe(pair.original);
          expect(parseDocumentXml(compared.xml).getElementsByTagName('w:pPrChange')).toHaveLength(1);
      }
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
  test(
    'keeps the revised style untracked',
    async () => {
      const original = await styledParagraph('Heading1', '');
      const revised = await styledParagraph('Normal', '');

      const compared = await compareBodies(original, revised, { ignoreFormatting: true });
        expect(compared.result.stats.formatChanges).toBe(0);
        expect(paragraphPropertyChanges(compared.xml)).toHaveLength(0);
        expect(liveStyle(acceptAllChanges(compared.xml))).toBe('Normal');
        expect(liveStyle(rejectAllChanges(compared.xml))).toBe('Normal');
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
  test(
    'pairs consecutive empty paragraphs positionally and tracks only the changed style',
    async () => {
      const anchor = styledParagraph(null, textRun('Anchor'));
      const tail = styledParagraph(null, textRun('Tail'));
      const original = await (anchor +
        styledParagraph('Heading1', '') +
        styledParagraph('Normal', '') +
        tail);
      const revised = await (anchor +
        styledParagraph('Normal', '') +
        styledParagraph('Normal', '') +
        tail);

      const compared = await compareBodies(original, revised);
      expect(compared.result.stats.formatChanges).toBe(1);
      expect(paragraphPropertyChanges(compared.xml)).toHaveLength(1);
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
  test(
    'reports both text and direct-style changes in a divergent paragraph',
    async () => {
      const original = await styledParagraph('Heading1', textRun('Original text'));
      const revised = await styledParagraph('Normal', textRun('Revised text'));

      const compared = await compareBodies(original, revised);
      expect(compared.result.stats.formatChanges).toBe(1);
      expect(compared.result.stats.formatChangeAtoms).toBe(1);
      expect(paragraphPropertyChanges(compared.xml)).toHaveLength(
        compared.result.stats.formatChanges,
      );
      expect(compared.result.stats.insertions).toBe(1);
      expect(compared.result.stats.deletions).toBe(1);
    },
  );
});

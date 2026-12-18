import { describe, expect, test } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseXml } from '../src/primitives/xml.js';
import { parseNumberingXml } from '../src/primitives/numbering.js';
import { parseStylesXml } from '../src/primitives/styles.js';
import {
  computeParagraphListLabels,
  resolveParagraphNumbering,
} from '../src/primitives/paragraph_list_numbering.js';
import { buildNodesForDocumentView } from '../src/primitives/document_view.js';

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

/**
 * Word for Mac 16.114 list strings for paragraphs numbered through their
 * paragraph style, recorded with the AppleScript oracle (see the evidence
 * file's `procedure`). Every fixture is replayed here, so the expected
 * labels are Word's, not ours.
 */
const EVIDENCE_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../scripts/oracle/word/evidence/issue-1244-word-16.114.json',
);
type Evidence = {
  numberingXml: string;
  stylesXml: string;
  stylesXmlWithNumberedNormal: string;
  stylesXmlWithNumberedNormalUsedBy: string[];
  fixtures: Record<string, { bodyXml: string; paragraphs: Array<{ text: string; word: string }> }>;
};
const evidence = JSON.parse(readFileSync(EVIDENCE_PATH, 'utf8')) as Evidence;

function bodyParagraphs(bodyXml: string): Element[] {
  const doc = parseXml(`<w:document xmlns:w="${W_NS}"><w:body>${bodyXml}</w:body></w:document>`);
  return Array.from(doc.getElementsByTagNameNS(W_NS, 'p'));
}

describe('style-inherited list numbering', () => {

  for (const [name, fixture] of Object.entries(evidence.fixtures)) {
    // @conformance ECMA-376 edition 5, Part 1 § 17.3.1.19
    test(`labels match the Word oracle: ${name}`, async () => {
      let paragraphs!: Element[];
      let labels!: string[];
      paragraphs = bodyParagraphs(fixture.bodyXml);
      {
        const stylesXml = evidence.stylesXmlWithNumberedNormalUsedBy.includes(name)
          ? evidence.stylesXmlWithNumberedNormal
          : evidence.stylesXml;
        const byParagraph = computeParagraphListLabels(
          paragraphs,
          parseNumberingXml(parseXml(evidence.numberingXml)),
          parseStylesXml(parseXml(stylesXml)),
        );
        labels = paragraphs.map((p) => byParagraph.get(p)?.label ?? '');
      }
      expect(labels).toEqual(fixture.paragraphs.map((p) => p.word));
    });
  }

  test('reports where the numbering came from and ignores a w:pPrChange numPr', async () => {
    let numbering!: ReturnType<typeof parseNumberingXml>;
    let styles!: ReturnType<typeof parseStylesXml>;
    const para = (pPr: string) => bodyParagraphs(`<w:p><w:pPr>${pPr}</w:pPr></w:p>`)[0]!;
    numbering = parseNumberingXml(parseXml(evidence.numberingXml));
    styles = parseStylesXml(parseXml(evidence.stylesXml));
    expect(resolveParagraphNumbering(para('<w:pStyle w:val="Heading2"/>'), styles, numbering)).toEqual({ numId: '10', ilvl: 1, source: 'style' });
    expect(
      resolveParagraphNumbering(para('<w:pStyle w:val="Heading2"/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>'), styles, numbering),
    ).toEqual({ numId: '1', ilvl: 0, source: 'direct' });
    expect(
      resolveParagraphNumbering(para('<w:pStyle w:val="Heading2"/><w:numPr><w:ilvl w:val="2"/></w:numPr>'), styles, numbering),
    ).toEqual({ numId: '10', ilvl: 2, source: 'direct+style' });
    expect(resolveParagraphNumbering(para('<w:numPr><w:numId w:val="1"/></w:numPr>'), styles, numbering)).toEqual({ numId: '1', ilvl: 0, source: 'direct' });
    {
      const tracked = para(
        '<w:pPrChange w:id="1" w:author="A" w:date="2026-11-02T00:00:00Z"><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr></w:pPrChange>',
      );
      expect(resolveParagraphNumbering(tracked, styles, numbering)).toBeNull();
    }
    expect(resolveParagraphNumbering(bodyParagraphs('<w:p/>')[0]!, parseStylesXml(null), numbering)).toBeNull();
  });

  test('document_view labels heading paragraphs numbered through their style', async () => {
    let labels!: string[];
    const fixture = evidence.fixtures['s_d_mixed_style_direct']!;
    {
      const paragraphs = bodyParagraphs(fixture.bodyXml).map((p, i) => ({ id: `_bk_${i + 1}`, p }));
      labels = buildNodesForDocumentView({
        paragraphs,
        stylesXml: parseXml(evidence.stylesXml),
        numberingXml: parseXml(evidence.numberingXml),
        include_semantic_tags: false,
      }).nodes.map((n) => n.list_label);
    }
    expect(labels).toEqual(fixture.paragraphs.map((p) => p.word));
  });

  test('document_view counts empty numbered paragraphs it omits', async () => {
    let viewLabels!: Array<[string, string]>;
    const fixture = evidence.fixtures['e1_empty_numbered']!;
    {
      const paragraphs = bodyParagraphs(fixture.bodyXml).map((p, i) => ({ id: `_bk_${i + 1}`, p }));
      viewLabels = buildNodesForDocumentView({
        paragraphs,
        stylesXml: parseXml(evidence.stylesXml),
        numberingXml: parseXml(evidence.numberingXml),
        include_semantic_tags: false,
      }).nodes.map((n) => [n.clean_text, n.list_label]);
    }
    {
      const expected = fixture.paragraphs.filter((p) => p.text !== '').map((p): [string, string] => [p.text, p.word]);
      expect(viewLabels).toEqual(expected);
      expect(expected).toEqual([['Title', 'ARTICLE II'], ['Sub', 'Section 2.02'], ['Item', '2.']]);
    }
  });
});

import { describe, expect, test } from 'vitest';
import { XMLSerializer } from '@xmldom/xmldom';
import { parseXml, serializeXml } from '@usejunior/docx-core';
import { acceptChanges, rejectChanges } from '@usejunior/docx-core/testing';
import { acceptAllChanges, rejectAllChanges } from './trackChangesAcceptorAst.js';
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const subtree = (element: Element) => new XMLSerializer().serializeToString(element);
const wrap = (body: string) => `<w:document xmlns:w="${W}"><w:body>${body}<w:sectPr/></w:body></w:document>`;
const paragraph = (kind: string, color: boolean, text: boolean) => '<w:p><w:pPr><w:jc w:val="right"/><w:rPr>' +
  `<w:${kind} w:id="1" w:author="AI"/>${color ? '<w:color w:val="FF0000"/>' : ''}` +
  `</w:rPr></w:pPr>${text ? '<w:r><w:t>Surviving text</w:t></w:r>' : ''}</w:p>`;
const cell = (p: string) => '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="6000"/></w:tblGrid><w:tr><w:tc>' + p + '</w:tc></w:tr></w:tbl>';

describe('resolved terminal paragraph-mark properties', () => {
  for (const [name, kind, nativeProject, astProject] of [
    ['Accept', 'del', acceptChanges, acceptAllChanges], ['Reject', 'ins', rejectChanges, rejectAllChanges],
    ['Accept inserted', 'ins', acceptChanges, acceptAllChanges], ['Reject deleted', 'del', rejectChanges, rejectAllChanges],
  ] as const) {
        for (const inCell of [false, true]) {
      for (const color of [false, true]) {
        // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
        // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.20
        test(`${name} terminal ${inCell ? 'cell' : 'body'} mark ${color ? 'retains color' : 'drops empty rPr'}`, () => {
          const p = paragraph(kind, color, true);
          const input = wrap(inCell ? cell(p) : p);
          const doc = parseXml(input);
          nativeProject(doc);
          expect(serializeXml(doc)).toBe(serializeXml(parseXml(astProject(input))));
          expect(doc.getElementsByTagNameNS(W, 'p').length).toBe(1);
          expect(doc.getElementsByTagNameNS(W, 't')[0]!.textContent).toBe('Surviving text');
          expect(doc.getElementsByTagNameNS(W, 'rPr').length).toBe(color ? 1 : 0);
        });
      }
    }

    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.20
    test(`${name} preserves the required empty last table-cell paragraph`, () => {
      const input = wrap(cell(paragraph(kind, false, false)));
      const doc = parseXml(input);
      nativeProject(doc);
      expect(doc.getElementsByTagNameNS(W, 'p').length).toBe(1);
      expect(doc.getElementsByTagNameNS(W, 'rPr').length).toBe(0);
      expect(serializeXml(doc)).toBe(serializeXml(parseXml(astProject(input))));
    });

    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.20
    test(`${name} resolves one author while preserving a foreign terminal mark and formatting`, () => {
      const foreign = paragraph(kind, true, true).replace('w:author="AI"', 'w:author="Human"');
      const input = wrap(cell(paragraph(kind, false, true)) + cell(foreign));
      const doc = parseXml(input);
      const foreignBefore = subtree(doc.getElementsByTagNameNS(W, 'p')[1]!);
      nativeProject(doc, { filter: e => e.getAttributeNS(W, 'author') === 'AI' });
      expect(subtree(doc.getElementsByTagNameNS(W, 'p')[1]!)).toBe(foreignBefore);
      expect(doc.getElementsByTagNameNS(W, 'p')[0]!.getElementsByTagNameNS(W, 'rPr').length).toBe(0);
      expect(doc.getElementsByTagNameNS(W, 'p').length).toBe(2);
    });
  }

  for (const [name, kind, project, ast] of [['Accept', 'del', acceptChanges, acceptAllChanges], ['Reject', 'ins', rejectChanges, rejectAllChanges]] as const) {
    for (const metadata of ['<!--PRESERVE-ME-->', '<?keep data?>']) {
      for (const scope of ['pPr', 'rPr']) {
        // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
        // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.20
        test(`${name} retains ${metadata.startsWith('<!--') ? 'comments' : 'PIs'} in ${scope}`, () => {
          const input = wrap(paragraph(kind, false, true).replace(`<w:${scope}>`, `<w:${scope}>${metadata}`));
          const doc = parseXml(input); project(doc);
          expect(serializeXml(doc)).toContain(metadata);
          expect(ast(input)).toContain(metadata);
        });
      }
    }
  }

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.30
  test('Accept cleans vacated paragraph-mark history without touching unselected metadata', () => {
    const input = wrap('<w:p><w:pPr><w:rPr><w:rPrChange w:id="1" w:author="AI"><w:rPr><w:b/></w:rPr></w:rPrChange></w:rPr></w:pPr><w:r><w:t>Text</w:t></w:r></w:p>');
    const doc = parseXml(input); acceptChanges(doc);
    expect(doc.getElementsByTagNameNS(W, 'rPr').length).toBe(0);
    const foreign = parseXml(input), before = serializeXml(foreign);
    acceptChanges(foreign, { filter: e => e.getAttributeNS(W, 'author') === 'Human' });
    expect(serializeXml(foreign)).toBe(before);
  });
});

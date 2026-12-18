import JSZip from 'jszip';
import { describe, expect, test } from 'vitest';
import { childElements } from '../primitives/dom-helpers.js';
import { readZipText } from '../primitives/zip.js';
import { parseXml } from '../primitives/xml.js';
import { auditSectPr } from '../primitives/sectPrAudit.js';
import { generateDocx } from './compile.js';
import { checkGeneratedPackage } from './structural-checks.js';
import type { DocumentSpec, HeaderFooterSpec } from './types.js';

function header(text: string): HeaderFooterSpec {
  return { blocks: [{ kind: 'paragraph', alignment: 'center', runs: [{ kind: 'text', text }] }] };
}

function pageXofYFooter(): HeaderFooterSpec {
  return {
    blocks: [
      {
        kind: 'paragraph',
        alignment: 'center',
        runs: [
          { kind: 'text', text: 'Page ' },
          { kind: 'field', field: 'PAGE', cachedResult: '1' },
          { kind: 'text', text: ' of ' },
          { kind: 'field', field: 'NUMPAGES', cachedResult: '2' },
        ],
      },
    ],
  };
}

/** Cover page (distinct first header, no footer) flowing into body pages. */
function coverBodySpec(): DocumentSpec {
  return {
    meta: { title: 'Cover-body acceptance', createdIso: '2026-06-10T00:00:00Z' },
    sections: [
      {
        headers: { first: header('CONFIDENTIAL — DRAFT'), default: header('Acme / Northeast — Mutual NDA') },
        footers: { default: pageXofYFooter() },
        pageNumbering: { start: 1, format: 'decimal' },
        blocks: [
          { kind: 'paragraph', alignment: 'center', runs: [{ kind: 'text', text: 'MUTUAL NONDISCLOSURE AGREEMENT', bold: true, sizePt: 16 }] },
          { kind: 'paragraph', runs: [{ kind: 'break', breakType: 'page' }, { kind: 'text', text: 'Body text after the cover page.' }] },
        ],
      },
    ],
  };
}

function twoSectionSpec(): DocumentSpec {
  return {
    sections: [
      {
        page: { sizeTwips: { w: 12240, h: 15840 } },
        blocks: [{ kind: 'paragraph', runs: [{ kind: 'text', text: 'Portrait section.' }] }],
      },
      {
        breakType: 'nextPage',
        page: { sizeTwips: { w: 12240, h: 15840 }, orientation: 'landscape' },
        blocks: [{ kind: 'paragraph', runs: [{ kind: 'text', text: 'Landscape section.' }] }],
      },
    ],
  };
}

async function loadPart(buffer: Buffer, part: string): Promise<Document> {
  const xml = await readZipText(buffer, part);
  expect(xml, `${part} missing from package`).not.toBeNull();
  return parseXml(xml!);
}

async function mutatePackage(buffer: Buffer, mutate: (zip: JSZip) => void | Promise<void>): Promise<Buffer> {
  const zip = await JSZip.loadAsync(buffer);
  await mutate(zip);
  return (await zip.generateAsync({ type: 'nodebuffer' })) as Buffer;
}

describe('Traceability: multi-section documents, headers/footers, and fields', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  test(
    'validates expanded names, explicit roles, absolute targets, and unique relationship ids',
    async () => {
      const w = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
      const r = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
      const pr = 'http://schemas.openxmlformats.org/package/2006/relationships';
      const documentXml = `<wp:document xmlns:wp="${w}" xmlns:rel="${r}"><wp:body><wp:sectPr><wp:headerReference wp:type="default" rel:id="rId1"/></wp:sectPr></wp:body></wp:document>`;
      const relationships = `<Relationships xmlns="${pr}"><Relationship Id="rId1" Type="${r}/header" Target="header1.xml"/></Relationships>`;

      {
        const result = auditSectPr(documentXml, relationships, new Map([
          ['word/header1.xml', `<alt:hdr xmlns:alt="${w}"/>`],
        ]));
        expect(result.ok, JSON.stringify(result.issues)).toBe(true);
        expect(result.stats.referenceCount).toBe(1);
        expect(result.bindings).toEqual([{
          sectionOrdinal: 0,
          kind: 'header',
          role: 'default',
          rid: 'rId1',
          targetPath: 'word/header1.xml',
          path: 'wp:document[1]/wp:body[1]/wp:sectPr[1]/wp:headerReference[1]',
        }]);
      }

      {
        const prefixedRelationships = `<pr:Relationships xmlns:pr="${pr}"><pr:Relationship Id="rId1" Type="${r}/header" Target="header1.xml"/></pr:Relationships>`;
        const result = auditSectPr(documentXml, prefixedRelationships, new Map([
          ['word/header1.xml', `<wp:hdr xmlns:wp="${w}"/>`],
        ]));
        expect(result.ok, JSON.stringify(result.issues)).toBe(true);
        expect(result.stats.referenceCount).toBe(1);
      }

      {
        const spoofedRelationships = `<pr:Relationships xmlns:pr="urn:not-package-relationships"><pr:Relationship Id="rId1" Type="${r}/header" Target="header1.xml"/></pr:Relationships>`;
        const result = auditSectPr(documentXml, spoofedRelationships, new Map([
          ['word/header1.xml', `<wp:hdr xmlns:wp="${w}"/>`],
        ]));
        expect(result.issues).toEqual(
          expect.arrayContaining([expect.objectContaining({ type: 'sectpr_reference_dangling_rid', rid: 'rId1' })]),
        );
      }

      {
        const result = auditSectPr(documentXml, relationships, new Map([
          ['word/header1.xml', '<w:hdr xmlns:w="urn:not-wordprocessingml"/>'],
        ]));
        expect(result.issues.map((issue) => issue.type)).toContain('sectpr_reference_wrong_target_root');
      }

      {
        for (const typeAttribute of ['', ' wp:type="odd"']) {
          const invalidDocument = documentXml.replace(' wp:type="default"', typeAttribute);
          const result = auditSectPr(invalidDocument, relationships);
          expect(result.issues.map((issue) => issue.type)).toContain('sectpr_reference_invalid_type');
        }
      }

      {
        const footerDocument = documentXml.replace('headerReference', 'footerReference');
        const footerRelationships = relationships.replace(`${r}/header`, `${r}/footer`).replace('header1.xml', 'footer1.xml');
        for (const typeAttribute of ['', ' wp:type="odd"']) {
          const invalidDocument = footerDocument.replace(' wp:type="default"', typeAttribute);
          const result = auditSectPr(invalidDocument, footerRelationships);
          expect(result.issues).toEqual(
            expect.arrayContaining([expect.objectContaining({ type: 'sectpr_reference_invalid_type' })]),
          );
        }
      }

      {
        for (const kind of ['header', 'footer']) {
          const referenceDocument = documentXml.replace('headerReference', `${kind}Reference`);
          const externalRelationships = relationships
            .replace(`${r}/header`, `${r}/${kind}`)
            .replace('Target="header1.xml"', 'Target="https://example.test/story.xml" TargetMode="External"');
          const result = auditSectPr(referenceDocument, externalRelationships);
          expect(result.issues).toEqual(
            expect.arrayContaining([expect.objectContaining({ type: 'sectpr_reference_external_target', rid: 'rId1' })]),
          );
        }
      }

      {
        for (const mode of ['', 'internal', 'EXTERNAL']) {
          const invalidModeRelationships = relationships.replace(
            'Target="header1.xml"',
            `Target="header1.xml" TargetMode="${mode}"`,
          );
          expect(auditSectPr(documentXml, invalidModeRelationships).issues).toEqual(
            expect.arrayContaining([
              expect.objectContaining({ type: 'sectpr_reference_invalid_target_mode' }),
            ]),
          );
        }
      }

      {
        const absoluteRelationships = relationships.replace('Target="header1.xml"', 'Target="/word/header1.xml"');
        const result = auditSectPr(documentXml, absoluteRelationships, new Map([
          ['word/header1.xml', `<wp:hdr xmlns:wp="${w}"/>`],
        ]));
        expect(result.ok, JSON.stringify(result.issues)).toBe(true);
      }

      {
        const duplicateRelationships = relationships.replace(
          '</Relationships>',
          `<Relationship Id="rId1" Type="${r}/footer" Target="footer1.xml"/></Relationships>`,
        );
        const result = auditSectPr(documentXml, duplicateRelationships);
        expect(result.issues.filter((issue) => issue.type === 'sectpr_duplicate_relationship_id')).toEqual([
          expect.objectContaining({ rid: 'rId1' }),
        ]);
        expect(result.bindings).toEqual([]);

        const reversed = duplicateRelationships.replace(
          /(<Relationship Id="rId1"[^>]+\/>)(<Relationship Id="rId1"[^>]+\/>)/,
          '$2$1',
        );
        expect(auditSectPr(documentXml, reversed).issues.filter(
          (issue) => issue.type === 'sectpr_duplicate_relationship_id',
        )).toEqual([expect.objectContaining({ rid: 'rId1' })]);
      }

      {
        for (const kind of ['header', 'footer']) {
          const duplicateDocument = documentXml.replace(
            /<wp:headerReference[^>]+\/>/,
            `<wp:${kind}Reference wp:type="default" rel:id="rId1"/><wp:${kind}Reference wp:type="default" rel:id="rId1"/>`,
          );
          expect(auditSectPr(duplicateDocument, relationships).issues).toEqual(
            expect.arrayContaining([
              expect.objectContaining({ type: 'sectpr_duplicate_reference_type' }),
            ]),
          );
          const kindRelationships = relationships
            .replace(`${r}/header`, `${r}/${kind}`)
            .replace('header1.xml', `${kind}1.xml`);
          expect(auditSectPr(
            duplicateDocument,
            kindRelationships,
            new Map([[
              `word/${kind}1.xml`,
              `<wp:${kind === 'header' ? 'hdr' : 'ftr'} xmlns:wp="${w}"/>`,
            ]]),
          ).bindings).toHaveLength(1);
        }
      }

      {
        const parts = new Map([['word/header1.xml', `<wp:hdr xmlns:wp="${w}"/>`]]);
        for (const target of ['./headers/../header1.xml', '/word/./headers/../header1.xml']) {
          const normalizedRelationships = relationships.replace('header1.xml', target);
          expect(auditSectPr(documentXml, normalizedRelationships, parts).ok).toBe(true);
        }

        const escapingRelationships = relationships.replace('header1.xml', '/../../header1.xml');
        expect(auditSectPr(documentXml, escapingRelationships, parts).issues).toEqual(
          expect.arrayContaining([expect.objectContaining({ type: 'sectpr_reference_invalid_target' })]),
        );
      }

      {
        const fragmentRelationships = relationships.replace('header1.xml', 'header1.xml#section');
        const result = auditSectPr(documentXml, fragmentRelationships, new Map([
          ['word/header1.xml', `<wp:hdr xmlns:wp="${w}"/>`],
        ]));
        expect(result.issues).toEqual(
          expect.arrayContaining([expect.objectContaining({ type: 'sectpr_reference_invalid_target' })]),
        );
      }

      {
        for (const target of [
          '',
          'header1.xml?query',
          'header1.xml#fragment',
          'headers\\header1.xml',
          'https:header1.xml',
          '//server/header1.xml',
          '%2e%2e/header1.xml',
          'headers%2fheader1.xml',
        ]) {
          const unsafeRelationships = relationships.replace('header1.xml', target);
          expect(auditSectPr(documentXml, unsafeRelationships).issues).toEqual(
            expect.arrayContaining([
              expect.objectContaining({ type: 'sectpr_reference_invalid_target' }),
            ]),
          );
        }
      }

      {
        const nestedDocument = documentXml.replace(
          '<wp:headerReference wp:type="default" rel:id="rId1"/>',
          '<wp:extLst><wp:headerReference wp:type="default" rel:id="rId1"/></wp:extLst>',
        );
        const result = auditSectPr(nestedDocument, relationships);
        expect(result.issues).toEqual(
          expect.arrayContaining([
            expect.objectContaining({
              type: 'sectpr_reference_invalid_placement',
              sectionOrdinal: 0,
              kind: 'header',
              role: 'default',
            }),
          ]),
        );
        expect(result.bindings).toEqual([]);
        expect(result.stats.referenceCount).toBe(1);
      }
    },
  );
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  test(
    'resolves header and footer roles through document relationships and target parts',
    async () => {
      let buffer!: Buffer;
      {
        const repeated = header('Shared default header');
        buffer = await generateDocx({
          sections: [
            {
              headers: { first: header('First A'), default: repeated, even: header('Even A') },
              footers: { first: header('First footer A'), default: header('Default footer A'), even: header('Even footer A') },
              blocks: [{ kind: 'paragraph', runs: [{ kind: 'text', text: 'Section A' }] }],
            },
            {
              headers: { default: repeated },
              blocks: [{ kind: 'paragraph', runs: [{ kind: 'text', text: 'Section B' }] }],
            },
          ],
        });
        buffer = await mutatePackage(buffer, async (zip) => {
          const xml = await zip.file('word/document.xml')!.async('text');
          const defaults = [...xml.matchAll(/<w:headerReference[^>]*w:type="default"[^>]*r:id="([^"]+)"[^>]*\/>/g)];
          expect(defaults).toHaveLength(2);
          zip.file('word/document.xml', xml.replace(defaults[1]![0], defaults[1]![0].replace(defaults[1]![1]!, defaults[0]![1]!)));
        });
      }

      {
        const result = await checkGeneratedPackage(buffer);
        expect(result.ok, JSON.stringify(result.issues)).toBe(true);
      }

      {
        const result = await checkGeneratedPackage(await generateDocx(coverBodySpec()));
        expect(result.ok, JSON.stringify(result.issues)).toBe(true);
      }

      {
        const tampered = await mutatePackage(buffer, async (zip) => {
          const xml = await zip.file('word/_rels/document.xml.rels')!.async('text');
          zip.file('word/_rels/document.xml.rels', xml.replace('/relationships/header', '/relationships/footer'));
        });
        const result = await checkGeneratedPackage(tampered);
        expect(result.issues.some((issue) => issue.message.includes('sectpr_reference_wrong_relationship_type'))).toBe(true);
      }

      {
        const tampered = await mutatePackage(buffer, async (zip) => {
          const xml = await zip.file('word/_rels/document.xml.rels')!.async('text');
          zip.file('word/_rels/document.xml.rels', xml.replace('/relationships/footer', '/relationships/header'));
        });
        const result = await checkGeneratedPackage(tampered);
        expect(result.issues.some((issue) => issue.message.includes('sectpr_reference_wrong_relationship_type'))).toBe(true);
      }

      {
        const tampered = await mutatePackage(buffer, async (zip) => {
          const xml = await zip.file('word/document.xml')!.async('text');
          zip.file('word/document.xml', xml.replace(/r:id="rId\d+"/, 'r:id="rIdMissing"'));
        });
        const result = await checkGeneratedPackage(tampered);
        expect(result.issues.some((issue) => issue.message.includes('sectpr_reference_dangling_rid'))).toBe(true);
      }

      {
        const zip = await JSZip.loadAsync(buffer);
        const headerXml = await zip.file('word/header1.xml')!.async('text');
        zip.file('word/header1.xml', headerXml.replace('<w:hdr', '<w:ftr').replace('</w:hdr>', '</w:ftr>'));
        let result = await checkGeneratedPackage((await zip.generateAsync({ type: 'nodebuffer' })) as Buffer);
        expect(result.issues.some((issue) => issue.message.includes('sectpr_reference_wrong_target_root'))).toBe(true);

        zip.remove('word/header1.xml');
        result = await checkGeneratedPackage((await zip.generateAsync({ type: 'nodebuffer' })) as Buffer);
        expect(result.issues.some((issue) => issue.message.includes('sectpr_reference_missing_target_part'))).toBe(true);
      }
    },
  );
  // @conformance ECMA-376 edition 5, Part 1 § 17.6.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.6.17
  test(
    'Scenario: non-final sections end with a dedicated break paragraph',
    async () => {
      let buffer!: Buffer;
      buffer = await generateDocx(twoSectionSpec());
      expect((await checkGeneratedPackage(buffer)).ok).toBe(true);

      let bodyKids!: Element[];
      {
        const doc = await loadPart(buffer, 'word/document.xml');
        bodyKids = childElements(doc.getElementsByTagName('w:body').item(0)!);
      }

      {
        const breakParagraph = bodyKids[1]!;
        expect(breakParagraph.tagName).toBe('w:p');
        const pPrKids = childElements(childElements(breakParagraph)[0]!);
                expect(childElements(breakParagraph)).toHaveLength(1);
        expect(pPrKids.map((k) => k.tagName)).toEqual(['w:spacing', 'w:rPr', 'w:sectPr']);
        expect(pPrKids[0]!.getAttribute('w:line')).toBe('1');
        expect(pPrKids[0]!.getAttribute('w:lineRule')).toBe('exact');
        expect(pPrKids[1]!.getElementsByTagName('w:sz')[0]!.getAttribute('w:val')).toBe('2');
        const pgSz = pPrKids.find(node => node.tagName === 'w:sectPr')!.getElementsByTagName('w:pgSz').item(0)!;
        expect(pgSz.getAttribute('w:orient')).toBeNull();
      }

      {
        const last = bodyKids[bodyKids.length - 1]!;
        expect(last.tagName).toBe('w:sectPr');
        const pgSz = last.getElementsByTagName('w:pgSz').item(0)!;
        expect(pgSz.getAttribute('w:orient')).toBe('landscape');
        const type = last.getElementsByTagName('w:type').item(0)!;
        expect(type.getAttribute('w:val')).toBe('nextPage');
      }
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.6
  test(
    'Scenario: a distinct cover-page header uses the title-page switch',
    async () => {
      let buffer!: Buffer;
      buffer = await generateDocx(coverBodySpec());

      let sectPr!: Element;
      {
        const doc = await loadPart(buffer, 'word/document.xml');
        sectPr = doc.getElementsByTagName('w:sectPr').item(0)!;
      }

      {
        expect(sectPr.getElementsByTagName('w:titlePg')).toHaveLength(1);
        const refs = Array.from(sectPr.getElementsByTagName('w:headerReference')).map((r) => r.getAttribute('w:type'));
                expect(refs).toContain('first');
        expect(refs).toContain('default');
      }
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.4
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  test(
    'Scenario: header and footer parts are fully wired',
    async () => {
      let buffer!: Buffer;
      buffer = await generateDocx(coverBodySpec());

      let zipNames!: string[];
      {
        const zip = await JSZip.loadAsync(buffer);
        zipNames = Object.keys(zip.files);
              }

      {
        expect(zipNames).toContain('word/header1.xml');
        expect(zipNames).toContain('word/header2.xml');
        expect(zipNames).toContain('word/footer1.xml');
        const contentTypes = (await readZipText(buffer, '[Content_Types].xml'))!;
        expect(contentTypes).toContain('/word/header1.xml');
        expect(contentTypes).toContain('wordprocessingml.footer+xml');
      }

      {
        const result = await checkGeneratedPackage(buffer);
        expect(result.ok, JSON.stringify(result.issues)).toBe(true);
      }
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.6.12
  test(
    'Scenario: page numbering format and start are honored',
    async () => {
      let buffer!: Buffer;
      {
        const spec = twoSectionSpec();
        spec.sections[1]!.pageNumbering = { start: 5, format: 'lowerRoman' };
        buffer = await generateDocx(spec);
      }

      let finalSectPr!: Element;
      {
        const doc = await loadPart(buffer, 'word/document.xml');
        const body = doc.getElementsByTagName('w:body').item(0)!;
        const kids = childElements(body);
        finalSectPr = kids[kids.length - 1]!;
      }

      {
        const pgNumType = finalSectPr.getElementsByTagName('w:pgNumType').item(0)!;
        expect(pgNumType.getAttribute('w:start')).toBe('5');
        expect(pgNumType.getAttribute('w:fmt')).toBe('lowerRoman');
      }
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.16.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.16.5.44
  test(
    'Scenario: a PAGE field is structurally complete',
    async () => {
      let footerXml!: string;
      {
        const buffer = await generateDocx(coverBodySpec());
        footerXml = (await readZipText(buffer, 'word/footer1.xml'))!;
              }

      let sequence!: string[];
      {
        const doc = parseXml(footerXml);
        sequence = Array.from(doc.getElementsByTagName('*'))
          .filter((el) => el.tagName === 'w:fldChar' || el.tagName === 'w:instrText' || el.tagName === 'w:t')
          .map((el) =>
            el.tagName === 'w:fldChar' ? `fldChar:${el.getAttribute('w:fldCharType')}` : `${el.tagName}:${el.textContent}`,
          );
      }

      {
        const pageStart = sequence.indexOf('w:instrText: PAGE ');
        expect(pageStart).toBeGreaterThan(0);
        expect(sequence[pageStart - 1]).toBe('fldChar:begin');
        expect(sequence.slice(pageStart + 1, pageStart + 4)).toEqual(['fldChar:separate', 'w:t:1', 'fldChar:end']);
      }
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.16.5.42
  test(
    'Scenario: a NUMPAGES field carries its cached result',
    async () => {
      let sequence!: string[];
      {
        const buffer = await generateDocx(coverBodySpec());
        const doc = parseXml((await readZipText(buffer, 'word/footer1.xml'))!);
        sequence = Array.from(doc.getElementsByTagName('*'))
          .filter((el) => el.tagName === 'w:fldChar' || el.tagName === 'w:instrText' || el.tagName === 'w:t')
          .map((el) =>
            el.tagName === 'w:fldChar' ? `fldChar:${el.getAttribute('w:fldCharType')}` : `${el.tagName}:${el.textContent}`,
          );
      }

      let numpagesStart!: number;
      numpagesStart = sequence.indexOf('w:instrText: NUMPAGES ');
      expect(numpagesStart).toBeGreaterThan(0);

      expect(sequence[numpagesStart - 1]).toBe('fldChar:begin');
      expect(sequence.slice(numpagesStart + 1, numpagesStart + 4)).toEqual(['fldChar:separate', 'w:t:2', 'fldChar:end']);
      expect(sequence.filter((s) => s === 'fldChar:begin')).toHaveLength(2);
      expect(sequence.filter((s) => s === 'fldChar:end')).toHaveLength(2);
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.16.18
  test(
      'Scenario: field pairing holds in every story part',
      async () => {
        let buffer!: Buffer;
        buffer = await generateDocx(coverBodySpec());

        {
          const result = await checkGeneratedPackage(buffer);
          expect(result.ok, JSON.stringify(result.issues)).toBe(true);
        }

        {
          const zip = await JSZip.loadAsync(buffer);
          const footer = await zip.file('word/footer1.xml')!.async('text');
          const tampered = footer.replace(/<w:r><w:fldChar w:fldCharType="end"\/><\/w:r>/, '');
          expect(tampered).not.toBe(footer);
          zip.file('word/footer1.xml', tampered);
          const result = await checkGeneratedPackage((await zip.generateAsync({ type: 'nodebuffer' })) as Buffer);
                    expect(result.ok).toBe(false);
          expect(result.issues.some((i) => i.check === 'field_pairing' && i.part === 'word/footer1.xml')).toBe(true);
        }
      },
    );

  test('cover→body acceptance artifact is written for the manual compatibility matrix', async () => {
    const buffer = await generateDocx(coverBodySpec());
    expect((await checkGeneratedPackage(buffer)).ok).toBe(true);
    const { writeIntegrationArtifact } = await import('../integration/output-artifacts.js');
    const outputPath = await writeIntegrationArtifact('generation-phase3-cover-body.docx', buffer);
    expect(outputPath).toContain('generation-phase3-cover-body.docx');
  });
});

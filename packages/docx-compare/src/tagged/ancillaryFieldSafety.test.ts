import { describe, expect, test } from 'vitest';
import { DocxArchive } from '@usejunior/docx-core';
import {
  COMPLETE_NUMPAGES_FIELD,
  COMPLETE_PAGE_FIELD,
  COMPLETE_REF_FIELD,
  buildDocxFromBodyXml,
  completeField,
  fldChar,
  instrText,
  paragraphWithText,
  resultText,
} from '../testing/ooxml-fixtures.js';
import {
  AncillaryStorySafetyError,
  evaluateAncillaryFieldSafety,
  type AncillaryNoteMergeResult,
} from './ancillaryFieldSafety.js';

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PR_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';


interface ArchiveOptions {
  footer?: string;
  /** Where the footer part lives; defaults to `word/footer1.xml`. */
  footerPath?: string;
  footnotes?: string;
}

async function archiveWith(options: ArchiveOptions): Promise<DocxArchive> {
  const archive = await DocxArchive.load(
    await buildDocxFromBodyXml(paragraphWithText('Body')),
  );
  const footerPath = options.footerPath ?? 'word/footer1.xml';
  const footerReference = options.footer
    ? '<w:footerReference w:type="default" r:id="rIdFooter"/>'
    : '';
  archive.setDocumentXml(
    `<w:document xmlns:w="${W_NS}" xmlns:r="${R_NS}">` +
      `<w:body>${paragraphWithText('Body')}<w:sectPr>${footerReference}</w:sectPr></w:body>` +
      `</w:document>`,
  );
  archive.setFile(
    'word/_rels/document.xml.rels',
    `<Relationships xmlns="${PR_NS}">` +
      (options.footer
        ? `<Relationship Id="rIdFooter" Type="${R_NS}/footer" Target="${footerPath.slice('word/'.length)}"/>`
        : '') +
      `</Relationships>`,
  );
  if (options.footer) archive.setFile(footerPath, options.footer);
  if (options.footnotes) archive.setFile('word/footnotes.xml', options.footnotes);
  return archive;
}

function footer(fieldXml: string, prefix = 'w'): string {
  return `<${prefix}:ftr xmlns:${prefix}="${W_NS}"><${prefix}:p>${fieldXml}</${prefix}:p></${prefix}:ftr>`;
}

function footnotes(entries: readonly { id: string; type?: string; content: string }[]): string {
  return (
    `<w:footnotes xmlns:w="${W_NS}">` +
    entries.map(({ id, type, content }) =>
      `<w:footnote w:id="${id}"${type ? ` w:type="${type}"` : ''}>` +
        `<w:p>${content}</w:p></w:footnote>`,
    ).join('') +
    `</w:footnotes>`
  );
}

function noteMergeResults(
  footnote?: AncillaryNoteMergeResult,
): ReadonlyMap<'footnote' | 'endnote', AncillaryNoteMergeResult> {
  return new Map(footnote ? [['footnote', footnote]] : []);
}

describe('source-first ancillary canonical inventories', () => {
  test(
    '[SDX-ANC-EVIDENCE-01] changed canonical range fails closed at its stable locator',
    async () => {
      const base = await archiveWith({
        footer: footer(COMPLETE_PAGE_FIELD + COMPLETE_PAGE_FIELD),
      });
      const result = await archiveWith({
        footer: footer(completeField(' PAGE ', '9') + COMPLETE_PAGE_FIELD),
      });
      const mergeSource = await archiveWith({});

      await expect(evaluateAncillaryFieldSafety({
        resultArchive: result,
        baseArchive: base,
        mergeSourceArchive: mergeSource,
        baseSide: 'original',
        mergeSourceSide: 'revised',
        noteMergeResults: noteMergeResults(),
      })).rejects.toMatchObject({
        name: 'AncillaryStorySafetyError',
        issues: [{
          category: 'canonical_evidence',
          code: 'FIELD_RANGE_CANONICAL_MISMATCH',
          locator: {
            locatorType: 'field_range',
            normalizedPartPath: 'word/footer1.xml',
            paragraphOrdinal: 0,
            eligibleFieldOrdinal: 0,
            instructionKind: 'PAGE',
          },
        }],
      });
    },
  );

  test(
    '[SDX-ANC-EVIDENCE-02] repeated fields use ordinals while nested and cross-paragraph ranges are excluded',
    async () => {
      // @conformance ECMA-376 edition 5, Part 1 § 17.16.18
      const nested =
        fldChar('begin') +
        instrText(' PAGE ') +
        fldChar('begin') +
        instrText(' NUMPAGES ') +
        fldChar('end') +
        fldChar('end');
      const crossParagraph =
        `<w:p>${fldChar('begin')}${instrText(' PAGE ')}</w:p>` +
        `<w:p>${resultText('1')}${fldChar('end')}</w:p>`;
      const repeated = `<w:p>${COMPLETE_PAGE_FIELD}${COMPLETE_PAGE_FIELD}</w:p>`;
      const sourceFooter =
        `<w:ftr xmlns:w="${W_NS}"><w:p>${nested}</w:p>${crossParagraph}${repeated}</w:ftr>`;
      const finalFooter = sourceFooter
        .replaceAll('w:', 'alt:')
        .replace('xmlns:w=', 'xmlns:alt=');
      const base = await archiveWith({ footer: sourceFooter });
      const result = await archiveWith({ footer: finalFooter });
      const mergeSource = await archiveWith({});

      const evidence = await evaluateAncillaryFieldSafety({
        resultArchive: result,
        baseArchive: base,
        mergeSourceArchive: mergeSource,
        baseSide: 'revised',
        mergeSourceSide: 'original',
        noteMergeResults: noteMergeResults(),
      });

      expect(evidence.ranges).toEqual([
        expect.objectContaining({
          instructionKind: 'PAGE',
          locator: expect.objectContaining({
            paragraphOrdinal: 3,
            eligibleFieldOrdinal: 0,
          }),
        }),
        expect.objectContaining({
          instructionKind: 'PAGE',
          locator: expect.objectContaining({
            paragraphOrdinal: 3,
            eligibleFieldOrdinal: 1,
          }),
        }),
      ]);
    },
  );

  test(
    '[SDX-ANC-EVIDENCE-03] created note parts assign imported provenance to reserved and user entries',
    async () => {
      const sourceNotes = footnotes([
        { id: '-1', type: 'separator', content: '<w:r><w:separator/></w:r>' },
        { id: '-2', type: 'continuationSeparator', content: '<w:r><w:continuationSeparator/></w:r>' },
        { id: '5', content: COMPLETE_REF_FIELD },
      ]);
      const base = await archiveWith({});
      const mergeSource = await archiveWith({ footnotes: sourceNotes });
      const result = await archiveWith({ footnotes: sourceNotes });

      const evidence = await evaluateAncillaryFieldSafety({
        resultArchive: result,
        baseArchive: base,
        mergeSourceArchive: mergeSource,
        baseSide: 'original',
        mergeSourceSide: 'revised',
        noteMergeResults: noteMergeResults({
          mergedIds: new Set(['5']),
          createdPart: true,
        }),
      });

      expect(evidence.stories.filter((story) => story.storyKind === 'footnote')).toEqual([
        expect.objectContaining({ entryId: '-1', provenance: 'imported' }),
        expect.objectContaining({ entryId: '-2', provenance: 'imported' }),
        expect.objectContaining({ entryId: '5', provenance: 'imported' }),
      ]);
      expect(evidence.ranges).toEqual([
        expect.objectContaining({
          instructionKind: 'REF',
          sourceSide: 'revised',
          provenance: 'imported',
          locator: expect.objectContaining({ entryId: '5' }),
        }),
      ]);
    },
  );

  test(
    '[SDX-ANC-EVIDENCE-04] instruction changes produce a reachable kind diagnostic',
    async () => {
      const base = await archiveWith({ footer: footer(COMPLETE_PAGE_FIELD) });
      const result = await archiveWith({ footer: footer(COMPLETE_NUMPAGES_FIELD) });
      const mergeSource = await archiveWith({});

      const rejection = evaluateAncillaryFieldSafety({
        resultArchive: result,
        baseArchive: base,
        mergeSourceArchive: mergeSource,
        baseSide: 'original',
        mergeSourceSide: 'revised',
        noteMergeResults: noteMergeResults(),
      });
      await expect(rejection).rejects.toBeInstanceOf(AncillaryStorySafetyError);
      await expect(rejection).rejects.toMatchObject({
        issues: expect.arrayContaining([
          expect.objectContaining({
            code: 'FIELD_RANGE_KIND_MISMATCH',
            locator: expect.objectContaining({
              paragraphOrdinal: 0,
              eligibleFieldOrdinal: 0,
              instructionKind: 'PAGE',
            }),
          }),
        ]),
      });
    },
  );

  test(
    '[SDX-ANC-EVIDENCE-05] structurally missing and extra ranges retain distinct diagnostics',
    async () => {
      const base = await archiveWith({
        footer: `<w:ftr xmlns:w="${W_NS}"><w:p>${COMPLETE_PAGE_FIELD}</w:p>` +
          `<w:p>${COMPLETE_NUMPAGES_FIELD}</w:p></w:ftr>`,
      });
      const result = await archiveWith({
        footer: `<w:ftr xmlns:w="${W_NS}"><w:p>${COMPLETE_PAGE_FIELD}</w:p>` +
          `<w:p>${COMPLETE_REF_FIELD}</w:p><w:p>${COMPLETE_NUMPAGES_FIELD}</w:p></w:ftr>`,
      });
      const mergeSource = await archiveWith({});

      await expect(evaluateAncillaryFieldSafety({
        resultArchive: result,
        baseArchive: base,
        mergeSourceArchive: mergeSource,
        baseSide: 'original',
        mergeSourceSide: 'revised',
        noteMergeResults: noteMergeResults(),
      })).rejects.toMatchObject({
        issues: expect.arrayContaining([
          expect.objectContaining({ code: 'FIELD_RANGE_MISSING' }),
          expect.objectContaining({ code: 'FIELD_RANGE_EXTRA' }),
        ]),
      });
    },
  );

  test(
    '[SDX-ANC-EVIDENCE-06] numeric-equivalent note IDs reject with a canonical locator',
    async () => {
      const equivalentIds = footnotes([
        { id: '1', content: COMPLETE_REF_FIELD },
        { id: '01', content: COMPLETE_REF_FIELD },
        { id: '+1', content: COMPLETE_REF_FIELD },
      ]);
      const base = await archiveWith({ footnotes: equivalentIds });
      const result = await archiveWith({ footnotes: equivalentIds });
      const mergeSource = await archiveWith({});

      await expect(evaluateAncillaryFieldSafety({
        resultArchive: result,
        baseArchive: base,
        mergeSourceArchive: mergeSource,
        baseSide: 'original',
        mergeSourceSide: 'revised',
        noteMergeResults: noteMergeResults(),
      })).rejects.toMatchObject({
        issues: expect.arrayContaining([
          expect.objectContaining({
            code: 'DUPLICATE_NOTE_ENTRY_ID',
            locator: expect.objectContaining({ entryId: '1' }),
          }),
        ]),
      });
    },
  );

  test(
    '[SDX-ANC-EVIDENCE-07] invalid note ID lexical forms reject explicitly',
    async () => {
      const invalidIds = footnotes([{ id: '1.0', content: COMPLETE_REF_FIELD }]);
      const base = await archiveWith({ footnotes: invalidIds });
      const result = await archiveWith({ footnotes: invalidIds });
      const mergeSource = await archiveWith({});

      await expect(evaluateAncillaryFieldSafety({
        resultArchive: result,
        baseArchive: base,
        mergeSourceArchive: mergeSource,
        baseSide: 'original',
        mergeSourceSide: 'revised',
        noteMergeResults: noteMergeResults(),
      })).rejects.toMatchObject({
        issues: expect.arrayContaining([
          expect.objectContaining({
            code: 'INVALID_NOTE_ENTRY_ID',
            locator: expect.objectContaining({ entryId: '1.0' }),
          }),
        ]),
      });
    },
  );

  test(
    '[SDX-ANC-EVIDENCE-07] non-XML whitespace around a note ID remains lexically invalid',
    async () => {
      const invalidIds = footnotes([{
        id: '&#160;1&#160;',
        content: COMPLETE_REF_FIELD,
      }]);
      const base = await archiveWith({ footnotes: invalidIds });
      const result = await archiveWith({ footnotes: invalidIds });
      const mergeSource = await archiveWith({});

      await expect(evaluateAncillaryFieldSafety({
        resultArchive: result,
        baseArchive: base,
        mergeSourceArchive: mergeSource,
        baseSide: 'original',
        mergeSourceSide: 'revised',
        noteMergeResults: noteMergeResults(),
      })).rejects.toMatchObject({
        issues: expect.arrayContaining([
          expect.objectContaining({
            code: 'INVALID_NOTE_ENTRY_ID',
            locator: expect.objectContaining({ entryId: '\u00a01\u00a0' }),
          }),
        ]),
      });
    },
  );

  test(
    '[SDX-ANC-EVIDENCE-08] XML whitespace collapses before integer canonicalization',
    async () => {
      const base = await archiveWith({
        footnotes: footnotes([{
          id: '&#x9;&#xD;&#xA;+01&#x20;',
          content: COMPLETE_REF_FIELD,
        }]),
      });
      const result = await archiveWith({
        footnotes: footnotes([{ id: '1', content: COMPLETE_REF_FIELD }]),
      });
      const mergeSource = await archiveWith({});

      const evidence = await evaluateAncillaryFieldSafety({
        resultArchive: result,
        baseArchive: base,
        mergeSourceArchive: mergeSource,
        baseSide: 'original',
        mergeSourceSide: 'revised',
        noteMergeResults: noteMergeResults(),
      });

      expect(evidence.ranges).toEqual([
        expect.objectContaining({
          locator: expect.objectContaining({ entryId: '1' }),
          provenance: 'base',
          canonicalMatch: true,
        }),
      ]);
    },
  );

  test(
    '[SDX-ANC-EVIDENCE-08] numeric note IDs match provenance by integer value',
    async () => {
      const base = await archiveWith({
        footnotes: footnotes([{ id: '01', content: COMPLETE_REF_FIELD }]),
      });
      const result = await archiveWith({
        footnotes: footnotes([{ id: '+1', content: COMPLETE_REF_FIELD }]),
      });
      const mergeSource = await archiveWith({});

      const evidence = await evaluateAncillaryFieldSafety({
        resultArchive: result,
        baseArchive: base,
        mergeSourceArchive: mergeSource,
        baseSide: 'original',
        mergeSourceSide: 'revised',
        noteMergeResults: noteMergeResults(),
      });
      expect(evidence.ranges).toEqual([
        expect.objectContaining({
          provenance: 'base',
          locator: expect.objectContaining({ entryId: '1' }),
        }),
      ]);
    },
  );

  test(
    '[SDX-ANC-EVIDENCE-09] unused malformed merge-source notes do not reject',
    async () => {
      const validNotes = footnotes([{ id: '1', content: COMPLETE_REF_FIELD }]);
      const base = await archiveWith({ footnotes: validNotes });
      const result = await archiveWith({ footnotes: validNotes });
      const mergeSource = await archiveWith({
        footnotes: `<w:footnotes xmlns:w="${W_NS}"><w:footnote w:id="9">`,
      });

      const evidence = await evaluateAncillaryFieldSafety({
        resultArchive: result,
        baseArchive: base,
        mergeSourceArchive: mergeSource,
        baseSide: 'original',
        mergeSourceSide: 'revised',
        noteMergeResults: noteMergeResults({
          mergedIds: new Set(),
          createdPart: false,
        }),
      });
      expect(evidence.ranges).toEqual([
        expect.objectContaining({
          instructionKind: 'REF',
          provenance: 'base',
          locator: expect.objectContaining({ entryId: '1' }),
        }),
      ]);
    },
  );

  test(
    '[SDX-ANC-EVIDENCE-11] unused merge-source duplicate IDs do not reject',
    async () => {
      const validNotes = footnotes([{ id: '1', content: COMPLETE_REF_FIELD }]);
      const base = await archiveWith({ footnotes: validNotes });
      const result = await archiveWith({ footnotes: validNotes });
      const mergeSource = await archiveWith({
        footnotes: footnotes([
          { id: '9', content: COMPLETE_REF_FIELD },
          { id: '+9', content: COMPLETE_REF_FIELD },
        ]),
      });

      const evidence = await evaluateAncillaryFieldSafety({
        resultArchive: result,
        baseArchive: base,
        mergeSourceArchive: mergeSource,
        baseSide: 'original',
        mergeSourceSide: 'revised',
        noteMergeResults: noteMergeResults({
          mergedIds: new Set(),
          createdPart: false,
        }),
      });
      expect(evidence.ranges).toHaveLength(1);
      expect(evidence.ranges[0]).toMatchObject({
        provenance: 'base',
        locator: { entryId: '1' },
      });
    },
  );

  test(
    '[SDX-ANC-EVIDENCE-12] contributing merge-source duplicate IDs reject',
    async () => {
      const sourceNotes = footnotes([
        { id: '9', content: COMPLETE_REF_FIELD },
        { id: '+9', content: COMPLETE_REF_FIELD },
      ]);
      const base = await archiveWith({});
      const result = await archiveWith({
        footnotes: footnotes([{ id: '9', content: COMPLETE_REF_FIELD }]),
      });
      const mergeSource = await archiveWith({ footnotes: sourceNotes });

      await expect(evaluateAncillaryFieldSafety({
        resultArchive: result,
        baseArchive: base,
        mergeSourceArchive: mergeSource,
        baseSide: 'original',
        mergeSourceSide: 'revised',
        noteMergeResults: noteMergeResults({
          mergedIds: new Set(['9']),
          createdPart: true,
        }),
      })).rejects.toMatchObject({
        issues: expect.arrayContaining([
          expect.objectContaining({
            code: 'DUPLICATE_NOTE_ENTRY_ID',
            locator: expect.objectContaining({
              entryId: '9',
              sourceSide: 'revised',
            }),
          }),
        ]),
      });
    },
  );

  test(
    '[SDX-ANC-EVIDENCE-10] contributing malformed merge-source notes reject',
    async () => {
      const base = await archiveWith({});
      const result = await archiveWith({
        footnotes: footnotes([{ id: '9', content: COMPLETE_REF_FIELD }]),
      });
      const mergeSource = await archiveWith({
        footnotes: `<w:footnotes xmlns:w="${W_NS}"><w:footnote w:id="9">`,
      });

      await expect(evaluateAncillaryFieldSafety({
        resultArchive: result,
        baseArchive: base,
        mergeSourceArchive: mergeSource,
        baseSide: 'original',
        mergeSourceSide: 'revised',
        noteMergeResults: noteMergeResults({
          mergedIds: new Set(['9']),
          createdPart: true,
        }),
      })).rejects.toMatchObject({
        issues: expect.arrayContaining([
          expect.objectContaining({ code: 'NOTE_PART_XML_INVALID' }),
        ]),
      });
    },
  );

  test(
    '[SDX-ANC-STORY-02] reused target validates once and retains every selecting binding',
    async () => {
      const base = await archiveWith({ footer: footer(COMPLETE_PAGE_FIELD) });
      const result = await archiveWith({ footer: footer(COMPLETE_PAGE_FIELD) });
      const mergeSource = await archiveWith({});
      const twoSectionDocument =
        `<w:document xmlns:w="${W_NS}" xmlns:r="${R_NS}"><w:body>` +
        `<w:p><w:pPr><w:sectPr>` +
        `<w:footerReference w:type="default" r:id="rIdFooter"/>` +
        `</w:sectPr></w:pPr><w:r><w:t>First</w:t></w:r></w:p>` +
        `<w:sectPr><w:footerReference w:type="even" r:id="rIdFooter"/></w:sectPr>` +
        `</w:body></w:document>`;
      base.setDocumentXml(twoSectionDocument);
      result.setDocumentXml(twoSectionDocument);

      const evidence = await evaluateAncillaryFieldSafety({
        resultArchive: result,
        baseArchive: base,
        mergeSourceArchive: mergeSource,
        baseSide: 'original',
        mergeSourceSide: 'revised',
        noteMergeResults: noteMergeResults(),
      });

      expect(evidence.selectedBindings).toHaveLength(2);
      expect(evidence.stories.filter((story) => story.storyKind === 'footer')).toEqual([
        expect.objectContaining({
          normalizedPartPath: 'word/footer1.xml',
          selectingBindings: [
            expect.objectContaining({ sectionOrdinal: 0, role: 'default' }),
            expect.objectContaining({ sectionOrdinal: 1, role: 'even' }),
          ],
        }),
      ]);
      expect(evidence.ranges).toHaveLength(1);
    },
  );

  test(
    '[SDX-ANC-STORY-03] note entries cannot balance field state across entry boundaries',
    async () => {
      const splitStateNotes = footnotes([
        { id: '1', content: fldChar('begin') + instrText(' REF Clause_1 ') },
        { id: '2', content: fldChar('end') },
      ]);
      const base = await archiveWith({ footnotes: splitStateNotes });
      const result = await archiveWith({ footnotes: splitStateNotes });
      const mergeSource = await archiveWith({});

      await expect(evaluateAncillaryFieldSafety({
        resultArchive: result,
        baseArchive: base,
        mergeSourceArchive: mergeSource,
        baseSide: 'original',
        mergeSourceSide: 'revised',
        noteMergeResults: noteMergeResults(),
      })).rejects.toMatchObject({
        issues: expect.arrayContaining([
          expect.objectContaining({
            code: 'FIELD_UNCLOSED_DEPTH',
            locator: expect.objectContaining({ entryId: '1' }),
          }),
          expect.objectContaining({
            code: 'FIELD_STRAY_END',
            locator: expect.objectContaining({ entryId: '2' }),
          }),
        ]),
      });
    },
  );
});

/**
 * A footer the assembly imports from the merge source lands on a new name
 * when the base already holds different content under the source's name
 * (`word/footer1.xml` becomes `word/footer1_merged1.xml`). Neither input
 * holds that name, so the check follows the import's mapping to the part
 * the footer was copied from (#1797).
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1797
 */
describe('stories imported under a collision name', () => {
  const RENAMED = 'word/footer1_merged1.xml';
  const sourceFooter = footer(resultText('- ') + COMPLETE_PAGE_FIELD);

  test(
    '[SDX-ANC-EVIDENCE-13] a footer copied aside is held to the merge-source part it came from',
    async () => {
      // @conformance ECMA-376 edition 5, Part 1 § 17.16.5.44
      const base = await archiveWith({ footer: footer(COMPLETE_PAGE_FIELD) });
      const mergeSource = await archiveWith({ footer: sourceFooter });
      const result = await archiveWith({ footer: sourceFooter, footerPath: RENAMED });

      const evidence = await evaluateAncillaryFieldSafety({
        resultArchive: result,
        baseArchive: base,
        mergeSourceArchive: mergeSource,
        baseSide: 'revised',
        mergeSourceSide: 'original',
        noteMergeResults: noteMergeResults(),
        importedPartSources: new Map([[RENAMED, 'word/footer1.xml']]),
      });

      expect(evidence.stories).toEqual([
        expect.objectContaining({
          normalizedPartPath: RENAMED,
          provenance: 'imported',
          sourceSide: 'original',
        }),
      ]);
      expect(evidence.ranges).toEqual([
        expect.objectContaining({
          instructionKind: 'PAGE',
          sourceSide: 'original',
          provenance: 'imported',
          canonicalMatch: true,
          locator: expect.objectContaining({ normalizedPartPath: RENAMED }),
        }),
      ]);
    },
  );

  test(
    '[SDX-ANC-EVIDENCE-14] a footer copied aside that lost its PAGE field still refuses',
    async () => {
      const base = await archiveWith({ footer: footer(COMPLETE_PAGE_FIELD) });
      const mergeSource = await archiveWith({ footer: sourceFooter });
      const result = await archiveWith({ footer: footer(resultText('- 1')), footerPath: RENAMED });

      await expect(evaluateAncillaryFieldSafety({
        resultArchive: result,
        baseArchive: base,
        mergeSourceArchive: mergeSource,
        baseSide: 'revised',
        mergeSourceSide: 'original',
        noteMergeResults: noteMergeResults(),
        importedPartSources: new Map([[RENAMED, 'word/footer1.xml']]),
      })).rejects.toMatchObject({
        name: 'AncillaryStorySafetyError',
        issues: [{
          category: 'canonical_evidence',
          code: 'FIELD_RANGE_MISSING',
          locator: {
            locatorType: 'field_range',
            normalizedPartPath: RENAMED,
            paragraphOrdinal: 0,
            eligibleFieldOrdinal: 0,
            instructionKind: 'PAGE',
          },
        }],
      });
    },
  );

  test(
    '[SDX-ANC-EVIDENCE-15] a story neither input holds and no import placed still refuses',
    async () => {
      const base = await archiveWith({ footer: footer(COMPLETE_PAGE_FIELD) });
      const mergeSource = await archiveWith({ footer: sourceFooter });
      const result = await archiveWith({ footer: sourceFooter, footerPath: RENAMED });

      for (const importedPartSources of [undefined, new Map([[RENAMED, 'word/footer9.xml']])]) {
        await expect(evaluateAncillaryFieldSafety({
          resultArchive: result,
          baseArchive: base,
          mergeSourceArchive: mergeSource,
          baseSide: 'revised',
          mergeSourceSide: 'original',
          noteMergeResults: noteMergeResults(),
          importedPartSources,
        })).rejects.toMatchObject({
          issues: [{
            code: 'FIELD_RANGE_MISSING',
            locator: expect.objectContaining({
              locatorType: 'header_footer_story',
              normalizedPartPath: RENAMED,
            }),
          }],
        });
      }
    },
  );
});

/** A field in one element (`w:fldSimple`) was not counted at all (#2089). */
describe('simple fields in the inventories', () => {
  const simple = (code: string, result: string) => `<w:fldSimple w:instr="${code}">${result}</w:fldSimple>`;
  const PAGE = simple(' PAGE ', resultText('1'));
  const evaluate = async (base: string, result: string) => evaluateAncillaryFieldSafety({
    resultArchive: await archiveWith({ footer: footer(result) }),
    baseArchive: await archiveWith({ footer: footer(base) }),
    mergeSourceArchive: await archiveWith({}),
    baseSide: 'original',
    mergeSourceSide: 'revised',
    noteMergeResults: noteMergeResults(),
  });

  for (const [name, result, code] of [
    ['has another result', simple(' PAGE ', resultText('9')), 'FIELD_RANGE_CANONICAL_MISMATCH'],
    ['has another code', simple(' NUMPAGES ', resultText('1')), 'FIELD_RANGE_KIND_MISMATCH'],
    ['is missing', resultText('1'), 'FIELD_RANGE_MISSING'],
    ['stands twice', PAGE + PAGE, 'FIELD_RANGE_EXTRA'],
  ] as const) {
    test(`refuses a footer whose simple field ${name}`, async () => {
      await expect(evaluate(PAGE, result)).rejects.toMatchObject({ issues: [{ code }] });
    });
  }

  const NUMPAGES = simple(' NUMPAGES ', resultText('3'));
  const complexAround = fldChar('begin') + instrText(' PAGE ') + fldChar('separate') + NUMPAGES + fldChar('end');
  const complexInside = simple(' PAGE ', COMPLETE_NUMPAGES_FIELD);
  for (const [name, source, kinds] of [
    ['one that stands alone', PAGE, ['PAGE']],
    ['one in a link', `<w:hyperlink w:anchor="a">${PAGE}</w:hyperlink>`, ['PAGE']],
    ['the complex field around it, not the simple one', complexAround, ['PAGE']],
    ['the complex field inside it, not the simple one', complexInside, ['NUMPAGES']],
    ['neither of two nested simple fields', simple(' PAGE ', NUMPAGES), []],
  ] as const) {
    test(`counts ${name}`, async () => {
      const { ranges } = await evaluate(source, source);
      expect(ranges.map(({ instructionKind }) => instructionKind)).toEqual(kinds);
    });
  }

  test('counts a field in a text box as often as a complex one there', async () => {
    const kindsIn = async (field: string) => {
      const box = `<w:r><w:pict><v:shape xmlns:v="urn:schemas-microsoft-com:vml"><v:textbox><w:txbxContent><w:p>${field}</w:p></w:txbxContent></v:textbox></v:shape></w:pict></w:r>`;
      return (await evaluate(box, box)).ranges.map(({ instructionKind }) => instructionKind);
    };
    expect(await kindsIn(simple(' NUMPAGES ', resultText('1')))).toEqual(await kindsIn(COMPLETE_NUMPAGES_FIELD));
  });

  test('ignores a simple field without a code', async () => {
    const empty = `<w:fldSimple>${resultText('1')}</w:fldSimple>`;
    expect((await evaluate(empty, empty)).ranges).toEqual([]);
  });

  for (const [name, source] of [['around', complexAround], ['inside', complexInside]] as const) {
    test(`refuses a footer that loses the complex field ${name} a simple one`, async () => {
      await expect(evaluate(source, resultText('1'))).rejects.toMatchObject({ issues: [{ code: 'FIELD_RANGE_MISSING' }] });
    });
  }

  // A note compared in place is checked by the code and text of its fields.
  const reconciled = (field: string) => footnotes([{ id: '1', content: field }]);
  const evaluateNote = async (accepted: string) => evaluateAncillaryFieldSafety({
    resultArchive: await archiveWith({ footnotes: reconciled(
      `<w:del w:id="8" w:author="A">${completeField(' REF a ', 'One').replace(/instrText/g, 'delInstrText').replace(/w:t(?=[ >])/g, 'w:delText')}</w:del>`
      + `<w:ins w:id="9" w:author="A">${accepted}</w:ins>`) }),
    baseArchive: await archiveWith({ footnotes: reconciled(simple(' REF b ', resultText('Two'))) }),
    mergeSourceArchive: await archiveWith({ footnotes: reconciled(simple(' REF a ', resultText('One'))) }),
    baseSide: 'revised',
    mergeSourceSide: 'original',
    noteMergeResults: noteMergeResults({ mergedIds: new Set(), createdPart: false }),
    reconciledNotePairs: new Map([['footnote', new Map([['1', '1']])]]),
  });

  test('accepts a note whose changed simple field is written in the complex form', async () => {
    const { ranges } = await evaluateNote(completeField(' REF b ', 'Two'));
    expect(ranges).toHaveLength(2);
  });

  for (const [name, field] of [['code', completeField(' REF c ', 'Two')], ['result', completeField(' REF b ', 'Three')]] as const) {
    test(`refuses such a note when the field has another ${name}`, async () => {
      await expect(evaluateNote(field)).rejects.toMatchObject({ issues: [{ code: 'FIELD_RANGE_CANONICAL_MISMATCH' }] });
    });
  }
});

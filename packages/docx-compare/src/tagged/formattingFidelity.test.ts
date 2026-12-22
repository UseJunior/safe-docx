/**
 * Traceability tests for the formatting-fidelity comparison check.
 *
 * The check is the formatting oracle the rebuild-elimination campaign needs:
 * both existing oracles (round-trip text projections, LibreOffice
 * paragraphShape) are formatting-blind, so rebuild's formatting loss passes
 * every prior gate silently.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/363
 */

import { describe, expect, test } from 'vitest';
import { buildDocxFromBodyXml } from '../testing/ooxml-fixtures.js';
import { DocxArchive, parseXml } from '@usejunior/docx-core';
import { compareDocumentsAtomizer } from './pipeline.js';
import {
  canonicalizeParagraphPropertiesForIdentity,
  compareFormattingFidelity,
  compareProjectedFormattingFidelity,
  compareSourceProjectedFormattingFidelity,
} from './formattingFidelity.js';
import { acceptAllChanges } from './trackChangesAcceptorAst.js';

function docXml(bodyXml: string): string {
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
    `<w:body>${bodyXml}</w:body></w:document>`
  );
}

describe('Formatting-fidelity comparison check', () => {
  test(
    'Scenario: a format-neutral empty body placeholder scores perfect fidelity',
    () => {
      const withoutParagraph = docXml('<w:sectPr/>');
      const withPlaceholder = docXml('<w:p/><w:sectPr/>');

      const report = compareFormattingFidelity(withoutParagraph, withPlaceholder);

      expect(report.score).toBe(1);
      expect(report.unalignedExpectedParagraphs).toBe(0);
      expect(report.unalignedActualParagraphs).toBe(0);
      expect(report.divergences).toEqual([]);
    },
  );

  test(
    'Scenario: identical document views score perfect formatting fidelity',
    () => {
      const view = docXml(
        `<w:p><w:pPr><w:jc w:val="center"/></w:pPr>` +
          `<w:r><w:rPr><w:b/></w:rPr><w:t>Bold heading</w:t></w:r></w:p>` +
          `<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/></w:tblPr>` +
          `<w:tr><w:tc><w:tcPr><w:shd w:val="clear" w:fill="DDDDDD"/></w:tcPr>` +
          `<w:p><w:r><w:t>cell</w:t></w:r></w:p></w:tc></w:tr></w:tbl>` +
          `<w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr>`,
      );

      const report = compareFormattingFidelity(view, view);

      expect(report.score).toBe(1);
      expect(report.divergences).toEqual([]);
      expect(report.unalignedExpectedParagraphs).toBe(0);
      expect(report.unalignedActualParagraphs).toBe(0);
    },
  );

  test(
    'Scenario: dropped run bold is reported as a char-weighted run divergence',
    () => {
      const expected = docXml(
        `<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Bold text</w:t></w:r>` +
          `<w:r><w:t> stays plain</w:t></w:r></w:p>`,
      );
      const actual = docXml(
        `<w:p><w:r><w:t>Bold text</w:t></w:r><w:r><w:t> stays plain</w:t></w:r></w:p>`,
      );

      const report = compareFormattingFidelity(expected, actual);

      expect(report.score).toBeLessThan(1);
      expect(report.runFormatting.divergent).toBe('Bold text'.length);
      expect(report.runFormatting.compared).toBe('Bold text stays plain'.length);
      const bold = report.divergences.find((d) => d.property === 'bold');
      expect(bold).toMatchObject({
        scope: 'run',
        kind: 'removed',
        paragraphIndex: 0,
        textSample: 'Bold text',
      });
    },
  );

  test(
    'Scenario: differing run splits with identical formatting do not reduce fidelity',
    () => {
      const expected = docXml(
        `<w:p><w:r><w:rPr><w:i/></w:rPr><w:t>Hello world</w:t></w:r></w:p>`,
      );
      // Same text and formatting, split into three runs (what rebuild vs
      // inplace legitimately produce differently).
      const actual = docXml(
        `<w:p><w:r><w:rPr><w:i/></w:rPr><w:t>Hel</w:t></w:r>` +
          `<w:r><w:rPr><w:i/></w:rPr><w:t>lo wo</w:t></w:r>` +
          `<w:r><w:rPr><w:i/></w:rPr><w:t>rld</w:t></w:r></w:p>`,
      );

      const report = compareFormattingFidelity(expected, actual);

      expect(report.score).toBe(1);
      expect(report.divergences).toEqual([]);
    },
  );

  test(
    'Scenario: dropped paragraph alignment is reported as a paragraph divergence',
    () => {
      const expected = docXml(
        `<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:t>Centered</w:t></w:r></w:p>`,
      );
      const actual = docXml(`<w:p><w:r><w:t>Centered</w:t></w:r></w:p>`);

      const report = compareFormattingFidelity(expected, actual);

      expect(report.paragraphFormatting.divergent).toBe(1);
      const alignment = report.divergences.find((d) => d.property === 'alignment');
      expect(alignment).toMatchObject({ scope: 'paragraph', kind: 'removed', paragraphIndex: 0 });
      expect(report.score).toBeLessThan(1);
    },
  );

  test(
    'Scenario: dropped table cell shading is reported as a table divergence',
    () => {
      const table = (tcPr: string): string =>
        `<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/></w:tblPr>` +
        `<w:tr><w:tc>${tcPr}<w:p><w:r><w:t>cell text</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`;
      const expected = docXml(table(`<w:tcPr><w:shd w:val="clear" w:fill="FF0000"/></w:tcPr>`));
      const actual = docXml(table(''));

      const report = compareFormattingFidelity(expected, actual);

      expect(report.tableFormatting.compared).toBe(1);
      expect(report.tableFormatting.divergent).toBe(1);
      const shading = report.divergences.find((d) => d.scope === 'table');
      expect(shading).toMatchObject({ property: 'w:shd', kind: 'removed', textSample: 'cell text' });
      expect(report.score).toBeLessThan(1);
    },
  );

  test(
    'Scenario: changed page size is reported as a section divergence',
    () => {
      const body = (pgSz: string): string =>
        `<w:p><w:r><w:t>content</w:t></w:r></w:p><w:sectPr>${pgSz}</w:sectPr>`;
      const expected = docXml(body(`<w:pgSz w:w="11906" w:h="16838"/>`));
      const actual = docXml(body(`<w:pgSz w:w="12240" w:h="15840"/>`));

      const report = compareFormattingFidelity(expected, actual);

      expect(report.sectionFormatting.divergent).toBe(1);
      const pgSz = report.divergences.find((d) => d.scope === 'section');
      expect(pgSz).toMatchObject({ property: 'w:pgSz', kind: 'changed', paragraphIndex: -1 });
      expect(report.score).toBeLessThan(1);
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.6.13
  test(
    'implicit portrait equals explicit portrait while landscape and dimension changes remain divergent',
    () => {
      const section = (attributes: string) => docXml(`<w:p><w:r><w:t>content</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840" ${attributes}/></w:sectPr>`);
      const implicit = section('');
      expect(compareFormattingFidelity(implicit, section('w:orient="portrait"')).score).toBe(1);
      expect(compareFormattingFidelity(section('w:orient="portrait"'), implicit).score).toBe(1);
      expect(compareFormattingFidelity(implicit, section('w:orient="landscape"')).sectionFormatting.divergent).toBe(1);
      expect(compareFormattingFidelity(implicit, section('').replace('15840', '15000')).sectionFormatting.divergent).toBe(1);
    },
  );

  test(
    'Scenario: namespace declaration placement does not register as formatting divergence',
    () => {
      const R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
      // inplace-style: r: bound once on the root, inherited by w:headerReference.
      const expected =
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
        `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"` +
        ` xmlns:r="${R_NS}"><w:body>` +
        `<w:p><w:r><w:t>content</w:t></w:r></w:p>` +
        `<w:sectPr><w:headerReference r:id="rId8" w:type="default"/></w:sectPr>` +
        `</w:body></w:document>`;
      // rebuild-style: the same binding declared inline on the element itself,
      // with an identical r:id (the false "changed" divergence from #369).
      const actual = docXml(
        `<w:p><w:r><w:t>content</w:t></w:r></w:p>` +
          `<w:sectPr><w:headerReference r:id="rId8" w:type="default" xmlns:r="${R_NS}"/></w:sectPr>`,
      );

      const report = compareFormattingFidelity(expected, actual);

      expect(report.sectionFormatting.divergent).toBe(0);
      expect(report.divergences).toEqual([]);
      expect(report.score).toBe(1);
    },
  );

  test(
    'Scenario: unaligned paragraph content lowers alignment coverage not formatting tallies',
    () => {
      const expected = docXml(
        `<w:p><w:r><w:t>Alpha</w:t></w:r></w:p><w:p><w:r><w:t>Beta</w:t></w:r></w:p>`,
      );
      const actual = docXml(
        `<w:p><w:r><w:t>Alpha</w:t></w:r></w:p><w:p><w:r><w:t>Gamma</w:t></w:r></w:p>`,
      );

      const report = compareFormattingFidelity(expected, actual);

      expect(report.unalignedExpectedParagraphs).toBe(1);
      expect(report.unalignedActualParagraphs).toBe(1);
      // Only the aligned "Alpha" paragraph enters the formatting tallies …
      expect(report.paragraphFormatting.compared).toBe(1);
      expect(report.paragraphFormatting.divergent).toBe(0);
      expect(report.runFormatting.compared).toBe('Alpha'.length);
      expect(report.divergences).toEqual([]);
      // … while the content mismatch degrades the score through coverage.
      expect(report.score).toBeCloseTo(0.5, 5);
    },
  );

  test(
    'Scenario: projected fidelity ignores revision markup granularity differences',
    () => {
      // The same tracked insertion, encoded as one w:ins wrapper …
      const coarse = docXml(
        `<w:p><w:r><w:t>Existing </w:t></w:r>` +
          `<w:ins w:id="1" w:author="A" w:date="2026-06-01T00:00:00Z">` +
          `<w:r><w:rPr><w:b/></w:rPr><w:t>new bold</w:t></w:r></w:ins></w:p>`,
      );
      // … and as two w:ins wrappers with split runs.
      const fine = docXml(
        `<w:p><w:r><w:t>Existing </w:t></w:r>` +
          `<w:ins w:id="2" w:author="A" w:date="2026-06-01T00:00:00Z">` +
          `<w:r><w:rPr><w:b/></w:rPr><w:t>new </w:t></w:r></w:ins>` +
          `<w:ins w:id="3" w:author="A" w:date="2026-06-01T00:00:00Z">` +
          `<w:r><w:rPr><w:b/></w:rPr><w:t>bold</w:t></w:r></w:ins></w:p>`,
      );

      const result = compareProjectedFormattingFidelity(coarse, fine);

      expect(result.accept.divergences).toEqual([]);
      expect(result.reject.divergences).toEqual([]);
      expect(result.score).toBe(1);
    },
  );

  test('source-projected fidelity treats the two source sides as authoritative', () => {
    const original = docXml('<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:b/></w:rPr><w:t>old</w:t></w:r></w:p>');
    const revised = docXml('<w:p><w:pPr><w:jc w:val="right"/></w:pPr><w:r><w:rPr><w:i/></w:rPr><w:t>new</w:t></w:r></w:p>');
    const candidate = docXml(
      '<w:p><w:pPr><w:jc w:val="right"/><w:pPrChange w:id="1"><w:pPr><w:jc w:val="center"/></w:pPr></w:pPrChange></w:pPr>' +
      '<w:del w:id="2"><w:r><w:rPr><w:b/></w:rPr><w:delText>old</w:delText></w:r></w:del>' +
      '<w:ins w:id="3"><w:r><w:rPr><w:i/></w:rPr><w:t>new</w:t></w:r></w:ins></w:p>',
    );

    const result = compareSourceProjectedFormattingFidelity(original, revised, candidate);
    expect(result.accept.score).toBe(1);
    expect(result.reject.score).toBe(1);
    expect(result.score).toBe(1);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  test(
      'Scenario: accepting a tracked section-break removal does not leave a ghost section',
      () => {
        const original = docXml(
          `<w:p><w:pPr><w:sectPr><w:pgSz w:w="12000" w:h="16000"/></w:sectPr></w:pPr>` +
            `<w:r><w:t>Invented first section</w:t></w:r></w:p>` +
            `<w:p><w:r><w:t>Invented continuation</w:t></w:r></w:p>` +
            `<w:sectPr><w:pgSz w:w="12240" w:h="15840"/></w:sectPr>`,
        );
        const revised = docXml(
          `<w:p><w:r><w:t>Invented first section</w:t></w:r></w:p>` +
            `<w:p><w:r><w:t>Invented continuation</w:t></w:r></w:p>` +
            `<w:sectPr><w:pgSz w:w="12240" w:h="15840"/></w:sectPr>`,
        );
        const candidate = docXml(
          `<w:p><w:pPr><w:sectPr><w:sectPrChange w:id="1" w:author="Invented" ` +
            `w:date="2026-09-14T00:00:00Z"><w:sectPr><w:pgSz w:w="12000" ` +
            `w:h="16000"/></w:sectPr></w:sectPrChange></w:sectPr></w:pPr>` +
            `<w:r><w:t>Invented first section</w:t></w:r></w:p>` +
            `<w:p><w:r><w:t>Invented continuation</w:t></w:r></w:p>` +
            `<w:sectPr><w:pgSz w:w="12240" w:h="15840"/></w:sectPr>`,
        );

        const result = compareSourceProjectedFormattingFidelity(original, revised, candidate);

        expect(result.accept.score).toBe(1);
        expect(result.accept.sectionFormatting).toEqual({ compared: 1, divergent: 0, score: 1 });
        expect(result.reject.score).toBe(1);
        expect(result.reject.sectionFormatting).toEqual({ compared: 2, divergent: 0, score: 1 });
        expect(result.score).toBe(1);
      },
    );

  test('invented DOCX section-break removal clears the exact publication gate', async () => {
    const originalBody =
      `<w:p><w:pPr><w:sectPr><w:pgSz w:w="12000" w:h="16000"/></w:sectPr></w:pPr>` +
      `<w:r><w:t>Invented removable boundary</w:t></w:r></w:p>` +
      `<w:p><w:r><w:t>Invented following section</w:t></w:r></w:p>`;
    const revisedBody =
      `<w:p><w:r><w:t>Invented removable boundary</w:t></w:r></w:p>` +
      `<w:p><w:r><w:t>Invented following section</w:t></w:r></w:p>`;
    const [original, revised] = await Promise.all([
      buildDocxFromBodyXml(originalBody),
      buildDocxFromBodyXml(revisedBody),
    ]);

    const result = await compareDocumentsAtomizer(original, revised, {
      author: 'Invented Fixture',
      date: new Date('2026-09-14T00:00:00Z'),
    });
    const [originalXml, revisedXml, candidateXml] = await Promise.all([
      DocxArchive.load(original).then((archive) => archive.getDocumentXml()),
      DocxArchive.load(revised).then((archive) => archive.getDocumentXml()),
      DocxArchive.load(result.document).then((archive) => archive.getDocumentXml()),
    ]);

    const fidelity = compareSourceProjectedFormattingFidelity(originalXml, revisedXml, candidateXml);
    expect(result.engine).toBe('tagged-tree');
    expect(fidelity.accept.score).toBe(1);
    expect(fidelity.reject.score).toBe(1);
    // The fidelity gate alone does not see an empty ghost w:sectPr, so assert
    // the accepted structure directly: no paragraph-owned section break
    // survives, and the body-level final section properties do.
    const accepted = acceptAllChanges(candidateXml);
    expect(accepted).not.toMatch(/<w:pPr>(?:(?!<\/w:pPr>)[\s\S])*<w:sectPr/);
    expect(accepted).toMatch(/<\/w:p><w:sectPr\/><\/w:body>/);
  });

  test(
    'Scenario: pipeline inplace and rebuild candidates are measurable end-to-end',
    async () => {
      const original = await buildDocxFromBodyXml(
        `<w:p><w:pPr><w:jc w:val="center"/></w:pPr>` +
          `<w:r><w:rPr><w:b/></w:rPr><w:t>Heading stays put</w:t></w:r></w:p>` +
          `<w:p><w:r><w:t>The quick brown fox.</w:t></w:r></w:p>`,
      );
      const revised = await buildDocxFromBodyXml(
        `<w:p><w:pPr><w:jc w:val="center"/></w:pPr>` +
          `<w:r><w:rPr><w:b/></w:rPr><w:t>Heading stays put</w:t></w:r></w:p>` +
          `<w:p><w:r><w:t>The quick red fox.</w:t></w:r></w:p>`,
      );

      const options = { author: 'Fidelity Test', date: new Date('2026-06-01T00:00:00Z') };
      const inplace = await compareDocumentsAtomizer(original, revised, {
        ...options,
      });
      const rebuild = await compareDocumentsAtomizer(original, revised, {
        ...options,
      });
      const inplaceXml = await (await DocxArchive.load(inplace.document)).getDocumentXml();
      const rebuildXml = await (await DocxArchive.load(rebuild.document)).getDocumentXml();

      const result = compareProjectedFormattingFidelity(inplaceXml, rebuildXml);

      for (const report of [result.accept, result.reject]) {
        expect(report.score).toBeGreaterThanOrEqual(0);
        expect(report.score).toBeLessThanOrEqual(1);
        expect(report.runFormatting.compared).toBeGreaterThan(0);
        expect(report.paragraphFormatting.compared).toBeGreaterThan(0);
      }
      expect(result.score).toBe(Math.min(result.accept.score, result.reject.score));
    },
  );
});

/**
 * Section breaks compare the header/footer each section shows once
 * inheritance is resolved, not the literal reference elements: a section with
 * no reference of a type shows the one the previous section shows.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.5
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.2
 * @see https://github.com/UseJunior/safe-docx/issues/1203
 */
describe('Section header/footer references compare by what each section shows', () => {
    const R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const withR = (bodyXml: string): string =>
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="${R_NS}">` +
    `<w:body>${bodyXml}</w:body></w:document>`;
  const header = (id: string, role = 'default'): string => `<w:headerReference w:type="${role}" r:id="${id}"/>`;
  const footer = (id: string, role = 'default'): string => `<w:footerReference w:type="${role}" r:id="${id}"/>`;
  const PAGE = '<w:pgSz w:w="12240" w:h="15840"/>';
  const breakAfter = (text: string, references: string): string =>
    `<w:p><w:pPr><w:sectPr>${references}${PAGE}</w:sectPr></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
  const finalSection = (text: string, references: string): string =>
    `<w:p><w:r><w:t>${text}</w:t></w:r></w:p><w:sectPr>${references}${PAGE}</w:sectPr>`;
  const sectionDivergences = (expected: string, actual: string) =>
    compareFormattingFidelity(withR(expected), withR(actual)).divergences.filter((d) => d.scope === 'section');

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  test('an explicit reference naming the part the section inherits is not a divergence', () => {
    // The original's final section inherits the previous section's header and
    // footer; the other view names the same relationships explicitly, as Word
    // writes when it deletes a section break before a section with none (#1203).
    const expected = breakAfter('One', header('rIdA') + footer('rIdB')) + finalSection('Two', '');
    const actual = breakAfter('One', header('rIdA') + footer('rIdB')) + finalSection('Two', header('rIdA') + footer('rIdB'));

    const report = compareFormattingFidelity(withR(expected), withR(actual));

    expect(report.sectionFormatting).toEqual({ compared: 2, divergent: 0, score: 1 });
    expect(report.divergences).toEqual([]);
    expect(report.score).toBe(1);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  test('inheritance runs through sections with no references back to the last explicit one', () => {
    const expected =
      breakAfter('One', header('rIdA', 'first') + header('rIdB')) + breakAfter('Two', '') + finalSection('Three', '');
    const actual =
      breakAfter('One', header('rIdA', 'first') + header('rIdB')) + breakAfter('Two', '') +
      finalSection('Three', header('rIdB') + header('rIdA', 'first'));

    expect(sectionDivergences(expected, actual)).toEqual([]);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  test('an explicit reference to a different part than the inherited one is still a divergence', () => {
    const expected = breakAfter('One', header('rIdA') + footer('rIdB')) + finalSection('Two', '');
    const actual = breakAfter('One', header('rIdA') + footer('rIdB')) + finalSection('Two', header('rIdC') + footer('rIdB'));

    const divergences = sectionDivergences(expected, actual);

    expect(divergences).toEqual([
      expect.objectContaining({ sectionIndex: 1, property: 'w:headerReference', kind: 'added' }),
    ]);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  test('a reference where the expected view inherits nothing is a divergence', () => {
    // The first section with no header shows a blank one, so an explicit
    // header there changes what its pages show.
    const expected = breakAfter('One', '') + finalSection('Two', '');
    const actual = breakAfter('One', '') + finalSection('Two', header('rIdA'));

    expect(sectionDivergences(expected, actual)).toEqual([
      expect.objectContaining({ sectionIndex: 1, property: 'w:headerReference', kind: 'added' }),
    ]);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  test('a reference of a type the section does not display still has to match', () => {
    // No w:titlePg here, but a later section that turns it on would inherit
    // this first-page header, so the slot is compared all the same.
    const expected = breakAfter('One', header('rIdA')) + finalSection('Two', '');
    const actual = breakAfter('One', header('rIdA')) + finalSection('Two', header('rIdA') + header('rIdF', 'first'));

    expect(sectionDivergences(expected, actual)).toEqual([
      expect.objectContaining({ sectionIndex: 1, property: 'w:headerReference', kind: 'added' }),
    ]);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  test('dropping a reference a later section inherits is reported where it was dropped', () => {
    const expected = breakAfter('One', header('rIdA')) + breakAfter('Two', header('rIdB')) + finalSection('Three', '');
    const actual = breakAfter('One', header('rIdA')) + breakAfter('Two', '') + finalSection('Three', '');

    expect(sectionDivergences(expected, actual)).toEqual([
      expect.objectContaining({ sectionIndex: 1, property: 'w:headerReference', kind: 'removed' }),
    ]);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  test('references Word cannot place fall back to the literal comparison', () => {
    // A reference without w:type has no slot to inherit into or from.
    const expected = breakAfter('One', '<w:headerReference r:id="rIdA"/>') + finalSection('Two', '');
    const actual =
      breakAfter('One', '<w:headerReference r:id="rIdA"/>') + finalSection('Two', '<w:headerReference r:id="rIdA"/>');

    expect(sectionDivergences(expected, actual)).toEqual([
      expect.objectContaining({ sectionIndex: 1, property: 'w:headerReference', kind: 'added' }),
    ]);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  test('a section only one view has still diverges on its references', () => {
    const expected = breakAfter('One', header('rIdA')) + finalSection('Two', '');
    const actual = finalSection('One Two', header('rIdA'));

    const divergences = sectionDivergences(expected, actual);

    expect(divergences.length).toBeGreaterThan(0);
  });
});

describe('the formatting canonical form reads a copy like the element it was copied from (#1980)', () => {
  // Callers compare copies taken out of their part, which have lost the root's
  // declarations, against elements still in it: prefix lists count as written.
  // @conformance ECMA-376 edition 5, Part 1 § 17.3.1.26
  test('paragraph properties that list a root-bound namespace read the same attached and detached', () => {
    const document = parseXml(
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"' +
      ' xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml">' +
      '<w:body><w:p><w:pPr><w:jc w:val="center" mc:Ignorable="w14"/></w:pPr></w:p></w:body></w:document>');
    const properties = document.getElementsByTagName('w:pPr')[0]!;
    expect(canonicalizeParagraphPropertiesForIdentity(properties.cloneNode(true) as Element))
      .toBe(canonicalizeParagraphPropertiesForIdentity(properties));
  });
});

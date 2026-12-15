/**
 * Deletion-side mirror of the inserted-section footer work (#648): when the
 * revised document removes the section slot that selected a header/footer,
 * the story's content is a tracked deletion, not plain content that survives
 * accept-all.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.2
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
 * @see https://github.com/UseJunior/safe-docx/issues/754
 */

import { describe, expect } from 'vitest';
import { readFile } from 'node:fs/promises';
import { XMLSerializer } from '@xmldom/xmldom';
import {
  auditSectPr,
  DocxArchive,
  OOXML,
  parseXml,
} from '@usejunior/docx-core';
import { buildDocxFromBodyXml } from '../testing/ooxml-fixtures.js';
import {
  buildThreeSectionsFooterOnFirst,
  PAGE_NUMBER_FOOTER_XML,
  shownFooterSlots,
} from '../testing/footer-story-fixture.js';
import { testAllure, type AllureBddContext } from '../testing/allure-test.js';
import { extractRoundTripComparisonText } from '../fieldComparisonSemantics.js';
import { compareDocumentsAtomizer } from './pipeline.js';
import { compareDocuments } from '../index.js';
import {
  acceptAllChanges,
  rejectAllChanges,
} from './trackChangesAcceptorAst.js';
import { compareSourceProjectedFormattingFidelity } from './formattingFidelity.js';
import { acceptedStoryBindingsMatch, assertAncillaryTextBoxStoryProjection, deletedAncillaryStoryOutputPaths } from './textBoxRevisionSafety.js';

const R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const HEADER_RELATIONSHIP = `${R_NS}/header`;
const FOOTER_RELATIONSHIP = `${R_NS}/footer`;
const PACKAGE_REL_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const TEST_FEATURE = 'docx-comparison';
const COMPARE_OPTIONS = {
  author: 'Comparison',
  date: new Date('2026-09-23T00:00:00.000Z'),
};

const test = testAllure
  .epic('Document Comparison')
  .withLabels({
    feature: TEST_FEATURE,
    story: 'Removed Section Footer Stories',
    severity: 'critical',
  })
  .conformance(
    { spec: 'ECMA-376', edition: 5, part: 1, section: '17.10.2' },
    { spec: 'ECMA-376', edition: 5, part: 1, section: '17.13.5.14' },
    { spec: 'ECMA-376', edition: 5, part: 1, section: '17.13.5.15' },
  );

function paragraph(text: string): string {
  return `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
}

const FOOTER_TEXTS = [
  'First nested footer line',
  'Second nested footer line',
  'Fourth footer line',
  'Fifth footer line',
];

function footerWithTextBoxXml(): string {
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:ftr xmlns:w="${OOXML.W_NS}" xmlns:v="urn:schemas-microsoft-com:vml">` +
    `<w:p><w:r><w:pict><v:shape><v:textbox><w:txbxContent>` +
    paragraph(FOOTER_TEXTS[0]!) +
    paragraph(FOOTER_TEXTS[1]!) +
    `</w:txbxContent></v:textbox></v:shape></w:pict></w:r></w:p>` +
    `<w:p/><w:p/>` +
    paragraph(FOOTER_TEXTS[2]!) +
    paragraph(FOOTER_TEXTS[3]!) +
    `</w:ftr>`
  );
}

interface SelectedStoryFixture {
  bodyXml: string;
  /** Replaces the trailing `<w:sectPr/>` when given. */
  sectPrXml?: string;
  kind: 'header' | 'footer';
  target: string;
  storyXml: string;
}

async function packageWithSelectedStory(fixture: SelectedStoryFixture): Promise<Buffer> {
  const archive = await DocxArchive.load(await buildDocxFromBodyXml(
    fixture.bodyXml,
    [],
    { namespaces: { r: R_NS } },
  ));
  if (fixture.sectPrXml) {
    archive.setDocumentXml(
      (await archive.getDocumentXml()).replace('<w:sectPr/>', fixture.sectPrXml),
    );
  }
  archive.setFile(
    'word/_rels/document.xml.rels',
    `<Relationships xmlns="${PACKAGE_REL_NS}">` +
      `<Relationship Id="rIdStory" Type="${fixture.kind === 'header' ? HEADER_RELATIONSHIP : FOOTER_RELATIONSHIP}" Target="${fixture.target}"/>` +
      `</Relationships>`,
  );
  archive.setFile(`word/${fixture.target}`, fixture.storyXml);
  return archive.save();
}

function revisionIds(xml: string, localNames: readonly string[]): string[] {
  const document = parseXml(xml);
  return localNames.flatMap((localName) =>
    Array.from(document.getElementsByTagNameNS(OOXML.W_NS, localName)).map(
      (element) =>
        element.getAttributeNS(OOXML.W_NS, 'id') || element.getAttribute('w:id') || '',
    ),
  );
}

/** Header/footer references nested in a `w:sectPrChange` snapshot (CT_SectPrBase forbids them). */
function snapshotStoryReferences(documentXml: string): number {
  const document = parseXml(documentXml);
  return Array.from(document.getElementsByTagNameNS(OOXML.W_NS, 'sectPrChange')).reduce(
    (count, change) =>
      count +
      change.getElementsByTagNameNS(OOXML.W_NS, 'headerReference').length +
      change.getElementsByTagNameNS(OOXML.W_NS, 'footerReference').length,
    0,
  );
}

async function selectedTargets(archive: DocxArchive, documentXml: string): Promise<string[]> {
  const relationshipsXml = await archive.getFile('word/_rels/document.xml.rels');
  return auditSectPr(documentXml, relationshipsXml).bindings.map((binding) => binding.targetPath);
}

const deletedSectionParagraph =
  `<w:p><w:pPr><w:sectPr>` +
  `<w:footerReference w:type="default" r:id="rIdStory"/>` +
  `</w:sectPr></w:pPr><w:r><w:t>Deleted section</w:t></w:r></w:p>`;

const UNREP_05 =
  '[SDX-CMP-UNREP-05] Story slot dropped from a surviving section is tracked as deleted content';

/**
 * Text of each story a projection selects, as `<path>=<text>`. A slot the
 * revision dropped from a surviving section keeps a reference to a part whose
 * content is a tracked deletion (#1394), so Accept All selects it blank.
 */
async function selectedStoryTexts(
  archive: DocxArchive,
  documentXml: string,
  project: (xml: string) => string,
): Promise<string[]> {
  const texts: string[] = [];
  for (const path of await selectedTargets(archive, project(documentXml))) {
    const xml = await archive.getFile(path);
    texts.push(`${path}=${xml === null ? '<missing>' : extractRoundTripComparisonText(project(xml)).trim()}`);
  }
  return texts;
}

describe('relationship-selected story removed with its section (#754)', () => {

  test('allows only listed footer cell formatting at the reported original location', async () => {
    const footer = (fill: string, span = 1) => packageWithSelectedStory({
      bodyXml: paragraph('Stable body'),
      sectPrXml: '<w:sectPr><w:footerReference w:type="default" r:id="rIdStory"/></w:sectPr>',
      kind: 'footer',
      target: 'footer1.xml',
      storyXml: `<w:ftr xmlns:w="${OOXML.W_NS}"><w:tbl><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid>` +
        `<w:tr><w:tc><w:tcPr><w:gridSpan w:val="${span}"/><w:shd w:fill="${fill}"/></w:tcPr>` +
        '<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:b/></w:rPr><w:t>Footer</w:t></w:r></w:p>' +
        '</w:tc></w:tr><w:tr><w:tc>' + paragraph('Different cell') + '</w:tc></w:tr></w:tbl></w:ftr>',
    });
    const original = await footer('FF0000');
    const output = await footer('EEEEEE');
    const check = (candidate: Buffer, properties: string[], paragraphIndex = 0) =>
      assertAncillaryTextBoxStoryProjection(original, candidate, candidate, {
        comparedPartPaths: new Set(['word/footer1.xml']),
        changes: [{ scope: 'formatting', kind: 'changed', sectionIndex: 0, formatting: {
          partPath: 'word/footer1.xml', projection: 'reject', properties, paragraphIndex,
        } }],
      });
    await expect(check(output, ['w:shd'])).resolves.toBeUndefined();
    await expect(check(output, ['alignment', 'bold'])).rejects.toThrow();
    await expect(check(output, ['w:shd'], 1)).rejects.toThrow();
    await expect(check(await footer('EEEEEE', 2), ['w:shd', 'w:gridSpan'])).rejects.toThrow();
  });

  test('locates nested formatting warnings inside the original footer text box', async () => {
    const fixture = (text: string, target: string) => packageWithSelectedStory({
      bodyXml: paragraph('Stable body'),
      sectPrXml: '<w:sectPr><w:footerReference w:type="default" r:id="rIdStory"/></w:sectPr>',
      kind: 'footer',
      target,
      storyXml: footerWithTextBoxXml().replace(FOOTER_TEXTS[0]!, text)
        .replace('<w:p><w:r><w:t>', '<w:p><w:pPr><w:jc w:val="left"/></w:pPr><w:r><w:t>'),
    });
    const result = await compareDocumentsAtomizer(await fixture('Old', 'footer1.xml'), await fixture('New', 'footer2.xml'), {
      ...COMPARE_OPTIONS,
      taggedTreeFormattingFidelityEvaluator: (original, revised, candidate) =>
        compareSourceProjectedFormattingFidelity(
          original.replace('w:val="left"', 'w:val="center"'), revised, candidate),
    });
    expect(result.unrepresentedChanges?.filter((change) => change.scope === 'formatting')).toMatchObject([{
      formatting: { partPath: 'word/footer1.xml', outputPartPath: 'word/footer2.xml', textBoxIndex: 0, paragraphIndex: 0, properties: ['alignment'] },
    }]);
  });

  test('proves the accepted footer role, text and formatting across different bindings', async () => {
    const fixture = (target: string, role: string, content: string) => packageWithSelectedStory({
      bodyXml: paragraph('Stable body'),
      sectPrXml: `<w:sectPr><w:footerReference w:type="${role}" r:id="rIdStory"/></w:sectPr>`,
      kind: 'footer',
      target,
      storyXml: content.startsWith('<?xml') ? content : `<w:ftr xmlns:w="${OOXML.W_NS}">${content}</w:ftr>`,
    });
    const text = paragraph('Footer');
    const expected = await fixture('footer1.xml', 'default', text);
    const matches = async (role: string, content: string) =>
      acceptedStoryBindingsMatch(expected, await fixture('footer2.xml', role, content));
    expect(await matches('default', text)).toBe(true);
    expect(await matches('first', text)).toBe(false);
    expect(await matches('default', paragraph('Other'))).toBe(false);
    expect(await matches('default', text.replace('<w:r>', '<w:r><w:rPr><w:b/></w:rPr>'))).toBe(false);
    const nested = (alignment: string) => fixture('footer1.xml', 'default',
      footerWithTextBoxXml().replace('<w:p><w:r><w:t>', `<w:p><w:pPr><w:jc w:val="${alignment}"/></w:pPr><w:r><w:t>`));
    expect(await acceptedStoryBindingsMatch(await nested('left'), await nested('center'))).toBe(false);
    const blank = (spacing: number) => fixture('footer1.xml', 'default',
      `<w:p><w:pPr><w:spacing w:after="${spacing}"/></w:pPr></w:p>`);
    expect(await acceptedStoryBindingsMatch(await blank(120), await blank(240))).toBe(false);
    const spaced = '<w:p><w:pPr><w:spacing w:after="120"/></w:pPr></w:p>';
    expect(await acceptedStoryBindingsMatch(
      await fixture('footer1.xml', 'default', spaced + '<w:p/>'),
      await fixture('footer1.xml', 'default', '<w:p/>' + spaced),
    )).toBe(false);
    const linked = async (url?: string, second = false, withId = false) => {
      const id = withId ? ' xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml" w14:paraId="00000001"' : '';
      const hyperlink = `<w:hyperlink xmlns:r="${R_NS}" r:id="link"><w:r><w:t>${second ? 'Beta' : 'Alpha'}</w:t></w:r></w:hyperlink>`;
      const file = await DocxArchive.load(await fixture('footer1.xml', 'default',
        `<w:p${id}>${second ? '<w:r><w:t>Alpha</w:t></w:r>' + hyperlink : hyperlink + '<w:r><w:t>Beta</w:t></w:r>'}</w:p>`));
      if (url) file.setFile('word/_rels/footer1.xml.rels', `<Relationships xmlns="${PACKAGE_REL_NS}">` +
        `<Relationship Id="link" Type="${R_NS}/hyperlink" TargetMode="External" Target="${url}"/></Relationships>`);
      return file.save();
    };
    const source = await linked('https://example.org/a');
    expect(await acceptedStoryBindingsMatch(source, source)).toBe(true);
    expect(await acceptedStoryBindingsMatch(await linked('https://example.org/a', false, true), source)).toBe(true);
    expect(await acceptedStoryBindingsMatch(source, await linked('https://example.org/a', true))).toBe(false);
    expect(await acceptedStoryBindingsMatch(source, await linked('https://example.org/b'))).toBe(false);
    expect(await acceptedStoryBindingsMatch(source, await linked())).toBe(false);
  });

  test.openspec('[SDX-CMP-UNREP-04] Story selected only by a removed section slot is a tracked deletion')(
    'tracks every paragraph of a footer whose selecting section was deleted',
    async ({ given, when, then }: AllureBddContext) => {
      const original = await given('a two-section original whose second section selects a footer', () =>
        packageWithSelectedStory({
          bodyXml: paragraph('Stable body') + deletedSectionParagraph,
          kind: 'footer',
          target: 'footer1.xml',
          storyXml: footerWithTextBoxXml(),
        }),
      );
      const revised = await given('a revision that removed that section', () =>
        buildDocxFromBodyXml(paragraph('Stable body'), [], { namespaces: { r: R_NS } }),
      );

      const result = await when('the pair is compared in place', () =>
        compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS),
      );
      const archive = await DocxArchive.load(result.document);
      const outputFooter = await archive.getFile('word/footer1.xml');
      const outputDocument = await archive.getDocumentXml();
      if (outputFooter === null) throw new Error('compared package lost word/footer1.xml');

      await then('every footer paragraph carries a tracked paragraph-mark deletion and w:delText runs', () => {
        const footer = parseXml(outputFooter);
        const paragraphs = Array.from(footer.getElementsByTagNameNS(OOXML.W_NS, 'p'));
        expect(paragraphs).toHaveLength(7);
        for (const item of paragraphs) {
          const markers = Array.from(item.getElementsByTagNameNS(OOXML.W_NS, 'rPr')).filter(
            (rPr) => rPr.parentNode && (rPr.parentNode as Element).localName === 'pPr' &&
              rPr.getElementsByTagNameNS(OOXML.W_NS, 'del').length === 1,
          );
          expect(markers.length, 'paragraph-mark w:del').toBeGreaterThanOrEqual(1);
        }
        expect(footer.getElementsByTagNameNS(OOXML.W_NS, 't')).toHaveLength(0);
        expect(footer.getElementsByTagNameNS(OOXML.W_NS, 'delText')).toHaveLength(4);
        expect(result.stats.deletions).toBeGreaterThanOrEqual(5);
      });

      await then('the VML carrier run is a tracked deletion, so Accept All removes the emptied shape', () => {
        // Accept All carries the removed section's reference onto the final
        // section (#1144), so an untracked carrier would still draw the
        // emptied shape's outline there (#1394).
        const footer = parseXml(outputFooter);
        const pict = footer.getElementsByTagNameNS(OOXML.W_NS, 'pict').item(0);
        expect(pict).not.toBeNull();
        expect((pict!.parentNode!.parentNode as Element).localName).toBe('del');
        expect(acceptAllChanges(outputFooter)).not.toContain('<w:pict');
        expect(rejectAllChanges(outputFooter)).toContain('<w:pict');
      });

      await then('revision identifiers stay unique across the package', () => {
        const footerIds = revisionIds(outputFooter, ['ins', 'del']);
        const bodyIds = revisionIds(outputDocument, ['ins', 'del']);
        expect(footerIds).not.toContain('');
        expect(new Set([...footerIds, ...bodyIds]).size).toBe(footerIds.length + bodyIds.length);
      });

      await then('accept-all yields the revised package and reject-all the original', async () => {
        const acceptedDocument = acceptAllChanges(outputDocument);
        const rejectedDocument = rejectAllChanges(outputDocument);
        expect(extractRoundTripComparisonText(acceptedDocument)).toBe(
          extractRoundTripComparisonText(await (await DocxArchive.load(revised)).getDocumentXml()),
        );
        expect(extractRoundTripComparisonText(rejectedDocument)).toBe(
          extractRoundTripComparisonText(await (await DocxArchive.load(original)).getDocumentXml()),
        );
        // Accept All removes the boundary; as in Word, its footer reference
        // moves to the linked final section (#1144), whose footer content is
        // accepted away, so the accepted package shows no footer text.
        expect(await selectedTargets(archive, acceptedDocument)).toEqual(['word/footer1.xml']);
        expect(await selectedTargets(archive, rejectedDocument)).toEqual(['word/footer1.xml']);
        expect(extractRoundTripComparisonText(acceptAllChanges(outputFooter)).trim()).toBe('');
        const rejectedFooter = extractRoundTripComparisonText(rejectAllChanges(outputFooter));
        for (const text of FOOTER_TEXTS) expect(rejectedFooter).toContain(text);
      });

      await then('neither the footer nor the section removal is reported as unrepresented', () => {
        // The removed break rides on a tracked paragraph-mark deletion that
        // carries its full w:sectPr: Reject All restores the section and
        // Accept All removes it, so the removal is represented (#1181).
        expect(result.unrepresentedChanges).toBeUndefined();
      });
    },
  );

  test.openspec(UNREP_05)(
    'tracks a first-page header dropped from a surviving section as deleted content',
    async () => {
      const storyXml =
        `<?xml version="1.0"?><w:hdr xmlns:w="${OOXML.W_NS}">` +
        paragraph('Cover page header') + `</w:hdr>`;
      const original = await packageWithSelectedStory({
        bodyXml: paragraph('Body'),
        sectPrXml: `<w:sectPr><w:headerReference w:type="first" r:id="rIdStory"/><w:titlePg/></w:sectPr>`,
        kind: 'header',
        target: 'header1.xml',
        storyXml,
      });
      // Only the header selection changes; w:titlePg stays so no section
      // property difference is reported alongside it.
      const revisedArchive = await DocxArchive.load(
        await buildDocxFromBodyXml(paragraph('Body, revised'), [], { namespaces: { r: R_NS } }),
      );
      revisedArchive.setDocumentXml(
        (await revisedArchive.getDocumentXml()).replace('<w:sectPr/>', '<w:sectPr><w:titlePg/></w:sectPr>'),
      );
      const revised = await revisedArchive.save();

      const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);
      const archive = await DocxArchive.load(result.document);
      const documentXml = await archive.getDocumentXml();

      // CT_SectPrBase cannot carry the dropped reference (#944). The section
      // keeps selecting a first-page header whose content is a tracked
      // deletion, so Accept All shows a blank first-page header, as the
      // revised section does, and Reject All the original one (#1394).
      expect(snapshotStoryReferences(documentXml)).toBe(0);
      const [accepted] = await selectedStoryTexts(archive, documentXml, acceptAllChanges);
      const [rejected] = await selectedStoryTexts(archive, documentXml, rejectAllChanges);
      expect(accepted).toMatch(/^word\/header\d+\.xml=$/u);
      expect(rejected).toBe(`${accepted}Cover page header`);
      expect(result.unrepresentedChanges).toBeUndefined();
    },
  );

  test.openspec(UNREP_05)(
    'tracks a VML text-box footer dropped from a surviving section as deleted content',
    async () => {
      // The text-box lifecycle guard and the slot normalization share the
      // footer: this input must neither throw UnsupportedTextBoxRevisionError
      // nor emit an invalid snapshot.
      const original = await packageWithSelectedStory({
        bodyXml: paragraph('Body'),
        sectPrXml: `<w:sectPr><w:footerReference w:type="default" r:id="rIdStory"/></w:sectPr>`,
        kind: 'footer',
        target: 'footer1.xml',
        storyXml: footerWithTextBoxXml(),
      });
      const revised = await buildDocxFromBodyXml(paragraph('Body, revised'), [], { namespaces: { r: R_NS } });

      const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);
      const archive = await DocxArchive.load(result.document);
      const documentXml = await archive.getDocumentXml();

      expect(snapshotStoryReferences(documentXml)).toBe(0);
      const [accepted] = await selectedStoryTexts(archive, documentXml, acceptAllChanges);
      const [rejected] = await selectedStoryTexts(archive, documentXml, rejectAllChanges);
      expect(accepted).toMatch(/^word\/footer\d+\.xml=$/u);
      for (const text of FOOTER_TEXTS) expect(rejected).toContain(text);
      expect(result.unrepresentedChanges).toBeUndefined();
    },
  );

  test.openspec('[SDX-CMP-UNREP-04] Story selected only by a removed section slot is a tracked deletion')(
    'counts table-cell paragraphs of a removed footer as deletions',
    async () => {
      const tableFooter =
        `<?xml version="1.0"?><w:ftr xmlns:w="${OOXML.W_NS}"><w:tbl><w:tr>` +
        `<w:tc>${paragraph('Left cell')}</w:tc><w:tc>${paragraph('Right cell')}</w:tc>` +
        `</w:tr></w:tbl></w:ftr>`;
      // The selecting section is removed: a surviving section's dropped slot
      // cannot be represented (#944, SDX-CMP-UNREP-05).
      const original = await packageWithSelectedStory({
        bodyXml: paragraph('Body') + deletedSectionParagraph,
        kind: 'footer',
        target: 'footer1.xml',
        storyXml: tableFooter,
      });
      const revised = await buildDocxFromBodyXml(paragraph('Body'), [], { namespaces: { r: R_NS } });

      const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);
      const archive = await DocxArchive.load(result.document);
      const footer = await archive.getFile('word/footer1.xml');
      if (footer === null) throw new Error('compared package lost word/footer1.xml');

      expect(footer).toContain('<w:delText>Left cell</w:delText>');
      expect(footer).toContain('<w:delText>Right cell</w:delText>');
      expect(extractRoundTripComparisonText(acceptAllChanges(footer)).trim()).toBe('');
      // Both cell paragraphs are represented ranges, so the caller's stats
      // must not read as an empty comparison.
      expect(result.stats.deletions).toBeGreaterThanOrEqual(2);
      expect(result.stats.deletedRanges).toBeGreaterThanOrEqual(2);
      // The removed break is a tracked paragraph-mark deletion (#1181).
      expect(result.unrepresentedChanges).toBeUndefined();
    },
  );

  test.openspec('[SDX-CMP-UNREP-04] Story selected only by a removed section slot is a tracked deletion')(
    'tracks the footer of a deleted middle section and reports none of the index-shifted slots',
    async () => {
      // Sections A/B/C each select their own footer; the revision removes B.
      // The planner identifies B's footer by pairing, not position, so the
      // redline deletes it and leaves A and C untouched.
      // detectUnrepresentedChanges pairs sections by index, so it sees C
      // shifted into B's position. Reject All of the redline shows A, B, C
      // and Accept All shows A, C, each section with its own footer, so those
      // index-shifted entries are represented and dropped (#1427).
      const sectionParagraph = (id: string, text: string): string =>
        `<w:p><w:pPr><w:sectPr><w:footerReference w:type="default" r:id="${id}"/></w:sectPr></w:pPr>` +
        `<w:r><w:t>${text}</w:t></w:r></w:p>`;
      const footerXml = (text: string): string =>
        `<?xml version="1.0"?><w:ftr xmlns:w="${OOXML.W_NS}">${paragraph(text)}</w:ftr>`;
      const build = async (ids: string[]): Promise<Buffer> => {
        const archive = await DocxArchive.load(await buildDocxFromBodyXml(
          ids.map((id) => sectionParagraph(id, `Section ${id}`)).join(''),
          [],
          { namespaces: { r: R_NS } },
        ));
        archive.setFile(
          'word/_rels/document.xml.rels',
          `<Relationships xmlns="${PACKAGE_REL_NS}">` +
            ids.map((id) => `<Relationship Id="${id}" Type="${FOOTER_RELATIONSHIP}" Target="footer-${id}.xml"/>`).join('') +
            `</Relationships>`,
        );
        for (const id of ids) archive.setFile(`word/footer-${id}.xml`, footerXml(`Footer ${id}`));
        return archive.save();
      };
      const original = await build(['A', 'B', 'C']);
      const revised = await build(['A', 'C']);

      const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);
      const archive = await DocxArchive.load(result.document);
      const footerB = await archive.getFile('word/footer-B.xml');
      if (footerB === null) throw new Error('compared package lost word/footer-B.xml');
      expect(footerB).toContain('<w:delText>Footer B</w:delText>');
      expect(extractRoundTripComparisonText(acceptAllChanges(footerB)).trim()).toBe('');
      for (const kept of ['A', 'C']) {
        const footer = await archive.getFile(`word/footer-${kept}.xml`);
        expect(footer).toContain(`<w:t>Footer ${kept}</w:t>`);
        expect(footer).not.toContain('<w:del');
      }
      const documentXml = await archive.getDocumentXml();
      expect(await selectedTargets(archive, acceptAllChanges(documentXml)))
        .toEqual(['word/footer-A.xml', 'word/footer-C.xml']);
      expect(await selectedTargets(archive, rejectAllChanges(documentXml)))
        .toEqual(['word/footer-A.xml', 'word/footer-B.xml', 'word/footer-C.xml']);
      expect(result.unrepresentedChanges).toBeUndefined();
    },
  );

  test.openspec('[SDX-CMP-UNREP-04] Story selected only by a removed section slot is a tracked deletion')(
    'redlines a footer whose slot the revision rebinds to a different part as one story, not a one-sided deletion',
    async () => {
      // The section survives and still shows a default footer, but through a
      // different part. The slot was rebound, not removed, so the old footer
      // is not a tracked deletion with no matching insertion. Since #1390 the
      // effective slot, not the part name, is the story's identity: the new
      // part receives the redline of the old footer's text, so Accept All
      // shows the new footer and Reject All the old one. (Before #1390 the
      // page-width change kept the pair in unrepresentedChanges.)
      const withFooter = async (
        pageWidth: number,
        target: string,
        paragraphs: string[],
      ): Promise<Buffer> => packageWithSelectedStory({
        bodyXml: paragraph('Body'),
        sectPrXml:
          `<w:sectPr><w:footerReference w:type="default" r:id="rIdStory"/>` +
          `<w:pgSz w:w="${pageWidth}" w:h="15840"/></w:sectPr>`,
        kind: 'footer',
        target,
        storyXml:
          `<?xml version="1.0"?><w:ftr xmlns:w="${OOXML.W_NS}">` +
          paragraphs.map(paragraph).join('') +
          `</w:ftr>`,
      });
      const original = await withFooter(12240, 'footer1.xml', ['Old footer']);
      const revised = await withFooter(15840, 'footer2.xml', ['New line one', 'New line two']);

      const result = await compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS);
      const archive = await DocxArchive.load(result.document);
      expect(archive.listFiles().filter((name) => /^word\/footer/u.test(name))).toEqual(['word/footer2.xml']);
      const footer = (await archive.getFile('word/footer2.xml'))!;
      const footerDocument = parseXml(footer);
      expect(footerDocument.getElementsByTagNameNS(OOXML.W_NS, 'del').length).toBeGreaterThan(0);
      expect(footerDocument.getElementsByTagNameNS(OOXML.W_NS, 'ins').length).toBeGreaterThan(0);
      expect(extractRoundTripComparisonText(acceptAllChanges(footer))).toBe('New line one\nNew line two');
      expect(extractRoundTripComparisonText(rejectAllChanges(footer))).toBe('Old footer');
      expect(result.unrepresentedChanges ?? []).not.toEqual(expect.arrayContaining([
        expect.objectContaining({ scope: 'footer' }),
      ]));
    },
  );

  test.openspec('[SDX-CMP-UNREP-04] Story selected only by a removed section slot is a tracked deletion')(
    'leaves a story unrepresented when accept-all would still select it',
    async () => {
      // A package with no revisions selects the footer on both projections, so
      // a tracked deletion could not project to the revised state.
      const unchanged = await packageWithSelectedStory({
        bodyXml: paragraph('Body'),
        sectPrXml: `<w:sectPr><w:footerReference w:type="default" r:id="rIdStory"/></w:sectPr>`,
        kind: 'footer',
        target: 'footer1.xml',
        storyXml: `<?xml version="1.0"?><w:ftr xmlns:w="${OOXML.W_NS}">${paragraph('Kept')}</w:ftr>`,
      });
      const story = {
        index: 0,
        visualIndex: 0,
        partPath: 'word/footer1.xml',
        container: 'ancillaryPart' as const,
        ancillaryMode: 'deleted' as const,
        selectedSlots: [{ sectionOrdinal: 0, kind: 'footer' as const, role: 'default' as const }],
        original: unchanged,
        revised: unchanged,
      };
      expect((await deletedAncillaryStoryOutputPaths(unchanged, [story])).size).toBe(0);
    },
  );

  test.openspec(UNREP_05)(
    'tracks the CC BY footer dropped from the real OpenAgreements Mutual NDA as deleted content',
    async () => {
      const original = await readFile(new URL(
        '../../../../tests/test_documents/open-agreements/mutual-nda.docx',
        import.meta.url,
      ));
      const revisedArchive = await DocxArchive.load(original);
      const document = parseXml(await revisedArchive.getDocumentXml());
      const footerReference = document
        .getElementsByTagNameNS(OOXML.W_NS, 'footerReference')
        .item(0);
      if (!footerReference) throw new Error('Real fixture has no footerReference');
      footerReference.parentNode!.removeChild(footerReference);
      const bodyText = Array.from(document.getElementsByTagNameNS(OOXML.W_NS, 't'))
        .find((element) => element.textContent === 'Mutual Non-Disclosure Agreement');
      if (!bodyText) throw new Error('Real fixture body text changed unexpectedly');
      bodyText.textContent = 'Mutual Confidentiality Agreement';
      revisedArchive.setDocumentXml(new XMLSerializer().serializeToString(document));

      const originalFooter = extractRoundTripComparisonText(
        (await (await DocxArchive.load(original)).getFile('word/footer1.xml'))!,
      ).trim();
      const result = await compareDocuments(original, await revisedArchive.save(), { ...COMPARE_OPTIONS, revisionFidelity: true });
      const archive = await DocxArchive.load(result.document);
      const documentXml = await archive.getDocumentXml();
      expect(snapshotStoryReferences(documentXml)).toBe(0);
      const accepted = await selectedStoryTexts(archive, documentXml, acceptAllChanges);
      const rejected = await selectedStoryTexts(archive, documentXml, rejectAllChanges);
      // The header is unchanged; the footer slot shows a blank story after
      // Accept All and the CC BY footer after Reject All (#1394).
      expect(accepted).toContainEqual(expect.stringMatching(/^word\/header1\.xml=/u));
      const acceptedFooter = accepted.find((entry) => /^word\/footer/u.test(entry));
      expect(acceptedFooter).toMatch(/^word\/footer\d+\.xml=$/u);
      expect(rejected).toContain(`${acceptedFooter}${originalFooter}`);
      expect(originalFooter).not.toBe('');
      expect(result.unrepresentedChanges).toBeUndefined();
    },
    30_000,
  );

  test.openspec('[SDX-CMP-UNREP-04] Story selected only by a removed section slot is a tracked deletion')(
    'tracks a simple-field page-number footer removed with its sections so Accept All leaves no live field',
    async ({ given, when, then }: AllureBddContext) => {
      // A reader evaluates a simple field whether or not it caches a result,
      // so the field itself must be tracked, not only the runs inside it (#1663).
      const original = await given('three sections, the first selecting a page-number footer the others inherit', () =>
        buildThreeSectionsFooterOnFirst(PAGE_NUMBER_FOOTER_XML));
      const revised = await given('the section breaks and the footer removed', () => buildThreeSectionsFooterOnFirst(null));
      const result = await when('the pair is compared', () => compareDocumentsAtomizer(original, revised, COMPARE_OPTIONS));
      await then('Accept All shows the revised blank footer, with no field left live', async () => {
        expect(await shownFooterSlots(result.document, acceptAllChanges)).toEqual(
          await shownFooterSlots(revised, acceptAllChanges));
        expect((await shownFooterSlots(result.document, acceptAllChanges)).join('')).not.toContain('PAGE');
      });
      await then('Reject All restores the footer, both fields included, on every section', async () => {
        const rejected = await shownFooterSlots(result.document, rejectAllChanges);
        expect(rejected).toEqual(await shownFooterSlots(original, rejectAllChanges));
        expect(rejected.every((slot) => slot.includes('fields=[PAGE,NUMPAGES]'))).toBe(true);
      });
    },
  );
});

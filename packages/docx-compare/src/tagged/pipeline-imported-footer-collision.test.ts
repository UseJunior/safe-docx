/**
 * A footer the original binds through a relationship id the revised lacks is
 * imported into the redline. When the revised already holds different content
 * under the same part name, the import copies the original's footer aside
 * (`word/footer1_merged1.xml`). Neither input holds that name, so the
 * ancillary field check must follow the import to the part the footer was
 * copied from instead of refusing with `FIELD_RANGE_MISSING`.
 *
 * This is the shape two renderers produce for one agreement: the same footer
 * part names, different relationship ids, different footer text.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.2
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.5.44
 * @see https://github.com/UseJunior/safe-docx/issues/1797
 */

import { describe, expect, vi, test } from 'vitest';
import { DocxArchive } from '@usejunior/docx-core';
import { COMPLETE_PAGE_FIELD, buildDocxFromBodyXml, resultText } from '../testing/ooxml-fixtures.js';
import { compareDocuments } from '../index.js';
import { acceptAllChanges, rejectAllChanges } from './trackChangesAcceptorAst.js';
import { shownFooterSlots } from '../testing/footer-story-fixture.js';

const R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const PACKAGE_REL_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const FOOTER_CT = 'application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml';
const COMPARE_OPTIONS = {
  author: 'Comparison',
  date: new Date('2026-12-10T00:00:00.000Z'),
  errorDetail: 'full' as const,
};


function paragraph(text: string, sectPr = ''): string {
  return `<w:p>${sectPr ? `<w:pPr>${sectPr}</w:pPr>` : ''}<w:r><w:t>${text}</w:t></w:r></w:p>`;
}

function footerXml(content: string): string {
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:ftr xmlns:w="${W_NS}"><w:p>${content}</w:p></w:ftr>`;
}

function reference(relationshipId: string): string {
  return `<w:footerReference w:type="default" r:id="${relationshipId}"/>`;
}

/**
 * A package whose body section selects `word/footer1.xml` through
 * `relationshipId`. With `exhibit`, the body section ends in a paragraph mark
 * and an exhibit section follows that selects a blank `word/footer2.xml`
 * through `exhibit.relationshipId`, as a renderer writes an unnumbered
 * trailing section.
 */
async function buildPackage(options: {
  relationshipId: string;
  footer: string;
  exhibit?: { relationshipId: string };
}): Promise<Buffer> {
  const body = options.exhibit
    ? paragraph('The Seller sells the Widget to the Buyer.') +
      paragraph('The Buyer pays the Price.', `<w:sectPr>${reference(options.relationshipId)}</w:sectPr>`) +
      paragraph('EXHIBIT A')
    : paragraph('The Seller sells the Widget to the Buyer.') +
      paragraph('The Buyer pays the Price.');
  const archive = await DocxArchive.load(
    await buildDocxFromBodyXml(body, [], { namespaces: { r: R_NS } }),
  );
  const finalReference = reference(options.exhibit?.relationshipId ?? options.relationshipId);
  archive.setDocumentXml((await archive.getDocumentXml()).replace(
    '<w:sectPr/></w:body>',
    `<w:sectPr>${finalReference}</w:sectPr></w:body>`,
  ));
  const parts = [['footer1.xml', options.relationshipId, options.footer]];
  if (options.exhibit) parts.push(['footer2.xml', options.exhibit.relationshipId, footerXml('')]);
  archive.setFile(
    'word/_rels/document.xml.rels',
    `<Relationships xmlns="${PACKAGE_REL_NS}">` +
      parts.map(([name, id]) => `<Relationship Id="${id}" Type="${R_NS}/footer" Target="${name}"/>`).join('') +
      `</Relationships>`,
  );
  for (const [name, , xml] of parts) archive.setFile(`word/${name}`, xml!);
  archive.setFile(
    '[Content_Types].xml',
    (await archive.getFile('[Content_Types].xml'))!.replace(
      '</Types>',
      parts.map(([name]) => `<Override PartName="/word/${name}" ContentType="${FOOTER_CT}"/>`).join('') +
        '</Types>',
    ),
  );
  return archive.save();
}

/** The two-renderer pair: the original's footer is copied aside on import. */
async function collidingPair(): Promise<{ original: Buffer; revised: Buffer }> {
  return {
    original: await buildPackage({
      relationshipId: 'rIdFooterA',
      footer: footerXml(resultText('- ') + COMPLETE_PAGE_FIELD),
      exhibit: { relationshipId: 'rIdFooterB' },
    }),
    revised: await buildPackage({
      relationshipId: 'rId2',
      footer: footerXml(COMPLETE_PAGE_FIELD),
    }),
  };
}

describe('imported footer under a collision name', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  // @conformance ECMA-376 edition 5, Part 1 § 17.16.5.44
  test(
    'publishes when the original footer is copied aside, keeping both PAGE fields',
    async () => {
      let original!: Buffer;
      let revised!: Buffer;
      let result!: Awaited<ReturnType<typeof compareDocuments>>;

      ({ original, revised } = await collidingPair());

      result = await compareDocuments(original, revised, COMPARE_OPTIONS);

      expect(result.ancillaryFieldEvidence?.stories).toEqual(expect.arrayContaining([
        expect.objectContaining({
          normalizedPartPath: 'word/footer1_merged1.xml',
          provenance: 'imported',
          sourceSide: 'original',
        }),
      ]));

      {
        const redline = Buffer.from(result.document);
        const rejected = await shownFooterSlots(redline, rejectAllChanges);
        const accepted = await shownFooterSlots(redline, acceptAllChanges);
        expect(rejected[0]).toBe('0:default="- 1" fields=[PAGE]');
        expect(accepted).toEqual(['0:default="1" fields=[PAGE]']);
      }
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.2
  // @conformance ECMA-376 edition 5, Part 1 § 17.16.5.44
  test(
    'still refuses when the copied-aside footer loses its PAGE field during assembly',
    async () => {
      let pair!: { original: Buffer; revised: Buffer };
      let outcome!: Promise<unknown>;

      {
        pair = await collidingPair();
        const setFile = DocxArchive.prototype.setFile;
        vi.spyOn(DocxArchive.prototype, 'setFile').mockImplementation(function (
          this: DocxArchive,
          path: string,
          content: string | Uint8Array,
          options?: { date?: Date },
        ) {
          if (path !== 'word/footer1_merged1.xml') return setFile.call(this, path, content, options);
          const xml = typeof content === 'string' ? content : Buffer.from(content).toString('utf8');
          return setFile.call(this, path, xml.replace(COMPLETE_PAGE_FIELD, resultText('1')), options);
        });
      }

      outcome = compareDocuments(pair.original, pair.revised, COMPARE_OPTIONS);
      outcome.catch(() => undefined);

      {
        try {
          await expect(outcome).rejects.toMatchObject({
            code: 'ANCILLARY_STORY_UNSAFE',
            issues: [expect.objectContaining({
              code: 'FIELD_RANGE_MISSING',
              locator: expect.objectContaining({
                locatorType: 'field_range',
                normalizedPartPath: 'word/footer1_merged1.xml',
                instructionKind: 'PAGE',
              }),
            })],
          });
        } finally {
          vi.restoreAllMocks();
        }
      }
    },
  );
});

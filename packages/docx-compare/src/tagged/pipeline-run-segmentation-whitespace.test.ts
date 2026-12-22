/**
 * Identical text split into different runs must not produce revisions, and a
 * whitespace-only run must not carry a format revision unless its own
 * formatting differs between the inputs.
 *
 * Related spec section: ECMA-376 edition 5, Part 1 § 17.3.2.1
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
 * @see https://github.com/UseJunior/safe-docx/issues/743
 */

import { DocxArchive, parseXml } from '@usejunior/docx-core';
import { describe, expect, test } from 'vitest';
import { buildDocxFromBodyXml, completeField } from '../testing/ooxml-fixtures.js';
import { storyReading } from '../testing/wordSaveMarkerOracle.js';
import { compareDocumentsAtomizer } from './pipeline.js';
import {
  acceptAllChanges,
  extractTextWithParagraphs,
  rejectAllChanges,
} from './trackChangesAcceptorAst.js';


const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

function run(text: string, properties = '', preserve = /^\s|\s$/u.test(text)): string {
  const space = preserve ? ' xml:space="preserve"' : '';
  const rPr = properties ? `<w:rPr>${properties}</w:rPr>` : '';
  return `<w:r>${rPr}<w:t${space}>${text}</w:t></w:r>`;
}

function paragraph(...runs: string[]): string {
  return `<w:p>${runs.join('')}</w:p>`;
}

function bodyText(bodyXml: string): string {
  return parseXml(`<w:root xmlns:w="${W_NS}">${bodyXml}</w:root>`).documentElement.textContent ?? '';
}

interface Compared {
  xml: string;
  stats: { insertions: number; deletions: number; formatChanges: number };
}

async function compare(originalBody: string, revisedBody: string): Promise<Compared> {
  const result = await compareDocumentsAtomizer(
    await buildDocxFromBodyXml(originalBody),
    await buildDocxFromBodyXml(revisedBody),
    { date: new Date('2026-10-06T12:00:00Z') },
  );
  const xml = await (await DocxArchive.load(result.document)).getDocumentXml();
  return { xml, stats: result.stats };
}

/** Whitespace-only runs that carry `w:rPrChange`. */
function whitespaceFormatRevisions(xml: string): number {
  const document = parseXml(xml);
  return Array.from(document.getElementsByTagNameNS(W_NS, 'r')).filter((element) => {
    const text = Array.from(element.childNodes)
      .filter((child) => child.nodeType === 1 && ['t', 'delText'].includes((child as Element).localName))
      .map((child) => child.textContent ?? '')
      .join('');
    return text.length > 0 && text.trim() === '' &&
      element.getElementsByTagNameNS(W_NS, 'rPrChange').length > 0;
  }).length;
}

function expectNoRevisions(compared: Compared): void {
  expect(compared.stats).toMatchObject({ insertions: 0, deletions: 0, formatChanges: 0 });
  for (const name of ['ins', 'del', 'rPrChange', 'moveFrom', 'moveTo']) {
    expect(parseXml(compared.xml).getElementsByTagNameNS(W_NS, name)).toHaveLength(0);
  }
}

function expectProjections(compared: Compared, originalBody: string, revisedBody: string): void {
  expect(extractTextWithParagraphs(acceptAllChanges(compared.xml))).toBe(bodyText(revisedBody));
  expect(extractTextWithParagraphs(rejectAllChanges(compared.xml))).toBe(bodyText(originalBody));
}

describe('run segmentation independence (#743)', () => {
  // Related spec section: ECMA-376 edition 5, Part 1 § 17.3.2.1
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
  test('identical currency amounts split at different run boundaries produce no revisions', async () => {
    const originalBody = await paragraph(
      run('The Purchase Price is '),
      run('$1,', '<w:b/>'),
      run('000,000', '<w:b/>'),
      run(' payable at the Closing, and the Holdback is $250,000.'),
    );
    const revisedBody = await paragraph(
      run('The Purchase Price is'),
      run(' '),
      run('$', '<w:b/>'),
      run('1,000', '<w:b/>'),
      run(',000', '<w:b/>'),
      run(' payable at the Closing, and the Holdback is $'),
      run('250,000.'),
    );

    const compared = await compare(originalBody, revisedBody);

    expectNoRevisions(compared);
  });

  // Related spec section: ECMA-376 edition 5, Part 1 § 17.3.2.1
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
  test('a repeated word in a differently formatted run does not anchor the wrong run', async () => {
    // From the NVCA Investors' Rights Agreement: splitting `state ` gives the
    // revision a plain `state` run that run-text alignment used to pair with
    // the italic `state` placeholder further along.
    const originalBody = await paragraph(
      run('Each party consents to jurisdiction in any '),
      run('state '),
      run('court of ['),
      run('state', '<w:i/>'),
      run('] having subject matter jurisdiction.'),
    );
    const revisedBody = await paragraph(
      run('Each party consents to jurisdiction in any '),
      run('state'),
      run(' '),
      run('court'),
      run(' of ['),
      run('state', '<w:i/>'),
      run('] having subject matter jurisdiction.'),
    );

    const compared = await compare(originalBody, revisedBody);

    expectNoRevisions(compared);
  });

  // Related spec section: ECMA-376 edition 5, Part 1 § 17.3.2.1
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
  test('a standalone space run is not anchored to a space split from another run', async () => {
    // From the NVCA Investors' Rights Agreement `Requisite Holders` definition.
    const lang = '<w:lang w:eastAsia="en-US"/>';
    const originalBody = await paragraph(
      run('“'),
      run('Requisite Holders', '<w:b/>'),
      run('” means the Investors holding a majority of the Preferred Stock'),
      run('; provided that shares held by a Sanctioned Party are disregarded for this', lang),
      run(' '),
      run('definition', lang),
      run('.'),
    );
    const revisedBody = await paragraph(
      run('“'),
      run('Requisite Holders', '<w:b/>'),
      run('” means'),
      run(' '),
      run('the Investors holding a majority of the Preferred Stock'),
      run('; provided that shares held by a Sanctioned Party', lang),
      run(' are disregarded for this', lang),
      run(' '),
      run('definition', lang),
      run('.'),
    );

    const compared = await compare(originalBody, revisedBody);

    expectNoRevisions(compared);
  });

  // Related spec section: ECMA-376 edition 5, Part 1 § 17.3.2.1
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
  test('xml:space on text without edge whitespace does not make identical text a revision', async () => {
    const originalBody = await paragraph(
      run('The Company shall', '', true),
      run(', within ten days,', '', true),
    );
    const revisedBody = await paragraph(
      run('The Company shall', '', false),
      run(', within ten days,', '', false),
    );

    const compared = await compare(originalBody, revisedBody);

    expectNoRevisions(compared);
  });

  // Related spec section: ECMA-376 edition 5, Part 1 § 17.3.2.1
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
  test('a one-word replacement emits no format revision on whitespace-only runs', async () => {
    const originalBody = await paragraph(
      run('The '),
      run('Company', '<w:u w:val="single"/>'),
      run(' shall deliver to each '),
      run('Investor', '<w:b/>'),
      run(' a copy of the annual budget within thirty days.'),
    );
    const revisedBody = await paragraph(
      run('The'),
      run(' '),
      run('Company', '<w:u w:val="single"/>'),
      run(' '),
      run('shall deliver to each'),
      run(' '),
      run('Investor', '<w:b/>'),
      run(' '),
      run('a copy of the annual operating budget within thirty days.'),
    );

    const compared = await compare(originalBody, revisedBody);

    expect(compared.stats).toMatchObject({ insertions: 1, deletions: 0, formatChanges: 0 });
    expect(whitespaceFormatRevisions(compared.xml)).toBe(0);
    expectProjections(compared, originalBody, revisedBody);
  });

  // Related spec section: ECMA-376 edition 5, Part 1 § 17.3.2.1
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
  test('a phrase inserted after a bold run does not restyle the existing space', async () => {
    // From the NVCA ROFR and Co-Sale Agreement recitals: the inserted bold
    // words were aligned with the plain space after `WHEREAS,`, emitting a
    // bold space with `w:rPrChange` — a detached format revision.
    const originalBody = await paragraph(
      run('WHEREAS,', '<w:b/>'),
      run(' each Key Holder is the beneficial owner of shares of Capital Stock'),
      run(';'),
    );
    const revisedBody = await paragraph(
      run('WHEREAS,', '<w:b/>'),
      run(' ', '<w:b/>'),
      run('and', '<w:b/>'),
      run(' ', '<w:b/>'),
      run('further', '<w:b/>'),
      run(' '),
      run('each'),
      run(' '),
      run('Key Holder is the beneficial owner of shares of Capital Stock'),
      run(';'),
    );

    const compared = await compare(originalBody, revisedBody);

    expect(whitespaceFormatRevisions(compared.xml)).toBe(0);
    expect(compared.stats).toMatchObject({ deletions: 0, formatChanges: 0 });
    expectProjections(compared, originalBody, revisedBody);
  });

  // Related spec section: ECMA-376 edition 5, Part 1 § 17.3.2.1
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
  test('repeated text inserted before a run with a tab, break, field, or several text elements keeps that run anchored', async () => {
    const cases = await ([
      { stable: run('alpha', '').replace('</w:t>', '</w:t><w:tab/>'), inserted: 'alpha ' },
      { stable: run('alpha', '').replace('</w:t>', '</w:t><w:br/>'), inserted: 'alpha ' },
      { stable: completeField(' PAGE ', '1'), inserted: ' PAGE 1 ' },
    ]);
    // Text held in two elements of one run is redlined as text held in one
    // is: how a run holds its text decides nothing (#1979).
    const multiText = '<w:r><w:t>al</w:t><w:t>pha</w:t></w:r>';
    const multiTextBold = '<w:r><w:rPr><w:b/></w:rPr><w:t>al</w:t><w:t>pha</w:t></w:r>';

    const results = await Promise.all(cases.map(({ stable, inserted }) => compare(
      paragraph(stable, run(' beta')),
      paragraph(run(inserted), stable, run(' beta')),
    )));

    const multiTextResult = await compare(
      paragraph(multiText, run(' beta')),
      paragraph(run('alpha '), multiTextBold, run(' beta')),
    );
    const singleResult = await compare(
      paragraph(run('alpha'), run(' beta')),
      paragraph(run('alpha '), run('alpha', '<w:b/>'), run(' beta')),
    );

    {
      for (const compared of results) {
        expect(compared.stats).toMatchObject({ insertions: 1, deletions: 0, formatChanges: 0 });
      }
      expect(multiTextResult.stats).toMatchObject({ insertions: 1, deletions: 0, formatChanges: 0 });
      const output = parseXml(multiTextResult.xml);
      expect(Array.from(output.getElementsByTagNameNS(W_NS, 'ins')).map((wrapper) => wrapper.textContent)).toEqual([' alpha']);
      expect(output.getElementsByTagNameNS(W_NS, 'rPrChange')).toHaveLength(0);
      expect(storyReading(multiTextResult.xml)).toEqual(storyReading(singleResult.xml));
    }
  });

  // Related spec section: ECMA-376 edition 5, Part 1 § 17.3.2.1
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
  test('repeated text inserted in a structural run keeps the following plain run anchored', async () => {
    const insertions = await ([
      run('alpha ').replace('</w:t>', '</w:t><w:tab/>'),
      run('alpha ').replace('</w:t>', '</w:t><w:br/>'),
      '<w:r><w:t>alpha</w:t><w:t xml:space="preserve"> </w:t></w:r>',
      `<w:hyperlink w:anchor="dest">${run('alpha ')}</w:hyperlink>`,
    ]);

    const results = await Promise.all(
      insertions.map((inserted) => compare(
        paragraph(run('alpha'), run(' beta')),
        paragraph(inserted, run('alpha'), run(' beta')),
      )),
    );

    {
      for (const compared of results) {
        expect(compared.stats).toMatchObject({ insertions: 1, deletions: 0, formatChanges: 0 });
      }
    }
  });
});

/**
 * The publication checks measure a tracked candidate's Accept All and Reject
 * All projections paragraph by paragraph. No revision can wrap a whole
 * inserted or deleted block `w:sdt` or `w:customXml`, so the projection that
 * removes its content keeps the container with one empty placeholder
 * paragraph. The comparison marks such a container on a measurement copy of
 * the candidate with a private attribute, and the paragraph-topology and
 * formatting-fidelity readers leave the placeholder of a marked container
 * out.
 *
 * An input container can carry an attribute of the same name. The readers
 * also run on the input-side projections, which are never marked, and on
 * candidates that keep an input container's attributes, so such a container's
 * sole empty paragraph was read as a placeholder: left out of topology and
 * formatting measurement, which can hide a formatting difference from the
 * public `compareFormattingFidelity` and the source-projected check (#1953).
 * Each measurement now marks containers with a name the measured candidate
 * does not carry and passes that name to the readers; XML that was not marked
 * is read with no name, so an input's attribute is an unknown attribute like
 * any other. Each case below compares the attribute's real name, and the same
 * name with a `-1` suffix, against a neutral name.
 *
 * Through `compareDocuments` the misreading was not observed: the candidate
 * keeps each container's attribute from the input it came from, so both sides
 * of every check skipped the same paragraph. Those cases are pinned so the
 * fix keeps them unchanged.
 *
 * Nor does a real emptied shell reach the readers through `compareDocuments`:
 * since #1471 a whole inserted or deleted container is bracketed by custom
 * XML markup ranges, so Accept All and Reject All remove it entirely. The
 * last cases strip those ranges from the candidate the publication checks
 * read, through the comparison's evaluator test seams, so each projection
 * keeps the shell and every reader must be handed the marker name to leave
 * its placeholder out.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.5.2.29
 * @conformance ECMA-376 edition 5, Part 1 § 17.5.2.34
 * @see https://github.com/UseJunior/safe-docx/issues/1953
 */

import { describe, expect, test } from 'vitest';
import { DocxArchive, parseXml, serializeXml } from '@usejunior/docx-core';
import { buildDocxFromBodyXml } from '../testing/ooxml-fixtures.js';
import { compareDocuments } from '../index.js';
import {
  extractRoundTripParagraphProperties,
  extractRoundTripParagraphTopology,
} from '../fieldComparisonSemantics.js';
import {
  compareFormattingFidelity,
  compareSourceProjectedFormattingFidelity,
  formattingLocations,
} from './formattingFidelity.js';
import { EMPTIED_CONTAINER_MARKER, markWholeTrackedContainers } from './emptiedBlockContainers.js';
import { compareDocumentsAtomizer, evaluateSafetyChecks, TaggedPublicationSafetyError } from './pipeline.js';
import { acceptAllChanges, rejectAllChanges } from './trackChangesAcceptorAst.js';

const MARK = EMPTIED_CONTAINER_MARKER;
const NAMES = [MARK, `${MARK}-1`] as const;
const NEUTRAL = 'data-other-emptied';
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const date = new Date(Date.UTC(2026, 0, 1));

const paragraph = (text: string, pPr = '') => `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ''}`
  + (text ? `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>` : '') + '</w:p>';
const attribute = (name: string, value: string | null) => (value === null ? '' : ` ${name}="${value}"`);
const containers = {
  sdt: (attr: string, inner: string) => `<w:sdt${attr}><w:sdtPr><w:alias w:val="C"/></w:sdtPr><w:sdtContent>${inner}</w:sdtContent></w:sdt>`,
  customXml: (attr: string, inner: string) => `<w:customXml w:element="c"${attr}>${inner}</w:customXml>`,
};
const documentXml = (body: string) => `<w:document xmlns:w="${W}"><w:body>${body}<w:sectPr/></w:body></w:document>`;
/** A body with the container between two plain paragraphs; `inner === null` leaves it out. */
const body = (wrap: (attr: string, inner: string) => string, attr: string, inner: string | null) =>
  paragraph('Before.') + (inner === null ? '' : wrap(attr, inner)) + paragraph('After.');

type Parts = Record<string, string>;
interface Outcome { error?: string; parts?: Parts; meta?: string }

const run = async (original: Buffer, revised: Buffer): Promise<Outcome> => {
  try {
    const result = await compareDocuments(original, revised, { author: 'Reviewer', date, errorDetail: 'full' });
    const archive = await DocxArchive.load(result.document);
    const parts: Parts = {};
    for (const name of archive.listFiles().filter((file) => file.endsWith('.xml')).sort()) {
      parts[name] = (await archive.getFile(name))!;
    }
    return {
      parts,
      meta: JSON.stringify({
        stats: result.stats,
        unrepresentedChanges: result.unrepresentedChanges ?? null,
        diagnostics: result.diagnostics ?? null,
      }),
    };
  } catch (error) {
    return { error: `${(error as Error).name}: ${(error as Error).message}` };
  }
};

/** Every part with attribute `from` renamed to `to`, so two runs can be compared. */
const renamed = (parts: Parts, from: string, to: string): Parts => Object.fromEntries(Object.entries(parts).map(([part, xml]) => {
  const document = parseXml(xml);
  for (const element of Array.from(document.getElementsByTagName('*'))) {
    if (!element.hasAttribute(from)) continue;
    const value = element.getAttribute(from)!;
    element.removeAttribute(from);
    element.setAttribute(to, value);
  }
  return [part, serializeXml(document)];
}));

/** [original content, revised content] of the carrier; `null` = container absent. */
const CHANGES: Record<string, [string | null, string | null]> = {
  'unchanged and empty': [paragraph(''), paragraph('')],
  'empty with a paragraph property change': [paragraph('', '<w:jc w:val="center"/>'), paragraph('', '<w:jc w:val="right"/>')],
  'content changed': [paragraph('Old words.'), paragraph('New words.')],
  'emptied by the change': [paragraph('Gone soon.'), paragraph('')],
  'wholly inserted': [null, paragraph('Added text.')],
  'wholly deleted': [paragraph('Removed text.'), null],
};

describe('an input container carrying the emptied-container mark (#1953)', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.5.2.29
  test('compareDocuments gives the neutral-name outcome on both inputs, the original only and the revised only', async () => {
    for (const name of NAMES) {
      for (const [containerName, wrap] of Object.entries(containers)) {
        for (const [change, [originalInner, revisedInner]] of Object.entries(CHANGES)) {
          for (const side of ['both', 'original', 'revised'] as const) {
            if ((side === 'original' && originalInner === null) || (side === 'revised' && revisedInner === null)) continue;
            for (const value of ['w:ins', 'w:del', '', 'arbitrary']) {
              const label = `${name} on ${containerName}, ${change}, ${side}, ${JSON.stringify(value)}`;
              const pair = async (attrName: string) => {
                const attr = attribute(attrName, value);
                return run(
                  await buildDocxFromBodyXml(body(wrap, side === 'revised' ? '' : attr, originalInner)),
                  await buildDocxFromBodyXml(body(wrap, side === 'original' ? '' : attr, revisedInner)),
                );
              };
              const marked = await pair(name);
              const neutral = await pair(NEUTRAL);
              expect(marked.error, label).toBe(neutral.error);
              expect(marked.meta, label).toBe(neutral.meta);
              expect(marked.parts ?? {}, label).toEqual(renamed(neutral.parts ?? {}, NEUTRAL, name));
            }
          }
        }
      }
    }
  }, 240_000);

  // @conformance ECMA-376 edition 5, Part 1 § 17.5.2.34
  test('the paragraph topology and property readers keep the sole empty paragraph of a carrier', () => {
    for (const name of NAMES) {
      for (const [containerName, wrap] of Object.entries(containers)) {
        const xml = (attrName: string) => documentXml(body(wrap, attribute(attrName, 'w:ins'), paragraph('', '<w:jc w:val="center"/>')));
        const label = `${name} on ${containerName}`;
        expect(extractRoundTripParagraphTopology(xml(name)), label).toEqual(['Before.', '', 'After.']);
        expect(extractRoundTripParagraphTopology(xml(name)), label).toEqual(extractRoundTripParagraphTopology(xml(NEUTRAL)));
        expect(extractRoundTripParagraphProperties(xml(name)), label).toEqual(extractRoundTripParagraphProperties(xml(NEUTRAL)));
        expect(formattingLocations(xml(name)), label).toEqual(formattingLocations(xml(NEUTRAL)));
      }
    }
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.5.2.34
  test('compareFormattingFidelity measures a carrier paragraph whose properties differ', () => {
    for (const name of NAMES) {
      const xml = (attrName: string, jc: string) =>
        documentXml(body(containers.sdt, attribute(attrName, 'w:ins'), paragraph('', `<w:jc w:val="${jc}"/>`)));
      const marked = compareFormattingFidelity(xml(name, 'center'), xml(name, 'right'));
      const neutral = compareFormattingFidelity(xml(NEUTRAL, 'center'), xml(NEUTRAL, 'right'));
      expect(marked, name).toEqual(neutral);
      expect(marked.score, name).toBeLessThan(1);
      // One side carrying the name must not drop that side's paragraph either.
      expect(compareFormattingFidelity(xml(name, 'center'), xml(NEUTRAL, 'center')).score, name).toBe(1);
    }
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.5.2.34
  test('the source-projected check does not hide a property difference on a carrier paragraph', () => {
    for (const name of NAMES) {
      const xml = (attrName: string, jc: string) =>
        documentXml(body(containers.sdt, attribute(attrName, 'w:ins'), paragraph('', `<w:jc w:val="${jc}"/>`)));
      // A candidate that changed the paragraph's alignment without tracking it.
      const marked = compareSourceProjectedFormattingFidelity(xml(name, 'center'), xml(name, 'center'), xml(name, 'right'));
      const neutral = compareSourceProjectedFormattingFidelity(xml(NEUTRAL, 'center'), xml(NEUTRAL, 'center'), xml(NEUTRAL, 'right'));
      expect(marked, name).toEqual(neutral);
      expect(marked.score, name).toBeLessThan(1);
    }
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.5.2.29
  test('a wholly inserted container is marked under a name the candidate does not carry', () => {
    const insertedMark = '<w:rPr><w:ins w:id="1" w:author="R" w:date="2026-01-01T00:00:00Z"/></w:rPr>';
    const candidate = (carrier: string) => documentXml(
      paragraph('Before.')
      + containers.sdt(carrier, paragraph('', '<w:jc w:val="center"/>'))
      + containers.sdt('', `<w:p><w:pPr>${insertedMark}</w:pPr><w:ins w:id="2" w:author="R" w:date="2026-01-01T00:00:00Z"><w:r><w:t>Added.</w:t></w:r></w:ins></w:p>`)
      + paragraph('After.'));
    for (const [carrier, expected] of [
      [attribute(MARK, 'w:ins'), `${MARK}-1`],
      [`${attribute(MARK, 'w:ins')}${attribute(`${MARK}-1`, 'w:del')}`, `${MARK}-2`],
    ] as const) {
      const { xml, marker } = markWholeTrackedContainers(candidate(carrier), 'w:ins');
      expect(marker, carrier).toBe(expected);
      const sdts = Array.from(parseXml(xml).getElementsByTagName('w:sdt'));
      expect(sdts.map((sdt) => sdt.getAttribute(marker)), carrier).toEqual([null, 'w:ins 1']);
      // Reject All empties the inserted container: its placeholder is left out,
      // the carrier's empty paragraph is kept.
      expect(extractRoundTripParagraphTopology(rejectAllChanges(xml), marker), carrier).toEqual(['Before.', '', 'After.']);
    }
  });
});

const RANGE_MARKERS = new Set(['customXmlInsRangeStart', 'customXmlInsRangeEnd', 'customXmlDelRangeStart', 'customXmlDelRangeEnd']);
/** The candidate without its custom XML markup ranges, so Accept All and Reject All keep each whole container's shell. */
const withoutContainerRanges = (xml: string): string => {
  const document = parseXml(xml);
  for (const element of Array.from(document.getElementsByTagNameNS(W, '*'))) {
    if (RANGE_MARKERS.has(element.localName)) element.parentNode!.removeChild(element);
  }
  return serializeXml(document);
};
/** How many placeholder paragraphs the topology reader leaves out of the candidate's two projections. */
const placeholdersLeftOut = (candidateXml: string): number => {
  let count = 0;
  for (const [revision, project] of [['w:ins', rejectAllChanges], ['w:del', acceptAllChanges]] as const) {
    const { xml, marker } = markWholeTrackedContainers(candidateXml, revision);
    const projected = project(xml);
    count += extractRoundTripParagraphTopology(projected).length - extractRoundTripParagraphTopology(projected, marker).length;
  }
  return count;
};
const table = (cell: string) => '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid>'
  + `<w:tr><w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr>${cell}</w:tc></w:tr></w:tbl>`;

interface ShellOutcome {
  /** Checks the comparison refused on; empty when it published. */
  failedChecks: string[];
  /** Placeholders the readers can leave out of the default candidate and of the stripped one. */
  placeholders: { candidate: number; stripped: number };
}

/** Compare with both publication evaluators reading the candidate without its markup ranges. */
const compareWithShells = async (originalBody: string, revisedBody: string): Promise<ShellOutcome> => {
  const placeholders = { candidate: 0, stripped: 0 };
  try {
    await compareDocumentsAtomizer(await buildDocxFromBodyXml(originalBody), await buildDocxFromBodyXml(revisedBody), {
      author: 'Reviewer', date, errorDetail: 'full',
      taggedTreePublicationSafetyEvaluator: (a, b, c, d, candidateXml, sidecars, topology, properties) => {
        const stripped = withoutContainerRanges(candidateXml);
        placeholders.candidate = placeholdersLeftOut(candidateXml);
        placeholders.stripped = placeholdersLeftOut(stripped);
        return evaluateSafetyChecks(a, b, c, d, stripped, sidecars, topology, properties);
      },
      taggedTreeFormattingFidelityEvaluator: (originalXml, revisedXml, candidateXml) =>
        compareSourceProjectedFormattingFidelity(originalXml, revisedXml, withoutContainerRanges(candidateXml)),
    });
    return { failedChecks: [], placeholders };
  } catch (error) {
    if (error instanceof TaggedPublicationSafetyError) return { failedChecks: error.failedChecks, placeholders };
    throw error;
  }
};

const CENTER = '<w:jc w:val="center"/>';
/**
 * A right-aligned final paragraph whose content sits in a hyperlink: its own
 * mark keeps the revision (#891), so the projection that removes it leaves the
 * paragraph empty and last. That terminal residue is recognised only when the
 * emptied shell before it is left out of the topology count.
 */
const finalLinkParagraph = (text: string) =>
  `<w:p><w:pPr><w:jc w:val="right"/></w:pPr><w:hyperlink w:anchor="One"><w:r><w:t>${text}</w:t></w:r></w:hyperlink></w:p>`;
/** [original body, revised body]: a whole container inserted or deleted. */
const SHELLS: Record<string, [string, string]> = {
  'a wholly inserted w:sdt': [
    body(containers.sdt, '', null),
    body(containers.sdt, '', paragraph('Added text.', CENTER)),
  ],
  'a wholly deleted w:sdt': [
    body(containers.sdt, '', paragraph('Removed text.', CENTER)),
    body(containers.sdt, '', null),
  ],
  'a wholly inserted w:sdt in a table cell': [
    table(paragraph('Outside.')),
    table(paragraph('Outside.') + containers.sdt('', paragraph('Added text.', CENTER))),
  ],
  'a wholly inserted block w:customXml': [
    body(containers.customXml, '', null),
    body(containers.customXml, '', paragraph('Added text.', CENTER)),
  ],
  'a wholly inserted w:sdt before an inserted final hyperlink paragraph': [
    paragraph('One'),
    paragraph('One') + containers.sdt('', paragraph('Added text.')) + finalLinkParagraph('Two'),
  ],
  'a wholly deleted w:customXml before a deleted final hyperlink paragraph': [
    paragraph('One') + containers.customXml('', paragraph('Removed text.')) + finalLinkParagraph('Two'),
    paragraph('One'),
  ],
};

describe('a real emptied container shell reaches the readers (#1953)', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.5.2.29
  // @conformance ECMA-376 edition 5, Part 1 § 17.5.2.34
  test('the publication checks leave the shell of a whole tracked container out when its markup ranges are stripped', async () => {
    for (const [label, [originalBody, revisedBody]] of Object.entries(SHELLS)) {
      // The default comparison publishes.
      await compareDocumentsAtomizer(await buildDocxFromBodyXml(originalBody), await buildDocxFromBodyXml(revisedBody), {
        author: 'Reviewer', date, errorDetail: 'full',
      });
      const outcome = await compareWithShells(originalBody, revisedBody);
      // The emitted candidate leaves no shell; the stripped one does, and only
      // a reader handed the marker name leaves its placeholder out.
      expect(outcome.placeholders, label).toEqual({ candidate: 0, stripped: 1 });
      expect(outcome.failedChecks, label).toEqual([]);
    }
  }, 120_000);

  // @conformance ECMA-376 edition 5, Part 1 § 17.5.2.34
  test('the source-projected check reads a carrier on one source side as a plain container against a plain candidate', () => {
    for (const name of NAMES) {
      const xml = (attrName: string | null) => documentXml(body(
        containers.sdt, attrName === null ? '' : attribute(attrName, 'w:ins'), paragraph('', CENTER)));
      const plain = xml(null);
      // The candidate holds no carrier, so it is marked under the base name:
      // only the candidate's projections may be read with it.
      for (const [side, original, revised] of [
        ['original', xml(name), plain],
        ['revised', plain, xml(name)],
      ] as const) {
        const label = `${name} on the ${side}`;
        const neutral = side === 'original'
          ? compareSourceProjectedFormattingFidelity(xml(NEUTRAL), plain, plain)
          : compareSourceProjectedFormattingFidelity(plain, xml(NEUTRAL), plain);
        // Candidate equal to the revised side: the note-definition shortcut's call.
        const measured = compareSourceProjectedFormattingFidelity(original, revised, plain);
        expect(measured.accept.score, label).toBe(1);
        expect(measured.reject.score, label).toBe(1);
        expect(measured, label).toEqual(neutral);
      }
    }
  });
});

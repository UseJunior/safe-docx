/**
 * A document can already hold a content control whose whole content an earlier
 * author inserted (or deleted) with tracking. No revision can wrap the control
 * itself, so Reject All (or Accept All) of that document leaves the control
 * with one empty paragraph.
 *
 * The publication checks leave such a paragraph out of the redline's
 * projection, because the comparison may have caused it by tracking a control's
 * whole content. The source was still read with its paragraph, so the two sides
 * differed by one and the comparison refused, even when the two documents were
 * the same. The paragraph now counts on both sides when the source holds it.
 *
 * The outputs are resolved here with `DocxDocument` of docx-core, not with the
 * readers the checks use.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.5.2.29
 * @conformance ECMA-376 edition 5, Part 1 § 17.5.2.34
 * @see https://github.com/UseJunior/safe-docx/issues/1971
 */

import { describe, expect, test } from 'vitest';
import { DocxArchive, DocxDocument, parseXml } from '@usejunior/docx-core';
import { buildDocxFromBodyXml } from '@usejunior/docx-core/testing';
import { compareDocuments } from '../index.js';
import { EMPTIED_CONTAINER_MARKER, markWholeTrackedContainers } from './emptiedBlockContainers.js';
import { compareSourceProjectedFormattingFidelity } from './formattingFidelity.js';
import { compareDocumentsAtomizer, evaluateSafetyChecks, TaggedPublicationSafetyError } from './pipeline.js';
import { rejectAllChanges } from './trackChangesAcceptorAst.js';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const date = new Date(Date.UTC(2026, 0, 1));
const PRIOR = 'w:author="Prior" w:date="2025-01-01T00:00:00Z"';
const CENTER = '<w:jc w:val="center"/>';
const RIGHT = '<w:jc w:val="right"/>';

const run = (text: string) => (text ? `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>` : '');
const paragraph = (text: string, pPr = '') => `<w:p>${pPr ? `<w:pPr>${pPr}</w:pPr>` : ''}${run(text)}</w:p>`;
const prior = {
  ins: (text: string, id: number, pPr = '') =>
    `<w:p><w:pPr>${pPr}<w:rPr><w:ins w:id="${id}" ${PRIOR}/></w:rPr></w:pPr><w:ins w:id="${id + 1}" ${PRIOR}>${run(text)}</w:ins></w:p>`,
  del: (text: string, id: number, pPr = '') =>
    `<w:p><w:pPr>${pPr}<w:rPr><w:del w:id="${id}" ${PRIOR}/></w:rPr></w:pPr><w:del w:id="${id + 1}" ${PRIOR}>${run(text).replaceAll('w:t', 'w:delText')}</w:del></w:p>`,
};
const wrappers = {
  sdt: (inner: string, tag = 'a') => `<w:sdt><w:sdtPr><w:tag w:val="${tag}"/></w:sdtPr><w:sdtContent>${inner}</w:sdtContent></w:sdt>`,
  customXml: (inner: string, tag = 'a') => `<w:customXml w:element="${tag}">${inner}</w:customXml>`,
};
const table = (inner: string) => '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid>'
  + `<w:tr><w:tc><w:tcPr><w:tcW w:w="4000" w:type="dxa"/></w:tcPr>${inner}</w:tc></w:tr></w:tbl>`;
const documentXml = (body: string) => `<w:document xmlns:w="${W}"><w:body>${body}<w:sectPr/></w:body></w:document>`;

/** The text of every body paragraph once docx-core has resolved the revisions. */
async function resolved(docx: Buffer, how: 'acceptChanges' | 'rejectChanges'): Promise<string[]> {
  const document = await DocxDocument.load(docx);
  await document[how]();
  const archive = await DocxArchive.load((await document.toBuffer()).buffer);
  const xml = parseXml(await archive.getDocumentXml());
  return Array.from(xml.getElementsByTagName('w:p')).map((element) =>
    Array.from(element.getElementsByTagName('w:t')).map((text) => text.textContent ?? '').join(''));
}

/** The positions, among the containers of the document, of those that carry the mark. */
function markedContainers(xml: string, marker: string): number[] {
  const root = parseXml(xml);
  return [...Array.from(root.getElementsByTagName('w:sdt')), ...Array.from(root.getElementsByTagName('w:customXml'))]
    .flatMap((container, index) => (container.getAttribute(marker) ? [index] : []));
}

describe('a control whose whole content an earlier author tracked (#1971)', () => {
  for (const [wrapperName, wrap] of Object.entries(wrappers)) {
    for (const [kind, tracked] of Object.entries(prior)) {
      // @conformance ECMA-376 edition 5, Part 1 § 17.5.2.29
      // @conformance ECMA-376 edition 5, Part 1 § 17.5.2.34
      test(`compares, and gives back both documents: ${wrapperName}, ${kind}`, async () => {
        const control = wrap(tracked('Prior clause.', 901));
        const twoParagraphs = wrap(tracked('Prior clause.', 901) + tracked('And more.', 903));
        const cases: Record<string, [string, string]> = {
          'no change': [control, control],
          'an edit elsewhere': [control, control],
          'in a table cell': [table(control + paragraph('Cell.')), table(control + paragraph('Cell.'))],
          'two paragraphs': [twoParagraphs, twoParagraphs],
          'its text edited': [control, wrap(tracked('Prior changed clause.', 901))],
          'a paragraph added in it': [control, wrap(tracked('Prior clause.', 901) + paragraph('Added.'))],
          'resolved in the revised document': [control, wrap(paragraph(kind === 'ins' ? 'Prior clause.' : ''))],
          'only in the revised document': ['', control],
          'only in the original': [control, ''],
          'tracked in the revised document only': [wrap(paragraph('Prior clause.')), control],
          'beside a new control': [control, control + wrap(paragraph('New.'), 'b')],
          'after a new control': [control, wrap(paragraph('New.'), 'b') + control],
          'beside a control that goes': [control + wrap(paragraph('Gone.'), 'b'), control],
        };
        for (const [name, [before, after]] of Object.entries(cases)) {
          const original = await buildDocxFromBodyXml(paragraph('Before.') + before + paragraph('After.'));
          const revised = await buildDocxFromBodyXml(
            paragraph(name === 'no change' ? 'Before.' : 'Before, edited.') + after + paragraph('After.'));
          const { document } = await compareDocuments(original, revised, { author: 'Reviewer', date });
          expect(await resolved(document, 'rejectChanges'), `${name}: reject`).toEqual(await resolved(original, 'rejectChanges'));
          expect(await resolved(document, 'acceptChanges'), `${name}: accept`).toEqual(await resolved(revised, 'acceptChanges'));
        }
      }, 30_000);
    }
  }

  test('still refuses a redline that loses or adds an empty line next to such a control', async () => {
    const { sdt } = wrappers;
    const inserted = sdt(prior.ins('Prior clause.', 901));
    const deleted = sdt(prior.del('Prior clause.', 901));
    const stray = (kind: string) => `<w:p><w:pPr><w:rPr><w:${kind} w:id="9990" ${PRIOR}/></w:rPr></w:pPr></w:p>`;
    /** The comparison's own paragraph-mark revision, which makes a whole paragraph come or go. */
    const mark = (kind: string) => new RegExp(`<w:pPr><w:rPr><w:${kind} w:id="\\d+" w:author="Reviewer"[^>]*/></w:rPr></w:pPr>`, 'u');
    const line = paragraph('');
    const text = paragraph('A paragraph.');
    // [content before the edit, content after it, the fault, the check that finds it]
    const faults: Record<string, [string, string, (xml: string) => string, string]> = {
      'the line after it lost': [inserted + line, inserted + line, (xml) => xml.replace(/<w:p\/>/u, ''), 'rejectParagraphTopology'],
      'the line before it lost': [line + inserted, line + inserted, (xml) => xml.replace(/<w:p\/>/u, ''), 'rejectParagraphTopology'],
      'a line added after an insertion': [inserted, inserted, (xml) => xml.replace('</w:sdt>', `</w:sdt>${stray('del')}`), 'rejectParagraphTopology'],
      'a line added before an insertion': [inserted, inserted, (xml) => xml.replace('<w:sdt>', `${stray('del')}<w:sdt>`), 'rejectParagraphTopology'],
      'a line added after a deletion': [deleted, deleted, (xml) => xml.replace('</w:sdt>', `</w:sdt>${stray('ins')}`), 'acceptParagraphTopology'],
      'a new paragraph whose mark is not tracked': [inserted, text + inserted, (xml) => xml.replace(mark('ins'), ''), 'rejectParagraphTopology'],
      'a removed paragraph whose mark is not tracked': [text + deleted, deleted, (xml) => xml.replace(mark('del'), ''), 'acceptParagraphTopology'],
    };
    for (const [name, [before, after, fault, check]] of Object.entries(faults)) {
      const original = await buildDocxFromBodyXml(paragraph('Before.') + before + paragraph('After.'));
      const revised = await buildDocxFromBodyXml(paragraph('Before.') + after + paragraph('After, edited.'));
      const compareWith = (rewrite: (xml: string) => string) => compareDocumentsAtomizer(original, revised, {
        author: 'Reviewer',
        date,
        taggedTreePublicationSafetyEvaluator: (...input) => {
          input[4] = rewrite(input[4]);
          return evaluateSafetyChecks(...input);
        },
      });
      await expect(compareWith((xml) => xml), name).resolves.toBeDefined();
      const failure = await compareWith((xml) => {
        const faulty = fault(xml);
        expect(faulty, name).not.toBe(xml);
        return faulty;
      }).catch((error: unknown) => error);
      expect(failure, name).toBeInstanceOf(TaggedPublicationSafetyError);
      expect((failure as TaggedPublicationSafetyError).failedChecks, name).toContain(check);
    }
  }, 30_000);

  test('compares when the control is the whole document, whatever its paragraph looks like', async () => {
    for (const [kind, tracked] of Object.entries(prior)) {
      for (const pPr of ['', CENTER, '<w:pStyle w:val="Heading1"/>']) {
        const original = await buildDocxFromBodyXml(wrappers.sdt(tracked('Prior clause.', 901, pPr)));
        for (const text of ['Prior clause.', 'Prior changed clause.']) {
          const label = `${kind}, ${pPr}, ${text}`;
          const revised = await buildDocxFromBodyXml(wrappers.sdt(tracked(text, 901, pPr)));
          const { document, unrepresentedChanges } = await compareDocuments(original, revised, { author: 'Reviewer', date });
          expect(unrepresentedChanges ?? [], label).toEqual([]);
          expect(await resolved(document, 'rejectChanges'), label).toEqual(await resolved(original, 'rejectChanges'));
          expect(await resolved(document, 'acceptChanges'), label).toEqual(await resolved(revised, 'acceptChanges'));
        }
      }
    }
  }, 30_000);

  test('marks the containers whose placeholder the source lacks, and no other', () => {
    const { sdt } = wrappers;
    const before = paragraph('Before.');
    const after = paragraph('After.');
    const tracked = (tag: string, pPr = '') => sdt(prior.ins('Tracked.', 901, pPr), tag);
    const blank = (tag: string, pPr = '') => sdt(paragraph('', pPr), tag);
    const cases: Record<string, { source: string; candidate: string; marked: number[] }> = {
      'the source has the container': { source: before + blank('a') + after, candidate: before + tracked('a') + after, marked: [] },
      'the source lacks it': { source: before + after, candidate: before + tracked('a') + after, marked: [0] },
      'the source container is empty': { source: before + sdt('') + after, candidate: before + tracked('a') + after, marked: [0] },
      'an empty line that is not in a container': { source: before + paragraph('') + after, candidate: before + tracked('a') + after, marked: [0] },
      'an empty line that shares its container with text': {
        source: before + sdt(paragraph('') + paragraph('Text.')) + after,
        candidate: before + tracked('a') + sdt(paragraph('Text.')) + after,
        marked: [0],
      },
      'an ordinary empty line added beside it': {
        source: before + blank('a') + after, candidate: before + tracked('a') + paragraph('') + after, marked: [],
      },
      'an ordinary empty line lost beside it': {
        source: before + blank('a') + paragraph('') + after, candidate: before + tracked('a') + after, marked: [],
      },
      'a container that stays between two tracked ones': {
        source: before + blank('a', CENTER) + blank('b', RIGHT) + after,
        candidate: before + tracked('a', CENTER) + blank('c') + tracked('b', RIGHT) + after,
        // One is as good as the other; both would be one paragraph too many.
        marked: [0],
      },
      'a container the candidate lost': {
        source: before + blank('a') + blank('b') + after, candidate: before + tracked('a') + after, marked: [],
      },
      'one of two alike': { source: before + blank('a') + after, candidate: before + tracked('a') + tracked('b') + after, marked: [0] },
      'the container is the whole story': { source: blank('a'), candidate: tracked('a'), marked: [] },
      'the container is the whole story, and an empty line was added': {
        source: blank('a'), candidate: tracked('a') + paragraph(''), marked: [],
      },
      'two containers are the whole story': { source: blank('a') + blank('b'), candidate: tracked('a') + tracked('b'), marked: [] },
      'other text between': { source: before + blank('a') + after, candidate: before + after + tracked('a'), marked: [0] },
      'text missing': { source: before + blank('a') + after, candidate: before + tracked('a'), marked: [0] },
      'one of two, told apart by position': {
        source: before + after + blank('b'), candidate: before + tracked('a') + after + tracked('b'), marked: [0],
      },
      'one of two, told apart by an empty line': {
        source: before + blank('a') + paragraph('') + after,
        candidate: before + tracked('a') + paragraph('') + tracked('b') + after,
        marked: [1],
      },
      'the first of two, told apart by its properties': {
        source: before + blank('a', CENTER) + after, candidate: before + tracked('a', CENTER) + tracked('b') + after, marked: [1],
      },
      'the second of two, told apart by its properties': {
        source: before + blank('b', CENTER) + after, candidate: before + tracked('a') + tracked('b', CENTER) + after, marked: [0],
      },
    };
    for (const [name, { source, candidate, marked }] of Object.entries(cases)) {
      const candidateXml = documentXml(candidate);
      const withSource = markWholeTrackedContainers(candidateXml, 'w:ins', documentXml(source));
      expect(withSource.marker, name).toBe(EMPTIED_CONTAINER_MARKER);
      expect(markedContainers(withSource.xml, withSource.marker), name).toEqual(marked);
      if (marked.length === 0) expect(withSource.xml, name).toBe(candidateXml);
      const alone = markWholeTrackedContainers(candidateXml, 'w:ins');
      expect(markedContainers(alone.xml, alone.marker), name).toHaveLength(candidate.split('Tracked.').length - 1);
    }
  });

  test('pairs by order alone where a stretch holds too many containers to weigh', () => {
    const { sdt } = wrappers;
    const count = 600;
    // By their properties the first half would pair with the source; by order alone the second half does.
    const source = documentXml(paragraph('Before.') + sdt(paragraph('', CENTER)).repeat(count) + paragraph('After.'));
    const candidate = documentXml(paragraph('Before.') + sdt(prior.ins('Tracked.', 901, CENTER)).repeat(count)
      + sdt(prior.ins('Tracked.', 901)).repeat(count) + paragraph('After.'));
    const { xml, marker } = markWholeTrackedContainers(candidate, 'w:ins', source);
    expect(markedContainers(xml, marker)).toEqual(Array.from({ length: count }, (_, index) => index));
  }, 30_000);

  test('measures the formatting of the paragraph both sides hold', () => {
    const body = (pPr: string) => documentXml(
      paragraph('Before.') + table(wrappers.sdt(prior.ins('Prior clause.', 901, pPr)) + paragraph('Cell.')) + paragraph('After.'));
    const source = rejectAllChanges(body(CENTER));
    const revised = documentXml(
      paragraph('Before.') + table(wrappers.sdt(prior.ins('Prior clause.', 901, CENTER)) + paragraph('Cell.')) + paragraph('After.'));
    expect(compareSourceProjectedFormattingFidelity(source, revised, body(CENTER)).reject.score).toBe(1);
    const drifted = compareSourceProjectedFormattingFidelity(source, revised, body(RIGHT)).reject;
    expect(drifted.divergences.map((entry) => entry.property)).toEqual(['alignment']);
  });
});

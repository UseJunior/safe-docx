import { describe, expect, test } from 'vitest';
import { parseXml } from '@usejunior/docx-core';
import {
  completeField,
  FIELD_INSTRUCTIONS,
  paragraphWithField,
} from '../testing/ooxml-fixtures.js';
import {
  buildTaggedTreePublication,
  type TaggedTreePublication,
} from './taggedTreeShadow.js';
import { COMPARISON_REVISION_ATTRIBUTE } from './taggedTreeSerializer.js';
import { acceptAllChanges, extractTextWithParagraphs, rejectAllChanges } from './trackChangesAcceptorAst.js';

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const AUTHOR = 'Range Statistics';
const DATE = new Date('2026-08-23T12:00:00Z');

function documentWithBody(body: string): string {
  return `<w:document xmlns:w="${W_NS}"><w:body>${body}</w:body></w:document>`;
}

function paragraph(text: string): string {
  return `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
}

function table(rowTexts: readonly string[]): string {
  return '<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr>'
    + '<w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid>'
    + rowTexts.map((text) =>
    `<w:tr><w:tc><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc></w:tr>`,
    ).join('')
    + '</w:tbl>';
}

function publish(
  originalBody: string,
  revisedBody: string,
  options: Partial<Parameters<typeof buildTaggedTreePublication>[0]> = {},
): TaggedTreePublication {
  return buildTaggedTreePublication({
    originalXml: documentWithBody(originalBody),
    revisedXml: documentWithBody(revisedBody),
    author: AUTHOR,
    date: DATE,
    retainStatisticsMarkers: true,
    ...options,
  });
}

function generatedElements(publication: TaggedTreePublication, localName: string): Element[] {
  return Array.from(parseXml(publication.xml).getElementsByTagName('*'))
    .filter((element) => {
      const classification = element.getAttribute(publication.comparisonRevisionAttribute);
      return (element.namespaceURI === W_NS && element.localName === localName && classification === '1') ||
        classification === localName;
    });
}

function expectRetainedMarkersAndStatsAliasesAgree(
  publication: TaggedTreePublication,
  options: { assertFormatting?: boolean } = {},
): void {
  // A wrapper holding only zero-width boundaries is not a range (#1023).
  const boundaryOnly = (element: Element): boolean => {
    const children = Array.from(element.childNodes);
    return children.length > 0 && children.every((child) => child.nodeType === 1
      && ['bookmarkStart', 'bookmarkEnd', 'commentRangeStart', 'commentRangeEnd', 'permStart', 'permEnd', 'proofErr']
        .includes((child as Element).localName));
  };
  const inserted = generatedElements(publication, 'ins').filter((element) => !boundaryOnly(element));
  const deleted = generatedElements(publication, 'del').filter((element) => !boundaryOnly(element));
  const movedFrom = generatedElements(publication, 'moveFrom');
  const movedTo = generatedElements(publication, 'moveTo');

  expect(publication.stats.insertions).toBe(inserted.length);
  expect(publication.stats.deletions).toBe(deleted.length);
  // Pin both historical aliases to the same final-wrapper source of truth.
  expect(publication.stats.insertedRanges).toBe(inserted.length);
  expect(publication.stats.deletedRanges).toBe(deleted.length);
  expect(publication.serializedRangeStats).toEqual({
    insertedRanges: inserted.length,
    deletedRanges: deleted.length,
    moveFromRanges: movedFrom.length,
    moveToRanges: movedTo.length,
  });
  expect(publication.stats.moveFromRanges).toBe(movedFrom.length);
  expect(publication.stats.moveToRanges).toBe(movedTo.length);
  if (options.assertFormatting !== false) {
    const propertyChanges = generatedElements(publication, 'rPrChange').length
      + generatedElements(publication, 'pPrChange').length;
    expect(publication.stats.formatChanges).toBe(propertyChanges);
  }
}

describe('tagged publication range statistics', () => {
  // This matrix covers serialized insertion, deletion, and move wrappers. The
  // distinct contract for serializer-restorative property markup is tracked by
  // #937 instead of being treated as settled range-stat evidence here.
  test('counts wrappers after word-level refinement splits replacement tokens', () => {
    const publication = publish(
      paragraph('Shared prefix old middle shared suffix.'),
      paragraph('Shared prefix new middle shared suffix.'),
    );
    const publicPublication = publish(
      paragraph('Shared prefix old middle shared suffix.'),
      paragraph('Shared prefix new middle shared suffix.'),
      { retainStatisticsMarkers: false },
    );

    expectRetainedMarkersAndStatsAliasesAgree(publication);
    expect(publication.stats.insertedRanges).toBe(1);
    expect(publication.stats.deletedRanges).toBe(1);
    expect(generatedElements(publication, 'del')[0]!.textContent).toBe('old');
    expect(generatedElements(publication, 'ins')[0]!.textContent).toBe('new');
    expect(publication.comparisonRevisionAttribute).toBe(COMPARISON_REVISION_ATTRIBUTE);
    expect(publicPublication.xml).not.toContain(COMPARISON_REVISION_ATTRIBUTE);
  });

  test('coalesces a contiguous multi-token deletion into one wrapper', () => {
    const publication = publish(
      paragraph('alpha beta gamma delta'),
      paragraph('alpha delta'),
    );

    expectRetainedMarkersAndStatsAliasesAgree(publication);
    expect(publication.stats.insertedRanges).toBe(0);
    expect(publication.stats.deletedRanges).toBe(1);
    expect(publication.stats.deletedAtoms).toBe(4);
    expect(generatedElements(publication, 'del')[0]!.textContent).toBe('beta gamma ');
  });

  test('does not count boundary-only wrappers as ranges (#1023)', () => {
    for (const boundary of [
      {
        name: 'bookmark',
        start: '<w:bookmarkStart w:id="7" w:name="Clause"/>',
        end: '<w:bookmarkEnd w:id="7"/>',
        startLocalName: 'bookmarkStart',
        endLocalName: 'bookmarkEnd',
      },
      {
        name: 'comment',
        start: '<w:commentRangeStart w:id="3"/>',
        end: '<w:commentRangeEnd w:id="3"/>',
        startLocalName: 'commentRangeStart',
        endLocalName: 'commentRangeEnd',
      },
    ] as const) {
      const original = '<w:p><w:r><w:t xml:space="preserve">alpha </w:t></w:r>'
        + boundary.start
        + '<w:r><w:t>beta gamma</w:t></w:r>'
        + boundary.end
        + '<w:r><w:t xml:space="preserve"> omega</w:t></w:r></w:p>';
      const publication = publish(original, paragraph('alpha new omega'));
      const withoutBoundary = publish(
        paragraph('alpha beta gamma omega'),
        paragraph('alpha new omega'),
      );
      const emitted = parseXml(publication.xml);
      const generatedDeletions = generatedElements(publication, 'del');
      const generatedInsertions = generatedElements(publication, 'ins');

      expectRetainedMarkersAndStatsAliasesAgree(publication);
      expect(publication.stats.insertedRanges, boundary.name).toBe(1);
      expect(publication.stats.deletedRanges, boundary.name).toBe(1);
      expect(withoutBoundary.stats.deletedRanges, boundary.name).toBe(1);
      // The boundaries keep wrappers of their own, which show nothing and are
      // not counted as ranges (#1023), so the count equals the control's;
      // #1022 removed the trailing-text churn.
      expect(generatedDeletions.map((element) => element.textContent), boundary.name)
        .toEqual(['', 'beta gamma', '']);
      expect(generatedInsertions[0]!.textContent, boundary.name).toBe('new');
      expect(emitted.getElementsByTagNameNS(W_NS, boundary.startLocalName), boundary.name)
        .toHaveLength(1);
      expect(emitted.getElementsByTagNameNS(W_NS, boundary.endLocalName), boundary.name)
        .toHaveLength(1);
      expect((emitted.getElementsByTagNameNS(W_NS, boundary.startLocalName)[0]!.parentNode as Element).localName)
        .toBe('del');
      expect((emitted.getElementsByTagNameNS(W_NS, boundary.endLocalName)[0]!.parentNode as Element).localName)
        .toBe('del');
    }
  });

  test('reports a property-node range from the emitted property revision', () => {
    const formatted = (property: string) => '<w:p><w:r>'
      + `<w:rPr>${property}</w:rPr><w:t>same words</w:t>`
      + '</w:r></w:p>';
    const publication = publish(formatted('<w:i/>'), formatted('<w:b/>'));
    const propertyChanges = generatedElements(publication, 'rPrChange');

    expectRetainedMarkersAndStatsAliasesAgree(publication);
    expect(publication.stats.formatChanges).toBe(1);
    expect(propertyChanges).toHaveLength(1);
  });

  test('counts split run-property revisions once in the formatting totals (#937)', () => {
    const formatted = (property: string, text: string) => '<w:p><w:r>'
      + `<w:rPr>${property}</w:rPr><w:t>${text}</w:t>`
      + '</w:r></w:p>';
    const publication = publish(
      formatted('<w:i/>', 'alpha beta'),
      formatted('<w:b/>', 'alpha gamma'),
    );

    expectRetainedMarkersAndStatsAliasesAgree(publication, { assertFormatting: false });
    expect(publication.stats.insertedRanges).toBe(1);
    expect(publication.stats.deletedRanges).toBe(1);
    // The retained "alpha " is split into two runs, each with its own
    // w:rPrChange; they are one contiguous format change (#937).
    expect(generatedElements(publication, 'rPrChange')).toHaveLength(2);
    expect(publication.stats.formatChanges).toBe(1);
    expect(publication.stats.formatChangeAtoms).toBe(2);
  });

  test('counts an opaque inline subtree after whole-node wrapping', () => {
    const insertedRuns = '<w:r><w:t>opaque one</w:t></w:r>'
      + '<w:r><w:t> opaque two</w:t></w:r>'
      + '<w:r><w:t> opaque three</w:t></w:r>';
    const opaque = '<w:sdt>'
      + '<w:sdtPr><w:tag w:val="fixture"/></w:sdtPr>'
      + `<w:sdtContent>${insertedRuns}</w:sdtContent>`
      + '</w:sdt>';
    const publication = publish(
      '<w:p><w:r><w:t>stable</w:t></w:r></w:p>',
      `<w:p><w:r><w:t>stable</w:t></w:r>${opaque}</w:p>`,
    );
    const plainRuns = publish(
      '<w:p><w:r><w:t>stable</w:t></w:r></w:p>',
      `<w:p><w:r><w:t>stable</w:t></w:r>${insertedRuns}</w:p>`,
      // Token-minimal on purpose: the contrast needs one range per plain run,
      // which readable-semantic regrouping (the default since #1526) merges.
      { revisionGrouping: 'token-minimal' },
    );
    const emitted = parseXml(publication.xml);

    expectRetainedMarkersAndStatsAliasesAgree(publication);
    expectRetainedMarkersAndStatsAliasesAgree(plainRuns);
    expect(publication.stats.insertedRanges).toBe(1);
    expect(plainRuns.stats.insertedRanges).toBe(3);
    expect(publication.stats.deletedRanges).toBe(0);
    const control = emitted.getElementsByTagNameNS(W_NS, 'sdt')[0]!;
    expect((control.parentNode as Element).localName).toBe('ins');
  });

  test('counts both paragraph-mark and content ranges emitted for a whole paragraph deletion', () => {
    const publication = publish(
      paragraph('stable') + paragraph('deleted paragraph'),
      paragraph('stable'),
    );

    expectRetainedMarkersAndStatsAliasesAgree(publication);
    expect(publication.stats.deletedRanges).toBe(2);
    // Boundary placement no longer invents a formatting revision to
    // compensate for the projector's old following-paragraph style rule.
    expect(generatedElements(publication, 'pPrChange')).toHaveLength(0);
    expect(publication.stats.formatChanges).toBe(0);
    expect(generatedElements(publication, 'del').some((element) =>
      (element.parentNode as Element | null)?.localName === 'rPr',
    )).toBe(true);
    expect(generatedElements(publication, 'del').some((element) =>
      element.getElementsByTagNameNS(W_NS, 'delText').length > 0,
    )).toBe(true);
  });

  test('counts independent row-property and run-content deletion ranges for a whole row', () => {
    const publication = publish(table(['deleted row', 'stable row']), table(['stable row']));
    const deletions = generatedElements(publication, 'del');

    expectRetainedMarkersAndStatsAliasesAgree(publication);
    expect(deletions).toHaveLength(2);
    const rowMarker = deletions.find((element) => (element.parentNode as Element).localName === 'trPr');
    const contentMarker = deletions.find((element) => (element.parentNode as Element).localName === 'p');
    expect((rowMarker?.parentNode?.parentNode as Element).localName).toBe('tr');
    expect(contentMarker?.getElementsByTagNameNS(W_NS, 'delText')[0]?.textContent).toBe('deleted row');
  });

  test('excludes preserved same-author prior revisions from comparison counts', () => {
    const priorRevision = (value: string) => '<w:p>'
      + `<w:ins w:id="4" w:author="${AUTHOR}" w:date="2026-08-01T00:00:00Z">`
      + `<w:r><w:t>${value}</w:t></w:r></w:ins>`
      + '</w:p>';
    const publication = publish(priorRevision('old text'), priorRevision('new text'));
    const emitted = parseXml(publication.xml);

    expectRetainedMarkersAndStatsAliasesAgree(publication);
    expect(publication.stats.insertedRanges).toBe(1);
    expect(publication.stats.deletedRanges).toBe(1);
    expect(Array.from(emitted.getElementsByTagNameNS(W_NS, 'ins')).filter((element) =>
      element.getAttributeNS(W_NS, 'author') === AUTHOR &&
          !element.hasAttribute(publication.comparisonRevisionAttribute),
      )).toHaveLength(1);
    expect(emitted.getElementsByTagNameNS(W_NS, 'ins').length)
      .toBe(2);
  });

  test('counts wrappers after complex-field controls force atomic replacement', () => {
    const publication = publish(
      paragraphWithField('Pages: ', completeField(FIELD_INSTRUCTIONS.PAGE, '1'), '.'),
      paragraphWithField('Pages: ', completeField(FIELD_INSTRUCTIONS.NUMPAGES, '3'), '.'),
    );
    const emitted = parseXml(publication.xml);

    expectRetainedMarkersAndStatsAliasesAgree(publication);
    expect(publication.stats.insertedRanges).toBe(1);
    expect(publication.stats.deletedRanges).toBe(1);
    expect(generatedElements(publication, 'del')[0]!
      .getElementsByTagNameNS(W_NS, 'fldChar')).toHaveLength(3);
    expect(emitted.getElementsByTagNameNS(W_NS, 'fldChar')).toHaveLength(6);
    expect(Array.from(emitted.getElementsByTagNameNS(W_NS, 'fldChar')).filter((field) =>
      field.getAttributeNS(W_NS, 'fldCharType') === 'begin',
    )).toHaveLength(2);
  });

  test('reports balanced move ranges from the serialized move wrappers', () => {
    const publication = publish(
      paragraph('this complete paragraph moves away') + paragraph('stable paragraph'),
      paragraph('stable paragraph') + paragraph('this complete paragraph moves away'),
    );

    expectRetainedMarkersAndStatsAliasesAgree(publication);
    // Each endpoint contributes its content wrapper plus either a move
    // paragraph marker or a terminal break revision classified to that move.
    expect(publication.serializedRangeStats.moveFromRanges).toBe(2);
    expect(publication.serializedRangeStats.moveToRanges).toBe(2);
    // The public stats surface the move without double-counting it as an
    // insertion or deletion (#940).
    expect(publication.stats).toMatchObject({
      moves: 1,
      movedParagraphs: 1,
      moveFromRanges: 2,
      moveToRanges: 2,
      insertions: 0,
      deletions: 0,
      insertedRanges: 0,
      deletedRanges: 0,
      insertedAtoms: 0,
      deletedAtoms: 0,
      modifiedParagraphs: 0,
    });
  });

  test('reports a move and an unrelated edit separately', () => {
    const moved = 'this complete paragraph moves away to a new place';
    const publication = publish(
      paragraph(moved) + paragraph('stable paragraph one') + paragraph('stable paragraph two'),
      paragraph('stable paragraph one') + paragraph('stable paragraph two changed') + paragraph(moved),
    );

    expectRetainedMarkersAndStatsAliasesAgree(publication);
    expect(publication.stats).toMatchObject({
      moves: 1,
      movedParagraphs: 1,
      moveFromRanges: 2,
      moveToRanges: 2,
      insertedRanges: 1,
      deletedRanges: 0,
      modifiedParagraphs: 1,
    });
    expect(generatedElements(publication, 'ins')[0]!.textContent).toBe(' changed');
  });

  test('reports a move alongside a paragraph split', () => {
    const moved = 'this complete paragraph moves away to a new place';
    const publication = publish(
      paragraph(moved) + paragraph('stable first sentence. stable second sentence') + paragraph('stable tail'),
      paragraph('stable first sentence.') + paragraph('stable second sentence') + paragraph('stable tail')
        + paragraph(moved),
    );
    const emitted = parseXml(publication.xml);

    expectRetainedMarkersAndStatsAliasesAgree(publication);
    expect(publication.stats).toMatchObject({ moves: 1, movedParagraphs: 1, moveFromRanges: 2, moveToRanges: 2 });
    // The split's inserted paragraph mark still counts as an insertion and is
    // not attributed to the move.
    expect(publication.stats.insertedRanges).toBeGreaterThan(0);
    expect(emitted.getElementsByTagNameNS(W_NS, 'moveFrom')).toHaveLength(1);
    expect(emitted.getElementsByTagNameNS(W_NS, 'moveTo')).toHaveLength(1);
  });

  test('does not take a relocated w:lastRenderedPageBreak for a move', () => {
    // Where Word last ended a page is not content, so it is never a move candidate.
    const publication = publish(
      '<w:p><w:r><w:lastRenderedPageBreak/><w:t>first stable paragraph</w:t></w:r></w:p>'
        + paragraph('second stable paragraph'),
      paragraph('first stable paragraph')
        + '<w:p><w:r><w:lastRenderedPageBreak/><w:t>second stable paragraph</w:t></w:r></w:p>',
    );

    expect(publication.moves).toHaveLength(0);
    expectRetainedMarkersAndStatsAliasesAgree(publication);
    expect(publication.stats).toMatchObject({ moves: 0, movedParagraphs: 0, moveFromRanges: 0, moveToRanges: 0 });
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.5.2.38
  test('does not count a move for content control properties, which are never written as moved', () => {
    // The properties pair as a move, but no revision may hold them: they are
    // written live and reported as an unrepresented change.
    const properties = '<w:sdtPr><w:alias w:val="Party"/><w:tag w:val="party"/></w:sdtPr>';
    const control = (text: string, held = ''): string =>
      `<w:p><w:sdt>${held}<w:sdtContent><w:r><w:t>${text}</w:t></w:r></w:sdtContent></w:sdt></w:p>`;
    const publication = publish(
      control('first control', properties) + control('second control'),
      control('first control') + control('second control', properties),
    );

    expect(publication.moves).toHaveLength(1);
    expect(generatedElements(publication, 'moveFromRangeStart')).toHaveLength(0);
    expect(publication.stats).toMatchObject({ moves: 0, movedParagraphs: 0, moveFromRanges: 0, moveToRanges: 0 });
  });

  test('counts a generated move once beside a preserved input move of the same name', () => {
    // The input already carries a tracked move named like a generated one.
    const priorMove = '<w:p><w:moveFromRangeStart w:id="1" w:name="taggedMove1" w:author="Prior" w:date="2026-01-01T00:00:00Z"/>'
      + '<w:moveFrom w:id="2" w:author="Prior" w:date="2026-01-01T00:00:00Z"><w:r><w:t>prior moved text</w:t></w:r></w:moveFrom>'
      + '<w:moveFromRangeEnd w:id="1"/></w:p>'
      + '<w:p><w:moveToRangeStart w:id="3" w:name="taggedMove1" w:author="Prior" w:date="2026-01-01T00:00:00Z"/>'
      + '<w:moveTo w:id="4" w:author="Prior" w:date="2026-01-01T00:00:00Z"><w:r><w:t>prior moved text</w:t></w:r></w:moveTo>'
      + '<w:moveToRangeEnd w:id="3"/></w:p>';
    const moved = 'this complete paragraph moves away to a new place';
    const publication = publish(
      priorMove + paragraph(moved) + paragraph('stable paragraph'),
      priorMove + paragraph('stable paragraph') + paragraph(moved),
    );

    expect(publication.moves.map((move) => move.name)).toEqual(['taggedMove1']);
    expect(publication.stats).toMatchObject({ moves: 1, movedParagraphs: 1, moveFromRanges: 2, moveToRanges: 2 });
  });

  test('allocates move range IDs around sparse input IDs', () => {
    // Input IDs 3/4 (and 8/9) leave 1 as the first free ID; generated range
    // IDs must still skip 3 and 4 rather than counting up into them.
    const priorMove = '<w:p><w:moveFromRangeStart w:id="3" w:name="taggedMove2" w:author="Prior" w:date="2026-01-01T00:00:00Z"/>'
      + '<w:moveFrom w:id="8" w:author="Prior" w:date="2026-01-01T00:00:00Z"><w:r><w:t>prior moved text</w:t></w:r></w:moveFrom>'
      + '<w:moveFromRangeEnd w:id="3"/></w:p>'
      + '<w:p><w:moveToRangeStart w:id="4" w:name="taggedMove2" w:author="Prior" w:date="2026-01-01T00:00:00Z"/>'
      + '<w:moveTo w:id="9" w:author="Prior" w:date="2026-01-01T00:00:00Z"><w:r><w:t>prior moved text</w:t></w:r></w:moveTo>'
      + '<w:moveToRangeEnd w:id="4"/></w:p>';
    const moved = ['this complete paragraph moves away to a new place', 'another whole clause relocates along with it'];
    const stable = paragraph('first stable paragraph') + paragraph('second stable paragraph') + paragraph('third stable paragraph');
    const publication = publish(
      priorMove + moved.map(paragraph).join('') + stable,
      priorMove + stable + moved.map(paragraph).join(''),
    );
    const emitted = parseXml(publication.xml);
    const rangeIds = ['moveFromRangeStart', 'moveToRangeStart'].flatMap((localName) =>
      Array.from(emitted.getElementsByTagNameNS(W_NS, localName)).map((start) => start.getAttributeNS(W_NS, 'id')));

    expect(publication.moves).toHaveLength(2);
    expect(publication.moves.flatMap((move) => [move.sourceRangeId, move.destinationRangeId]))
      .not.toEqual(expect.arrayContaining([3]));
    expect(publication.moves.flatMap((move) => [move.sourceRangeId, move.destinationRangeId]))
      .not.toEqual(expect.arrayContaining([4]));
    expect(new Set(rangeIds).size).toBe(rangeIds.length);
    expect(publication.stats).toMatchObject({ moves: 2, movedParagraphs: 2, moveFromRanges: 4, moveToRanges: 4 });
  });

  /**
   * The exact low-gap shape from #1057: preserved move range ids 1 and 3 and
   * wrapper ids 4 and 5. The lowest free id is 2, and a monotonic allocator
   * counting up from it would hand out 3 again and duplicate a range end.
   * @see https://github.com/UseJunior/safe-docx/issues/1057
   */
  test('allocates move range IDs around the low-gap ids 1 and 3 with exact projections', () => {
    const priorMove = '<w:p><w:moveFromRangeStart w:id="1" w:name="priorMove" w:author="Prior" w:date="2026-01-01T00:00:00Z"/>'
      + '<w:moveFrom w:id="4" w:author="Prior" w:date="2026-01-01T00:00:00Z"><w:r><w:t>prior moved text</w:t></w:r></w:moveFrom>'
      + '<w:moveFromRangeEnd w:id="1"/></w:p>'
      + '<w:p><w:moveToRangeStart w:id="3" w:name="priorMove" w:author="Prior" w:date="2026-01-01T00:00:00Z"/>'
      + '<w:moveTo w:id="5" w:author="Prior" w:date="2026-01-01T00:00:00Z"><w:r><w:t>prior moved text</w:t></w:r></w:moveTo>'
      + '<w:moveToRangeEnd w:id="3"/></w:p>';
    const moved = 'this complete paragraph moves away to a new place';
    const originalBody = priorMove + paragraph(moved) + paragraph('first stable paragraph') + paragraph('second stable paragraph');
    const revisedBody = priorMove + paragraph('first stable paragraph') + paragraph('second stable paragraph') + paragraph(moved);
    const publication = publish(originalBody, revisedBody);
    const emitted = parseXml(publication.xml);
    const ids = (localName: string) =>
      Array.from(emitted.getElementsByTagNameNS(W_NS, localName)).map((element) => element.getAttributeNS(W_NS, 'id'));
    const starts = [...ids('moveFromRangeStart'), ...ids('moveToRangeStart')];
    const ends = [...ids('moveFromRangeEnd'), ...ids('moveToRangeEnd')];

    // One generated move; its range ids avoid every preserved id (1, 3, 4, 5).
    expect(publication.moves).toHaveLength(1);
    const generated = publication.moves.flatMap((move) => [move.sourceRangeId, move.destinationRangeId]);
    expect(generated.filter((id) => [1, 3, 4, 5].includes(id))).toEqual([]);
    expect(new Set(starts).size).toBe(starts.length);
    expect([...ends].sort()).toEqual([...starts].sort());
    expect(extractTextWithParagraphs(acceptAllChanges(publication.xml)))
      .toBe(extractTextWithParagraphs(acceptAllChanges(documentWithBody(revisedBody))));
    expect(extractTextWithParagraphs(rejectAllChanges(publication.xml)))
      .toBe(extractTextWithParagraphs(rejectAllChanges(documentWithBody(originalBody))));
  });

  test('reports zero moves when move detection is disabled', () => {
    const moved = 'this complete paragraph moves away to a new place';
    const publication = publish(
      paragraph(moved) + paragraph('stable paragraph'),
      paragraph('stable paragraph') + paragraph(moved),
      { detectMoves: false },
    );

    expectRetainedMarkersAndStatsAliasesAgree(publication);
    expect(publication.stats).toMatchObject({ moves: 0, movedParagraphs: 0, moveFromRanges: 0, moveToRanges: 0 });
    expect(publication.stats.insertedRanges).toBeGreaterThan(0);
    expect(publication.stats.deletedRanges).toBeGreaterThan(0);
  });
});

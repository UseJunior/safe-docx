import { recordDegradations } from '../degradations.js';
import { describe, expect, test } from 'vitest';
import { XMLSerializer } from '@xmldom/xmldom';
import { parseXml, validateBookmarkIntegrity, validateFieldStructure } from '@usejunior/docx-core';
import { verifyMoveRelations, verifyTaggedTree, type TaggedMoveRelation, type TaggedNode } from './taggedTree.js';
import {
  constructTaggedTree,
  globallyPairCandidates,
  verifyGlobalEqualContentInvariant,
} from './taggedTreeConstruction.js';
import { createPreservePlan, serializeTaggedTree, verifySerializedMoveRanges } from './taggedTreeSerializer.js';
import { acceptAllChanges, rejectAllChanges } from './trackChangesAcceptorAst.js';
import { moveBalanceIssues } from '../integration/strategy-differential-harness.js';

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

function body(paragraphs: readonly string[]): Element {
  return parseXml(
    `<w:document xmlns:w="${W_NS}"><w:body>${paragraphs.map((text) =>
      `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`).join('')}</w:body></w:document>`,
  ).getElementsByTagNameNS(W_NS, 'body')[0]!;
}

function resolvedText(xml: string): string {
  return parseXml(xml).documentElement.textContent ?? '';
}

function documentWithBody(bodyXml: string): Element {
  return parseXml(`<w:document xmlns:w="${W_NS}"><w:body>${bodyXml}</w:body></w:document>`).documentElement;
}

function serializedReorderedMove(): string {
  const original = body(['A', 'B']);
  const revised = body(['B', 'A']);
  const result = constructTaggedTree(original, revised);
  return serializeTaggedTree(
    result.tree,
    createPreservePlan(original, revised, result.tree, {
      author: 'Comparator', date: '2026-08-14T12:00:00Z',
    }),
    { moves: result.moves },
  );
}

type SerializedMoveRelation = Parameters<typeof verifySerializedMoveRanges>[1][number];

function verifierRelation(
  name = 'move1',
  sourceRangeId = 10,
  destinationRangeId = 20,
): SerializedMoveRelation {
  return { name, sourceRangeId, destinationRangeId } as SerializedMoveRelation;
}

function verifierDocument(content: string): string {
  return `<w:document xmlns:w="${W_NS}"><w:body><w:p>${content}</w:p></w:body></w:document>`;
}

const rangeStart = (direction: 'From' | 'To', id: number, name = 'move1', attribution = true): string =>
  `<w:move${direction}RangeStart w:id="${id}" w:name="${name}"${
    attribution ? ' w:author="Comparator" w:date="2026-08-14T12:00:00Z"' : ''}/>`;
const rangeEnd = (direction: 'From' | 'To', id: number, extra = ''): string =>
  `<w:move${direction}RangeEnd w:id="${id}"${extra}/>`;
const moveWrapper = (direction: 'From' | 'To', id: number, text = 'moved'): string =>
  `<w:move${direction} w:id="${id}" w:author="Comparator" w:date="2026-08-14T12:00:00Z">` +
  `<w:r><w:t>${text}</w:t></w:r></w:move${direction}>`;

describe('serialized move range verifier', () => {
  const relation = verifierRelation();
  const validOtherDirection = rangeStart('To', 20) + moveWrapper('To', 22) + rangeEnd('To', 20);

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.21
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.22
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.23
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.24
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.25
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.26
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.27
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.28
  test('reports missing start attribution', () => {
    const xml = verifierDocument(
      rangeStart('From', 10, 'move1', false) + moveWrapper('From', 11) + rangeEnd('From', 10) +
      validOtherDirection,
    );
    expect(verifySerializedMoveRanges(xml, [relation]))
      .toContain('move1 from range start lacks attribution');
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.21
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.22
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.23
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.24
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.25
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.26
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.27
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.28
  test('reports an illegal range-end name', () => {
    const xml = verifierDocument(
      rangeStart('From', 10) + moveWrapper('From', 11) + rangeEnd('From', 10, ' w:name="move1"') +
      validOtherDirection,
    );
    expect(verifySerializedMoveRanges(xml, [relation]))
      .toContain('move1 from range end has an illegal name');
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.21
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.22
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.23
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.24
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.25
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.26
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.27
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.28
  test('does not count a paragraph-mark move as enclosed content', () => {
    const paragraphMark = '<w:pPr><w:rPr>' +
      '<w:moveFrom w:id="11" w:author="Comparator" w:date="2026-08-14T12:00:00Z"/>' +
      '</w:rPr></w:pPr>';
    const xml = verifierDocument(
      rangeStart('From', 10) + paragraphMark + rangeEnd('From', 10) + validOtherDirection,
    );
    expect(verifySerializedMoveRanges(xml, [relation]))
      .toContain('moveFrom:10:range-without-content');
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.21
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.22
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.23
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.24
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.25
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.26
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.27
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.28
  test('reports a revision wrapper and range ID collision', () => {
    const xml = verifierDocument(
      rangeStart('From', 10) + moveWrapper('From', 10) + rangeEnd('From', 10) + validOtherDirection,
    );
    expect(verifySerializedMoveRanges(xml, [relation]))
      .toContain('moveFrom revision wrapper reuses a move range id');
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.21
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.22
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.23
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.24
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.25
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.26
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.27
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.28
  test('reports overlapping same-direction move containers', () => {
    const second = verifierRelation('move2', 30, 40);
    const xml = verifierDocument(
      rangeStart('From', 10) + rangeStart('From', 30, 'move2') +
      moveWrapper('From', 11, 'first') + rangeEnd('From', 10) +
      moveWrapper('From', 31, 'second') + rangeEnd('From', 30) +
      validOtherDirection +
      rangeStart('To', 40, 'move2') + moveWrapper('To', 41) + rangeEnd('To', 40),
    );
    expect(verifySerializedMoveRanges(xml, [relation, second]))
      .toContain('from move ranges cross or close out of order');
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.21
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.22
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.23
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.24
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.25
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.26
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.27
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.28
  test('accepts independently paired source and destination ranges that interleave', () => {
    const xml = verifierDocument(
      rangeStart('From', 10) + moveWrapper('From', 11) +
      rangeStart('To', 20) + rangeEnd('From', 10) +
      moveWrapper('To', 22) + rangeEnd('To', 20),
    );
    expect(verifySerializedMoveRanges(xml, [relation])).toEqual([]);
  });
});

describe('complete tagged-tree construction', () => {
  test('constructs projection-isomorphic trees for insertion, deletion, and replacement', () => {
    const original = body(['A', 'B', 'C']);
    const revised = body(['A', 'new B', 'C', 'D']);
    const result = constructTaggedTree(original, revised);
    expect(verifyTaggedTree(original, revised, result.tree)).toEqual([]);
    expect(verifyGlobalEqualContentInvariant(result.tree, result.moves)).toEqual([]);
  });

  test('aligns similar paragraphs before constructing run-level replacements', () => {
    const original = body(['stable anchor', 'the agreement applies to old assets', 'final anchor']);
    const revised = body(['stable anchor', 'the agreement applies to revised assets and liabilities', 'final anchor']);
    const result = constructTaggedTree(original, revised);
    const paragraph = result.tree.children[1];
    expect(paragraph?.tag).toBe('both');
    expect(paragraph?.children.some((child) => child.tag === 'original')).toBe(true);
    expect(paragraph?.children.some((child) => child.tag === 'revised')).toBe(true);
    expect(verifyTaggedTree(original, revised, result.tree)).toEqual([]);
  });

  test('does not create property deltas for indentation-only XML whitespace', () => {
    const original = documentWithBody('<w:p><w:pPr>\n  <w:pStyle w:val="Heading3"/>\n</w:pPr><w:r><w:t>same</w:t></w:r></w:p>');
    const revised = documentWithBody('<w:p><w:pPr><w:pStyle w:val="Heading3"/></w:pPr><w:r><w:t>same</w:t></w:r></w:p>');
    const result = constructTaggedTree(original, revised);
    const paragraph = result.tree.children[0];
    expect(paragraph?.tag === 'both' ? paragraph.propertyDelta : undefined).toBeUndefined();
    const output = serializeTaggedTree(result.tree, createPreservePlan(original, revised, result.tree, {
      author: 'Comparator', date: '2026-08-14T12:00:00Z',
    }));
    expect(output).not.toMatch(/<w:(?:ins|del)[^>]*>\s*<w:pPr[ >]/);
  });

  test(
    'classifies reordered equal subtrees as explicit moves rather than unrelated del/ins',
    async () => {
      const original = body(['A', 'B']);
      const revised = body(['B', 'A']);
      let result!: ReturnType<typeof constructTaggedTree>;

      result = constructTaggedTree(original, revised);
      expect(verifyTaggedTree(original, revised, result.tree)).toEqual([]);
      expect(result.tree.children.some((child) => child.tag === 'both')).toBe(true);
      expect(result.moves).toHaveLength(1);
      expect(verifyGlobalEqualContentInvariant(result.tree, result.moves)).toEqual([]);
    },
  );

  test('past the fuzzy-move candidate cap only exact moves are kept, and the cap is reported', async () => {
    const original = body([
      'Stable opening anchor remains unchanged.',
      'Exact moved clause remains stable and intact.',
      'Supplier shall deliver quarterly reports to buyer promptly.',
      'Stable closing anchor remains unchanged.',
    ]);
    const revised = body([
      'Stable opening anchor remains unchanged.',
      'Stable closing anchor remains unchanged.',
      'Exact moved clause remains stable and intact.',
      'Supplier shall deliver all quarterly reports to buyer promptly.',
    ]);
    const { result, diagnostics } = await recordDegradations('word/document.xml', async () => constructTaggedTree(original, revised, {
      moveSimilarityThreshold: 0.8,
      moveMinimumWordCount: 5,
      maxFuzzyMoveAssignmentCells: 0,
    }));
    expect(result.moves.map((move) => move.source.node.textContent)).toEqual(['Exact moved clause remains stable and intact.']);
    expect(diagnostics?.degradations.map((degradation) => degradation.kind)).toContain('fuzzyMoveCandidatesCapped');
  });

  test('the fuzzy-move cap counts the assignment table, dummy columns included', async () => {
    // Two unpaired sources and one unpaired destination: 2 score pairs, but a
    // 2 × (1 + 2) = 6-cell assignment table.
    const original = body([
      'Opening anchor stays in place.',
      'Supplier shall deliver quarterly reports to buyer promptly.',
      'Buyer shall pay every invoice within thirty days.',
      'Closing anchor stays in place.',
    ]);
    const revised = body([
      'Opening anchor stays in place.',
      'Closing anchor stays in place.',
      'Supplier shall deliver monthly reports to buyer promptly.',
    ]);
    const kinds = async (cells: number) => (await recordDegradations('word/document.xml', async () => constructTaggedTree(original, revised, {
      moveSimilarityThreshold: 0.5, moveMinimumWordCount: 5, maxFuzzyMoveAssignmentCells: cells,
    }))).diagnostics?.degradations.map((degradation) => degradation.kind) ?? [];
    expect(await kinds(5)).toContain('fuzzyMoveCandidatesCapped');
    expect(await kinds(6)).not.toContain('fuzzyMoveCandidatesCapped');
  });

  test('certifies move endpoint membership and unique direction IDs', () => {
    const original = body(['A', 'B']);
    const revised = body(['B', 'A']);
    const result = constructTaggedTree(original, revised);
    expect(verifyMoveRelations(result.moves, result.tree)).toEqual([]);
    expect(result.moves[0]?.sourceRangeId).not.toBe(result.moves[0]?.destinationRangeId);
  });

  test(
    'binds an exact relocation before assigning a similar residual relocation',
    () => {
      const original = body([
        'Stable opening anchor remains unchanged.',
        'Exact moved clause remains stable and intact.',
        'Supplier shall deliver quarterly reports to buyer promptly.',
        'Stable closing anchor remains unchanged.',
      ]);
      const revised = body([
        'Stable opening anchor remains unchanged.',
        'Stable closing anchor remains unchanged.',
        'Exact moved clause remains stable and intact.',
        'Supplier shall deliver all quarterly reports to buyer promptly.',
      ]);
      const result = constructTaggedTree(original, revised, {
        moveSimilarityThreshold: 0.8,
        moveMinimumWordCount: 5,
      });
      expect(result.moves).toHaveLength(2);
      expect(result.moves[0]?.source.node.textContent).toBe(
        'Exact moved clause remains stable and intact.',
      );
      expect(result.moves[0]?.destination.node.textContent).toBe(
        'Exact moved clause remains stable and intact.',
      );
      expect(result.moves[1]?.source.node.textContent).toContain('quarterly reports');
      expect(result.moves[1]?.destination.node.textContent).toContain('all quarterly reports');
      const output = serializeTaggedTree(
        result.tree,
        createPreservePlan(original, revised, result.tree, {
          author: 'Comparator', date: '2026-08-17T12:00:00Z',
        }),
        { moves: result.moves },
      );
      expect(verifySerializedMoveRanges(output, result.moves)).toEqual([]);
      expect(resolvedText(rejectAllChanges(output))).toBe(original.textContent);
      expect(resolvedText(acceptAllChanges(output))).toBe(revised.textContent);
    },
  );

  test(
    'chooses the maximum-weight assignment instead of consuming the first local best match',
    () => {
      expect(globallyPairCandidates([
        [0.9, 0.8],
        [0.85, undefined],
      ])).toEqual([
        [0, 1],
        [1, 0],
      ]);
      expect(globallyPairCandidates([
        [0.8, 0.8],
        [0.8, 0.8],
      ])).toEqual(globallyPairCandidates([
        [0.8, 0.8],
        [0.8, 0.8],
      ]));
      // Rows and columns with no eligible score cannot pair; skipping them must
      // not change the pairs chosen or the indices they are reported under.
      expect(globallyPairCandidates([
        [undefined, undefined, undefined],
        [0.9, undefined, 0.8],
        [undefined, undefined, undefined],
        [0.85, undefined, undefined],
      ])).toEqual([
        [1, 2],
        [3, 0],
      ]);
      expect(globallyPairCandidates([[undefined, undefined], [undefined, undefined]])).toEqual([]);
    },
  );

  test(
    'keeps a similar in-place paragraph rewrite as ordinary insertion and deletion ranges',
    () => {
      const original = body(['The supplier delivers detailed monthly reports to the purchaser.']);
      const revised = body(['The supplier delivers detailed quarterly reports to the purchaser.']);
      const result = constructTaggedTree(original, revised, {
        moveSimilarityThreshold: 0.1,
        moveMinimumWordCount: 1,
      });
      expect(result.tree.children[0]?.tag).toBe('both');
      expect(result.moves).toEqual([]);
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.21
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.22
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.23
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.24
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.25
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.26
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.27
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.28
  test('keeps resegmented runs in text-identical paragraphs out of global moves (#1414)', () => {
    for (const terms of [['Alpha', 'Bravo'], ['Alpha', 'Alpha']]) {
      for (const splitSource of [false, true]) {
        const paragraph = (term: string, revised: boolean): string => '<w:p>'
          + (revised || splitSource
            ? `<w:r><w:t>“</w:t></w:r><w:r>${revised ? '<w:rPr><w:u w:val="single"/></w:rPr>' : ''}<w:t>${term}</w:t></w:r><w:r><w:t>” has the meaning given in the preamble.</w:t></w:r>`
            : `<w:r><w:t>“${term}” has the meaning given in the preamble.</w:t></w:r>`)
          + '</w:p>';
        const original = documentWithBody(terms.map((term) => paragraph(term, false)).join(''));
        const revised = documentWithBody(terms.map((term) => paragraph(term, true)).join(''));
        const result = constructTaggedTree(original, revised);
        expect(result.moves).toEqual([]);
        const output = serializeTaggedTree(result.tree, createPreservePlan(original, revised, result.tree, {
          author: 'Comparator', date: '2026-11-11T00:00:00Z',
        }), { moves: result.moves });
        expect(output).toContain('<w:rPrChange');
        expect(output).not.toMatch(/<w:(?:ins|del|moveFrom|moveTo)(?:\s|>)/u);
        expect(resolvedText(acceptAllChanges(output))).toBe(revised.textContent);
        expect(resolvedText(rejectAllChanges(output))).toBe(original.textContent);
      }
    }
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.21
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.22
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.23
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.24
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.25
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.26
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.27
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.28
  test('still detects non-text runs moved between text-identical paragraph pairs', () => {
    for (const [localName, content] of [
      ['sym', '<w:sym w:font="Wingdings" w:char="F0FC"/>'],
      ['br', '<w:br w:type="page"/>'],
      ['drawing', '<w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><wp:docPr id="1" name="Picture 1"/></wp:inline></w:drawing>'],
    ]) {
      const first = '<w:r><w:t>First paragraph text.</w:t></w:r>';
      const second = '<w:r><w:t>Second paragraph text.</w:t></w:r>';
      const moved = `<w:r>${content}</w:r>`;
      const original = documentWithBody(`<w:p>${first}${moved}</w:p><w:p>${second}</w:p>`);
      const revised = documentWithBody(`<w:p>${first}</w:p><w:p>${second}${moved}</w:p>`);
      const result = constructTaggedTree(original, revised);
      expect(result.moves).toHaveLength(1);
      const output = serializeTaggedTree(result.tree, createPreservePlan(original, revised, result.tree, {
        author: 'Comparator', date: '2026-11-11T00:00:00Z',
      }), { moves: result.moves });
      for (const [projection, owner] of [[acceptAllChanges(output), 1], [rejectAllChanges(output), 0]] as const) {
        const paragraphs = parseXml(projection).getElementsByTagNameNS(W_NS, 'p');
        expect(paragraphs[owner]!.getElementsByTagNameNS(W_NS, localName!).length).toBe(1);
        expect(paragraphs[1 - owner]!.getElementsByTagNameNS(W_NS, localName!).length).toBe(0);
      }
    }
  });

  test('honors fuzzy move threshold, minimum word count, and case behavior', () => {
    const original = body([
      'Opening anchor remains unchanged.',
      'ALPHA BETA GAMMA DELTA EPSILON',
      'Closing anchor remains unchanged.',
    ]);
    const revised = body([
      'Opening anchor remains unchanged.',
      'Closing anchor remains unchanged.',
      'alpha beta gamma delta epsilon zeta',
    ]);
    expect(constructTaggedTree(original, revised, {
      moveSimilarityThreshold: 0.8,
      moveMinimumWordCount: 5,
      caseInsensitiveMove: true,
    }).moves).toHaveLength(1);
    expect(constructTaggedTree(original, revised, {
      moveSimilarityThreshold: 0.8,
      moveMinimumWordCount: 5,
      caseInsensitiveMove: false,
    }).moves).toHaveLength(0);
    expect(constructTaggedTree(original, revised, {
      moveSimilarityThreshold: 0.8,
      moveMinimumWordCount: 7,
      caseInsensitiveMove: true,
    }).moves).toHaveLength(0);
  });

  test('leaves relocated block containers unpaired and remains stable for repeated similar blocks', () => {
    const nested = (text: string) => '<w:sdt><w:sdtContent>'
      + `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`
      + '</w:sdtContent></w:sdt>';
    const originalNested = parseXml(`<w:body xmlns:w="${W_NS}">`
      + nested('Nested moved clause has enough stable words here')
      + '<w:p><w:r><w:t>Stable closing anchor</w:t></w:r></w:p></w:body>').documentElement;
    const revisedNested = parseXml(`<w:body xmlns:w="${W_NS}">`
      + '<w:p><w:r><w:t>Stable closing anchor</w:t></w:r></w:p>'
      + nested('Nested moved clause has enough stable words now')
      + '</w:body>');
    const nestedResult = constructTaggedTree(originalNested, revisedNested.documentElement, {
      moveMinimumWordCount: 5,
      moveSimilarityThreshold: 0.7,
    });
    // No revision particle can wrap a block w:sdt, so a relocated one is a
    // tracked deletion and insertion of its content, never a move (#1386).
    expect(nestedResult.moves).toHaveLength(0);

    const repeatedOriginalXml = [
      'Opening anchor remains unchanged.',
      'Alpha beta gamma delta first repeated clause.',
      'Alpha beta gamma delta second repeated clause.',
      'Closing anchor remains unchanged.',
    ];
    const repeatedRevisedXml = [
      'Opening anchor remains unchanged.',
      'Closing anchor remains unchanged.',
      'Alpha beta gamma delta first revised clause.',
      'Alpha beta gamma delta second revised clause.',
    ];
    const summarize = () => constructTaggedTree(
      body(repeatedOriginalXml),
      body(repeatedRevisedXml),
      { moveMinimumWordCount: 5, moveSimilarityThreshold: 0.7 },
    ).moves.map((move) => ({
      source: move.source.node.textContent,
      destination: move.destination.node.textContent,
      name: move.name,
      sourceRangeId: move.sourceRangeId,
      destinationRangeId: move.destinationRangeId,
    }));
    expect(summarize()).toEqual(summarize());
    expect(summarize()).toHaveLength(2);
  });

  test('excludes fields, ranges, tables, text boxes, notes, and preserved moves from fuzzy pairing', () => {
    const movedStory = (unsafe: string): [Element, Element] => [
      parseXml(`<w:body xmlns:w="${W_NS}">${unsafe}`
        + '<w:p><w:r><w:t>Stable closing anchor</w:t></w:r></w:p></w:body>').documentElement,
      parseXml(`<w:body xmlns:w="${W_NS}">`
        + '<w:p><w:r><w:t>Stable closing anchor</w:t></w:r></w:p>'
        + `${unsafe.replace('original', 'revised')}</w:body>`).documentElement,
    ];
    const cases: Array<[string, string]> = [
      ['field', '<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText>original field words here</w:instrText></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>'],
      ['range', '<w:p><w:moveFromRangeStart w:id="8" w:name="prior"/><w:r><w:t>original range words remain here</w:t></w:r><w:moveFromRangeEnd w:id="8"/></w:p>'],
      ['table', '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>original table words remain here</w:t></w:r></w:p></w:tc></w:tr></w:tbl>'],
      ['text box', '<w:p><w:r><w:drawing><w:txbxContent><w:p><w:r><w:t>original text box words remain here</w:t></w:r></w:p></w:txbxContent></w:drawing></w:r></w:p>'],
      ['preserved move', '<w:p><w:moveFrom w:id="9" w:author="Prior"><w:r><w:t>original preserved move words here</w:t></w:r></w:moveFrom></w:p>'],
    ];
    for (const [name, unsafe] of cases) {
      const [original, revised] = movedStory(unsafe);
      expect(constructTaggedTree(original, revised, {
        moveMinimumWordCount: 1,
        moveSimilarityThreshold: 0.1,
      }).moves, name).toEqual([]);
    }
    const equalTable = cases.find(([name]) => name === 'table')![1];
    const equalOriginal = parseXml(`<w:body xmlns:w="${W_NS}">${equalTable}`
      + '<w:p><w:r><w:t>Stable closing anchor</w:t></w:r></w:p></w:body>').documentElement;
    const equalRevised = parseXml(`<w:body xmlns:w="${W_NS}">`
      + '<w:p><w:r><w:t>Stable closing anchor</w:t></w:r></w:p>'
      + `${equalTable}</w:body>`).documentElement;
    const equalResult = constructTaggedTree(equalOriginal, equalRevised);
    expect(equalResult.moves).toEqual([]);
    expect(verifyGlobalEqualContentInvariant(equalResult.tree, equalResult.moves)).toEqual([]);
    const originalNote = parseXml(`<w:footnote xmlns:w="${W_NS}" w:id="3">`
      + '<w:p><w:r><w:t>original note words remain here</w:t></w:r></w:p>'
      + '<w:p><w:r><w:t>Stable closing anchor</w:t></w:r></w:p></w:footnote>').documentElement;
    const revisedNote = parseXml(`<w:footnote xmlns:w="${W_NS}" w:id="3">`
      + '<w:p><w:r><w:t>Stable closing anchor</w:t></w:r></w:p>'
      + '<w:p><w:r><w:t>revised note words remain here</w:t></w:r></w:p></w:footnote>').documentElement;
    expect(constructTaggedTree(originalNote, revisedNote, {
      moveMinimumWordCount: 1,
      moveSimilarityThreshold: 0.1,
    }).moves).toEqual([]);
  });

  test('uses rendered numbering identities without serializing virtual labels', () => {
    const numberedParagraph = (text: string) => '<w:p><w:pPr><w:numPr>'
      + '<w:ilvl w:val="0"/><w:numId w:val="1"/>'
      + `</w:numPr></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
    const plainParagraph = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
    const numberingXml = `<w:numbering xmlns:w="${W_NS}">`
      + '<w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0">'
      + '<w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/>'
      + '</w:lvl></w:abstractNum>'
      + '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>'
      + '</w:numbering>';
    // "1. Notices" and an unnumbered "Notices" have the same text; only the
    // rendered list label tells them apart. The revision keeps the unnumbered one.
    const originalDocument = documentWithBody(numberedParagraph('Notices') + plainParagraph('Notices'));
    const revisedDocument = documentWithBody(plainParagraph('Notices'));
    const original = originalDocument.getElementsByTagNameNS(W_NS, 'body')[0]!;
    const revised = revisedDocument.getElementsByTagNameNS(W_NS, 'body')[0]!;
    const [numberedOriginal, plainOriginal] = Array.from(original.getElementsByTagNameNS(W_NS, 'p'));
    const withoutVirtualization = constructTaggedTree(original, revised, {
      detectMoves: false,
      numberingEnabled: false,
      originalNumberingXml: numberingXml,
      revisedNumberingXml: numberingXml,
    });
    expect(withoutVirtualization.tree.children.map((child) => child.tag)).toEqual(['both', 'original']);
    expect(withoutVirtualization.tree.children[0]?.tag === 'both'
      ? withoutVirtualization.tree.children[0].original
      : undefined).toBe(numberedOriginal);

    const result = constructTaggedTree(original, revised, {
      detectMoves: false,
      numberingEnabled: true,
      originalNumberingXml: numberingXml,
      revisedNumberingXml: numberingXml,
    });
    expect(result.tree.children.map((child) => child.tag)).toEqual(['original', 'both']);
    expect(result.tree.children[0]?.tag === 'original' ? result.tree.children[0].node : undefined)
      .toBe(numberedOriginal);
    expect(result.tree.children[1]?.tag === 'both' ? result.tree.children[1].original : undefined)
      .toBe(plainOriginal);
    const output = serializeTaggedTree(
      result.tree,
      createPreservePlan(original, revised, result.tree, {
        author: 'Comparator', date: '2026-08-17T12:00:00Z',
      }),
      { moves: result.moves },
    );
    expect(resolvedText(rejectAllChanges(output))).toBe(original.textContent);
    expect(resolvedText(acceptAllChanges(output))).toBe(revised.textContent);
    expect(output).not.toContain('1:0:1.');
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.21
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.22
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.23
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.24
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.25
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.26
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.27
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.28
  test('balances content wrappers independently from paragraph-mark revisions', () => {
    const document = parseXml(serializedReorderedMove());
    const revisions = Array.from(document.getElementsByTagNameNS(W_NS, 'moveFrom'));
    const mark = Array.from(document.getElementsByTagNameNS(W_NS, 'del'))
      .find((element) => element.parentNode?.nodeName === 'w:rPr')!;
    mark.parentNode!.removeChild(mark);
    const serializer = new XMLSerializer();
    expect(moveBalanceIssues(serializer.serializeToString(document))).toEqual([]);
    const content = revisions.find((element) => element.parentNode?.nodeName === 'w:p')!;
    content.parentNode!.removeChild(content);
    expect(moveBalanceIssues(serializer.serializeToString(document)))
      .toContain('move-wrapper-count-unbalanced');
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.21
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.22
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.23
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.24
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.25
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.26
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.27
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.28
  test('orders moved paragraph marks after preserved insertion marks', () => {
    const paragraph = (value: string) => '<w:p><w:pPr><w:rPr>' +
      '<w:ins w:id="900" w:author="Prior" w:date="2020-01-01T00:00:00Z"/>' +
      `</w:rPr></w:pPr><w:r><w:t>${value}</w:t></w:r></w:p>`;
    const original = documentWithBody(paragraph('A') + paragraph('B'));
    const revised = documentWithBody(paragraph('B') + paragraph('A'));
    const result = constructTaggedTree(original, revised);
    const output = serializeTaggedTree(
      result.tree,
      createPreservePlan(original, revised, result.tree, {
        author: 'Comparator', date: '2026-08-14T12:00:00Z',
      }),
      { moves: result.moves },
    );
    const paragraphMarkProperties = Array.from(parseXml(output).getElementsByTagNameNS(W_NS, 'rPr'))
      .filter((rPr) => rPr.parentNode?.nodeName === 'w:pPr')
      .filter((rPr) => Array.from(rPr.childNodes).some((child) =>
        child.nodeType === 1 && ['moveFrom', 'moveTo'].includes((child as Element).localName)));

    expect(paragraphMarkProperties).toHaveLength(2);
    expect(paragraphMarkProperties.map((rPr) => Array.from(rPr.childNodes)
      .filter((child): child is Element => child.nodeType === 1)
      .map((child) => child.localName))).toEqual([
      ['ins', 'moveFrom'],
      ['ins', 'moveTo'],
    ]);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.21
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.22
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.23
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.24
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.25
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.26
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.27
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.28
  test('retains ordinary text vocabulary in run-level move sources', () => {
    const original = documentWithBody('<w:p><w:r><w:t>Moved words.</w:t></w:r><w:r><w:t>Stable words.</w:t></w:r></w:p>');
    const revised = documentWithBody('<w:p><w:r><w:t>Stable words.</w:t></w:r><w:r><w:t>Moved words.</w:t></w:r></w:p>');
    const originalParagraph = original.getElementsByTagNameNS(W_NS, 'p')[0]!;
    const revisedParagraph = revised.getElementsByTagNameNS(W_NS, 'p')[0]!;
    const originalRuns = Array.from(originalParagraph.getElementsByTagNameNS(W_NS, 'r'));
    const revisedRuns = Array.from(revisedParagraph.getElementsByTagNameNS(W_NS, 'r'));
    const source: TaggedNode & { tag: 'original' } = {
      tag: 'original', node: originalRuns[0]!, children: [], opaque: true,
    };
    const destination: TaggedNode & { tag: 'revised' } = {
      tag: 'revised', node: revisedRuns[1]!, children: [], opaque: true,
    };
    const tree: TaggedNode = {
      tag: 'both', original, revised, children: [{
        tag: 'both', original: originalParagraph, revised: revisedParagraph, children: [
          source,
          { tag: 'both', original: originalRuns[1]!, revised: revisedRuns[0]!, children: [], opaque: true },
          destination,
        ],
      }],
    };
    const moves: TaggedMoveRelation[] = [{
      source, destination, name: 'move1', sourceRangeId: 10, destinationRangeId: 20,
    }];
    const output = serializeTaggedTree(
      tree,
      createPreservePlan(original, revised, tree, {
        author: 'Comparator', date: '2026-08-14T12:00:00Z',
      }),
      { moves },
    );
    const runLevelMoveFrom = Array.from(parseXml(output).getElementsByTagNameNS(W_NS, 'moveFrom'))
      .find((element) => element.parentNode?.nodeName === 'w:p');

    expect(runLevelMoveFrom).toBeDefined();
    expect(runLevelMoveFrom!.getElementsByTagNameNS(W_NS, 't')).not.toHaveLength(0);
    expect(runLevelMoveFrom!.getElementsByTagNameNS(W_NS, 'delText')).toHaveLength(0);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.21
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.22
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.23
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.24
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.25
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.26
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.27
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.28
  test(
    'serializes the tagged source range around moved-from content',
    () => {
      const output = serializedReorderedMove();
      const document = parseXml(output);
      const start = document.getElementsByTagNameNS(W_NS, 'moveFromRangeStart')[0]!;
      const moves = Array.from(document.getElementsByTagNameNS(W_NS, 'moveFrom'));
      const marker = Array.from(document.getElementsByTagNameNS(W_NS, 'del'))
        .find((element) => element.parentNode?.parentNode?.nodeName === 'w:pPr');
      const wrapper = moves.find((element) => element.parentNode?.nodeName === 'w:p');
      const end = document.getElementsByTagNameNS(W_NS, 'moveFromRangeEnd')[0]!;
      expect(output.indexOf('<w:moveFromRangeStart')).toBeLessThan(output.indexOf('<w:moveFrom '));
      expect(output.indexOf('<w:moveFrom ')).toBeLessThan(output.indexOf('<w:moveFromRangeEnd'));
      expect(start.getAttributeNS(W_NS, 'name')).not.toBe('');
      expect(start.getAttributeNS(W_NS, 'author')).toBe('Comparator');
      expect(start.getAttributeNS(W_NS, 'date')).not.toBe('');
      expect(end.hasAttributeNS(W_NS, 'name')).toBe(false);
      expect(marker).toBeDefined();
      expect(wrapper?.textContent).toBe('A');
      expect(wrapper?.getElementsByTagNameNS(W_NS, 'p')).toHaveLength(0);
      expect(end.getAttributeNS(W_NS, 'id')).toBe(start.getAttributeNS(W_NS, 'id'));
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.21
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.22
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.23
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.24
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.25
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.26
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.27
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.28
  test(
    'serializes the tagged destination range around moved-to content',
    () => {
      const output = serializedReorderedMove();
      const document = parseXml(output);
      const start = document.getElementsByTagNameNS(W_NS, 'moveToRangeStart')[0]!;
      const moves = Array.from(document.getElementsByTagNameNS(W_NS, 'moveTo'));
      const marker = Array.from(document.getElementsByTagNameNS(W_NS, 'ins'))
        .find((element) => element.parentNode?.parentNode?.nodeName === 'w:pPr');
      const wrapper = moves.find((element) => element.parentNode?.nodeName === 'w:p');
      const end = document.getElementsByTagNameNS(W_NS, 'moveToRangeEnd')[0]!;
      const sourceName = document.getElementsByTagNameNS(W_NS, 'moveFromRangeStart')[0]!
        .getAttributeNS(W_NS, 'name');
      expect(output.indexOf('<w:moveToRangeStart')).toBeLessThan(output.indexOf('<w:moveTo '));
      expect(output.indexOf('<w:moveTo ')).toBeLessThan(output.indexOf('<w:moveToRangeEnd'));
      expect(start.getAttributeNS(W_NS, 'name')).toBe(sourceName);
      expect(start.getAttributeNS(W_NS, 'author')).toBe('Comparator');
      expect(start.getAttributeNS(W_NS, 'date')).not.toBe('');
      expect(end.hasAttributeNS(W_NS, 'name')).toBe(false);
      expect(marker).toBeDefined();
      expect(wrapper?.textContent).toBe('A');
      expect(wrapper?.getElementsByTagNameNS(W_NS, 'p')).toHaveLength(0);
      expect(end.getAttributeNS(W_NS, 'id')).toBe(start.getAttributeNS(W_NS, 'id'));
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.21
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.22
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.23
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.24
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.25
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.26
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.27
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.28
  test(
    'serializes one balanced, named range per move direction',
    () => {
    const original = body(['A', 'B']);
    const revised = body(['B', 'A']);
    const result = constructTaggedTree(original, revised);
    const output = serializeTaggedTree(
      result.tree,
      createPreservePlan(original, revised, result.tree, {
        author: 'Comparator', date: '2026-08-14T12:00:00Z',
      }),
      { moves: result.moves },
    );
    expect(verifySerializedMoveRanges(output, result.moves)).toEqual([]);
    const document = parseXml(output);
    const rangeIds = new Set([
      ...Array.from(document.getElementsByTagNameNS(W_NS, 'moveFromRangeStart')),
      ...Array.from(document.getElementsByTagNameNS(W_NS, 'moveToRangeStart')),
    ].map((element) => element.getAttributeNS(W_NS, 'id')));
    for (const localName of ['moveFrom', 'moveTo']) {
      for (const revision of Array.from(document.getElementsByTagNameNS(W_NS, localName))) {
        expect(rangeIds.has(revision.getAttributeNS(W_NS, 'id'))).toBe(false);
      }
    }
    expect(resolvedText(rejectAllChanges(output))).toBe('AB');
    expect(resolvedText(acceptAllChanges(output))).toBe('BA');
    },
  );

  test('serializes bookmarked moves with unique paired IDs in the combined candidate', () => {
    const paragraph = (value: string, bookmarked = false) => `<w:p>${
      bookmarked ? '<w:bookmarkStart w:id="7" w:name="Clause"/>' : ''
    }<w:r><w:t>${value}</w:t></w:r>${
      bookmarked ? '<w:bookmarkEnd w:id="7"/>' : ''
    }</w:p>`;
    const original = documentWithBody(paragraph('A', true) + paragraph('B') + paragraph('C'));
    const revised = documentWithBody(paragraph('B') + paragraph('C') + paragraph('A', true));
    const result = constructTaggedTree(original, revised);
    const output = serializeTaggedTree(
      result.tree,
      createPreservePlan(original, revised, result.tree, {
        author: 'Comparator', date: '2026-08-14T12:00:00Z',
      }),
      { moves: result.moves },
    );
    const integrity = validateBookmarkIntegrity(output);

    expect(integrity).toEqual({
      unmatchedStartIds: [],
      unmatchedEndIds: [],
      duplicateStartIds: [],
      duplicateEndIds: [],
    });
    expect(resolvedText(acceptAllChanges(output))).toBe('BCA');
    expect(resolvedText(rejectAllChanges(output))).toBe('ABC');
    for (const projection of [acceptAllChanges(output), rejectAllChanges(output)]) {
      const document = parseXml(projection);
      expect(document.getElementsByTagNameNS(W_NS, 'bookmarkStart')).toHaveLength(1);
      expect(document.getElementsByTagNameNS(W_NS, 'bookmarkEnd')).toHaveLength(1);
      expect(document.getElementsByTagNameNS(W_NS, 'bookmarkStart')[0]!.getAttributeNS(W_NS, 'name')).toBe('Clause');
    }
  });

  test('keeps colliding source-side deletion bookmarks unique across both projections', () => {
    const paragraph = (value: string, name: string, column: string) => '<w:p>'
      + `<w:bookmarkStart w:id="7" w:name="${name}" w:colFirst="${column}" w:colLast="${column}"/>`
      + `<w:r><w:t>${value}</w:t></w:r>`
      + '<w:bookmarkEnd w:id="7"/></w:p>';
    const original = documentWithBody(paragraph('Old', 'Clause', '0'));
    const revised = documentWithBody(paragraph('New', 'Clause', '1'));
    const result = constructTaggedTree(original, revised);
    const output = serializeTaggedTree(
      result.tree,
      createPreservePlan(original, revised, result.tree, {
        author: 'Comparator', date: '2026-08-14T12:00:00Z',
      }),
      { moves: result.moves },
    );

    for (const xml of [output, acceptAllChanges(output), rejectAllChanges(output)]) {
      expect(validateBookmarkIntegrity(xml)).toEqual({
        unmatchedStartIds: [],
        unmatchedEndIds: [],
        duplicateStartIds: [],
        duplicateEndIds: [],
      });
    }
    const accepted = parseXml(acceptAllChanges(output));
    const rejected = parseXml(rejectAllChanges(output));
    expect(accepted.getElementsByTagNameNS(W_NS, 'bookmarkStart')[0]!.getAttributeNS(W_NS, 'colFirst')).toBe('1');
    expect(rejected.getElementsByTagNameNS(W_NS, 'bookmarkStart')[0]!.getAttributeNS(W_NS, 'colFirst')).toBe('0');
  });

  test('projects changed semantic attributes instead of silently taking the revised representative', () => {
    const original = documentWithBody(
      '<w:p><w:fldSimple w:instr=" DATE "><w:r><w:t xml:space="preserve">value </w:t></w:r></w:fldSimple></w:p>',
    );
    const revised = documentWithBody(
      '<w:p><w:fldSimple w:instr=" TIME "><w:r><w:t>value </w:t></w:r></w:fldSimple></w:p>',
    );
    const result = constructTaggedTree(original, revised);
    const output = serializeTaggedTree(
      result.tree,
      createPreservePlan(original, revised, result.tree, {
        author: 'Comparator', date: '2026-08-14T12:00:00Z',
      }),
      { moves: result.moves },
    );
    const accepted = parseXml(acceptAllChanges(output));
    const rejected = parseXml(rejectAllChanges(output));

    // A changed simple field is tracked as complex-field runs (#1422), so each
    // projection carries the instruction in w:instrText rather than w:instr.
    const instruction = (document: ReturnType<typeof parseXml>): string =>
      Array.from(document.getElementsByTagNameNS(W_NS, 'fldSimple'), (field) => field.getAttributeNS(W_NS, 'instr') ?? '')
        .concat(Array.from(document.getElementsByTagNameNS(W_NS, 'instrText'), (text) => text.textContent ?? ''))
        .join('');
    expect(instruction(accepted)).toBe(' TIME ');
    expect(instruction(rejected)).toBe(' DATE ');
    expect(accepted.getElementsByTagNameNS(W_NS, 't')[0]!.getAttribute('xml:space')).toBeNull();
    expect(rejected.getElementsByTagNameNS(W_NS, 't')[0]!.getAttribute('xml:space')).toBe('preserve');
  });

  test('projects an isolated xml:space change on otherwise equal text', () => {
    const original = documentWithBody('<w:p><w:r><w:t xml:space="preserve">same </w:t></w:r></w:p>');
    const revised = documentWithBody('<w:p><w:r><w:t>same </w:t></w:r></w:p>');
    const result = constructTaggedTree(original, revised);
    const output = serializeTaggedTree(
      result.tree,
      createPreservePlan(original, revised, result.tree, {
        author: 'Comparator', date: '2026-08-14T12:00:00Z',
      }),
      { moves: result.moves },
    );

    expect(parseXml(acceptAllChanges(output)).getElementsByTagNameNS(W_NS, 't')[0]!
      .getAttribute('xml:space')).toBeNull();
    expect(parseXml(rejectAllChanges(output)).getElementsByTagNameNS(W_NS, 't')[0]!
      .getAttribute('xml:space')).toBe('preserve');
  });

  test('represents direct run properties as a both node with a scoped delta', () => {
    const original = body(['same']);
    const revised = body(['same']);
    const originalRun = original.getElementsByTagNameNS(W_NS, 'r')[0]!;
    const revisedRun = revised.getElementsByTagNameNS(W_NS, 'r')[0]!;
    originalRun.insertBefore(original.ownerDocument!.createElementNS(W_NS, 'w:rPr'), originalRun.firstChild);
    const revisedPr = revised.ownerDocument!.createElementNS(W_NS, 'w:rPr');
    revisedPr.appendChild(revised.ownerDocument!.createElementNS(W_NS, 'w:b'));
    revisedRun.insertBefore(revisedPr, revisedRun.firstChild);
    const result = constructTaggedTree(original, revised);
    const runNode = result.tree.children[0]?.children[0];
    expect(runNode?.tag).toBe('both');
    expect(runNode?.tag === 'both' ? runNode.propertyDelta?.scope : undefined).toBe('run');
    expect(verifyTaggedTree(original, revised, result.tree)).toEqual([]);
  });

  test('preserves field structure and both projections across the Stage A field matrix', () => {
    const run = (content: string) => `<w:r>${content}</w:r>`;
    const field = (instruction: string, result: string) =>
      run('<w:fldChar w:fldCharType="begin"/>') +
      run(`<w:instrText>${instruction}</w:instrText>`) +
      run('<w:fldChar w:fldCharType="separate"/>') +
      run(`<w:t>${result}</w:t>`) +
      run('<w:fldChar w:fldCharType="end"/>');
    const cases = [
      ['field-stable', `<w:p>${field('PAGE', '1')}</w:p>`, `<w:p>${field('PAGE', '1')}</w:p>`],
      ['field-modification', `<w:p>${field('PAGE', '1')}</w:p>`, `<w:p>${field('PAGE', '2')}</w:p>`],
      ['field-delete', `<w:p>${field('PAGE', '1')}<w:r><w:t>tail</w:t></w:r></w:p>`, '<w:p><w:r><w:t>tail</w:t></w:r></w:p>'],
      ['nested-field', `<w:p>${field('IF', 'old')}${field('PAGE', '1')}</w:p>`, `<w:p>${field('IF', 'new')}${field('PAGE', '1')}</w:p>`],
      ['paragraph-spanning-field', `<w:p>${run('<w:fldChar w:fldCharType="begin"/>')}${run('<w:instrText>REF x</w:instrText>')}</w:p><w:p>${run('<w:fldChar w:fldCharType="end"/>')}</w:p>`, `<w:p>${run('<w:fldChar w:fldCharType="begin"/>')}${run('<w:instrText>REF y</w:instrText>')}</w:p><w:p>${run('<w:fldChar w:fldCharType="end"/>')}</w:p>`],
    ] as const;
    for (const [name, originalBody, revisedBody] of cases) {
      const original = documentWithBody(originalBody);
      const revised = documentWithBody(revisedBody);
      const result = constructTaggedTree(original, revised);
      expect(verifyGlobalEqualContentInvariant(result.tree, result.moves), name).toEqual([]);
      const output = serializeTaggedTree(result.tree, createPreservePlan(original, revised, result.tree, {
        author: 'Comparator', date: '2026-08-14T12:00:00Z',
      }), { moves: result.moves });
      expect(validateFieldStructure(acceptAllChanges(output)), `${name} accept`).toBe(true);
      expect(validateFieldStructure(rejectAllChanges(output)), `${name} reject`).toBe(true);
    }
  });
});

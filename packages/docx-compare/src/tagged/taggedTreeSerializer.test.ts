import { createHash } from 'node:crypto';
import { describe, expect, test } from 'vitest';
import { createRevisionIdState, wrapRunWithTrackChange } from './revisionMarkup.js';
import fc from 'fast-check';
import { XMLSerializer } from '@xmldom/xmldom';
import { parseXml } from '@usejunior/docx-core';
import { acceptAllChanges, rejectAllChanges } from './trackChangesAcceptorAst.js';
import { project, type BothNode, type TaggedNode } from './taggedTree.js';
import {
  COMPARISON_REVISION_ATTRIBUTE,
  composeTaggedStories,
  createPreservePlan,
  preservedStack,
  resolveTaggedRevisionAttributions,
  serializeTaggedTree,
  splitWithPreservedProvenance,
} from './taggedTreeSerializer.js';
import { constructTaggedTree } from './taggedTreeConstruction.js';
import { buildTaggedTreePublication } from './taggedTreeShadow.js';
import { compareSourceProjectedFormattingFidelity } from './formattingFidelity.js';
import { stampSurvivingMarkProperties } from './paragraphPropertyParity.js';
import { extractRoundTripComparisonText } from '../fieldComparisonSemantics.js';
import { buildDocxFromBodyXml, completeField, fldChar, instrText, resultText } from '../testing/ooxml-fixtures.js';
import { compareDocuments } from '../index.js';
import { compareDocumentsAtomizer } from './pipeline.js';
import { DocxArchive } from '@usejunior/docx-core';

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

function documentBody(xml: string): Element {
  return parseXml(`<w:document xmlns:w="${W_NS}"><w:body>${xml}</w:body></w:document>`)
    .getElementsByTagNameNS(W_NS, 'body')[0]!;
}

function elementChildren(element: Element): Element[] {
  return Array.from(element.childNodes).filter((child): child is Element => child.nodeType === 1);
}

function text(xml: string): string {
  return parseXml(xml).documentElement.textContent ?? '';
}

describe('tagged-tree shadow serializer', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 20.4.2.38
  test('a deleted shape and its inner runs have independent deletion owners', () => {
    const body = documentBody(
      '<w:p><w:r><w:drawing xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" ' +
      'xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" ' +
      'xmlns:wps="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">' +
      '<wp:inline><wp:extent cx="2000000" cy="500000"/><wp:docPr id="1" name="Box"/>' +
      '<a:graphic><a:graphicData uri="http://schemas.microsoft.com/office/word/2010/wordprocessingShape">' +
      '<wps:wsp><wps:cNvSpPr txBox="1"/><wps:spPr/><wps:txbx><w:txbxContent>' +
      `<w:p>${completeField(' REF Target ', 'Inside')}</w:p></w:txbxContent></wps:txbx><wps:bodyPr/></wps:wsp>` +
      '</a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>',
    );
    const state = createRevisionIdState();
    const remove = (run: Element) => wrapRunWithTrackChange({
      run, state, author: 'T', dateStr: '2026-09-15T00:00:00Z', tagName: 'w:del', convertTextToDelText: true,
    });
    expect(remove(body.getElementsByTagNameNS(W_NS, 'r')[0]!)).toBe(true);
    for (const [live, deleted] of [['instrText', 'delInstrText'], ['t', 'delText']] as const) {
      const run = body.getElementsByTagNameNS(W_NS, live)[0]!.parentNode as Element;
      expect(remove(run)).toBe(true);
      expect(run.parentNode?.nodeName).toBe('w:del');
      expect(run.getElementsByTagNameNS(W_NS, deleted)).toHaveLength(1);
    }
  });

  // @conformance ECMA-376 edition 5, Part 4 § 14.9.1.1
  test('keeps a deleted shape’s nested table text in its own story', () => {
    const table = `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="2000"/></w:tblGrid><w:tr><w:tc><w:p>${completeField(' REF Target ', 'Inside')}</w:p></w:tc></w:tr></w:tbl>`;
    const shape = `<w:pict xmlns:v="urn:schemas-microsoft-com:vml"><v:shape><v:textbox><w:txbxContent>${table}</w:txbxContent></v:textbox></v:shape></w:pict>`;
    const original = documentBody(`<w:p><w:r><w:t>Outside</w:t>${shape}</w:r></w:p>`);
    const revised = documentBody('');
    const tree: BothNode = { tag: 'both', original, revised, children: [
      { tag: 'original', node: elementChildren(original)[0]!, children: [], opaque: true },
    ] };
    const output = serializeTaggedTree(tree, createPreservePlan(original, revised, tree, { author: 'T', date: '2026-09-15T00:00:00Z' }));
    const xml = parseXml(output);
    expect(xml.getElementsByTagNameNS(W_NS, 'pict')[0]?.parentNode?.parentNode?.nodeName).toBe('w:del');
    expect(Array.from(xml.getElementsByTagNameNS(W_NS, 'delText'), node => node.textContent)).toEqual(['Outside']);
    expect(xml.getElementsByTagNameNS(W_NS, 'delInstrText')).toHaveLength(0);
    expect(xml.getElementsByTagNameNS(W_NS, 'instrText')[0]?.textContent).toContain('REF Target');
    expect(xml.getElementsByTagNameNS(W_NS, 't')[0]?.textContent).toBe('Inside');
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.16.18
  test('retains the partial-field control path across a paragraph boundary', () => {
    const first = `<w:p>${fldChar('begin')}${instrText(' REF Target ')}</w:p>`;
    const last = `<w:p>${fldChar('separate')}${resultText('RESULT')}${fldChar('end')}</w:p>`;
    const original = documentBody(first + last);
    const revised = documentBody(last);
    const tree: BothNode = { tag: 'both', original, revised, children: [
      { tag: 'original', node: elementChildren(original)[0]!, children: [], opaque: true },
      { tag: 'both', original: elementChildren(original)[1]!, revised: elementChildren(revised)[0]!, children: [], opaque: true },
    ] };
    const output = serializeTaggedTree(tree, createPreservePlan(original, revised, tree, { author: 'T', date: '2026-09-15T00:00:00Z' }));
    const fields = Array.from(parseXml(output).getElementsByTagNameNS(W_NS, 'fldChar'));
    expect(fields.map(field => (field.parentNode?.parentNode as Element).localName)).toEqual(['p', 'p', 'p']);
  });
  for (const [label, fields] of [
    ['multiple', completeField(' REF Removed \\h ', '1') + completeField(' REF Removed \\h ', '1')],
    ['nested', fldChar('begin') + instrText(' IF ') + completeField(' PAGE ', '1') + instrText(' > 0 "YES" "NO" ') + fldChar('separate') + resultText('YES') + fldChar('end')],
  ]) // @conformance ECMA-376 edition 5, Part 1 § 17.16.18
  test(`keeps ${label} complete fields inside a deleted paragraph revision`, () => {
    const survivor = '<w:p><w:pPr><w:pStyle w:val="Comment"/><w:jc w:val="center"/></w:pPr><w:r><w:t>SURVIVOR</w:t></w:r></w:p>';
    const removed = `<w:p><w:pPr><w:pStyle w:val="Heading2"/></w:pPr><w:bookmarkStart w:id="1" w:name="Removed"/>${fields}<w:bookmarkEnd w:id="1"/></w:p>`;
    const original = documentBody(removed + survivor);
    expect(original.getElementsByTagNameNS(W_NS, 'fldChar')).toHaveLength(6);
    const revised = documentBody(survivor);
    const constructed = constructTaggedTree(original, revised);
    const output = serializeTaggedTree(constructed.tree, createPreservePlan(original, revised, constructed.tree, { author: 'Comparator', date: '2026-09-15T00:00:00Z' }));
    const accepted = parseXml(acceptAllChanges(output));
    expect(accepted.getElementsByTagNameNS(W_NS, 'fldChar')).toHaveLength(0);
    expect(accepted.getElementsByTagNameNS(W_NS, 'pStyle')[0]?.getAttributeNS(W_NS, 'val')).toBe('Comment');
    expect(parseXml(rejectAllChanges(output)).getElementsByTagNameNS(W_NS, 'fldChar')).toHaveLength(original.getElementsByTagNameNS(W_NS, 'fldChar').length);
  });
  test(
    'builds a PreservePlan from both ordered provenance stacks',
    async () => {
      const original = documentBody(
        '<w:ins w:id="1" w:author="Alice" w:date="2026-08-01T00:00:00Z"><w:r><w:t>old</w:t></w:r></w:ins>',
      );
      const revised = documentBody(
        '<w:ins w:id="2" w:author="Bob" w:date="2026-08-02T00:00:00Z"><w:r><w:t>new</w:t></w:r></w:ins>',
      );
      const originalRun = original.getElementsByTagNameNS(W_NS, 'r')[0]!;
      const revisedRun = revised.getElementsByTagNameNS(W_NS, 'r')[0]!;
      const tree: TaggedNode = {
        tag: 'both', original, revised, children: [
          { tag: 'original', node: originalRun, children: [], opaque: true },
          { tag: 'revised', node: revisedRun, children: [], opaque: true },
        ],
      };
      let plan!: ReturnType<typeof createPreservePlan>;

      plan = createPreservePlan(original, revised, tree, {
        author: 'Comparator', date: '2026-08-14T12:00:00Z',
      });
      await expect(plan.comparison.id).toBe(3);
      expect(preservedStack(plan, tree.children[0]!, 'original')).toEqual([
        { kind: 'w:ins', id: '1', author: 'Alice', date: '2026-08-01T00:00:00Z' },
      ]);
      expect(preservedStack(plan, tree.children[1]!, 'revised')).toEqual([
        { kind: 'w:ins', id: '2', author: 'Bob', date: '2026-08-02T00:00:00Z' },
      ]);
    },
  );

  test(
    'copies the complete ordered multi-author stack onto every fragment',
    async () => {
      const root = documentBody(
        '<w:ins w:id="1" w:author="Alice" w:date="2026-08-01T00:00:00Z">' +
        '<w:del w:id="2" w:author="Bob" w:date="2026-08-02T00:00:00Z">' +
        '<w:r><w:t>contract</w:t></w:r></w:del></w:ins>',
      );
      const source = root.getElementsByTagNameNS(W_NS, 'r')[0]!;
      const fragment = (value: string): Element => documentBody(`<w:r><w:t>${value}</w:t></w:r>`)
        .getElementsByTagNameNS(W_NS, 'r')[0]!;
      let fragments: Element[] = [];

      fragments = splitWithPreservedProvenance(source, [fragment('con'), fragment('tract')]);
      {
        expect(fragments).toHaveLength(2);
        for (const wrapped of fragments) {
          expect(wrapped.getAttributeNS(W_NS, 'author')).toBe('Alice');
          expect(wrapped.getElementsByTagNameNS(W_NS, 'del')[0]?.getAttributeNS(W_NS, 'author')).toBe('Bob');
        }
      }
    },
  );

  test(
    'emits ordered prior wrappers outside the comparison revision',
    async () => {
      const original = documentBody(
        '<w:ins w:id="4" w:author="Alice" w:date="2026-08-01T00:00:00Z"><w:r><w:t>old</w:t></w:r></w:ins>',
      );
      const revised = documentBody(
        '<w:ins w:id="9" w:author="Bob" w:date="2026-08-02T00:00:00Z"><w:r><w:t>new</w:t></w:r></w:ins>',
      );
      const tree: TaggedNode = {
        tag: 'both', original, revised, children: [
          { tag: 'original', node: original.getElementsByTagNameNS(W_NS, 'r')[0]!, children: [], opaque: true },
          { tag: 'revised', node: revised.getElementsByTagNameNS(W_NS, 'r')[0]!, children: [], opaque: true },
        ],
      };
      const plan = createPreservePlan(original, revised, tree, {
        author: 'Comparator', date: '2026-08-14T12:00:00Z',
      });
      let serialized = '';

      serialized = serializeTaggedTree(tree, plan);
      {
        const output = parseXml(serialized);
        const alice = Array.from(output.getElementsByTagNameNS(W_NS, 'ins'))
          .find((element) => element.getAttributeNS(W_NS, 'author') === 'Alice')!;
        expect(alice.getElementsByTagNameNS(W_NS, 'del')).toHaveLength(1);
      }
      expect(text(acceptAllChanges(serialized))).toBe(text(acceptAllChanges(new XMLSerializer().serializeToString(revised))));
      expect(text(rejectAllChanges(serialized))).toBe(text(rejectAllChanges(new XMLSerializer().serializeToString(original))));
    },
  );

  test('serializes side-only siblings without changing its input tree', () => {
    const original = documentBody('<w:p><w:r><w:t>A</w:t></w:r></w:p>');
    const revised = documentBody('<w:p><w:r><w:t>B</w:t></w:r></w:p>');
    const tree: BothNode = {
      tag: 'both', original, revised, children: [
        { tag: 'original', node: elementChildren(original)[0]!, children: [], opaque: true },
        { tag: 'revised', node: elementChildren(revised)[0]!, children: [], opaque: true },
      ],
    };
    const before = original.textContent;
    const output = serializeTaggedTree(tree, createPreservePlan(original, revised, tree, {
      author: 'Comparator', date: '2026-08-14T12:00:00Z',
    }));
    expect(text(acceptAllChanges(output))).toBe('B');
    expect(text(rejectAllChanges(output))).toBe('A');
    expect(original.textContent).toBe(before);
  });

  test('splits a shared bookmark endpoint when its cross-paragraph partner moves', () => {
    const original = documentBody(
      '<w:p><w:bookmarkStart w:id="7" w:name="Clause"/><w:r><w:t>A</w:t></w:r></w:p>' +
      '<w:bookmarkEnd w:id="7"/>',
    );
    const revised = documentBody(
      '<w:p><w:bookmarkStart w:id="7" w:name="Clause"/><w:r><w:t>A</w:t></w:r></w:p>' +
      '<w:p><w:r><w:t>B</w:t></w:r><w:bookmarkEnd w:id="7"/></w:p>',
    );
    const originalParagraph = elementChildren(original)[0]!;
    const revisedParagraph = elementChildren(revised)[0]!;
    const originalStart = originalParagraph.getElementsByTagNameNS(W_NS, 'bookmarkStart')[0]!;
    const revisedStart = revisedParagraph.getElementsByTagNameNS(W_NS, 'bookmarkStart')[0]!;
    const tree: BothNode = {
      tag: 'both', original, revised, children: [
        {
          tag: 'both', original: originalParagraph, revised: revisedParagraph, children: [
            { tag: 'both', original: originalStart, revised: revisedStart, children: [], opaque: true },
            {
              tag: 'both',
              original: originalParagraph.getElementsByTagNameNS(W_NS, 'r')[0]!,
              revised: revisedParagraph.getElementsByTagNameNS(W_NS, 'r')[0]!,
              children: [], opaque: true,
            },
          ],
        },
        { tag: 'original', node: elementChildren(original)[1]!, children: [], opaque: true },
        { tag: 'revised', node: elementChildren(revised)[1]!, children: [], opaque: true },
      ],
    };
    const serialized = serializeTaggedTree(tree, createPreservePlan(original, revised, tree, {
      author: 'Comparator', date: '2026-08-14T12:00:00Z',
    }));
    const inventory = (xml: string): { starts: string[]; ends: string[] } => {
      const document = parseXml(xml);
      return {
        starts: Array.from(document.getElementsByTagNameNS(W_NS, 'bookmarkStart'))
          .map((marker) => marker.getAttributeNS(W_NS, 'id')!),
        ends: Array.from(document.getElementsByTagNameNS(W_NS, 'bookmarkEnd'))
          .map((marker) => marker.getAttributeNS(W_NS, 'id')!),
      };
    };
    for (const projection of [serialized, acceptAllChanges(serialized), rejectAllChanges(serialized)]) {
      const { starts, ends } = inventory(projection);
      expect(new Set(starts).size).toBe(starts.length);
      expect(new Set(ends).size).toBe(ends.length);
      expect([...starts].sort()).toEqual([...ends].sort());
    }
    expect(text(acceptAllChanges(serialized))).toBe('AB');
    expect(text(rejectAllChanges(serialized))).toBe('A');
  });

  test('serializes a both-node direct-property delta as tracked property markup', () => {
    const original = documentBody('<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>A</w:t></w:r></w:p>');
    const revised = documentBody('<w:p><w:r><w:rPr><w:i/></w:rPr><w:t>A</w:t></w:r></w:p>');
    const originalRun = original.getElementsByTagNameNS(W_NS, 'r')[0]!;
    const revisedRun = revised.getElementsByTagNameNS(W_NS, 'r')[0]!;
    const tree: BothNode = {
      tag: 'both', original, revised, children: [{
        tag: 'both',
        original: originalRun,
        revised: revisedRun,
        children: [],
        opaque: true,
        propertyDelta: {
          scope: 'run',
          original: originalRun.getElementsByTagNameNS(W_NS, 'rPr')[0]!,
          revised: revisedRun.getElementsByTagNameNS(W_NS, 'rPr')[0]!,
          changedProperties: ['bold', 'italic'],
        },
      }],
    };
    const output = parseXml(serializeTaggedTree(tree, createPreservePlan(original, revised, tree, {
      author: 'Comparator', date: '2026-08-14T12:00:00Z',
    })));
    const change = output.getElementsByTagNameNS(W_NS, 'rPrChange')[0]!;
    expect(change.getAttributeNS(W_NS, 'author')).toBe('Comparator');
    expect(change.getElementsByTagNameNS(W_NS, 'b')).toHaveLength(1);
    expect(output.documentElement.getElementsByTagNameNS(W_NS, 'i')).toHaveLength(1);
  });

  test('preserves both text projections for arbitrary replacement siblings', () => {
    const words = fc.string({
      unit: fc.constantFrom(...'abcdefghijklmnopqrstuvwxyz'.split('')),
      minLength: 1,
      maxLength: 20,
    });
    fc.assert(fc.property(words, words, (oldText, newText) => {
      const original = documentBody(`<w:p><w:r><w:t>${oldText}</w:t></w:r></w:p>`);
      const revised = documentBody(`<w:p><w:r><w:t>${newText}</w:t></w:r></w:p>`);
      const tree: BothNode = {
        tag: 'both', original, revised, children: [
          { tag: 'original', node: elementChildren(original)[0]!, children: [], opaque: true },
          { tag: 'revised', node: elementChildren(revised)[0]!, children: [], opaque: true },
        ],
      };
      const output = serializeTaggedTree(tree, createPreservePlan(original, revised, tree, {
        author: 'Comparator', date: '2026-08-14T12:00:00Z',
      }));
      return text(rejectAllChanges(output)) === oldText && text(acceptAllChanges(output)) === newText;
    }), { numRuns: 100 });
  });

  test('composes nested story subtrees without mutating the outer tree', () => {
    const original = documentBody('<w:p><w:r><w:t>outer</w:t></w:r></w:p>');
    const revised = documentBody('<w:p><w:r><w:t>outer</w:t></w:r></w:p>');
    const storyOriginal = documentBody('<w:p><w:r><w:t>old story</w:t></w:r></w:p>');
    const storyRevised = documentBody('<w:p><w:r><w:t>new story</w:t></w:r></w:p>');
    const outer: BothNode = { tag: 'both', original, revised, children: [], opaque: true };
    const story: BothNode = {
      tag: 'both', original: storyOriginal, revised: storyRevised, children: [
        { tag: 'original', node: elementChildren(storyOriginal)[0]!, children: [], opaque: true },
        { tag: 'revised', node: elementChildren(storyRevised)[0]!, children: [], opaque: true },
      ],
    };
    const composed = composeTaggedStories(outer, [story]);
    expect(outer.children).toEqual([]);
    expect(project(composed, 'original')?.children[0]?.element).toBe(storyOriginal);
    expect(project(composed, 'revised')?.children[0]?.element).toBe(storyRevised);
  });

  test('parameterizes the package skeleton side without changing tracked projections', () => {
    const original = documentBody('<w:p><w:r><w:t>A</w:t></w:r></w:p>');
    const revised = documentBody('<w:p><w:r><w:t>B</w:t></w:r></w:p>');
    original.setAttribute('data-skeleton', 'original');
    revised.setAttribute('data-skeleton', 'revised');
    const tree: BothNode = {
      tag: 'both', original, revised, children: [
        { tag: 'original', node: elementChildren(original)[0]!, children: [], opaque: true },
        { tag: 'revised', node: elementChildren(revised)[0]!, children: [], opaque: true },
      ],
    };
    const plan = createPreservePlan(original, revised, tree, {
      author: 'Comparator', date: '2026-08-14T12:00:00Z',
    });
    const rebuilt = serializeTaggedTree(tree, plan, { baseSide: 'original' });
    const inplace = serializeTaggedTree(tree, plan, { baseSide: 'revised' });
    expect(parseXml(rebuilt).documentElement.getAttribute('data-skeleton')).toBe('original');
    expect(parseXml(inplace).documentElement.getAttribute('data-skeleton')).toBe('revised');
    expect(text(acceptAllChanges(rebuilt))).toBe('B');
    expect(text(rejectAllChanges(inplace))).toBe('A');
  });

  test('serializes whole paragraphs through paragraph marks with exact source properties', () => {
    const original = documentBody(
      '<w:p><w:r><w:t>anchor</w:t></w:r></w:p>' +
      '<w:p><w:pPr><w:pStyle w:val="Heading2"/><w:jc w:val="center"/><w:rPr><w:szCs w:val="22"/></w:rPr></w:pPr><w:r><w:t>old</w:t></w:r></w:p>',
    );
    const revised = documentBody(
      '<w:p><w:r><w:t>anchor</w:t></w:r></w:p>' +
      '<w:p><w:pPr><w:pStyle w:val="Heading3"/><w:jc w:val="right"/><w:rPr><w:szCs w:val="22"/></w:rPr></w:pPr><w:r><w:t>new one</w:t></w:r></w:p>' +
      '<w:p><w:pPr><w:pStyle w:val="Heading4"/><w:jc w:val="left"/></w:pPr><w:r><w:t>new two</w:t></w:r></w:p>',
    );
    const constructed = constructTaggedTree(original, revised);
    const output = serializeTaggedTree(constructed.tree, createPreservePlan(original, revised, constructed.tree, {
      author: 'Comparator', date: '2026-08-14T12:00:00Z',
    }), { moves: constructed.moves });

    expect(output).not.toMatch(/<w:(?:ins|del)[^>]*>\s*<w:p[ >]/);
    expect(output).toMatch(/<w:pPr>[\s\S]*<w:rPr>[\s\S]*<w:(?:ins|del)/);
    const originalXml = `<w:document xmlns:w="${W_NS}">${new XMLSerializer().serializeToString(original)}</w:document>`;
    const revisedXml = `<w:document xmlns:w="${W_NS}">${new XMLSerializer().serializeToString(revised)}</w:document>`;
    const candidateXml = `<w:document xmlns:w="${W_NS}">${output}</w:document>`;
    expect(compareSourceProjectedFormattingFidelity(originalXml, revisedXml, candidateXml).score).toBe(1);
  });

  const redline = (originalBody: string, revisedBody: string) => {
    const original = documentBody(originalBody);
    const revised = documentBody(revisedBody);
    const constructed = constructTaggedTree(original, revised);
    const output = serializeTaggedTree(constructed.tree, createPreservePlan(original, revised, constructed.tree, {
      author: 'Comparator', date: '2026-08-17T00:00:00Z',
    }));
    const paragraphs = Array.from(parseXml(output).getElementsByTagNameNS(W_NS, 'p'));
    const markDeleted = (paragraph: Element) => Array.from(paragraph.getElementsByTagNameNS(W_NS, 'rPr'))
      .filter((rPr) => (rPr.parentNode as Element).localName === 'pPr')
      .some((rPr) => rPr.getElementsByTagNameNS(W_NS, 'del').length > 0);
    return { paragraphs, markDeleted, candidateXml: `<w:document xmlns:w="${W_NS}">${output}</w:document>` };
  };
  const jcOf = (xml: string, value: string) => Array.from(parseXml(xml).getElementsByTagNameNS(W_NS, 'p'))
    .find((paragraph) => paragraph.textContent === value)!
    .getElementsByTagNameNS(W_NS, 'jc')[0]!.getAttributeNS(W_NS, 'val');
  const jc = (value: string) => `<w:pPr><w:jc w:val="${value}"/></w:pPr>`;
  const para = (value: string, alignment: string) => `<w:p>${jc(alignment)}<w:r><w:t>${value}</w:t></w:r></w:p>`;

  test('keeps a deleted paragraph mark on the deleted paragraph when another paragraph follows and properties differ (#1493)', () => {
    const { paragraphs, markDeleted, candidateXml } = redline(
      para('Alpha', 'left') + para('Bravo', 'center') + para('Charlie', 'right') + para('Delta', 'left'),
      para('Alpha', 'left') + para('Bravo', 'center') + para('Delta', 'left'),
    );
    expect(paragraphs.map(markDeleted)).toEqual([false, false, true, false]);
    expect(jcOf(acceptAllChanges(candidateXml), 'Bravo')).toBe('center');
    expect(jcOf(rejectAllChanges(candidateXml), 'Charlie')).toBe('right');
  });

  test('moves a terminal deletion mark with the predecessor properties and a w:pPrChange when properties differ (#1493)', () => {
    const { paragraphs, markDeleted, candidateXml } = redline(
      para('Alpha', 'left') + para('Bravo', 'center') + para('Charlie', 'right'),
      para('Alpha', 'left') + para('Bravo', 'center'),
    );
    // LibreOffice cannot resolve a terminal deleted mark (#891), so the mark
    // moves to Bravo; Charlie's container carries Bravo's properties live and
    // its own in a w:pPrChange, so every reader agrees on both projections.
    expect(paragraphs.map(markDeleted)).toEqual([false, true, false]);
    expect(paragraphs[2]!.getElementsByTagNameNS(W_NS, 'pPrChange')).toHaveLength(1);
    expect(text(acceptAllChanges(candidateXml))).toBe('AlphaBravo');
    expect(jcOf(acceptAllChanges(candidateXml), 'Bravo')).toBe('center');
    expect(text(rejectAllChanges(candidateXml))).toBe('AlphaBravoCharlie');
    expect(jcOf(rejectAllChanges(candidateXml), 'Bravo')).toBe('center');
    expect(jcOf(rejectAllChanges(candidateXml), 'Charlie')).toBe('right');
  });

  test('records the predecessor original properties when a terminal note-bearing insertion moves its mark (#1493)', () => {
    const { candidateXml } = redline(
      para('Alpha', 'left') + para('Bravo', 'center'),
      para('Alpha', 'left') + para('Bravo', 'right') +
        para('Charlie', 'left').replace('</w:p>', '<w:r><w:footnoteReference w:id="1"/></w:r></w:p>'),
    );
    expect(jcOf(acceptAllChanges(candidateXml), 'Bravo')).toBe('right');
    expect(jcOf(rejectAllChanges(candidateXml), 'Bravo')).toBe('center');
    const stamped = parseXml(candidateXml).documentElement as unknown as Element;
    stampSurvivingMarkProperties(stamped, 'reject');
    expect(jcOf(rejectAllChanges(new XMLSerializer().serializeToString(stamped)), 'Bravo')).toBe('center');
  });

  test('places a terminal paragraph deletion on the preceding break with exact projections', () => {
    const original = documentBody(
      '<w:p><w:pPr><w:jc w:val="left"/></w:pPr><w:r><w:t>Alpha</w:t></w:r></w:p>' +
      '<w:p><w:pPr><w:jc w:val="right"/></w:pPr><w:r><w:t>Bravo</w:t></w:r></w:p>' +
      '<w:p><w:pPr><w:jc w:val="right"/></w:pPr><w:r><w:t>Charlie</w:t></w:r></w:p>',
    );
    const revised = documentBody(
      '<w:p><w:pPr><w:jc w:val="left"/></w:pPr><w:r><w:t>Alpha</w:t></w:r></w:p>' +
      '<w:p><w:pPr><w:jc w:val="right"/></w:pPr><w:r><w:t>Bravo</w:t></w:r></w:p>',
    );
    const constructed = constructTaggedTree(original, revised);
    const output = serializeTaggedTree(constructed.tree, createPreservePlan(original, revised, constructed.tree, {
      author: 'Comparator', date: '2026-08-17T00:00:00Z',
    }));
    const parsed = parseXml(output);
    const paragraphs = Array.from(parsed.getElementsByTagNameNS(W_NS, 'p'));

    expect(paragraphs).toHaveLength(3);
    expect(paragraphs[1]!.getElementsByTagNameNS(W_NS, 'del')).toHaveLength(1);
    expect(paragraphs[2]!.getElementsByTagNameNS(W_NS, 'pPrChange')).toHaveLength(0);
    expect(paragraphs[2]!.getElementsByTagNameNS(W_NS, 'jc')[0]!.getAttributeNS(W_NS, 'val')).toBe('right');
    const originalXml = `<w:document xmlns:w="${W_NS}">${new XMLSerializer().serializeToString(original)}</w:document>`;
    const revisedXml = `<w:document xmlns:w="${W_NS}">${new XMLSerializer().serializeToString(revised)}</w:document>`;
    const candidateXml = `<w:document xmlns:w="${W_NS}">${output}</w:document>`;
    expect(compareSourceProjectedFormattingFidelity(originalXml, revisedXml, candidateXml).score).toBe(1);
    expect(text(acceptAllChanges(candidateXml))).toBe('AlphaBravo');
    expect(text(rejectAllChanges(candidateXml))).toBe('AlphaBravoCharlie');
  });

  test('never places two tracked-change markers on one paragraph mark', () => {
    const original = documentBody(
      '<w:p><w:r><w:t>A</w:t></w:r></w:p><w:p><w:r><w:t>B</w:t></w:r></w:p>' +
      '<w:p><w:r><w:t>C</w:t></w:r></w:p><w:p><w:r><w:t>D</w:t></w:r></w:p>',
    );
    const revised = documentBody('');
    const constructed = constructTaggedTree(original, revised);
    const output = serializeTaggedTree(constructed.tree, createPreservePlan(original, revised, constructed.tree, {
      author: 'Comparator', date: '2026-08-17T00:00:00Z',
    }));
    const markProperties = Array.from(parseXml(output).getElementsByTagNameNS(W_NS, 'p'))
      .flatMap((paragraph) => elementChildren(paragraph).filter((child) => child.localName === 'pPr'))
      .flatMap((pPr) => elementChildren(pPr).filter((child) => child.localName === 'rPr'));

    // CT_ParaRPr admits at most one of w:ins/w:del/w:moveFrom/w:moveTo.
    for (const rPr of markProperties) {
      const markers = elementChildren(rPr).filter((child) =>
        ['ins', 'del', 'moveFrom', 'moveTo'].includes(child.localName));
      expect(markers.length).toBeLessThanOrEqual(1);
    }
  });

  test('does not move a deletion marker across an intervening table', () => {
    const table = '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="1000"/></w:tblGrid>' +
      '<w:tr><w:tc><w:p><w:r><w:t>T</w:t></w:r></w:p></w:tc></w:tr></w:tbl>';
    const original = documentBody(
      `<w:p><w:r><w:t>A</w:t></w:r></w:p>${table}<w:p><w:r><w:t>B</w:t></w:r></w:p>`,
    );
    const revised = documentBody(`<w:p><w:r><w:t>A</w:t></w:r></w:p>${table}`);
    const constructed = constructTaggedTree(original, revised);
    const output = serializeTaggedTree(constructed.tree, createPreservePlan(original, revised, constructed.tree, {
      author: 'Comparator', date: '2026-08-17T00:00:00Z',
    }));
    const parsed = parseXml(output);
    const bodyParagraphs = elementChildren(
      Array.from(parsed.getElementsByTagNameNS(W_NS, 'body'))[0] ?? parsed.documentElement!,
    ).filter((child) => child.localName === 'p');

    // "A" sits before the table, so its break is not the one preceding "B".
    const paragraphMarkDels = (paragraph: Element): number => elementChildren(paragraph)
      .filter((child) => child.localName === 'pPr')
      .flatMap((pPr) => elementChildren(pPr).filter((child) => child.localName === 'rPr'))
      .flatMap((rPr) => elementChildren(rPr).filter((child) => child.localName === 'del')).length;
    expect(paragraphMarkDels(bodyParagraphs[0]!)).toBe(0);
  });

  test('leaves a section-bearing terminal deletion in the unrelocated topology', () => {
    const original = documentBody(
      '<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:t>A</w:t></w:r></w:p>' +
      '<w:p><w:pPr><w:jc w:val="right"/><w:sectPr><w:type w:val="continuous"/></w:sectPr></w:pPr>' +
      '<w:r><w:t>B</w:t></w:r></w:p>',
    );
    const revised = documentBody(
      '<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:t>A</w:t></w:r></w:p>',
    );
    const constructed = constructTaggedTree(original, revised);
    const output = serializeTaggedTree(constructed.tree, createPreservePlan(original, revised, constructed.tree, {
      author: 'Comparator', date: '2026-08-17T00:00:00Z',
    }));
    const paragraphs = Array.from(parseXml(output).getElementsByTagNameNS(W_NS, 'p'));
    const paragraphMarkDels = (paragraph: Element): number => elementChildren(paragraph)
      .filter((child) => child.localName === 'pPr')
      .flatMap((pPr) => elementChildren(pPr).filter((child) => child.localName === 'rPr'))
      .flatMap((rPr) => elementChildren(rPr).filter((child) => child.localName === 'del')).length;

    // Relocating across a w:sectPr boundary makes LibreOffice mis-resolve Reject All.
    expect(paragraphMarkDels(paragraphs[0]!)).toBe(0);
    expect(paragraphMarkDels(paragraphs[1]!)).toBe(1);
  });

  test('orders a relocated paragraph deletion before paragraph-mark formatting', () => {
    // Both marks format alike: marks that differ never relocate (#1664).
    const markProperties = '<w:rPr><w:b/></w:rPr>';
    const original = documentBody(
      `<w:p><w:pPr>${markProperties}</w:pPr><w:r><w:t>Keep</w:t></w:r></w:p>` +
      `<w:p><w:pPr>${markProperties}</w:pPr><w:r><w:t>Delete</w:t></w:r></w:p>`,
    );
    const revised = documentBody(`<w:p><w:pPr>${markProperties}</w:pPr><w:r><w:t>Keep</w:t></w:r></w:p>`);
    const constructed = constructTaggedTree(original, revised);
    const output = serializeTaggedTree(constructed.tree, createPreservePlan(original, revised, constructed.tree, {
      author: 'Comparator', date: '2026-08-17T00:00:00Z',
    }));
    const predecessorRPr = parseXml(output).getElementsByTagNameNS(W_NS, 'p')[0]!
      .getElementsByTagNameNS(W_NS, 'rPr')[0]!;

    expect(elementChildren(predecessorRPr).map((child) => child.localName)).toEqual(['del', 'b']);
  });

  test('does not rewrite a predecessor carrying prior paragraph-mark revisions', () => {
    const markProperties = '<w:rPr><w:b/><w:rPrChange w:id="2" w:author="Prior" w:date="2026-08-01T00:00:00Z"><w:rPr><w:i/></w:rPr></w:rPrChange></w:rPr>';
    const original = documentBody(
      `<w:p><w:pPr>${markProperties}</w:pPr><w:r><w:t>Keep</w:t></w:r></w:p>` +
      '<w:p><w:r><w:t>Delete</w:t></w:r></w:p>',
    );
    const revised = documentBody(`<w:p><w:pPr>${markProperties}</w:pPr><w:r><w:t>Keep</w:t></w:r></w:p>`);
    const constructed = constructTaggedTree(original, revised);
    const output = serializeTaggedTree(constructed.tree, createPreservePlan(original, revised, constructed.tree, {
      author: 'Comparator', date: '2026-08-17T00:00:00Z',
    }));
    const paragraphs = Array.from(parseXml(output).getElementsByTagNameNS(W_NS, 'p'));

    expect(paragraphs[0]!.getElementsByTagNameNS(W_NS, 'del')).toHaveLength(0);
    expect(paragraphs[1]!.getElementsByTagNameNS(W_NS, 'del')).toHaveLength(2);
  });

  test('allocates generated IDs above every authored revision vocabulary element', () => {
    const table = '<w:tbl><w:tblPr><w:tblPrChange w:id="0" w:author="Prior"><w:tblPr/></w:tblPrChange></w:tblPr>' +
      '<w:tblGrid><w:gridCol w:w="1000"/></w:tblGrid><w:tr><w:tc><w:p><w:r><w:t>T</w:t></w:r></w:p></w:tc></w:tr></w:tbl>';
    const original = documentBody(`${table}<w:p><w:r><w:t>old</w:t></w:r></w:p>`);
    const revised = documentBody(`${table}<w:p><w:r><w:t>new</w:t></w:r></w:p>`);
    const constructed = constructTaggedTree(original, revised);
    const output = serializeTaggedTree(constructed.tree, createPreservePlan(original, revised, constructed.tree, {
      author: 'Comparator', date: '2026-08-17T00:00:00Z',
    }));
    const ids = Array.from(output.matchAll(/w:id="(\d+)"/gu), (match) => Number(match[1]));

    expect(ids[0]).toBe(0);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.slice(1).every((id) => id > 0)).toBe(true);
  });

  test('keeps exact projections for middle, consecutive, ranged, and section-bearing deletions', () => {
    const cases = [
      {
        original: '<w:p><w:r><w:t>A</w:t></w:r></w:p><w:p><w:r><w:t>B</w:t></w:r></w:p><w:p><w:r><w:t>C</w:t></w:r></w:p>',
        revised: '<w:p><w:r><w:t>A</w:t></w:r></w:p><w:p><w:r><w:t>C</w:t></w:r></w:p>',
      },
      {
        original: '<w:p><w:r><w:t>A</w:t></w:r></w:p><w:p><w:r><w:t>B</w:t></w:r></w:p><w:p><w:r><w:t>C</w:t></w:r></w:p><w:p><w:r><w:t>D</w:t></w:r></w:p>',
        revised: '<w:p><w:r><w:t>A</w:t></w:r></w:p><w:p><w:r><w:t>B</w:t></w:r></w:p>',
      },
      {
        original: '<w:p><w:r><w:t>A</w:t></w:r></w:p><w:p><w:bookmarkStart w:id="7" w:name="Deleted"/><w:r><w:t>B</w:t></w:r><w:bookmarkEnd w:id="7"/></w:p><w:p><w:r><w:t>C</w:t></w:r></w:p>',
        revised: '<w:p><w:r><w:t>A</w:t></w:r></w:p><w:p><w:r><w:t>C</w:t></w:r></w:p>',
      },
      {
        original: '<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:t>A</w:t></w:r></w:p><w:p><w:pPr><w:jc w:val="right"/><w:sectPr><w:type w:val="continuous"/></w:sectPr></w:pPr><w:r><w:t>B</w:t></w:r></w:p>',
        revised: '<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:t>A</w:t></w:r></w:p>',
      },
    ];

    for (const fixture of cases) {
      const original = documentBody(fixture.original);
      const revised = documentBody(fixture.revised);
      const constructed = constructTaggedTree(original, revised);
      const output = serializeTaggedTree(constructed.tree, createPreservePlan(original, revised, constructed.tree, {
        author: 'Comparator', date: '2026-08-17T00:00:00Z',
      }));
      const originalXml = `<w:document xmlns:w="${W_NS}">${new XMLSerializer().serializeToString(original)}</w:document>`;
      const revisedXml = `<w:document xmlns:w="${W_NS}">${new XMLSerializer().serializeToString(revised)}</w:document>`;
      const candidateXml = `<w:document xmlns:w="${W_NS}">${output}</w:document>`;
      expect(compareSourceProjectedFormattingFidelity(originalXml, revisedXml, candidateXml).score).toBe(1);
    }
  });

  test('serializes paragraph property families only through conforming property changes', () => {
    const original = documentBody(
      '<w:p><w:pPr><w:pStyle w:val="Old"/><w:numPr><w:ilvl w:val="1"/><w:numId w:val="4"/></w:numPr>' +
      '<w:spacing w:before="120"/><w:ind w:left="240"/><w:jc w:val="left"/>' +
      '<w:tabs><w:tab w:val="left" w:pos="720"/></w:tabs><w:rPr><w:b/></w:rPr></w:pPr>' +
      '<w:r><w:t>same</w:t></w:r></w:p>',
    );
    const revised = documentBody(
      '<w:p><w:pPr><w:pStyle w:val="New"/><w:spacing w:after="240"/><w:ind w:right="360"/>' +
      '<w:jc w:val="right"/><w:tabs><w:tab w:val="right" w:pos="1440"/></w:tabs>' +
      '<w:rPr><w:i/></w:rPr></w:pPr><w:r><w:t>same</w:t></w:r></w:p>',
    );
    const constructed = constructTaggedTree(original, revised);
    const output = serializeTaggedTree(constructed.tree, createPreservePlan(original, revised, constructed.tree, {
      author: 'Comparator', date: '2026-08-14T12:00:00Z',
    }));
    const parsed = parseXml(output);
    const pPrChange = parsed.getElementsByTagNameNS(W_NS, 'pPrChange')[0]!;
    const snapshot = Array.from(pPrChange.childNodes).find((node): node is Element =>
      node.nodeType === 1 && (node as Element).localName === 'pPr')!;

    expect(output).not.toMatch(/<w:(?:ins|del)[^>]*>\s*<w:pPr[ >]/);
    expect(snapshot.getElementsByTagNameNS(W_NS, 'rPr')).toHaveLength(0);
    expect(parsed.getElementsByTagNameNS(W_NS, 'rPrChange')).toHaveLength(1);
    const originalXml = `<w:document xmlns:w="${W_NS}">${new XMLSerializer().serializeToString(original)}</w:document>`;
    const revisedXml = `<w:document xmlns:w="${W_NS}">${new XMLSerializer().serializeToString(revised)}</w:document>`;
    const candidateXml = `<w:document xmlns:w="${W_NS}">${output}</w:document>`;
    const fidelity = compareSourceProjectedFormattingFidelity(originalXml, revisedXml, candidateXml);
    expect(fidelity.accept.score).toBe(1);
    expect(fidelity.reject.score).toBe(1);
  });

  for (const scenario of [
    { name: 'kept row properties beside an edited cell', originalRow: '<w:trPr><w:tblHeader/></w:trPr>', revisedRow: '<w:trPr><w:tblHeader/></w:trPr>', revisedText: 'changed' },
    { name: 'added row properties', originalRow: '', revisedRow: '<w:trPr><w:tblHeader/></w:trPr>', revisedText: 'same' },
  ]) {
    test(`keeps w:tblPrEx ahead of w:trPr in a row with ${scenario.name}`, () => {
      // Word writes property exceptions on rows of a table whose cell margins differ from the style's.
      const exceptions = '<w:tblPrEx><w:tblCellMar><w:top w:w="0" w:type="dxa"/></w:tblCellMar></w:tblPrEx>';
      const table = (row: string, cellText: string) =>
        `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="5000"/></w:tblGrid>` +
        `<w:tr>${exceptions}${row}<w:tc><w:p><w:r><w:t>${cellText}</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`;
      const original = documentBody(table(scenario.originalRow, 'same'));
      const revised = documentBody(table(scenario.revisedRow, scenario.revisedText));
      const constructed = constructTaggedTree(original, revised);
      const output = serializeTaggedTree(
        constructed.tree,
        createPreservePlan(original, revised, constructed.tree, { author: 'Comparator', date: '2026-11-04T12:00:00Z' }),
      );
      const row = parseXml(output).getElementsByTagNameNS(W_NS, 'tr')[0]!;
      expect(elementChildren(row).map((child) => child.localName)).toEqual(['tblPrEx', 'trPr', 'tc']);
    });
  }

  for (const scenario of [
    {
      name: 'addition',
      originalRow: '',
      revisedRow: '<w:trPr><w:tblHeader/></w:trPr>',
      originalCell: '',
      revisedCell: '<w:tcPr><w:gridSpan w:val="2"/></w:tcPr>',
    },
    {
      name: 'removal',
      originalRow: '<w:trPr><w:cantSplit/></w:trPr>',
      revisedRow: '',
      originalCell: '<w:tcPr><w:gridSpan w:val="2"/></w:tcPr>',
      revisedCell: '',
    },
    {
      name: 'replacement',
      originalRow: '<w:trPr><w:cantSplit/></w:trPr>',
      revisedRow: '<w:trPr><w:tblHeader/></w:trPr>',
      originalCell: '<w:tcPr><w:tcW w:w="1200" w:type="dxa"/></w:tcPr>',
      revisedCell: '<w:tcPr><w:tcW w:w="2400" w:type="dxa"/></w:tcPr>',
    },
  ]) {
    test(`serializes table row/cell property ${scenario.name} with exact source projections`, () => {
      const table = (row: string, cell: string) =>
        `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="5000"/></w:tblGrid>` +
        `<w:tr>${row}<w:tc>${cell}<w:p><w:r><w:t>same</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`;
      const original = documentBody(table(scenario.originalRow, scenario.originalCell));
      const revised = documentBody(table(scenario.revisedRow, scenario.revisedCell));
      const constructed = constructTaggedTree(original, revised);
      const output = serializeTaggedTree(
        constructed.tree,
        createPreservePlan(original, revised, constructed.tree, {
          author: 'Comparator', date: '2026-08-14T12:00:00Z',
        }),
      );
      const parsed = parseXml(output);

      expect(parsed.getElementsByTagNameNS(W_NS, 'trPrChange')).toHaveLength(1);
      expect(parsed.getElementsByTagNameNS(W_NS, 'tcPrChange')).toHaveLength(1);
      for (const [changeName, snapshotName] of [
        ['trPrChange', 'trPr'],
        ['tcPrChange', 'tcPr'],
      ] as const) {
        const change = parsed.getElementsByTagNameNS(W_NS, changeName)[0]!;
        expect(elementChildren(change).map((child) => child.localName)).toContain(snapshotName);
      }

      const originalXml = `<w:document xmlns:w="${W_NS}">${new XMLSerializer().serializeToString(original)}</w:document>`;
      const revisedXml = `<w:document xmlns:w="${W_NS}">${new XMLSerializer().serializeToString(revised)}</w:document>`;
      const candidateXml = `<w:document xmlns:w="${W_NS}">${output}</w:document>`;
      const fidelity = compareSourceProjectedFormattingFidelity(originalXml, revisedXml, candidateXml);
      expect(fidelity.accept.score).toBe(1);
      expect(fidelity.reject.score).toBe(1);
    });
  }

  test('aligns common words across changed run boundaries and coalesces each change hunk', () => {
    const original = documentBody('<w:p><w:r><w:t>Agreement of Limited Partnership</w:t></w:r></w:p>');
    const revised = documentBody(
      '<w:p><w:r><w:t>Agreement </w:t></w:r><w:r><w:t>of Limited Liability Partnership</w:t></w:r></w:p>',
    );
    const constructed = constructTaggedTree(original, revised);
    const output = serializeTaggedTree(constructed.tree, createPreservePlan(original, revised, constructed.tree, {
      author: 'Comparator', date: '2026-08-14T12:00:00Z',
    }));

    expect(output).toContain('Agreement ');
    expect(output).not.toMatch(/<w:del[^>]*>[\s\S]*Agreement[\s\S]*<\/w:del>/);
    expect(output).toMatch(/<w:ins[^>]*>[\s\S]*Liability[\s\S]*<\/w:ins>/);
    expect(parseXml(output).getElementsByTagNameNS(W_NS, 'del')).toHaveLength(0);
    expect(text(acceptAllChanges(output))).toBe('Agreement of Limited Liability Partnership');
    expect(text(rejectAllChanges(output))).toBe('Agreement of Limited Partnership');
  });

  test('represents identical text with changed run boundaries as formatting-only markup', () => {
    const original = documentBody('<w:p><w:r><w:t>such </w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>party to the Fund;</w:t></w:r></w:p>');
    const revised = documentBody('<w:p><w:r><w:rPr><w:i/></w:rPr><w:t>such party</w:t></w:r><w:r><w:t> to the Fund;</w:t></w:r></w:p>');
    const constructed = constructTaggedTree(original, revised);
    const output = serializeTaggedTree(constructed.tree, createPreservePlan(original, revised, constructed.tree, {
      author: 'Comparator', date: '2026-08-14T12:00:00Z',
    }));

    expect(output).not.toMatch(/<w:(?:ins|del)\b/);
    expect(parseXml(output).getElementsByTagNameNS(W_NS, 'rPrChange').length).toBeGreaterThan(0);
    expect(text(acceptAllChanges(output))).toBe('such party to the Fund;');
    expect(text(rejectAllChanges(output))).toBe('such party to the Fund;');
  });

  test('aligns a common token split inside different run boundaries', () => {
    const original = documentBody('<w:p><w:r><w:t>Agre</w:t></w:r><w:r><w:t>ement of Limited</w:t></w:r></w:p>');
    const revised = documentBody('<w:p><w:r><w:t>Agreement </w:t></w:r><w:r><w:t>of Expanded Limited</w:t></w:r></w:p>');
    const constructed = constructTaggedTree(original, revised);
    const output = serializeTaggedTree(constructed.tree, createPreservePlan(original, revised, constructed.tree, {
      author: 'Comparator', date: '2026-08-14T12:00:00Z',
    }));

    expect(output).not.toMatch(/<w:del[^>]*>[\s\S]*Agreement[\s\S]*<\/w:del>/);
    expect(text(acceptAllChanges(output))).toBe('Agreement of Expanded Limited');
    expect(text(rejectAllChanges(output))).toBe('Agreement of Limited');
  });

  test('never multiplies a field character while refining nearby text', () => {
    const original = documentBody('<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:t>alpha beta</w:t></w:r><w:r><w:t> tail</w:t></w:r></w:p>');
    const revised = documentBody('<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:t>alpha theta</w:t></w:r><w:r><w:t> tail</w:t></w:r></w:p>');
    const constructed = constructTaggedTree(original, revised);
    const output = serializeTaggedTree(constructed.tree, createPreservePlan(original, revised, constructed.tree, {
      author: 'Comparator', date: '2026-08-14T12:00:00Z',
    }));

    expect(parseXml(output).getElementsByTagNameNS(W_NS, 'fldChar')).toHaveLength(1);
  });

  test('keeps a literal replacement outside a deleted REF instruction zone', () => {
    const original = documentBody(
      '<w:p><w:r><w:t>Section </w:t></w:r>' +
      '<w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
      '<w:r><w:instrText xml:space="preserve"> REF _Ref1 \\r \\h </w:instrText></w:r>' +
      '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
      '<w:r><w:t>5.1</w:t></w:r>' +
      '<w:r><w:fldChar w:fldCharType="end"/></w:r>' +
      '<w:r><w:t xml:space="preserve"> (Heading)</w:t></w:r></w:p>',
    );
    const revised = documentBody(
      '<w:p><w:r><w:t xml:space="preserve">Section 5.1 </w:t></w:r>' +
      '<w:r><w:t>(</w:t></w:r><w:r><w:t>Heading)</w:t></w:r></w:p>',
    );
    const constructed = constructTaggedTree(original, revised);
    const output = serializeTaggedTree(
      constructed.tree,
      createPreservePlan(original, revised, constructed.tree, {
        author: 'Comparator', date: '2026-08-14T12:00:00Z',
      }),
    );
    const document = parseXml(output);
    const paragraph = document.getElementsByTagNameNS(W_NS, 'p')[0]!;
    const siblings = elementChildren(paragraph);
    const beginIndex = siblings.findIndex((node) =>
      Array.from(node.getElementsByTagNameNS(W_NS, 'fldChar')).some((field) =>
        field.getAttributeNS(W_NS, 'fldCharType') === 'begin'),
    );
    const separateIndex = siblings.findIndex((node) =>
      Array.from(node.getElementsByTagNameNS(W_NS, 'fldChar')).some((field) =>
        field.getAttributeNS(W_NS, 'fldCharType') === 'separate'),
    );
    const instructionZone = siblings.slice(beginIndex + 1, separateIndex);
    expect(instructionZone.some((node) =>
      node.localName === 'ins' && node.textContent === '('),
    ).toBe(false);
    expect(extractRoundTripComparisonText(acceptAllChanges(output))).toBe('Section 5.1 (Heading)');
    expect(extractRoundTripComparisonText(rejectAllChanges(output))).toBe('Section 5.1 (Heading)');
  });

  test('serializes a retargeted REF as complete deleted and inserted fields', () => {
    const field = (target: string, result: string) =>
      '<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
      `<w:r><w:instrText xml:space="preserve"> REF ${target} \\r \\h </w:instrText></w:r>` +
      '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
      `<w:r><w:t>${result}</w:t></w:r>` +
      '<w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>';
    const original = documentBody(field('_RefOld', '14.7.3'));
    const revised = documentBody(field('_RefNew', '14.7.2'));
    const constructed = constructTaggedTree(original, revised);
    const output = serializeTaggedTree(constructed.tree, createPreservePlan(
      original, revised, constructed.tree,
      { author: 'Comparator', date: '2026-08-14T12:00:00Z' },
    ));
    const document = parseXml(output);
    const deletedFields = Array.from(document.getElementsByTagNameNS(W_NS, 'del')).filter((wrapper) =>
      wrapper.getElementsByTagNameNS(W_NS, 'fldChar').length > 0);
    const insertedFields = Array.from(document.getElementsByTagNameNS(W_NS, 'ins')).filter((wrapper) =>
      wrapper.getElementsByTagNameNS(W_NS, 'fldChar').length > 0);
    expect(deletedFields).toHaveLength(1);
    expect(insertedFields).toHaveLength(1);
    expect(elementChildren(deletedFields[0]!)).toHaveLength(5);
    expect(elementChildren(insertedFields[0]!)).toHaveLength(5);
    for (const type of ['begin', 'separate', 'end']) {
      const fields = Array.from(document.getElementsByTagNameNS(W_NS, 'fldChar')).filter((field) =>
        field.getAttributeNS(W_NS, 'fldCharType') === type);
      expect(fields, `${type} count`).toHaveLength(2);
      expect(fields.map((field) => (field.parentNode?.parentNode as Element).localName).sort()).toEqual(['del', 'ins']);
    }
    const accepted = acceptAllChanges(output);
    const rejected = rejectAllChanges(output);
    expect(extractRoundTripComparisonText(accepted)).toBe('14.7.2');
    expect(extractRoundTripComparisonText(rejected)).toBe('14.7.3');
    const instructionTexts = (xml: string): string[] => Array.from(
      parseXml(xml).getElementsByTagNameNS(W_NS, 'instrText'),
      (instruction) => instruction.textContent ?? '',
    );
    expect(instructionTexts(accepted)).toEqual([' REF _RefNew \\r \\h ']);
    expect(instructionTexts(rejected)).toEqual([' REF _RefOld \\r \\h ']);
  });

  test('serializes split-instruction retargets as complete fields', () => {
    const field = (target: string, result: string) =>
      '<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
      `<w:r><w:instrText xml:space="preserve"> REF ${target}</w:instrText></w:r>` +
      '<w:r><w:instrText xml:space="preserve"> \\r \\h </w:instrText></w:r>' +
      '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
      `<w:r><w:t>${result}</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>`;
    const original = documentBody(field('_RefOld', '14.7.3'));
    const revised = documentBody(field('_RefNew', '14.7.2'));
    const constructed = constructTaggedTree(original, revised);
    const output = serializeTaggedTree(constructed.tree, createPreservePlan(
      original, revised, constructed.tree,
      { author: 'Comparator', date: '2026-08-14T12:00:00Z' },
    ));
    const document = parseXml(output);
    const deleted = Array.from(document.getElementsByTagNameNS(W_NS, 'del')).filter((wrapper) =>
      wrapper.getElementsByTagNameNS(W_NS, 'fldChar').length > 0);
    const inserted = Array.from(document.getElementsByTagNameNS(W_NS, 'ins')).filter((wrapper) =>
      wrapper.getElementsByTagNameNS(W_NS, 'fldChar').length > 0);
    expect(deleted).toHaveLength(1);
    expect(inserted).toHaveLength(1);
    const accepted = acceptAllChanges(output);
    const rejected = rejectAllChanges(output);
    expect(extractRoundTripComparisonText(accepted)).toBe('14.7.2');
    expect(extractRoundTripComparisonText(rejected)).toBe('14.7.3');
    const instructions = (xml: string): string => Array.from(
      parseXml(xml).getElementsByTagNameNS(W_NS, 'instrText'),
      (instruction) => instruction.textContent ?? '',
    ).join('');
    expect(instructions(accepted)).toBe(' REF _RefNew \\r \\h ');
    expect(instructions(rejected)).toBe(' REF _RefOld \\r \\h ');
  });

  test('wraps an added complete field in one insertion', () => {
    const original = documentBody('<w:p/>');
    const revised = documentBody(
      '<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
      '<w:r><w:instrText> REF _RefNew \\r \\h </w:instrText></w:r>' +
      '<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>14.3.2</w:t></w:r>' +
      '<w:r><w:fldChar w:fldCharType="end"/></w:r></w:p>',
    );
    const constructed = constructTaggedTree(original, revised);
    const output = serializeTaggedTree(constructed.tree, createPreservePlan(
      original, revised, constructed.tree,
      { author: 'Comparator', date: '2026-08-14T12:00:00Z' },
    ));
    const insertions = Array.from(parseXml(output).getElementsByTagNameNS(W_NS, 'ins')).filter((wrapper) =>
      wrapper.getElementsByTagNameNS(W_NS, 'fldChar').length > 0);
    expect(insertions).toHaveLength(1);
    expect(elementChildren(insertions[0]!)).toHaveLength(5);
    expect(extractRoundTripComparisonText(acceptAllChanges(output))).toBe('14.3.2');
    expect(extractRoundTripComparisonText(rejectAllChanges(output))).toBe('');
  });

  test('does not interleave one original field with multiple revised fields', () => {
    const field = (target: string, result: string) =>
      '<w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
      `<w:r><w:instrText> REF ${target} \\r \\h </w:instrText></w:r>` +
      '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
      `<w:r><w:t>${result}</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>`;
    const original = documentBody(`<w:p>${field('_RefOld', '14.3')}<w:r><w:t> over</w:t></w:r></w:p>`);
    const revised = documentBody(`<w:p>${field('_RefA', '14.3.2')}<w:r><w:t> and </w:t></w:r>${field('_RefB', '14.3.3')}</w:p>`);
    const constructed = constructTaggedTree(original, revised);
    const output = serializeTaggedTree(constructed.tree, createPreservePlan(
      original, revised, constructed.tree,
      { author: 'Comparator', date: '2026-08-14T12:00:00Z' },
    ));
    const document = parseXml(output);
    const fieldWrappers = (kind: 'del' | 'ins') => Array.from(
      document.getElementsByTagNameNS(W_NS, kind),
    ).filter((wrapper) => wrapper.getElementsByTagNameNS(W_NS, 'fldChar').length > 0);
    expect(fieldWrappers('del')).toHaveLength(1);
    expect(fieldWrappers('ins')).toHaveLength(2);
    expect(Array.from(document.getElementsByTagNameNS(W_NS, 'fldChar')).every((field) =>
      ['del', 'ins'].includes((field.parentNode?.parentNode as Element).localName))).toBe(true);
    expect(extractRoundTripComparisonText(acceptAllChanges(output))).toBe('14.3.2 and 14.3.3');
    expect(extractRoundTripComparisonText(rejectAllChanges(output))).toBe('14.3 over');
  });

  test('does not wrap a volatile rendered-page-break marker inside a run revision', () => {
    const textValue = 'repay indebtedness and satisfy liabilities of the Fund.';
    const original = documentBody(`<w:p><w:r><w:t>${textValue}</w:t></w:r></w:p>`);
    const revised = documentBody(`<w:p><w:r><w:lastRenderedPageBreak/><w:t>${textValue}</w:t></w:r></w:p>`);
    const constructed = constructTaggedTree(original, revised);
    const output = serializeTaggedTree(constructed.tree, createPreservePlan(
      original, revised, constructed.tree,
      { author: 'Comparator', date: '2026-08-14T12:00:00Z' },
    ));
    const document = parseXml(output);
    const marker = document.getElementsByTagNameNS(W_NS, 'lastRenderedPageBreak')[0]!;
    expect((marker.parentNode as Element).localName).toBe('r');
    expect(document.getElementsByTagNameNS(W_NS, 'ins')).toHaveLength(0);
    expect(extractRoundTripComparisonText(acceptAllChanges(output))).toBe(textValue);
    expect(extractRoundTripComparisonText(rejectAllChanges(output))).toBe(textValue);
  });

  test('lifts changed field instructions to legal run-level revisions', () => {
    // @conformance ECMA-376 edition 5, Part 1 § 17.16.13
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
    const original = documentBody(`<w:p>${completeField('REF _Ref1 \\r \\h ', 'clause')}</w:p>`);
    const revised = documentBody(`<w:p>${completeField(' REF _Ref1 \\r \\h ', 'clause')}</w:p>`);
    const constructed = constructTaggedTree(original, revised);
    const output = serializeTaggedTree(constructed.tree, createPreservePlan(
      original, revised, constructed.tree,
      { author: 'Comparator', date: '2026-08-25T12:00:00Z' },
    ));
    const document = parseXml(output);

    expect(Array.from(document.getElementsByTagNameNS(W_NS, 'del')).every((wrapper) =>
      (wrapper.parentNode as Element).localName !== 'r')).toBe(true);
    expect(document.getElementsByTagNameNS(W_NS, 'delInstrText')).toHaveLength(1);
    expect(document.getElementsByTagNameNS(W_NS, 'del')[0]?.getElementsByTagNameNS(W_NS, 'r')).toHaveLength(1);
    expect(acceptAllChanges(output)).toContain(' REF _Ref1 \\r \\h ');
    expect(rejectAllChanges(output)).toContain('REF _Ref1 \\r \\h ');
  });

  test('lifts aligned footnote references outside their containing runs', () => {
    // @conformance ECMA-376 edition 5, Part 1 § 17.11.14
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
    const original = documentBody(
      '<w:p><w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr>' +
      '<w:footnoteReference w:id="24"/></w:r></w:p>',
    );
    const revised = documentBody(
      '<w:p><w:r><w:rPr><w:rStyle w:val="FootnoteReference"/><w:b/></w:rPr>' +
      '<w:footnoteReference w:id="25"/></w:r></w:p>',
    );
    const constructed = constructTaggedTree(original, revised);
    const output = serializeTaggedTree(constructed.tree, createPreservePlan(
      original, revised, constructed.tree,
      { author: 'Comparator', date: '2026-08-25T12:00:00Z' },
    ));
    const document = parseXml(output);

    expect(Array.from(document.getElementsByTagNameNS(W_NS, 'del')).every((wrapper) =>
      (wrapper.parentNode as Element).localName !== 'r')).toBe(true);
    expect(Array.from(document.getElementsByTagNameNS(W_NS, 'ins')).every((wrapper) =>
      (wrapper.parentNode as Element).localName !== 'r')).toBe(true);
    const acceptedReference = parseXml(acceptAllChanges(output))
      .getElementsByTagNameNS(W_NS, 'footnoteReference')[0]!;
    const rejectedReference = parseXml(rejectAllChanges(output))
      .getElementsByTagNameNS(W_NS, 'footnoteReference')[0]!;
    expect(acceptedReference.getAttributeNS(W_NS, 'id')).toBe('25');
    expect(rejectedReference.getAttributeNS(W_NS, 'id')).toBe('24');
  });

  test('lifts changed DrawingML anchors to revision-wrapped runs', () => {
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
    const drawing = (anchorId: string) =>
      '<w:r><w:drawing><wp:anchor xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" ' +
      `xmlns:wp14="http://schemas.microsoft.com/office/word/2010/wordprocessingDrawing" wp14:anchorId="${anchorId}"/>` +
      '</w:drawing></w:r>';
    const original = documentBody(`<w:p>${drawing('OLD')}</w:p>`);
    const revised = documentBody(`<w:p>${drawing('NEW')}</w:p>`);
    const constructed = constructTaggedTree(original, revised);
    const output = serializeTaggedTree(constructed.tree, createPreservePlan(
      original, revised, constructed.tree,
      { author: 'Comparator', date: '2026-08-25T12:00:00Z' },
    ));
    const document = parseXml(output);

    expect(Array.from(document.getElementsByTagNameNS(W_NS, 'del')).every((wrapper) =>
      (wrapper.parentNode as Element).localName !== 'drawing')).toBe(true);
    expect(Array.from(document.getElementsByTagNameNS(W_NS, 'ins')).every((wrapper) =>
      (wrapper.parentNode as Element).localName !== 'drawing')).toBe(true);
    expect(document.getElementsByTagNameNS(W_NS, 'del')[0]?.getElementsByTagNameNS(W_NS, 'drawing')).toHaveLength(1);
    expect(document.getElementsByTagNameNS(W_NS, 'ins')[0]?.getElementsByTagNameNS(W_NS, 'drawing')).toHaveLength(1);
    expect(acceptAllChanges(output)).toContain('anchorId="NEW"');
    expect(rejectAllChanges(output)).toContain('anchorId="OLD"');
  });

  test('keeps deleted-paragraph bookmark boundaries around the tracked text', () => {
    const original = documentBody(
      '<w:p><w:bookmarkStart w:id="7" w:name="Clause"/>' +
      '<w:r><w:t>Deleted clause</w:t></w:r><w:bookmarkEnd w:id="7"/></w:p>',
    );
    const revised = documentBody('');
    const constructed = constructTaggedTree(original, revised);
    const output = serializeTaggedTree(constructed.tree, createPreservePlan(
      original, revised, constructed.tree,
      { author: 'Comparator', date: '2026-08-14T12:00:00Z' },
    ));
    const document = parseXml(output);
    const start = document.getElementsByTagNameNS(W_NS, 'bookmarkStart')[0]!;
    const end = document.getElementsByTagNameNS(W_NS, 'bookmarkEnd')[0]!;
    expect((start.parentNode as Element).localName).toBe('p');
    expect(end.parentNode).toBe(start.parentNode);
    expect(document.getElementsByTagNameNS(W_NS, 'delText')).toHaveLength(1);
    const accepted = acceptAllChanges(output);
    const rejected = rejectAllChanges(output);
    expect(extractRoundTripComparisonText(accepted)).toBe('');
    expect(parseXml(accepted).getElementsByTagNameNS(W_NS, 'bookmarkStart')).toHaveLength(0);
    expect(parseXml(accepted).getElementsByTagNameNS(W_NS, 'bookmarkEnd')).toHaveLength(0);
    expect(extractRoundTripComparisonText(rejected)).toBe('Deleted clause');
    expect(parseXml(rejected).getElementsByTagNameNS(W_NS, 'bookmarkStart')).toHaveLength(1);
    expect(parseXml(rejected).getElementsByTagNameNS(W_NS, 'bookmarkEnd')).toHaveLength(1);
  });

  test('coalesces only eligible U+0020 replacement chains in readable mode', () => {
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
    const serializeReplacement = (
      before: string,
      after: string,
      revisionGrouping: 'token-minimal' | 'readable-whitespace',
    ): string => {
      const original = documentBody(`<w:p><w:r><w:t>${before}</w:t></w:r></w:p>`);
      const revised = documentBody(`<w:p><w:r><w:t>${after}</w:t></w:r></w:p>`);
      const constructed = constructTaggedTree(original, revised);
      return serializeTaggedTree(constructed.tree, createPreservePlan(
        original, revised, constructed.tree,
        { author: 'Comparator', date: '2026-09-23T12:00:00Z' },
      ), { revisionGrouping });
    };

    const minimal = serializeReplacement('The old red term.', 'The new blue term.', 'token-minimal');
    const readable = serializeReplacement('The old red term.', 'The new blue term.', 'readable-whitespace');
    expect(parseXml(minimal).getElementsByTagNameNS(W_NS, 'del')).toHaveLength(2);
    expect(parseXml(minimal).getElementsByTagNameNS(W_NS, 'ins')).toHaveLength(2);
    const readableDocument = parseXml(readable);
    expect(readableDocument.getElementsByTagNameNS(W_NS, 'del')).toHaveLength(1);
    expect(readableDocument.getElementsByTagNameNS(W_NS, 'ins')).toHaveLength(1);
    expect(readableDocument.getElementsByTagNameNS(W_NS, 'del')[0]!.textContent).toBe('old red');
    expect(readableDocument.getElementsByTagNameNS(W_NS, 'ins')[0]!.textContent).toBe('new blue');
    expect(extractRoundTripComparisonText(rejectAllChanges(readable))).toBe('The old red term.');
    expect(extractRoundTripComparisonText(acceptAllChanges(readable))).toBe('The new blue term.');

    const punctuation = serializeReplacement('The old, red term.', 'The new, blue term.', 'readable-whitespace');
    expect(parseXml(punctuation).getElementsByTagNameNS(W_NS, 'del')).toHaveLength(2);
    expect(parseXml(punctuation).getElementsByTagNameNS(W_NS, 'ins')).toHaveLength(2);
  });

  test('serializes whole-row changes as row-property markers', () => {
    const row = '<w:tr><w:tc><w:p><w:r><w:t>Row</w:t></w:r></w:p></w:tc></w:tr>';
    for (const [originalXml, revisedXml, kind] of [
      [`<w:tbl>${row}</w:tbl>`, '<w:tbl/>', 'del'],
      ['<w:tbl/>', `<w:tbl>${row}</w:tbl>`, 'ins'],
    ] as const) {
      const original = documentBody(originalXml);
      const revised = documentBody(revisedXml);
      const constructed = constructTaggedTree(original, revised);
      const output = serializeTaggedTree(constructed.tree, createPreservePlan(
        original, revised, constructed.tree,
        { author: 'Comparator', date: '2026-08-14T12:00:00Z' },
      ));
      const document = parseXml(output);
      const marker = document.getElementsByTagNameNS(W_NS, kind)[0]!;
      expect((marker.parentNode as Element).localName).toBe('trPr');
      expect((marker.parentNode?.parentNode as Element).localName).toBe('tr');
      expect(Array.from(document.getElementsByTagNameNS(W_NS, kind)).some((wrapper) =>
        wrapper.getElementsByTagNameNS(W_NS, 'tr').length > 0)).toBe(false);
      expect(extractRoundTripComparisonText(acceptAllChanges(output))).toBe(kind === 'ins' ? 'Row' : '');
      expect(extractRoundTripComparisonText(rejectAllChanges(output))).toBe(kind === 'del' ? 'Row' : '');
    }
  });
});

/**
 * Identical text with identical formatting must align regardless of how it is
 * segmented into runs, while formatting boundaries stay token boundaries.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1142
 */
describe('mixed-format run re-segmentation (#1142)', () => {
  const bold = '<w:rPr><w:b/></w:rPr>';
  const run = (value: string, properties = ''): string =>
    `<w:r>${properties}<w:t xml:space="preserve">${value}</w:t></w:r>`;
  // Mirrors the NVCA Voting Agreement preamble: a bold defined term, then
  // plain text whose closing punctuation is split `)` + `,` in one version
  // and merged `),` in the other.
  const segmented = (term: string): string => `<w:p>${[
    run('This agreement is made by ', ''),
    run(term, bold),
    run(' (the “', ''),
    run('Parent', bold),
    run('”', ''),
    run(')', ''),
    run(', and the holders (the “', ''),
    run('Holders', bold),
    run('”', ''),
    run(')', ''),
    run('.', ''),
  ].join('')}</w:p>`;
  const merged = (term: string): string => `<w:p>${[
    run('This agreement is made by ', ''),
    run(term, bold),
    run(' (the “', ''),
    run('Parent', bold),
    run('”), and the holders (the “', ''),
    run('Holders', bold),
    run('”).', ''),
  ].join('')}</w:p>`;
  const serialize = (
    originalXml: string,
    revisedXml: string,
    revisionGrouping: 'token-minimal' | 'readable-whitespace' = 'token-minimal',
  ): string => {
    const original = documentBody(originalXml);
    const revised = documentBody(revisedXml);
    const constructed = constructTaggedTree(original, revised);
    return serializeTaggedTree(constructed.tree, createPreservePlan(
      original, revised, constructed.tree,
      { author: 'Comparator', date: '2026-10-03T00:00:00Z' },
    ), { revisionGrouping });
  };
  const revisionTexts = (xml: string, localName: 'del' | 'ins'): string[] =>
    Array.from(parseXml(xml).getElementsByTagNameNS(W_NS, localName))
      .map((wrapper) => wrapper.textContent ?? '');
  const compareBodies = async (originalXml: string, revisedXml: string) =>
    compareDocuments(
      await buildDocxFromBodyXml(originalXml),
      await buildDocxFromBodyXml(revisedXml),
      { author: 'Comparator', date: new Date('2026-10-03T00:00:00Z') },
    );

  test('reports a one-word edit once when punctuation runs were re-segmented', async () => {
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
    for (const [originalXml, revisedXml] of [
      [segmented('Company'), merged('SMOKEWORD')],
      [merged('Company'), segmented('SMOKEWORD')],
    ] as const) {
      const output = serialize(originalXml, revisedXml);
      expect(revisionTexts(output, 'del')).toEqual(['Company']);
      expect(revisionTexts(output, 'ins')).toEqual(['SMOKEWORD']);
      expect(extractRoundTripComparisonText(rejectAllChanges(output)))
        .toBe('This agreement is made by Company (the “Parent”), and the holders (the “Holders”).');
      expect(extractRoundTripComparisonText(acceptAllChanges(output)))
        .toBe('This agreement is made by SMOKEWORD (the “Parent”), and the holders (the “Holders”).');

      const { stats } = await compareBodies(originalXml, revisedXml);
      expect(stats).toMatchObject({
        insertedRanges: 1, deletedRanges: 1, insertedAtoms: 1, deletedAtoms: 1, formatChanges: 0,
      });
    }
  });

  test('reports no insertion or deletion ranges or atoms for re-segmentation alone', async () => {
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
    const output = serialize(segmented('Company'), merged('Company'));
    expect(revisionTexts(output, 'del')).toEqual([]);
    expect(revisionTexts(output, 'ins')).toEqual([]);
    const { stats } = await compareBodies(segmented('Company'), merged('Company'));
    expect(stats).toMatchObject({
      insertions: 0, deletions: 0, insertedRanges: 0, deletedRanges: 0,
      insertedAtoms: 0, deletedAtoms: 0, formatChanges: 0,
    });
  });

  test('still reports a formatting change at a run boundary beside a text edit', async () => {
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
    // `Fee` loses bold and `)` + `,` are merged while one word changes.
    const originalXml = `<w:p>${[
      run('The ', ''), run('Company', bold), run(' shall pay the ', ''),
      run('Fee', bold), run(' (as defined', ''), run(')', ''), run(',', ''), run(' now.', ''),
    ].join('')}</w:p>`;
    const revisedXml = `<w:p>${[
      run('The ', ''), run('SMOKEWORD', bold), run(' shall pay the Fee (as defined), now.', ''),
    ].join('')}</w:p>`;
    const output = serialize(originalXml, revisedXml);
    expect(revisionTexts(output, 'del')).toEqual(['Company']);
    expect(revisionTexts(output, 'ins')).toEqual(['SMOKEWORD']);
    const changed = Array.from(parseXml(output).getElementsByTagNameNS(W_NS, 'rPrChange'))
      .map((change) => ((change.parentNode as Element).parentNode as Element).textContent);
    expect(changed).toEqual(['Fee']);
    expect(extractRoundTripComparisonText(rejectAllChanges(output)))
      .toBe('The Company shall pay the Fee (as defined), now.');
    expect(extractRoundTripComparisonText(acceptAllChanges(output)))
      .toBe('The SMOKEWORD shall pay the Fee (as defined), now.');

    // `formatChanges` counts tagged-tree property deltas, not the run-level
    // deltas a refined text gap emits (#937), so it is not asserted here.
    const { stats } = await compareBodies(originalXml, revisedXml);
    expect(stats).toMatchObject({
      insertedRanges: 1, deletedRanges: 1, insertedAtoms: 1, deletedAtoms: 1,
    });
  });

  test('keeps a formatting boundary as a token boundary when text changes across it', () => {
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
    // `Comp` is bold and `any` plain in the original, so the word is two
    // differently formatted tokens and cannot align with the plain `Company`.
    const output = serialize(
      `<w:p>${run('Comp', bold)}${run('any terms, as amended.', '')}</w:p>`,
      `<w:p>${run('Company terms, as revised.', '')}</w:p>`,
    );
    expect(revisionTexts(output, 'del')).toEqual(['Comp', 'any', 'amended']);
    expect(revisionTexts(output, 'ins')).toEqual(['Company', 'revised']);
    const deletedBold = Array.from(parseXml(output).getElementsByTagNameNS(W_NS, 'del'))
      .filter((wrapper) => wrapper.getElementsByTagNameNS(W_NS, 'b').length > 0)
      .map((wrapper) => wrapper.textContent);
    expect(deletedBold).toEqual(['Comp']);
    expect(extractRoundTripComparisonText(rejectAllChanges(output))).toBe('Company terms, as amended.');
    expect(extractRoundTripComparisonText(acceptAllChanges(output))).toBe('Company terms, as revised.');
  });

  test('keeps readable whitespace bridges to gaps with one formatting signature', () => {
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
    const uniform = serialize(
      `<w:p>${run('The old red ', '')}${run('term', '')}${run('.', '')}</w:p>`,
      `<w:p>${run('The new blue term.', '')}</w:p>`,
      'readable-whitespace',
    );
    expect(revisionTexts(uniform, 'del')).toEqual(['old red']);
    expect(revisionTexts(uniform, 'ins')).toEqual(['new blue']);
    const mixed = serialize(
      `<w:p>${run('The ', '')}${run('old', bold)}${run(' red term.', '')}</w:p>`,
      `<w:p>${run('The ', '')}${run('new', bold)}${run(' blue term.', '')}</w:p>`,
      'readable-whitespace',
    );
    expect(revisionTexts(mixed, 'del')).toEqual(['old', 'red']);
    expect(revisionTexts(mixed, 'ins')).toEqual(['new', 'blue']);
    expect(extractRoundTripComparisonText(rejectAllChanges(mixed))).toBe('The old red term.');
    expect(extractRoundTripComparisonText(acceptAllChanges(mixed))).toBe('The new blue term.');
  });

  const publish = (
    originalParagraphs: readonly string[],
    revisedParagraphs: readonly string[],
    options: Partial<Parameters<typeof buildTaggedTreePublication>[0]> = {},
  ) => buildTaggedTreePublication({
    originalXml: `<w:document xmlns:w="${W_NS}"><w:body>${originalParagraphs.join('')}</w:body></w:document>`,
    revisedXml: `<w:document xmlns:w="${W_NS}"><w:body>${revisedParagraphs.join('')}</w:body></w:document>`,
    author: 'Comparator',
    date: new Date('2026-10-03T00:00:00Z'),
    detectMoves: false,
    ...options,
  });

  test('keeps adjacent runs from different attributed operations in separate revisions', () => {
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
    const paragraph = (runs: string): string =>
      `<w:p><w:bookmarkStart w:id="0" w:name="_safe_docx_p_1"/>${runs}<w:bookmarkEnd w:id="0"/></w:p>`;
    const range = (operationId: string, start: number, end: number) => ({
      operationId, side: 'revised' as const,
      startParagraphId: '_safe_docx_p_1', endParagraphId: '_safe_docx_p_1', start, end,
    });
    // `blue` (operation A) and `stone` (operation B) share formatting and
    // abut without a space, so one concatenated token would span both.
    const publication = publish(
      [paragraph(run('Old', bold) + run(' red') + run('wood'))],
      [paragraph(run('New', bold) + run(' blue') + run('stone'))],
      // Token-minimal on purpose: this pins per-operation run splitting, which
      // readable-semantic regrouping (now the default, #1526) would merge.
      { revisionAttributionRanges: [range('A', 4, 8), range('B', 8, 13)], revisionGrouping: 'token-minimal' },
    );
    const inserted = Array.from(parseXml(publication.xml).getElementsByTagNameNS(W_NS, 'ins'))
      .map((wrapper) => [wrapper.getAttribute(publication.operationProvenanceAttribute), wrapper.textContent]);
    expect(publication.operationProvenanceAttribute).toBe('data-safe-docx-operation');
    expect(inserted).toEqual([[null, 'New'], ['A', 'blue'], ['B', 'stone']]);
    expect(resolveTaggedRevisionAttributions(publication.xml, ['A', 'B'], publication.operationProvenanceAttribute).attributions
      .map((attribution) => attribution.operationId)).toEqual(['A', 'B']);
  });

  test('weighs atoms without the whitespace merged around removed or moved runs', () => {
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
    const paragraph = (...texts: string[]): string => `<w:p>${texts.map((text) => run(text)).join('')}</w:p>`;
    // Deleting a word that sits in its own run leaves `prefix  suffix`.
    const deletion = publish(
      [paragraph('Keep the prefix ', 'Company', ' suffix unchanged.')],
      [paragraph('Keep the prefix ', ' suffix unchanged.')],
    );
    expect(deletion.stats).toMatchObject({ deletedRanges: 1, insertedRanges: 0, deletedAtoms: 1, insertedAtoms: 0 });
    // A moved run is left out of its paragraphs' atom streams.
    const alpha = ['Alpha keeps the same prefix ', ' suffix remains unchanged.'];
    const beta = ['Beta keeps a different prefix ', ' suffix remains unchanged.'];
    const move = (extra: string[]) => publish(
      [paragraph(alpha[0]!, 'cat', ...extra, alpha[1]!), paragraph(...beta)],
      [paragraph(...alpha), paragraph(beta[0]!, 'cat', beta[1]!)],
      { detectMoves: true },
    );
    const pure = move([]);
    expect(pure.moves).toHaveLength(1);
    expect(pure.stats).toMatchObject({ insertedRanges: 0, deletedRanges: 0, insertedAtoms: 0, deletedAtoms: 0 });
    const withDeletion = move(['old']);
    expect(withDeletion.moves).toHaveLength(1);
    expect(withDeletion.stats).toMatchObject({ insertedRanges: 0, deletedRanges: 1, insertedAtoms: 0, deletedAtoms: 1 });
    // An independently deleted space beside a moved run still counts.
    const spaceBesideMove = publish(
      [paragraph(alpha[0]!, ' cat ', ' ', alpha[1]!), paragraph(...beta)],
      [paragraph(...alpha), paragraph(beta[0]!, ' cat ', beta[1]!)],
      { detectMoves: true },
    );
    expect(spaceBesideMove.moves).toHaveLength(1);
    expect(spaceBesideMove.stats).toMatchObject({ deletedRanges: 1, insertedAtoms: 0, deletedAtoms: 1 });
  });

  test('weighs whitespace edits independently of run segmentation', () => {
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
    const paragraph = (...texts: string[]): string => `<w:p>${texts.map((text) => run(text)).join('')}</w:p>`;
    // Moving a long space run does not unalign the words around it: nine
    // spaces leave one gap and ten arrive at the end.
    const moved = publish([paragraph('a          b c d e')], [paragraph('a b c d e          ')]);
    expect(moved.stats).toMatchObject({ insertedAtoms: 1, deletedAtoms: 1 });
    // The same three spaces split differently by run boundaries.
    const shifted = publish([paragraph('a ', '  b')], [paragraph('a  ', ' b')]);
    expect(shifted.stats).toMatchObject({ insertedRanges: 0, deletedRanges: 0, insertedAtoms: 0, deletedAtoms: 0 });
    const split = publish([paragraph('Keep the ', ' double space.')], [paragraph('Keep the  double space.')]);
    expect(split.stats).toMatchObject({ insertedRanges: 0, deletedRanges: 0, insertedAtoms: 0, deletedAtoms: 0 });
    // A deleted paragraph weighs the same however its text is split.
    const unchanged = paragraph('unchanged');
    expect(publish([paragraph('a ', ' b'), unchanged], [unchanged]).stats.deletedAtoms)
      .toBe(publish([paragraph('a  b'), unchanged], [unchanged]).stats.deletedAtoms);
  });
});

/**
 * Characterisation of the tracked-change wrappers the serializer creates
 * (run wrappers, paragraph-mark markers, whole-paragraph content wrappers,
 * row markers and section-break marks): element name, every attribute in
 * order (namespace declarations included) and the value of each. Pinned
 * before their construction moved to docx-core's emitter, so the same
 * expectations show the output did not change.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1911
 */
describe('serializer revision wrapper attributes (#1911)', () => {
  const DATE = '2026-12-18T00:00:00Z';
  const WRAPPER_LOCALS = new Set(['ins', 'del', 'moveFrom', 'moveTo']);
  const W_DECLARATION = `xmlns:w=${W_NS}`;
  const meta = (id: number) => `w:id=${id} w:author=Comparator w:date=${DATE}`;

  /** A body whose WordprocessingML elements use `prefix`. */
  const prefixedBody = (xml: string, prefix: string): Element => {
    const body = prefix === 'w'
      ? xml
      : xml.replaceAll('<w:', `<${prefix}:`).replaceAll('</w:', `</${prefix}:`).replaceAll(' w:', ` ${prefix}:`);
    return parseXml(
      `<${prefix}:document xmlns:${prefix}="${W_NS}"><${prefix}:body>${body}</${prefix}:body></${prefix}:document>`,
    ).getElementsByTagNameNS(W_NS, 'body')[0]!;
  };
  const serialize = (originalXml: string, revisedXml: string, prefix = 'w'): string => {
    const original = prefixedBody(originalXml, prefix);
    const revised = prefixedBody(revisedXml, prefix);
    const constructed = constructTaggedTree(original, revised);
    return serializeTaggedTree(constructed.tree, createPreservePlan(original, revised, constructed.tree, {
      author: 'Comparator', date: DATE,
    }), { moves: constructed.moves });
  };
  /** `parent>name attr=value ...` for every wrapper, in document order. */
  const wrappers = (output: string): string[] =>
    Array.from(parseXml(output).getElementsByTagNameNS(W_NS, '*'))
      .filter((element) => WRAPPER_LOCALS.has(element.localName))
      .map((element) => [
        `${(element.parentNode as Element).localName}>${element.nodeName}`,
        ...Array.from(element.attributes, (attribute) => `${attribute.name}=${attribute.value}`),
      ].join(' '));
  const paragraph = (value: string, properties = ''): string =>
    `<w:p>${properties}<w:r><w:t xml:space="preserve">${value}</w:t></w:r></w:p>`;
  const row = '<w:tr><w:tc><w:p><w:r><w:t>Row</w:t></w:r></w:p></w:tc></w:tr>';
  const rowWithProperties = '<w:tr><w:trPr><w:cantSplit/></w:trPr><w:tc><w:p><w:r><w:t>Row</w:t></w:r></w:p></w:tc></w:tr>';
  const sectionBreak = '<w:pPr><w:sectPr><w:pgSz w:w="10000" w:h="15840"/></w:sectPr></w:pPr>';
  const first = 'The quick brown fox jumps over the lazy dog near the riverbank today.';
  const second = 'Payment terms are net thirty days from the date of each invoice issued.';
  const CASES: ReadonlyArray<{ label: string; original: string; revised: string; prefixes: readonly string[]; expected: (declare: string) => string[] }> = [
    {
      label: 'run-level replacement',
      original: paragraph('Alpha beta'),
      revised: paragraph('Alpha gamma'),
      prefixes: ['w', 'x'],
      expected: (declare) => [`p>w:del ${declare}${meta(4)}`, `p>w:ins ${declare}${meta(5)}`],
    },
    {
      label: 'inserted paragraph',
      original: paragraph('A'),
      revised: paragraph('A') + paragraph('Brand new'),
      prefixes: ['w', 'x'],
      expected: (declare) => [`rPr>w:ins ${meta(6)}`, `p>w:ins ${declare}${meta(7)}`],
    },
    {
      label: 'deleted paragraph',
      original: paragraph('A') + paragraph('Gone away'),
      revised: paragraph('A'),
      prefixes: ['w', 'x'],
      expected: (declare) => [`rPr>w:del ${meta(6)}`, `p>w:del ${declare}${meta(7)}`],
    },
    {
      label: 'deleted table row',
      original: `<w:tbl>${row}</w:tbl>`,
      revised: '<w:tbl/>',
      prefixes: ['w', 'x'],
      expected: (declare) => [`trPr>w:del ${meta(4)}`, `p>w:del ${declare}${meta(6)}`],
    },
    {
      label: 'inserted table row',
      original: '<w:tbl/>',
      revised: `<w:tbl>${row}</w:tbl>`,
      prefixes: ['w', 'x'],
      expected: (declare) => [`trPr>w:ins ${meta(4)}`, `rPr>w:ins ${meta(5)}`, `p>w:ins ${declare}${meta(6)}`],
    },
    // A row that already has row properties: its marker goes under the
    // part's own `trPr`, so in a part with another prefix the marker itself
    // declares `w`. This placement is the one where a marker built with
    // un-namespaced attributes would serialise differently.
    {
      label: 'deleted table row with row properties',
      original: `<w:tbl>${rowWithProperties}</w:tbl>`,
      revised: '<w:tbl/>',
      prefixes: ['w', 'x'],
      expected: (declare) => [`trPr>w:del ${declare}${meta(4)}`, `p>w:del ${declare}${meta(6)}`],
    },
    {
      label: 'inserted table row with row properties',
      original: '<w:tbl/>',
      revised: `<w:tbl>${rowWithProperties}</w:tbl>`,
      prefixes: ['w', 'x'],
      expected: (declare) => [`trPr>w:ins ${declare}${meta(4)}`, `rPr>w:ins ${meta(5)}`, `p>w:ins ${declare}${meta(6)}`],
    },
    {
      label: 'moved paragraphs',
      original: paragraph(first) + paragraph('mid') + paragraph(second),
      revised: paragraph(second) + paragraph('mid') + paragraph(first),
      prefixes: ['w', 'x'],
      expected: (declare) => [
        `rPr>w:moveFrom ${meta(6)}`, `p>w:moveFrom ${declare}${meta(7)}`,
        `rPr>w:moveFrom ${meta(8)}`, `p>w:moveFrom ${declare}${meta(9)}`,
        `rPr>w:moveTo ${meta(13)}`, `p>w:moveTo ${declare}${meta(14)}`,
        `rPr>w:moveTo ${meta(15)}`, `p>w:moveTo ${declare}${meta(16)}`,
      ],
    },
    // Tagged-tree construction refuses a paragraph-property difference
    // written with another prefix (see the tests after this loop), so these
    // two cases run in `w` parts only.
    {
      label: 'added section break',
      original: paragraph('One') + paragraph('Two'),
      revised: paragraph('One', sectionBreak) + paragraph('Two'),
      prefixes: ['w'],
      expected: () => [`rPr>w:ins ${meta(6)}`, `rPr>w:del ${meta(7)}`],
    },
    {
      label: 'removed section break',
      original: paragraph('One', sectionBreak) + paragraph('Two'),
      revised: paragraph('One') + paragraph('Two'),
      prefixes: ['w'],
      expected: () => [`rPr>w:ins ${meta(6)}`, `rPr>w:del ${meta(7)}`],
    },
  ];

  for (const { label, original, revised, prefixes, expected } of CASES) {
    for (const prefix of prefixes) {
      // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
      test(`pins the wrappers of: ${label}, in a part with prefix ${prefix}`, () => {
        // A wrapper whose parent is in another prefix declares `w` first.
        expect(wrappers(serialize(original, revised, prefix)))
          .toEqual(expected(prefix === 'w' ? '' : `${W_DECLARATION} `));
      });
    }
  }

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  test('pins the serialised run wrappers in a part with another prefix', () => {
    expect(serialize(paragraph('Alpha beta'), paragraph('Alpha gamma'), 'x')).toBe(
      `<x:body xmlns:x="${W_NS}"><x:p><x:r><x:t xml:space="preserve">Alpha </x:t></x:r>` +
      `<w:del xmlns:w="${W_NS}" w:id="4" w:author="Comparator" w:date="${DATE}"><x:r><w:delText>beta</w:delText></x:r></w:del>` +
      `<w:ins xmlns:w="${W_NS}" w:id="5" w:author="Comparator" w:date="${DATE}"><x:r><x:t>gamma</x:t></x:r></w:ins></x:p></x:body>`,
    );
  });

  // A section break added or removed is a paragraph-property difference.
  // Tagged-tree construction records it as a paragraph-property delta and
  // refuses a side written <x:pPr>, so neither section-break mark is reached
  // with paragraph properties under another prefix. Identical x:pPr on both
  // sides carry no delta, and with no break added or removed no mark is made.
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.20
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test('refuses an added or removed section break whose paragraph properties use another prefix', () => {
    const xParagraph = (value: string, properties = ''): string =>
      `<x:p xmlns:x="${W_NS}">${properties}<x:r><x:t>${value}</x:t></x:r></x:p>`;
    const xBreak = '<x:pPr><x:sectPr><x:pgSz x:w="10000" x:h="15840"/></x:sectPr></x:pPr>';
    expect(() => serialize(xParagraph('One') + xParagraph('Two'), xParagraph('One', xBreak) + xParagraph('Two')))
      .toThrow('property delta at paragraph scope carries <x:pPr> on the revised side, but paragraph scope is carried by <w:pPr>');
    expect(() => serialize(xParagraph('One', xBreak) + xParagraph('Two'), xParagraph('One') + xParagraph('Two')))
      .toThrow('property delta at paragraph scope carries <x:pPr> on the original side, but paragraph scope is carried by <w:pPr>');
  });

  // Construction checks only the paragraph-properties element's qualified
  // name. Paragraph properties written <w:pPr> whose mark properties rebind
  // `w` to another namespace pass, so the inserted mark of an added section
  // break must declare `w` itself. The deleted mark sits in the boundary
  // paragraph, which the serializer builds with the `w` prefix, so it never
  // declares `w`.
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.20
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test('pins the section-break marks when the mark properties rebind w', () => {
    const OTHER_NS = 'urn:example:not-wml';
    const xParagraph = (value: string, properties = ''): string =>
      `<x:p xmlns:x="${W_NS}">${properties}<x:r><x:t>${value}</x:t></x:r></x:p>`;
    const mark = `<x:rPr xmlns:w="${OTHER_NS}"><x:b/></x:rPr>`;
    const output = serialize(
      xParagraph('One', `<w:pPr>${mark}</w:pPr>`) + xParagraph('Two'),
      xParagraph('One', `<w:pPr>${mark}<x:sectPr><x:pgSz x:w="10000" x:h="15840"/></x:sectPr></w:pPr>`) + xParagraph('Two'),
    );
    expect(wrappers(output)).toEqual([`rPr>w:ins ${W_DECLARATION} ${meta(6)}`, `rPr>w:del ${meta(7)}`]);
    expect(Array.from(parseXml(output).getElementsByTagNameNS(W_NS, '*'))
      .filter((element) => element.localName === 'ins' || element.localName === 'del')
      .map((element) => [
        `${(element.parentNode as Element).nodeName}>${element.nodeName}`,
        ...Array.from(element.attributes, (attribute) => `${attribute.name}{${attribute.namespaceURI}}`),
      ].join(' ')))
      .toEqual([
        `x:rPr>w:ins xmlns:w{http://www.w3.org/2000/xmlns/} w:id{${W_NS}} w:author{${W_NS}} w:date{${W_NS}}`,
        `w:rPr>w:del w:id{${W_NS}} w:author{${W_NS}} w:date{${W_NS}}`,
      ]);
    expect(output).toContain(
      `<x:rPr xmlns:w="${OTHER_NS}"><w:ins xmlns:w="${W_NS}" w:id="6" w:author="Comparator" w:date="${DATE}"/><x:b/></x:rPr>`,
    );
    expect(output).toContain(
      `<w:p><w:pPr><w:rPr><w:del w:id="7" w:author="Comparator" w:date="${DATE}"/><x:b xmlns:x="${W_NS}"/></w:rPr></w:pPr></w:p>`,
    );
  });
});

/**
 * Characterisation of the paragraph-mark `w:rPrChange` records the serializer
 * builds from a snapshot it has already filtered: the record that carries a
 * whole-paragraph deletion's or insertion's mark formatting to its
 * predecessor (#1664, both the `del` and the `ins` branch) and the record of
 * a paragraph mark whose formatting changed. Each case pins the record's
 * parent, name, every attribute in order with its namespace and value, and
 * the exact serialised record with its snapshot children. Two cases put the
 * record under an `x:rPr` that binds `w` to another namespace, so the record
 * must declare `w` itself and an attribute outside the WordprocessingML
 * namespace would serialise differently. Pinned before the records'
 * construction moved to docx-core's emitter.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1911
 */
describe('serializer paragraph-mark run-property change records (#1911)', () => {
  const DATE = '2026-12-18T00:00:00Z';
  const W14_NS = 'http://schemas.microsoft.com/office/word/2010/wordml';
  const OTHER_NS = 'urn:example:not-wml';
  const XMLNS_NS = 'http://www.w3.org/2000/xmlns/';
  const serialize = (originalXml: string, revisedXml: string, retainComparisonRevisionMarkers = false): string => {
    const body = (xml: string): Element => parseXml(
      `<w:document xmlns:w="${W_NS}"><w:body>${xml}</w:body></w:document>`,
    ).getElementsByTagNameNS(W_NS, 'body')[0]!;
    const original = body(originalXml);
    const revised = body(revisedXml);
    const constructed = constructTaggedTree(original, revised);
    return serializeTaggedTree(constructed.tree, createPreservePlan(original, revised, constructed.tree, {
      author: 'Comparator', date: DATE,
    }), { moves: constructed.moves, retainComparisonRevisionMarkers });
  };
  const namespaceLabel = (uri: string | null): string =>
    uri === W_NS ? 'W' : uri === XMLNS_NS ? 'xmlns' : String(uri);
  /**
   * `parent>name attr=value{namespace} ... | snapshot children` for every
   * WordprocessingML `rPrChange` in the output, in document order.
   */
  const recordShapes = (output: string): string[] =>
    Array.from(parseXml(output).getElementsByTagNameNS(W_NS, 'rPrChange')).map((record) => [
      `${(record.parentNode as Element).nodeName}>${record.nodeName}`,
      ...Array.from(record.attributes, (attribute) =>
        `${attribute.name}=${attribute.value}{${namespaceLabel(attribute.namespaceURI)}}`),
      '|',
      ...elementChildren(record).flatMap((snapshot) => [
        snapshot.nodeName,
        ...elementChildren(snapshot).map((child) => `${child.nodeName}{${namespaceLabel(child.namespaceURI)}}`),
      ]),
    ].join(' '));
  /** Each `<w:rPrChange ...>...</w:rPrChange>` substring of the output, exactly as serialised. */
  const recordTexts = (output: string): string[] => {
    const texts: string[] = [];
    const close = '</w:rPrChange>';
    for (let start = output.indexOf('<w:rPrChange'); start >= 0; start = output.indexOf('<w:rPrChange', start + 1)) {
      texts.push(output.slice(start, output.indexOf(close, start) + close.length));
    }
    return texts;
  };
  const paragraph = (value: string, properties = ''): string =>
    `<w:p>${properties ? `<w:pPr>${properties}</w:pPr>` : ''}<w:r><w:t xml:space="preserve">${value}</w:t></w:r></w:p>`;
  const noteParagraph = (value: string, properties: string): string =>
    `<w:p><w:pPr>${properties}</w:pPr><w:r><w:t xml:space="preserve">${value}</w:t></w:r><w:r><w:footnoteReference w:id="1"/></w:r></w:p>`;
  const table = '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Cell</w:t></w:r></w:p></w:tc></w:tr></w:tbl>';
  /** A mark whose `w` prefix is bound to another namespace, so a record under it declares `w`. */
  const reboundMark = (inner: string): string => `<x:rPr xmlns:x="${W_NS}" xmlns:w="${OTHER_NS}">${inner}</x:rPr>`;
  /** Formatting with a `w14` child and a child in a foreign namespace. */
  const glyphs = `<w:b/><w14:ligatures xmlns:w14="${W14_NS}" w14:val="standard"/><o:extra xmlns:o="${OTHER_NS}"/>`;
  const glyphShapes = `w:b{W} w14:ligatures{${W14_NS}} o:extra{${OTHER_NS}}`;
  const attributes = (id: number): string =>
    `w:id=${id}{W} w:author=Comparator{W} w:date=${DATE}{W}`;
  const attributesText = (id: number): string => `w:id="${id}" w:author="Comparator" w:date="${DATE}"`;
  const keep = 'Keep this paragraph';

  const CASES: ReadonlyArray<{ label: string; original: string; revised: string; shapes: string[]; texts: string[] }> = [
    {
      label: 'a changed paragraph mark whose original formatting has w14 and foreign children',
      original: paragraph('Same', `<w:rPr>${glyphs}</w:rPr>`),
      revised: paragraph('Same', '<w:rPr><w:i/></w:rPr>'),
      shapes: [`w:rPr>w:rPrChange ${attributes(3)} | w:rPr ${glyphShapes}`],
      texts: [`<w:rPrChange ${attributesText(3)}><w:rPr>${glyphs}</w:rPr></w:rPrChange>`],
    },
    {
      label: 'a paragraph mark that gains formatting (empty snapshot)',
      original: paragraph('Same'),
      revised: paragraph('Same', '<w:rPr><w:b/></w:rPr>'),
      shapes: [`w:rPr>w:rPrChange ${attributes(3)} | w:rPr`],
      texts: [`<w:rPrChange ${attributesText(3)}><w:rPr/></w:rPrChange>`],
    },
    {
      label: 'a changed paragraph mark under a mark that rebinds w',
      original: paragraph('Same', '<w:rPr><w:b/></w:rPr>'),
      revised: paragraph('Same', reboundMark('<x:i/>')),
      shapes: [`x:rPr>w:rPrChange xmlns:w=${W_NS}{xmlns} ${attributes(3)} | w:rPr w:b{W}`],
      texts: [`<w:rPrChange xmlns:w="${W_NS}" ${attributesText(3)}><w:rPr><w:b/></w:rPr></w:rPrChange>`],
    },
    {
      // The original's pending record is kept as written; no new record is built.
      label: 'a changed paragraph mark whose original carries its own record',
      original: paragraph('Same', '<w:rPr><w:b/><w:rPrChange w:id="90" w:author="Earlier" w:date="2025-01-01T00:00:00Z"><w:rPr/></w:rPrChange></w:rPr>'),
      revised: paragraph('Same', '<w:rPr><w:i/></w:rPr>'),
      shapes: ['w:rPr>w:rPrChange w:id=90{W} w:author=Earlier{W} w:date=2025-01-01T00:00:00Z{W} | w:rPr'],
      texts: ['<w:rPrChange w:id="90" w:author="Earlier" w:date="2025-01-01T00:00:00Z"><w:rPr/></w:rPrChange>'],
    },
    {
      label: 'a deleted paragraph before a table whose mark formats differently from its predecessor',
      original: paragraph(keep) + paragraph('Gone paragraph text here', `<w:rPr>${glyphs}</w:rPr>`) + table,
      revised: paragraph(keep) + table,
      shapes: [`w:rPr>w:rPrChange ${attributes(14)} | w:rPr ${glyphShapes}`],
      texts: [`<w:rPrChange ${attributesText(14)}><w:rPr>${glyphs}</w:rPr></w:rPrChange>`],
    },
    {
      label: 'a deleted paragraph before a table whose mark rebinds w',
      original: paragraph(keep) + paragraph('Gone paragraph text here', reboundMark('<x:b/>')) + table,
      revised: paragraph(keep) + table,
      shapes: [`x:rPr>w:rPrChange xmlns:w=${W_NS}{xmlns} ${attributes(14)} | w:rPr x:b{W}`],
      texts: [`<w:rPrChange xmlns:w="${W_NS}" ${attributesText(14)}><w:rPr><x:b/></w:rPr></w:rPrChange>`],
    },
    {
      label: 'an inserted paragraph with a note reference before a table whose mark formats differently from its predecessor',
      original: paragraph(keep, '<w:rPr><w:i/></w:rPr>') + table,
      revised: paragraph(keep, '<w:rPr><w:i/></w:rPr>') + noteParagraph('Brand new paragraph text', '<w:rPr><w:b/></w:rPr>') + table,
      shapes: [`w:rPr>w:rPrChange ${attributes(15)} | w:rPr w:i{W}`],
      texts: [`<w:rPrChange ${attributesText(15)}><w:rPr><w:i/></w:rPr></w:rPrChange>`],
    },
  ];

  for (const { label, original, revised, shapes, texts } of CASES) {
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.30
    test(`pins the record of: ${label}`, () => {
      const output = serialize(original, revised);
      expect(recordShapes(output)).toEqual(shapes);
      expect(recordTexts(output)).toEqual(texts);
    });
  }

  // The publication path serialises with the private comparison mark kept and
  // strips it afterwards, so the cases above cannot see it. A mark-format
  // record is a revision of its own and carries the mark, after w:date; a
  // merge-transfer record belongs to the whole-paragraph revision and
  // carries none.
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.30
  test('pins which records carry the comparison mark before it is stripped', () => {
    const bold = '<w:rPr><w:b/></w:rPr>';
    expect(recordShapes(serialize(paragraph('Same', bold), paragraph('Same', '<w:rPr><w:i/></w:rPr>'), true)))
      .toEqual([`w:rPr>w:rPrChange ${attributes(3)} ${COMPARISON_REVISION_ATTRIBUTE}=1{null} | w:rPr w:b{W}`]);
    expect(recordShapes(serialize(paragraph(keep) + paragraph('Gone paragraph text here', bold) + table, paragraph(keep) + table, true)))
      .toEqual([`w:rPr>w:rPrChange ${attributes(14)} | w:rPr w:b{W}`]);
  });
});

/**
 * Characterisation of the `w:trPrChange` record that
 * `addGridRevisionCompanions` gives every row of a table whose grid changed.
 * In every accepted case the tables differ in a column width and no aligned
 * row differs in its row properties, so no row carries a row-property delta
 * and every comparison `w:trPrChange` in the output comes from that
 * function. The cases pin the record's parent, attributes and snapshot for
 * row properties holding the children the snapshot treats differently: none
 * at all, a `w14` and a foreign child, a row-insertion or row-deletion marker
 * the comparison adds, an original pending row marker, and a pending record
 * of the row's own (which suppresses a new record). Rows written with
 * another prefix for WordprocessingML reach the function too when their row
 * properties match on both sides, including rows that rebind `w` so the
 * record must declare it itself; a row-property difference under another
 * prefix is refused by tagged-tree construction when format detection is on
 * (the default).
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1911
 */
describe('serializer grid-companion row-property change records (#1911)', () => {
  const W14_NS = 'http://schemas.microsoft.com/office/word/2010/wordml';
  const OTHER_NS = 'urn:example:not-wml';
  const serialize = (originalXml: string, revisedXml: string, retainComparisonRevisionMarkers = false): string => {
    const original = documentBody(originalXml);
    const revised = documentBody(revisedXml);
    const constructed = constructTaggedTree(original, revised);
    return serializeTaggedTree(constructed.tree, createPreservePlan(original, revised, constructed.tree, {
      author: 'Comparator', date: 'DATE',
    }), { moves: constructed.moves, retainComparisonRevisionMarkers });
  };
  const namespaceLabel = (uri: string | null): string => uri === W_NS ? 'W' : String(uri);
  /**
   * `parent>name attr=value{namespace} ... | snapshot children` for every
   * WordprocessingML `trPrChange` in the output, in document order.
   */
  const recordShapes = (output: string): string[] =>
    Array.from(parseXml(output).getElementsByTagNameNS(W_NS, 'trPrChange')).map((record) => [
      `${(record.parentNode as Element).nodeName}>${record.nodeName}`,
      ...Array.from(record.attributes, (attribute) =>
        `${attribute.name}=${attribute.value}{${namespaceLabel(attribute.namespaceURI)}}`),
      '|',
      ...elementChildren(record).flatMap((snapshot) => [
        snapshot.nodeName,
        ...elementChildren(snapshot).map((child) => `${child.nodeName}{${namespaceLabel(child.namespaceURI)}}`),
      ]),
    ].join(' '));
  /**
   * The row properties around each WordprocessingML `trPrChange` of the
   * output, exactly as serialised, whatever prefix the row properties and the
   * record are written with. Records and row properties are found by
   * namespace and local name; their qualified names then locate the text.
   */
  const rowPropertyTexts = (output: string): string[] => {
    let from = 0;
    return Array.from(parseXml(output).getElementsByTagNameNS(W_NS, 'trPrChange')).map((record) => {
      const properties = record.parentNode as Element;
      if (properties.namespaceURI !== W_NS || properties.localName !== 'trPr') {
        throw new Error(`trPrChange outside row properties: ${properties.nodeName}`);
      }
      const start = output.indexOf(`<${record.nodeName}`, from);
      from = start + 1;
      const open = Math.max(
        output.lastIndexOf(`<${properties.nodeName}>`, start),
        output.lastIndexOf(`<${properties.nodeName} `, start),
      );
      const close = `</${record.nodeName}></${properties.nodeName}>`;
      return output.slice(open, output.indexOf(close, start) + close.length);
    });
  };
  const row = (properties: string, text: string): string =>
    `<w:tr>${properties}<w:tc><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Next ${text}</w:t></w:r></w:p></w:tc></w:tr>`;
  const table = (width: number, rows: string): string =>
    `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid><w:gridCol w:w="${width}"/><w:gridCol w:w="2000"/></w:tblGrid>${rows}</w:tbl>`;
  const widened = (originalRows: string, revisedRows: string = originalRows): [string, string] =>
    [table(1000, originalRows), table(1500, revisedRows)];
  const glyphs = `<w:cantSplit/><w14:extra xmlns:w14="${W14_NS}"/><o:extra xmlns:o="${OTHER_NS}"/>`;
  const attributes = (id: number): string => `w:id=${id}{W} w:author=Comparator{W} w:date=DATE{W}`;
  const attributesText = (id: number): string => `w:id="${id}" w:author="Comparator" w:date="DATE"`;
  const marker = (kind: 'ins' | 'del', id: number): string => `<w:${kind} ${attributesText(id)}/>`;
  /** A row in a `w:tbl` whose WordprocessingML elements use the prefix `x`. */
  const xRow = (rowDeclarations: string, properties: string, text: string): string =>
    `<x:tr xmlns:x="${W_NS}"${rowDeclarations}>${properties}<x:tc><x:p><x:r><x:t>${text}</x:t></x:r></x:p></x:tc></x:tr>`;
  const declaration = `xmlns:w=${W_NS}{http://www.w3.org/2000/xmlns/}`;
  const declarationText = `xmlns:w="${W_NS}"`;

  const CASES: ReadonlyArray<{ label: string; pair: [string, string]; shapes: string[]; texts: string[] }> = [
    {
      label: 'a row without w:trPr (the record goes into a new one)',
      pair: widened(row('', 'Alpha')),
      shapes: [`w:trPr>w:trPrChange ${attributes(16)} | w:trPr`],
      texts: [`<w:trPr><w:trPrChange ${attributesText(16)}><w:trPr/></w:trPrChange></w:trPr>`],
    },
    {
      label: 'a row whose properties hold w14 and foreign-namespace children',
      pair: widened(row(`<w:trPr>${glyphs}</w:trPr>`, 'Alpha')),
      shapes: [`w:trPr>w:trPrChange ${attributes(16)} | w:trPr w:cantSplit{W} w14:extra{${W14_NS}} o:extra{${OTHER_NS}}`],
      texts: [`<w:trPr>${glyphs}<w:trPrChange ${attributesText(16)}><w:trPr>${glyphs}</w:trPr></w:trPrChange></w:trPr>`],
    },
    {
      label: 'an inserted row (its w:ins row marker stays out of the snapshot)',
      pair: widened(row('', 'Alpha'), row('', 'Alpha') + row('<w:trPr><w:cantSplit/></w:trPr>', 'Inserted row text')),
      shapes: [
        `w:trPr>w:trPrChange ${attributes(22)} | w:trPr`,
        `w:trPr>w:trPrChange ${attributes(23)} | w:trPr w:cantSplit{W}`,
      ],
      texts: [
        `<w:trPr><w:trPrChange ${attributesText(22)}><w:trPr/></w:trPrChange></w:trPr>`,
        `<w:trPr><w:cantSplit/>${marker('ins', 14)}<w:trPrChange ${attributesText(23)}><w:trPr><w:cantSplit/></w:trPr></w:trPrChange></w:trPr>`,
      ],
    },
    {
      label: 'a deleted row (its w:del row marker stays out of the snapshot)',
      pair: widened(row('', 'Alpha') + row('<w:trPr><w:cantSplit/></w:trPr>', 'Deleted row text'), row('', 'Alpha')),
      shapes: [
        `w:trPr>w:trPrChange ${attributes(22)} | w:trPr`,
        `w:trPr>w:trPrChange ${attributes(23)} | w:trPr w:cantSplit{W}`,
      ],
      texts: [
        `<w:trPr><w:trPrChange ${attributesText(22)}><w:trPr/></w:trPrChange></w:trPr>`,
        `<w:trPr><w:cantSplit/>${marker('del', 14)}<w:trPrChange ${attributesText(23)}><w:trPr><w:cantSplit/></w:trPr></w:trPrChange></w:trPr>`,
      ],
    },
    {
      label: 'a row both inputs mark as a pending insertion (the marker stays out of the snapshot)',
      pair: widened(row('<w:trPr><w:ins w:id="8" w:author="Earlier" w:date="2025-01-01T00:00:00Z"/></w:trPr>', 'Alpha')),
      shapes: [`w:trPr>w:trPrChange ${attributes(23)} | w:trPr`],
      texts: [`<w:trPr><w:ins w:id="8" w:author="Earlier" w:date="2025-01-01T00:00:00Z"/><w:trPrChange ${attributesText(23)}><w:trPr/></w:trPrChange></w:trPr>`],
    },
    {
      // A row that already carries a record gets no second one.
      label: 'a row whose properties carry their own pending w:trPrChange',
      pair: widened(row('<w:trPr><w:cantSplit/><w:trPrChange w:id="9" w:author="Earlier" w:date="2025-01-01T00:00:00Z"><w:trPr/></w:trPrChange></w:trPr>', 'Alpha')),
      shapes: ['w:trPr>w:trPrChange w:id=9{W} w:author=Earlier{W} w:date=2025-01-01T00:00:00Z{W} | w:trPr'],
      texts: ['<w:trPr><w:cantSplit/><w:trPrChange w:id="9" w:author="Earlier" w:date="2025-01-01T00:00:00Z"><w:trPr/></w:trPrChange></w:trPr>'],
    },
    {
      label: 'identical row properties written with another prefix (x:trPr on both sides)',
      pair: widened(xRow('', '<x:trPr><x:cantSplit/></x:trPr>', 'Alpha')),
      shapes: [`x:trPr>w:trPrChange ${attributes(14)} | w:trPr x:cantSplit{W}`],
      texts: [`<x:trPr><x:cantSplit/><w:trPrChange ${attributesText(14)}><w:trPr><x:cantSplit/></w:trPr></w:trPrChange></x:trPr>`],
    },
    {
      // `w` names another namespace on the row, so the record declares it.
      label: 'identical x:trPr in a row that rebinds w (the record declares w itself)',
      pair: widened(xRow(` xmlns:w="${OTHER_NS}"`, '<x:trPr><x:cantSplit/></x:trPr>', 'Alpha')),
      shapes: [`x:trPr>w:trPrChange ${declaration} ${attributes(14)} | w:trPr x:cantSplit{W}`],
      texts: [`<x:trPr><x:cantSplit/><w:trPrChange ${declarationText} ${attributesText(14)}><w:trPr><x:cantSplit/></w:trPr></w:trPrChange></x:trPr>`],
    },
    {
      label: 'identical x:trPr that rebinds w itself (the record declares w itself)',
      pair: widened(xRow('', `<x:trPr xmlns:w="${OTHER_NS}"><x:cantSplit/></x:trPr>`, 'Alpha')),
      shapes: [`x:trPr>w:trPrChange ${declaration} ${attributes(14)} | w:trPr x:cantSplit{W}`],
      texts: [`<x:trPr xmlns:w="${OTHER_NS}"><x:cantSplit/><w:trPrChange ${declarationText} ${attributesText(14)}><w:trPr><x:cantSplit/></w:trPr></w:trPrChange></x:trPr>`],
    },
    {
      label: 'an x:tr without row properties (the function creates w:trPr)',
      pair: widened(xRow('', '', 'Alpha')),
      shapes: [`w:trPr>w:trPrChange ${attributes(12)} | w:trPr`],
      texts: [`<w:trPr><w:trPrChange ${attributesText(12)}><w:trPr/></w:trPrChange></w:trPr>`],
    },
    {
      // Two records: a changed allocation count or order renumbers the second.
      label: 'two x:tr rows that rebind w, one with identical x:trPr and one without row properties',
      pair: widened(
        xRow(` xmlns:w="${OTHER_NS}"`, '<x:trPr><x:cantSplit/></x:trPr>', 'Alpha') +
        xRow(` xmlns:w="${OTHER_NS}"`, '', 'Beta'),
      ),
      shapes: [
        `x:trPr>w:trPrChange ${declaration} ${attributes(20)} | w:trPr x:cantSplit{W}`,
        `w:trPr>w:trPrChange ${attributes(21)} | w:trPr`,
      ],
      texts: [
        `<x:trPr><x:cantSplit/><w:trPrChange ${declarationText} ${attributesText(20)}><w:trPr><x:cantSplit/></w:trPr></w:trPrChange></x:trPr>`,
        `<w:trPr ${declarationText}><w:trPrChange ${attributesText(21)}><w:trPr/></w:trPrChange></w:trPr>`,
      ],
    },
  ];

  for (const { label, pair, shapes, texts } of CASES) {
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.37
    test(`records ${label}`, () => {
      const output = serialize(pair[0], pair[1]);
      expect(recordShapes(output)).toEqual(shapes);
      expect(rowPropertyTexts(output)).toEqual(texts);
    });
  }

  // The original row has no row properties and the revised row has
  // x:cantSplit, so the rows differ in their row properties. With format
  // detection on (the default, and what these tests use), tagged-tree
  // construction records that difference as a row-property delta and refuses
  // it because the revised side is written <x:trPr>; the table never reaches
  // the serializer. Identical row properties under another prefix carry no
  // delta and are accepted (the cases above). With format detection off no
  // delta is computed, so this refusal does not apply.
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.37
  test('refuses a row-property difference written with another prefix during tagged-tree construction', () => {
    const rebound = `<x:tbl xmlns:x="${W_NS}" xmlns:w="${OTHER_NS}"><x:tblPr><x:tblW x:w="0" x:type="auto"/></x:tblPr><x:tblGrid><x:gridCol x:w="1500"/><x:gridCol x:w="2000"/></x:tblGrid><x:tr><x:trPr><x:cantSplit/></x:trPr><x:tc><x:p><x:r><x:t>Alpha</x:t></x:r></x:p></x:tc><x:tc><x:p><x:r><x:t>Next Alpha</x:t></x:r></x:p></x:tc></x:tr></x:tbl>`;
    expect(() => serialize(table(1000, row('', 'Alpha')), rebound))
      .toThrow('property delta at tableRow scope carries <x:trPr> on the revised side, but tableRow scope is carried by <w:trPr>');
  });

  // The publication path serialises with the private comparison mark kept and
  // strips it afterwards, so the cases above cannot see it. The record is a
  // comparison revision and carries the mark after w:date.
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.37
  test('pins the comparison mark on the record before it is stripped', () => {
    const output = serialize(...widened(row('<w:trPr><w:cantSplit/></w:trPr>', 'Alpha')), true);
    expect(recordShapes(output))
      .toEqual([`w:trPr>w:trPrChange ${attributes(16)} ${COMPARISON_REVISION_ATTRIBUTE}=1{null} | w:trPr w:cantSplit{W}`]);
    expect(rowPropertyTexts(output))
      .toEqual([`<w:trPr><w:cantSplit/><w:trPrChange ${attributesText(16)} ${COMPARISON_REVISION_ATTRIBUTE}="1"><w:trPr><w:cantSplit/></w:trPr></w:trPrChange></w:trPr>`]);
  });
});

/**
 * Characterisation of the `w:pPrChange` records the serializer builds from a
 * snapshot it has already filtered (by local name, leaving out `rPr`,
 * `sectPr` and `pPrChange`): the record of a paragraph whose properties
 * changed (`applyParagraphPropertyDelta`) and the record that carries a
 * whole-paragraph deletion's or insertion's own properties when its mark
 * moves to its predecessor (`transferMergeProperties`, #1493, both the `del`
 * and the `ins` branch). Each case pins the record's parent, name, every
 * attribute in order with its namespace and value, the snapshot's children
 * and the exact serialised record. One merge case puts the record under an
 * `x:pPr` that binds `w` to another namespace, so the record must declare
 * `w` itself. A changed paragraph's record can need that too: construction
 * refuses changed properties written `x:pPr`, but it compares the
 * properties element's qualified name only, so an element literally named
 * `w:pPr` whose `w` is bound to another namespace passes, and the record
 * placed under it declares `w` (both pinned below). Each schema-invalid
 * case also pins a digest of the whole output outside the records' content.
 * Every case pins output that the records' construction through docx-core's
 * `createPropertyChangeRecord` leaves unchanged.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1911
 */
describe('serializer paragraph-property change records (#1911)', () => {
  const DATE = '2026-12-18T00:00:00Z';
  const W14_NS = 'http://schemas.microsoft.com/office/word/2010/wordml';
  const OTHER_NS = 'urn:example:not-wml';
  const XMLNS_NS = 'http://www.w3.org/2000/xmlns/';
  const serialize = (originalXml: string, revisedXml: string, retainComparisonRevisionMarkers = false): string => {
    const body = (xml: string): Element => parseXml(
      `<w:document xmlns:w="${W_NS}"><w:body>${xml}</w:body></w:document>`,
    ).getElementsByTagNameNS(W_NS, 'body')[0]!;
    const original = body(originalXml);
    const revised = body(revisedXml);
    const constructed = constructTaggedTree(original, revised);
    return serializeTaggedTree(constructed.tree, createPreservePlan(original, revised, constructed.tree, {
      author: 'Comparator', date: DATE,
    }), { moves: constructed.moves, retainComparisonRevisionMarkers });
  };
  const namespaceLabel = (uri: string | null): string =>
    uri === W_NS ? 'W' : uri === XMLNS_NS ? 'xmlns' : String(uri);
  /**
   * `parent>name attr=value{namespace} ... | snapshot children` for every
   * WordprocessingML `pPrChange` in the output, in document order.
   */
  const recordShapes = (output: string): string[] =>
    Array.from(parseXml(output).getElementsByTagNameNS(W_NS, 'pPrChange')).map((record) => [
      `${(record.parentNode as Element).nodeName}>${record.nodeName}`,
      ...Array.from(record.attributes, (attribute) =>
        `${attribute.name}=${attribute.value}{${namespaceLabel(attribute.namespaceURI)}}`),
      '|',
      ...elementChildren(record).flatMap((snapshot) => [
        snapshot.nodeName,
        ...elementChildren(snapshot).map((child) => `${child.nodeName}{${namespaceLabel(child.namespaceURI)}}`),
      ]),
    ].join(' '));
  /**
   * Each WordprocessingML `<w:pPrChange ...>...</w:pPrChange>` of the output,
   * exactly as serialised; a self-closing element of that name (only a
   * foreign one in these inputs) is part of the text that holds it.
   */
  const recordTexts = (output: string): string[] => {
    const texts: string[] = [];
    const open = '<w:pPrChange';
    const close = '</w:pPrChange>';
    const selfClosing = (at: number): boolean => output[output.indexOf('>', at) - 1] === '/';
    for (let start = output.indexOf(open); start >= 0;) {
      if (selfClosing(start)) {
        start = output.indexOf(open, start + 1);
        continue;
      }
      let depth = 1;
      let cursor = output.indexOf('>', start) + 1;
      while (depth > 0) {
        const nextOpen = output.indexOf(open, cursor);
        const nextClose = output.indexOf(close, cursor);
        if (nextOpen >= 0 && nextOpen < nextClose) {
          if (!selfClosing(nextOpen)) depth += 1;
          cursor = output.indexOf('>', nextOpen) + 1;
        } else {
          depth -= 1;
          cursor = nextClose + close.length;
        }
      }
      texts.push(output.slice(start, cursor));
      start = output.indexOf(open, cursor);
    }
    return texts;
  };
  /** The output with each record reduced to its start tag. */
  const outsideRecordContent = (output: string): string => {
    let reduced = output;
    for (const record of recordTexts(output)) {
      const startTag = record.slice(0, record.indexOf('>') + 1);
      reduced = reduced.replace(record, () => startTag);
    }
    return reduced;
  };
  const paragraph = (value: string, properties = ''): string =>
    `<w:p>${properties ? `<w:pPr>${properties}</w:pPr>` : ''}<w:r><w:t xml:space="preserve">${value}</w:t></w:r></w:p>`;
  const noteParagraph = (value: string, properties: string): string =>
    `<w:p><w:pPr>${properties}</w:pPr><w:r><w:t xml:space="preserve">${value}</w:t></w:r><w:r><w:footnoteReference w:id="1"/></w:r></w:p>`;
  const table = '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Cell</w:t></w:r></w:p></w:tc></w:tr></w:tbl>';
  const keep = 'Keep this paragraph';
  const gone = 'Gone paragraph text here';
  const fresh = 'Brand new paragraph text';
  const center = '<w:jc w:val="center"/>';
  const left = '<w:jc w:val="left"/>';
  const right = '<w:jc w:val="right"/>';
  /** Every CT_PPrBase child family the cases need, plus a w14 and a foreign child. */
  const wideBase = '<w:pStyle w:val="Heading1"/><w:keepNext/>' +
    '<w:pBdr><w:top w:val="single" w:sz="4" w:space="1" w:color="auto"/></w:pBdr><w:tabs><w:tab w:val="left" w:pos="720"/></w:tabs>' +
    '<w:spacing w:after="120"/><w:ind w:left="720"/><w:jc w:val="both"/><w:outlineLvl w:val="0"/>' +
    `<w14:extra xmlns:w14="${W14_NS}" w14:val="1"/><o:extra xmlns:o="${OTHER_NS}"/>`;
  const numbering = '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>';
  const wide = wideBase.replace('<w:keepNext/>', `<w:keepNext/>${numbering}`);
  const wideBaseShapes = `w:pStyle{W} w:keepNext{W} w:pBdr{W} w:tabs{W} w:spacing{W} w:ind{W} w:jc{W} w:outlineLvl{W} w14:extra{${W14_NS}} o:extra{${OTHER_NS}}`;
  const wideShapes = wideBaseShapes.replace('w:keepNext{W}', 'w:keepNext{W} w:numPr{W}');
  const section = '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/></w:sectPr>';
  const earlier = (id: number, snapshot: string): string =>
    `<w:pPrChange w:id="${id}" w:author="Earlier" w:date="2025-01-01T00:00:00Z"><w:pPr>${snapshot}</w:pPr></w:pPrChange>`;
  const reboundProperties = (inner: string): string =>
    `<x:pPr xmlns:x="${W_NS}" xmlns:w="${OTHER_NS}">${inner}</x:pPr>`;
  const attributes = (id: number): string => `w:id=${id}{W} w:author=Comparator{W} w:date=${DATE}{W}`;
  const attributesText = (id: number): string => `w:id="${id}" w:author="Comparator" w:date="${DATE}"`;

  const wideText = wide;
  const wideBaseText = wideBase;
  const record = (id: number, snapshot: string, declaration = ''): string =>
    `<w:pPrChange ${declaration}${attributesText(id)}>${snapshot ? `<w:pPr>${snapshot}</w:pPr>` : '<w:pPr/>'}</w:pPrChange>`;
  const earlierShape = 'w:pPr>w:pPrChange w:id=90{W} w:author=Earlier{W} w:date=2025-01-01T00:00:00Z{W} | w:pPr w:jc{W}';
  const rPrChangeInPPr = '<w:rPrChange w:id="5" w:author="Earlier" w:date="2025-01-01T00:00:00Z"><w:rPr/></w:rPrChange>';
  const foreignRPrChange = `<w:rPrChange xmlns:w="${OTHER_NS}"/>`;

  const CASES: ReadonlyArray<{ label: string; original: string; revised: string; shapes: string[]; texts: string[] }> = [
    {
      label: 'changed properties with a wide range of children, numbering and a mark',
      original: paragraph('Same', `${wide}<w:rPr><w:b/></w:rPr>`), revised: paragraph('Same', center),
      shapes: [`w:pPr>w:pPrChange ${attributes(3)} | w:pPr ${wideShapes}`],
      texts: [record(3, wideText)],
    },
    {
      label: 'properties added to a paragraph without any (empty snapshot)',
      original: paragraph('Same'), revised: paragraph('Same', center),
      shapes: [`w:pPr>w:pPrChange ${attributes(3)} | w:pPr`],
      texts: [record(3, '')],
    },
    {
      label: 'properties added to a paragraph with an empty w:pPr (empty snapshot)',
      original: '<w:p><w:pPr/><w:r><w:t>Same</w:t></w:r></w:p>', revised: paragraph('Same', center),
      shapes: [`w:pPr>w:pPrChange ${attributes(3)} | w:pPr`],
      texts: [record(3, '')],
    },
    {
      label: 'properties removed',
      original: paragraph('Same', center), revised: paragraph('Same'),
      shapes: [`w:pPr>w:pPrChange ${attributes(3)} | w:pPr w:jc{W}`],
      texts: [record(3, center)],
    },
    {
      label: 'a section-break paragraph whose base properties changed',
      original: paragraph('Same', `${left}${section}`) + paragraph('After'),
      revised: paragraph('Same', `${center}${section}`) + paragraph('After'),
      shapes: [`w:pPr>w:pPrChange ${attributes(3)} | w:pPr w:jc{W}`],
      texts: [record(3, left)],
    },
    {
      label: 'a section-break paragraph whose base properties and section changed',
      original: paragraph('Same', `${left}${section}`) + paragraph('After'),
      revised: paragraph('Same', `${center}<w:sectPr><w:pgSz w:w="15840" w:h="12240" w:orient="landscape"/></w:sectPr>`) + paragraph('After'),
      shapes: [`w:pPr>w:pPrChange ${attributes(3)} | w:pPr w:jc{W}`],
      texts: [record(3, left)],
    },
    {
      // The original's pending record is kept as written; no new record is built.
      label: 'an original with a pending w:pPrChange',
      original: paragraph('Same', `${left}${earlier(90, right)}`), revised: paragraph('Same', center),
      shapes: [earlierShape],
      texts: [earlier(90, right)],
    },
    {
      // The revised input's record does not restore the original, so the
      // comparison's record replaces it.
      label: 'a revised paragraph with a pending w:pPrChange',
      original: paragraph('Same', left), revised: paragraph('Same', `${center}${earlier(90, right)}`),
      shapes: [`w:pPr>w:pPrChange ${attributes(92)} | w:pPr w:jc{W}`],
      texts: [record(92, left)],
    },
    {
      label: 'original properties written with the prefix x',
      original: paragraph('Same', `<x:jc xmlns:x="${W_NS}" x:val="left"/><x:rPr xmlns:x="${W_NS}"><x:b/></x:rPr>`), revised: paragraph('Same', center),
      shapes: [`w:pPr>w:pPrChange ${attributes(3)} | w:pPr x:jc{W}`],
      texts: [record(3, `<x:jc xmlns:x="${W_NS}" x:val="left"/>`)],
    },
    {
      // Left out by local name on both sides of the change.
      label: 'original properties with elements named w:sectPr and w:rPr in another namespace',
      original: paragraph('Same', `${left}<w:sectPr xmlns:w="${OTHER_NS}"/><w:rPr xmlns:w="${OTHER_NS}"/>`), revised: paragraph('Same', center),
      shapes: [`w:pPr>w:pPrChange ${attributes(3)} | w:pPr w:jc{W}`],
      texts: [record(3, left)],
    },
    {
      label: 'a deleted paragraph before a table with a wide range of properties and a mark',
      original: paragraph(keep, center) + paragraph(gone, `${wideBase}<w:rPr><w:b/></w:rPr>`) + table, revised: paragraph(keep, center) + table,
      shapes: [`w:pPr>w:pPrChange ${attributes(14)} | w:pPr ${wideBaseShapes}`],
      texts: [record(14, wideBaseText)],
    },
    {
      label: 'a deleted paragraph before a table without properties (empty snapshot)',
      original: paragraph(keep, center) + paragraph(gone) + table, revised: paragraph(keep, center) + table,
      shapes: [`w:pPr>w:pPrChange ${attributes(14)} | w:pPr`],
      texts: [record(14, '')],
    },
    {
      // A numbered paragraph's properties are not transferred.
      label: 'a deleted numbered paragraph before a table (no record)',
      original: paragraph(keep, center) + paragraph(gone, wide) + table, revised: paragraph(keep, center) + table,
      shapes: [], texts: [],
    },
    {
      // A section-break paragraph's mark is not moved.
      label: 'a deleted section-break paragraph before a table (no record)',
      original: paragraph(keep, center) + paragraph(gone, `${right}${section}`) + table, revised: paragraph(keep, center) + table,
      shapes: [], texts: [],
    },
    {
      label: 'a deleted paragraph before a table whose x:pPr rebinds w',
      original: paragraph(keep, center) + `<w:p>${reboundProperties(right.replace(/w:/g, 'x:'))}<x:r xmlns:x="${W_NS}"><x:t>${gone}</x:t></x:r></w:p>` + table,
      revised: paragraph(keep, center) + table,
      shapes: [`x:pPr>w:pPrChange xmlns:w=${W_NS}{xmlns} ${attributes(14)} | w:pPr x:jc{W}`],
      texts: [record(14, '<x:jc x:val="right"/>', `xmlns:w="${W_NS}" `)],
    },
    {
      label: 'an inserted paragraph with a note reference before a table, a predecessor with a wide range of properties',
      original: paragraph(keep, wideBase) + table, revised: paragraph(keep, wideBase) + noteParagraph(fresh, center) + table,
      shapes: [`w:pPr>w:pPrChange ${attributes(15)} | w:pPr ${wideBaseShapes}`],
      texts: [record(15, wideBaseText)],
    },
    {
      // The predecessor's own (comparison) record restores its original
      // properties, which become the inserted paragraph's snapshot.
      label: 'an inserted paragraph with a note reference before a table, a predecessor whose properties changed',
      original: paragraph(keep, left) + table, revised: paragraph(keep, right) + noteParagraph(fresh, center) + table,
      shapes: [`w:pPr>w:pPrChange ${attributes(4)} | w:pPr w:jc{W}`, `w:pPr>w:pPrChange ${attributes(15)} | w:pPr w:jc{W}`],
      texts: [record(4, left), record(15, left)],
    },
    {
      label: 'an inserted paragraph with a note reference before a table, a predecessor without properties (empty snapshot)',
      original: paragraph(keep) + table, revised: paragraph(keep) + noteParagraph(fresh, center) + table,
      shapes: [`w:pPr>w:pPrChange ${attributes(15)} | w:pPr`],
      texts: [record(15, '')],
    },
    {
      // A predecessor with a pending record of another author is not merged into.
      label: 'an inserted paragraph with a note reference before a table, a predecessor with a pending w:pPrChange (no new record)',
      original: paragraph(keep, `${left}${earlier(90, right)}`) + table,
      revised: paragraph(keep, `${left}${earlier(90, right)}`) + noteParagraph(fresh, center) + table,
      shapes: [earlierShape],
      texts: [earlier(90, right)],
    },
    {
      // The construction does not build a merge record around a
      // WordprocessingML w:rPrChange directly in w:pPr: a paragraph or
      // predecessor carrying one is left as it is.
      label: 'a deleted paragraph before a table with a WordprocessingML w:rPrChange directly in w:pPr (no record)',
      original: paragraph(keep, center) + paragraph(gone, `${right}${rPrChangeInPPr}`) + table, revised: paragraph(keep, center) + table,
      shapes: [], texts: [],
    },
    {
      label: 'an inserted paragraph before a table, a predecessor with a WordprocessingML w:rPrChange directly in w:pPr (no record)',
      original: paragraph(keep, `${left}${rPrChangeInPPr}`) + table,
      revised: paragraph(keep, `${left}${rPrChangeInPPr}`) + noteParagraph(fresh, center) + table,
      shapes: [], texts: [],
    },
  ];

  for (const { label, original, revised, shapes, texts } of CASES) {
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
    test(`pins the record of: ${label}`, () => {
      const output = serialize(original, revised);
      expect(recordShapes(output)).toEqual(shapes);
      expect(recordTexts(output)).toEqual(texts);
    });
  }

  // Construction refuses changed paragraph properties written x:pPr. It
  // checks the qualified name only, so a foreign element named w:pPr passes
  // (pinned in the next test).
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
  test('pins the refusal of changed properties written as an x:pPr that rebinds w', () => {
    expect(() => serialize(
      paragraph('Same', left),
      `<w:p>${reboundProperties('<x:jc x:val="center"/>')}<x:r xmlns:x="${W_NS}"><x:t>Same</x:t></x:r></w:p>`,
    )).toThrow('constructed tagged tree violates P1-P5: property delta at paragraph scope carries <x:pPr> on the revised side, but paragraph scope is carried by <w:pPr>');
  });

  // Construction compares the paragraph-properties element's qualified name
  // only, so revised properties written <w:pPr> with `w` bound to another
  // namespace are accepted as the paragraph's properties. The changed
  // paragraph's record is then placed under that element and must declare the
  // WordprocessingML `w` itself.
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
  test('pins the record placed under a foreign element named w:pPr', () => {
    const output = serialize(
      paragraph('Same', left),
      `<w:p><w:pPr xmlns:w="${OTHER_NS}"><w:jc w:val="center"/></w:pPr><w:r><w:t>Same</w:t></w:r></w:p>`,
    );
    expect(recordShapes(output)).toEqual([`w:pPr>w:pPrChange xmlns:w=${W_NS}{xmlns} ${attributes(3)} | w:pPr w:jc{W}`]);
    expect(recordTexts(output)).toEqual([record(3, left, `xmlns:w="${W_NS}" `)]);
    expect(output).toBe(
      `<w:body xmlns:w="${W_NS}"><w:p><w:pPr xmlns:w="${OTHER_NS}"><w:jc w:val="center"/>` +
      `${record(3, left, `xmlns:w="${W_NS}" `)}</w:pPr><w:r><w:t>Same</w:t></w:r></w:p></w:body>`,
    );
  });

  // The publication path serialises with the private comparison mark kept and
  // strips it afterwards, so the cases above cannot see it. A changed
  // paragraph's record is a revision of its own and carries the mark, after
  // w:date; a merge-transfer record belongs to the whole-paragraph revision
  // and carries none.
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
  test('pins which records carry the comparison mark before it is stripped', () => {
    const mark = `${COMPARISON_REVISION_ATTRIBUTE}=1{null}`;
    expect(recordShapes(serialize(paragraph('Same', left), paragraph('Same', center), true)))
      .toEqual([`w:pPr>w:pPrChange ${attributes(3)} ${mark} | w:pPr w:jc{W}`]);
    expect(recordShapes(serialize(paragraph(keep, center) + paragraph(gone, right) + table, paragraph(keep, center) + table, true)))
      .toEqual([`w:pPr>w:pPrChange ${attributes(14)} | w:pPr w:jc{W}`]);
    expect(recordShapes(serialize(paragraph(keep, left) + table, paragraph(keep, right) + noteParagraph(fresh, center) + table, true)))
      .toEqual([`w:pPr>w:pPrChange ${attributes(4)} ${mark} | w:pPr w:jc{W}`, `w:pPr>w:pPrChange ${attributes(15)} | w:pPr w:jc{W}`]);
  });

  /** sha256 of {@link outsideRecordContent}. */
  const outsideDigest = (output: string): string =>
    createHash('sha256').update(outsideRecordContent(output)).digest('hex');
  // Schema-invalid paragraph properties the record's snapshot receives. Both
  // sites copy into the snapshot every child but those whose local name is
  // rPr, sectPr or pPrChange, whatever their namespace, so the snapshot keeps
  // a w:rPrChange placed directly in w:pPr, in WordprocessingML or in another
  // namespace. Later steps read the snapshot: the relocation of a
  // whole-paragraph revision's mark refuses a predecessor whose w:pPr holds a
  // revision element the comparison did not generate (searching
  // descendants), and the main-story pass reserves every w:id in the output.
  // Dropping such a child from the snapshot would change those decisions
  // outside the record, so these cases pin the snapshot with the child kept
  // and a digest of everything outside the records' content.
  const INVALID: ReadonlyArray<{ label: string; original: string; revised: string; shapes: string[]; texts: string[]; outside: string }> = [
    {
      // CT_PPr (wml.xsd) admits `w:rPrChange` only inside its `w:rPr`
      // (CT_ParaRPr), never as a direct child of `w:pPr`.
      label: 'changed properties with a WordprocessingML w:rPrChange directly in w:pPr',
      original: paragraph('Same', `${left}${rPrChangeInPPr}`), revised: paragraph('Same', center),
      shapes: [`w:pPr>w:pPrChange ${attributes(7)} | w:pPr w:jc{W} w:rPrChange{W}`],
      texts: [record(7, `${left}${rPrChangeInPPr}`)],
      outside: '3e1cc608db0984f1255565f459d6dbe10c7d77c0975136fd925430764ffb4d03',
    },
    {
      // CT_PPr (wml.xsd) has no wildcard: an element named w:rPrChange whose
      // `w` is bound to another namespace is not allowed there.
      label: 'changed properties with an element named w:rPrChange in another namespace',
      original: paragraph('Same', `${left}${foreignRPrChange}`), revised: paragraph('Same', center),
      shapes: [`w:pPr>w:pPrChange ${attributes(3)} | w:pPr w:jc{W} w:rPrChange{${OTHER_NS}}`],
      texts: [record(3, `${left}${foreignRPrChange}`)],
      outside: 'b7ffc040bbfd18abc1a424e2b95fbdee6219d6258a28d39c04d17a0f492e4a76',
    },
    {
      label: 'a deleted paragraph before a table with an element named w:rPrChange in another namespace',
      original: paragraph(keep, center) + paragraph(gone, `${right}${foreignRPrChange}`) + table, revised: paragraph(keep, center) + table,
      shapes: [`w:pPr>w:pPrChange ${attributes(14)} | w:pPr w:jc{W} w:rPrChange{${OTHER_NS}}`],
      texts: [record(14, `${right}${foreignRPrChange}`)],
      outside: 'd9fda4d026e22bc3a50340e5990ed1a9a210cab2568ce24fa4ab91181d8227db',
    },
    {
      label: 'an inserted paragraph before a table, a predecessor with an element named w:rPrChange in another namespace',
      original: paragraph(keep, `${left}${foreignRPrChange}`) + table,
      revised: paragraph(keep, `${left}${foreignRPrChange}`) + noteParagraph(fresh, center) + table,
      shapes: [`w:pPr>w:pPrChange ${attributes(15)} | w:pPr w:jc{W} w:rPrChange{${OTHER_NS}}`],
      texts: [record(15, `${left}${foreignRPrChange}`)],
      outside: '83f4f1aa8c60788981868d69a7665f5b5475c6f41516e7371000161a551ce1dc',
    },
  ];
  for (const { label, original, revised, shapes, texts, outside } of INVALID) {
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
    test(`pins the record of: ${label}`, () => {
      const output = serialize(original, revised);
      expect(recordShapes(output)).toEqual(shapes);
      expect(recordTexts(output)).toEqual(texts);
      expect(outsideDigest(output)).toBe(outside);
    });
  }

  /**
   * One line per WordprocessingML paragraph in document order (table cells
   * included): its text, the live `w:jc` values of its own `w:pPr`, the
   * revision markers in that `w:pPr`'s mark `w:rPr`, the `w:pPrChange`
   * records of that `w:pPr` (id, then the snapshot's child names), and the
   * ids of every `w:ins` and `w:del` wrapper in the paragraph's content, at
   * any depth. A wrapper nested in another is written `outer>inner`, so a
   * pending revision that the comparison wrapped still shows its own id.
   */
  const paragraphSummary = (xml: string): string[] =>
    Array.from(parseXml(xml).getElementsByTagNameNS(W_NS, 'p')).map((p) => {
      const isW = (element: Element, name: string): boolean => element.namespaceURI === W_NS && element.localName === name;
      const properties = elementChildren(p).find((child) => isW(child, 'pPr'));
      const own = properties ? elementChildren(properties) : [];
      const jc = own.filter((child) => isW(child, 'jc')).map((child) => child.getAttributeNS(W_NS, 'val'));
      const markRPr = own.find((child) => isW(child, 'rPr'));
      const mark = markRPr ? elementChildren(markRPr).filter((child) => isW(child, 'ins') || isW(child, 'del'))
        .map((child) => `${child.localName}#${child.getAttributeNS(W_NS, 'id')}`) : [];
      const records = own.filter((child) => isW(child, 'pPrChange')).map((record) =>
        `${record.getAttributeNS(W_NS, 'id')}[${elementChildren(record).flatMap((snapshot) => elementChildren(snapshot))
          .map((child) => child.nodeName === 'w:jc' ? `jc=${child.getAttributeNS(W_NS, 'val')}` : child.localName === 'rPrChange' ? `rPrChange#${child.getAttribute('w:id')}` : child.nodeName).join(',')}]`);
      const wrapperPaths = (parent: Element): string[] => elementChildren(parent).flatMap((child) => {
        if (isW(child, 'pPr')) return [];
        const inner = wrapperPaths(child);
        if (!isW(child, 'ins') && !isW(child, 'del')) return inner;
        const self = `${child.localName}#${child.getAttributeNS(W_NS, 'id')}`;
        return inner.length > 0 ? inner.map((path) => `${self}>${path}`) : [self];
      });
      const wrappers = wrapperPaths(p);
      return `${p.textContent}|jc=${jc.join(',')}|mark=${mark.join(',')}|pPrChange=${records.join(',')}|wrappers=${wrappers.join(',')}`;
    });
  const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');
  const rPrChangeWithId = (id: number): string =>
    `<w:rPrChange w:id="${id}" w:author="Earlier" w:date="2025-01-01T00:00:00Z"><w:rPr/></w:rPrChange>`;

  // A predecessor whose original w:pPr holds a w:rPrChange directly (schema-
  // invalid) keeps it in its new w:pPrChange record's snapshot. The relocation
  // of the neighbouring whole-paragraph revision's mark reads that w:pPr,
  // descendants included, and refuses a predecessor holding a revision element
  // the comparison did not generate. So the mark stays on the inserted or
  // deleted paragraph and the predecessor gets one record only. Dropping the
  // w:rPrChange from the snapshot moved the mark and added a second
  // w:pPrChange on another paragraph.
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
  test('keeps a whole-paragraph mark in place when the predecessor snapshot holds a w:rPrChange', () => {
    const inserted = serialize(
      paragraph(keep, `${left}${rPrChangeInPPr}`) + table,
      paragraph(keep, right) + noteParagraph(fresh, center) + table,
    );
    expect(paragraphSummary(inserted)).toEqual([
      'Keep this paragraph|jc=right|mark=|pPrChange=7[jc=left,rPrChange#5]|wrappers=',
      'Brand new paragraph text|jc=center|mark=ins#10|pPrChange=|wrappers=ins#11',
      'Cell|jc=|mark=|pPrChange=|wrappers=',
    ]);
    expect(sha256(inserted)).toBe('3f323e6a6edf76eb0e97a4cc01bdd35d3567a800e71f146472061e02b0f35ed7');
    const deleted = serialize(
      paragraph(keep, `${left}${rPrChangeInPPr}`) + paragraph(gone, center) + table,
      paragraph(keep, right) + table,
    );
    expect(paragraphSummary(deleted)).toEqual([
      'Keep this paragraph|jc=right|mark=|pPrChange=7[jc=left,rPrChange#5]|wrappers=',
      'Gone paragraph text here|jc=center|mark=del#10|pPrChange=|wrappers=del#11',
      'Cell|jc=|mark=|pPrChange=|wrappers=',
    ]);
    expect(sha256(deleted)).toBe('7e8618671fb28b98c9cdd4851db87a7022781d87478e7ed4c8b5fdfdf180c0cb');
  });

  // The main-story pass reserves every w:id in the output, the record
  // snapshots included, and renumbers a duplicate. A w:rPrChange kept in a
  // new w:pPrChange record's snapshot therefore holds its id, and a pending
  // w:ins elsewhere with the same id is the one renumbered (or not), exactly as
  // before the records came from docx-core.
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
  test('pins the ids of pending revisions when a record snapshot keeps a w:rPrChange id', async () => {
    const pending = (id: number): string =>
      `<w:p><w:r><w:t xml:space="preserve">Tail </w:t></w:r><w:ins w:id="${id}" w:author="Earlier" w:date="2025-01-01T00:00:00Z"><w:r><w:t>pending</w:t></w:r></w:ins></w:p>`;
    const documentXml = async (originalXml: string, revisedXml: string): Promise<string> => {
      const result = await compareDocumentsAtomizer(
        await buildDocxFromBodyXml(originalXml),
        await buildDocxFromBodyXml(revisedXml),
        { author: 'Comparison', date: new Date('2026-11-13T00:00:00.000Z') },
      );
      return (await (await DocxArchive.load(result.document)).getFile('word/document.xml'))!;
    };
    const sameDocument = await documentXml(
      paragraph('Same', `${left}${rPrChangeWithId(9)}`) + pending(9),
      paragraph('Same', center) + pending(9),
    );
    // The kept w:rPrChange holds id 9, so the pending w:ins is renumbered.
    expect(paragraphSummary(sameDocument)).toEqual([
      'Same|jc=center|mark=|pPrChange=12[jc=left,rPrChange#9]|wrappers=',
      'Tail pending|jc=|mark=|pPrChange=|wrappers=ins#1',
    ]);
    expect(sha256(sameDocument)).toBe('534ff712bab43c1b4f6afaff39c1cfe098703ae841393c8b98f212572ae24c23');
    const differentDocuments = await documentXml(
      paragraph('Same', `${left}${rPrChangeWithId(9)}`) + pending(4),
      paragraph('Same', center) + pending(9),
    );
    expect(paragraphSummary(differentDocuments)).toEqual([
      'Same|jc=center|mark=|pPrChange=12[jc=left,rPrChange#9]|wrappers=',
      // The original's pending w:ins keeps id 4. The revised document's would
      // collide with the kept w:rPrChange's id 9, so it is renumbered to 1.
      'Tail pendingpending|jc=|mark=|pPrChange=|wrappers=del#18>ins#4,ins#19>ins#1',
    ]);
    expect(sha256(differentDocuments)).toBe('8f4e2255890f8896b2bc15d0d61b1b3a2a7433c625e599a4a66db00b1cde3a88');
  });
});

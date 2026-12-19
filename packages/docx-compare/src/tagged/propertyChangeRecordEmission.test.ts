import { describe, expect, test } from 'vitest';
import { parseXml } from '@usejunior/docx-core';
import type { PropertyScope, TaggedNode } from './taggedTree.js';
import { createPreservePlan, serializeTaggedTree } from './taggedTreeSerializer.js';
import { constructTaggedTree } from './taggedTreeConstruction.js';

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const OTHER_NS = 'urn:example:not-wml';
const XMLNS_NS = 'http://www.w3.org/2000/xmlns/';
const DATE = '2026-12-19T00:00:00Z';
const RECORD_KINDS = ['sectPrChange', 'rPrChange', 'trPrChange', 'tcPrChange', 'tblPrChange', 'tblPrExChange', 'tblGridChange'] as const;

interface RecordCase {
  label: string;
  original: string;
  revised: string;
  retainComparisonRevisionMarkers?: boolean;
  /** Re-scope every run-scope property delta of the constructed tree before serialising. */
  scope?: PropertyScope;
  /** The tagged-tree construction's refusal, for inputs it refuses. */
  error?: string;
  shapes?: string[];
  output?: string;
}

function visit(node: TaggedNode, action: (node: TaggedNode) => void): void {
  action(node);
  for (const child of node.children ?? []) visit(child, action);
}

function serialize(testCase: RecordCase): string {
  const body = (xml: string): Element => parseXml(
    `<w:document xmlns:w="${W_NS}"><w:body>${xml}</w:body></w:document>`,
  ).getElementsByTagNameNS(W_NS, 'body')[0]!;
  const original = body(testCase.original);
  const revised = body(testCase.revised);
  const constructed = constructTaggedTree(original, revised);
  if (testCase.scope) {
    visit(constructed.tree, (node) => {
      if (node.tag === 'both' && node.propertyDelta?.scope === 'run') {
        node.propertyDelta = { ...node.propertyDelta, scope: testCase.scope! };
      }
    });
  }
  return serializeTaggedTree(constructed.tree, createPreservePlan(original, revised, constructed.tree, {
    author: 'Comparator', date: DATE,
  }), { moves: constructed.moves, retainComparisonRevisionMarkers: testCase.retainComparisonRevisionMarkers ?? false });
}

const namespaceLabel = (uri: string | null): string =>
  uri === W_NS ? 'W' : uri === XMLNS_NS ? 'xmlns' : uri === OTHER_NS ? 'O' : String(uri);
const elementChildren = (element: Element): Element[] =>
  Array.from(element.childNodes).filter((node): node is Element => node.nodeType === 1);

/**
 * `parent{ns}>name attr=value{ns} ... | snapshot{ns} child{ns} ...` for every
 * WordprocessingML record of each kind in `RECORD_KINDS` (kind by kind, then
 * document order), read by walking the parsed output.
 */
function recordShapes(output: string): string[] {
  const document = parseXml(output);
  return RECORD_KINDS.flatMap((kind) => Array.from(document.getElementsByTagNameNS(W_NS, kind)).map((record) => {
    const parent = record.parentNode as Element;
    return [
      `${parent.nodeName}{${namespaceLabel(parent.namespaceURI)}}>${record.nodeName}`,
      ...Array.from(record.attributes, (attribute) =>
        `${attribute.name}=${attribute.value}{${namespaceLabel(attribute.namespaceURI)}}`),
      '|',
      ...elementChildren(record).flatMap((snapshot) => [
        `${snapshot.nodeName}{${namespaceLabel(snapshot.namespaceURI)}}`,
        ...elementChildren(snapshot).map((child) => `${child.nodeName}{${namespaceLabel(child.namespaceURI)}}`),
      ]),
    ].join(' ');
  }));
}

/**
 * Characterisation of the property-change records the serializer builds
 * around a snapshot of its own: the section records of `applyPropertyDelta`
 * (body section) and `applyParagraphPropertyDelta` (paragraph section), the
 * run-property record of `applyPropertyDelta`'s generic branch (run scope,
 * and the paragraph-mark scope that tagged-tree construction never produces,
 * reached here by re-scoping the constructed delta), the row and cell records
 * of `resolveSingleRowOrCellRecord`, and the table-level records of the
 * serializer's `TableLevelRecordFactory` (`w:tblPrChange` and
 * `w:tblPrExChange` from `resolveTableLevelProperty`, the row-exception
 * companions and the grid companions; the grid's own `w:tblGridChange`
 * carries only `w:id`).
 *
 * Each case pins the whole serialised output and, from a DOM walk, each
 * record's parent, name, every attribute in order with its namespace, and its
 * snapshot's children. Cases cover schema-invalid snapshots (a misplaced
 * `w:rPr` and a foreign child) that the sites keep, records placed under a
 * parent that binds `w` to another namespace (the record then declares `w`
 * itself), the comparison's private marker after `w:date`, prior records by
 * another author, and inputs that tagged-tree construction refuses or turns
 * into a deletion and insertion instead of a record. The refusals hold with
 * format detection on, which is the default and what these cases use; with
 * format detection off no property delta is computed and nothing is refused.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1911
 */
describe('serializer section, run, row, cell and table property-change records (#1911)', () => {
  const CASES: readonly RecordCase[] = [
  {
    label: "body section turned landscape",
    original: `<w:p><w:r><w:t>A</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/></w:sectPr>`,
    revised: `<w:p><w:r><w:t>A</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="15840" w:h="12240" w:orient="landscape"/></w:sectPr>`,
    shapes: [`w:sectPr{W}>w:sectPrChange w:id=6{W} w:author=Comparator{W} w:date=2026-12-19T00:00:00Z{W} | w:sectPr{W} w:pgSz{W}`],
    output: `<w:body xmlns:w="${W_NS}"><w:p><w:r><w:t>A</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="15840" w:h="12240" w:orient="landscape"/><w:sectPrChange w:id="6" w:author="Comparator" w:date="2026-12-19T00:00:00Z"><w:sectPr><w:pgSz w:w="12240" w:h="15840" w:orient="portrait"/></w:sectPr></w:sectPrChange></w:sectPr></w:body>`,
  },
  {
    label: "body section turned landscape, comparison marker retained",
    original: `<w:p><w:r><w:t>A</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/></w:sectPr>`,
    revised: `<w:p><w:r><w:t>A</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="15840" w:h="12240" w:orient="landscape"/></w:sectPr>`,
    retainComparisonRevisionMarkers: true,
    shapes: [`w:sectPr{W}>w:sectPrChange w:id=6{W} w:author=Comparator{W} w:date=2026-12-19T00:00:00Z{W} data-safe-docx-comparison-revision=1{null} | w:sectPr{W} w:pgSz{W}`],
    output: `<w:body xmlns:w="${W_NS}"><w:p><w:r><w:t>A</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="15840" w:h="12240" w:orient="landscape"/><w:sectPrChange w:id="6" w:author="Comparator" w:date="2026-12-19T00:00:00Z" data-safe-docx-comparison-revision="1"><w:sectPr><w:pgSz w:w="12240" w:h="15840" w:orient="portrait"/></w:sectPr></w:sectPrChange></w:sectPr></w:body>`,
  },
  {
    label: "body section with misplaced and foreign children, revised record by another author",
    original: `<w:p><w:r><w:t>A</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:rPr/><o:x xmlns:o="${OTHER_NS}"/></w:sectPr>`,
    revised: `<w:p><w:r><w:t>A</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="15840" w:h="12240" w:orient="landscape"/><w:sectPrChange w:id="70" w:author="Other" w:date="2025-01-01T00:00:00Z"><w:sectPr><w:pgSz w:w="1"/></w:sectPr></w:sectPrChange></w:sectPr>`,
    shapes: [`w:sectPr{W}>w:sectPrChange w:id=75{W} w:author=Comparator{W} w:date=2026-12-19T00:00:00Z{W} | w:sectPr{W} w:pgSz{W} w:rPr{W} o:x{O}`],
    output: `<w:body xmlns:w="${W_NS}"><w:p><w:r><w:t>A</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="15840" w:h="12240" w:orient="landscape"/><w:sectPrChange w:id="75" w:author="Comparator" w:date="2026-12-19T00:00:00Z"><w:sectPr><w:pgSz w:w="12240" w:h="15840" w:orient="portrait"/><w:rPr/><o:x xmlns:o="${OTHER_NS}"/></w:sectPr></w:sectPrChange></w:sectPr></w:body>`,
  },
  {
    label: "body section named w:sectPr in another namespace (no record)",
    original: `<w:p><w:r><w:t>A</w:t></w:r></w:p><w:sectPr xmlns:w="${OTHER_NS}"><w:pgSz w:w="1"/></w:sectPr>`,
    revised: `<w:p><w:r><w:t>A</w:t></w:r></w:p><w:sectPr xmlns:w="${OTHER_NS}"><w:pgSz w:w="2"/></w:sectPr>`,
    shapes: [],
    output: `<w:body xmlns:w="${W_NS}"><w:p><w:r><w:t>A</w:t></w:r></w:p><w:sectPr xmlns:w="${OTHER_NS}"><w:del xmlns:w="${W_NS}" w:id="7" w:author="Comparator" w:date="2026-12-19T00:00:00Z"><w:pgSz xmlns:w="${OTHER_NS}" w:w="1"/></w:del><w:ins xmlns:w="${W_NS}" w:id="8" w:author="Comparator" w:date="2026-12-19T00:00:00Z"><w:pgSz xmlns:w="${OTHER_NS}" w:w="2"/></w:ins></w:sectPr></w:body>`,
  },
  {
    label: "paragraph section turned landscape with a foreign live child",
    original: `<w:p><w:pPr><w:sectPr><w:pgSz w:w="12240" w:h="15840"/></w:sectPr></w:pPr><w:r><w:t>A</w:t></w:r></w:p><w:p><w:r><w:t>B</w:t></w:r></w:p>`,
    revised: `<w:p><w:pPr><w:sectPr><w:pgSz w:w="15840" w:h="12240" w:orient="landscape"/><o:x xmlns:o="${OTHER_NS}"/></w:sectPr></w:pPr><w:r><w:t>A</w:t></w:r></w:p><w:p><w:r><w:t>B</w:t></w:r></w:p>`,
    shapes: [`w:sectPr{W}>w:sectPrChange w:id=3{W} w:author=Comparator{W} w:date=2026-12-19T00:00:00Z{W} | w:sectPr{W} w:pgSz{W}`],
    output: `<w:body xmlns:w="${W_NS}"><w:p><w:pPr><w:sectPr><w:pgSz w:w="15840" w:h="12240" w:orient="landscape"/><o:x xmlns:o="${OTHER_NS}"/><w:sectPrChange w:id="3" w:author="Comparator" w:date="2026-12-19T00:00:00Z"><w:sectPr><w:pgSz w:w="12240" w:h="15840" w:orient="portrait"/></w:sectPr></w:sectPrChange></w:sectPr><w:pPrChange w:id="3" w:author="Comparator" w:date="2026-12-19T00:00:00Z"><w:pPr/></w:pPrChange></w:pPr><w:r><w:t>A</w:t></w:r></w:p><w:p><w:r><w:t>B</w:t></w:r></w:p></w:body>`,
  },
  {
    label: "paragraph section turned landscape, comparison marker retained",
    original: `<w:p><w:pPr><w:sectPr><w:pgSz w:w="12240" w:h="15840"/></w:sectPr></w:pPr><w:r><w:t>A</w:t></w:r></w:p><w:p><w:r><w:t>B</w:t></w:r></w:p>`,
    revised: `<w:p><w:pPr><w:sectPr><w:pgSz w:w="15840" w:h="12240" w:orient="landscape"/></w:sectPr></w:pPr><w:r><w:t>A</w:t></w:r></w:p><w:p><w:r><w:t>B</w:t></w:r></w:p>`,
    retainComparisonRevisionMarkers: true,
    shapes: [`w:sectPr{W}>w:sectPrChange w:id=3{W} w:author=Comparator{W} w:date=2026-12-19T00:00:00Z{W} data-safe-docx-comparison-revision=1{null} | w:sectPr{W} w:pgSz{W}`],
    output: `<w:body xmlns:w="${W_NS}"><w:p><w:pPr><w:sectPr><w:pgSz w:w="15840" w:h="12240" w:orient="landscape"/><w:sectPrChange w:id="3" w:author="Comparator" w:date="2026-12-19T00:00:00Z" data-safe-docx-comparison-revision="1"><w:sectPr><w:pgSz w:w="12240" w:h="15840" w:orient="portrait"/></w:sectPr></w:sectPrChange></w:sectPr><w:pPrChange w:id="3" w:author="Comparator" w:date="2026-12-19T00:00:00Z" data-safe-docx-comparison-revision="1"><w:pPr/></w:pPrChange></w:pPr><w:r><w:t>A</w:t></w:r></w:p><w:p><w:r><w:t>B</w:t></w:r></w:p></w:body>`,
  },
  {
    label: "paragraph section with misplaced and foreign children, revised record by another author",
    original: `<w:p><w:pPr><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:rPr/><o:x xmlns:o="${OTHER_NS}"/></w:sectPr></w:pPr><w:r><w:t>A</w:t></w:r></w:p><w:p><w:r><w:t>B</w:t></w:r></w:p>`,
    revised: `<w:p><w:pPr><w:sectPr><w:pgSz w:w="15840" w:h="12240" w:orient="landscape"/><w:sectPrChange w:id="70" w:author="Other" w:date="2025-01-01T00:00:00Z"><w:sectPr/></w:sectPrChange></w:sectPr></w:pPr><w:r><w:t>A</w:t></w:r></w:p><w:p><w:r><w:t>B</w:t></w:r></w:p>`,
    shapes: [`w:sectPr{W}>w:sectPrChange w:id=72{W} w:author=Comparator{W} w:date=2026-12-19T00:00:00Z{W} | w:sectPr{W} w:pgSz{W} w:rPr{W} o:x{O}`],
    output: `<w:body xmlns:w="${W_NS}"><w:p><w:pPr><w:sectPr><w:pgSz w:w="15840" w:h="12240" w:orient="landscape"/><w:sectPrChange w:id="72" w:author="Comparator" w:date="2026-12-19T00:00:00Z"><w:sectPr><w:pgSz w:w="12240" w:h="15840" w:orient="portrait"/><w:rPr/><o:x xmlns:o="${OTHER_NS}"/></w:sectPr></w:sectPrChange></w:sectPr><w:pPrChange w:id="72" w:author="Comparator" w:date="2026-12-19T00:00:00Z"><w:pPr/></w:pPrChange></w:pPr><w:r><w:t>A</w:t></w:r></w:p><w:p><w:r><w:t>B</w:t></w:r></w:p></w:body>`,
  },
  {
    label: "paragraph section added",
    original: `<w:p><w:r><w:t>A</w:t></w:r></w:p><w:p><w:r><w:t>B</w:t></w:r></w:p>`,
    revised: `<w:p><w:pPr><w:sectPr><w:pgSz w:w="15840" w:h="12240" w:orient="landscape"/></w:sectPr></w:pPr><w:r><w:t>A</w:t></w:r></w:p><w:p><w:r><w:t>B</w:t></w:r></w:p>`,
    shapes: [],
    output: `<w:body xmlns:w="${W_NS}"><w:p><w:pPr><w:rPr><w:ins w:id="6" w:author="Comparator" w:date="2026-12-19T00:00:00Z"/></w:rPr><w:sectPr><w:pgSz w:w="15840" w:h="12240" w:orient="landscape"/></w:sectPr></w:pPr><w:r><w:t>A</w:t></w:r></w:p><w:p><w:pPr><w:rPr><w:del w:id="7" w:author="Comparator" w:date="2026-12-19T00:00:00Z"/></w:rPr></w:pPr></w:p><w:p><w:r><w:t>B</w:t></w:r></w:p></w:body>`,
  },
  {
    label: "paragraph section under an element named w:pPr in another namespace",
    original: `<w:p><w:pPr xmlns:w="${OTHER_NS}"><w:sectPr><w:pgSz w:w="1"/></w:sectPr></w:pPr><w:r><w:t>A</w:t></w:r></w:p><w:p><w:r><w:t>B</w:t></w:r></w:p>`,
    revised: `<w:p><w:pPr xmlns:w="${OTHER_NS}"><w:sectPr><w:pgSz w:w="2"/></w:sectPr></w:pPr><w:r><w:t>A</w:t></w:r></w:p><w:p><w:r><w:t>B</w:t></w:r></w:p>`,
    shapes: [`w:sectPr{O}>w:sectPrChange xmlns:w=${W_NS}{xmlns} w:id=3{W} w:author=Comparator{W} w:date=2026-12-19T00:00:00Z{W} | w:sectPr{W} w:pgSz{O}`],
    output: `<w:body xmlns:w="${W_NS}"><w:p><w:pPr xmlns:w="${OTHER_NS}"><w:sectPr><w:pgSz w:w="2"/><w:sectPrChange xmlns:w="${W_NS}" w:id="3" w:author="Comparator" w:date="2026-12-19T00:00:00Z"><w:sectPr><w:pgSz xmlns:w="${OTHER_NS}" w:w="1"/></w:sectPr></w:sectPrChange></w:sectPr><w:pPrChange xmlns:w="${W_NS}" w:id="3" w:author="Comparator" w:date="2026-12-19T00:00:00Z"><w:pPr/></w:pPrChange></w:pPr><w:r><w:t>A</w:t></w:r></w:p><w:p><w:r><w:t>B</w:t></w:r></w:p></w:body>`,
  },
  {
    label: "paragraph section named w:sectPr in another namespace",
    original: `<w:p><w:pPr><w:jc w:val="left"/><w:sectPr xmlns:w="${OTHER_NS}"><w:pgSz w:w="1"/></w:sectPr></w:pPr><w:r><w:t>A</w:t></w:r></w:p><w:p><w:r><w:t>B</w:t></w:r></w:p>`,
    revised: `<w:p><w:pPr><w:jc w:val="left"/><w:sectPr xmlns:w="${OTHER_NS}"><w:pgSz w:w="2"/></w:sectPr></w:pPr><w:r><w:t>A</w:t></w:r></w:p><w:p><w:r><w:t>B</w:t></w:r></w:p>`,
    shapes: [`w:sectPr{O}>w:sectPrChange xmlns:w=${W_NS}{xmlns} w:id=3{W} w:author=Comparator{W} w:date=2026-12-19T00:00:00Z{W} | w:sectPr{W} w:pgSz{O}`],
    output: `<w:body xmlns:w="${W_NS}"><w:p><w:pPr><w:jc w:val="left"/><w:sectPr xmlns:w="${OTHER_NS}"><w:pgSz w:w="2"/><w:sectPrChange xmlns:w="${W_NS}" w:id="3" w:author="Comparator" w:date="2026-12-19T00:00:00Z"><w:sectPr><w:pgSz xmlns:w="${OTHER_NS}" w:w="1"/></w:sectPr></w:sectPrChange></w:sectPr><w:pPrChange w:id="3" w:author="Comparator" w:date="2026-12-19T00:00:00Z"><w:pPr><w:jc w:val="left"/></w:pPr></w:pPrChange></w:pPr><w:r><w:t>A</w:t></w:r></w:p><w:p><w:r><w:t>B</w:t></w:r></w:p></w:body>`,
  },
  {
    label: "run properties changed with misplaced and foreign children",
    original: `<w:p><w:r><w:rPr><w:b/><w:jc w:val="left"/><o:x xmlns:o="${OTHER_NS}"/></w:rPr><w:t>A</w:t></w:r></w:p>`,
    revised: `<w:p><w:r><w:rPr><w:i/></w:rPr><w:t>A</w:t></w:r></w:p>`,
    shapes: [`w:rPr{W}>w:rPrChange w:id=4{W} w:author=Comparator{W} w:date=2026-12-19T00:00:00Z{W} | w:rPr{W} w:b{W} w:jc{W} o:x{O}`],
    output: `<w:body xmlns:w="${W_NS}"><w:p><w:r><w:rPr><w:i/><w:rPrChange w:id="4" w:author="Comparator" w:date="2026-12-19T00:00:00Z"><w:rPr><w:b/><w:jc w:val="left"/><o:x xmlns:o="${OTHER_NS}"/></w:rPr></w:rPrChange></w:rPr><w:t>A</w:t></w:r></w:p></w:body>`,
  },
  {
    label: "run properties added (empty snapshot)",
    original: `<w:p><w:r><w:t>A</w:t></w:r></w:p>`,
    revised: `<w:p><w:r><w:rPr><w:i/></w:rPr><w:t>A</w:t></w:r></w:p>`,
    shapes: [`w:rPr{W}>w:rPrChange w:id=4{W} w:author=Comparator{W} w:date=2026-12-19T00:00:00Z{W} | w:rPr{W}`],
    output: `<w:body xmlns:w="${W_NS}"><w:p><w:r><w:rPr><w:i/><w:rPrChange w:id="4" w:author="Comparator" w:date="2026-12-19T00:00:00Z"><w:rPr/></w:rPrChange></w:rPr><w:t>A</w:t></w:r></w:p></w:body>`,
  },
  {
    label: "run properties removed",
    original: `<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>A</w:t></w:r></w:p>`,
    revised: `<w:p><w:r><w:t>A</w:t></w:r></w:p>`,
    shapes: [`w:rPr{W}>w:rPrChange w:id=4{W} w:author=Comparator{W} w:date=2026-12-19T00:00:00Z{W} | w:rPr{W} w:b{W}`],
    output: `<w:body xmlns:w="${W_NS}"><w:p><w:r><w:rPr><w:rPrChange w:id="4" w:author="Comparator" w:date="2026-12-19T00:00:00Z"><w:rPr><w:b/></w:rPr></w:rPrChange></w:rPr><w:t>A</w:t></w:r></w:p></w:body>`,
  },
  {
    label: "run properties changed, comparison marker retained",
    original: `<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>A</w:t></w:r></w:p>`,
    revised: `<w:p><w:r><w:rPr><w:i/></w:rPr><w:t>A</w:t></w:r></w:p>`,
    retainComparisonRevisionMarkers: true,
    shapes: [`w:rPr{W}>w:rPrChange w:id=4{W} w:author=Comparator{W} w:date=2026-12-19T00:00:00Z{W} data-safe-docx-comparison-revision=1{null} | w:rPr{W} w:b{W}`],
    output: `<w:body xmlns:w="${W_NS}"><w:p><w:r><w:rPr><w:i/><w:rPrChange w:id="4" w:author="Comparator" w:date="2026-12-19T00:00:00Z" data-safe-docx-comparison-revision="1"><w:rPr><w:b/></w:rPr></w:rPrChange></w:rPr><w:t>A</w:t></w:r></w:p></w:body>`,
  },
  {
    label: "run properties named w:rPr in another namespace",
    original: `<w:p><w:r><w:rPr xmlns:w="${OTHER_NS}"><w:b/></w:rPr><w:t>A</w:t></w:r></w:p>`,
    revised: `<w:p><w:r><w:rPr xmlns:w="${OTHER_NS}"><w:i/></w:rPr><w:t>A</w:t></w:r></w:p>`,
    shapes: [`w:rPr{O}>w:rPrChange xmlns:w=${W_NS}{xmlns} w:id=4{W} w:author=Comparator{W} w:date=2026-12-19T00:00:00Z{W} | w:rPr{O} w:b{O}`],
    output: `<w:body xmlns:w="${W_NS}"><w:p><w:r><w:rPr xmlns:w="${OTHER_NS}"><w:i/><w:rPrChange xmlns:w="${W_NS}" w:id="4" w:author="Comparator" w:date="2026-12-19T00:00:00Z"><w:rPr xmlns:w="${OTHER_NS}"><w:b/></w:rPr></w:rPrChange></w:rPr><w:t>A</w:t></w:r></w:p></w:body>`,
  },
  {
    label: "run properties with the prefix x, changed (refused with format detection on)",
    original: `<w:p><w:r><x:rPr xmlns:x="${W_NS}"><x:b/></x:rPr><w:t>A</w:t></w:r></w:p>`,
    revised: `<w:p><w:r><x:rPr xmlns:x="${W_NS}"><x:i/></x:rPr><w:t>A</w:t></w:r></w:p>`,
    error: `constructed tagged tree violates P1-P5: property delta at run scope carries <x:rPr> on the original side, but run scope is carried by <w:rPr>`,
  },
  {
    label: "paragraph-mark scope through the generic branch",
    original: `<w:p><w:r><w:rPr><w:b/><o:x xmlns:o="${OTHER_NS}"/></w:rPr><w:t>A</w:t></w:r></w:p>`,
    revised: `<w:p><w:r><w:rPr><w:i/></w:rPr><w:t>A</w:t></w:r></w:p>`,
    scope: 'paragraphMark',
    shapes: [`w:rPr{W}>w:rPrChange w:id=4{W} w:author=Comparator{W} w:date=2026-12-19T00:00:00Z{W} | w:rPr{W} w:b{W} o:x{O}`],
    output: `<w:body xmlns:w="${W_NS}"><w:p><w:r><w:rPr><w:i/><w:rPrChange w:id="4" w:author="Comparator" w:date="2026-12-19T00:00:00Z"><w:rPr><w:b/><o:x xmlns:o="${OTHER_NS}"/></w:rPr></w:rPrChange></w:rPr><w:t>A</w:t></w:r></w:p></w:body>`,
  },
  {
    label: "paragraph-mark scope, comparison marker retained",
    original: `<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>A</w:t></w:r></w:p>`,
    revised: `<w:p><w:r><w:t>A</w:t></w:r></w:p>`,
    retainComparisonRevisionMarkers: true,
    scope: 'paragraphMark',
    shapes: [`w:rPr{W}>w:rPrChange w:id=4{W} w:author=Comparator{W} w:date=2026-12-19T00:00:00Z{W} data-safe-docx-comparison-revision=1{null} | w:rPr{W} w:b{W}`],
    output: `<w:body xmlns:w="${W_NS}"><w:p><w:r><w:rPr><w:rPrChange w:id="4" w:author="Comparator" w:date="2026-12-19T00:00:00Z" data-safe-docx-comparison-revision="1"><w:rPr><w:b/></w:rPr></w:rPrChange></w:rPr><w:t>A</w:t></w:r></w:p></w:body>`,
  },
  {
    label: "row and cell properties changed",
    original: `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="1"/></w:tblGrid><w:tr><w:trPr><w:cantSplit/></w:trPr><w:tc><w:tcPr><w:tcW w:w="1"/></w:tcPr><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`,
    revised: `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="1"/></w:tblGrid><w:tr><w:trPr><w:jc w:val="center"/></w:trPr><w:tc><w:tcPr><w:tcW w:w="2"/></w:tcPr><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`,
    shapes: [`w:trPr{W}>w:trPrChange w:id=4{W} w:author=Comparator{W} w:date=2026-12-19T00:00:00Z{W} | w:trPr{W} w:cantSplit{W}`, `w:tcPr{W}>w:tcPrChange w:id=5{W} w:author=Comparator{W} w:date=2026-12-19T00:00:00Z{W} | w:tcPr{W} w:tcW{W}`],
    output: `<w:body xmlns:w="${W_NS}"><w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="1"/></w:tblGrid><w:tr><w:trPr><w:jc w:val="center"/><w:trPrChange w:id="4" w:author="Comparator" w:date="2026-12-19T00:00:00Z"><w:trPr><w:cantSplit/></w:trPr></w:trPrChange></w:trPr><w:tc><w:tcPr><w:tcW w:w="2"/><w:tcPrChange w:id="5" w:author="Comparator" w:date="2026-12-19T00:00:00Z"><w:tcPr><w:tcW w:w="1"/></w:tcPr></w:tcPrChange></w:tcPr><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body>`,
  },
  {
    label: "row and cell properties changed, comparison marker retained",
    original: `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="1"/></w:tblGrid><w:tr><w:trPr><w:cantSplit/></w:trPr><w:tc><w:tcPr><w:tcW w:w="1"/></w:tcPr><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`,
    revised: `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="1"/></w:tblGrid><w:tr><w:trPr><w:jc w:val="center"/></w:trPr><w:tc><w:tcPr><w:tcW w:w="2"/></w:tcPr><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`,
    retainComparisonRevisionMarkers: true,
    shapes: [`w:trPr{W}>w:trPrChange w:id=4{W} w:author=Comparator{W} w:date=2026-12-19T00:00:00Z{W} data-safe-docx-comparison-revision=1{null} | w:trPr{W} w:cantSplit{W}`, `w:tcPr{W}>w:tcPrChange w:id=5{W} w:author=Comparator{W} w:date=2026-12-19T00:00:00Z{W} data-safe-docx-comparison-revision=1{null} | w:tcPr{W} w:tcW{W}`],
    output: `<w:body xmlns:w="${W_NS}"><w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="1"/></w:tblGrid><w:tr><w:trPr><w:jc w:val="center"/><w:trPrChange w:id="4" w:author="Comparator" w:date="2026-12-19T00:00:00Z" data-safe-docx-comparison-revision="1"><w:trPr><w:cantSplit/></w:trPr></w:trPrChange></w:trPr><w:tc><w:tcPr><w:tcW w:w="2"/><w:tcPrChange w:id="5" w:author="Comparator" w:date="2026-12-19T00:00:00Z" data-safe-docx-comparison-revision="1"><w:tcPr><w:tcW w:w="1"/></w:tcPr></w:tcPrChange></w:tcPr><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body>`,
  },
  {
    label: "row and cell with misplaced and foreign children, revised records by another author",
    original: `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="1"/></w:tblGrid><w:tr><w:trPr><w:cantSplit/><w:rPr/><o:x xmlns:o="${OTHER_NS}"/></w:trPr><w:tc><w:tcPr><w:tcW w:w="1"/><w:rPr/><o:x xmlns:o="${OTHER_NS}"/></w:tcPr><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`,
    revised: `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="1"/></w:tblGrid><w:tr><w:trPr><w:jc w:val="center"/><w:trPrChange w:id="70" w:author="Other" w:date="2025-01-01T00:00:00Z"><w:trPr/></w:trPrChange></w:trPr><w:tc><w:tcPr><w:tcW w:w="2"/><w:tcPrChange w:id="70" w:author="Other" w:date="2025-01-01T00:00:00Z"><w:tcPr/></w:tcPrChange></w:tcPr><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`,
    shapes: [`w:trPr{W}>w:trPrChange w:id=73{W} w:author=Comparator{W} w:date=2026-12-19T00:00:00Z{W} | w:trPr{W} w:cantSplit{W} w:rPr{W} o:x{O}`, `w:tcPr{W}>w:tcPrChange w:id=74{W} w:author=Comparator{W} w:date=2026-12-19T00:00:00Z{W} | w:tcPr{W} w:tcW{W} w:rPr{W} o:x{O}`],
    output: `<w:body xmlns:w="${W_NS}"><w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="1"/></w:tblGrid><w:tr><w:trPr><w:jc w:val="center"/><w:trPrChange w:id="73" w:author="Comparator" w:date="2026-12-19T00:00:00Z"><w:trPr><w:cantSplit/><w:rPr/><o:x xmlns:o="${OTHER_NS}"/></w:trPr></w:trPrChange></w:trPr><w:tc><w:tcPr><w:tcW w:w="2"/><w:tcPrChange w:id="74" w:author="Comparator" w:date="2026-12-19T00:00:00Z"><w:tcPr><w:tcW w:w="1"/><w:rPr/><o:x xmlns:o="${OTHER_NS}"/></w:tcPr></w:tcPrChange></w:tcPr><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body>`,
  },
  {
    label: "row and cell whose original carries a record by another author",
    original: `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="1"/></w:tblGrid><w:tr><w:trPr><w:jc w:val="center"/><w:trPrChange w:id="70" w:author="Other" w:date="2025-01-01T00:00:00Z"><w:trPr><w:cantSplit/><o:x xmlns:o="${OTHER_NS}"/></w:trPr></w:trPrChange></w:trPr><w:tc><w:tcPr><w:tcW w:w="1"/><w:tcPrChange w:id="70" w:author="Other" w:date="2025-01-01T00:00:00Z"><w:tcPr><w:tcW w:w="5"/><w:rPr/></w:tcPr></w:tcPrChange></w:tcPr><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`,
    revised: `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="1"/></w:tblGrid><w:tr><w:trPr><w:jc w:val="right"/></w:trPr><w:tc><w:tcPr><w:tcW w:w="2"/></w:tcPr><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`,
    shapes: [`w:trPr{W}>w:trPrChange w:id=73{W} w:author=Comparator{W} w:date=2026-12-19T00:00:00Z{W} | w:trPr{W} w:cantSplit{W} o:x{O}`, `w:tcPr{W}>w:tcPrChange w:id=74{W} w:author=Comparator{W} w:date=2026-12-19T00:00:00Z{W} | w:tcPr{W} w:tcW{W} w:rPr{W}`],
    output: `<w:body xmlns:w="${W_NS}"><w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="1"/></w:tblGrid><w:tr><w:trPr><w:jc w:val="right"/><w:trPrChange w:id="73" w:author="Comparator" w:date="2026-12-19T00:00:00Z"><w:trPr><w:cantSplit/><o:x xmlns:o="${OTHER_NS}"/></w:trPr></w:trPrChange></w:trPr><w:tc><w:tcPr><w:tcW w:w="2"/><w:tcPrChange w:id="74" w:author="Comparator" w:date="2026-12-19T00:00:00Z"><w:tcPr><w:tcW w:w="5"/><w:rPr/></w:tcPr></w:tcPrChange></w:tcPr><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body>`,
  },
  {
    label: "row and cell properties named w:trPr and w:tcPr in another namespace",
    original: `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="1"/></w:tblGrid><w:tr><w:trPr xmlns:w="${OTHER_NS}"><w:a/></w:trPr><w:tc><w:tcPr xmlns:w="${OTHER_NS}"><w:a/></w:tcPr><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`,
    revised: `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="1"/></w:tblGrid><w:tr><w:trPr xmlns:w="${OTHER_NS}"><w:b/></w:trPr><w:tc><w:tcPr xmlns:w="${OTHER_NS}"><w:b/></w:tcPr><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`,
    shapes: [`w:trPr{O}>w:trPrChange xmlns:w=${W_NS}{xmlns} w:id=4{W} w:author=Comparator{W} w:date=2026-12-19T00:00:00Z{W} | w:trPr{O} w:a{O}`, `w:tcPr{O}>w:tcPrChange xmlns:w=${W_NS}{xmlns} w:id=5{W} w:author=Comparator{W} w:date=2026-12-19T00:00:00Z{W} | w:tcPr{O} w:a{O}`],
    output: `<w:body xmlns:w="${W_NS}"><w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="1"/></w:tblGrid><w:tr><w:trPr xmlns:w="${OTHER_NS}"><w:b/><w:trPrChange xmlns:w="${W_NS}" w:id="4" w:author="Comparator" w:date="2026-12-19T00:00:00Z"><w:trPr xmlns:w="${OTHER_NS}"><w:a/></w:trPr></w:trPrChange></w:trPr><w:tc><w:tcPr xmlns:w="${OTHER_NS}"><w:b/><w:tcPrChange xmlns:w="${W_NS}" w:id="5" w:author="Comparator" w:date="2026-12-19T00:00:00Z"><w:tcPr xmlns:w="${OTHER_NS}"><w:a/></w:tcPr></w:tcPrChange></w:tcPr><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body>`,
  },
  {
    label: "row and cell properties added (empty snapshots)",
    original: `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="1"/></w:tblGrid><w:tr><w:tc><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`,
    revised: `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="1"/></w:tblGrid><w:tr><w:trPr><w:cantSplit/></w:trPr><w:tc><w:tcPr><w:tcW w:w="2"/></w:tcPr><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`,
    shapes: [`w:trPr{W}>w:trPrChange w:id=4{W} w:author=Comparator{W} w:date=2026-12-19T00:00:00Z{W} | w:trPr{W}`, `w:tcPr{W}>w:tcPrChange w:id=5{W} w:author=Comparator{W} w:date=2026-12-19T00:00:00Z{W} | w:tcPr{W}`],
    output: `<w:body xmlns:w="${W_NS}"><w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="1"/></w:tblGrid><w:tr><w:trPr><w:cantSplit/><w:trPrChange w:id="4" w:author="Comparator" w:date="2026-12-19T00:00:00Z"><w:trPr/></w:trPrChange></w:trPr><w:tc><w:tcPr><w:tcW w:w="2"/><w:tcPrChange w:id="5" w:author="Comparator" w:date="2026-12-19T00:00:00Z"><w:tcPr/></w:tcPrChange></w:tcPr><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body>`,
  },
  {
    label: "table properties and row exceptions changed, a second row whose exceptions rebind w",
    original: `<w:tbl><w:tblPr><w:jc w:val="left"/></w:tblPr><w:tblGrid><w:gridCol w:w="1"/></w:tblGrid><w:tr><w:tblPrEx><w:jc w:val="left"/></w:tblPrEx><w:tc><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc></w:tr><w:tr><x:tblPrEx xmlns:x="${W_NS}" xmlns:w="${OTHER_NS}"><x:jc x:val="left"/></x:tblPrEx><w:tc><w:p><w:r><w:t>B</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`,
    revised: `<w:tbl><w:tblPr><w:jc w:val="center"/></w:tblPr><w:tblGrid><w:gridCol w:w="1"/></w:tblGrid><w:tr><w:tblPrEx><w:jc w:val="right"/></w:tblPrEx><w:tc><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc></w:tr><w:tr><x:tblPrEx xmlns:x="${W_NS}" xmlns:w="${OTHER_NS}"><x:jc x:val="left"/></x:tblPrEx><w:tc><w:p><w:r><w:t>B</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`,
    shapes: [`w:tblPr{W}>w:tblPrChange w:id=4{W} w:author=Comparator{W} w:date=2026-12-19T00:00:00Z{W} | w:tblPr{W} w:jc{W}`, `w:tblPrEx{W}>w:tblPrExChange w:id=6{W} w:author=Comparator{W} w:date=2026-12-19T00:00:00Z{W} | w:tblPrEx{W} w:jc{W}`, `x:tblPrEx{W}>w:tblPrExChange xmlns:w=${W_NS}{xmlns} w:id=16{W} w:author=Comparator{W} w:date=2026-12-19T00:00:00Z{W} | w:tblPrEx{W} x:jc{W}`],
    output: `<w:body xmlns:w="${W_NS}"><w:tbl><w:tblPr><w:jc w:val="center"/><w:tblPrChange w:id="4" w:author="Comparator" w:date="2026-12-19T00:00:00Z"><w:tblPr><w:jc w:val="left"/></w:tblPr></w:tblPrChange></w:tblPr><w:tblGrid><w:gridCol w:w="1"/></w:tblGrid><w:tr><w:tblPrEx><w:jc w:val="right"/><w:tblPrExChange w:id="6" w:author="Comparator" w:date="2026-12-19T00:00:00Z"><w:tblPrEx><w:jc w:val="left"/></w:tblPrEx></w:tblPrExChange></w:tblPrEx><w:tc><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc></w:tr><w:tr><x:tblPrEx xmlns:x="${W_NS}" xmlns:w="${OTHER_NS}"><x:jc x:val="left"/><w:tblPrExChange xmlns:w="${W_NS}" w:id="16" w:author="Comparator" w:date="2026-12-19T00:00:00Z"><w:tblPrEx><x:jc x:val="left"/></w:tblPrEx></w:tblPrExChange></x:tblPrEx><w:tc><w:p><w:r><w:t>B</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body>`,
  },
  {
    label: "table properties changed, comparison marker retained",
    original: `<w:tbl><w:tblPr><w:jc w:val="left"/></w:tblPr><w:tblGrid><w:gridCol w:w="1"/></w:tblGrid><w:tr><w:tc><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`,
    revised: `<w:tbl><w:tblPr><w:jc w:val="center"/></w:tblPr><w:tblGrid><w:gridCol w:w="1"/></w:tblGrid><w:tr><w:tc><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`,
    retainComparisonRevisionMarkers: true,
    shapes: [`w:tblPr{W}>w:tblPrChange w:id=4{W} w:author=Comparator{W} w:date=2026-12-19T00:00:00Z{W} data-safe-docx-comparison-revision=1{null} | w:tblPr{W} w:jc{W}`, `w:tblPrEx{W}>w:tblPrExChange w:id=10{W} w:author=Comparator{W} w:date=2026-12-19T00:00:00Z{W} data-safe-docx-comparison-revision=1{null} | w:tblPrEx{W}`],
    output: `<w:body xmlns:w="${W_NS}"><w:tbl><w:tblPr><w:jc w:val="center"/><w:tblPrChange w:id="4" w:author="Comparator" w:date="2026-12-19T00:00:00Z" data-safe-docx-comparison-revision="1"><w:tblPr><w:jc w:val="left"/></w:tblPr></w:tblPrChange></w:tblPr><w:tblGrid><w:gridCol w:w="1"/></w:tblGrid><w:tr><w:tblPrEx><w:tblPrExChange w:id="10" w:author="Comparator" w:date="2026-12-19T00:00:00Z" data-safe-docx-comparison-revision="1"><w:tblPrEx/></w:tblPrExChange></w:tblPrEx><w:tc><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body>`,
  },
  {
    label: "table properties and exceptions with misplaced and foreign children, revised records by another author",
    original: `<w:tbl><w:tblPr><w:jc w:val="left"/><w:rPr/><o:x xmlns:o="${OTHER_NS}"/></w:tblPr><w:tblGrid><w:gridCol w:w="1"/></w:tblGrid><w:tr><w:tblPrEx><w:jc w:val="left"/><o:y xmlns:o="${OTHER_NS}"/></w:tblPrEx><w:tc><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`,
    revised: `<w:tbl><w:tblPr><w:jc w:val="center"/><w:tblPrChange w:id="70" w:author="Other" w:date="2025-01-01T00:00:00Z"><w:tblPr><w:jc w:val="right"/></w:tblPr></w:tblPrChange></w:tblPr><w:tblGrid><w:gridCol w:w="1"/></w:tblGrid><w:tr><w:tblPrEx><w:jc w:val="right"/><w:tblPrExChange w:id="70" w:author="Other" w:date="2025-01-01T00:00:00Z"><w:tblPrEx><w:jc w:val="center"/></w:tblPrEx></w:tblPrExChange></w:tblPrEx><w:tc><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`,
    shapes: [`w:tblPr{W}>w:tblPrChange w:id=73{W} w:author=Comparator{W} w:date=2026-12-19T00:00:00Z{W} | w:tblPr{W} w:jc{W} w:rPr{W} o:x{O}`, `w:tblPrEx{W}>w:tblPrExChange w:id=75{W} w:author=Comparator{W} w:date=2026-12-19T00:00:00Z{W} | w:tblPrEx{W} w:jc{W} o:y{O}`],
    output: `<w:body xmlns:w="${W_NS}"><w:tbl><w:tblPr><w:jc w:val="center"/><w:tblPrChange w:id="73" w:author="Comparator" w:date="2026-12-19T00:00:00Z"><w:tblPr><w:jc w:val="left"/><w:rPr/><o:x xmlns:o="${OTHER_NS}"/></w:tblPr></w:tblPrChange></w:tblPr><w:tblGrid><w:gridCol w:w="1"/></w:tblGrid><w:tr><w:tblPrEx><w:jc w:val="right"/><w:tblPrExChange w:id="75" w:author="Comparator" w:date="2026-12-19T00:00:00Z"><w:tblPrEx><w:jc w:val="left"/><o:y xmlns:o="${OTHER_NS}"/></w:tblPrEx></w:tblPrExChange></w:tblPrEx><w:tc><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body>`,
  },
  {
    label: "row exceptions only changed",
    original: `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="1"/></w:tblGrid><w:tr><w:tblPrEx><w:jc w:val="left"/></w:tblPrEx><w:tc><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`,
    revised: `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="1"/></w:tblGrid><w:tr><w:tblPrEx><w:jc w:val="right"/></w:tblPrEx><w:tc><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`,
    shapes: [`w:tblPrEx{W}>w:tblPrExChange w:id=5{W} w:author=Comparator{W} w:date=2026-12-19T00:00:00Z{W} | w:tblPrEx{W} w:jc{W}`],
    output: `<w:body xmlns:w="${W_NS}"><w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="1"/></w:tblGrid><w:tr><w:tblPrEx><w:jc w:val="right"/><w:tblPrExChange w:id="5" w:author="Comparator" w:date="2026-12-19T00:00:00Z"><w:tblPrEx><w:jc w:val="left"/></w:tblPrEx></w:tblPrExChange></w:tblPrEx><w:tc><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body>`,
  },
  {
    label: "row exceptions added, comparison marker retained",
    original: `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="1"/></w:tblGrid><w:tr><w:tc><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`,
    revised: `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="1"/></w:tblGrid><w:tr><w:tblPrEx><w:jc w:val="right"/></w:tblPrEx><w:tc><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`,
    retainComparisonRevisionMarkers: true,
    shapes: [`w:tblPrEx{W}>w:tblPrExChange w:id=5{W} w:author=Comparator{W} w:date=2026-12-19T00:00:00Z{W} data-safe-docx-comparison-revision=1{null} | w:tblPrEx{W}`],
    output: `<w:body xmlns:w="${W_NS}"><w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="1"/></w:tblGrid><w:tr><w:tblPrEx><w:jc w:val="right"/><w:tblPrExChange w:id="5" w:author="Comparator" w:date="2026-12-19T00:00:00Z" data-safe-docx-comparison-revision="1"><w:tblPrEx/></w:tblPrExChange></w:tblPrEx><w:tc><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body>`,
  },
  {
    label: "table properties with the prefix x, changed (refused with format detection on)",
    original: `<w:tbl><x:tblPr xmlns:x="${W_NS}" xmlns:w="${OTHER_NS}"><x:jc x:val="left"/></x:tblPr><w:tblGrid><w:gridCol w:w="1"/></w:tblGrid><w:tr><w:tc><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`,
    revised: `<w:tbl><x:tblPr xmlns:x="${W_NS}" xmlns:w="${OTHER_NS}"><x:jc x:val="right"/></x:tblPr><w:tblGrid><w:gridCol w:w="1"/></w:tblGrid><w:tr><w:tc><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`,
    error: `constructed tagged tree violates P1-P5: property delta at table scope carries <x:tblPr> on the original side, but table scope is carried by <w:tblPr>`,
  },
  {
    label: "row exceptions with the prefix x that rebind w, changed",
    original: `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="1"/></w:tblGrid><w:tr><x:tblPrEx xmlns:x="${W_NS}" xmlns:w="${OTHER_NS}"><x:jc x:val="left"/></x:tblPrEx><w:tc><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`,
    revised: `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="1"/></w:tblGrid><w:tr><x:tblPrEx xmlns:x="${W_NS}" xmlns:w="${OTHER_NS}"><x:jc x:val="right"/></x:tblPrEx><w:tc><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`,
    shapes: [`x:tblPrEx{W}>w:tblPrExChange xmlns:w=${W_NS}{xmlns} w:id=5{W} w:author=Comparator{W} w:date=2026-12-19T00:00:00Z{W} | x:tblPrEx{W} x:jc{W}`],
    output: `<w:body xmlns:w="${W_NS}"><w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="1"/></w:tblGrid><w:tr><x:tblPrEx xmlns:x="${W_NS}" xmlns:w="${OTHER_NS}"><x:jc x:val="right"/><w:tblPrExChange xmlns:w="${W_NS}" w:id="5" w:author="Comparator" w:date="2026-12-19T00:00:00Z"><x:tblPrEx><x:jc x:val="left"/></x:tblPrEx></w:tblPrExChange></x:tblPrEx><w:tc><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body>`,
  },
  {
    label: "grid changed under table properties that rebind w",
    original: `<w:tbl><x:tblPr xmlns:x="${W_NS}" xmlns:w="${OTHER_NS}"><x:jc x:val="left"/><o:x xmlns:o="${OTHER_NS}"/></x:tblPr><w:tblGrid><w:gridCol w:w="1"/></w:tblGrid><w:tr><w:tc><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`,
    revised: `<w:tbl><x:tblPr xmlns:x="${W_NS}" xmlns:w="${OTHER_NS}"><x:jc x:val="left"/><o:x xmlns:o="${OTHER_NS}"/></x:tblPr><w:tblGrid><w:gridCol w:w="2"/></w:tblGrid><w:tr><w:tc><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`,
    shapes: [`w:trPr{W}>w:trPrChange w:id=12{W} w:author=Comparator{W} w:date=2026-12-19T00:00:00Z{W} | w:trPr{W}`, `x:tblPr{W}>w:tblPrChange xmlns:w=${W_NS}{xmlns} w:id=10{W} w:author=Comparator{W} w:date=2026-12-19T00:00:00Z{W} | w:tblPr{W} x:jc{W} o:x{O}`, `w:tblPrEx{W}>w:tblPrExChange w:id=11{W} w:author=Comparator{W} w:date=2026-12-19T00:00:00Z{W} | w:tblPrEx{W}`, `w:tblGrid{W}>w:tblGridChange w:id=4{W} | w:tblGrid{W} w:gridCol{W}`],
    output: `<w:body xmlns:w="${W_NS}"><w:tbl><x:tblPr xmlns:x="${W_NS}" xmlns:w="${OTHER_NS}"><x:jc x:val="left"/><o:x xmlns:o="${OTHER_NS}"/><w:tblPrChange xmlns:w="${W_NS}" w:id="10" w:author="Comparator" w:date="2026-12-19T00:00:00Z"><w:tblPr><x:jc x:val="left"/><o:x xmlns:o="${OTHER_NS}"/></w:tblPr></w:tblPrChange></x:tblPr><w:tblGrid><w:gridCol w:w="2"/><w:tblGridChange w:id="4"><w:tblGrid><w:gridCol w:w="1"/></w:tblGrid></w:tblGridChange></w:tblGrid><w:tr><w:tblPrEx><w:tblPrExChange w:id="11" w:author="Comparator" w:date="2026-12-19T00:00:00Z"><w:tblPrEx/></w:tblPrExChange></w:tblPrEx><w:trPr><w:trPrChange w:id="12" w:author="Comparator" w:date="2026-12-19T00:00:00Z"><w:trPr/></w:trPrChange></w:trPr><w:tc><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body>`,
  },
  {
    label: "grid changed, comparison marker retained",
    original: `<w:tbl><w:tblPr><w:jc w:val="left"/></w:tblPr><w:tblGrid><w:gridCol w:w="1"/></w:tblGrid><w:tr><w:tblPrEx><w:jc w:val="left"/></w:tblPrEx><w:trPr><w:cantSplit/></w:trPr><w:tc><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`,
    revised: `<w:tbl><w:tblPr><w:jc w:val="left"/></w:tblPr><w:tblGrid><w:gridCol w:w="2"/></w:tblGrid><w:tr><w:tblPrEx><w:jc w:val="left"/></w:tblPrEx><w:trPr><w:cantSplit/></w:trPr><w:tc><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`,
    retainComparisonRevisionMarkers: true,
    shapes: [`w:trPr{W}>w:trPrChange w:id=12{W} w:author=Comparator{W} w:date=2026-12-19T00:00:00Z{W} data-safe-docx-comparison-revision=1{null} | w:trPr{W} w:cantSplit{W}`, `w:tblPr{W}>w:tblPrChange w:id=10{W} w:author=Comparator{W} w:date=2026-12-19T00:00:00Z{W} data-safe-docx-comparison-revision=1{null} | w:tblPr{W} w:jc{W}`, `w:tblPrEx{W}>w:tblPrExChange w:id=11{W} w:author=Comparator{W} w:date=2026-12-19T00:00:00Z{W} data-safe-docx-comparison-revision=1{null} | w:tblPrEx{W} w:jc{W}`, `w:tblGrid{W}>w:tblGridChange w:id=4{W} | w:tblGrid{W} w:gridCol{W}`],
    output: `<w:body xmlns:w="${W_NS}"><w:tbl><w:tblPr><w:jc w:val="left"/><w:tblPrChange w:id="10" w:author="Comparator" w:date="2026-12-19T00:00:00Z" data-safe-docx-comparison-revision="1"><w:tblPr><w:jc w:val="left"/></w:tblPr></w:tblPrChange></w:tblPr><w:tblGrid><w:gridCol w:w="2"/><w:tblGridChange w:id="4"><w:tblGrid><w:gridCol w:w="1"/></w:tblGrid></w:tblGridChange></w:tblGrid><w:tr><w:tblPrEx><w:jc w:val="left"/><w:tblPrExChange w:id="11" w:author="Comparator" w:date="2026-12-19T00:00:00Z" data-safe-docx-comparison-revision="1"><w:tblPrEx><w:jc w:val="left"/></w:tblPrEx></w:tblPrExChange></w:tblPrEx><w:trPr><w:cantSplit/><w:trPrChange w:id="12" w:author="Comparator" w:date="2026-12-19T00:00:00Z" data-safe-docx-comparison-revision="1"><w:trPr><w:cantSplit/></w:trPr></w:trPrChange></w:trPr><w:tc><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body>`,
  },
  {
    label: "grid and table properties changed together",
    original: `<w:tbl><w:tblPr><w:jc w:val="left"/></w:tblPr><w:tblGrid><w:gridCol w:w="1"/></w:tblGrid><w:tr><w:tc><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`,
    revised: `<w:tbl><w:tblPr><w:jc w:val="right"/></w:tblPr><w:tblGrid><w:gridCol w:w="2"/></w:tblGrid><w:tr><w:tc><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`,
    shapes: [`w:trPr{W}>w:trPrChange w:id=12{W} w:author=Comparator{W} w:date=2026-12-19T00:00:00Z{W} | w:trPr{W}`, `w:tblPr{W}>w:tblPrChange w:id=4{W} w:author=Comparator{W} w:date=2026-12-19T00:00:00Z{W} | w:tblPr{W} w:jc{W}`, `w:tblPrEx{W}>w:tblPrExChange w:id=11{W} w:author=Comparator{W} w:date=2026-12-19T00:00:00Z{W} | w:tblPrEx{W}`, `w:tblGrid{W}>w:tblGridChange w:id=5{W} | w:tblGrid{W} w:gridCol{W}`],
    output: `<w:body xmlns:w="${W_NS}"><w:tbl><w:tblPr><w:jc w:val="right"/><w:tblPrChange w:id="4" w:author="Comparator" w:date="2026-12-19T00:00:00Z"><w:tblPr><w:jc w:val="left"/></w:tblPr></w:tblPrChange></w:tblPr><w:tblGrid><w:gridCol w:w="2"/><w:tblGridChange w:id="5"><w:tblGrid><w:gridCol w:w="1"/></w:tblGrid></w:tblGridChange></w:tblGrid><w:tr><w:tblPrEx><w:tblPrExChange w:id="11" w:author="Comparator" w:date="2026-12-19T00:00:00Z"><w:tblPrEx/></w:tblPrExChange></w:tblPrEx><w:trPr><w:trPrChange w:id="12" w:author="Comparator" w:date="2026-12-19T00:00:00Z"><w:trPr/></w:trPrChange></w:trPr><w:tc><w:p><w:r><w:t>A</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body>`,
  },
  ];

  const casesFor = (pattern: (label: string) => boolean): readonly RecordCase[] =>
    CASES.filter((testCase) => pattern(testCase.label));
  const check = (testCase: RecordCase): void => {
    if (testCase.error !== undefined) {
      expect(() => serialize(testCase)).toThrow(testCase.error);
      return;
    }
    const output = serialize(testCase);
    expect(recordShapes(output)).toEqual(testCase.shapes);
    expect(output).toBe(testCase.output);
  };

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  test.each(casesFor((label) => label.includes('section')).map((testCase) => [testCase.label, testCase] as const))(
    'section record: %s', (_label, testCase) => check(testCase));

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
  test.each(casesFor((label) => label.startsWith('run ')).map((testCase) => [testCase.label, testCase] as const))(
    'run-property record: %s', (_label, testCase) => check(testCase));

  // These cases re-scope a constructed run delta to the paragraph-mark scope,
  // so the record they pin sits in a run's w:rPr (the § 17.13.5.31 shape).
  // What they show is that the paragraph-mark scope, whose record is the
  // § 17.13.5.30 element, also yields a w:rPrChange through the generic branch.
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.30
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
  test.each(casesFor((label) => label.startsWith('paragraph-mark')).map((testCase) => [testCase.label, testCase] as const))(
    'paragraph-mark run-property record: %s', (_label, testCase) => check(testCase));

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.36
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.37
  test.each(casesFor((label) => label.startsWith('row and cell')).map((testCase) => [testCase.label, testCase] as const))(
    'row and cell records: %s', (_label, testCase) => check(testCase));

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.34
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.35
  test.each(casesFor((label) => label.startsWith('table') || label.startsWith('row exceptions')).map((testCase) => [testCase.label, testCase] as const))(
    'table-level records: %s', (_label, testCase) => check(testCase));

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.33
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.34
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.35
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.37
  test.each(casesFor((label) => label.startsWith('grid')).map((testCase) => [testCase.label, testCase] as const))(
    'grid companion records: %s', (_label, testCase) => check(testCase));

  test('every case belongs to exactly one group', () => {
    const groups = [
      (label: string) => label.includes('section'),
      (label: string) => label.startsWith('run '),
      (label: string) => label.startsWith('paragraph-mark'),
      (label: string) => label.startsWith('row and cell'),
      (label: string) => label.startsWith('table') || label.startsWith('row exceptions'),
      (label: string) => label.startsWith('grid'),
    ];
    for (const testCase of CASES) {
      expect(groups.filter((group) => group(testCase.label)), testCase.label).toHaveLength(1);
    }
  });
});

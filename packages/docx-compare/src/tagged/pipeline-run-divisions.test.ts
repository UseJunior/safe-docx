/**
 * Where one run ends and the next begins shows a reader nothing. Word, and
 * tools that edit WordprocessingML, divide and join runs of the same
 * formatting on every save, so two documents that differ only in that are the
 * same document: no revision, and every statistic at zero, whatever the runs
 * hold. What is really added, removed or moved is still tracked, and nothing
 * around it is.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.2.25
 * @see https://github.com/UseJunior/safe-docx/issues/1979
 */

import { describe, expect, test } from 'vitest';
import { DocxArchive, OOXML, parseXml } from '@usejunior/docx-core';
import { compareDocuments, type CompareStats } from '../index.js';
import {
  buildDocxFromBodyXml,
  buildDocxWithDefaultStoryXml,
  buildDocxWithNoteXml,
  COMPLETE_PAGE_FIELD,
  FIELD_INSTRUCTIONS,
  fldChar,
  instrText,
} from '../testing/ooxml-fixtures.js';
import { storyReading } from '../testing/wordSaveMarkerOracle.js';
import { acceptAllChanges, rejectAllChanges } from './trackChangesAcceptorAst.js';

const W_NS = OOXML.W_NS;
const OPTIONS = { author: 'Comparison', date: new Date('2026-12-20T00:00:00Z') };
const BOLD = '<w:rPr><w:b/></w:rPr>';
const TAB = '<w:tab/>';
const BREAK = '<w:br/>';
const EARLIER = 'w:author="Earlier" w:date="2024-06-01T00:00:00Z"';

const text = (value: string): string => `<w:t xml:space="preserve">${value}</w:t>`;
const run = (...content: string[]): string => `<w:r>${content.join('')}</w:r>`;
const bold = (...content: string[]): string => run(BOLD, ...content);
const paragraph = (...content: string[]): string => `<w:p>${content.join('')}</w:p>`;
const CONTEXT = paragraph(run(text('The second paragraph is the same in every file.')));

interface Compared { xml: string; stats: CompareStats; original: string; revised: string }

type Story = 'body' | 'table cell' | 'text box' | 'header' | 'footer' | 'footnote' | 'endnote';

/** `content`, a paragraph or more, standing in `story`, and the part it is written to. */
async function document(story: Story, content: string): Promise<{ docx: Buffer; part: string }> {
  switch (story) {
    case 'body': return { docx: await buildDocxFromBodyXml(content + CONTEXT), part: 'word/document.xml' };
    case 'table cell': return {
      docx: await buildDocxFromBodyXml(
        `<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="9000"/></w:tblGrid><w:tr><w:tc><w:tcPr/>${content}</w:tc></w:tr></w:tbl>${CONTEXT}`),
      part: 'word/document.xml',
    };
    case 'text box': return {
      docx: await buildDocxFromBodyXml(paragraph(run(
        `<w:pict><v:shape id="box" style="width:200pt;height:50pt"><v:textbox><w:txbxContent>${content}</w:txbxContent></v:textbox></v:shape></w:pict>`,
      )) + CONTEXT, [], { namespaces: { v: 'urn:schemas-microsoft-com:vml' } }),
      part: 'word/document.xml',
    };
    case 'header':
    case 'footer': return { docx: await buildDocxWithDefaultStoryXml(CONTEXT, story, content), part: `word/${story}1.xml` };
    case 'footnote':
    case 'endnote': return { docx: await buildDocxWithNoteXml(CONTEXT, story, content), part: `word/${story}s.xml` };
  }
}

const partOf = async (docx: Buffer, path: string): Promise<string> => (await (await DocxArchive.load(docx)).getFile(path))!;

async function compare(original: string, revised: string, story: Story = 'body'): Promise<Compared> {
  const before = await document(story, original);
  const after = await document(story, revised);
  const result = await compareDocuments(before.docx, after.docx, OPTIONS);
  expect(result.unrepresentedChanges ?? []).toEqual([]);
  return {
    xml: await partOf(result.document, after.part),
    stats: result.stats,
    original: await partOf(before.docx, before.part),
    revised: await partOf(after.docx, after.part),
  };
}

/** Every statistic that is not zero, by name. */
const nonZeroStatistics = (stats: CompareStats): Record<string, number> => Object.fromEntries(Object.entries(stats)
  .filter((entry): entry is [string, number] => typeof entry[1] === 'number' && entry[1] !== 0));

const SIGNS: Record<string, string> = { tab: '\t', br: '\n' };
/** What a reader sees in `element`: its text, tabs and breaks where they stand, and `[name]` for anything else in a run. */
function visible(element: Element): string {
  if (element.localName === 't' || element.localName === 'delText') return element.textContent ?? '';
  const children = Array.from(element.childNodes).filter((node): node is Element => node.nodeType === 1);
  if (element.localName !== 'r') return children.map(visible).join('');
  return children.filter((child) => child.localName !== 'rPr')
    .map((child) => SIGNS[child.localName] ?? (visible(child) || `[${child.localName}]`)).join('');
}

/** Each tracked change this comparison made, with what it holds, in document order. */
function revisions(xml: string): string[] {
  return Array.from(parseXml(xml).getElementsByTagNameNS(W_NS, '*'))
    .filter((element) => ['ins', 'del', 'moveFrom', 'moveTo', 'rPrChange'].includes(element.localName) &&
      element.getAttributeNS(W_NS, 'author') === OPTIONS.author)
    .map((element) => element.localName === 'rPrChange'
      ? `format:${visible(element.parentNode!.parentNode as Element)}` : `${element.localName}:${visible(element)}`);
}

/** Accept All reads as the revised document and Reject All as the original, formatting included. */
function expectBothReadings({ xml, original, revised }: Compared): void {
  // Rejecting a format change to a run that had none leaves empty properties.
  const reading = (part: string): string[] => storyReading(part.replace(/<w:rPr\/>/gu, ''));
  const accept = (part: string): string[] => reading(acceptAllChanges(part));
  const reject = (part: string): string[] => reading(rejectAllChanges(part));
  expect(accept(xml)).toEqual(accept(revised));
  expect(reject(xml)).toEqual(reject(original));
}

/** No revision, no count, and the revised document's content and formatting as they were. */
function expectSameDocument(compared: Compared): void {
  expect({ revisions: revisions(compared.xml), statistics: nonZeroStatistics(compared.stats) })
    .toEqual({ revisions: [], statistics: {} });
  expect(storyReading(compared.xml)).toEqual(storyReading(compared.revised));
}

/** The redline shows no change. A note's counts are #1980: its definition is still matched byte for byte. */
function expectSameNote(compared: Compared): void {
  expect(revisions(compared.xml)).toEqual([]);
  expect(storyReading(compared.xml)).toEqual(storyReading(compared.revised));
}

/** Everything a run can hold that shows the same thing whichever run holds it. */
const CONTENT: ReadonlyArray<[string, string]> = [
  ['a tab', TAB],
  ['a line break', BREAK],
  ['a page break', '<w:br w:type="page"/>'],
  ['a column break', '<w:br w:type="column"/>'],
  ['a text-wrapping break', '<w:br w:type="textWrapping" w:clear="all"/>'],
  ['a carriage return', '<w:cr/>'],
  ['a non-breaking hyphen', '<w:noBreakHyphen/>'],
  ['an optional hyphen', '<w:softHyphen/>'],
  ['a symbol', '<w:sym w:font="Wingdings" w:char="F0FC"/>'],
  ['an absolute tab', '<w:ptab w:relativeTo="margin" w:alignment="right" w:leader="none"/>'],
  ['a page number', '<w:pgNum/>'],
  ['a date', '<w:dayShort/>'],
  ['a drawing', '<w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><wp:docPr id="1" name="Picture 1"/></wp:inline></w:drawing>'],
];

type Pair = readonly [name: string, joined: string, divided: string];
const FIELD = [fldChar('begin'), instrText(FIELD_INSTRUCTIONS.REF, { preserve: true }), fldChar('separate'), run(text('Section 1')), fldChar('end')];
const unwrapped = (runs: readonly string[]): string[] => runs.map((element) => element.replace(/^<w:r>|<\/w:r>$/gu, ''));

const DIVISIONS: readonly Pair[] = [
  ...CONTENT.flatMap(([name, element]): Pair[] => [
    [`${name} in one run or three`, run(text('Alpha'), element, text('beta')), run(text('Alpha')) + run(element) + run(text('beta'))],
    [`${name} at the end of a run or apart`, run(text('Alpha'), element) + bold(text('beta')), run(text('Alpha')) + run(element) + bold(text('beta'))],
    [`${name} at the start of a run or apart`, bold(text('Alpha')) + run(element, text('beta')), bold(text('Alpha')) + run(element) + run(text('beta'))],
    [`${name} after a word cut in two`, run(text('Alpha'), element, text('beta')), run(text('Al')) + run(text('pha'), element) + run(text('beta'))],
  ]),
  ['text alone', run(text('Alpha beta')), run(text('Alpha ')) + run(text('beta'))],
  ['two texts in one run', run(text('Al'), text('pha beta')), run(text('Alpha beta'))],
  ['two tabs, neither beside text of its own', run(text('A'), TAB, TAB, text('B')), run(text('A')) + run(TAB) + run(TAB) + run(text('B'))],
  ['a paragraph holding only tabs', run(TAB, TAB, TAB), run(TAB) + run(TAB) + run(TAB)],
  ['a tab in formatted runs', bold(text('A'), TAB, text('B')), bold(text('A')) + bold(TAB) + bold(text('B'))],
  ['an empty run beside a tab', run(text('A'), TAB, text('B')), run(text('A')) + run() + run(TAB, text('B'))],
  ['a run of nothing but empty properties', run('<w:rPr/>', text('A'), TAB), run(text('A')) + run(TAB)],
  ['a tab inside a hyperlink', `<w:hyperlink w:anchor="here">${run(text('A'), TAB, text('B'))}</w:hyperlink>`,
    `<w:hyperlink w:anchor="here">${run(text('A')) + run(TAB) + run(text('B'))}</w:hyperlink>`],
  ['a field in one run or five', run(text('See '), ...unwrapped(FIELD), text('.')), run(text('See ')) + FIELD.join('') + run(text('.'))],
  ['a field instruction in two pieces', FIELD.join(''),
    fldChar('begin') + instrText(' REF Cla', { preserve: true }) + instrText('use_1 \\h ', { preserve: true }) + FIELD.slice(2).join('')],
  ['a field result in two pieces', FIELD.join(''), FIELD.slice(0, 3).join('') + run(text('Sec')) + run(text('tion 1')) + FIELD[4]],
  ['a tab around a bookmark', run(text('A')) + '<w:bookmarkStart w:id="5" w:name="here"/>' + run(TAB, text('B')) + '<w:bookmarkEnd w:id="5"/>',
    run(text('A')) + '<w:bookmarkStart w:id="5" w:name="here"/>' + run(TAB) + run(text('B')) + '<w:bookmarkEnd w:id="5"/>'],
  ['a tab inside an earlier insertion', `<w:ins w:id="70" ${EARLIER}>${run(text('A'), TAB, text('B'))}</w:ins>`,
    `<w:ins w:id="70" ${EARLIER}>${run(text('A')) + run(TAB) + run(text('B'))}</w:ins>`],
  ['a tab beside a page end and a spelling marker', run(text('A'), TAB, text('B')),
    '<w:proofErr w:type="spellStart"/>' + run(text('A')) + '<w:proofErr w:type="spellEnd"/>' + run('<w:lastRenderedPageBreak/>', TAB) + run(text('B'))],
];

describe('runs divided differently hold the same content (#1979)', () => {
  for (const [name, joined, divided] of DIVISIONS) {
    // @conformance ECMA-376 edition 5, Part 1 § 17.3.2.25
    test(`${name}: joining and dividing are no change`, async () => {
      expectSameDocument(await compare(paragraph(joined), paragraph(divided)));
      expectSameDocument(await compare(paragraph(divided), paragraph(joined)));
    });
  }

  // @conformance ECMA-376 edition 5, Part 1 § 17.3.2.25
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
  test('a run with an earlier format change keeps it, once, however it is divided', async () => {
    const changed = (...content: string[]): string =>
      run(`<w:rPr><w:b/><w:rPrChange w:id="71" ${EARLIER}><w:rPr/></w:rPrChange></w:rPr>`, ...content);
    const joined = paragraph(changed(text('A'), TAB, text('B')));
    const divided = paragraph(changed(text('A')), changed(TAB), changed(text('B')));
    for (const [original, revised] of [[joined, divided], [divided, joined]] as const) {
      const compared = await compare(original, revised);
      expect(revisions(compared.xml)).toEqual([]);
      expect(nonZeroStatistics(compared.stats)).toEqual({});
      expectBothReadings(compared);
    }
  });

  for (const story of ['table cell', 'text box', 'header', 'footer', 'footnote', 'endnote'] as const) {
    // @conformance ECMA-376 edition 5, Part 1 § 17.3.2.25
    test(`in the ${story}, joining and dividing are no change`, async () => {
      const expectSame = story === 'footnote' || story === 'endnote' ? expectSameNote : expectSameDocument;
      for (const element of [TAB, BREAK]) {
        const joined = paragraph(run(text('Alpha'), element, text('beta gamma')));
        const divided = paragraph(run(text('Al')), run(text('pha')), run(element), run(text('beta gamma')));
        expectSame(await compare(joined, divided, story));
        expectSame(await compare(divided, joined, story));
      }
    });

    // @conformance ECMA-376 edition 5, Part 1 § 17.3.2.25
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
    test(`in the ${story}, only the changed word is tracked beside a divided tab`, async () => {
      const joined = (word: string): string => paragraph(run(text(`Pay ${word} dollars`), TAB, text('at closing.')));
      const divided = (word: string): string => paragraph(run(text(`Pay ${word}`)), run(text(' dollars')), run(TAB), run(text('at closing.')));
      for (const [original, revised] of [[joined, divided], [divided, joined]] as const) {
        const compared = await compare(original('one'), revised('two'), story);
        expect(revisions(compared.xml)).toEqual(['del:one', 'ins:two']);
        expectBothReadings(compared);
      }
    });
  }
});

describe('what really changed is still tracked, and nothing else (#1979)', () => {
  const CHANGES: ReadonlyArray<[name: string, original: string, revised: string, expected: string[]]> = [
    ['one word beside a joined tab', run(text('Pay one')) + run(TAB) + run(text('at closing')), run(text('Pay two'), TAB, text('at closing')), ['del:one', 'ins:two']],
    ['one word beside a joined break', run(text('Pay one')) + run(BREAK) + run(text('at closing')), run(text('Pay two'), BREAK, text('at closing')), ['del:one', 'ins:two']],
    ['one word on each side of a joined tab', run(text('Pay one now')) + run(TAB) + run(text('at my closing')), run(text('Pay two now'), TAB, text('at our closing')), ['del:one', 'ins:two', 'del:my', 'ins:our']],
    ['a tab added to joined runs', run(text('Alpha')) + run(text('beta')), run(text('Alpha'), TAB, text('beta')), ['ins:\t']],
    ['a tab added beside one already there', run(text('Alpha')) + run(TAB) + run(text('beta')), run(text('Alpha'), TAB, TAB, text('beta')), ['ins:\t']],
    ['a break added', run(text('Alpha beta')), run(text('Alpha '), BREAK, text('beta')), ['ins:\n']],
    ['a tab moved within its run', run(text('Alpha'), TAB, text(' beta')), run(text('Alpha beta'), TAB), ['del:\t', 'ins:\t']],
    ['a break moved across a word', run(text('Alpha')) + run(BREAK) + run(text(' beta')), run(text('Alpha beta'), BREAK), ['del:\n', 'ins:\n']],
    ['a line break made a page break', run(text('Alpha'), BREAK, text('beta')), run(text('Alpha')) + run('<w:br w:type="page"/>') + run(text('beta')), ['del:\n', 'ins:\n']],
    ['a tab made a break', run(text('Alpha'), TAB, text('beta')), run(text('Alpha')) + run(BREAK) + run(text('beta')), ['del:\t', 'ins:\n']],
    ['the text after a tab made bold', run(text('Alpha'), TAB, text('beta')), run(text('Alpha'), TAB) + bold(text('beta')), ['format:beta']],
    ['two words that change places around a tab that stays', run(text('Alpha'), TAB, text('beta')), run(text('beta'), TAB, text('Alpha')), ['del:Alpha', 'ins:beta', 'del:beta', 'ins:Alpha']],
    ['a word changed and the rest made bold after a divided tab', run(TAB, text('alpha beta')), run(TAB) + bold(text('alpha gamma')), ['format:alpha', 'format: ', 'del:beta', 'ins:gamma']],
    ['a tab made bold', run(text('Alpha'), TAB, text('beta')), run(text('Alpha')) + bold(TAB) + run(text('beta')), ['format:\t']],
  ];
  const REVERSED: Record<string, string> = { ins: 'del', del: 'ins', format: 'format' };
  /** The same changes seen from the other document: insertions and deletions trade places, deletions first. */
  const reversed = (expected: readonly string[]): string[] => expected
    .map((entry) => entry.replace(/^\w+/u, (kind) => REVERSED[kind]!)).sort();

  for (const [name, original, revised, expected] of CHANGES) {
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
    // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
    test(name, async () => {
      const forward = await compare(paragraph(original), paragraph(revised));
      expect([...revisions(forward.xml)].sort()).toEqual([...expected].sort());
      expectBothReadings(forward);
      const backward = await compare(paragraph(revised), paragraph(original));
      expect([...revisions(backward.xml)].sort()).toEqual(reversed(expected));
      expectBothReadings(backward);
    });
  }

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.22
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.25
  test('a tab each of two paragraphs keeps is not a move between them', async () => {
    const compared = await compare(
      paragraph(run(text('First one')), run(TAB), run(text('kept words'))) + paragraph(run(text('Second one'), TAB, text('other words'))),
      paragraph(run(text('First two'), TAB, text('kept words'))) + paragraph(run(text('Second two')), run(TAB), run(text('other words'))),
    );
    expect(revisions(compared.xml)).toEqual(['del:one', 'ins:two', 'del:one', 'ins:two']);
    expectBothReadings(compared);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.3.2.25
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  test('a paragraph of tabs divided anew is still the same paragraph after one inserted before it', async () => {
    const compared = await compare(
      paragraph(run(text('First'))) + paragraph(run(TAB, TAB)) + paragraph(run(BREAK)),
      paragraph(run(text('First'))) + paragraph(run(BREAK, BREAK, BREAK)) + paragraph(run(TAB), run(TAB)) + paragraph(run(BREAK)),
    );
    expect(revisions(compared.xml).filter((entry) => entry !== 'ins:')).toEqual(['ins:\n\n\n']);
    expectBothReadings(compared);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
  test('text made bold beside a changed word and a divided tab is a format change, not new text', async () => {
    const compared = await compare(
      paragraph(run(text('Pay one now')), run(TAB), run(text('at the closing.'))),
      paragraph(run(text('Pay two now'), TAB), bold(text('at the closing.'))),
    );
    expect(revisions(compared.xml)).toEqual(['del:one', 'ins:two', 'format:at the closing.']);
    expectBothReadings(compared);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.10.4
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  test('text added before a tab is tracked in a header that holds a page number', async () => {
    const compared = await compare(paragraph(run(TAB), COMPLETE_PAGE_FIELD), paragraph(run(text('Page'), TAB), COMPLETE_PAGE_FIELD), 'header');
    expect(revisions(compared.xml)).toEqual(['ins:Page']);
    expectBothReadings(compared);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  test('a changed field instruction is still tracked when its runs were joined', async () => {
    const changed = [FIELD[0]!, instrText(' REF Clause_2 \\h ', { preserve: true }), ...FIELD.slice(2)];
    const compared = await compare(paragraph(run(text('See ')), ...FIELD), paragraph(run(text('See ')), run(...unwrapped(changed))));
    expect(revisions(compared.xml).length).toBeGreaterThan(0);
    expectBothReadings(compared);
  });
});

describe('white space Word does not show (#1979)', () => {
  /**
   * What each paragraph shows: text, with the XML white space at either end
   * of a text element left out unless it is marked `xml:space="preserve"`, and
   * tabs.
   */
  const shown = (xml: string): string[] => Array.from(parseXml(xml).getElementsByTagNameNS(W_NS, 'p'))
    .map((paragraph) => Array.from(paragraph.getElementsByTagNameNS(W_NS, '*')).map((element) => {
      if (element.localName === 'tab' && (element.parentNode as Element).localName === 'r') return '\t';
      if (element.localName !== 't' && element.localName !== 'delText') return '';
      const value = element.textContent ?? '';
      return element.getAttribute('xml:space') === 'preserve' ? value : value.replace(/^[ \t\r\n]+|[ \t\r\n]+$/gu, '');
    }).join(''));
  const UNSHOWN = '<w:t> Alpha</w:t>';
  const SHOWN = text(' Alpha');
  const shapes = (start: string): Array<[division: string, runs: string]> => [
    ['one run', run(start, TAB, text('x'))],
    ['three runs', run(start) + run(TAB) + run(text('x'))],
  ];

  for (const [unshownDivision, unshown] of shapes(UNSHOWN)) {
    for (const [shownDivision, visibleSpace] of shapes(SHOWN)) {
      // Divided alike, the text elements pair and the one holding the space is
      // replaced; divided otherwise, only the space is.
      const expected = unshownDivision === shownDivision ? ['del: Alpha', 'ins: Alpha'] : ['del: ', 'ins: '];
      // @conformance ECMA-376 edition 5, Part 1 § 17.3.2.25
      // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
      // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
      test(`a space that comes to show is tracked, from ${unshownDivision} to ${shownDivision} and back`, async () => {
        for (const [original, revised] of [[unshown, visibleSpace], [visibleSpace, unshown]] as const) {
          const compared = await compare(paragraph(original), paragraph(revised));
          expect([...revisions(compared.xml)].sort()).toEqual(expected);
          expectBothReadings(compared);
          expect(shown(acceptAllChanges(compared.xml))).toEqual(shown(compared.revised));
          // Where the original never showed its space, Reject All does not show one either.
          expect(shown(rejectAllChanges(compared.xml))).toEqual(shown(compared.original));
        }
      });
    }
  }

  // @conformance ECMA-376 edition 5, Part 1 § 17.3.2.25
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test('a paragraph split in two keeps unshown white space at its ends unshown', async () => {
    const whole = paragraph('<w:r><w:t> The first sentence is here. The second sentence follows it. </w:t></w:r>');
    const split = paragraph(run(text('The first sentence is here.'))) + paragraph(run(text('The second sentence follows it.')));
    for (const [original, revised] of [[whole, split], [split, whole]] as const) {
      const compared = await compare(original, revised);
      expect(shown(acceptAllChanges(compared.xml))).toEqual(shown(compared.revised));
      expect(shown(rejectAllChanges(compared.xml))).toEqual(shown(compared.original));
    }
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  test('a deleted word keeps the white space after it unshown', async () => {
    const original = paragraph(run('<w:t>Pay one </w:t>'), run(TAB, text('now')));
    const revised = paragraph(run(text('Pay'), TAB, text('now')));
    for (const [before, after] of [[original, revised], [revised, original]] as const) {
      const compared = await compare(before, after);
      expect([...revisions(compared.xml)].sort()).toEqual(before === original ? ['del: one '] : ['ins: one ']);
      expectBothReadings(compared);
      expect(shown(acceptAllChanges(compared.xml))).toEqual(shown(compared.revised));
      expect(shown(rejectAllChanges(compared.xml))).toEqual(shown(compared.original));
    }
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.3.2.25
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  test('a change grouped for reading keeps white space that does not show unshown', async () => {
    // As in the checked-in split-run-boundary-change pair: the space before
    // the date and the one after it end runs without xml:space="preserve".
    const original = paragraph(run('<w:t>Made as of t</w:t>'), run('<w:t>he ___ day of ___, 201_</w:t>'),
      run('<w:t> by the parties.</w:t>'));
    const revised = paragraph(run('<w:t>Made as of </w:t>'), run('<w:t>January 15, 2025</w:t>'),
      run('<w:t> by the parties.</w:t>'));
    for (const [before, after] of [[original, revised], [revised, original]] as const) {
      const compared = await compare(before, after);
      expect(shown(acceptAllChanges(compared.xml))).toEqual(shown(compared.revised));
      expect(shown(rejectAllChanges(compared.xml))).toEqual(shown(compared.original));
    }
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.3.2.25
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  test('white space that does not show between two changes stays unshown on both sides', async () => {
    // The space between the words is kept, so it joins the two changes, and
    // each side's copy of it must still not show.
    const original = paragraph(run('<w:t>one</w:t>'), run('<w:t> two</w:t>'));
    const revised = paragraph(run('<w:t>uno</w:t>'), run('<w:t> dos</w:t>'));
    for (const [before, after] of [[original, revised], [revised, original]] as const) {
      const compared = await compare(before, after);
      expect(shown(acceptAllChanges(compared.xml))).toEqual(shown(compared.revised));
      expect(shown(rejectAllChanges(compared.xml))).toEqual(shown(compared.original));
    }
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  test('a formatting change over an earlier one keeps white space that does not show unshown', async () => {
    // A run with a pending formatting change is written as a deleted and an
    // inserted copy, each the runs of the span joined into one.
    const prior = '<w:rPrChange w:id="71" w:author="Earlier" w:date="2024-06-01T00:00:00Z"><w:rPr><w:i/></w:rPr></w:rPrChange>';
    const words = (properties: string): string => paragraph(
      run(`<w:rPr>${properties}${prior}</w:rPr>`, '<w:t>Pay one </w:t>'), run(`<w:rPr>${properties}${prior}</w:rPr>`, text('now.')));
    const [plain, emphasized] = [words('<w:u w:val="single"/>'), words('<w:b/><w:u w:val="single"/>')];
    for (const [before, after] of [[plain, emphasized], [emphasized, plain]] as const) {
      const compared = await compare(before, after);
      expect(shown(acceptAllChanges(compared.xml))).toEqual(shown(compared.revised));
      expect(shown(rejectAllChanges(compared.xml))).toEqual(shown(compared.original));
    }
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
  test('white space that does not show beside text is not a tab or other element', async () => {
    const original = paragraph(run('<w:t>alpha beta </w:t>'), run(TAB));
    const revised = paragraph(bold('<w:t>alpha gamma </w:t>', TAB));
    for (const [before, after] of [[original, revised], [revised, original]] as const) {
      const compared = await compare(before, after);
      // Words are kept and their formatting tracked, as when no white space is unshown.
      expect([...revisions(compared.xml)].sort()).toEqual(['del:beta', 'format:\t', 'format: ', 'format: ', 'format:alpha', 'ins:gamma']
        .map((entry) => before === original ? entry : entry.replace(/^del:/u, 'x:').replace(/^ins:/u, 'del:').replace(/^x:/u, 'ins:')).sort());
      expectBothReadings(compared);
    }
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.3.2.25
  test('white space that does not show, divided differently, is no change', async () => {
    const joined = paragraph(run('<w:t>Alpha </w:t>', TAB, '<w:t> beta</w:t>'));
    const divided = paragraph(run('<w:t>Alpha</w:t>', '<w:t> </w:t>') + run(TAB) + run('<w:t> beta</w:t>'));
    for (const [original, revised] of [[joined, divided], [divided, joined]] as const) {
      expectSameDocument(await compare(original, revised));
    }
  });
});

describe('formatting and run division together (#1979)', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  test('a word whose formatting changes part way is two words, however its runs are divided', async () => {
    // `Comp` is bold and `any` plain in the original, so the word cannot align
    // with the plain `Company`, though its runs are also divided otherwise (#1142).
    const original = paragraph(bold(text('Comp')), run(text('any terms,'), TAB, text('as amended.')));
    const revised = paragraph(run(text('Company terms,')), run(TAB, text('as revised.')));
    /** Each run a tracked change of `kind` holds, `b:` marking a bold one. */
    const changedRuns = (xml: string, kind: 'ins' | 'del'): string[] => Array.from(parseXml(xml).getElementsByTagNameNS(W_NS, kind))
      .flatMap((wrapper) => Array.from(wrapper.getElementsByTagNameNS(W_NS, 'r')))
      .map((element) => `${element.getElementsByTagNameNS(W_NS, 'b').length > 0 ? 'b:' : ''}${visible(element)}`);
    const forward = await compare(original, revised);
    expect({ del: changedRuns(forward.xml, 'del'), ins: changedRuns(forward.xml, 'ins') })
      .toEqual({ del: ['b:Comp', 'any', 'amended'], ins: ['Company', 'revised'] });
    expectBothReadings(forward);
    const backward = await compare(revised, original);
    expect({ del: changedRuns(backward.xml, 'del'), ins: changedRuns(backward.xml, 'ins') })
      .toEqual({ del: ['Company', 'revised'], ins: ['b:Comp', 'any', 'amended'] });
    expectBothReadings(backward);
  });
});

describe('a header edited while the revision adds a section (#1979)', () => {
  const BREAK_PARAGRAPH = paragraph('<w:pPr><w:sectPr/></w:pPr>', run(text('Before the break.')));
  const joined = (word: string): string => paragraph(run(text(`Pay ${word} dollars`), TAB, text('at closing.')));
  const divided = (word: string): string => paragraph(run(text(`Pay ${word}`)), run(text(' dollars')), run(TAB), run(text('at closing.')));

  // The header reference goes on the first section's properties; the new last
  // section inherits it. The slot check then compares the header's stories.
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  test('its runs divided differently are no change, and a changed word beside a tab is tracked, not listed', async () => {
    for (const [original, revised] of [[joined, divided], [divided, joined]] as const) {
      for (const [word, expected] of [['one', []], ['two', ['del:one', 'ins:two']]] as const) {
        const result = await compareDocuments(
          await buildDocxWithDefaultStoryXml(CONTEXT, 'header', original('one')),
          await buildDocxWithDefaultStoryXml(BREAK_PARAGRAPH + CONTEXT, 'header', revised(word)), OPTIONS);
        expect(result.unrepresentedChanges ?? []).toEqual([]);
        expect(revisions(await partOf(result.document, 'word/header1.xml'))).toEqual(expected);
      }
    }
  });
});

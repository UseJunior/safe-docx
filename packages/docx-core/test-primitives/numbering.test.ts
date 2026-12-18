import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';
import { parseXml } from '../src/primitives/xml.js';
import {
  advanceListLabel,
  computeListLabelForParagraph,
  parseNumberingXml,
  renderListLevelText,
  resolveReferenceNumber,
  type NumberingCounters,
} from '../src/primitives/numbering.js';

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const EVIDENCE_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../scripts/oracle/word/evidence');

/** Word for Mac 16.114 list strings and REF results for start-value and silent levels (#1254, #1262, #1263). */
type StartValueEvidence = {
  numberingXml: string;
  fixtures: Record<string, {
    paragraphs: Array<{ text: string; numId: string; ilvl: number; word: { listString: string; fullContext: string; paragraph: string } }>;
  }>;
};


function makeNumberingDoc(innerXml: string): Document {
  return parseXml(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:numbering xmlns:w="${W_NS}">${innerXml}</w:numbering>`
  );
}

describe('numbering primitives', () => {
  test('returns empty model when numbering part is missing', async () => {
    let model!: ReturnType<typeof parseNumberingXml>;


    model = parseNumberingXml(null);

    expect(model.abstractNums.size).toBe(0);
    expect(model.nums.size).toBe(0);
  });

  test('parses abstractNum/num definitions and skips invalid levels', async () => {
    let doc!: Document;
    let model!: ReturnType<typeof parseNumberingXml>;

    {
      doc = makeNumberingDoc(
        `<w:abstractNum w:abstractNumId="10">` +
        `<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl>` +
        `<w:lvl w:ilvl="x"><w:start w:val="1"/></w:lvl>` +
        `</w:abstractNum>` +
        `<w:num w:numId="4">` +
        `<w:abstractNumId w:val="10"/>` +
        `<w:lvlOverride w:ilvl="0"><w:startOverride w:val="3"/></w:lvlOverride>` +
        `</w:num>`
      );
    }

    model = parseNumberingXml(doc);

    expect(model.abstractNums.get('10')?.levels.has(0)).toBe(true);
    expect(model.abstractNums.get('10')?.levels.has(1)).toBe(false);

    expect(model.nums.get('4')?.startOverrideByLevel.get(0)).toBe(3);
  });

  test('computes labels with start overrides and deeper-level resets', async () => {
    let model!: ReturnType<typeof parseNumberingXml>;
    let counters!: NumberingCounters;

    {
      const doc = makeNumberingDoc(
        `<w:abstractNum w:abstractNumId="20">` +
        `<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl>` +
        `<w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="lowerLetter"/><w:lvlText w:val="%1.%2)"/></w:lvl>` +
        `</w:abstractNum>` +
        `<w:num w:numId="9">` +
        `<w:abstractNumId w:val="20"/>` +
        `<w:lvlOverride w:ilvl="0"><w:startOverride w:val="3"/></w:lvlOverride>` +
        `<w:lvlOverride w:ilvl="1"><w:startOverride w:val="2"/></w:lvlOverride>` +
        `</w:num>`
      );
      model = parseNumberingXml(doc);
      counters = new Map();
    }


    expect(computeListLabelForParagraph(model, counters, { numId: '9', ilvl: 0 })).toBe('3.');
    expect(computeListLabelForParagraph(model, counters, { numId: '9', ilvl: 1 })).toBe('3.b)');
    expect(computeListLabelForParagraph(model, counters, { numId: '9', ilvl: 1 })).toBe('3.c)');

    expect(computeListLabelForParagraph(model, counters, { numId: '9', ilvl: 0 })).toBe('4.');
    expect(computeListLabelForParagraph(model, counters, { numId: '9', ilvl: 1 })).toBe('4.b)');
  });

  test('formats bullet/none/roman and unknown formats through lvlText placeholders', async () => {
    let model!: ReturnType<typeof parseNumberingXml>;
    let counters!: NumberingCounters;

    {
      const doc = makeNumberingDoc(
        `<w:abstractNum w:abstractNumId="30">` +
        `<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="%1"/></w:lvl>` +
        `<w:lvl w:ilvl="1"><w:start w:val="1"/><w:numFmt w:val="none"/><w:lvlText w:val="(%2)"/></w:lvl>` +
        `<w:lvl w:ilvl="2"><w:start w:val="4"/><w:numFmt w:val="upperRoman"/><w:lvlText w:val="%3."/></w:lvl>` +
        `<w:lvl w:ilvl="3"><w:start w:val="7"/><w:numFmt w:val="unknownFmt"/><w:lvlText w:val="%4."/></w:lvl>` +
        `</w:abstractNum>` +
        `<w:num w:numId="11"><w:abstractNumId w:val="30"/></w:num>`
      );
      model = parseNumberingXml(doc);
      counters = new Map();
    }


    expect(computeListLabelForParagraph(model, counters, { numId: '11', ilvl: 0 })).toBe('•');
    expect(computeListLabelForParagraph(model, counters, { numId: '11', ilvl: 1 })).toBe('()');
    expect(computeListLabelForParagraph(model, counters, { numId: '11', ilvl: 2 })).toBe('IV.');

    expect(computeListLabelForParagraph(model, counters, { numId: '11', ilvl: 3 })).toBe('7.');
  });

  test('returns empty label when level definition is missing', async () => {
    let model!: ReturnType<typeof parseNumberingXml>;
    let counters!: NumberingCounters;

    {
      const doc = makeNumberingDoc(
        `<w:abstractNum w:abstractNumId="40">` +
        `<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl>` +
        `</w:abstractNum>` +
        `<w:num w:numId="12"><w:abstractNumId w:val="40"/></w:num>`
      );
      model = parseNumberingXml(doc);
      counters = new Map();
    }


    expect(computeListLabelForParagraph(model, counters, { numId: '12', ilvl: 5 })).toBe('');
  });

  test('returns empty label when numId is missing from numbering model', async () => {
    let model!: ReturnType<typeof parseNumberingXml>;
    let counters!: NumberingCounters;

    {
      const doc = makeNumberingDoc(
        `<w:abstractNum w:abstractNumId="50">` +
        `<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl>` +
        `</w:abstractNum>` +
        `<w:num w:numId="15"><w:abstractNumId w:val="50"/></w:num>`
      );
      model = parseNumberingXml(doc);
      counters = new Map();
    }


    expect(computeListLabelForParagraph(model, counters, { numId: 'missing', ilvl: 0 })).toBe('');

    expect(counters.size).toBe(0);
  });

  test('drops invalid placeholder indices and falls back to decimal for missing level definitions', async () => {
    let model!: ReturnType<typeof parseNumberingXml>;
    let counters!: NumberingCounters;

    {
      const doc = makeNumberingDoc(
        `<w:abstractNum w:abstractNumId="51">` +
        `<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%0.%1.%10."/></w:lvl>` +
        `</w:abstractNum>` +
        `<w:num w:numId="16"><w:abstractNumId w:val="51"/></w:num>`
      );
      model = parseNumberingXml(doc);
      counters = new Map();
    }


    expect(computeListLabelForParagraph(model, counters, { numId: '16', ilvl: 0 })).toBe('.1.0.');
  });

  /**
   * Two `w:num` instances over one `w:abstractNum` share one running list.
   * Expected labels are what Word for Mac 16.114 showed for the same
   * numbering part and paragraph sequences (list string per paragraph via
   * AppleScript); the raw evidence is in
   * scripts/oracle/word/evidence/issue-1243-word-16.114.json.
   */
    const lvl = (ilvl: number, fmt: string, text: string, extra = '') =>
    `<w:lvl w:ilvl="${ilvl}"><w:start w:val="1"/><w:numFmt w:val="${fmt}"/>${extra}<w:lvlText w:val="${text}"/></w:lvl>`;
  const override = (numId: number, abs: number, ilvl: number, start: number) =>
    `<w:num w:numId="${numId}"><w:abstractNumId w:val="${abs}"/>` +
    `<w:lvlOverride w:ilvl="${ilvl}"><w:startOverride w:val="${start}"/></w:lvlOverride></w:num>`;
  const plain = (numId: number, abs: number) => `<w:num w:numId="${numId}"><w:abstractNumId w:val="${abs}"/></w:num>`;
  const sharedModel = () =>
    parseNumberingXml(
      makeNumberingDoc(
        `<w:abstractNum w:abstractNumId="0">${lvl(0, 'decimal', '%1.')}${lvl(1, 'lowerLetter', '%1(%2)')}${lvl(2, 'lowerRoman', '%1(%2)(%3)')}</w:abstractNum>` +
          `<w:abstractNum w:abstractNumId="1">${lvl(0, 'decimal', '%1.')}${lvl(1, 'decimal', '%1.%2', '<w:lvlRestart w:val="0"/>')}</w:abstractNum>` +
          plain(1, 0) + plain(2, 0) + override(3, 0, 0, 5) + override(4, 0, 1, 5) + override(6, 0, 0, 1) +
          plain(7, 1) + plain(8, 1) + override(12, 0, 0, 5) + override(21, 1, 1, 5),
      ),
    );
  // [numId, ilvl] per paragraph, and the label Word showed for each.
  const WORD_ORACLE: Array<{ name: string; seq: Array<[number, number]>; word: string[] }> = [
    { name: 'a second instance without an override continues the list', seq: [[1, 0], [1, 0], [2, 0], [1, 0], [2, 0]], word: ['1.', '2.', '3.', '4.', '5.'] },
    {
      name: 'an override restarts the shared list only at its instance\'s first paragraph',
      seq: [[1, 0], [1, 0], [1, 0], [3, 0], [3, 0], [1, 0], [3, 0]],
      word: ['1.', '2.', '3.', '5.', '6.', '7.', '8.'],
    },
    { name: 'an override instance used first, then the plain instances continue it', seq: [[3, 0], [3, 0], [1, 0], [1, 0], [3, 0], [2, 0]], word: ['5.', '6.', '7.', '8.', '9.', '10.'] },
    { name: 'interleaved override and plain instances', seq: [[1, 0], [3, 0], [1, 0], [3, 0], [1, 0]], word: ['1.', '5.', '6.', '7.', '8.'] },
    { name: 'a startOverride of 1 is Word\'s "Restart numbering"', seq: [[1, 0], [1, 0], [1, 0], [6, 0], [6, 0], [1, 0], [6, 0]], word: ['1.', '2.', '3.', '1.', '2.', '3.', '4.'] },
    { name: 'each override instance restarts once', seq: [[3, 0], [3, 0], [12, 0], [12, 0], [3, 0], [1, 0]], word: ['5.', '6.', '5.', '6.', '7.', '8.'] },
    {
      name: 'an override restart may move the count backwards',
      seq: [[1, 0], [1, 0], [1, 0], [1, 0], [1, 0], [1, 0], [3, 0], [1, 0]],
      word: ['1.', '2.', '3.', '4.', '5.', '6.', '5.', '6.'],
    },
    {
      name: 'deeper levels are shared too',
      seq: [[1, 0], [1, 1], [1, 1], [2, 1], [2, 0], [2, 1], [1, 1]],
      word: ['1.', '1(a)', '1(b)', '1(c)', '2.', '2(a)', '2(b)'],
    },
    {
      name: 'a level-1 override applies at the instance\'s first level-1 paragraph',
      seq: [[1, 0], [1, 1], [1, 1], [4, 1], [4, 1], [1, 1], [1, 0], [4, 1], [4, 0]],
      word: ['1.', '1(a)', '1(b)', '1(e)', '1(f)', '1(g)', '2.', '2(a)', '3.'],
    },
    {
      name: 'a level-0 override waits for its instance\'s first level-0 paragraph',
      seq: [[1, 0], [1, 1], [1, 1], [3, 1], [3, 0], [3, 1], [1, 1]],
      word: ['1.', '1(a)', '1(b)', '1(c)', '5.', '5(a)', '5(b)'],
    },
    {
      name: 'a restart caused by an override instance uses that instance\'s start',
      seq: [[1, 0], [1, 1], [4, 0], [4, 1], [4, 1], [1, 1]],
      word: ['1.', '1(a)', '2.', '2(e)', '2(f)', '2(g)'],
    },
    {
      name: 'an override instance used only on level 0 still restarts level 1 at its override',
      seq: [[1, 0], [4, 0], [1, 1], [4, 1], [1, 1]],
      word: ['1.', '2.', '2(e)', '2(e)', '2(f)'],
    },
    {
      name: 'a restart caused by an override instance after its first level-1 paragraph still uses its override',
      seq: [[1, 0], [1, 1], [4, 1], [4, 0], [4, 1], [1, 0], [1, 1]],
      word: ['1.', '1(a)', '1(e)', '2.', '2(e)', '3.', '3(a)'],
    },
    {
      name: 'an instance first used below its overridden level does not restart that level',
      seq: [[1, 0], [1, 1], [4, 2], [1, 1], [4, 1]],
      word: ['1.', '1(a)', '1(a)(i)', '1(b)', '1(e)'],
    },
    {
      name: 'lvlRestart 0 keeps a level counting through an override instance until its first paragraph on that level',
      seq: [[7, 0], [7, 1], [21, 0], [7, 1], [21, 1], [7, 1]],
      word: ['1.', '1.1', '2.', '2.2', '2.5', '2.6'],
    },
    { name: 'lvlRestart 0 levels continue across instances', seq: [[7, 0], [7, 1], [8, 0], [8, 1], [7, 0], [7, 1]], word: ['1.', '1.1', '2.', '2.2', '3.', '3.3'] },
    {
      name: 'a skipped intermediate level shows its start value and counts as used',
      seq: [[1, 0], [1, 2], [1, 1], [1, 1], [1, 0], [1, 2]],
      word: ['1.', '1(a)(i)', '1(b)', '1(c)', '2.', '2(a)(i)'],
    },
    { name: 'a list opening at level 1 shows level 0 at its start value and counts it', seq: [[1, 1], [1, 1], [1, 0], [1, 1]], word: ['1(a)', '1(b)', '2.', '2(a)'] },
  ];

  for (const { name, seq, word } of WORD_ORACLE) {
    // @conformance ECMA-376 edition 5, Part 1 § 17.9.26
    test(`shared abstractNum list (Word oracle): ${name}`, async () => {
      let model!: ReturnType<typeof parseNumberingXml>;
      let labels!: string[];
      model = sharedModel();
      {
        const counters: NumberingCounters = new Map();
        labels = seq.map(([numId, ilvl]) => computeListLabelForParagraph(model, counters, { numId: String(numId), ilvl }));
      }
      expect(labels).toEqual(word);
    });
  }

  test('an ancestor level no paragraph has used shows its start value in snapshots and labels', async () => {
    let model!: ReturnType<typeof parseNumberingXml>;
    let labels!: string[];
    let snapshot!: ReturnType<typeof advanceListLabel>;
    model = parseNumberingXml(
      makeNumberingDoc(
        '<w:abstractNum w:abstractNumId="0">' +
          '<w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl>' +
          '<w:lvl w:ilvl="1"><w:start w:val="5"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1.%2"/></w:lvl>' +
          '<w:lvl w:ilvl="2"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1.%2.%3"/></w:lvl>' +
          '</w:abstractNum>' +
          plain(1, 0),
      ),
    );
    {
      const counters: NumberingCounters = new Map();
      labels = [computeListLabelForParagraph(model, counters, { numId: '1', ilvl: 0 })];
      snapshot = advanceListLabel(model, counters, { numId: '1', ilvl: 2 });
      labels.push(snapshot!.label, computeListLabelForParagraph(model, counters, { numId: '1', ilvl: 1 }));
    }
    expect(snapshot!.levelValues).toEqual([1, 5, 1]);
    expect(snapshot!.levelsAtStartValue).toEqual([1]);
    expect(labels).toEqual(['1.', '1.5.1', '1.6']);
  });

  /**
   * Word's list strings and REF \w / \n results for every probe in
   * scripts/oracle/word/evidence/issue-1254-word-16.114.json: ancestors shown
   * at a start value, silent levels (a level text naming a deeper level), and
   * their combinations. A reference Word shows as "0" must be refused.
   */
    const startValueEvidence = JSON.parse(readFileSync(path.join(EVIDENCE_DIR, 'issue-1254-word-16.114.json'), 'utf8')) as StartValueEvidence;
  for (const [name, fixture] of Object.entries(startValueEvidence.fixtures)) {
    // @conformance ECMA-376 edition 5, Part 1 § 17.9.11
    // @conformance ECMA-376 edition 5, Part 1 § 17.16.5.51
    test(`start-value and silent levels (Word oracle): ${name}`, async () => {
      let model!: ReturnType<typeof parseNumberingXml>;
      let measured!: Array<{ listString: string; fullContext: string; paragraph: string }>;
      model = parseNumberingXml(parseXml(startValueEvidence.numberingXml));
      {
        const counters: NumberingCounters = new Map();
        const refText = (result: ReturnType<typeof resolveReferenceNumber>) => ('text' in result ? result.text : '0');
        measured = fixture.paragraphs.map(({ numId, ilvl }) => {
          const snapshot = advanceListLabel(model, counters, { numId, ilvl })!;
          return {
            listString: snapshot.label,
            fullContext: refText(resolveReferenceNumber(model, snapshot, 'fullContext')),
            paragraph: refText(resolveReferenceNumber(model, snapshot, 'paragraph')),
          };
        });
      }
      expect(measured).toEqual(fixture.paragraphs.map((p) => p.word));
    });
  }

  test('a level whose text names a deeper level gets no label while its counters advance (Word: issue-1236 deep0/deep1)', async () => {
    let model!: ReturnType<typeof parseNumberingXml>;
    let labels!: string[];
    let deeper!: ReturnType<typeof resolveReferenceNumber>[];
    {
      const deep = (JSON.parse(readFileSync(path.join(EVIDENCE_DIR, 'issue-1236-word-16.114.json'), 'utf8')) as {
        deeperLevelPlaceholders: { numbering: { levels: Array<{ ilvl: number; numFmt: string; lvlText: string }> } };
      }).deeperLevelPlaceholders.numbering.levels;
      model = parseNumberingXml(
        makeNumberingDoc(`<w:abstractNum w:abstractNumId="0">${deep.map((l) => lvl(l.ilvl, l.numFmt, l.lvlText)).join('')}</w:abstractNum>${plain(1, 0)}`),
      );
    }
    {
      const counters: NumberingCounters = new Map();
      const snapshots = [0, 1, 2, 0, 1].map((ilvl) => advanceListLabel(model, counters, { numId: '1', ilvl })!);
      labels = snapshots.map((s) => s.label);
      deeper = [snapshots[0]!, snapshots[1]!].flatMap((s) => [resolveReferenceNumber(model, s, 'fullContext'), resolveReferenceNumber(model, s, 'paragraph')]);
      expect(snapshots.map((s) => s.levelValues)).toEqual([[1], [1, 1], [1, 1, 1], [2], [2, 1]]);
    }
    expect(labels).toEqual(['', '', '(a)', '', '']);
    expect(deeper).toEqual(Array(4).fill({ refused: 'deeperLevel' }));
  });

  test('a label snapshot carries every ancestor level value for full-context rendering', async () => {
    let model!: ReturnType<typeof parseNumberingXml>;
    let snapshot!: ReturnType<typeof advanceListLabel>;
    {
      model = parseNumberingXml(
        makeNumberingDoc(
          `<w:abstractNum w:abstractNumId="0">${lvl(0, 'upperRoman', 'ARTICLE %1')}${lvl(1, 'decimalZero', 'Section %1.%2', '<w:isLgl/>')}${lvl(2, 'lowerLetter', '(%3)')}</w:abstractNum>` +
            plain(1, 0) + plain(2, 0),
        ),
      );
    }
    {
      const counters: NumberingCounters = new Map();
      for (const ilvl of [0, 0, 1, 1, 2]) advanceListLabel(model, counters, { numId: '1', ilvl });
      snapshot = advanceListLabel(model, counters, { numId: '2', ilvl: 2 });
    }
    expect(snapshot).toEqual({ numId: '2', abstractNumId: '0', ilvl: 2, label: '(b)', levelValues: [2, 2, 2] });
    expect(renderListLevelText(model, '2', 0, snapshot!.levelValues)).toBe('ARTICLE II');
    expect(renderListLevelText(model, '2', 1, snapshot!.levelValues)).toBe('Section 2.02');
    expect(renderListLevelText(model, '2', 5, snapshot!.levelValues)).toBe('');
    expect(advanceListLabel(model, new Map(), { numId: '99', ilvl: 0 })).toBeNull();
  });
});

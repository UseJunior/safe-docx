import { describe, expect, test } from 'vitest';
import { acceptChanges } from '../src/primitives/accept_changes.js';
import { getParagraphText } from '../src/primitives/text.js';
import { parseXml, serializeXml } from '../src/primitives/xml.js';

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

function wrapBodyXml(bodyXml: string): string {
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<w:document xmlns:w="${W_NS}">`,
    `<w:body>${bodyXml}</w:body>`,
    '</w:document>',
  ].join('');
}

function runAcceptChanges(bodyXml: string): { xml: string; summary: ReturnType<typeof acceptChanges> } {
  const doc = parseXml(wrapBodyXml(bodyXml));
  const summary = acceptChanges(doc);
  const xml = serializeXml(doc);
  return { xml, summary };
}

describe('Traceability: Accept Tracked Changes', () => {
  test(
    'accept insertions by unwrapping w:ins wrappers',
    async () => {
      const input = '<w:p><w:ins><w:r><w:t>Inserted text</w:t></w:r></w:ins></w:p>';

      let result: { xml: string; summary: ReturnType<typeof acceptChanges> };


      result = runAcceptChanges(input);

      expect(result.summary.insertionsAccepted).toBe(1);

      expect(result.xml.includes('<w:ins')).toBe(false);

      expect(result.xml.includes('Inserted text')).toBe(true);
    },
  );

  test(
    'accept deletions by removing w:del elements and content',
    async () => {
      const input = [
        '<w:p>',
        '<w:r><w:t>Keep</w:t></w:r>',
        '<w:del><w:r><w:delText>Drop me</w:delText></w:r></w:del>',
        '</w:p>',
      ].join('');

      let result: { xml: string; summary: ReturnType<typeof acceptChanges> };


      result = runAcceptChanges(input);

      expect(result.summary.deletionsAccepted).toBe(1);

      expect(result.xml.includes('<w:del')).toBe(false);

      expect(result.xml.includes('Drop me')).toBe(false);

      expect(result.xml.includes('Keep')).toBe(true);
    },
  );

  test(
    'accept property changes by removing change records',
    async () => {
      const input = [
        '<w:p>',
        '<w:r>',
        '<w:rPr><w:rPrChange w:id="1" w:author="test"/></w:rPr>',
        '<w:t>Stable text</w:t>',
        '</w:r>',
        '</w:p>',
      ].join('');

      let result: { xml: string; summary: ReturnType<typeof acceptChanges> };


      result = runAcceptChanges(input);

      expect(result.summary.propertyChangesResolved).toBe(1);

      expect(result.xml.includes('rPrChange')).toBe(false);

      expect(result.xml.includes('Stable text')).toBe(true);
    },
  );

  test(
    'accept moves by keeping destination and removing source',
    async () => {
      const input = [
        '<w:p>',
        '<w:moveFrom w:id="11"><w:r><w:t>Old location</w:t></w:r></w:moveFrom>',
        '<w:moveTo w:id="11"><w:r><w:t>New location</w:t></w:r></w:moveTo>',
        '</w:p>',
      ].join('');

      let result: { xml: string; summary: ReturnType<typeof acceptChanges> };


      result = runAcceptChanges(input);

      expect(result.summary.movesResolved).toBe(2);

      expect(result.xml.includes('<w:moveFrom')).toBe(false);

      expect(result.xml.includes('<w:moveTo')).toBe(false);

      expect(result.xml.includes('Old location')).toBe(false);

      expect(result.xml.includes('New location')).toBe(true);
    },
  );

  test(
    'bottom-up processing resolves nested revisions',
    async () => {
      const input = [
        '<w:p>',
        '<w:ins>',
        '<w:r><w:t>Start </w:t></w:r>',
        '<w:del><w:r><w:delText>remove-me</w:delText></w:r></w:del>',
        '<w:r><w:t>end</w:t></w:r>',
        '</w:ins>',
        '</w:p>',
      ].join('');

      let result: { xml: string; summary: ReturnType<typeof acceptChanges> };


      result = runAcceptChanges(input);

      expect(result.xml.includes('<w:ins')).toBe(false);

      expect(result.xml.includes('<w:del')).toBe(false);

      expect(result.xml.includes('remove-me')).toBe(false);

      expect(result.xml.includes('Start ')).toBe(true);

      expect(result.xml.includes('end')).toBe(true);
    },
  );

  test(
    'orphaned moves handled with safe fallback',
    async () => {
      const input = [
        '<w:p>',
        '<w:moveFromRangeStart w:id="91"/>',
        '<w:moveFrom w:id="91"><w:r><w:t>Orphan source</w:t></w:r></w:moveFrom>',
        '<w:r><w:t>Still here</w:t></w:r>',
        '<w:moveFromRangeEnd w:id="91"/>',
        '</w:p>',
      ].join('');

      let result: { xml: string; summary: ReturnType<typeof acceptChanges> };


      result = runAcceptChanges(input);

      expect(result.summary.movesResolved).toBe(1);

      expect(result.xml.includes('moveFromRangeStart')).toBe(false);

      expect(result.xml.includes('moveFromRangeEnd')).toBe(false);

      expect(result.xml.includes('Orphan source')).toBe(false);

      expect(result.xml.includes('Still here')).toBe(true);
    },
  );

  // The run on each side of a revision is ordinary text, so accepting the revision must keep it.
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.22
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.25
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
  test.each([
    {
      revision: 'an insertion',
      revised: [
        '<w:ins w:id="1" w:author="Author"><w:r><w:t xml:space="preserve">new </w:t></w:r></w:ins>',
      ],
      text: ['before new after'],
    },
    {
      revision: 'a deletion',
      revised: [
        '<w:del w:id="1" w:author="Author"><w:r><w:delText xml:space="preserve">old </w:delText></w:r></w:del>',
      ],
      text: ['before after'],
    },
    {
      revision: 'a property change',
      revised: [
        '<w:r><w:rPr><w:b/><w:rPrChange w:id="1" w:author="Author"><w:rPr/></w:rPrChange></w:rPr><w:t xml:space="preserve">bold </w:t></w:r>',
      ],
      text: ['before bold after'],
    },
    {
      revision: 'a paired move (source paragraph, then destination)',
      // The ordinary runs are inside the ranges, so each one touches the move wrapper.
      ranges: [
        ['<w:moveFromRangeStart w:id="1" w:author="Author" w:date="2024-01-01T00:00:00Z" w:name="move1"/>', '<w:moveFromRangeEnd w:id="1"/>'],
        ['<w:moveToRangeStart w:id="3" w:author="Author" w:date="2024-01-01T00:00:00Z" w:name="move1"/>', '<w:moveToRangeEnd w:id="3"/>'],
      ],
      revised: [
        '<w:moveFrom w:id="2" w:author="Author"><w:r><w:t xml:space="preserve">moved </w:t></w:r></w:moveFrom>',
        '<w:moveTo w:id="4" w:author="Author"><w:r><w:t xml:space="preserve">moved </w:t></w:r></w:moveTo>',
      ],
      text: ['before after', 'before moved after'],
    },
  ])('accepting $revision keeps the runs before and after it', ({ revised, ranges, text }) => {
    const body = revised
      .map((xml, i) => {
        const [start, end] = ranges?.[i] ?? ['', ''];
        return `<w:p>${start}<w:r><w:t xml:space="preserve">before </w:t></w:r>${xml}<w:r><w:t>after</w:t></w:r>${end}</w:p>`;
      })
      .join('');
    const doc = parseXml(wrapBodyXml(body));

    acceptChanges(doc);

    expect(Array.from(doc.getElementsByTagNameNS(W_NS, 'p')).map(getParagraphText)).toEqual(text);
    const names = Array.from(doc.getElementsByTagNameNS(W_NS, '*')).map((el) => el.localName!);
    // `move` also covers the four range markers of a paired move.
    expect(names.filter((name) => name.startsWith('move') || ['ins', 'del', 'delText', 'rPrChange'].includes(name))).toEqual([]);
  });
});

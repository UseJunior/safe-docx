/**
 * Style-definition differences no revision record can carry are listed in
 * `unrepresentedChanges` (#1593): a style defined in one document only, and a
 * changed `w:basedOn`, `w:next` or table-style property. Paragraph and run
 * properties inside a style are tracked with `w:pPrChange` / `w:rPrChange`
 * instead (#1578) and are not listed. Document defaults are listed: Word
 * ignores a record in them, and LibreOffice crashes on one (#2035).
 */

import { describe, expect, test } from 'vitest';
import JSZip from 'jszip';
import { buildDocxFromBodyXml } from '../testing/ooxml-fixtures.js';
import { compareDocuments } from '../index.js';
import { formatUnrepresentedChangeWarnings } from '../unrepresented-change-warnings.js';
import type { UnrepresentedChange } from '../compare-types.js';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

const style = (type: string, id: string, inner: string) =>
  `<w:style w:type="${type}" w:styleId="${id}"><w:name w:val="${id}"/>${inner}</w:style>`;

/** A one-paragraph package whose styles part holds `styles`; `word` varies the body text. */
async function build(styles: string, word: string): Promise<Buffer> {
  const zip = await JSZip.loadAsync(await buildDocxFromBodyXml(
    `<w:p><w:pPr><w:pStyle w:val="Quote"/></w:pPr><w:r><w:t>The fee is ${word}.</w:t></w:r></w:p>`,
  ));
  zip.file('word/_rels/document.xml.rels', (await zip.file('word/_rels/document.xml.rels')!.async('string')).replace(
    '</Relationships>',
    '<Relationship Id="rIdSt" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>',
  ));
  zip.file('[Content_Types].xml', (await zip.file('[Content_Types].xml')!.async('string')).replace(
    '</Types>',
    '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>',
  ));
  zip.file('word/styles.xml', `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="${W}">`
    + style('paragraph', 'Normal', '<w:pPr><w:jc w:val="left"/></w:pPr>')
    + styles + '</w:styles>');
  return zip.generateAsync({ type: 'nodebuffer' });
}

const ORIGINAL_STYLES = style('paragraph', 'Quote', '<w:basedOn w:val="Normal"/><w:next w:val="Normal"/>')
  + style('paragraph', 'OldHeading', '<w:pPr><w:keepNext/></w:pPr>')
  + style('table', 'Grid', '<w:tblPr><w:tblBorders><w:top w:val="single" w:sz="4"/></w:tblBorders></w:tblPr>')
  + style('character', 'Emphasis', '<w:rPr><w:i/></w:rPr>');
const REVISED_STYLES = style('paragraph', 'Quote', '<w:basedOn w:val="Body"/><w:next w:val="Normal"/>')
  + style('paragraph', 'Body', '<w:basedOn w:val="Normal"/>')
  + style('table', 'Grid', '<w:tblPr><w:tblBorders><w:top w:val="double" w:sz="4"/></w:tblBorders></w:tblPr>')
  + style('character', 'Emphasis', '<w:rPr><w:b/></w:rPr>');

const styleEntries = (changes: readonly UnrepresentedChange[] | undefined) =>
  (changes ?? []).filter((change) => change.scope === 'style');

describe('style definitions the redline does not track', { timeout: 60000 }, () => {
  test('one-sided styles and changed basedOn and table properties are listed', async () => {
    const result = await compareDocuments(await build(ORIGINAL_STYLES, 'due'), await build(REVISED_STYLES, 'payable'), {
      author: 'Comparator',
      date: null,
    });
    const entries = styleEntries(result.unrepresentedChanges)
      .map(({ kind, sectionIndex, style: detail }) => ({ kind, sectionIndex, ...detail }))
      .sort((a, b) => a.styleId!.localeCompare(b.styleId!));
    expect(entries).toEqual([
      { kind: 'added', sectionIndex: 0, partPath: 'word/styles.xml', type: 'paragraph', styleId: 'Body', elements: ['w:style'] },
      { kind: 'changed', sectionIndex: 0, partPath: 'word/styles.xml', type: 'table', styleId: 'Grid', elements: ['w:tblPr'] },
      { kind: 'removed', sectionIndex: 0, partPath: 'word/styles.xml', type: 'paragraph', styleId: 'OldHeading', elements: ['w:style'] },
      { kind: 'changed', sectionIndex: 0, partPath: 'word/styles.xml', type: 'paragraph', styleId: 'Quote', elements: ['w:basedOn'] },
    ]);
  });

  test('a style whose run properties changed is tracked, not listed', async () => {
    const result = await compareDocuments(await build(ORIGINAL_STYLES, 'due'), await build(REVISED_STYLES, 'payable'), {
      author: 'Comparator',
      date: null,
    });
    expect(styleEntries(result.unrepresentedChanges).map((change) => change.style?.styleId)).not.toContain('Emphasis');
    const styles = await (await JSZip.loadAsync(result.document)).file('word/styles.xml')!.async('string');
    expect(styles).toContain('w:rPrChange');
  });

  test('identical style definitions list nothing', async () => {
    const result = await compareDocuments(await build(ORIGINAL_STYLES, 'due'), await build(ORIGINAL_STYLES, 'payable'), {
      author: 'Comparator',
      date: null,
    });
    expect(styleEntries(result.unrepresentedChanges)).toEqual([]);
  });

  describe('document defaults (#2035)', () => {
    const defaults = (rPr: string | undefined, pPr?: string) => '<w:docDefaults>'
      + (rPr === undefined ? '' : `<w:rPrDefault><w:rPr>${rPr}</w:rPr></w:rPrDefault>`)
      + (pPr === undefined ? '' : `<w:pPrDefault><w:pPr>${pPr}</w:pPr></w:pPrDefault>`) + '</w:docDefaults>';
    const record = '<w:rPrChange w:id="7" w:author="Prior"><w:rPr><w:sz w:val="18"/></w:rPr></w:rPrChange>';
    const compare = async (original: string, revised: string) => {
      const result = await compareDocuments(await build(original, 'due'), await build(revised, 'payable'), { author: 'Comparator', date: null });
      const styles = await (await JSZip.loadAsync(result.document)).file('word/styles.xml')!.async('string');
      return { entries: styleEntries(result.unrepresentedChanges), styles, stats: result.stats };
    };

    // @conformance ECMA-376 edition 5, Part 1 § 17.7.5.1
    test('changed defaults are listed as one entry and get no change record', async () => {
      const revised = defaults('<w:sz w:val="24"/>', '<w:spacing w:after="0"/>');
      const { entries, styles, stats } = await compare(defaults('<w:sz w:val="20"/>', '<w:spacing w:after="160"/>'), revised);
      expect(entries).toEqual([{
        scope: 'style', kind: 'changed', sectionIndex: 0,
        style: { partPath: 'word/styles.xml', type: 'documentDefaults', styleId: '', elements: ['w:rPrDefault', 'w:pPrDefault'] },
      }]);
      expect(styles).toContain(revised);
      expect(styles).not.toContain('PrChange');
      expect(stats.styleDefinitionChanges).toBe(0);
      expect(formatUnrepresentedChangeWarnings(entries)).toEqual([
        'Unrepresented change: changed document default formatting (w:rPrDefault, w:pPrDefault) in word/styles.xml has no '
        + 'tracked-change markup in the redline; the redline carries the revised styles for it, which Reject All keeps. '
        + 'Review that part manually.',
      ]);
    });

    test('defaults that only one document has are listed, empty ones are not', async () => {
      const size = defaults('<w:sz w:val="20"/>');
      expect((await compare(size, '')).entries.map((entry) => entry.style?.elements)).toEqual([['w:rPrDefault']]);
      expect((await compare('', size)).entries.map((entry) => entry.style?.elements)).toEqual([['w:rPrDefault']]);
      expect((await compare(defaults('', ''), '')).entries).toEqual([]);
      expect((await compare(size, size)).entries).toEqual([]);
    });

    test('a record only the original carries is listed, and the revised document\'s own record stays', async () => {
      const plain = defaults('<w:sz w:val="20"/>');
      const recorded = defaults(`<w:sz w:val="20"/>${record}`);
      const dropped = await compare(recorded, plain);
      expect(dropped.entries.map((entry) => entry.style?.elements)).toEqual([['w:rPrDefault']]);
      expect(dropped.styles).not.toContain('PrChange');
      const both = await compare(recorded, recorded);
      expect(both.entries).toEqual([]);
      expect(both.styles).toContain(record);
      // Word shows the revised size after Reject All, whatever the record holds.
      const same = await compare(defaults('<w:sz w:val="18"/>'), recorded);
      expect(same.entries.map((entry) => entry.style?.elements)).toEqual([['w:rPrDefault']]);
    });
  });

  test('the warning names the style and part, not a section', () => {
    const [warning] = formatUnrepresentedChangeWarnings([{
      scope: 'style',
      kind: 'changed',
      sectionIndex: 0,
      style: { partPath: 'word/styles.xml', type: 'paragraph', styleId: 'Quote', elements: ['w:basedOn'] },
    }]);
    expect(warning).toBe('Unrepresented change: changed paragraph style Quote (w:basedOn) in word/styles.xml has no '
      + 'tracked-change markup in the redline; the redline carries the revised styles for it, which Reject All keeps. '
      + 'Review that part manually.');
  });
});

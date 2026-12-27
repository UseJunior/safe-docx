import { describe, expect, test } from 'vitest';
import JSZip from 'jszip';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DocxArchive, DocxDocument, parseXml } from '@usejunior/docx-core';
import { compareDocumentsAtomizer } from './pipeline.js';
import { revisionStoryPartPaths } from './revisionMarkup.js';
import { duplicateRevisionIds, revisionIdOccurrences, type RevisionIdOccurrence } from '../testing/revisionIdUniqueness.js';
import { listNumberingDefinitionChanges } from './numberingDefinitionRevisions.js';
import { formatUnrepresentedChangeWarnings } from '../unrepresented-change-warnings.js';


const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const schemaScript = fileURLToPath(new URL('../../../../scripts/check_emitted_document_schema.mjs', import.meta.url));
const fixture = fileURLToPath(new URL('../testing/fixtures/simple-price-change/original.docx', import.meta.url));
const NUMBERING = 'word/numbering.xml';
const OPTIONS = { moveDetection: { detectMoves: false } } as const;

async function assertSchema(buffer: Buffer): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), 'sdx-numbering-defs-'));
  try {
    const path = join(directory, 'compared.docx');
    await writeFile(path, buffer);
    const check = spawnSync(process.execPath, [schemaScript, path], { encoding: 'utf8' });
    expect(check.status, check.stdout + check.stderr).toBe(0);
    // The script reads only word/document.xml from a package; the numbering
    // part, which this change edits, is validated as its own instance.
    const numberingPath = join(directory, 'numbering.xml');
    await writeFile(numberingPath, await numberingOf(buffer));
    const numberingCheck = spawnSync(process.execPath, [schemaScript, numberingPath], { encoding: 'utf8' });
    expect(numberingCheck.status, numberingCheck.stdout + numberingCheck.stderr).toBe(0);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function numberingOf(docx: Buffer): Promise<string> {
  return (await JSZip.loadAsync(docx)).file(NUMBERING)!.async('string');
}

/**
 * The `simple-price-change` fixture (a Word-saved package with nine single-level
 * lists) with its first paragraph numbered by `numId` and its numbering part
 * rewritten by `edit`.
 */
async function build(
  edit: (numbering: string) => string = (xml) => xml,
  numId = '9',
  editStyles: (styles: string) => string = (xml) => xml,
): Promise<Buffer> {
  const zip = await JSZip.loadAsync(await readFile(fixture));
  zip.file('word/styles.xml', editStyles(await zip.file('word/styles.xml')!.async('string')));
  const document = await zip.file('word/document.xml')!.async('string');
  zip.file('word/document.xml', document.replace('<w:body><w:p>',
    `<w:body><w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="${numId}"/></w:numPr></w:pPr>`));
  zip.file(NUMBERING, edit(await zip.file(NUMBERING)!.async('string')));
  return zip.generateAsync({ type: 'nodebuffer' });
}

/** The issue's revision: every `%1.` label becomes `(%1)` and every 360-twip hanging indent moves to 2880/720. */
const REVISE = (xml: string): string => xml
  .replaceAll('<w:lvlText w:val="%1."/>', '<w:lvlText w:val="(%1)"/>')
  .replace(/<w:ind w:left="\d+" w:hanging="360"\/>/gu, '<w:ind w:left="2880" w:hanging="720"/>');

/** Gives abstractNum 0's level a change record of the document's own. */
const PRIOR = (xml: string): string => xml.replace(
  '<w:ind w:left="1800" w:hanging="360"/></w:pPr>',
  '<w:ind w:left="1800" w:hanging="360"/><w:pPrChange w:id="1" w:author="ListAuthor"><w:pPr><w:ind w:left="720" w:hanging="360"/></w:pPr></w:pPrChange></w:pPr>');

function children(element: Element | null | undefined): Element[] {
  return element ? Array.from(element.childNodes).filter((n): n is Element => n.nodeType === 1) : [];
}

function wChild(element: Element | null | undefined, name: string): Element | undefined {
  return children(element).find((c) => c.namespaceURI === W && c.localName === name);
}

/** Order-insensitive form of a property container. */
function props(container: Element | undefined): string {
  const visit = (node: Element): string => {
    const attrs = Array.from(node.attributes).filter((a) => !a.name.startsWith('xmlns'))
      .map((a) => `${a.localName}=${a.value}`).sort().join(',');
    return `${node.localName}[${attrs}](${children(node).map(visit).sort().join('')})`;
  };
  return children(container).map(visit).sort().join('');
}

/** Each level's paragraph and number-text run properties, keyed by its definition and level. */
function levelProperties(xml: string): Record<string, string> {
  const root = parseXml(xml).documentElement;
  const out: Record<string, string> = {};
  for (const level of Array.from(root.getElementsByTagNameNS(W, 'lvl'))) {
    const holder = level.parentNode as Element;
    const key = holder.localName === 'abstractNum'
      ? `abstract ${holder.getAttributeNS(W, 'abstractNumId')}`
      : `num ${(holder.parentNode as Element).getAttributeNS(W, 'numId')}`;
    out[`${key} level ${level.getAttributeNS(W, 'ilvl')} pPr`] = props(wChild(level, 'pPr'));
    out[`${key} level ${level.getAttributeNS(W, 'ilvl')} rPr`] = props(wChild(level, 'rPr'));
  }
  return out;
}

function recordCount(xml: string): number {
  const doc = parseXml(xml);
  return doc.getElementsByTagNameNS(W, 'pPrChange').length + doc.getElementsByTagNameNS(W, 'rPrChange').length;
}

async function project(docx: Buffer, mode: 'accept' | 'reject'): Promise<string> {
  const doc = await DocxDocument.load(docx);
  if (mode === 'accept') await doc.acceptChanges();
  else await doc.rejectChanges();
  return numberingOf((await doc.toBuffer({ cleanBookmarks: false })).buffer);
}

function level0(xml: string, abstractNumId: string): Element {
  const abstract = Array.from(parseXml(xml).documentElement.getElementsByTagNameNS(W, 'abstractNum'))
    .find((a) => a.getAttributeNS(W, 'abstractNumId') === abstractNumId)!;
  return wChild(abstract, 'lvl')!;
}

describe('list definitions that differ between the two documents (#1644)', { timeout: 60000 }, () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
  test(
    'lists a changed level indent and level text, and writes no change record',
    async () => {
      const original = await build();
      const revised = await build(REVISE);
      const result = await compareDocumentsAtomizer(original, revised, OPTIONS);
      const numbering = await numberingOf(result.document);

      // Word ignores a record here and LibreOffice crashes on one (#2035).
      expect(recordCount(numbering)).toBe(0);
      expect(result.stats.numberingLevelChanges).toBe(0);
      expect(props(wChild(level0(numbering, '0'), 'pPr'))).toContain('ind[hanging=720,left=2880]');
      // The redline carries the revised level.
      expect(wChild(level0(numbering, '0'), 'lvlText')!.getAttributeNS(W, 'val')).toBe('(%1)');

      const listed = (result.unrepresentedChanges ?? []).filter((change) => change.scope === 'numbering');
      const forList = listed.find((change) => change.numbering?.abstractNumId === '0');
      expect(forList).toEqual({
        scope: 'numbering',
        kind: 'changed',
        sectionIndex: 0,
        numbering: { partPath: NUMBERING, definition: 'abstractNum', abstractNumId: '0', ilvl: '0', elements: ['w:lvlText', 'w:pPr'] },
      });
      // Every level is listed: a `%1.` level for its text and indent, a bullet for its indent.
      const levels = Array.from(parseXml(await numberingOf(original)).getElementsByTagNameNS(W, 'lvl'));
      expect(listed.map((change) => change.numbering?.elements.join()).sort()).toEqual(levels
        .map((level) => wChild(level, 'lvlText')!.getAttributeNS(W, 'val') === '%1.' ? 'w:lvlText,w:pPr' : 'w:pPr').sort());
      expect(formatUnrepresentedChangeWarnings([forList!])[0]).toContain('abstract list definition 0, level 0 (w:lvlText, w:pPr) in word/numbering.xml');

      await assertSchema(result.document);
    },
    // Two comparisons plus two xmllint schema runs.
    60000,
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.9.22
  test(
    'accept and reject both keep the revised level properties, as Word does',
    async () => {
      const revised = await build(REVISE);
      const result = await compareDocumentsAtomizer(await build(), revised, OPTIONS);
      const revisedLevels = levelProperties(await numberingOf(revised));
      expect(levelProperties(await project(result.document, 'reject'))).toEqual(revisedLevels);
      expect(levelProperties(await project(result.document, 'accept'))).toEqual(revisedLevels);
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.9.6
  test(
    'leaves the numbering part untouched and lists nothing when the definitions match',
    async () => {
      const original = await build();
      const revised = await build();
      const result = await compareDocumentsAtomizer(original, revised, OPTIONS);
      expect(await numberingOf(result.document)).toBe(await numberingOf(revised));
      expect((result.unrepresentedChanges ?? []).filter((change) => change.scope === 'numbering')).toEqual([]);
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
  test(
    'lists number-text run properties and every difference of a level override',
    async () => {
      const addOverride = (start: string, indent: string, bold: boolean) => (xml: string) => xml.replace(
        '<w:num w:numId="9"><w:abstractNumId w:val="0"/></w:num>',
        `<w:num w:numId="9"><w:abstractNumId w:val="0"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="${start}"/>` +
        `<w:lvl w:ilvl="0"><w:start w:val="${start}"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/>` +
        `<w:pPr><w:ind w:left="${indent}" w:hanging="360"/></w:pPr>${bold ? '<w:rPr><w:b/></w:rPr>' : ''}</w:lvl></w:lvlOverride></w:num>`);
      const withRunProperties = (xml: string) => xml.replace(
        '<w:ind w:left="1440" w:hanging="360"/></w:pPr>',
        '<w:ind w:left="1440" w:hanging="360"/></w:pPr><w:rPr><w:b/></w:rPr>');
      const original = await build(addOverride('2', '720', false));
      const revised = await build((xml) => withRunProperties(addOverride('5', '1080', true)(xml)));
      const result = await compareDocumentsAtomizer(original, revised, OPTIONS);
      const numbering = await numberingOf(result.document);

      expect(numbering).toBe(await numberingOf(revised));
      const listed = (result.unrepresentedChanges ?? []).filter((change) => change.scope === 'numbering');
      // abstractNum 1 gained number-text run properties.
      expect(listed.map((change) => change.numbering)).toEqual([
        { partPath: NUMBERING, definition: 'abstractNum', abstractNumId: '1', ilvl: '0', elements: ['w:rPr'] },
        { partPath: NUMBERING, definition: 'num', numId: '9', ilvl: '0', elements: ['w:startOverride', 'w:start', 'w:pPr', 'w:rPr'] },
      ]);
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.9.6
  test(
    'pairs a renumbered definition by its nsid and lists its level change',
    async () => {
      const original = await build();
      // Word renumbered the definition (0 -> 99) but kept its list identity.
      const revised = await build((xml) => REVISE(xml)
        .replace('<w:abstractNum w:abstractNumId="0">', '<w:abstractNum w:abstractNumId="99">')
        .replace('<w:num w:numId="9"><w:abstractNumId w:val="0"/></w:num>', '<w:num w:numId="9"><w:abstractNumId w:val="99"/></w:num>'));
      const result = await compareDocumentsAtomizer(original, revised, OPTIONS);
      const listed = (result.unrepresentedChanges ?? []).filter((change) => change.scope === 'numbering');
      expect(listed.find((change) => change.numbering?.numId === '9')).toBeUndefined();
      expect(listed.find((change) => change.numbering?.abstractNumId === '99')?.numbering?.elements).toEqual(['w:lvlText', 'w:pPr']);
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.9.6
  test(
    'does not pair a definition whose nsid changed: its instance is listed as rebound',
    async () => {
      const original = await build();
      const revised = await build((xml) => REVISE(xml).replace('<w:nsid w:val="FFFFFF7C"/>', '<w:nsid w:val="0A1B2C3D"/>'));
      const result = await compareDocumentsAtomizer(original, revised, OPTIONS);
      const listed = (result.unrepresentedChanges ?? []).filter((change) => change.scope === 'numbering');
      expect(listed.filter((change) => change.numbering?.abstractNumId === '0')).toEqual([]);
      expect(listed.find((change) => change.numbering?.numId === '9')).toEqual({
        scope: 'numbering',
        kind: 'changed',
        sectionIndex: 0,
        numbering: { partPath: NUMBERING, definition: 'num', numId: '9', elements: ['w:abstractNumId'] },
      });
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.9.6
  test(
    'lists an instance rebound to another abstract definition without comparing its overrides',
    async () => {
      const original = await build();
      const revised = await build((xml) => xml.replace(
        '<w:num w:numId="9"><w:abstractNumId w:val="0"/></w:num>',
        '<w:num w:numId="9"><w:abstractNumId w:val="1"/></w:num>'));
      const result = await compareDocumentsAtomizer(original, revised, OPTIONS);
      expect(recordCount(await numberingOf(result.document))).toBe(0);
      expect((result.unrepresentedChanges ?? []).filter((change) => change.scope === 'numbering')).toEqual([{
        scope: 'numbering',
        kind: 'changed',
        sectionIndex: 0,
        numbering: { partPath: NUMBERING, definition: 'num', numId: '9', elements: ['w:abstractNumId'] },
      }]);
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
  test(
    'lists a level whose record only the original carries, and leaves the revised part\'s own record alone',
    async () => {
      const original = await build(PRIOR);
      const dropped = await compareDocumentsAtomizer(original, await build(), OPTIONS);
      expect(recordCount(await numberingOf(dropped.document))).toBe(0);
      expect(dropped.stats).toMatchObject({ numberingLevelChanges: 0, styleDefinitionChanges: 0, formatChanges: 0 });
      expect((dropped.unrepresentedChanges ?? []).map((change) => change.numbering)).toEqual([
        { partPath: NUMBERING, definition: 'abstractNum', abstractNumId: '0', ilvl: '0', elements: ['w:pPr'] },
      ]);
      const kept = await compareDocumentsAtomizer(original, original, OPTIONS);
      expect(await numberingOf(kept.document)).toBe(await numberingOf(original));
      expect(kept.unrepresentedChanges ?? []).toEqual([]);
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
  test(
    'gives a new style record an identifier no numbering record holds',
    async () => {
      // An unchanged numbering record (id 1) on both sides; only Normal's
      // paragraph properties change, so only the style pass adds a record.
      const centered = (xml: string) => xml.replace(
        '<w:qFormat/><w:rsid w:val="00FC693F"/></w:style>',
        '<w:qFormat/><w:rsid w:val="00FC693F"/><w:pPr><w:jc w:val="center"/></w:pPr></w:style>');
      const original = await build(PRIOR);
      const revised = await build(PRIOR, '9', centered);
      const result = await compareDocumentsAtomizer(original, revised, OPTIONS);
      const zip = await JSZip.loadAsync(result.document);
      const ids = (xml: string) => ['pPrChange', 'rPrChange'].flatMap((name) =>
        Array.from(parseXml(xml).getElementsByTagNameNS(W, name)).map((record) => record.getAttributeNS(W, 'id')!));
      const styleIds = ids(await zip.file('word/styles.xml')!.async('string'));
      const numberingIds = ids(await numberingOf(result.document));
      expect(styleIds).toHaveLength(1);
      expect(numberingIds).toEqual(['1']);
      expect(styleIds).not.toContain('1');

      // Selective reject by the numbering record's id resolves that record only.
      const doc = await DocxDocument.load(result.document);
      const rejected = await doc.rejectAIEdits({ revisionIds: ['1'] });
      expect(rejected.result.propertyChangesReverted).toBe(1);
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
  test(
    'keeps revision identifiers unique across the stories, the styles part and the numbering part',
    async () => {
      // Both documents carry the same numbering record; the comparison writes
      // a style record and tracks a body edit, whose identifiers must avoid it.
      const centered = (xml: string) => xml.replace(
        '<w:qFormat/><w:rsid w:val="00FC693F"/></w:style>',
        '<w:qFormat/><w:rsid w:val="00FC693F"/><w:pPr><w:jc w:val="center"/></w:pPr></w:style>');
      const original = await build(PRIOR);
      const revisedBase = await build(PRIOR, '9', centered);
      const zip = await JSZip.loadAsync(revisedBase);
      const documentXml = await zip.file('word/document.xml')!.async('string');
      expect(documentXml).toContain('$2,500,000.');
      zip.file('word/document.xml', documentXml.replace('$2,500,000.', '$2,750,000.'));
      const revised = await zip.generateAsync({ type: 'nodebuffer' });

      const result = await compareDocumentsAtomizer(original, revised, OPTIONS);
      const archive = await DocxArchive.load(result.document);
      const definitionParts = ['word/styles.xml', NUMBERING];
      const occurrences: RevisionIdOccurrence[] = [];
      for (const part of [...await revisionStoryPartPaths(archive), ...definitionParts]) {
        const xml = await archive.getFile(part);
        if (xml) occurrences.push(...revisionIdOccurrences(xml, part));
      }
      for (const part of [...definitionParts, 'word/document.xml']) {
        expect(occurrences.filter((occurrence) => occurrence.part === part).length, part).toBeGreaterThan(0);
      }
      expect(duplicateRevisionIds(occurrences)).toEqual([]);
    },
  );

  test('lists nothing when format detection is off', async () => {
    const original = await build();
    const revised = await build(REVISE);
    const result = await compareDocumentsAtomizer(original, revised, {
      ...OPTIONS,
      formatDetection: { detectFormatChanges: false },
    });
    expect(await numberingOf(result.document)).toBe(await numberingOf(revised));
    expect((result.unrepresentedChanges ?? []).filter((change) => change.scope === 'numbering')).toEqual([]);
  });

  describe('pairing and listing edge cases, run on the pass directly', () => {
    const X = 'urn:example:list-extension';
    const part = (body: string) =>
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:numbering xmlns:w="${W}" xmlns:x="${X}">${body}</w:numbering>`;
    const lvl = (ilvl: string, inner = '') =>
      `<w:lvl w:ilvl="${ilvl}"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/>${inner}</w:lvl>`;
    const abstract = (id: string, inner: string, nsid?: string) =>
      `<w:abstractNum w:abstractNumId="${id}">${nsid ? `<w:nsid w:val="${nsid}"/>` : ''}${inner}</w:abstractNum>`;
    const num = (id: string, inner: string) => `<w:num w:numId="${id}">${inner}</w:num>`;
    const bind = (id: string) => `<w:abstractNumId w:val="${id}"/>`;
    const override = (ilvl: string, inner: string) => `<w:lvlOverride w:ilvl="${ilvl}">${inner}</w:lvlOverride>`;

    async function run(originalBody: string, revisedBody: string) {
      const original = await build(() => part(originalBody));
      const revised = await build(() => part(revisedBody));
      const changes = await listNumberingDefinitionChanges(original, revised);
      const listed = changes.map((change) =>
        `${change.kind} ${change.numbering!.definition} ${change.numbering!.abstractNumId ?? change.numbering!.numId}` +
        `${change.numbering!.ilvl === undefined ? '' : `/${change.numbering!.ilvl}`} ${change.numbering!.elements.join(',')}`);
      return { changes, listed };
    }

    test('lists added, removed, duplicated and extension-changed levels', async () => {
      const { changes, listed } = await run(
        abstract('0', lvl('0', '<x:ext x:v="1"/><w:rPr><w:i/></w:rPr>') + lvl('1') + lvl('2', '<w:pPr><w:ind w:left="1"/></w:pPr>') +
          lvl('2', '<w:pPr><w:ind w:left="2"/></w:pPr>') + lvl('4') + lvl('4'), 'AAAA0000') + num('9', bind('0')),
        abstract('0', lvl('0', '<x:ext x:v="2"/><w:pPr><w:ind w:left="720"/></w:pPr><w:rPr><w:i/></w:rPr>') +
          lvl('2', '<w:pPr><w:ind w:left="3"/></w:pPr>') + lvl('2', '<w:pPr><w:ind w:left="2"/></w:pPr>') + lvl('3') + lvl('4') + lvl('4'), 'AAAA0000') +
          num('9', bind('0')),
      );
      expect(listed).toEqual([
        'changed abstractNum 0/0 w:pPr,ext',
        'removed abstractNum 0/1 w:lvl',
        'changed abstractNum 0/2 w:lvl',
        'added abstractNum 0/3 w:lvl',
      ]);
      const warnings = formatUnrepresentedChangeWarnings(changes);
      expect(warnings[0]).toContain('abstract list definition 0, level 0 (w:pPr, ext) in word/numbering.xml');
    });

    test('lists a numbering-style link change, and not an unused definition', async () => {
      const { changes, listed } = await run(
        abstract('1', '<w:styleLink w:val="ListA"/>' + lvl('0'), 'BBBB0000') +
          abstract('2', lvl('0', '<w:pPr><w:ind w:left="100"/></w:pPr>'), 'CCCC0000'),
        abstract('1', '<w:styleLink w:val="ListB"/>' + lvl('0'), 'BBBB0000') +
          abstract('2', lvl('0', '<w:pPr><w:ind w:left="200"/></w:pPr>'), 'CCCC0000'),
      );
      expect(listed).toEqual(['changed abstractNum 1 w:styleLink']);
      expect(formatUnrepresentedChangeWarnings(changes)[0]).toContain('abstract list definition 1 (w:styleLink)');
    });

    test('lists a level change of a definition whose only instance has a repeated numId', async () => {
      const body = (indent: string) => abstract('0', lvl('0', `<w:pPr><w:ind w:left="${indent}"/></w:pPr>`), 'AAAA0000') +
        num('9', bind('0')) + num('9', bind('0'));
      expect((await run(body('720'), body('1800'))).listed).toEqual(['changed abstractNum 0/0 w:pPr']);
    });

    test('lists duplicated, unbound and rebound instances and every kind of level-override difference', async () => {
      const { changes, listed } = await run(
        abstract('3', lvl('0')) + abstract('4', lvl('0'), 'DDDD0000') + abstract('5', lvl('0'), 'EEEE0000') +
          num('10', bind('3')) + num('10', bind('3')) + num('11', bind('3')) + num('13', bind('4')) + num('14', bind('3')) +
          num('12', bind('3') + override('1', '<w:startOverride w:val="1"/>') + override('2', '<w:startOverride w:val="1"/>') +
            override('3', '<w:startOverride w:val="1"/>') + override('4', lvl('4')) + override('5', '<w:startOverride w:val="1"/>') +
            override('6', lvl('6', '<w:pPr><w:ind w:left="10"/></w:pPr>'))),
        abstract('3', lvl('0')) + abstract('4', lvl('0')) + abstract('5', lvl('0'), 'EEEE0000') +
          num('10', bind('3')) + num('11', '') + num('13', bind('4')) + num('14', bind('5')) +
          num('12', bind('3') + override('0', '<w:startOverride w:val="1"/>') + override('2', '<w:startOverride w:val="1"/>') +
            override('2', '<w:startOverride w:val="2"/>') + override('3', lvl('3')) + override('4', '') +
            override('5', '<w:startOverride w:val="5"/>') + override('6', lvl('6', '<w:pPr><w:ind w:left="20"/></w:pPr>'))),
      );
      expect(listed).toEqual([
        'changed num 10 w:num',
        'changed num 11 w:abstractNumId',
        'changed num 13 w:abstractNumId',
        'changed num 14 w:abstractNumId',
        'added num 12/0 w:lvlOverride',
        'removed num 12/1 w:lvlOverride',
        'changed num 12/2 w:lvlOverride',
        'added num 12/3 w:startOverride,w:lvl',
        'removed num 12/4 w:lvl',
        'changed num 12/5 w:startOverride',
        'changed num 12/6 w:pPr',
      ]);
      expect(formatUnrepresentedChangeWarnings(changes)[4]).toContain('list instance 12, level 0 (w:lvlOverride)');
    });

    test('lists nothing when there is nothing to compare', async () => {
      const same = abstract('0', lvl('0'), 'AAAA0000') + num('9', bind('0'));
      expect((await run(same, same)).changes).toEqual([]);
      // Equivalent parts that differ only in serialization.
      expect((await run(same, same.replace('<w:start w:val="1"/>', '<w:start  w:val="1" />'))).changes).toEqual([]);
      // A part whose root is not w:numbering.
      const original = await build(() => part(same));
      const foreign = await build(() => '<?xml version="1.0"?><x:other xmlns:x="urn:x"/>');
      expect(await listNumberingDefinitionChanges(original, foreign)).toEqual([]);
      // A package without a numbering relationship.
      const zip = await JSZip.loadAsync(original);
      const rels = await zip.file('word/_rels/document.xml.rels')!.async('string');
      zip.file('word/_rels/document.xml.rels', rels.replace(/<Relationship [^>]*relationships\/numbering"[^>]*\/>/u, ''));
      const unrelated = await zip.generateAsync({ type: 'nodebuffer' });
      expect(await listNumberingDefinitionChanges(unrelated, original)).toEqual([]);
    });
  });
});

import { describe, expect, test } from 'vitest';
import JSZip from 'jszip';
import { XMLSerializer } from '@xmldom/xmldom';
import { spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseXml, serializeXml } from '@usejunior/docx-core';
import { acceptChanges, rejectChanges } from '@usejunior/docx-core/testing';
import { buildDocxFromBodyXml } from '../testing/ooxml-fixtures.js';
import { adoptMarkupCompatibility } from './styleDefinitionRevisions.js';
import { compareDocumentsAtomizer } from './pipeline.js';
import { acceptAllChanges, rejectAllChanges } from './trackChangesAcceptorAst.js';


const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const schemaScript = fileURLToPath(new URL('../../../../scripts/check_emitted_document_schema.mjs', import.meta.url));
type Story = 'body' | 'footnote' | 'endnote';

async function assertSchema(buffer: Buffer): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), 'sdx-style-defs-'));
  try {
    const path = join(directory, 'compared.docx');
    await writeFile(path, buffer);
    const check = spawnSync(process.execPath, [schemaScript, path], { encoding: 'utf8' });
    expect(check.status, check.stdout + check.stderr).toBe(0);
    // The script reads only word/document.xml from a package; the styles
    // part, which this change edits, is validated as its own instance.
    const stylesPath = join(directory, 'styles.xml');
    await writeFile(stylesPath, await (await JSZip.loadAsync(buffer)).file('word/styles.xml')!.async('string'));
    const stylesCheck = spawnSync(process.execPath, [schemaScript, stylesPath], { encoding: 'utf8' });
    expect(stylesCheck.status, stylesCheck.stdout + stylesCheck.stderr).toBe(0);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

interface StyleSide { jc: string; bold: boolean; fontSize?: string; priorRecord?: boolean }

function stylesXml(side: StyleSide): string {
  const record = side.priorRecord
    ? '<w:pPrChange w:id="900" w:author="Prior Editor" w:date="2020-01-01T00:00:00Z"><w:pPr><w:jc w:val="center"/></w:pPr></w:pPrChange>'
    : '';
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:styles xmlns:w="${W}">` +
    `<w:style w:type="paragraph" w:styleId="NoteText"><w:name w:val="Note Text"/><w:pPr><w:jc w:val="${side.jc}"/>${record}</w:pPr></w:style>` +
    `<w:style w:type="character" w:styleId="NoteChar"><w:name w:val="Note Char"/><w:rPr>${side.bold ? '<w:b/>' : '<w:i/>'}</w:rPr></w:style>` +
    `<w:style w:type="character" w:styleId="NoteSize"><w:name w:val="Note Size"/><w:rPr>${side.fontSize ? `<w:sz w:val="${side.fontSize}"/>` : ''}</w:rPr></w:style>` +
    `</w:styles>`;
}

/**
 * A package whose story `styled` carries pStyle NoteText / rStyle NoteChar;
 * `edit` changes one body word. Without `notes` the package has no footnotes
 * or endnotes part, so nothing in it holds `w:id="0"`.
 */
async function build(styles: StyleSide, styled: Story, edit: string, noteId = 1, notes = true): Promise<Buffer> {
  const pStyle = '<w:pPr><w:pStyle w:val="NoteText"/></w:pPr>';
  const run = (text: string, on: boolean) => `<w:r>${on ? '<w:rPr><w:rStyle w:val="NoteChar"/></w:rPr>' : ''}<w:t>${text}</w:t></w:r>`;
  const body = `<w:p>${styled === 'body' ? pStyle : ''}${run('Styled body text', styled === 'body')}</w:p>` +
    `<w:p><w:r><w:t>Plain ${edit}</w:t></w:r>` +
    (notes ? `<w:r><w:footnoteReference w:id="${noteId}"/></w:r><w:r><w:endnoteReference w:id="${noteId}"/></w:r>` : '') + '</w:p>';
  const zip = await JSZip.loadAsync(await buildDocxFromBodyXml(body));
  const relType = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/';
  const rels = (await zip.file('word/_rels/document.xml.rels')!.async('string')).replace('</Relationships>',
    (notes ? `<Relationship Id="rIdFn" Type="${relType}footnotes" Target="footnotes.xml"/>` +
      `<Relationship Id="rIdEn" Type="${relType}endnotes" Target="endnotes.xml"/>` : '') +
    `<Relationship Id="rIdSt" Type="${relType}styles" Target="styles.xml"/></Relationships>`);
  zip.file('word/_rels/document.xml.rels', rels);
  const ct = 'application/vnd.openxmlformats-officedocument.wordprocessingml.';
  zip.file('[Content_Types].xml', (await zip.file('[Content_Types].xml')!.async('string')).replace('</Types>',
    (notes ? `<Override PartName="/word/footnotes.xml" ContentType="${ct}footnotes+xml"/>` +
      `<Override PartName="/word/endnotes.xml" ContentType="${ct}endnotes+xml"/>` : '') +
    `<Override PartName="/word/styles.xml" ContentType="${ct}styles+xml"/></Types>`));
  zip.file('word/styles.xml', stylesXml(styles));
  for (const kind of notes ? ['footnote', 'endnote'] as const : []) {
    zip.file(`word/${kind}s.xml`, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:${kind}s xmlns:w="${W}">` +
      `<w:${kind} w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:${kind}>` +
      `<w:${kind} w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:${kind}>` +
      `<w:${kind} w:id="${noteId}"><w:p>${styled === kind ? pStyle : ''}${run('Note text', styled === kind)}</w:p></w:${kind}></w:${kind}s>`);
  }
  return zip.generateAsync({ type: 'nodebuffer' });
}

/** Each definition's properties, as the reader resolves the style chain. */
function definitions(xml: string): Record<string, string> {
  const root = parseXml(xml).documentElement;
  const out: Record<string, string> = {};
  const show = (element: Element | undefined): string => (element ? new XMLSerializer().serializeToString(element).replace(/ xmlns:w="[^"]*"/gu, '') : '');
  const first = (parent: Element | undefined, name: string): Element | undefined =>
    parent ? Array.from(parent.childNodes).find((n): n is Element => n.nodeType === 1 && (n as Element).localName === name) : undefined;
  for (const style of Array.from(root.getElementsByTagNameNS(W, 'style'))) {
    const id = style.getAttributeNS(W, 'styleId')!;
    out[`${id}.pPr`] = show(first(style, 'pPr'));
    out[`${id}.rPr`] = show(first(style, 'rPr'));
  }
  return out;
}

const coreProject = (xml: string, project: typeof acceptChanges | typeof rejectChanges): string => {
  const doc = parseXml(xml);
  project(doc);
  return serializeXml(doc);
};

async function stylesOf(docx: Buffer): Promise<string> {
  return (await JSZip.loadAsync(docx)).file('word/styles.xml')!.async('string');
}

async function expectProjections(compared: Buffer, original: Buffer, revised: Buffer): Promise<string> {
  const styles = await stylesOf(compared);
  const expectedOriginal = definitions(rejectAllChanges(await stylesOf(original)));
  const expectedRevised = definitions(acceptAllChanges(await stylesOf(revised)));
  expect(definitions(rejectAllChanges(styles))).toEqual(expectedOriginal);
  expect(definitions(acceptAllChanges(styles))).toEqual(expectedRevised);
  expect(definitions(coreProject(styles, rejectChanges))).toEqual(expectedOriginal);
  expect(definitions(coreProject(styles, acceptChanges))).toEqual(expectedRevised);
  await assertSchema(compared);
  return styles;
}

const ORIGINAL: StyleSide = { jc: 'left', bold: false, fontSize: '20' };
const REVISED: StyleSide = { jc: 'right', bold: true, fontSize: '24' };

describe('style references that resolve to different definitions on each side (#1578)', () => {
  for (const story of ['footnote', 'endnote', 'body'] as const) {
    for (const noteId of [1, 2]) {
      // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
      test(
        `a ${story} whose identical pStyle/rStyle resolves differently${noteId === 2 ? ' (note renumbered)' : ''} keeps the original definitions on Reject`,
        async () => {
          const original = await build(ORIGINAL, story, 'old');
          const revised = await build(REVISED, story, 'new', noteId);
          const result = await compareDocumentsAtomizer(original, revised, { moveDetection: { detectMoves: false } });
          const styles = await expectProjections(result.document, original, revised);
          const root = parseXml(styles);
          expect(root.getElementsByTagNameNS(W, 'pPrChange')).toHaveLength(1);
          expect(root.getElementsByTagNameNS(W, 'rPrChange')).toHaveLength(2);
        },
      );
    }
  }

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
  test('leaves the styles part untouched when the definitions match', async () => {
    const original = await build(ORIGINAL, 'footnote', 'old');
    const revised = await build(ORIGINAL, 'footnote', 'new');
    const result = await compareDocumentsAtomizer(original, revised, { moveDetection: { detectMoves: false } });
    expect(await stylesOf(result.document)).toBe(await stylesOf(revised));
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
  test('keeps a prior style record and its author when the current properties are unchanged', async () => {
    const original = await build({ ...ORIGINAL, jc: 'right', priorRecord: true }, 'endnote', 'old');
    const revised = await build({ ...ORIGINAL, jc: 'right' }, 'endnote', 'new');
    const result = await compareDocumentsAtomizer(original, revised, { moveDetection: { detectMoves: false } });
    const styles = await expectProjections(result.document, original, revised);
    const records = parseXml(styles).getElementsByTagNameNS(W, 'pPrChange');
    expect(records).toHaveLength(1);
    expect(records[0]!.getAttributeNS(W, 'author')).toBe('Prior Editor');
    // The carried-over record is written into the output, so it is counted.
    expect(result.stats.styleDefinitionChanges).toBe(1);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
  test('records the original Reject projection when the original style has a prior record', async () => {
    const original = await build({ ...ORIGINAL, priorRecord: true }, 'footnote', 'old');
    const revised = await build(REVISED, 'footnote', 'new');
    const result = await compareDocumentsAtomizer(original, revised, { moveDetection: { detectMoves: false } });
    await expectProjections(result.document, original, revised);
  });

  for (const [spelling, kept] of [
    [`w:id='5'`, 5n], ['w:id="+5"', 5n], ['w:id="005"', 5n], ['w:id="9007199254740991"', 9007199254740991n],
  ] as const) {
    // Without notes no separator holds w:id="0", so an allocation that
    // started at 0 would hand it out.
    for (const notes of [true, false]) {
      // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
      test(`allocates an identifier above an existing ${spelling} record${notes ? '' : ' in a package without notes'}`, async () => {
        const withRecord = async (docx: Buffer): Promise<Buffer> => {
          const zip = await JSZip.loadAsync(docx);
          const xml = await zip.file('word/styles.xml')!.async('string');
          zip.file('word/styles.xml', xml.replace('<w:i/></w:rPr>',
            `<w:i/><w:rPrChange ${spelling} w:author="Prior"><w:rPr/></w:rPrChange></w:rPr>`));
          return zip.generateAsync({ type: 'nodebuffer' });
        };
        // Two new records beside the kept one: past 2^53 a Number increment repeats.
        const story = notes ? 'footnote' : 'body';
        const original = await withRecord(await build({ ...ORIGINAL, fontSize: '20' }, story, 'same', 1, notes));
        const revised = await withRecord(await build({ ...ORIGINAL, fontSize: '24', jc: 'right' }, story, 'same', 1, notes));
        const result = await compareDocumentsAtomizer(original, revised, { moveDetection: { detectMoves: false } });
        const root = parseXml(await stylesOf(result.document));
        const ids = ['pPrChange', 'rPrChange'].flatMap((name) =>
          Array.from(root.getElementsByTagNameNS(W, name)).map((record) => BigInt(record.getAttributeNS(W, 'id')!.replace(/^\+/u, ''))));
        expect(ids).toHaveLength(3);
        expect(new Set(ids).size).toBe(3);
        // The kept record keeps its identifier; the two new ones are positive
        // and Number-safe, also where they are filled in below the kept one.
        const fresh = ids.filter((id) => id !== kept);
        expect(fresh).toHaveLength(2);
        for (const id of fresh) {
          expect(id >= 1n, String(id)).toBe(true);
          expect(id <= BigInt(Number.MAX_SAFE_INTEGER), String(id)).toBe(true);
        }
      });
    }
  }

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
  test(
    'declares an ignorable extension the original style snapshot carries into a styles part without it',
    async () => {
      const withGlow = async (docx: Buffer): Promise<Buffer> => {
        const zip = await JSZip.loadAsync(docx);
        const xml = await zip.file('word/styles.xml')!.async('string');
        zip.file('word/styles.xml', xml
          .replace(`<w:styles xmlns:w="${W}">`, `<w:styles xmlns:w="${W}" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" mc:Ignorable="w14">`)
          .replace('<w:i/></w:rPr>', '<w:i/><w14:glow w14:rad="0"/></w:rPr>'));
        return zip.generateAsync({ type: 'nodebuffer' });
      };
      const original = await withGlow(await build(ORIGINAL, 'footnote', 'old'));
      const revised = await build(REVISED, 'footnote', 'new');
      const result = await compareDocumentsAtomizer(original, revised, { moveDetection: { detectMoves: false } });
      const styles = await expectProjections(result.document, original, revised);
      expect(styles).toContain('<w14:glow');
      expect(parseXml(styles).documentElement.getAttributeNS('http://schemas.openxmlformats.org/markup-compatibility/2006', 'Ignorable')).toContain('w14');
    },
    // One comparison plus two xmllint schema runs.
    60000,
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
  test(
    'carries an ignorable scope the original style declares below the part root',
    async () => {
      const W14 = 'http://schemas.microsoft.com/office/word/2010/wordml';
      const MC = 'http://schemas.openxmlformats.org/markup-compatibility/2006';
      const revised = await build(REVISED, 'footnote', 'new');
      const originals: Array<[rootDeclarations: string, rPr: string]> = [
        // mc:Ignorable on the property container; on the extension element itself.
        [` xmlns:w14="${W14}"`, `<w:rPr xmlns:mc="${MC}" mc:Ignorable="w14"><w:i/><w14:glow w14:rad="0"/></w:rPr>`],
        ['', `<w:rPr><w:i/><w14:glow xmlns:w14="${W14}" xmlns:mc="${MC}" mc:Ignorable="w14" w14:rad="0"/></w:rPr>`],
        // The local mc:Ignorable names a prefix (w15) bound only on the part root.
        [
          ' xmlns:w15="http://schemas.microsoft.com/office/word/2012/wordml"',
          `<w:rPr><w:i/><w14:glow xmlns:w14="${W14}" xmlns:mc="${MC}" mc:Ignorable="w14 w15" w14:rad="0"/></w:rPr>`,
        ],
      ];
      for (const [rootDeclarations, rPr] of originals) {
        const zip = await JSZip.loadAsync(await build(ORIGINAL, 'footnote', 'old'));
        const xml = await zip.file('word/styles.xml')!.async('string');
        zip.file('word/styles.xml', xml
          .replace(`<w:styles xmlns:w="${W}">`, `<w:styles xmlns:w="${W}"${rootDeclarations}>`)
          .replace('<w:rPr><w:i/></w:rPr>', rPr));
        const original = await zip.generateAsync({ type: 'nodebuffer' });
        const result = await compareDocumentsAtomizer(original, revised, { moveDetection: { detectMoves: false } });
        expect(await stylesOf(result.document)).toContain('<w14:glow');
        await assertSchema(result.document);
      }
    },
    // Three comparisons plus six xmllint schema runs.
    60000,
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
  test('writes new records with the comparison author and date, and without a date under date: null', async () => {
    const original = await build(ORIGINAL, 'footnote', 'old');
    const revised = await build(REVISED, 'footnote', 'new');
    for (const date of [new Date('2026-03-04T05:06:07Z'), null]) {
      const result = await compareDocumentsAtomizer(original, revised, { author: 'Style Author', date, moveDetection: { detectMoves: false } });
      const styles = await expectProjections(result.document, original, revised);
      const root = parseXml(styles);
      const records = ['pPrChange', 'rPrChange'].flatMap((name) => Array.from(root.getElementsByTagNameNS(W, name)));
      expect(records).toHaveLength(3);
      for (const record of records) {
        expect(Array.from(record.attributes).map((attribute) => attribute.name)).toEqual(
          date ? ['w:id', 'w:author', 'w:date'] : ['w:id', 'w:author'],
        );
        expect(record.getAttributeNS(W, 'author')).toBe('Style Author');
        if (date) expect(record.getAttributeNS(W, 'date')).toBe('2026-03-04T05:06:07Z');
      }
    }
  }, 60000);

  test('records nothing when format detection is off', async () => {
    const original = await build(ORIGINAL, 'footnote', 'old');
    const revised = await build(REVISED, 'footnote', 'new');
    const result = await compareDocumentsAtomizer(original, revised, {
      moveDetection: { detectMoves: false },
      formatDetection: { detectFormatChanges: false },
    });
    expect(await stylesOf(result.document)).toBe(await stylesOf(revised));
  });

  describe('adoptMarkupCompatibility', () => {
    const W14 = 'http://schemas.microsoft.com/office/word/2010/wordml';
    const MC = 'http://schemas.openxmlformats.org/markup-compatibility/2006';
    const OTHER = 'urn:example:other';
    const ORIGINAL = `<w:styles xmlns:w="${W}" xmlns:w14="${W14}" xmlns:mc="${MC}" mc:Ignorable="w14"/>`;
    const copyWithGlow = (owner: Document) => {
      const copy = parseXml(`<w:rPr xmlns:w="${W}" xmlns:w14="${W14}"><w:b/><w14:glow w14:rad="0"/><w:i w14:extra="1"/></w:rPr>`).documentElement;
      return owner.importNode(copy, true) as Element;
    };
    const adopt = (comparedXml: string, originalXml = ORIGINAL) => {
      const compared = parseXml(comparedXml);
      const copy = copyWithGlow(compared);
      adoptMarkupCompatibility(parseXml(originalXml).documentElement, compared.documentElement, [copy]);
      return { root: compared.documentElement, copy: new XMLSerializer().serializeToString(copy) };
    };

    test('drops the extension when the compared root binds its prefix to another namespace', () => {
      const { root, copy } = adopt(`<w:styles xmlns:w="${W}" xmlns:w14="${OTHER}"/>`);
      expect(root.getAttribute('xmlns:w14')).toBe(OTHER);
      expect(copy).not.toContain('glow');
      expect(copy).not.toContain('extra');
      expect(copy).toContain('<w:b/>');
    });

    test('drops the extension when the compared root binds the mc prefix to another namespace', () => {
      const { copy } = adopt(`<w:styles xmlns:w="${W}" xmlns:mc="${OTHER}"/>`);
      expect(copy).not.toContain('glow');
    });

    test('drops the extension when the original never binds its namespace', () => {
      const { copy } = adopt(`<w:styles xmlns:w="${W}"/>`, `<w:styles xmlns:w="${W}"/>`);
      expect(copy).not.toContain('glow');
    });

    test('declares a namespace the original does not make ignorable without listing it', () => {
      const { root, copy } = adopt(`<w:styles xmlns:w="${W}"/>`, `<w:styles xmlns:w="${W}" xmlns:w14="${W14}"/>`);
      expect(root.getAttribute('xmlns:w14')).toBe(W14);
      expect(root.hasAttributeNS(MC, 'Ignorable')).toBe(false);
      expect(copy).toContain('glow');
    });

    test('reuses the compared root prefix and its existing mc:Ignorable list', () => {
      const { root, copy } = adopt(`<w:styles xmlns:w="${W}" xmlns:wx="${W14}" xmlns:m="${MC}" m:Ignorable="w15"/>`);
      expect(root.getAttributeNS(MC, 'Ignorable')).toBe('w15 wx');
      expect(root.hasAttribute('xmlns:w14')).toBe(false);
      expect(copy).toContain('glow');
    });
  });
});

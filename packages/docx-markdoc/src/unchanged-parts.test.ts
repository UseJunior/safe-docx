import { describe, expect, it } from 'vitest';
import { DocxDocument, DocxZip } from '@usejunior/docx-core';
import { buildDocxFromBodyXml } from '@usejunior/docx-core/testing';
import { importDocxToMarkdoc } from './import.js';
import { requireMarkdoc } from './markdoc.js';
import { compileMarkdoc } from './compile.js';
import { unchangedPartsEqual } from './unchanged-parts.js';

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const ENDNOTES = 'word/endnotes.xml';

const note = (id: number, text: string) => `<w:endnote w:id="${id}"><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:endnote>`;
const endnotes = (...notes: string[]) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:endnotes xmlns:w="${W_NS}">` +
  `<w:endnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:endnote>${notes.join('')}</w:endnotes>`;
const paragraph = (text: string, id?: number) => `<w:p><w:r><w:t>${text}</w:t></w:r>${id ? `<w:r><w:endnoteReference w:id="${id}"/></w:r>` : ''}</w:p>`;
const ALL = endnotes(note(1, 'kept note'), note(2, 'secret note'), note(3, 'never referenced'));

async function build(body: string, notes: string): Promise<Buffer> {
  const zip = await DocxZip.load(await buildDocxFromBodyXml(body));
  zip.writeText(ENDNOTES, notes);
  zip.writeText('word/_rels/document.xml.rels', (await zip.readText('word/_rels/document.xml.rels'))
    .replace('</Relationships>', `<Relationship Id="rIdEn" Type="${REL}/endnotes" Target="endnotes.xml"/></Relationships>`));
  return zip.toBuffer();
}
const notesOf = async (buffer: Buffer) => (await DocxZip.load(buffer)).readText(ENDNOTES);

/** The Markdoc with the second paragraph, "Doomed", deleted. */
function deleteDoomed(markdoc: string): string {
  const target = requireMarkdoc(markdoc).scaffold[1]!;
  const block = markdoc.match(/\{% para[^]*?\{% \/para %\}/gu)!.find((text) => text.includes('Doomed'))!;
  return markdoc.replace(block,
    `{% delete-source id="${target.id}" fingerprint="${target.fingerprint}" style="${target.style}" format="inherit-source-paragraph" edit="delete" /%}`);
}

describe('notes in the clean document of compile (#2185)', () => {
  it('holds the notes that Accept All of the tracked document leaves', async () => {
    const imported = await importDocxToMarkdoc(await build(paragraph('First', 1) + paragraph('Doomed', 2) + paragraph('Last'), ALL));
    const result = await compileMarkdoc(imported.anchoredSource, deleteDoomed(imported.markdoc));
    expect(result.certificate.deliveryReady).toBe(true);
    const clean = await notesOf(result.clean);
    expect(clean).not.toContain('secret note');
    expect(clean).toContain('kept note');
    expect(clean).toContain('never referenced');
    const accepted = await DocxDocument.load(result.tracked);
    await accepted.acceptChanges();
    expect(await notesOf((await accepted.toBuffer()).buffer)).toBe(clean);
  });

  it.each([
    ['a notes part with an unusual name', async (source: Buffer) => {
      const zip = await DocxZip.load(source);
      const rels = 'word/_rels/document.xml.rels', types = '[Content_Types].xml';
      zip.writeText('word/en.xml', await zip.readText(ENDNOTES));
      zip.writeText(rels, (await zip.readText(rels)).replace('Target="endnotes.xml"', 'Target="en.xml"'));
      zip.writeText(types, (await zip.readText(types)).replace('/word/endnotes.xml', '/word/en.xml'));
      return zip.toBuffer();
    }, 'word/en.xml'],
    ['a reference whose id is written with a zero', async (source: Buffer) => {
      const zip = await DocxZip.load(source);
      zip.writeText('word/document.xml', (await zip.readText('word/document.xml')).replace('endnoteReference w:id="2"', 'endnoteReference w:id="02"'));
      return zip.toBuffer();
    }, ENDNOTES],
  ])('compile removes the note of %s', async (_name, change, part) => {
    const source = await change(await build(paragraph('First', 1) + paragraph('Doomed', 2), ALL));
    const imported = await importDocxToMarkdoc(source);
    const result = await compileMarkdoc(imported.anchoredSource, deleteDoomed(imported.markdoc));
    expect(result.certificate.deliveryReady).toBe(true);
    expect(await (await DocxZip.load(result.clean)).readText(part)).not.toContain('secret note');
  });

  it.each([
    ['the note went with its reference', endnotes(note(1, 'kept note'), note(3, 'never referenced')), true],
    ['the text of the deleted note is still there', ALL, false],
    ['a note that is still referenced went too', endnotes(note(3, 'never referenced')), false],
    ['another note changed', endnotes(note(1, 'other words'), note(3, 'never referenced')), false],
  ])('the certificate check: %s', async (_name, notes, equal) => {
    const source = await build(paragraph('First', 1) + paragraph('Doomed', 2), ALL);
    expect(await unchangedPartsEqual(source, await build(paragraph('First', 1), notes))).toBe(equal);
  });

  it('compares the notes byte for byte when no reference went', async () => {
    const source = await build(paragraph('First', 1), ALL);
    expect(await unchangedPartsEqual(source, await build(paragraph('Changed', 1), ALL))).toBe(true);
    expect(await unchangedPartsEqual(source, await build(paragraph('Changed', 1), ALL.replace('never', 'not')))).toBe(false);
  });
});

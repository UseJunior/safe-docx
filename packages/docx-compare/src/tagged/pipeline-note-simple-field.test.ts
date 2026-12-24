import { DocxArchive, OOXML, parseXml } from '@usejunior/docx-core';
import { buildDocxWithAncillaryParts } from '@usejunior/docx-core/testing';
import { describe, expect, test } from 'vitest';
import { compareDocuments } from '../index.js';
import { acceptAllChanges, rejectAllChanges } from './trackChangesAcceptorAst.js';

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
type Field = { code: string; result: string };
type Kind = 'footnote' | 'endnote';

function noted(kind: Kind, { code, result }: Field, before: string): Promise<Buffer> {
  return buildDocxWithAncillaryParts({
    bodyXml: `<w:p>${run('Body')}<w:r><w:${kind}Reference w:id="1"/></w:r></w:p>`,
    sectPrXml: '<w:sectPr/>',
    relationships: [{ id: 'rIdN', type: `${OOXML.R_NS}/${kind}s`, target: `${kind}s.xml` }],
    parts: [{
      path: `word/${kind}s.xml`,
      contentType: `application/vnd.openxmlformats-officedocument.wordprocessingml.${kind}s+xml`,
      xml: `<w:${kind}s xmlns:w="${OOXML.W_NS}"><w:${kind} w:id="1"><w:p><w:r><w:${kind}Ref/></w:r>${run(before)}`
        + `<w:fldSimple w:instr="${code}">${run(result)}</w:fldSimple>${run(' for the cap.')}</w:p></w:${kind}></w:${kind}s>`,
    }],
  });
}

/** The field code and the text of the note that the body cites, on one side. */
async function read(document: Buffer, kind: Kind, resolve: (xml: string) => string) {
  const archive = await DocxArchive.load(document);
  const story = async (path: string) => parseXml(resolve((await archive.getFile(path))!));
  const all = (parent: Document | Element, name: string) => Array.from(parent.getElementsByTagNameNS(OOXML.W_NS, name));
  const ids = all(await story('word/document.xml'), `${kind}Reference`).map((element) => element.getAttributeNS(OOXML.W_NS, 'id'));
  const notes = all(await story(`word/${kind}s.xml`), kind).filter((note) => ids.includes(note.getAttributeNS(OOXML.W_NS, 'id')));
  return notes.map((note) => ({
    codes: [
      ...all(note, 'instrText').map((instruction) => instruction.textContent),
      ...all(note, 'fldSimple').map((field) => field.getAttributeNS(OOXML.W_NS, 'instr')),
    ],
    text: all(note, 't').map((element) => element.textContent).join(''),
  }));
}

/**
 * A revision cannot wrap `w:fldSimple`, so the redline writes a changed one in
 * the complex form. The check on notes counted only that form, and refused the
 * redline for a field that the source note seemed not to have (#2089). The
 * clause below defines the complex form.
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.18
 */
describe('a simple field in a note', () => {
  const field: Field = { code: ' REF _Ref100 \\h ', result: 'Limitation' };
  for (const kind of ['footnote', 'endnote'] as const) for (const [name, next, before] of [
    ['its code changes', { ...field, code: ' REF _Ref200 \\h ' }, ' See '],
    ['its result changes', { ...field, result: 'Liability' }, ' See '],
    ['code, result and the text before it change', { code: ' REF _Ref200 \\h ', result: 'Liability' }, ' Now see '],
    ['only the text before it changes', field, ' Now see '],
  ] as const) {
    test(`${kind}: compares when ${name}`, async () => {
      const { document, unrepresentedChanges } = await compareDocuments(
        await noted(kind, field, ' See '), await noted(kind, next, before), { errorDetail: 'full' },
      );
      expect(unrepresentedChanges ?? []).toEqual([]);
      expect(await read(document, kind, rejectAllChanges)).toEqual([{ codes: [field.code], text: ` See ${field.result} for the cap.` }]);
      expect(await read(document, kind, acceptAllChanges)).toEqual([{ codes: [next.code], text: `${before}${next.result} for the cap.` }]);
    });
  }
});

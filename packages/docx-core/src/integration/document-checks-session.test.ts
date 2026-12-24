/**
 * The two document checks that follow an editing session's path (#1959): each
 * passes on a sound document and fails when the product loses something.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import JSZip from 'jszip';
import { DocxDocument } from '../primitives/document.js';
import { buildDocxFromBodyXml } from '../testing/ooxml-fixtures.js';
import { runSessionEditCheck, runSessionRoundTripCheck } from '../testing/document-checks/session-path-check.js';

/** Runs the open-time tidy merges, and a proofing mark it removes. */
const BODY =
  '<w:p><w:r><w:t xml:space="preserve">First </w:t></w:r><w:r><w:t>paragraph</w:t></w:r></w:p>' +
  '<w:p><w:proofErr w:type="spellStart"/><w:r><w:t>Sec</w:t></w:r><w:r><w:t>ond</w:t></w:r><w:proofErr w:type="spellEnd"/></w:p>';

async function documentBytes(body: string = BODY): Promise<Uint8Array> {
  return new Uint8Array(await buildDocxFromBodyXml(body));
}

/** Make every save pass its document.xml through `change`. */
function alterSaves(change: (xml: string) => string): void {
  const original = DocxDocument.prototype.toBuffer;
  vi.spyOn(DocxDocument.prototype, 'toBuffer').mockImplementation(async function (this: DocxDocument, opts) {
    const result = await original.call(this, opts);
    const zip = await JSZip.loadAsync(result.buffer);
    zip.file('word/document.xml', change(await zip.file('word/document.xml')!.async('string')));
    return { ...result, buffer: await zip.generateAsync({ type: 'nodebuffer' }) };
  });
}

describe('session-path document checks', () => {
  afterEach(() => { vi.restoreAllMocks(); });

  it('pass on a document that opening tidies', async () => {
    const input = await documentBytes();
    const doc = await DocxDocument.load(input);
    expect(doc.normalize()).toMatchObject({ runsMerged: 2, proofErrRemoved: 2 });

    expect(await runSessionRoundTripCheck(input)).toEqual({ status: 'pass' });
    expect(await runSessionEditCheck(input)).toEqual({ status: 'pass' });
  });

  it('session round trip fails when saving does not undo the tidying', async () => {
    const original = DocxDocument.prototype.toBuffer;
    vi.spyOn(DocxDocument.prototype, 'toBuffer').mockImplementation(function (this: DocxDocument, opts) {
      return original.call(this, { ...opts, minimalReserialization: false });
    });
    expect(await runSessionRoundTripCheck(await documentBytes())).toMatchObject({ status: 'fail', reason: 'xml-part-changed' });
  });

  it('session edit fails when a paragraph nobody edited changes', async () => {
    alterSaves((xml) => xml.replace('<w:t>ond</w:t>', '<w:t xml:space="preserve">ond</w:t>'));
    expect(await runSessionEditCheck(await documentBytes())).toMatchObject({
      status: 'fail', reason: 'xml-part-changed', detail: expect.stringContaining('outside the edited block'),
    });
  });

  it('session edit names a change beside the edited paragraph in the same table', async () => {
    const cell = (text: string) => `<w:tc><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:tc>`;
    alterSaves((xml) => xml.replace('<w:t>Beside</w:t>', '<w:t xml:space="preserve">Beside</w:t>'));
    const table = '<w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid><w:gridCol w:w="2000"/><w:gridCol w:w="2000"/></w:tblGrid>';
    const input = await documentBytes(`<w:tbl>${table}<w:tr>${cell('Edited')}${cell('Beside')}</w:tr></w:tbl><w:p/>`);
    expect(await runSessionEditCheck(input)).toMatchObject({ status: 'fail', reason: 'edited-block-differs' });
  });

  it('session edit fails when the original text cannot be rejected back', async () => {
    alterSaves((xml) => xml.replace(/<w:del [\s\S]*?<\/w:del>/g, ''));
    expect(await runSessionEditCheck(await documentBytes())).toMatchObject({
      status: 'fail', reason: 'text-differs', detail: expect.stringContaining('Reject All'),
    });
  });

  it('session edit fails when accepting the tracked edit gives another text than editing without tracking', async () => {
    alterSaves((xml) => (xml.includes('<w:ins ') ? xml.replace('SafeDocxCheck', 'SafeDocxChecked') : xml));
    expect(await runSessionEditCheck(await documentBytes())).toMatchObject({
      status: 'fail', reason: 'text-differs', detail: expect.stringContaining('tracked save, Accept All'),
    });
  });

  it('session edit fails when the clean save keeps the tracked changes', async () => {
    vi.spyOn(DocxDocument.prototype, 'toAcceptedBuffer').mockImplementation(function (this: DocxDocument) {
      return this.toBuffer({ cleanBookmarks: true, minimalReserialization: true });
    });
    expect(await runSessionEditCheck(await documentBytes())).toMatchObject({
      status: 'fail', reason: 'text-differs', detail: expect.stringContaining('clean save, Reject All'),
    });
  });

  it('session edit fails when the edit does nothing', async () => {
    alterSaves((xml) => xml.replace(/SafeDocxCheck/g, 'First'));
    expect(await runSessionEditCheck(await documentBytes())).toMatchObject({
      status: 'fail', reason: 'text-differs', detail: expect.stringContaining('the replacement is there 0 times'),
    });
  });

  it('session edit fails when the untracked edit takes more than its word', async () => {
    alterSaves((xml) => xml.replace(' paragraph<', ' paragrap<'));
    expect(await runSessionEditCheck(await documentBytes())).toMatchObject({
      status: 'fail', reason: 'text-differs', detail: expect.stringContaining('untracked save'),
    });
  });

  it('session edit does not apply to a document without words', async () => {
    expect(await runSessionEditCheck(await documentBytes('<w:p/>'))).toEqual({
      status: 'not-applicable', reason: 'no-text',
    });
  });

  it('session edit reports the refusal when every paragraph with a word is declined', async () => {
    const note = '<w:r><w:footnoteReference w:id="2"/></w:r>';
    const input = await documentBytes(`<w:p><w:r><w:t>Bo</w:t></w:r>${note}<w:r><w:t>dy</w:t></w:r></w:p>`);
    expect(await runSessionEditCheck(input)).toMatchObject({ status: 'refused', code: 'REFERENCE_IN_REPLACEMENT_RANGE' });
  });

  it('session edit does not call a document empty when the product misses its words', async () => {
    vi.spyOn(DocxDocument.prototype, 'getParagraphs').mockReturnValue([]);
    expect(await runSessionEditCheck(await documentBytes())).toEqual({
      status: 'not-applicable', reason: 'no-editable-paragraph',
    });
  });
});

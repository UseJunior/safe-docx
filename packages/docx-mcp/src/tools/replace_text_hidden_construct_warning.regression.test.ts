/**
 * Regression test for issue #1097: an untracked (clean) replace_text whose
 * range spans content that is not in the paragraph text — a result-less field
 * such as an `XE` index entry, or a footnote / endnote reference — removed it
 * and returned success with no warning. The clean path already warned for a
 * `w:sym` character (#1044) and the tracked path records the removal as a
 * `w:del` (#1082); the caller of a clean edit was the only one who could not
 * tell that something it never saw was deleted.
 *
 * Exercises the package path — open → replace_text (→ save clean) — and
 * asserts the issue's acceptance criteria: the response names the field
 * instruction or the note id it removed, and an edit that removes none of
 * these raises no new warning.
 */
import path from 'node:path';
import { describe, expect, test } from 'vitest';
import {
  openSession,
  assertSuccess,
  registerCleanup,
  createTestSessionManager,
} from '../testing/session-test-utils.js';
import { replaceText } from './replace_text.js';
import { save } from './save.js';
import { readDocumentXmlFromPath } from '../testing/docx_test_utils.js';


const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

const T = (s: string): string => `<w:r><w:t xml:space="preserve">${s}</w:t></w:r>`;

const XE_FIELD =
  '<w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
  '<w:r><w:instrText xml:space="preserve"> XE "Alpha" </w:instrText></w:r>' +
  '<w:r><w:fldChar w:fldCharType="end"/></w:r>';

const REF_FIELD_WITH_RESULT =
  '<w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
  '<w:r><w:instrText xml:space="preserve"> REF Sec1 \\h </w:instrText></w:r>' +
  '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
  T('Section 1') +
  '<w:r><w:fldChar w:fldCharType="end"/></w:r>';

const FOOTNOTE_REF = '<w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteReference w:id="1"/></w:r>';
const ENDNOTE_REF = '<w:r><w:rPr><w:rStyle w:val="EndnoteReference"/></w:rPr><w:endnoteReference w:id="1"/></w:r>';

const FOOTNOTES_XML =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:footnotes xmlns:w="${W_NS}">` +
  '<w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>' +
  '<w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>' +
  '<w:footnote w:id="1"><w:p><w:r><w:footnoteRef/></w:r><w:r><w:t xml:space="preserve"> Note text.</w:t></w:r></w:p></w:footnote>' +
  '</w:footnotes>';

const ENDNOTES_XML =
  `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:endnotes xmlns:w="${W_NS}">` +
  '<w:endnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:endnote>' +
  '<w:endnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:endnote>' +
  '<w:endnote w:id="1"><w:p><w:r><w:endnoteRef/></w:r><w:r><w:t xml:space="preserve"> End note text.</w:t></w:r></w:p></w:endnote>' +
  '</w:endnotes>';

function wrapDoc(paragraph: string): string {
  return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    `<w:document xmlns:w="${W_NS}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
    '<w:body>' +
    '<w:p><w:r><w:t xml:space="preserve">Intro paragraph.</w:t></w:r></w:p>' +
    paragraph +
    '<w:p><w:r><w:t xml:space="preserve">Closing paragraph.</w:t></w:r></w:p>' +
    '</w:body></w:document>';
}

async function cleanReplace(
  paragraph: string,
  oldString: string,
  newString: string,
  extraFiles?: Record<string, string>,
): Promise<{ warnings: string[]; afterText: string; savedXml: string }> {
  const mgr = createTestSessionManager({ defaultAiAuthor: null });
  const session = await openSession([], { mgr, xml: wrapDoc(paragraph), extraFiles });
  const replaced = await replaceText(mgr, {
    file_path: session.inputPath,
    target_paragraph_id: session.paraIds[1]!,
    old_string: oldString,
    new_string: newString,
    instruction: 'edit',
  });
  assertSuccess(replaced, 'replace_text');
  const outPath = path.join(session.tmpDir, 'out-clean.docx');
  assertSuccess(await save(mgr, { file_path: session.inputPath, save_to_local_path: outPath, save_format: 'clean' }), 'save clean');
  return {
    warnings: (replaced as { warnings?: string[] }).warnings ?? [],
    afterText: String(replaced.after_text),
    savedXml: await readDocumentXmlFromPath(outPath),
  };
}

describe('replace_text — a clean range spanning a result-less field or a note reference (#1097)', () => {
  registerCleanup();

  test('a clean replace that removes a result-less XE field warns and names the field instruction', async () => {
    const paragraph = await (`<w:p>${T('Alpha ')}${XE_FIELD}${T('Bravo')}</w:p>`);

    const result = await cleanReplace(paragraph, 'Alpha Bravo', 'Charlie');

    expect(result.afterText).toBe('Charlie');
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toBe(
      'The replaced range spanned a field with no result (instruction: XE "Alpha") not shown in the paragraph text; it was removed with the replaced text.',
    );
    expect(result.savedXml).not.toContain('instrText');
  });

  test('control: an empty w:fldSimple inside the range survives the clean replace and raises no warning', async () => {
    const paragraph = await (`<w:p>${T('Alpha ')}<w:fldSimple w:instr=" PAGE "/>${T(' Bravo')}</w:p>`);

    const result = await cleanReplace(paragraph, 'a  B', 'X');

    expect(result.afterText).toBe('AlphXravo');
    expect(result.warnings).toEqual([]);
    expect(result.savedXml).toContain('<w:fldSimple w:instr=" PAGE "/>');
  });

  test('a clean replace that removes a footnote reference warns and names the note id', async () => {
    const paragraph = await (`<w:p>${T('Alpha')}${FOOTNOTE_REF}${T(' Bravo')}</w:p>`);

    const result = await cleanReplace(paragraph, 'Alpha Bravo', 'Charlie', { 'word/footnotes.xml': FOOTNOTES_XML });

    expect(result.afterText).toBe('Charlie');
    expect(result.warnings).toEqual([
      'The replaced range spanned a footnote reference (note id 1) not shown in the paragraph text; it was removed with the replaced text. Its note body stays in the notes part, no longer referenced.',
    ]);
    expect(result.savedXml).not.toContain('footnoteReference');
  });

  test('a clean replace that removes an endnote reference warns and names the note id', async () => {
    const paragraph = await (`<w:p>${T('Alpha')}${ENDNOTE_REF}${T(' Bravo')}</w:p>`);

    const result = await cleanReplace(paragraph, 'Alpha Bravo', 'Charlie', { 'word/endnotes.xml': ENDNOTES_XML });

    expect(result.afterText).toBe('Charlie');
    expect(result.warnings).toEqual([
      'The replaced range spanned an endnote reference (note id 1) not shown in the paragraph text; it was removed with the replaced text. Its note body stays in the notes part, no longer referenced.',
    ]);
    expect(result.savedXml).not.toContain('endnoteReference');
  });

  test('a range spanning both a field and a note reference reports each in document order', async () => {
    const paragraph = await (`<w:p>${T('Alpha ')}${XE_FIELD}${T('Bravo')}${FOOTNOTE_REF}${T(' Charlie')}</w:p>`);

    const result = await cleanReplace(paragraph, 'Alpha Bravo Charlie', 'Delta', { 'word/footnotes.xml': FOOTNOTES_XML });

    expect(result.afterText).toBe('Delta');
    expect(result.warnings).toHaveLength(2);
    expect(result.warnings[0]).toContain('field with no result (instruction: XE "Alpha")');
    expect(result.warnings[1]).toContain('footnote reference (note id 1)');
  });

  test('control: an edit that removes none of these raises no new warning', async () => {
    const paragraph = await (`<w:p>${T('Alpha ')}${XE_FIELD}${T('Bravo')}${FOOTNOTE_REF}${T(' Charlie')}</w:p>`);

    const beforeField = await cleanReplace(paragraph, 'Alpha', 'Alfa', { 'word/footnotes.xml': FOOTNOTES_XML });
    const betweenThem = await cleanReplace(paragraph, 'Bravo', 'Beta', { 'word/footnotes.xml': FOOTNOTES_XML });
    const afterNote = await cleanReplace(paragraph, 'Charlie', 'Gamma', { 'word/footnotes.xml': FOOTNOTES_XML });

    {
      for (const result of [beforeField, betweenThem, afterNote]) {
        expect(result.warnings).toEqual([]);
        expect(result.savedXml).toContain('XE "Alpha"');
        expect(result.savedXml).toContain('footnoteReference');
      }
    }
  });

  test('control: a field whose cached result is in the paragraph text is not reported as hidden', async () => {
    const paragraph = await (`<w:p>${T('See ')}${REF_FIELD_WITH_RESULT}${T(' above')}</w:p>`);

    const result = await cleanReplace(paragraph, 'Section 1', 'Section 2');

    expect(result.afterText).toBe('See Section 2 above');
    expect(result.savedXml).toContain('REF Sec1');
    expect(result.warnings.filter((w) => w.includes('not shown in the paragraph text'))).toEqual([]);
  });

  test('tracked mode: the same range over an XE field says the field was deleted as a tracked change', async () => {
    const mgr = createTestSessionManager({ defaultAiAuthor: 'SafeDocX' });
    const session = await openSession([], { mgr, xml: wrapDoc(`<w:p>${T('Alpha ')}${XE_FIELD}${T('Bravo')}</w:p>`) });

    const replaced = await replaceText(mgr, {
        file_path: session.inputPath,
        target_paragraph_id: session.paraIds[1]!,
        old_string: 'Alpha Bravo',
        new_string: 'Charlie',
        instruction: 'edit',
      });

    {
      assertSuccess(replaced, 'replace_text');
      const warnings = (replaced as { warnings?: string[] }).warnings ?? [];
      expect(warnings).toEqual([
        'The replaced range spanned a field with no result (instruction: XE "Alpha") not shown in the paragraph text; it was deleted with the replaced text as a tracked change; reject the deletion to restore.',
      ]);
    }
  });

  test('control: a field and a note reference already inside a tracked deletion are not reported', async () => {
    const paragraph = await (`<w:p>${T('Alpha ')}<w:del w:id="90" w:author="Reviewer" w:date="2024-01-01T00:00:00Z">` +
      '<w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
      '<w:r><w:delInstrText xml:space="preserve"> XE "Alpha" </w:delInstrText></w:r>' +
      '<w:r><w:fldChar w:fldCharType="end"/></w:r>' +
      '<w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteReference w:id="1"/></w:r>' +
      `</w:del>${T('Bravo')}</w:p>`);

    const result = await cleanReplace(paragraph, 'Alpha Bravo', 'Charlie', { 'word/footnotes.xml': FOOTNOTES_XML });

    expect(result.afterText).toBe('Charlie');
    expect(result.warnings.filter((w) => w.includes('not shown in the paragraph text'))).toEqual([]);
  });

  describe('a live result-less field mixed with tracked-deleted field markers is still reported', () => {
    const DEL = (inner: string): string => `<w:del w:id="91" w:author="Reviewer" w:date="2024-01-01T00:00:00Z">${inner}</w:del>`;
    const FLD = (type: string): string => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`;
    const INSTR = (text: string): string => `<w:r><w:instrText xml:space="preserve">${text}</w:instrText></w:r>`;
    const cases: Array<[string, string]> = [
      ['a deleted separate marker inside the live field', FLD('begin') + INSTR(' XE "Alpha" ') + DEL(FLD('separate')) + FLD('end')],
      ['a deleted end marker before the live end', FLD('begin') + INSTR(' XE "Alpha" ') + DEL(FLD('end')) + FLD('end')],
      ['a deleted fragment of the instruction', FLD('begin') + INSTR(' XE ') + DEL('<w:r><w:delInstrText xml:space="preserve">"old" </w:delInstrText></w:r>') + INSTR('"Alpha" ') + FLD('end')],
    ];
    for (const [name, field] of cases) {
      test(`with ${name}`, async () => {
        const paragraph = await (`<w:p>${T('Alpha ')}${field}${T('Bravo')}</w:p>`);

        const result = await cleanReplace(paragraph, 'Alpha Bravo', 'Charlie');

        expect(result.afterText).toBe('Charlie');
        expect(result.warnings).toEqual([
          'The replaced range spanned a field with no result (instruction: XE "Alpha") not shown in the paragraph text; it was removed with the replaced text.',
        ]);
        expect(result.savedXml).not.toContain('w:instrText');
        expect(result.savedXml).not.toContain('fldCharType="begin"');
      });
    }
  });
});


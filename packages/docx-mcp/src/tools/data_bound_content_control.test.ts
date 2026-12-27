import { describe, expect, test } from 'vitest';
import { assertFailure, assertSuccess, createTestSessionManager, openSession, registerCleanup } from '../testing/session-test-utils.js';
import { batchEdit } from './batch_edit.js';
import { insertParagraph } from './insert_paragraph.js';
import { readFile } from './read_file.js';
import { replaceText } from './replace_text.js';

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const bound = (type: string, content: string) =>
  '<w:sdt><w:sdtPr><w:alias w:val="Party"/><w:tag w:val="party"/>'
  + '<w:dataBinding w:prefixMappings="xmlns:ns0=\'urn:sdtcheck\'" w:xpath="/ns0:root[1]/ns0:party[1]" w:storeItemID="{11111111-1111-4111-8111-111111111111}"/>'
  + `${type}</w:sdtPr><w:sdtContent>${content}</w:sdtContent></w:sdt>`;
const XML = '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>'
  + `<w:p>${run('First paragraph.')}</w:p>`
  + `<w:p>${run('Party: ')}${bound('<w:text/>', run('BOUND VALUE'))}${run('.')}</w:p>`
  + bound('', `<w:p>${run('Bound block.')}</w:p>`)
  + '<w:sectPr/></w:body></w:document>';
const instruction = 'test';

registerCleanup();

// @conformance ECMA-376 edition 5, Part 1 § 17.5.2.6
describe.each([['no author', null], ['a tracked author', 'Editor']])('data-bound content controls with %s', (_name, defaultAiAuthor) => {
  async function open(xml = XML, extraFiles?: Record<string, string>) {
    const session = await openSession([], { mgr: createTestSessionManager({ defaultAiAuthor }), xml, extraFiles });
    const text = async () => {
      const read = await readFile(session.mgr, { file_path: session.inputPath });
      assertSuccess(read);
      return String(read.content);
    };
    return { ...session, before: await text(), text };
  }

  test('replace_text refuses text inside the control and names it', async () => {
    const { mgr, inputPath: file_path, paraIds, before, text } = await open();
    const result = await replaceText(mgr, { file_path, target_paragraph_id: paraIds[1]!, old_string: 'BOUND VALUE', new_string: 'EDITED TEXT', instruction });
    assertFailure(result, 'DATA_BOUND_CONTENT_CONTROL');
    expect(JSON.stringify(result)).toContain('/ns0:root[1]/ns0:party[1]');
    expect(await text()).toBe(before);
  });

  test('replace_text edits the words beside the control', async () => {
    const { mgr, inputPath: file_path, paraIds, text } = await open();
    assertSuccess(await replaceText(mgr, { file_path, target_paragraph_id: paraIds[1]!, old_string: '.', new_string: ' Ltd.', instruction }));
    expect(await text()).toContain('Party: BOUND VALUE Ltd');
  });

  test.each(['BEFORE', 'AFTER'])('insert_paragraph refuses a place inside the control (%s)', async (position) => {
    const { mgr, inputPath: file_path, paraIds, before, text } = await open();
    const result = await insertParagraph(mgr, { file_path, positional_anchor_node_id: paraIds[2]!, new_string: 'New', position, instruction });
    assertFailure(result, 'DATA_BOUND_CONTENT_CONTROL');
    expect(await text()).toBe(before);
  });

  test.each(['ignore', 'warn', 'error', 'remove_paragraph'])('batch_edit refuses every step when one is refused (%s)', async (policy) => {
    const { mgr, inputPath: file_path, paraIds, before, text } = await open();
    const first = { step_id: 'free', operation: 'replace_text', target_paragraph_id: paraIds[0]!, old_string: 'First', new_string: 'Opening', instruction };
    for (const refused of [
      { step_id: 'bound', operation: 'replace_text', target_paragraph_id: paraIds[1]!, old_string: 'BOUND', new_string: 'EDITED', instruction },
      { step_id: 'bound', operation: 'insert_paragraph', positional_anchor_node_id: paraIds[2]!, new_string: 'New', instruction },
    ]) {
      const result = await batchEdit(mgr, { file_path, steps: [first, refused], on_empty_numbered_paragraph: policy });
      assertFailure(result, 'DATA_BOUND_CONTENT_CONTROL');
      expect(JSON.stringify(result)).toMatch(/Step 'bound'.*No step was applied/);
      expect(await text()).toBe(before);
    }
    assertSuccess(await batchEdit(mgr, { file_path, steps: [first], on_empty_numbered_paragraph: policy }));
    expect(await text()).toContain('Opening paragraph');
  });

  test('batch_edit keeps an emptied list item whose last space is in the control', async () => {
    const item = '<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>'
      + `${run('Item')}${bound('<w:text/>', run(' '))}</w:p>`;
    const { mgr, inputPath: file_path, paraIds, text } = await open(
      XML.replace('<w:sectPr/>', `${item}<w:p>${run('Last paragraph.')}</w:p><w:sectPr/>`),
      {
        'word/numbering.xml': '<w:numbering xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">'
          + '<w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/></w:lvl></w:abstractNum>'
          + '<w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>',
        'word/_rels/document.xml.rels': '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
          + '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering" Target="numbering.xml"/></Relationships>',
      },
    );
    const result = await batchEdit(mgr, {
      file_path,
      steps: [
        { step_id: 'free', operation: 'replace_text', target_paragraph_id: paraIds[0]!, old_string: 'First', new_string: 'Opening', instruction },
        { step_id: 'empty', operation: 'replace_text', target_paragraph_id: paraIds[3]!, old_string: 'Item', new_string: '', instruction },
      ],
      on_empty_numbered_paragraph: 'remove_paragraph',
    });
    assertSuccess(result);
    expect(JSON.stringify(result.warnings)).toContain('the paragraph was not removed');
    expect(await text()).toContain('Opening paragraph');
    expect(await text()).toContain('Last paragraph');
  });
});

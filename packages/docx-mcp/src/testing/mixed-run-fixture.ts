import { buildSyntheticDocx } from '@usejunior/docx-core/testing';
import JSZip from 'jszip';

export const scenarios = ['base', 'C', 'F', 'R', 'CFR', 'X', 'CFX'] as const;
export type Scenario = typeof scenarios[number];

// C encloses the whole name, F sits between its two runs, R follows it,
// and X wraps the second word in an existing insertion.
export async function mixedRunFixture(scenario: Scenario): Promise<Buffer> {
  const zip = await JSZip.loadAsync(await buildSyntheticDocx({
    paragraphs: ['TOKEN'],
    commentSpanParagraphs: scenario.includes('C') ? { start: 0, end: 0 } : undefined,
    footnoteOnParagraph: scenario.includes('F') ? 0 : undefined,
  }));
  const part = 'word/document.xml';
  const xml = await zip.file(part)!.async('string');
  const note = xml.match(/<w:r><w:rPr><w:rStyle w:val="FootnoteReference".*?<\/w:r>/)?.[0] ?? '';
  const run = (text: string, props = '') =>
    `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ''}<w:t xml:space="preserve">${text}</w:t></w:r>`;
  const insertion = (body: string) =>
    `<w:ins w:id="101" w:author="Reviewer" w:date="2026-01-01T00:00:00Z">${body}</w:ins>`;
  const first = run('Red ', '<w:b/><w:color w:val="234567"/><w:sz w:val="24"/>');
  const second = run('Fox', '<w:i/>');
  const body = xml.replace(note, '')
    .replace('<w:r><w:t>TOKEN</w:t></w:r>', first + note + (scenario.includes('X') ? insertion(second) : second))
    .replace('<w:p>', '<w:p><w:bookmarkStart w:id="90" w:name="Target"/>' + run('Pay '))
    .replace('</w:p>', (scenario.includes('R') ? insertion(run(' now')) : '') +
      run('.') + '<w:bookmarkEnd w:id="90"/></w:p>');
  if (body.includes('TOKEN') || Boolean(note) !== scenario.includes('F')) throw new Error('Unexpected fixture layout');
  zip.file(part, body);
  return zip.generateAsync({ type: 'nodebuffer' });
}

/** A paragraph bookmark is supplied by read-file for this particular input. */
export function splitNameSteps(target_paragraph_id: string) {
  return [['Fox', 'Jay'], ['Red', 'Blue']].map(([old_string, new_string]) => ({
    step_id: old_string, operation: 'replace_text', target_paragraph_id,
    old_string, new_string, instruction: 'Rename the payee', preserve_references: true,
  }));
}

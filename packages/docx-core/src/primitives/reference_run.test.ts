import { describe, expect, test } from 'vitest';
import { createRevisionContext } from '../revisions/emit.js';
import { buildDocxWithAncillaryParts } from '../testing/ooxml-fixtures.js';
import { DocxDocument } from './document.js';
import { OOXML } from './namespaces.js';

const BOLD = '<w:rPr><w:b/></w:rPr>';
const text = (content: string, format: string) => `${format}<w:t xml:space="preserve">${content}</w:t>`;
const ref = (id: number) => `<w:commentReference w:id="${id}"/>`;

async function commented(paragraph: string): Promise<Buffer> {
  const comment = (id: number) => `<w:comment w:id="${id}" w:author="Other"><w:p><w:r><w:t>note ${id}</w:t></w:r></w:p></w:comment>`;
  return buildDocxWithAncillaryParts({
    bodyXml: `<w:p>${paragraph}</w:p>`,
    sectPrXml: '<w:sectPr/>',
    relationships: [{ id: 'rIdC', type: `${OOXML.R_NS}/comments`, target: 'comments.xml' }],
    parts: [{
      path: 'word/comments.xml',
      contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml',
      xml: `<w:comments xmlns:w="${OOXML.W_NS}">${comment(0)}${comment(1)}</w:comments>`,
    }],
  });
}

/** Each stretch of visible text with its formatting, and the comments still referred to. */
function read(doc: DocxDocument): { spans: [string, boolean][]; references: string[] } {
  const xml = doc.getDocumentXmlClone();
  const spans: [string, boolean][] = [];
  for (const run of Array.from(xml.getElementsByTagNameNS(OOXML.W_NS, 'r'))) {
    const content = Array.from(run.getElementsByTagNameNS(OOXML.W_NS, 't')).map((t) => t.textContent).join('');
    if (!content) continue;
    const bold = run.getElementsByTagNameNS(OOXML.W_NS, 'b').length > 0;
    const last = spans.at(-1);
    if (last && last[1] === bold) last[0] += content;
    else spans.push([content, bold]);
  }
  const references = Array.from(xml.getElementsByTagNameNS(OOXML.W_NS, 'commentReference'))
    .map((element) => element.getAttributeNS(OOXML.W_NS, 'id')!);
  return { spans, references };
}

/**
 * Opening a document merges neighbouring runs with the same formatting, so the
 * run that holds a comment's reference also holds the text next to it. The
 * tracked deletion covered that whole run, and accepting it lost the text (#2067).
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
 */
describe('deleting a comment whose reference shares a run with text', () => {
  for (const [name, format] of [['plain', ''], ['bold', BOLD]] as const) {
    const run = (content: string) => `<w:r>${content}</w:r>`;
    const shapes: Record<string, string> = {
      'text after, in runs of its own': run(text('First', format)) + run(format + ref(0)) + run(text(' words here', format)),
      'text after, in the same run': run(text('First', format)) + run(`${format}${ref(0)}<w:t xml:space="preserve"> words here</w:t>`),
      'text on both sides, in the same run': run(`${text('First', format)}${ref(0)}<w:t xml:space="preserve"> words here</w:t>`),
      'text before, in the same run': run(`${text('First words here', format)}${ref(0)}`),
      'another comment in the same run': run(`${text('First', format)}${ref(0)}${ref(1)}<w:t xml:space="preserve"> words here</w:t>`),
    };
    for (const [shape, paragraph] of Object.entries(shapes)) {
      test(`${name}: ${shape}`, async () => {
        const others = shape.startsWith('another') ? ['1'] : [];
        const spans = [['First words here', format === BOLD]];
        const doc = await DocxDocument.load(await commented(paragraph));
        doc.normalize();
        await doc.deleteComment({ commentId: 0 }, createRevisionContext({ author: 'Reviewer' }));

        // Before anyone answers, only the reference is marked as deleted.
        const deleted = Array.from(doc.getDocumentXmlClone().getElementsByTagNameNS(OOXML.W_NS, 'del'));
        expect(deleted).toHaveLength(1);
        expect(deleted[0]!.getElementsByTagNameNS(OOXML.W_NS, 'commentReference')).toHaveLength(1);
        expect(deleted[0]!.textContent).toBe('');

        const saved = (await doc.toBuffer({ cleanBookmarks: false })).buffer;
        const [accepted, rejected] = await Promise.all([DocxDocument.load(saved), DocxDocument.load(saved)]);
        await accepted.acceptChanges();
        await rejected.rejectChanges();
        expect(read(accepted)).toEqual({ spans, references: others });
        expect(read(rejected).spans).toEqual(spans);
        expect(read(rejected).references).toEqual(['0', ...others]);
      });
    }
  }
});

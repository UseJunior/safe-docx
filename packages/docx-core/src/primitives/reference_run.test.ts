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
 * run that holds a comment's reference also holds the text next to it. Deleting
 * the comment must take the reference alone (#2067). It must take it at once:
 * Word cannot open a document in which a tracked deletion holds the reference
 * of a comment that is gone (#2085).
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.4.5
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

        const pending = doc.getDocumentXmlClone();
        expect(pending.getElementsByTagNameNS(OOXML.W_NS, 'del')).toHaveLength(0);

        const saved = (await doc.toBuffer({ cleanBookmarks: false })).buffer;
        const [accepted, rejected] = await Promise.all([DocxDocument.load(saved), DocxDocument.load(saved)]);
        await accepted.acceptChanges();
        await rejected.rejectChanges();
        expect(read(accepted)).toEqual({ spans, references: others });
        expect(read(rejected)).toEqual({ spans, references: others });
      });
    }
  }
});

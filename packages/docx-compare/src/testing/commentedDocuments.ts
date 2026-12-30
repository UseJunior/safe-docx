import { expect } from 'vitest';
import { DocxArchive, OOXML, parseXml } from '@usejunior/docx-core';
import { buildDocxWithAncillaryParts } from '@usejunior/docx-core/testing';
import { compareDocumentsAtomizer } from '../tagged/pipeline.js';
import { acceptAllChanges, rejectAllChanges } from '../tagged/trackChangesAcceptorAst.js';

/** Documents with comments in every part Word writes for them, and checks on their redlines. */

const { W_NS, W14_NS, W15_NS } = OOXML;
const CID_NS = 'http://schemas.microsoft.com/office/word/2016/wordml/cid';
const CEX_NS = 'http://schemas.microsoft.com/office/word/2018/wordml/cex';

export const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
export const p = (content: string) => `<w:p>${content}</w:p>`;
export const starts = (...ids: number[]) => ids.map((id) => `<w:commentRangeStart w:id="${id}"/>`).join('');
export const ends = (...ids: number[]) => ids.map((id) => `<w:commentRangeEnd w:id="${id}"/><w:r><w:commentReference w:id="${id}"/></w:r>`).join('');
export const commented = (text: string, ...ids: number[]) => p(starts(...ids) + run(text) + ends(...ids));
export const textBox = (content: string) => p('<w:r><w:pict><v:shape xmlns:v="urn:schemas-microsoft-com:vml" id="box1" style="width:200pt;height:80pt">'
  + `<v:textbox><w:txbxContent>${content}</w:txbxContent></v:textbox></v:shape></w:pict></w:r>`);

export interface CommentFixture {
  id: number;
  text: string;
  /** The id of the comment that this one replies to. */
  answers?: number;
  author?: string;
  date?: string;
  /** The `w14:paraId` of its paragraph; null writes none, and no rows. */
  paragraphId?: string | null;
  style?: string;
  /** Whether the row in commentsExtended.xml marks it as resolved; it does by default. */
  isResolved?: boolean;
  /** Leave out the bookmark, whose name and number follow the comment's id. */
  isPlain?: boolean;
}
export const FIRST: CommentFixture = { id: 3, text: 'Check this' };

// Low numbers, which a copy must not be given again. Zero is not a valid one.
export const paraId = (id: number) => String(id + 1).padStart(8, '0');
const durableId = (id: number) => `2A0000${String(id).padStart(2, '0')}`;

export function build(bodyXml: string, comments: CommentFixture[] = [FIRST], footnoteXml?: string, stylesXml?: string): Promise<Buffer> {
  const paragraphIdOf = ({ id, paragraphId }: CommentFixture) => (paragraphId === undefined ? paraId(id) : paragraphId);
  const threaded = comments.filter((comment) => paragraphIdOf(comment) !== null);
  const parentOf = (answers: number) => paragraphIdOf(comments.find(({ id }) => id === answers)!);
  const part = (name: string, type: string, contentType: string, xml: string) => ({ name, type, contentType, xml });
  const word = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
  const parts = [
    part('comments', `${OOXML.R_NS}/comments`, `${word}.comments+xml`, `<w:comments xmlns:w="${W_NS}" xmlns:w14="${W14_NS}">${comments.map((comment) => {
      const { id, text, author = 'Ed', date = '2026-01-01T00:00:00Z', style, isPlain } = comment;
      const [open, close] = isPlain ? ['', ''] : [`<w:bookmarkStart w:id="9${id}" w:name="in_comment_${id}"/>`, `<w:bookmarkEnd w:id="9${id}"/>`];
      return `<w:comment w:id="${id}" w:author="${author}" w:date="${date}" w:initials="E"><w:p${paragraphIdOf(comment) === null ? '' : ` w14:paraId="${paragraphIdOf(comment)}"`}>`
        + `${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''}${open}${run(text)}${close}</w:p></w:comment>`;
    }).join('')}</w:comments>`),
    part('commentsExtended', 'http://schemas.microsoft.com/office/2011/relationships/commentsExtended', `${word}.commentsExtended+xml`,
      `<w15:commentsEx xmlns:w15="${W15_NS}">${threaded.map((comment) =>
        `<w15:commentEx w15:paraId="${paragraphIdOf(comment)}"${comment.answers === undefined ? '' : ` w15:paraIdParent="${parentOf(comment.answers)}"`} w15:done="${comment.isResolved === false ? 0 : 1}"/>`).join('')}</w15:commentsEx>`),
    part('commentsIds', 'http://schemas.microsoft.com/office/2016/09/relationships/commentsIds', `${word}.commentsIds+xml`,
      `<w16cid:commentsIds xmlns:w16cid="${CID_NS}">${threaded.map((comment) =>
        `<w16cid:commentId w16cid:paraId="${paragraphIdOf(comment)}" w16cid:durableId="${durableId(comment.id)}"/>`).join('')}</w16cid:commentsIds>`),
    part('commentsExtensible', 'http://schemas.microsoft.com/office/2018/08/relationships/commentsExtensible', `${word}.commentsExtensible+xml`,
      `<w16cex:commentsExtensible xmlns:w16cex="${CEX_NS}">${threaded.map(({ id }) =>
        `<w16cex:commentExtensible w16cex:durableId="${durableId(id)}" w16cex:dateUtc="2026-01-01T00:00:00Z"/>`).join('')}</w16cex:commentsExtensible>`),
    ...(footnoteXml === undefined ? [] : [part('footnotes', `${OOXML.R_NS}/footnotes`, `${word}.footnotes+xml`,
      `<w:footnotes xmlns:w="${W_NS}"><w:footnote w:id="1">${footnoteXml}</w:footnote></w:footnotes>`)]),
    ...(stylesXml === undefined ? [] : [part('styles', `${OOXML.R_NS}/styles`, `${word}.styles+xml`, `<w:styles xmlns:w="${W_NS}">${stylesXml}</w:styles>`)]),
  ];
  return buildDocxWithAncillaryParts({
    bodyXml, sectPrXml: '<w:sectPr/>',
    relationships: parts.map(({ name, type }) => ({ id: `rId_${name}`, type, target: `${name}.xml` })),
    parts: parts.map(({ name, contentType, xml }) => ({ path: `word/${name}.xml`, contentType, xml })),
  });
}

export const elements = (xml: string, ...names: string[]) =>
  Array.from(parseXml(xml).getElementsByTagName('*')).filter(({ localName }) => names.includes(localName));
export const value = (element: Element, name: string) =>
  Array.from(element.attributes).find(({ localName }) => localName === name)?.value;
export const distinct = (values: unknown[]) => new Set(values).size === values.length;

/** The paragraphs with each commented stretch as `[words]{comment}`; a mark without its reference is left out. */
export async function reading(archive: DocxArchive, xml: string): Promise<string> {
  const texts = new Map(elements((await archive.getFile('word/comments.xml'))!, 'comment').map((comment) => [value(comment, 'id'), comment.textContent]));
  const live = new Set(elements(xml, 'commentReference').map((element) => value(element, 'id')));
  return elements(xml, 'p', 't', 'commentRangeStart', 'commentRangeEnd', 'commentReference').map((element) => {
    const id = value(element, 'id');
    switch (element.localName) {
      case 'p': return '/';
      case 't': return element.textContent;
      case 'commentReference': return `{${texts.get(id)}}`;
      default: return live.has(id) ? (element.localName === 'commentRangeStart' ? '[' : ']') : '';
    }
  }).join('');
}

/** Compare, and check that no comment is named twice and that both projections read as the inputs. */
export async function compareCommented(original: Buffer, revised: Buffer, story = 'word/document.xml') {
  const { document, unrepresentedChanges: changes = [] } = await compareDocumentsAtomizer(original, revised, { author: 'Comparison' });
  const archive = await DocxArchive.load(document);
  const stories = await Promise.all(['word/document.xml', 'word/footnotes.xml'].map((path) => archive.getFile(path)));
  const references = stories.flatMap((xml) => xml ? elements(xml, 'commentReference').map((element) => value(element, 'id')) : []);
  expect(distinct(references)).toBe(true);
  const comments = elements((await archive.getFile('word/comments.xml'))!, 'comment');
  expect(comments.map((comment) => value(comment, 'id'))).toEqual(expect.arrayContaining(references));
  expect(distinct(comments.map((comment) => value(comment, 'id')))).toBe(true);
  const xml = (await archive.getFile(story))!;
  for (const [project, source] of [[acceptAllChanges, revised], [rejectAllChanges, original]] as const) {
    const sourceArchive = await DocxArchive.load(source);
    expect(await reading(archive, project(xml))).toBe(await reading(sourceArchive, (await sourceArchive.getFile(story))!));
  }
  return { archive, references, comments, changes };
}

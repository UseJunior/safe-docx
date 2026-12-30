import { DocxArchive, OOXML } from '@usejunior/docx-core';
import { buildDocxWithAncillaryParts } from '@usejunior/docx-core/testing';
import { compareDocuments } from '../index.js';
import { acceptAllChanges, rejectAllChanges } from '../tagged/trackChangesAcceptorAst.js';
import { elements, p, run, value } from './commentedDocuments.js';

/** Documents with styles in every part that can name one, and a check of the styles in their redlines. */

const { W_NS, R_NS } = OOXML;

type StyleType = 'paragraph' | 'character' | 'table' | 'numbering';
export const style = (type: StyleType, id: string, name: string, inner = '') =>
  `<w:style w:type="${type}" w:styleId="${id}"><w:name w:val="${name}"/>${inner}</w:style>`;
export const styled = (id: string, content: string) => p(`<w:pPr><w:pStyle w:val="${id}"/></w:pPr>${content}`);
export const runIn = (id: string, text: string) => `<w:r><w:rPr><w:rStyle w:val="${id}"/></w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`;
export const styledTable = (id: string, text: string) =>
  `<w:tbl><w:tblPr><w:tblStyle w:val="${id}"/><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid><w:gridCol w:w="5000"/></w:tblGrid>`
  + `<w:tr><w:tc><w:tcPr><w:tcW w:w="5000" w:type="dxa"/></w:tcPr>${p(run(text))}</w:tc></w:tr></w:tbl>`;

interface Stories { header?: string; footer?: string; footnotes?: string; endnotes?: string; comments?: string; numbering?: string }
const ROOTS: Record<keyof Stories, string> = {
  header: 'hdr', footer: 'ftr', footnotes: 'footnotes', endnotes: 'endnotes', comments: 'comments', numbering: 'numbering',
};

export function buildStyled(bodyXml: string, stylesXml: string, stories: Stories = {}): Promise<Buffer> {
  const parts = [
    { name: 'styles', xml: `<w:styles xmlns:w="${W_NS}">${stylesXml}</w:styles>` },
    ...(Object.entries(stories) as Array<[keyof Stories, string]>).map(([name, xml]) =>
      ({ name, xml: `<w:${ROOTS[name]} xmlns:w="${W_NS}">${xml}</w:${ROOTS[name]}>` })),
  ];
  const references = (['header', 'footer'] as const).filter((name) => stories[name] !== undefined)
    .map((name) => `<w:${name}Reference w:type="default" r:id="rId_${name}"/>`).join('');
  return buildDocxWithAncillaryParts({
    bodyXml, sectPrXml: `<w:sectPr>${references}</w:sectPr>`,
    relationships: parts.map(({ name }) => ({ id: `rId_${name}`, type: `${R_NS}/${name}`, target: `${name}.xml` })),
    parts: parts.map(({ name, xml }) => ({
      path: `word/${name}.xml`, xml,
      contentType: `application/vnd.openxmlformats-officedocument.wordprocessingml.${name}+xml`,
    })),
  });
}

const REFERENCES = ['pStyle', 'rStyle', 'tblStyle'];
const STORIES = ['document', 'header', 'footer', 'footnotes', 'endnotes', 'comments'].map((name) => `word/${name}.xml`);
export const CHANGES = ['ins', 'del', 'moveFrom', 'moveTo', 'pPrChange', 'rPrChange', 'tblPrChange'];

export async function storiesOf(document: Uint8Array): Promise<{ archive: DocxArchive; stories: Map<string, string>; names: Map<string, string> }> {
  const archive = await DocxArchive.load(document);
  const stories = new Map<string, string>();
  for (const path of STORIES) {
    const xml = await archive.getFile(path);
    if (xml) stories.set(path, xml);
  }
  const names = new Map(elements((await archive.getStylesXml())!, 'style').map((element) =>
    [value(element, 'styleId')!, value(elements(element.toString(), 'name')[0]!, 'val')!]));
  return { archive, stories, names };
}

/** The text of each story with the names of its styles before the words they apply to. */
function reading(xml: string, names: ReadonlyMap<string, string>): string {
  let last = '';
  return elements(xml, 'p', 'r', 't', ...REFERENCES).map((element) => {
    if (element.localName === 'p') { last = ''; return '\n'; }
    if (element.localName === 't') return element.textContent;
    if (element.localName !== 'r') {
      const name = `<${names.get(value(element, 'val')!) ?? `undefined ${value(element, 'val')}`}>`;
      if (element.localName !== 'rStyle') return name;
      const repeated = name === last;
      last = name;
      return repeated ? '' : name;
    }
    if (!elements(element.toString(), 'rStyle').length) last = '';
    return '';
  }).join('');
}

/**
 * Compare. The redline refers to no style that it does not define, and each
 * projection has the text of its input with the same styles, by name.
 */
export async function compareStyled(original: Buffer, revised: Buffer) {
  const result = await compareDocuments(original, revised, { author: 'Comparison', date: new Date('2026-01-01T00:00:00Z'), revisionFidelity: true });
  const redline = await storiesOf(result.document);
  const [before, after] = [await storiesOf(original), await storiesOf(revised)];
  const undefinedIds = [...redline.stories.values()].flatMap((xml) => elements(xml, ...REFERENCES))
    .map((element) => value(element, 'val')!).filter((id) => !redline.names.has(id));
  const project = ({ stories, names }: typeof redline, resolve: (xml: string) => string) =>
    Object.fromEntries([...stories].filter(([path]) => path !== 'word/comments.xml').map(([path, xml]) => [path, reading(resolve(xml), names)]));
  return {
    result,
    undefinedIds,
    changes: [...redline.stories].flatMap(([path, xml]) => elements(xml, ...CHANGES).map(({ localName }) => `${path} ${localName}`)),
    styleChanges: (result.unrepresentedChanges ?? []).filter(({ scope }) => scope === 'style')
      .map(({ kind, style: found }) => `${kind} ${found!.styleId} ${found!.elements.join(' ')}`),
    redline,
    rejected: project(redline, rejectAllChanges), original: project(before, rejectAllChanges),
    accepted: project(redline, acceptAllChanges), revised: project(after, acceptAllChanges),
  };
}

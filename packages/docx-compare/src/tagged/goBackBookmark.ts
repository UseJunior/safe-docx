import { XMLSerializer } from '@xmldom/xmldom';
import { type DocxArchive, OOXML, parseXml } from '@usejunior/docx-core';
import { rethrowIfAborting } from '../errors.js';
import { relationshipsPartPath } from './picturePayload.js';
import { revisionStoryPartPaths } from './revisionMarkup.js';

/** The hidden bookmark that Word writes on save where the last edit was, for Shift+F5. */
export const GO_BACK_BOOKMARK = '_GoBack';

const GO_BACK_START = new RegExp(`<(?:[^\\s<>/:]+:)?bookmarkStart\\s[^<]*?["']${GO_BACK_BOOKMARK}["']`, 'u');
const TRACKED_WRAPPERS = new Set(['ins', 'del', 'moveFrom', 'moveTo']);

/**
 * The attributes that can lead to a bookmark: of a link (`w:anchor`,
 * `w:docLocation`, a VML shape's `href`), a simple field (`w:instr`), a
 * relationship (`Target`) and a linked document property (`linkTarget`).
 */
const LEADING_ATTRIBUTES = new Set(['anchor', 'docLocation', 'href', 'instr', 'Target', 'linkTarget']);

/** Word finds a bookmark in any case. A longer name counts too: in doubt the bookmark stays. */
const namesGoBack = (value: string): boolean => value.toLowerCase().includes(GO_BACK_BOOKMARK.toLowerCase());

function isInside(node: Node, wrappers: readonly string[]): boolean {
  for (let parent = node.parentNode; parent; parent = parent.parentNode) {
    if (wrappers.includes((parent as Element).localName ?? '')) return true;
  }
  return false;
}

/** Whether a field, a link or a linked property in the part leads to the bookmark. */
function refersToGoBack(part: Document): boolean {
  const codes: Element[] = [];
  for (const element of Array.from(part.getElementsByTagNameNS('*', '*'))) {
    if (element.localName === 'instrText' || element.localName === 'delInstrText') codes.push(element);
    if (Array.from(element.attributes).some(({ localName, value }) =>
      LEADING_ATTRIBUTES.has(localName ?? '') && namesGoBack(value))) return true;
  }
  // One code can be in several runs, and a tracked change can stand between two of them.
  return [[], ['del', 'moveFrom'], ['ins', 'moveTo']].some((left) =>
    namesGoBack(codes.filter((code) => !isInside(code, left)).map(({ textContent }) => textContent).join('')));
}

/** The part, or undefined if it is not XML: the comparison reports that. */
function parsed(xml: string): Document | undefined {
  try {
    return parseXml(xml);
  } catch (error) {
    rethrowIfAborting(error);
    return undefined;
  }
}

/** The paths of the story parts; none if the main relationships are not XML, which the comparison reports. */
async function storyPaths(archive: DocxArchive): Promise<string[]> {
  try {
    return await revisionStoryPartPaths(archive);
  } catch (error) {
    rethrowIfAborting(error);
    return [];
  }
}

async function anyPartRefersToGoBack(archive: DocxArchive, stories: readonly string[]): Promise<boolean> {
  for (const path of [...stories.flatMap((story) => [story, relationshipsPartPath(story)]), 'docProps/custom.xml']) {
    const xml = await archive.getFile(path);
    const part = xml ? parsed(xml) : undefined;
    if (part && refersToGoBack(part)) return true;
  }
  return false;
}

/** An id as a number, as `007` and `7` are one id. */
function numericId(mark: Element): number | string {
  const id = mark.getAttributeNS(OOXML.W_NS, 'id')?.trim() ?? '';
  return /^[+-]?\d+$/u.test(id) ? Number(id) : id;
}

/**
 * The start and end marks of the bookmark in one part. An end has only the id
 * of its start. An id that no other bookmark has goes with every mark that
 * has it, so that no start or end is left alone. Where another bookmark has
 * it too, only a start directly followed by its end goes, and an incomplete
 * or unclear pair stays as it is.
 */
function goBackMarks(part: Document): Element[] {
  const byId = new Map<number | string, Element[]>();
  for (const mark of Array.from(part.getElementsByTagNameNS(OOXML.W_NS, '*'))) {
    if (mark.localName !== 'bookmarkStart' && mark.localName !== 'bookmarkEnd') continue;
    const id = numericId(mark);
    byId.set(id, [...byId.get(id) ?? [], mark]);
  }
  const isGoBack = (mark: Element) => mark.getAttributeNS(OOXML.W_NS, 'name') === GO_BACK_BOOKMARK;
  return [...byId.values()].flatMap((marks) => {
    const starts = marks.filter(({ localName }) => localName === 'bookmarkStart');
    if (!starts.some(isGoBack)) return [];
    if (starts.every(isGoBack)) return marks;
    let open = 0;
    return marks.flatMap((mark, index) => {
      const next = marks[index + 1];
      const isPair = open === 0 && isGoBack(mark) && next?.localName === 'bookmarkEnd';
      open = Math.max(0, open + (mark.localName === 'bookmarkStart' ? 1 : -1));
      return isPair ? [mark, next!] : [];
    });
  });
}

/** Remove the marks, and each tracked change of the document itself that held nothing else. */
function removeMarks(marks: readonly Element[]): void {
  for (const mark of marks) {
    let emptied = mark.parentNode as Element | null;
    emptied?.removeChild(mark);
    while (emptied?.namespaceURI === OOXML.W_NS && TRACKED_WRAPPERS.has(emptied.localName) &&
      !Array.from(emptied.childNodes).some(({ nodeType }) => nodeType === 1)) {
      const outer = emptied.parentNode as Element | null;
      outer?.removeChild(emptied);
      emptied = outer;
    }
  }
}

/**
 * Take Word's `_GoBack` bookmark out of both documents, in every story part,
 * and return for each whether it had one. The bookmark says where somebody
 * last typed and nothing about the document, but a tracked change of it alone
 * makes LibreOffice drop an empty paragraph on Accept All or Reject All.
 *
 * Its two marks can stand in different paragraphs, between blocks or in table
 * cells. Taken out before anything is aligned, they need no rule in any later
 * step. That differs from `wordSaveMarkers.ts`, whose markers stay in the tree
 * and are written back.
 *
 * If a field or a link in either document leads to the bookmark, it is a
 * target like any other and both documents stay as they are. Other hidden
 * bookmarks (`_Ref…`, `_Toc…`) are never touched. A part that is not XML is
 * left for the comparison to report.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.6.1
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.6.2
 * @see https://github.com/UseJunior/safe-docx/issues/2116
 */
export async function removeGoBackBookmarks(archives: readonly DocxArchive[]): Promise<boolean[]> {
  const unchanged = archives.map(() => false);
  const documents = await Promise.all(archives.map(async (archive) => {
    const stories = await storyPaths(archive);
    const holders: Array<{ path: string; xml: string }> = [];
    for (const path of stories) {
      const xml = await archive.getFile(path);
      if (xml && GO_BACK_START.test(xml)) holders.push({ path, xml });
    }
    return { archive, stories, holders };
  }));
  if (documents.every(({ holders }) => holders.length === 0)) return unchanged;
  for (const { archive, stories } of documents) if (await anyPartRefersToGoBack(archive, stories)) return unchanged;
  return documents.map(({ archive, holders }) => {
    let hasChanged = false;
    for (const { path, xml } of holders) {
      const part = parsed(xml);
      const marks = part ? goBackMarks(part) : [];
      if (!part || marks.length === 0) continue;
      removeMarks(marks);
      archive.setFile(path, new XMLSerializer().serializeToString(part));
      hasChanged = true;
    }
    return hasChanged;
  });
}

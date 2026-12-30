import { XMLSerializer } from '@xmldom/xmldom';
import { type DocxArchive, OOXML, parseXml } from '@usejunior/docx-core';
import { rethrowIfAborting } from '../errors.js';
import { revisionStoryPartPaths } from './revisionMarkup.js';

/** The hidden bookmark that Word writes on save where the last edit was, for Shift+F5. */
export const GO_BACK_BOOKMARK = '_GoBack';

const GO_BACK_START = new RegExp(`<(?:[^\\s<>/:]+:)?bookmarkStart\\s[^<]*?["']${GO_BACK_BOOKMARK}["']`, 'u');
/** An attribute with the bookmark's name in its value. Word finds a bookmark in any case. */
const NAMING_ATTRIBUTE = new RegExp(
  `\\s(?:[^\\s=<>"'/:]+:)?([^\\s=<>"'/:]+)\\s*=\\s*(?:"[^"<]*?|'[^'<]*?)${GO_BACK_BOOKMARK}\\b`, 'giu');
const FIELD_CODE = /<(?:[^\s<>/:]+:)?(?:instrText|delInstrText)(?:\s[^<>]*)?>([^<]*)</gu;
const NAME = new RegExp(`${GO_BACK_BOOKMARK}\\b`, 'iu');
const TRACKED_WRAPPERS = new Set(['ins', 'del', 'moveFrom', 'moveTo']);

/** Whether a field, a link or a linked property leads to the bookmark. */
function refersToGoBack(xml: string): boolean {
  for (const [, attribute] of xml.matchAll(NAMING_ATTRIBUTE)) if (attribute !== 'name') return true;
  // One field code can be in several runs.
  return NAME.test(Array.from(xml.matchAll(FIELD_CODE), ([, code]) => code).join(''));
}

async function anyPartRefersToGoBack(archive: DocxArchive): Promise<boolean> {
  for (const path of archive.listFiles()) {
    if (/\.(?:xml|rels)$/iu.test(path) && refersToGoBack(await archive.getFile(path) ?? '')) return true;
  }
  return false;
}

/** The story parts that hold the bookmark. Nothing is parsed for a document without it. */
async function partsWithGoBack(archive: DocxArchive): Promise<Array<{ path: string; xml: string }>> {
  const parts: Array<{ path: string; xml: string }> = [];
  for (const path of archive.listFiles()) {
    const xml = /\.xml$/iu.test(path) ? await archive.getFile(path) : null;
    if (xml && GO_BACK_START.test(xml)) parts.push({ path, xml });
  }
  if (parts.length === 0) return parts;
  try {
    const stories = new Set(await revisionStoryPartPaths(archive));
    return parts.filter(({ path }) => stories.has(path));
  } catch (error) {
    // Relationships that are not XML: the comparison reports them.
    rethrowIfAborting(error);
    return [];
  }
}

/**
 * The start and end marks of the bookmark in one part. An end has only the id
 * of its start, so where another bookmark has that id too, a pair counts only
 * if it is clear which end belongs to it.
 */
function goBackMarks(part: Document): Element[] {
  const byId = new Map<string | null, Element[]>();
  for (const mark of Array.from(part.getElementsByTagNameNS(OOXML.W_NS, '*'))) {
    if (mark.localName !== 'bookmarkStart' && mark.localName !== 'bookmarkEnd') continue;
    const id = mark.getAttributeNS(OOXML.W_NS, 'id');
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
  const holders = await Promise.all(archives.map(partsWithGoBack));
  const unchanged = archives.map(() => false);
  if (holders.every((parts) => parts.length === 0)) return unchanged;
  for (const archive of archives) if (await anyPartRefersToGoBack(archive)) return unchanged;
  return archives.map((archive, index) => {
    let hasChanged = false;
    for (const { path, xml } of holders[index]!) {
      try {
        const part = parseXml(xml);
        const marks = goBackMarks(part);
        if (marks.length === 0) continue;
        removeMarks(marks);
        archive.setFile(path, new XMLSerializer().serializeToString(part));
        hasChanged = true;
      } catch (error) {
        rethrowIfAborting(error);
      }
    }
    return hasChanged;
  });
}

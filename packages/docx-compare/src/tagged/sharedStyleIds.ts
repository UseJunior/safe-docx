import { XMLSerializer } from '@xmldom/xmldom';
import { DocxArchive, OOXML, parseXml } from '@usejunior/docx-core';
import { rethrowIfAborting } from '../errors.js';
import { revisionStoryPartPaths } from './revisionMarkup.js';
import { wChild } from './styleDefinitionRevisions.js';

/**
 * Every element that names a style by its id in a story, the styles part or
 * the numbering part. Two more in the settings part are left alone: the
 * comparison does not read them, and the redline has the revised settings. A
 * glossary document has styles of its own.
 */
const STYLE_REFERENCES = ['pStyle', 'rStyle', 'tblStyle', 'basedOn', 'next', 'link', 'styleLink', 'numStyleLink'];
/** The start tag of a style or of a reference to one, with any prefix. */
const STYLE_MARKUP = new RegExp(`<(?:[^\\s<>/:]+:)?(?:style|${STYLE_REFERENCES.join('|')})\\s`, 'u');

/** The elements that name a style in a story, with its type. */
const STORY_REFERENCES = { pStyle: 'paragraph', rStyle: 'character', tblStyle: 'table' };

/** The type and id of each style that the stories of a document name, in text, in old formatting and in deleted text. */
export async function namedStyles(archive: DocxArchive): Promise<Set<string>> {
  const named = new Set<string>();
  for (const path of await revisionStoryPartPaths(archive)) {
    const xml = await archive.getFile(path);
    // A part without styles can be broken and unused.
    if (!xml || !STYLE_MARKUP.test(xml)) continue;
    const part = parseXml(xml);
    for (const [name, type] of Object.entries(STORY_REFERENCES)) {
      for (const element of Array.from(part.getElementsByTagNameNS(OOXML.W_NS, name))) {
        named.add(`${type} ${element.getAttributeNS(OOXML.W_NS, 'val') ?? ''}`);
      }
    }
  }
  return named;
}

interface Style {
  id: string;
  type: string;
  basedOn: string | undefined;
  /** Its type and name; undefined without a name. */
  name: string | undefined;
}

const readStyles = (xml: string): Style[] => Array.from(parseXml(xml).getElementsByTagNameNS(OOXML.W_NS, 'style')).map((style) => {
  const name = wChild(style, 'name')?.getAttributeNS(OOXML.W_NS, 'val');
  const type = style.getAttributeNS(OOXML.W_NS, 'type') || 'paragraph';
  return {
    type,
    basedOn: wChild(style, 'basedOn')?.getAttributeNS(OOXML.W_NS, 'val') ?? undefined,
    id: style.getAttributeNS(OOXML.W_NS, 'styleId') ?? '',
    name: name ? `${type} ${name}` : undefined,
  };
});

/** Each value of `key` with the style that has it; null when several do. */
function indexBy(styles: readonly Style[], key: keyof Style): Map<string | undefined, Style | null> {
  const index = new Map<string | undefined, Style | null>();
  for (const style of styles) index.set(style[key], index.has(style[key]) ? null : style);
  return index;
}

/**
 * The new id of each original style that needs one. A style of both documents
 * gets the revised id. Whatever has that id in the original gives it up for one
 * that neither document defines: another style, or text that names an undefined
 * style. So does a style of the original whose id means something else in the
 * revised document: a style of another type, or no style although text or
 * another style names it (`named`). The redline can then define the
 * style without a change to what the revised document shows.
 */
function styleIdChanges(original: readonly Style[], revised: readonly Style[], named: ReadonlySet<string>): Map<string, string> {
  const [originalIds, revisedIds] = [indexBy(original, 'id'), indexBy(revised, 'id')];
  const [originalNames, revisedNames] = [indexBy(original, 'name'), indexBy(revised, 'name')];
  const changes = new Map<string, string>();
  for (const style of original) {
    const partner = style.name === undefined ? undefined : revisedNames.get(style.name);
    // An id or a name that a document has twice does not tell which style is meant.
    if (!partner || partner.id === style.id || !originalNames.get(style.name) || !originalIds.get(style.id) ||
      !revisedIds.get(partner.id) || originalIds.get(partner.id) === null) continue;
    changes.set(style.id, partner.id);
  }
  const claimed = new Set(changes.values());
  for (const { id, type } of original) {
    const other = revisedIds.get(id);
    if (originalIds.get(id) && (other ? other.type !== type : other === undefined && named.has(`${type} ${id}`))) claimed.add(id);
  }
  for (const id of claimed) {
    if (changes.has(id)) continue;
    let free = `${id}_original`;
    while (originalIds.has(free) || revisedIds.has(free)) free += '_';
    changes.set(id, free);
  }
  return changes;
}

/** Change the ids where a part defines or names a style, and return whether it does. */
function applyStyleIds(part: Document, changes: ReadonlyMap<string, string>): boolean {
  let hasChanged = false;
  for (const [localName, attribute] of [['style', 'styleId'], ...STYLE_REFERENCES.map((name) => [name, 'val'])] as Array<[string, string]>) {
    for (const element of Array.from(part.getElementsByTagNameNS(OOXML.W_NS, localName))) {
      const id = element.getAttributeNodeNS(OOXML.W_NS, attribute);
      const change = id && changes.get(id.value);
      if (!change) continue;
      id.value = change;
      hasChanged = true;
    }
  }
  return hasChanged;
}

/**
 * The original with the style ids of the revised document; the same buffer when
 * no id has to change. A style is the same style when its type and its name
 * are the same: the id only links a reference to it, and Word can write
 * another one for a built-in style, for example in another interface language.
 *
 * The redline has the styles of the revised document, so a reference that
 * comes from the original finds its style there only by the revised id. A style
 * that only the original has is added later (`defineOriginalOnlyStyles`). Every
 * step that reads the original has to read this one.
 *
 * Names are compared as they are written, and aliases are not read. A part
 * that is not XML leaves the original as it is, for the comparison to report.
 *
 * `archives` are the two documents if they are open already; the first may be
 * changed.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.7.4.17
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.1.27
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.2.29
 * @conformance ECMA-376 edition 5, Part 1 § 17.9.23
 * @see https://github.com/UseJunior/safe-docx/issues/2156
 */
export async function withRevisedStyleIds(
  original: Buffer,
  revised: Buffer,
  archives?: readonly [DocxArchive, DocxArchive],
): Promise<Buffer> {
  const [archive, revisedArchive] = archives ?? await Promise.all([DocxArchive.load(original), DocxArchive.load(revised)]);
  const [stylesXml, revisedStylesXml] = await Promise.all([archive.getStylesXml(), revisedArchive.getStylesXml()]);
  if (!stylesXml || !revisedStylesXml || stylesXml === revisedStylesXml) return original;
  try {
    const [styles, revisedStyles] = [readStyles(stylesXml), readStyles(revisedStylesXml)];
    const revisedIds = new Set(revisedStyles.map(({ id }) => id));
    const named = new Set(styles.every(({ id }) => revisedIds.has(id)) ? [] : [
      ...await namedStyles(revisedArchive), ...revisedStyles.map(({ type, basedOn }) => `${type} ${basedOn}`),
    ]);
    const changes = styleIdChanges(styles, revisedStyles, named);
    if (changes.size === 0) return original;
    const stylesPath = await archive.mainDocumentRelatedPartPath('styles') ?? 'word/styles.xml';
    const numberingPath = await archive.mainDocumentRelatedPartPath('numbering') ?? 'word/numbering.xml';
    for (const path of new Set([stylesPath, numberingPath, ...await revisionStoryPartPaths(archive)])) {
      const xml = await archive.getFile(path);
      // A part without styles can be broken and unused.
      if (!xml || !STYLE_MARKUP.test(xml)) continue;
      const part = parseXml(xml);
      if (applyStyleIds(part, changes)) archive.setFile(path, new XMLSerializer().serializeToString(part));
    }
    return await archive.save();
  } catch (error) {
    rethrowIfAborting(error);
    return original;
  }
}

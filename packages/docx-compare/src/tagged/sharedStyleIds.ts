import { DocxArchive, parseXml } from '@usejunior/docx-core';
import { rethrowIfAborting } from '../errors.js';
import { LazyArchiveXml } from './auxiliaryIdCollision.js';
import { revisionStoryPartPaths } from './revisionMarkup.js';
import { wChild } from './styleDefinitionRevisions.js';

/**
 * Every element that names a style by its id in a story, the styles part or
 * the numbering part. Two more in the settings part are left alone: the
 * comparison does not read them, and the redline has the revised settings. A
 * glossary document has styles of its own.
 */
const STYLE_REFERENCES = [
  'w:pStyle', 'w:rStyle', 'w:tblStyle', 'w:basedOn', 'w:next', 'w:link', 'w:styleLink', 'w:numStyleLink',
];

interface Style {
  id: string;
  /** Its type and name; undefined without a name. */
  name: string | undefined;
}

const readStyles = (xml: string): Style[] => Array.from(parseXml(xml).getElementsByTagName('w:style')).map((style) => {
  const name = wChild(style, 'name')?.getAttribute('w:val');
  return {
    id: style.getAttribute('w:styleId') ?? '',
    name: name ? `${style.getAttribute('w:type') || 'paragraph'} ${name}` : undefined,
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
 * gets the revised id. Another original style that has that id gives it up for
 * one that neither document uses.
 */
function styleIdChanges(original: readonly Style[], revised: readonly Style[]): Map<string, string> {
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
  for (const id of [...changes.values()]) {
    if (!originalIds.has(id) || changes.has(id)) continue;
    let free = `${id}_original`;
    while (originalIds.has(free) || revisedIds.has(free)) free += '_';
    changes.set(id, free);
  }
  return changes;
}

/**
 * The original with the style ids of the revised document; the same buffer when
 * no id has to change. A style is the same style when its type and its name
 * are the same: the id only links a reference to it, and Word can write
 * another one for a built-in style, for example in another interface language.
 *
 * The redline has the styles part of the revised document, so a reference that
 * comes from the original finds its style there only by the revised id. Every
 * step that reads the original has to read this one.
 *
 * Names are compared as they are written, and aliases are not read. A part
 * that is not XML leaves the original as it is, for the comparison to report.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.7.4.17
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.1.27
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.2.29
 * @conformance ECMA-376 edition 5, Part 1 § 17.9.23
 * @see https://github.com/UseJunior/safe-docx/issues/2156
 */
export async function withRevisedStyleIds(original: Buffer, revised: Buffer): Promise<Buffer> {
  const [archive, revisedArchive] = await Promise.all([DocxArchive.load(original), DocxArchive.load(revised)]);
  const [stylesXml, revisedStylesXml] = await Promise.all([archive.getStylesXml(), revisedArchive.getStylesXml()]);
  if (!stylesXml || !revisedStylesXml || stylesXml === revisedStylesXml) return original;
  try {
    const changes = styleIdChanges(readStyles(stylesXml), readStyles(revisedStylesXml));
    if (changes.size === 0) return original;
    const stylesPath = await archive.mainDocumentRelatedPartPath('styles') ?? 'word/styles.xml';
    const numberingPath = await archive.mainDocumentRelatedPartPath('numbering') ?? 'word/numbering.xml';
    for (const path of new Set([stylesPath, numberingPath, ...await revisionStoryPartPaths(archive)])) {
      const xml = await archive.getFile(path);
      if (!xml) continue;
      const part = new LazyArchiveXml(archive, path, xml);
      part.applyAttributeMap(['w:style'], 'w:styleId', changes);
      part.applyAttributeMap(STYLE_REFERENCES, 'w:val', changes);
      part.flush();
    }
    return await archive.save();
  } catch (error) {
    rethrowIfAborting(error);
    return original;
  }
}

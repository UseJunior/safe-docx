/**
 * Which differences the redline's list already names, for the fidelity check.
 *
 * The check refuses a redline whose Reject All is not the original. Where
 * `unrepresentedChanges` names the whole difference, the reader has it, so the
 * redline is given with the list instead. Each rule here reads the difference
 * again and excuses it only when nothing about it goes unnamed; anything else
 * is still refused.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/2160
 */

import { createHash, OOXML, parseXml, serializeXml, type RevisionFidelityParts } from '@usejunior/docx-core';
import { XMLSerializer } from '@xmldom/xmldom';
import type { UnrepresentedChange } from '../compare-types.js';
import { withFieldsInOneForm } from './fieldForms.js';

const serializer = new XMLSerializer();
const DOCUMENT_PART = 'word/document.xml';

const childElementsOf = (element: Element): Element[] =>
  Array.from(element.childNodes).filter((node): node is Element => node.nodeType === 1);
const isWord = (element: Element, name: string): boolean =>
  element.namespaceURI === OOXML.W_NS && element.localName === name;

/** What the quoted words say, or what no reader sees. */
const WORDS = new Set(['p', 'r', 't', 'tab', 'cr', 'noBreakHyphen', 'bookmarkStart', 'bookmarkEnd', 'proofErr', 'lastRenderedPageBreak']);
/** What can hold words. */
const HOLDERS = new Set(['tbl', 'tr', 'tc', 'sdt', 'sdtContent', 'fldChar', 'instrText']);
/** Formatting and the properties of the holders; a control's are read for a data binding. */
const PROPERTIES = new Set(['pPr', 'rPr', 'tblPr', 'tblPrEx', 'tblGrid', 'trPr', 'tcPr', 'sdtPr', 'sdtEndPr']);

/**
 * What a header or footer holds: plain `words`, words `held` in a table, a
 * control or a field, or `more` than words can name, such as a picture, where
 * a link leads, a data binding that replaces the words, words that are hidden
 * and so quoted but not shown, or anything unknown.
 */
export type StoryContent = 'words' | 'held' | 'more';

/** Stands for the default formatting, which text has without naming a style. */
const DEFAULT_STYLE = '';

/** The styles of a styles part that hide text, themselves or through the style they are based on. */
export function hidingStyles(stylesXml: string | null): Set<string> {
  const hiding = new Set<string>();
  if (!stylesXml) return hiding;
  const document = parseXml(stylesXml);
  if (Array.from(document.getElementsByTagNameNS(OOXML.W_NS, 'docDefaults')).some((defaults) => hidesText(defaults, hiding))) {
    hiding.add(DEFAULT_STYLE);
  }
  const styles = Array.from(document.getElementsByTagNameNS(OOXML.W_NS, 'style')).map((style) => ({
    id: style.getAttributeNS(OOXML.W_NS, 'styleId'),
    basedOn: childElementsOf(style).find((child) => isWord(child, 'basedOn'))?.getAttributeNS(OOXML.W_NS, 'val'),
    isDefault: style.hasAttributeNS(OOXML.W_NS, 'default'),
    hides: style.getElementsByTagNameNS(OOXML.W_NS, 'vanish').length > 0,
  }));
  for (let size = -1; size !== hiding.size;) {
    size = hiding.size;
    for (const { id, basedOn, isDefault, hides } of styles) {
      if (!hides && !(basedOn && hiding.has(basedOn))) continue;
      if (id) hiding.add(id);
      if (isDefault) hiding.add(DEFAULT_STYLE);
    }
  }
  return hiding;
}

/** Whether properties hide text. One that turns hiding off counts too, which can only refuse more. */
function hidesText(properties: Element, styles: ReadonlySet<string>): boolean {
  return properties.getElementsByTagNameNS(OOXML.W_NS, 'vanish').length > 0 ||
    ['rStyle', 'pStyle', 'tblStyle'].some((name) => Array.from(properties.getElementsByTagNameNS(OOXML.W_NS, name))
      .some((style) => styles.has(style.getAttributeNS(OOXML.W_NS, 'val') ?? '')));
}

export function storyContent(storyXml: string, stylesThatHide: ReadonlySet<string> = new Set()): StoryContent {
  let content: StoryContent = stylesThatHide.has(DEFAULT_STYLE) ? 'more' : 'words';
  const visit = (element: Element): void => {
    const name = element.localName;
    const inWord = element.namespaceURI === OOXML.W_NS;
    if (inWord && PROPERTIES.has(name)) {
      if (element.getElementsByTagNameNS(OOXML.W_NS, 'dataBinding').length > 0 || hidesText(element, stylesThatHide)) content = 'more';
      return;
    }
    // A line break is in the quoted words; a page or column break is not.
    if (inWord && name === 'br' && !element.getAttributeNS(OOXML.W_NS, 'type')) return;
    if (inWord && HOLDERS.has(name)) content = content === 'words' ? 'held' : content;
    else if (!inWord || !WORDS.has(name)) content = 'more';
    childElementsOf(element).forEach(visit);
  };
  childElementsOf(parseXml(withFieldsInOneForm(storyXml)).documentElement).forEach(visit);
  return content;
}

/**
 * Whether two texts say everything that differs between what the original has
 * and what Reject All shows. That holds where both are plain words. It also
 * holds where the original has no header or footer, or a blank one: nothing of
 * it is lost, and the words name the added one with whatever holds them.
 */
export function differsOnlyInWords(
  expected: { text: string; content: StoryContent },
  actual: { content: StoryContent },
): boolean {
  return expected.content === 'words' && (actual.content === 'words' || (expected.text === '' && actual.content === 'held'));
}

/** The name the fidelity check gives a header or footer of a section. */
export function storySlotKey(slot: { sectionOrdinal: number; kind: string; role: string }): string {
  return `section[${slot.sectionOrdinal}]/${slot.kind}/${slot.role}`;
}

/** A control property that decides the words Word shows, whatever the redline holds. */
const DECIDES_WORDS = new Set(['dataBinding']);

/** One text for each property of a control, whatever their order. */
function controlProperties(properties: Element): Map<string, string> {
  const result = new Map<string, string>();
  for (const property of childElementsOf(properties)) {
    const name = property.nodeName;
    result.set(name, (result.get(name) ?? '') + createHash('sha256').update(serializer.serializeToString(property)).digest('hex'));
  }
  return result;
}

/** The names of the properties that differ between two `w:sdtPr`, sorted. */
export function changedControlProperties(original: Element, revised: Element): string[] {
  const [before, after] = [controlProperties(original), controlProperties(revised)];
  return [...new Set([...before.keys(), ...after.keys()])].filter((name) => before.get(name) !== after.get(name)).sort();
}

/** Each control of the main story by its `w:id`, or null for an id that two controls carry. */
function controlPropertiesById(document: Document): Map<string, Element | null> {
  const controls = new Map<string, Element | null>();
  for (const properties of Array.from(document.getElementsByTagNameNS(OOXML.W_NS, 'sdtPr'))) {
    const id = childElementsOf(properties).find((child) => isWord(child, 'id'))?.getAttributeNS(OOXML.W_NS, 'val');
    if (id) controls.set(id, controls.has(id) ? null : properties);
  }
  return controls;
}

/**
 * The redline with the properties of each listed control of the main story put
 * back to the original's, when the entry names every property that differs.
 * The rest of the control, and so its words, is still checked.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.5.2.38
 */
export function withOriginalControlProperties(
  output: RevisionFidelityParts,
  source: RevisionFidelityParts,
  listed: readonly UnrepresentedChange[],
): RevisionFidelityParts {
  const named = listed.flatMap(({ scope, kind, contentControl }) =>
    scope === 'contentControl' && kind === 'changed' && contentControl?.element === 'sdtPr' &&
    contentControl.story === undefined && contentControl.id !== undefined && contentControl.properties !== undefined
      ? [{ id: contentControl.id, properties: contentControl.properties }] : []);
  const [outputXml, sourceXml] = [output[DOCUMENT_PART], source[DOCUMENT_PART]];
  if (named.length === 0 || !outputXml || !sourceXml) return output;
  const document = parseXml(outputXml);
  const shown = controlPropertiesById(document);
  const original = controlPropertiesById(parseXml(sourceXml));
  for (const { id, properties } of named) {
    const [was, is] = [original.get(id), shown.get(id)];
    if (!was || !is) continue;
    const changed = changedControlProperties(was, is);
    if (changed.some((name) => !properties.includes(name) || DECIDES_WORDS.has(name.split(':').at(-1)!))) continue;
    is.parentNode!.replaceChild(document.importNode(was, true), is);
  }
  return { ...output, [DOCUMENT_PART]: serializeXml(document) };
}

/** Whether an entry holds only blank paragraphs and, for a separator, its line. */
function isWordless(entry: Element, line: string): boolean {
  return childElementsOf(entry).every((element) => element.namespaceURI === OOXML.W_NS &&
    (element.localName === 'pPr' || element.localName === 'rPr' ||
      (['p', 'r', line].includes(element.localName) && isWordless(element, line))));
}

/** Every footnotes or endnotes part of the package, whatever its path. */
function notesParts(parts: RevisionFidelityParts, kind: 'footnote' | 'endnote'): Document[] {
  const root = new RegExp(`<(?:[^\\s<>/:]+:)?${kind}s[\\s>/]`, 'u');
  return Object.entries(parts).filter(([path, xml]) => !path.startsWith('@binary:') && root.test(xml)).map(([, xml]) => parseXml(xml));
}

/**
 * The separators and continuation notices, by the check's names, whose
 * difference needs no words: neither document's entry of that type holds any,
 * and the entry is listed or is a notice, which shows nothing when it is blank.
 * The check names a notes part by its usual path wherever the package keeps it,
 * so every notes part of the package is read. That can only refuse more.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.18.33
 */
export function wordlessNoteSeparators(
  output: RevisionFidelityParts,
  source: RevisionFidelityParts,
  listed: readonly UnrepresentedChange[],
): Set<string> {
  const excused = new Set<string>();
  for (const kind of ['footnote', 'endnote'] as const) {
    const partPath = `word/${kind}s.xml`;
    for (const type of ['separator', 'continuationSeparator', 'continuationNotice'] as const) {
      const isListed = listed.some(({ noteSeparator }) => noteSeparator?.partPath === partPath && noteSeparator.type === type);
      if (!isListed && type !== 'continuationNotice') continue;
      const hasWords = [output, source].some((parts) =>
        notesParts(parts, kind).some((notes) => Array.from(notes.getElementsByTagNameNS(OOXML.W_NS, kind))
          .filter((entry) => entry.getAttributeNS(OOXML.W_NS, 'type') === type)
          .some((entry) => !isWordless(entry, type === 'continuationNotice' ? 'p' : type))));
      if (!hasWords) excused.add(`${partPath}#${type}`);
    }
  }
  return excused;
}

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
const RELATIONSHIPS_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const DOCUMENT_PART = 'word/document.xml';

const childElementsOf = (element: Element): Element[] =>
  Array.from(element.childNodes).filter((node): node is Element => node.nodeType === 1);
const isWord = (element: Element, name: string): boolean =>
  element.namespaceURI === OOXML.W_NS && element.localName === name;

/** Content that words cannot name, such as pictures, or that can replace them, such as a data binding. */
const NOT_WORDS = new Set(['drawing', 'pict', 'object', 'altChunk', 'subDoc', 'oMath', 'sym', 'footnoteReference', 'endnoteReference', 'dataBinding']);
/** What the quoted words already say, or what no reader sees. Every other element is part of the outline. */
const SAID_BY_WORDS = new Set(['p', 'r', 't', 'tab', 'cr', 'noBreakHyphen', 'bookmarkStart', 'bookmarkEnd', 'proofErr', 'lastRenderedPageBreak']);
/** Formatting, which this check leaves to others. */
const FORMATTING = new Set(['pPr', 'rPr', 'tblPr', 'tblPrEx', 'tblGrid', 'trPr', 'sdtEndPr']);
const isSaveId = (name: string): boolean => /^(?:rsid\w*|paraId|textId)$/u.test(name);

/** What a header or footer holds besides its words. */
export interface StoryStructure {
  /** Everything but plain text, in order: tables, controls, links, field instructions. */
  outline: string;
  /** Whether it holds something words cannot name, such as a picture. */
  holdsMoreThanWords: boolean;
}

export const NO_STRUCTURE: StoryStructure = { outline: '', holdsMoreThanWords: false };

export function storyStructure(storyXml: string): StoryStructure {
  const outline: string[] = [];
  let holdsMoreThanWords = false;
  const visit = (element: Element): void => {
    const name = element.localName;
    const inWord = element.namespaceURI === OOXML.W_NS;
    if (inWord && FORMATTING.has(name)) return;
    if (NOT_WORDS.has(name)) holdsMoreThanWords = true;
    if (inWord && (name === 'sdtPr' || name === 'tcPr')) {
      if (element.getElementsByTagNameNS(OOXML.W_NS, 'dataBinding').length > 0) holdsMoreThanWords = true;
      // Of a cell's properties only the merged cells are more than formatting.
      const said = name === 'sdtPr' ? [element]
        : childElementsOf(element).filter((child) => ['gridSpan', 'vMerge', 'hMerge'].includes(child.localName));
      outline.push(...said.map((node) => serializer.serializeToString(node)));
      return;
    }
    if (!inWord || !SAID_BY_WORDS.has(name)) {
      // A relationship id is only a name; the address it leads to is compared with the links.
      const attributes = Array.from(element.attributes)
        .filter(({ namespaceURI, prefix, localName }) => prefix !== 'xmlns' && localName !== 'xmlns' &&
          namespaceURI !== RELATIONSHIPS_NS && !isSaveId(localName))
        .map(({ localName, value }) => `${localName}=${value}`).sort();
      const text = name === 'instrText' ? (element.textContent ?? '').trim() : '';
      outline.push(`${name}:${attributes.join(' ')}:${text}`);
    }
    childElementsOf(element).forEach(visit);
  };
  childElementsOf(parseXml(withFieldsInOneForm(storyXml)).documentElement).forEach(visit);
  return { outline: outline.join('\n'), holdsMoreThanWords };
}

interface StoryContent {
  text: string;
  links: ReadonlyArray<{ text: string; address: string }>;
  structure: StoryStructure;
}

/**
 * Whether two texts say everything that differs between what the original has
 * and what Reject All shows. Where the original has no header or footer, or a
 * blank one, nothing of it is lost, and the words name the added one with the
 * table, control or field that holds them; where a link leads is not in the
 * words. Otherwise everything besides the words must be the same.
 */
export function differsOnlyInWords(expected: StoryContent, actual: StoryContent): boolean {
  if (expected.structure.holdsMoreThanWords || actual.structure.holdsMoreThanWords) return false;
  const addresses = ({ links }: StoryContent): string => JSON.stringify(links.map(({ text, address }) => [text, address]));
  if (addresses(expected) !== addresses(actual)) return false;
  const wasBlank = expected.text === '' && expected.structure.outline === '';
  return expected.structure.outline === actual.structure.outline ||
    (wasBlank && !actual.structure.outline.includes('hyperlink:'));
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

/** All that a separator or notice without words can hold. */
const WORDLESS = new Set(['p', 'r', 'separator', 'continuationSeparator', 'bookmarkStart', 'bookmarkEnd', 'proofErr', 'lastRenderedPageBreak']);

function isWordless(entry: Element): boolean {
  return childElementsOf(entry).every((element) => element.namespaceURI === OOXML.W_NS &&
    (element.localName === 'pPr' || element.localName === 'rPr' || (WORDLESS.has(element.localName) && isWordless(element))));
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
          .some((entry) => !isWordless(entry))));
      if (!hasWords) excused.add(`${partPath}#${type}`);
    }
  }
  return excused;
}

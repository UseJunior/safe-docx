import { XMLSerializer } from '@xmldom/xmldom';
import { DocxArchive, OOXML, parseXml } from '@usejunior/docx-core';
import { allocateRevisionId } from '@usejunior/docx-core/revisions';
import { childValue, keyed, pairAbstractDefinitions } from './numberingDefinitionRevisions.js';
import { namedStyles } from './sharedStyleIds.js';
import {
  adoptMarkupCompatibility, carryCompatibilityBindings, children, definitionRecordIdState, wChild,
} from './styleDefinitionRevisions.js';

const W = OOXML.W_NS;
const NUMBERING_PART = {
  partPath: 'word/numbering.xml',
  contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml',
  relationshipType: `${OOXML.R_NS}/numbering`,
};

const elementsOf = (root: Element, name: string): Element[] => Array.from(root.getElementsByTagNameNS(W, name));
const valueOf = (element: Element): string => (element.getAttributeNS(W, 'val') ?? '').trim();
const remove = (element: Element | undefined): void => { element?.parentNode?.removeChild(element); };
const styleKey = (style: Element): string => `${style.getAttributeNS(W, 'type') || 'paragraph'} ${style.getAttributeNS(W, 'styleId') ?? ''}`;

/** Each style by its type and id. When several have the same, the first one keeps the id (§ 17.7.4.17). */
function stylesByKey(root: Element): Map<string, Element> {
  const styles = new Map<string, Element>();
  for (const style of children(root)) {
    if (style.namespaceURI === W && style.localName === 'style' && !styles.has(styleKey(style))) styles.set(styleKey(style), style);
  }
  return styles;
}

/** The names and aliases of a style, without case, as Word reads the names of its own styles. */
const namesOf = (style: Element): string[] => ['name', 'aliases']
  .flatMap((element) => (childValue(style, element) ?? '').toLowerCase().split(',')).map((name) => name.trim()).filter(Boolean);

/** A style and the styles it is based on. */
function* inheritance(styles: ReadonlyMap<string, Element>, style: Element): Generator<Element> {
  const seen = new Set<Element>();
  for (let next: Element | undefined = style; next && !seen.has(next);) {
    seen.add(next);
    yield next;
    const base = childValue(next, 'basedOn');
    next = base === undefined ? undefined : styles.get(`${styleKey(next).split(' ')[0]} ${base}`);
  }
}

/** The list definitions of the original that copied styles need, added to those of the redline. */
class NumberingCopies {
  readonly added: Element[] = [];
  readonly #originalNums: Map<string, Element | null>;
  readonly #originalAbstracts: Map<string, Element | null>;
  readonly #nums: Map<string, Element | null>;
  readonly #abstracts: Map<string, Element | null>;
  /** The redline's definition of each list of the original that both documents have. */
  readonly #shared: Map<string, string>;
  /** The ids of the styles that a level of the redline is linked to. */
  readonly #linked: Set<string>;
  /** The new id of each copy, by what it was made from. */
  readonly #copies = new Map<string, string>();

  constructor(original: Element, readonly root: Element) {
    this.#originalNums = keyed(original, 'num', 'numId');
    this.#originalAbstracts = keyed(original, 'abstractNum', 'abstractNumId');
    this.#nums = keyed(root, 'num', 'numId');
    this.#abstracts = keyed(root, 'abstractNum', 'abstractNumId');
    this.#shared = new Map([...pairAbstractDefinitions(this.#originalAbstracts, this.#abstracts)].map(([id, originalId]) => [originalId, id]));
    this.#linked = new Set(elementsOf(root, 'pStyle').map(valueOf));
  }

  /**
   * The `w:numId` in the redline for a list that a style of the original
   * names; `0`, for no list, when the original does not define it. `styleIds`
   * are the style and those it is based on.
   *
   * A list that both documents have is used as it is, so that the paragraphs
   * of the style are counted with the ones that stay. Word shows a style's
   * number only if the level is linked to no other style, so where the revised
   * list does not allow that, the original's list is copied.
   */
  numIdFor(numId: string, ilvl: string, styleIds: readonly string[]): string {
    const num = this.#originalNums.get(numId);
    const abstractId = num ? childValue(num, 'abstractNumId') : undefined;
    const abstract = abstractId === undefined ? undefined : this.#originalAbstracts.get(abstractId);
    if (!num || !abstract) return '0';
    const linkedStyle = (definition: Element): string | undefined => {
      const level = keyed(definition, 'lvl', 'ilvl').get(ilvl);
      return level ? childValue(level, 'pStyle') : undefined;
    };
    const sharedId = this.#shared.get(abstractId!);
    const link = sharedId === undefined ? undefined : linkedStyle(this.#abstracts.get(sharedId)!);
    const isShared = sharedId !== undefined && (link === linkedStyle(abstract) ||
      (link === undefined && !styleIds.some((id) => this.#linked.has(id))));
    const kept = this.#nums.get(numId);
    if (isShared && kept && childValue(kept, 'abstractNumId') === sharedId) return numId;
    const target = isShared ? sharedId : this.#copy(`abstractNum ${abstractId}`, abstract, 'abstractNumId', this.#abstracts);
    return this.#copy(`num ${numId} ${target}`, num, 'numId', this.#nums, (copy) =>
      wChild(copy, 'abstractNumId')!.setAttributeNS(W, 'w:val', target));
  }

  #copy(
    key: string, source: Element, idName: string, taken: Map<string, Element | null>, edit?: (copy: Element) => void,
  ): string {
    const existing = this.#copies.get(key);
    if (existing !== undefined) return existing;
    const copy = this.root.ownerDocument!.importNode(source, true) as Element;
    carryCompatibilityBindings(source, copy);
    const id = String([...taken.keys()].reduce((highest, held) => Math.max(highest, Number(held) || 0), 0) + 1);
    copy.setAttributeNS(W, `w:${idName}`, id);
    edit?.(copy);
    // Word ignores a change record here and LibreOffice crashes on one (#2035).
    // The picture of a bullet is not copied; the level has a text for it.
    for (const name of ['pPrChange', 'rPrChange', 'lvlPicBulletId']) elementsOf(copy, name).forEach(remove);
    // The identity of a list belongs to one definition.
    const nsid = childValue(copy, 'nsid')?.toUpperCase();
    if (nsid && [...taken.values()].some((other) => other && childValue(other, 'nsid')?.toUpperCase() === nsid)) remove(wChild(copy, 'nsid'));
    taken.set(id, copy);
    this.#copies.set(key, id);
    this.added.push(copy);
    // CT_Numbering holds the definitions, then the instances, then `w:numIdMacAtCleanup`.
    const later = source.localName === 'num' ? ['numIdMacAtCleanup'] : ['num', 'numIdMacAtCleanup'];
    this.root.insertBefore(copy, children(this.root).find((child) => later.includes(child.localName!)) ?? null);
    return id;
  }

  /** Keep in the copies only the links to copied styles that are numbered by that copy. */
  unlinkOtherStyles(copied: ReadonlySet<Element>, styles: ReadonlyMap<string, Element>): void {
    for (const copy of this.added) {
      for (const link of elementsOf(copy, 'styleLink')) if (!copied.has(styles.get(`numbering ${valueOf(link)}`)!)) remove(link);
      for (const link of elementsOf(copy, 'pStyle')) {
        const style = styles.get(`paragraph ${valueOf(link)}`);
        const numId = style && copied.has(style) ? [...inheritance(styles, style)]
          .map((base) => wChild(wChild(wChild(base, 'pPr'), 'numPr'), 'numId')).find((found) => found) : undefined;
        const num = numId && this.#nums.get(valueOf(numId));
        const isOwn = copy.localName === 'num' ? num === copy
          : num && childValue(num, 'abstractNumId') === copy.getAttributeNS(W, 'abstractNumId');
        if (!isOwn) remove(link);
      }
    }
  }
}

/**
 * Define in the redline the styles that only the original defines and that the
 * redline still uses: in deleted text, or in the formatting that Reject All
 * restores. Returns whether `redline` was changed.
 *
 * The redline has the styles part of the revised document. Without this step
 * such text names a style that does not exist, and then "no paragraph style
 * shall be applied" (§ 17.3.1.27). A copied style brings the styles that it is
 * based on and linked to, and its list. Nothing that the revised document
 * defines is changed, so kept and inserted text looks as it did:
 *
 * - A copy is never the default style of its type: "If this attribute is
 *   specified by multiple styles, then the last instance of a style with this
 *   property shall be used" (§ 17.7.4.17).
 * - The standard does not say what two styles with one name mean, so a copy
 *   whose name is taken gets `_original` after it, and no aliases.
 * - `w:next` is kept if the redline defines that style. It has no effect on
 *   text that exists.
 *
 * A copy looks as in the original, except for what it takes from a part or a
 * definition that both documents have and that differs: the document defaults,
 * a style that it is based on, or the theme.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.7.4.17
 * @conformance ECMA-376 edition 5, Part 1 § 17.3.1.27
 * @conformance ECMA-376 edition 5, Part 1 § 17.9.15
 * @conformance ECMA-376 edition 5, Part 1 § 17.9.23
 * @see https://github.com/UseJunior/safe-docx/issues/2156
 */
export async function defineOriginalOnlyStyles(
  original: DocxArchive,
  redline: DocxArchive,
  registerPart: (archive: DocxArchive, part: typeof NUMBERING_PART) => Promise<void>,
): Promise<boolean> {
  const [originalXml, redlineXml] = await Promise.all([original.getStylesXml(), redline.getStylesXml()]);
  if (!originalXml || !redlineXml || originalXml === redlineXml) return false;
  const [originalRoot, root] = [parseXml(originalXml).documentElement, parseXml(redlineXml).documentElement];
  const [originalStyles, styles] = [stylesByKey(originalRoot), stylesByKey(root)];
  if ([...originalStyles.keys()].every((key) => styles.has(key))) return false;
  const missing = [...await namedStyles(redline)].filter((key) => originalStyles.has(key) && !styles.has(key));
  if (missing.length === 0) return false;

  const numberingXml = await redline.getNumberingXml();
  const originalNumbering = parseXml(await original.getNumberingXml() ?? `<w:numbering xmlns:w="${W}"/>`).documentElement;
  const numbering = new NumberingCopies(originalNumbering, parseXml(numberingXml ?? `<w:numbering xmlns:w="${W}"/>`).documentElement);
  const copied = new Set<Element>();
  const names = new Set([...styles.values()].flatMap(namesOf));

  /** Copy a style if the redline lacks it. Returns whether the redline has the style that the original means. */
  const define = (key: string): boolean => {
    const source = originalStyles.get(key);
    if (!source || styles.has(key)) return source !== undefined;
    const style = root.ownerDocument!.importNode(source, true) as Element;
    carryCompatibilityBindings(source, style);
    styles.set(key, style);
    copied.add(style);
    root.appendChild(style);
    style.removeAttributeNS(W, 'default');
    if (namesOf(style).some((name) => names.has(name))) {
      remove(wChild(style, 'aliases'));
      const name = wChild(style, 'name');
      while (name && names.has(valueOf(name).toLowerCase())) name.setAttributeNS(W, 'w:val', `${valueOf(name)}_original`);
    }
    for (const name of namesOf(style)) names.add(name);
    const type = key.split(' ')[0]!;
    const [base, link] = [wChild(style, 'basedOn'), wChild(style, 'link')];
    if (base && !define(`${type} ${valueOf(base)}`)) remove(base);
    if (link) {
      const partner = `${type === 'paragraph' ? 'character' : 'paragraph'} ${valueOf(link)}`;
      // A style that the revised document defines is not linked back.
      if (!define(partner) || !copied.has(styles.get(partner)!)) remove(link);
    }
    const styleIds = [...inheritance(originalStyles, source)].map((ancestor) => ancestor.getAttributeNS(W, 'styleId') ?? '');
    for (const numId of elementsOf(style, 'numId')) {
      if (valueOf(numId) === '0') continue;
      const level = childValue(numId.parentNode as Element, 'ilvl') ?? '0';
      numId.setAttributeNS(W, 'w:val', numbering.numIdFor(valueOf(numId), level, styleIds));
    }
    return true;
  };
  missing.forEach(define);
  // A list can name styles itself; those can bring further lists.
  for (const copy of numbering.added) {
    for (const [name, type] of [['numStyleLink', 'numbering'], ['rStyle', 'character']] as const) {
      for (const reference of elementsOf(copy, name)) if (!define(`${type} ${valueOf(reference)}`)) remove(reference);
    }
  }
  numbering.unlinkOtherStyles(copied, styles);
  for (const style of copied) {
    const next = wChild(style, 'next');
    if (next && !(originalStyles.has(`paragraph ${valueOf(next)}`) && styles.has(`paragraph ${valueOf(next)}`))) remove(next);
  }

  const serializer = new XMLSerializer();
  const stylesPath = await redline.mainDocumentRelatedPartPath('styles') ?? 'word/styles.xml';
  adoptMarkupCompatibility(originalRoot, root, [...copied]);
  const records = [...copied].flatMap((style) => ['pPrChange', 'rPrChange'].flatMap((name) => elementsOf(style, name)));
  if (records.length > 0) {
    const state = await definitionRecordIdState(redline, stylesPath, root);
    for (const record of records) record.setAttributeNS(W, 'w:id', String(allocateRevisionId(state)));
  }
  redline.setFile(stylesPath, serializer.serializeToString(root.ownerDocument!));
  if (numbering.added.length > 0) {
    adoptMarkupCompatibility(originalNumbering, numbering.root, numbering.added);
    redline.setFile(await redline.mainDocumentRelatedPartPath('numbering') ?? NUMBERING_PART.partPath,
      serializer.serializeToString(numbering.root.ownerDocument!));
    if (numberingXml === null) await registerPart(redline, NUMBERING_PART);
  }
  return true;
}

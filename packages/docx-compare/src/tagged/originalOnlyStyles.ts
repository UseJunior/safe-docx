import { XMLSerializer } from '@xmldom/xmldom';
import { DocxArchive, OOXML, parseXml } from '@usejunior/docx-core';
import { allocateRevisionId } from '@usejunior/docx-core/revisions';
import { childValue, keyed, pairAbstractDefinitions } from './numberingDefinitionRevisions.js';
import { definitionPaths, referencesIn } from './sharedStyleIds.js';
import { revisionStoryPartPaths } from './revisionMarkup.js';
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
/** The elements that name a style in a story, with its type. */
const STORY_REFERENCES: Record<string, string> = { pStyle: 'paragraph', rStyle: 'character', tblStyle: 'table' };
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

/** `numId` or `ilvl` of a style, from the nearest style in its inheritance that has it. */
const numberingOf = (styles: ReadonlyMap<string, Element>, style: Element, name: string): string | undefined => [...inheritance(styles, style)]
  .map((base) => wChild(wChild(wChild(base, 'pPr'), 'numPr'), name)).flatMap((found) => (found ? [valueOf(found)] : []))[0];

/** The elements that decide which number a paragraph shows, with the start. */
const NUMBER_ELEMENTS = ['numFmt', 'lvlRestart', 'isLgl', 'lvlText'];

/**
 * What a level of `definition` shows in the instance `num`, which can replace the level or its start, the style it is
 * linked to, and whether the instance starts the count again.
 */
function levelIn(num: Element, definition: Element, ilvl: string): { numbers: string; link: string | undefined; restarts: boolean } {
  const override = keyed(num, 'lvlOverride', 'ilvl').get(ilvl);
  const level = wChild(override, 'lvl') ?? keyed(definition, 'lvl', 'ilvl').get(ilvl);
  const valueIn = (owner: Element | null | undefined, name: string) => (owner ? childValue(owner, name) : undefined);
  const numbers = (level ? NUMBER_ELEMENTS.flatMap((name) => elementsOf(level, name)) : [])
    .map((element) => `${element.localName} ${valueOf(element)} ${element.getAttributeNS(W, 'format')}`);
  const restart = valueIn(override, 'startOverride');
  return { numbers: [restart ?? valueIn(level, 'start'), ...numbers].join('\n'), link: valueIn(level, 'pStyle'), restarts: restart !== undefined };
}

/** The lists of one document. */
class Lists {
  readonly nums: Map<string, Element | null>;
  readonly abstracts: Map<string, Element | null>;

  constructor(readonly root: Element, readonly styles: ReadonlyMap<string, Element>) {
    this.nums = keyed(root, 'num', 'numId');
    this.abstracts = keyed(root, 'abstractNum', 'abstractNumId');
  }

  /** The id of the definition with the levels of `num`, which it can name through a numbering style. */
  definitionOf(num: Element | null | undefined): string | undefined {
    for (const seen = new Set<Element>(); num && !seen.has(num);) {
      seen.add(num);
      const id = childValue(num, 'abstractNumId') ?? '';
      const definition = this.abstracts.get(id);
      const link = definition ? childValue(definition, 'numStyleLink') : undefined;
      if (link === undefined) return definition ? id : undefined;
      const style = this.styles.get(`numbering ${link}`);
      num = style && this.nums.get(numberingOf(this.styles, style, 'numId') ?? '');
    }
    return undefined;
  }
}

/** The list definitions of the original that copied styles need, added to those of the redline. */
class NumberingCopies {
  readonly added: Element[] = [];
  /** The redline's definition of each list of the original that both documents have. */
  readonly #shared: Map<string, string>;
  /** The ids of the styles that a level of the redline is linked to. */
  readonly #linked: Set<string>;
  /** The ids that the redline defines or names. */
  readonly #taken: { num: Set<number>; abstractNum: Set<number> };
  /** The new id of each copy, by what it was made from. */
  readonly #copies = new Map<string, string>();

  /** `deepest` is the deepest level of each definition of the original at which the redline has text. */
  constructor(
    readonly original: Lists, readonly redline: Lists, namedNums: Iterable<string>, readonly deepest: ReadonlyMap<string | undefined, number>,
  ) {
    this.#shared = new Map([...pairAbstractDefinitions(original.abstracts, redline.abstracts)].map(([id, originalId]) => [originalId, id]));
    this.#linked = new Set(elementsOf(redline.root, 'pStyle').map(valueOf));
    this.#taken = {
      num: new Set([...redline.nums.keys(), ...namedNums].map(Number)),
      abstractNum: new Set([...redline.abstracts.keys(), ...elementsOf(redline.root, 'abstractNumId').map(valueOf)].map(Number)),
    };
  }

  /**
   * The `w:numId` in the redline for a list that a style of the original
   * names; `0`, for no list, when the original does not define it.
   *
   * A list that both documents have, with the same numbers down to the deepest
   * level in use, is used as it is, so that the paragraphs of the style are
   * counted with the ones that stay. Word shows a style's number only if the
   * level is linked to no other style, so where the revised list does not allow
   * that, or shows other numbers, the original's list is copied.
   */
  numIdFor(numId: string): string {
    const num = this.original.nums.get(numId);
    const definitionId = this.original.definitionOf(num);
    if (!num || definitionId === undefined) return '0';
    const definition = this.original.abstracts.get(definitionId)!;
    const sharedId = this.#shared.get(definitionId);
    const shared = sharedId === undefined ? undefined : this.redline.abstracts.get(sharedId);
    const levels = Array.from({ length: Math.min(8, this.deepest.get(definitionId) ?? 0) + 1 }, (_, level) => String(level));
    // A restart sets back the count that all instances share, so it matters only beside another instance.
    const isOneOfSeveral = [...this.original.nums.values()].filter((other) => this.original.definitionOf(other) === definitionId).length > 1;
    /** Whether an instance of the revised list shows the numbers of the original. */
    const fits = (instance: Element): boolean => shared !== undefined && shared !== null && levels.every((ilvl) => {
      const [before, after] = [levelIn(num, definition, ilvl), levelIn(instance, shared, ilvl)];
      if (before.restarts !== after.restarts && isOneOfSeveral) return false;
      if (before.numbers !== after.numbers || before.link === after.link) return before.numbers === after.numbers;
      const style = this.original.styles.get(`paragraph ${before.link}`);
      return after.link === undefined
        && !(style && [...inheritance(this.original.styles, style)].some((base) => this.#linked.has(base.getAttributeNS(W, 'styleId') ?? '')));
    });
    const kept = this.redline.nums.get(numId);
    if (kept && this.redline.definitionOf(kept) === sharedId && fits(kept)) return numId;
    const target = fits(num) ? sharedId! : this.#copy(`abstractNum ${definitionId}`, definition);
    return this.#copy(`num ${numId} ${target}`, num, target);
  }

  #copy(key: string, source: Element, target?: string): string {
    const existing = this.#copies.get(key);
    if (existing !== undefined) return existing;
    const { root, nums, abstracts } = this.redline;
    const copy = root.ownerDocument!.importNode(source, true) as Element;
    carryCompatibilityBindings(source, copy);
    const taken = this.#taken[target === undefined ? 'abstractNum' : 'num'];
    let free = 1;
    while (taken.has(free)) free++;
    taken.add(free);
    const id = String(free);
    copy.setAttributeNS(W, target === undefined ? 'w:abstractNumId' : 'w:numId', id);
    if (target !== undefined) wChild(copy, 'abstractNumId')!.setAttributeNS(W, 'w:val', target);
    // Word ignores a change record here and LibreOffice crashes on one (#2035).
    // The style of a list and the picture of a bullet are not copied.
    for (const name of ['pPrChange', 'rPrChange', 'lvlPicBulletId', 'styleLink']) elementsOf(copy, name).forEach(remove);
    // The identity of a list belongs to one definition.
    const nsid = childValue(copy, 'nsid')?.toUpperCase();
    if (nsid && [...abstracts.values()].some((other) => other && childValue(other, 'nsid')?.toUpperCase() === nsid)) remove(wChild(copy, 'nsid'));
    (target === undefined ? abstracts : nums).set(id, copy);
    this.#copies.set(key, id);
    this.added.push(copy);
    // CT_Numbering holds the definitions, then the instances, then `w:numIdMacAtCleanup`.
    const later = target === undefined ? ['num', 'numIdMacAtCleanup'] : ['numIdMacAtCleanup'];
    root.insertBefore(copy, children(root).find((child) => later.includes(child.localName!)) ?? null);
    return id;
  }

  /** Keep in the copies only the links to copied styles that are numbered by that copy. */
  unlinkOtherStyles(copied: ReadonlySet<Element>, styles: ReadonlyMap<string, Element>): void {
    for (const copy of this.added) {
      for (const link of elementsOf(copy, 'pStyle')) {
        const style = styles.get(`paragraph ${valueOf(link)}`);
        const num = style && copied.has(style) ? this.redline.nums.get(numberingOf(styles, style, 'numId') ?? '') : undefined;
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
 * a style that it is based on, or the theme. A bullet that is a picture shows
 * the text of its level instead. The numbers after Reject All can also
 * differ if the revised document changed which paragraph of a list starts
 * the count again, because the lists of the revised document stay as they
 * are. Nothing is copied into a revised document that has no styles part.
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
  const references = await referencesIn(redline, [...await definitionPaths(redline), ...await revisionStoryPartPaths(redline)],
    [...Object.keys(STORY_REFERENCES), 'numId']);
  const missing = [...new Set(references.map((element) => `${STORY_REFERENCES[element.localName!]} ${valueOf(element)}`))]
    .filter((key) => originalStyles.has(key) && !styles.has(key));
  if (missing.length === 0) return false;

  const numberingXml = await redline.getNumberingXml();
  const originalNumbering = parseXml(await original.getNumberingXml() ?? `<w:numbering xmlns:w="${W}"/>`).documentElement;
  const numberingRoot = parseXml(numberingXml ?? `<w:numbering xmlns:w="${W}"/>`).documentElement;
  const lists = new Lists(originalNumbering, originalStyles);
  const numbered = new Map(missing.map((key) => {
    const [numId = '', ilvl = '0'] = ['numId', 'ilvl'].map((name) => numberingOf(originalStyles, originalStyles.get(key)!, name));
    return [key, { numId, ilvl, list: lists.definitionOf(lists.nums.get(numId)) }];
  }));
  const deepest = new Map<string | undefined, number>();
  for (const reference of references) {
    const style = numbered.get(`paragraph ${valueOf(reference)}`);
    if (!style || reference.localName !== 'pStyle') continue;
    const [numId, ilvl] = ['numId', 'ilvl'].map((name) => wChild(wChild(reference.parentNode as Element, 'numPr'), name));
    // A paragraph with another list of its own does not use the list of its style.
    if (numId && valueOf(numId) !== style.numId) continue;
    deepest.set(style.list, Math.max(Number(ilvl ? valueOf(ilvl) : style.ilvl), deepest.get(style.list) ?? 0));
  }
  const numbering = new NumberingCopies(lists, new Lists(numberingRoot, styles),
    references.filter(({ localName }) => localName === 'numId').map(valueOf), deepest);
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
    for (const numId of elementsOf(style, 'numId')) {
      if (valueOf(numId) !== '0') numId.setAttributeNS(W, 'w:val', numbering.numIdFor(valueOf(numId)));
    }
    return true;
  };
  missing.forEach(define);
  // The number itself can have a style.
  for (const copy of numbering.added) {
    for (const reference of elementsOf(copy, 'rStyle')) if (!define(`character ${valueOf(reference)}`)) remove(reference);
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
    adoptMarkupCompatibility(originalNumbering, numberingRoot, numbering.added);
    redline.setFile(await redline.mainDocumentRelatedPartPath('numbering') ?? NUMBERING_PART.partPath,
      serializer.serializeToString(numberingRoot.ownerDocument!));
    if (numberingXml === null) await registerPart(redline, NUMBERING_PART);
  }
  return true;
}

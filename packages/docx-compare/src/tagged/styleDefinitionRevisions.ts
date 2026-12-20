import { DocxArchive, OOXML, findRelatedPartPath, parseXml, serializeXml } from '@usejunior/docx-core';
import { formatDate } from '@usejunior/docx-core/revisions';
import type { UnrepresentedChange, UnrepresentedStyleChange } from '../compare-types.js';
import { revisionStoryPartPaths } from './revisionMarkup.js';

const W = OOXML.W_NS;
const STYLES_RELATIONSHIP_TYPE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles';
const NUMBERING_RELATIONSHIP_TYPE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering';
const MC_NS = 'http://schemas.openxmlformats.org/markup-compatibility/2006';
const XMLNS_NS = 'http://www.w3.org/2000/xmlns/';
const XML_NS = 'http://www.w3.org/XML/1998/namespace';
const XML_DECLARATION = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

export interface StyleDefinitionRevisionOptions {
  author: string;
  date?: Date;
}

/**
 * The part of `relationshipType` the main story's relationships name, or
 * undefined. Shared with the numbering-definitions pass.
 */
export async function mainStoryRelatedPartPath(archive: DocxArchive, relationshipType: string): Promise<string | undefined> {
  // One resolver for docx-core's accept/reject and comparison, so both find
  // the same definitions part (#1645).
  return findRelatedPartPath(
    { readTextOrNull: (path) => archive.getFile(path), hasFile: (path) => archive.hasFile(path) },
    'word/document.xml',
    [relationshipType],
  );
}

/** The styles part the main story's relationships name, or undefined. */
async function stylesPartPath(archive: DocxArchive): Promise<string | undefined> {
  return mainStoryRelatedPartPath(archive, STYLES_RELATIONSHIP_TYPE);
}

export const children = (element: Element | null | undefined): Element[] => {
  const result: Element[] = [];
  for (let child = element?.firstChild ?? null; child; child = child.nextSibling) {
    if (child.nodeType === 1) result.push(child as Element);
  }
  return result;
};

export const wChild = (element: Element | null | undefined, name: string): Element | undefined =>
  children(element).find((child) => child.namespaceURI === W && child.localName === name);

/** Order- and prefix-insensitive form of one element, its attributes and descendants. */
function canonicalElement(node: Element): string {
  const attributes = Array.from(node.attributes)
    .filter((attribute) => attribute.name !== 'xmlns' && !attribute.name.startsWith('xmlns:'))
    .map((attribute) => `${attribute.namespaceURI ?? ''}|${attribute.localName}=${attribute.value}`)
    .sort();
  return `<${node.namespaceURI ?? ''}|${node.localName} ${attributes.join(' ')}>${children(node).map(canonicalElement).join('')}</>`;
}

/** Order- and prefix-insensitive form of a property element's content. */
export function canonical(element: Element | undefined, skip: string): string {
  if (!element) return '';
  return children(element)
    .filter((child) => !(child.namespaceURI === W && child.localName === skip))
    .map(canonicalElement).join('');
}

export interface PropertySlot {
  /** The property container name (`pPr` or `rPr`). */
  container: 'pPr' | 'rPr';
  /** Its change-record child (`pPrChange` or `rPrChange`). */
  change: 'pPrChange' | 'rPrChange';
}

export const SLOTS: readonly PropertySlot[] = [
  { container: 'pPr', change: 'pPrChange' },
  { container: 'rPr', change: 'rPrChange' },
];

/**
 * The properties a side shows once its own pending record is rejected: the
 * record's snapshot when there is one, else the current properties.
 */
export function rejectedProperties(properties: Element | undefined, slot: PropertySlot): string {
  const record = wChild(properties, slot.change);
  return record ? canonical(wChild(record, slot.container), '') : canonical(properties, slot.change);
}

/**
 * The style definitions and document defaults a redline's styles part holds,
 * keyed so the same definition can be found on the other side.
 */
function definitionHosts(root: Element): Map<string, Element> {
  const hosts = new Map<string, Element>();
  const defaults = wChild(root, 'docDefaults');
  const rPrDefault = wChild(defaults, 'rPrDefault');
  const pPrDefault = wChild(defaults, 'pPrDefault');
  if (rPrDefault) hosts.set('defaults|rPr', rPrDefault);
  if (pPrDefault) hosts.set('defaults|pPr', pPrDefault);
  for (const style of children(root)) {
    if (style.namespaceURI !== W || style.localName !== 'style') continue;
    const key = `style|${style.getAttributeNS(W, 'type') || 'paragraph'}|${style.getAttributeNS(W, 'styleId') ?? ''}`;
    if (hosts.has(key)) {
      // A duplicated identifier cannot be paired reliably.
      hosts.set(key, undefined as unknown as Element);
      continue;
    }
    hosts.set(key, style);
  }
  return hosts;
}

/** Whether a host may hold the slot (document defaults hold only their own). */
function hostHolds(key: string, slot: PropertySlot): boolean {
  return !key.startsWith('defaults|') || key === `defaults|${slot.container}`;
}

/** Insert a property container where CT_Style expects it (pPr before rPr, both after the header elements). */
function ensureContainer(host: Element, slot: PropertySlot): Element {
  const existing = wChild(host, slot.container);
  if (existing) return existing;
  const document = host.ownerDocument!;
  const container = document.createElementNS(W, `w:${slot.container}`);
  const after = slot.container === 'pPr'
    ? ['rPr', 'tblPr', 'trPr', 'tcPr', 'tblStylePr']
    : ['tblPr', 'trPr', 'tcPr', 'tblStylePr'];
  const before = children(host).find((child) => child.namespaceURI === W && after.includes(child.localName));
  host.insertBefore(container, before ?? null);
  return container;
}

/**
 * The change record a revised property container gets so that Reject shows
 * the original's properties: the original's own record (with its author)
 * when the original carries one and the current properties are unchanged,
 * otherwise a new record holding the original's Reject projection. The
 * record's `w:id` is left for the caller to allocate.
 */
export function originalPropertyRecord(
  comparedDocument: Document,
  originalProperties: Element | undefined,
  comparedProperties: Element | undefined,
  slot: PropertySlot,
  options: StyleDefinitionRevisionOptions,
): Element {
  const originalRecord = wChild(originalProperties, slot.change);
  if (originalRecord && canonical(originalProperties, slot.change) === canonical(comparedProperties, slot.change)) {
    return comparedDocument.importNode(originalRecord, true) as Element;
  }
  // Built here rather than with docx-core's `createPropertyChangeRecord`
  // (#1911): `w:date` is written only when a date is given, and `w:id` is set
  // last, by the caller, once the part's highest id is known. The builder
  // always writes a date and allocates the id first, so using it would add a
  // date to dateless output and change the attribute order in styles.xml and
  // numbering.xml. The owner chose to keep this writer as it is.
  const record = comparedDocument.createElementNS(W, `w:${slot.change}`);
  record.setAttributeNS(W, 'w:author', options.author);
  if (options.date) record.setAttributeNS(W, 'w:date', formatDate(options.date));
  const snapshot = comparedDocument.createElementNS(W, `w:${slot.container}`);
  const source = originalRecord ? wChild(originalRecord, slot.container) : originalProperties;
  for (const child of children(source)) {
    if (child.namespaceURI === W && child.localName === slot.change) continue;
    const copy = comparedDocument.importNode(child, true) as Element;
    carryCompatibilityBindings(child, copy);
    snapshot.appendChild(copy);
  }
  record.appendChild(snapshot);
  return record;
}

/** Markup Compatibility attributes whose values name namespace prefixes. */
const MC_PREFIX_ATTRIBUTES = new Set(['Ignorable', 'ProcessContent', 'MustUnderstand', 'PreserveElements', 'PreserveAttributes']);

/**
 * Declare, on each copied element that keeps a Markup Compatibility
 * attribute, the namespace bindings its value relies on. Such a value names
 * prefixes (`mc:Ignorable="w14 w15"`, `mc:ProcessContent="w14:glow"`), and a
 * prefix may be bound only on an ancestor of the source element, which the
 * copy leaves behind. Each prefix is resolved at the source element, so the
 * copy binds it to the same namespace it had in the original.
 */
function carryCompatibilityBindings(source: Element, copy: Element): void {
  const sources = [source, ...Array.from(source.getElementsByTagName('*'))];
  const copies = [copy, ...Array.from(copy.getElementsByTagName('*'))];
  sources.forEach((original, index) => {
    const target = copies[index];
    if (!target) return;
    for (const attribute of Array.from(original.attributes)) {
      if (attribute.namespaceURI !== MC_NS || !MC_PREFIX_ATTRIBUTES.has(attribute.localName)) continue;
      const prefixes = new Set([attribute.prefix ?? '']);
      for (const token of attribute.value.split(/\s+/u).filter(Boolean)) prefixes.add(token.split(':')[0]!);
      for (const prefix of prefixes) {
        if (!prefix || prefix === 'xml' || prefix === 'xmlns' || target.hasAttributeNS(XMLNS_NS, prefix)) continue;
        const namespace = original.lookupNamespaceURI(prefix);
        if (namespace) target.setAttributeNS(XMLNS_NS, `xmlns:${prefix}`, namespace);
      }
    }
  });
}

/** The prefixes an element's own `mc:Ignorable` lists. */
function ignorablePrefixes(element: Element): string[] {
  return (element.getAttributeNS(MC_NS, 'Ignorable') ?? '').split(/\s+/u).filter(Boolean);
}

/** The prefix `root` declares for `namespace`, if any. */
function declaredPrefix(root: Element, namespace: string): string | undefined {
  for (const attribute of Array.from(root.attributes)) {
    if (attribute.prefix === 'xmlns' && attribute.value === namespace) return attribute.localName;
  }
  return undefined;
}

/**
 * The markup-compatibility context the original part sets up anywhere in it:
 * a prefix it binds to each namespace, and the namespaces some `mc:Ignorable`
 * names. Declarations and `mc:Ignorable` may sit on the part root, on a
 * property container, or on the extension element itself; a snapshot copy
 * loses whatever sat above the copied child, so the whole part is read.
 */
function originalCompatibilityContext(originalRoot: Element): { prefixes: Map<string, string>; ignorable: Set<string> } {
  const prefixes = new Map<string, string>();
  const ignorable = new Set<string>();
  for (const element of [originalRoot, ...Array.from(originalRoot.getElementsByTagName('*'))]) {
    for (const attribute of Array.from(element.attributes)) {
      if (attribute.prefix === 'xmlns' && !prefixes.has(attribute.value)) prefixes.set(attribute.value, attribute.localName);
    }
    for (const prefix of ignorablePrefixes(element)) {
      const namespace = element.lookupNamespaceURI(prefix);
      if (namespace) ignorable.add(namespace);
    }
  }
  return { prefixes, ignorable };
}

/**
 * Give the compared part the markup-compatibility context that content copied
 * from the original part relies on. A snapshot taken from the original can
 * hold an extension element or attribute (for example `w14:glow`) that the
 * original makes ignorable through `mc:Ignorable`, on the part root or on any
 * ancestor of the extension. Copied into a part that neither declares the
 * namespace nor lists it as ignorable, it would make the part invalid (under
 * the Markup Compatibility rules a consumer rejects a non-ignorable namespace
 * it does not understand). For each such namespace the compared root gets
 * the original's prefix declaration and, when some `mc:Ignorable` in the
 * original names that namespace, an `mc:Ignorable` entry. When the compared
 * root already binds that prefix to another namespace, the extension content
 * is dropped from the copies instead: it is ignorable by definition, and the
 * schema-defined properties are what Reject restores.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/1644
 */
export function adoptMarkupCompatibility(originalRoot: Element, comparedRoot: Element, copies: readonly Element[]): void {
  const foreign = (namespace: string | null): namespace is string =>
    namespace !== null && namespace !== '' && namespace !== W && namespace !== XML_NS && namespace !== XMLNS_NS && namespace !== MC_NS;
  const namespaces = new Set<string>();
  for (const copy of copies) {
    for (const element of [copy, ...Array.from(copy.getElementsByTagName('*'))]) {
      if (foreign(element.namespaceURI)) namespaces.add(element.namespaceURI);
      for (const attribute of Array.from(element.attributes)) {
        if (foreign(attribute.namespaceURI)) namespaces.add(attribute.namespaceURI);
      }
    }
  }
  if (namespaces.size === 0) return;
  const context = originalCompatibilityContext(originalRoot);
  const dropped = new Set<string>();
  for (const namespace of namespaces) {
    const originalPrefix = context.prefixes.get(namespace);
    let prefix = declaredPrefix(comparedRoot, namespace);
    if (!prefix) {
      if (!originalPrefix || comparedRoot.hasAttributeNS(XMLNS_NS, originalPrefix)) {
        dropped.add(namespace);
        continue;
      }
      comparedRoot.setAttributeNS(XMLNS_NS, `xmlns:${originalPrefix}`, namespace);
      prefix = originalPrefix;
    }
    if (!context.ignorable.has(namespace)) continue;
    const ignorable = ignorablePrefixes(comparedRoot);
    if (ignorable.includes(prefix)) continue;
    const mcPrefix = declaredPrefix(comparedRoot, MC_NS) ?? (comparedRoot.hasAttributeNS(XMLNS_NS, 'mc') ? undefined : 'mc');
    if (!mcPrefix) {
      dropped.add(namespace);
      continue;
    }
    if (!declaredPrefix(comparedRoot, MC_NS)) comparedRoot.setAttributeNS(XMLNS_NS, `xmlns:${mcPrefix}`, MC_NS);
    comparedRoot.setAttributeNS(MC_NS, `${mcPrefix}:Ignorable`, [...ignorable, prefix].join(' '));
  }
  if (dropped.size === 0) return;
  for (const copy of copies) {
    for (const element of [copy, ...Array.from(copy.getElementsByTagName('*'))]) {
      if (element !== copy && dropped.has(element.namespaceURI ?? '') && element.parentNode) {
        element.parentNode.removeChild(element);
        continue;
      }
      for (const attribute of Array.from(element.attributes)) {
        if (dropped.has(attribute.namespaceURI ?? '')) element.removeAttributeNode(attribute);
      }
    }
  }
}

/**
 * The revision-bearing definition parts the main story's relationships name
 * (styles and numbering). Revision identifiers are unique across the whole
 * package, so a pass that adds records to one definition part counts the
 * identifiers in the other as well as in the stories.
 */
export async function definitionPartPaths(archive: DocxArchive): Promise<string[]> {
  const paths: string[] = [];
  for (const type of [STYLES_RELATIONSHIP_TYPE, NUMBERING_RELATIONSHIP_TYPE]) {
    const path = await mainStoryRelatedPartPath(archive, type);
    if (path) paths.push(path);
  }
  return paths;
}

/**
 * The highest numeric `w:id` among the named parts, so a new record's
 * identifier stays unique across the package's revisions. A part in `live`
 * is read from that in-memory root instead of the archive. Read through the
 * parser so any legal spelling of the attribute (quote style, prefix, a
 * signed or zero-padded number) is counted by its value. Exact integers:
 * ST_DecimalNumber is xsd:integer, past Number's safe range.
 */
export async function highestRevisionId(
  archive: DocxArchive,
  paths: readonly string[],
  live: ReadonlyMap<string, Element>,
): Promise<bigint> {
  let maximum = 0n;
  for (const path of new Set(paths)) {
    const root = live.get(path) ?? await (async () => {
      const xml = await archive.getFile(path);
      return xml === null ? null : parseXml(xml).documentElement;
    })();
    if (!root) continue;
    for (const element of [root, ...Array.from(root.getElementsByTagName('*'))]) {
      const value = element.getAttributeNS(W, 'id');
      if (!value) continue;
      const digits = value.trim().replace(/^\+/u, '');
      if (!/^-?\d+$/u.test(digits)) continue;
      const numeric = BigInt(digits);
      if (numeric > maximum) maximum = numeric;
    }
  }
  return maximum;
}

export interface StyleDefinitionRevisionResult {
  document: Buffer;
  /** What no style revision record can carry (#1593). */
  unrepresentedChanges: UnrepresentedChange[];
  /** Property-change records written into the styles part. */
  recordCount: number;
}

/**
 * Track the formatting a style definition or the document defaults change
 * between the two documents. The redline is built on the revised package, so
 * its styles part holds the revised definitions; a paragraph or run whose
 * style reference is the same on both sides (in the body, a note or any other
 * story) would otherwise show the revised formatting after Reject All. Each
 * paired definition whose paragraph or run properties differ gets a
 * `w:pPrChange` / `w:rPrChange` holding the original's properties, the
 * revision record ECMA-376 allows inside a style's and the defaults'
 * property containers.
 *
 * A record the original already carries is kept (with its author) when the
 * current properties are unchanged; otherwise the original's Reject
 * projection is recorded, so Reject All restores what the original shows
 * after its own Reject All.
 *
 * Left out: definitions only one side holds, and changes outside `w:pPr` /
 * `w:rPr` (`w:basedOn`, table-style properties), for which WordprocessingML
 * has no revision record; {@link unrepresentedStyleChanges} lists them.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.7.4.17
 * @conformance ECMA-376 edition 5, Part 1 § 17.7.5.1
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
 * @see https://github.com/UseJunior/safe-docx/issues/1578
 */
export async function trackStyleDefinitionChanges(
  original: Buffer,
  compared: Buffer,
  options: StyleDefinitionRevisionOptions,
): Promise<Buffer> {
  return (await styleDefinitionPass(original, compared, options)).document;
}

/**
 * {@link trackStyleDefinitionChanges}, which also lists what no style
 * revision record can carry ({@link unrepresentedStyleChanges}), from the
 * same loaded packages, and counts the records it writes.
 */
export async function styleDefinitionPass(
  original: Buffer,
  compared: Buffer,
  options: StyleDefinitionRevisionOptions,
): Promise<StyleDefinitionRevisionResult> {
  const untouched = { document: compared, unrepresentedChanges: [], recordCount: 0 };
  const originalArchive = await DocxArchive.load(original);
  const comparedArchive = await DocxArchive.load(compared);
  const originalPath = await stylesPartPath(originalArchive);
  const comparedPath = await stylesPartPath(comparedArchive);
  if (!originalPath || !comparedPath) return untouched;
  const originalXml = await originalArchive.getFile(originalPath);
  const comparedXml = await comparedArchive.getFile(comparedPath);
  if (originalXml === null || comparedXml === null) return untouched;
  const originalRoot = parseXml(originalXml).documentElement;
  const comparedDocument = parseXml(comparedXml);
  const comparedRoot = comparedDocument.documentElement;
  if (originalRoot.namespaceURI !== W || comparedRoot.namespaceURI !== W) return untouched;
  // Listed before records are added: the records change no listed element.
  const unrepresentedChanges = unrepresentedStyleChanges(originalRoot, comparedRoot, comparedPath);

  const originalHosts = definitionHosts(originalRoot);
  const comparedHosts = definitionHosts(comparedRoot);
  const pending: Array<{ host: Element; slot: PropertySlot; record: Element }> = [];
  for (const [key, comparedHost] of comparedHosts) {
    const originalHost = originalHosts.get(key);
    if (!comparedHost || !originalHost) continue;
    for (const slot of SLOTS) {
      if (!hostHolds(key, slot)) continue;
      const originalProperties = wChild(originalHost, slot.container);
      const comparedProperties = wChild(comparedHost, slot.container);
      const target = rejectedProperties(originalProperties, slot);
      if (rejectedProperties(comparedProperties, slot) === target) continue;
      const record = originalPropertyRecord(comparedDocument, originalProperties, comparedProperties, slot, options);
      pending.push({ host: comparedHost, slot, record });
    }
  }
  if (pending.length === 0) return { document: compared, unrepresentedChanges, recordCount: 0 };
  adoptMarkupCompatibility(originalRoot, comparedRoot, pending.map(({ record }) => record));

  let maximum = await highestRevisionId(
    comparedArchive,
    [...await revisionStoryPartPaths(comparedArchive), ...await definitionPartPaths(comparedArchive), comparedPath],
    new Map([[comparedPath, comparedRoot]]),
  );
  // Each record gets its id here. A record `originalPropertyRecord` built
  // gets it after its author and date (see that function for why it is not
  // docx-core's builder); an original record carried over keeps its attribute
  // order and has its id replaced.
  for (const { host, slot, record } of pending) {
    const container = ensureContainer(host, slot);
    const stale = wChild(container, slot.change);
    if (stale) container.removeChild(stale);
    maximum += 1n;
    record.setAttributeNS(W, 'w:id', maximum.toString());
    container.appendChild(record);
  }
  const serialized = serializeXml(comparedDocument);
  comparedArchive.setFile(comparedPath, serialized.startsWith('<?xml') ? serialized : XML_DECLARATION + serialized);
  return { document: await comparedArchive.save(), unrepresentedChanges, recordCount: pending.length };
}

/**
 * Style-definition content no revision record can carry: CT_Style admits
 * `w:pPrChange` / `w:rPrChange` only inside its `w:pPr` / `w:rPr`, so a
 * changed parent style, next-paragraph style or table-style formatting is
 * published as the revised definition.
 */
const UNTRACKED_STYLE_ELEMENTS = ['basedOn', 'next', 'tblPr', 'trPr', 'tcPr', 'tblStylePr'] as const;

/** The canonical form of a definition's children with one local name. */
function childrenForm(host: Element, name: string): string {
  return children(host)
    .filter((child) => child.namespaceURI === W && child.localName === name)
    .map(canonicalElement).join('');
}

/**
 * List the style-definition differences {@link trackStyleDefinitionChanges}
 * cannot record (#1593): a style defined in one document only, and a style
 * on both sides whose `w:basedOn`, `w:next` or table-style properties
 * differ. The redline keeps the revised styles part, so Accept All shows the
 * revised definitions and Reject All keeps them as well (a paragraph whose
 * style reference Reject restores to a style the revised document removed
 * resolves to the default paragraph style). A style is matched across the
 * two documents by its type and `w:styleId`; a duplicated identifier is not
 * listed. `sectionIndex` is 0: a style applies wherever it is referenced.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.7.4.17
 * @see https://github.com/UseJunior/safe-docx/issues/1593
 */
function unrepresentedStyleChanges(originalRoot: Element, comparedRoot: Element, comparedPath: string): UnrepresentedChange[] {
  const styles = (hosts: Map<string, Element>) => new Map([...hosts].filter(([key]) => key.startsWith('style|')));
  const originalStyles = styles(definitionHosts(originalRoot));
  const comparedStyles = styles(definitionHosts(comparedRoot));
  const changes: UnrepresentedChange[] = [];
  const entry = (key: string, kind: UnrepresentedChange['kind'], elements: string[]): UnrepresentedChange => {
    const [, type, styleId] = key.split('|') as [string, UnrepresentedStyleChange['type'], string];
    return { scope: 'style', kind, sectionIndex: 0, style: { partPath: comparedPath, type, styleId, elements } };
  };
  for (const [key, comparedHost] of comparedStyles) {
    const originalHost = originalStyles.get(key);
    if (!comparedHost || (originalStyles.has(key) && !originalHost)) continue;
    if (!originalStyles.has(key)) {
      changes.push(entry(key, 'added', ['w:style']));
      continue;
    }
    const differing = UNTRACKED_STYLE_ELEMENTS
      .filter((name) => childrenForm(originalHost!, name) !== childrenForm(comparedHost, name))
      .map((name) => `w:${name}`);
    if (differing.length > 0) changes.push(entry(key, 'changed', differing));
  }
  for (const [key, originalHost] of originalStyles) {
    if (originalHost && !comparedStyles.has(key)) changes.push(entry(key, 'removed', ['w:style']));
  }
  return changes;
}

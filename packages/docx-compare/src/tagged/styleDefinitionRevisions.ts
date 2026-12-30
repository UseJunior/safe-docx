import { DocxArchive, OOXML, findRelatedPartPath, parseXml, serializeXml } from '@usejunior/docx-core';
import type { UnrepresentedChange, UnrepresentedStyleChange } from '../compare-types.js';
import {
  allocateRevisionId,
  createPropertyChangeRecord,
  createRevisionContext,
  createRevisionIdState,
  reserveRevisionIds,
  type RevisionIdState,
} from '@usejunior/docx-core/revisions';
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
  /** The records' `w:date`; `null` or left out writes records without one. */
  date?: Date | null;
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
export async function stylesPartPath(archive: DocxArchive): Promise<string | undefined> {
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
function rejectedProperties(properties: Element | undefined, slot: PropertySlot): string {
  const record = wChild(properties, slot.change);
  return record ? canonical(wChild(record, slot.container), '') : canonical(properties, slot.change);
}

/**
 * Whether two property containers differ in what they show, either as they
 * stand or once their own pending records are rejected. For a definition
 * whose records Word ignores, both matter: Word shows the current
 * properties, SafeDocx resolves the record.
 */
export function propertiesDiffer(original: Element | undefined, compared: Element | undefined, slot: PropertySlot): boolean {
  return canonical(original, slot.change) !== canonical(compared, slot.change) ||
    rejectedProperties(original, slot) !== rejectedProperties(compared, slot);
}

/** The style definitions a styles part holds, keyed so the same style can be found on the other side. */
function definitionHosts(root: Element): Map<string, Element> {
  const hosts = new Map<string, Element>();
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
 * What a revised property container's change record is made from so that
 * Reject shows the original's properties: the original's own record, when
 * the original carries one and the current properties are unchanged
 * (`carried`, imported with its author and date), otherwise the original's
 * Reject projection (`snapshot`), for a new record built when its identifier
 * is known ({@link writeDefinitionRecords}).
 */
type DefinitionRecordSource = { carried: Element } | { snapshot: Element };

/** See {@link DefinitionRecordSource}. */
function originalPropertyRecord(
  comparedDocument: Document,
  originalProperties: Element | undefined,
  comparedProperties: Element | undefined,
  slot: PropertySlot,
): DefinitionRecordSource {
  const originalRecord = wChild(originalProperties, slot.change);
  if (originalRecord && canonical(originalProperties, slot.change) === canonical(comparedProperties, slot.change)) {
    return { carried: comparedDocument.importNode(originalRecord, true) as Element };
  }
  const snapshot = comparedDocument.createElementNS(W, `w:${slot.container}`);
  const source = originalRecord ? wChild(originalRecord, slot.container) : originalProperties;
  for (const child of children(source)) {
    if (child.namespaceURI === W && child.localName === slot.change) continue;
    const copy = comparedDocument.importNode(child, true) as Element;
    carryCompatibilityBindings(child, copy);
    snapshot.appendChild(copy);
  }
  return { snapshot };
}

/** A record {@link writeDefinitionRecords} places in `host`'s `slot` container. */
interface PendingDefinitionRecord {
  host: Element;
  slot: PropertySlot;
  source: DefinitionRecordSource;
}

/**
 * Write the pending change records into the definition part at `partPath`
 * (parsed as `partDocument`) and return the saved package. Each record
 * replaces any record its container already holds. A carried record keeps its
 * content and gets a new identifier; a new record is built by docx-core's
 * property-change builder with the next identifier, `options.author` and
 * `options.date`, and the snapshot appended. Identifiers come from
 * {@link definitionRecordIdState}, so they stay unique across the package.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
 */
async function writeDefinitionRecords(
  archive: DocxArchive,
  partPath: string,
  partDocument: Document,
  originalRoot: Element,
  pending: readonly PendingDefinitionRecord[],
  options: StyleDefinitionRevisionOptions,
): Promise<Buffer> {
  const root = partDocument.documentElement;
  adoptMarkupCompatibility(originalRoot, root, pending.map(({ source }) => 'carried' in source ? source.carried : source.snapshot));
  const context = createRevisionContext({
    author: options.author,
    date: options.date ?? null,
    idState: await definitionRecordIdState(archive, partPath, root),
  });
  for (const { host, slot, source } of pending) {
    const container = ensureContainer(host, slot);
    const stale = wChild(container, slot.change);
    if (stale) container.removeChild(stale);
    let record: Element;
    if ('carried' in source) {
      record = source.carried;
      record.setAttributeNS(W, 'w:id', String(allocateRevisionId(context.idState)));
    } else {
      record = createPropertyChangeRecord(partDocument, slot.change, context);
      record.appendChild(source.snapshot);
    }
    container.appendChild(record);
  }
  const serialized = serializeXml(partDocument);
  archive.setFile(partPath, serialized.startsWith('<?xml') ? serialized : XML_DECLARATION + serialized);
  return archive.save();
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
export function carryCompatibilityBindings(source: Element, copy: Element): void {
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
 * The identifier state new definition records in the part at `partPath`
 * (read from `root`) are allocated from. Revision identifiers are unique
 * across the package, so every numeric `w:id` in the stories and in the
 * definition parts is reserved through docx-core's rule, read through the
 * parser so any legal spelling of the attribute (quote style, prefix, a
 * signed or zero-padded number) counts by its value: identifiers go above the
 * highest one held below 2^53 and restart from 1, skipping every held one, at
 * the ceiling.
 */
export async function definitionRecordIdState(
  archive: DocxArchive,
  partPath: string,
  root: Element,
): Promise<RevisionIdState> {
  const paths = [...await revisionStoryPartPaths(archive), ...await definitionPartPaths(archive), partPath];
  const state = createRevisionIdState();
  for (const path of new Set(paths)) {
    const partRoot = path === partPath ? root : await (async () => {
      const xml = await archive.getFile(path);
      return xml === null ? null : parseXml(xml).documentElement;
    })();
    if (partRoot) reserveRevisionIds(state, partRoot);
  }
  return state;
}

export interface StyleDefinitionRevisionResult {
  document: Buffer;
  /** What no style revision record can carry (#1593). */
  unrepresentedChanges: UnrepresentedChange[];
  /** Property-change records written into the styles part. */
  recordCount: number;
}

/**
 * Track the formatting a style definition changes between the two documents. The redline is built on the revised package, so
 * its styles part holds the revised definitions; a paragraph or run whose
 * style reference is the same on both sides (in the body, a note or any other
 * story) would otherwise show the revised formatting after Reject All. Each
 * paired definition whose paragraph or run properties differ gets a
 * `w:pPrChange` / `w:rPrChange` holding the original's properties, the
 * revision record ECMA-376 allows inside a style's property containers.
 *
 * A record the original already carries is kept (with its author) when the
 * current properties are unchanged; otherwise the original's Reject
 * projection is recorded, so Reject All restores what the original shows
 * after its own Reject All.
 *
 * Left out: definitions only one side holds, and changes outside `w:pPr` /
 * `w:rPr` (`w:basedOn`, table-style properties), for which WordprocessingML
 * has no revision record, and the document defaults, whose records Word
 * ignores (#2035); {@link unrepresentedStyleChanges} lists them.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.7.4.17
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
  const pending: PendingDefinitionRecord[] = [];
  for (const [key, comparedHost] of comparedHosts) {
    const originalHost = originalHosts.get(key);
    if (!comparedHost || !originalHost) continue;
    for (const slot of SLOTS) {
      const originalProperties = wChild(originalHost, slot.container);
      const comparedProperties = wChild(comparedHost, slot.container);
      const target = rejectedProperties(originalProperties, slot);
      if (rejectedProperties(comparedProperties, slot) === target) continue;
      pending.push({ host: comparedHost, slot, source: originalPropertyRecord(comparedDocument, originalProperties, comparedProperties, slot) });
    }
  }
  if (pending.length === 0) return { document: compared, unrepresentedChanges, recordCount: 0 };
  const document = await writeDefinitionRecords(
    comparedArchive, comparedPath, comparedDocument, originalRoot, pending, options,
  );
  return { document, unrepresentedChanges, recordCount: pending.length };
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
 * differ. The redline keeps the revised styles, so Accept All shows the
 * revised definitions and Reject All keeps them as well. A removed style is
 * listed whether or not the redline still uses it; if it does,
 * `defineOriginalOnlyStyles` adds its definition (#2156). A style is matched across the
 * two documents by its type and `w:styleId`; a duplicated identifier is not
 * listed. `sectionIndex` is 0: a style applies wherever it is referenced.
 *
 * Document defaults that differ, or that only one of the two styles parts
 * holds, are listed first, as one `documentDefaults` entry. The schema allows a change record
 * in them, but Word's Reject All ignores it and LibreOffice crashes on a
 * document that holds one (#2035), so none is written.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.7.5.1
 * @conformance ECMA-376 edition 5, Part 1 § 17.7.4.17
 * @see https://github.com/UseJunior/safe-docx/issues/1593
 */
function unrepresentedStyleChanges(originalRoot: Element, comparedRoot: Element, comparedPath: string): UnrepresentedChange[] {
  const originalStyles = definitionHosts(originalRoot);
  const comparedStyles = definitionHosts(comparedRoot);
  const changes: UnrepresentedChange[] = [];
  const entry = (key: string, kind: UnrepresentedChange['kind'], elements: string[]): UnrepresentedChange => {
    const [, type, styleId] = key.split('|') as [string, UnrepresentedStyleChange['type'], string];
    return { scope: 'style', kind, sectionIndex: 0, style: { partPath: comparedPath, type, styleId, elements } };
  };
  const defaults = (root: Element, slot: PropertySlot) =>
    wChild(wChild(wChild(root, 'docDefaults'), `${slot.container}Default`), slot.container);
  // CT_DocDefaults holds the run defaults before the paragraph defaults.
  const differingDefaults = [...SLOTS].reverse()
    .filter((slot) => propertiesDiffer(defaults(originalRoot, slot), defaults(comparedRoot, slot), slot))
    .map((slot) => `w:${slot.container}Default`);
  if (differingDefaults.length > 0) {
    changes.push({
      scope: 'style', kind: 'changed', sectionIndex: 0,
      style: { partPath: comparedPath, type: 'documentDefaults', styleId: '', elements: differingDefaults },
    });
  }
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

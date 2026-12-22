/**
 * Shared OOXML test fixtures.
 *
 * Single source of truth for the field-XML primitives, complete-field
 * sequences, tracked-change variants, and minimal DOCX-package builder used
 * across the docx-core test suite. Consolidates patterns previously
 * re-derived inline in `pipeline.field-validation.test.ts` and
 * `collapsed-field-inplace.test.ts`.
 *
 * Ref: issue #221.
 */

import JSZip from 'jszip';

export type FldCharKind = 'begin' | 'separate' | 'end';

export function fldChar(kind: FldCharKind): string {
  return `<w:r><w:fldChar w:fldCharType="${kind}"/></w:r>`;
}

export interface InstrTextOptions {
  preserve?: boolean;
}

export function instrText(text: string, opts: InstrTextOptions = {}): string {
  const space = opts.preserve ? ' xml:space="preserve"' : '';
  return `<w:r><w:instrText${space}>${text}</w:instrText></w:r>`;
}

export function delInstrText(text: string, opts: InstrTextOptions = {}): string {
  const space = opts.preserve ? ' xml:space="preserve"' : '';
  return `<w:r><w:delInstrText${space}>${text}</w:delInstrText></w:r>`;
}

export function resultText(text: string): string {
  return `<w:r><w:t>${text}</w:t></w:r>`;
}

function escapeXmlText(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeXmlAttr(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

const XML_PREFIX_RE = /^[A-Za-z_][A-Za-z0-9._-]*$/u;

function assertXmlPrefix(prefix: string): void {
  if (!XML_PREFIX_RE.test(prefix) || /^xml/i.test(prefix)) {
    throw new Error(`Invalid XML namespace prefix: ${JSON.stringify(prefix)}`);
  }
}

export function paragraphWithText(text: string): string {
  return `<w:p>${resultText(escapeXmlText(text))}</w:p>`;
}

export function paragraphWithField(prefixText: string, field: string, suffixText: string): string {
  return `<w:p>${resultText(escapeXmlText(prefixText))}${field}${resultText(escapeXmlText(suffixText))}</w:p>`;
}

// Field instruction-code strings, keyed by field type. Single source of truth so
// the complete-field constants and the fragmented-field builder agree on the
// exact instruction text per type.
export const FIELD_INSTRUCTIONS = {
  NUMPAGES: ' NUMPAGES ',
  PAGE: ' PAGE ',
  PAGEREF: ' PAGEREF _Toc123 \\h ',
  REF: ' REF Clause_1 \\h ',
} as const;

// A complete, self-contained simple field: begin → instrText → separate →
// result → end. Generalizes the COMPLETE_* constants over instruction and
// result text.
export function completeField(instruction: string, result: string): string {
  return (
    fldChar('begin') +
    instrText(instruction, { preserve: true }) +
    fldChar('separate') +
    resultText(result) +
    fldChar('end')
  );
}

export const COMPLETE_NUMPAGES_FIELD = completeField(FIELD_INSTRUCTIONS.NUMPAGES, '3');

export const COMPLETE_PAGE_FIELD = completeField(FIELD_INSTRUCTIONS.PAGE, '1');

export const COMPLETE_PAGEREF_FIELD = completeField(FIELD_INSTRUCTIONS.PAGEREF, '42');

export const COMPLETE_REF_FIELD = completeField(FIELD_INSTRUCTIONS.REF, 'Section 1');

/**
 * A simple field (`w:fldSimple`), optionally holding a cached result run. A
 * reader evaluates the instruction whether or not a result is cached, so a
 * bare `simpleField(FIELD_INSTRUCTIONS.PAGE)` still shows a page number.
 */
export function simpleField(instruction: string, result?: string): string {
  const escaped = instruction.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  return result === undefined
    ? `<w:fldSimple w:instr="${escaped}"/>`
    : `<w:fldSimple w:instr="${escaped}">${resultText(result)}</w:fldSimple>`;
}

/**
 * Build a topology-sensitive complex field used by forced-rebuild tests.
 *
 * Every field component has distinct run properties, the instruction is
 * fragmented across two runs, and the cached result retains a pre-existing
 * wrapper. The extension payload is intentionally opaque to the comparison
 * engine.
 */
export function decoratedComplexField(
  instruction: string,
  result: string,
  anchor = '_FieldResult',
): string {
  const split = Math.max(1, Math.floor(instruction.length / 2));
  const firstInstruction = escapeXmlText(instruction.slice(0, split));
  const secondInstruction = escapeXmlText(instruction.slice(split));
  return (
    `<w:r w:rsidR="A0000001"><w:rPr><w:b/></w:rPr>` +
    `<w:fldChar w:fldCharType="begin" w:dirty="false"/></w:r>` +
    `<w:r><w:rPr><w:i/></w:rPr><w:instrText xml:space="preserve">${firstInstruction}</w:instrText></w:r>` +
    `<w:r><w:rPr><w:color w:val="336699"/></w:rPr>` +
    `<w:instrText xml:space="preserve">${secondInstruction}</w:instrText></w:r>` +
    `<w:r><w:rPr><w:u w:val="single"/></w:rPr>` +
    `<w:fldChar w:fldCharType="separate"/></w:r>` +
    `<w:hyperlink w:anchor="${escapeXmlAttr(anchor)}" w:history="1">` +
    `<w:r><w:rPr><w:smallCaps/></w:rPr><w:t>${escapeXmlText(result)}</w:t></w:r>` +
    `</w:hyperlink>` +
    `<w:r><w:rPr><w:vanish/><w14:textEffect w14:val="none"/></w:rPr>` +
    `<w:fldChar w:fldCharType="end"/></w:r>`
  );
}

// A structurally valid fragmented field-modification pattern used to exercise
// field validation. It is not the Word comparison oracle for an instruction
// change: Word 16.112 and Aspose.Words 25.10 replace the whole field instead.
export function fragmentedFieldModification(
  newInstruction: string,
  oldInstruction: string,
  result: string,
): string {
  return (
    fldChar('begin') +
    `<w:ins>${instrText(newInstruction, { preserve: true })}</w:ins>` +
    `<w:del>${delInstrText(oldInstruction, { preserve: true })}</w:del>` +
    fldChar('separate') +
    resultText(result) +
    fldChar('end')
  );
}

export const FRAGMENTED_NUMPAGES_MODIFICATION = fragmentedFieldModification(
  FIELD_INSTRUCTIONS.NUMPAGES,
  FIELD_INSTRUCTIONS.PAGE,
  '3',
);

const W_NS_ATTR = ' xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';

export interface WrapOptions {
  /**
   * When true, emits `xmlns:w="…"` on the wrapper element so the result
   * can be parsed as a standalone document root by `@xmldom/xmldom`'s
   * `DOMParser.parseFromString(xml, 'application/xml')` without throwing
   * `NamespaceError: prefix is non-null and namespace is null`.
   *
   * Default false (the wrapper is assumed to live inside a `<w:document>`
   * that already declares the namespace).
   */
  standalone?: boolean;
}

export function WHOLE_FIELD_IN_INS(
  field: string = COMPLETE_NUMPAGES_FIELD,
  opts: WrapOptions = {},
): string {
  const ns = opts.standalone ? W_NS_ATTR : '';
  return `<w:ins${ns}>${field}</w:ins>`;
}

export function WHOLE_FIELD_IN_DEL(
  field: string = COMPLETE_NUMPAGES_FIELD,
  opts: WrapOptions = {},
): string {
  const ns = opts.standalone ? W_NS_ATTR : '';
  return `<w:del${ns}>${field}</w:del>`;
}

/**
 * Build a minimal DOCX package buffer from raw `<w:body>` inner XML.
 *
 * Emits `[Content_Types].xml`, `_rels/.rels`, `word/document.xml`, and an
 * empty `word/_rels/document.xml.rels`. The `<w:document>` root declares
 * both `xmlns:w` and `xmlns:w14`. Suitable for any test that needs a
 * loadable DOCX with a custom body but no styles/footnotes/comments/etc.
 *
 * Use `buildSyntheticDocx` (in `../integration/synthetic-docx-fixture.ts`)
 * instead when you need paragraph-array input with optional
 * footnote/comment/bookmark scaffolding.
 *
 * Pass `hyperlinkRels` to populate `word/_rels/document.xml.rels` with hyperlink
 * relationships so `r:id` references in the body actually resolve (needed to
 * exercise link retargeting / relationship merging — issue #376).
 */
export interface HyperlinkRelFixture {
  id: string;
  target: string;
  /** Defaults to true (external URL); pass false for an internal target. */
  external?: boolean;
}

export interface MinimalDocumentNamespaceOptions {
  /** Additional root prefix bindings, keyed without `xmlns:`. */
  namespaces?: Readonly<Record<string, string>>;
  /** Additional prefixes appended to the root `mc:Ignorable` token list. */
  ignorablePrefixes?: readonly string[];
}

/** The `<w:document>` root bindings {@link buildDocxFromBodyXml} always declares. */
const MINIMAL_DOCUMENT_ROOT_NAMESPACES: Readonly<Record<string, string>> = {
  w: 'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
  w14: 'http://schemas.microsoft.com/office/word/2010/wordml',
  mc: 'http://schemas.openxmlformats.org/markup-compatibility/2006',
};
const MC_NAMESPACE_URI = MINIMAL_DOCUMENT_ROOT_NAMESPACES.mc;

/**
 * Merge caller bindings into the built-in root bindings so each prefix is
 * declared once. An element that repeats an attribute name is not
 * well-formed XML, and a namespace declaration is an attribute, so a second
 * `xmlns:w14` makes the part unreadable (LibreOffice refused one, #1484). Restating a
 * built-in binding with the same URI is a no-op; binding a built-in prefix to
 * a different URI throws, because one element cannot bind a prefix twice.
 *
 * @see https://www.w3.org/TR/xml/#uniqattspec XML 1.0 §3.1, Unique Att Spec
 * @see https://www.w3.org/TR/xml-names/#uniqAttrs Namespaces in XML 1.0 §6.3
 */
function mergeRootNamespaceBindings(extra: Readonly<Record<string, string>>): Map<string, string> {
  const bindings = new Map(Object.entries(MINIMAL_DOCUMENT_ROOT_NAMESPACES));
  for (const [prefix, uri] of Object.entries(extra)) {
    assertXmlPrefix(prefix);
    const existing = bindings.get(prefix);
    if (existing !== undefined && existing !== uri) {
      throw new Error(
        `Namespace prefix ${JSON.stringify(prefix)} is already bound to ${JSON.stringify(existing)} ` +
          `on the fixture root; it cannot also be bound to ${JSON.stringify(uri)}`,
      );
    }
    bindings.set(prefix, uri);
  }
  return bindings;
}

/**
 * The root `mc:Ignorable` tokens: `w14`, then each caller prefix once. Every
 * prefix must be bound on the root and must not name the Markup
 * Compatibility namespace itself, the rules the emitted-document schema gate
 * (`scripts/check_emitted_document_schema.mjs`) checks. A repeated token is
 * dropped rather than written twice.
 */
function mergeRootIgnorablePrefixes(
  bindings: ReadonlyMap<string, string>,
  extra: readonly string[],
): string[] {
  const prefixes = ['w14'];
  for (const prefix of extra) {
    assertXmlPrefix(prefix);
    const uri = bindings.get(prefix);
    if (uri === undefined) {
      throw new Error(`Ignorable prefix ${JSON.stringify(prefix)} is not bound on the fixture root`);
    }
    if (uri === MC_NAMESPACE_URI) {
      throw new Error(`Ignorable prefix ${JSON.stringify(prefix)} names the Markup Compatibility namespace`);
    }
    if (!prefixes.includes(prefix)) prefixes.push(prefix);
  }
  return prefixes;
}

/** A relationships part holding one hyperlink relationship per fixture. */
function hyperlinkRelationshipsXml(hyperlinkRels: readonly HyperlinkRelFixture[]): string {
  const relationships = hyperlinkRels
    .map((rel) => {
      const external = rel.external ?? true;
      const mode = external ? ` TargetMode="External"` : '';
      return (
        `<Relationship Id="${escapeXmlAttr(rel.id)}"` +
        ` Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink"` +
        ` Target="${escapeXmlAttr(rel.target)}"${mode}/>`
      );
    })
    .join('');
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `${relationships}` +
    `</Relationships>`
  );
}

export async function buildDocxFromBodyXml(
  bodyXml: string,
  hyperlinkRels: HyperlinkRelFixture[] = [],
  namespaceOptions: MinimalDocumentNamespaceOptions = {},
): Promise<Buffer> {
  const bindings = mergeRootNamespaceBindings(namespaceOptions.namespaces ?? {});
  const ignorable = mergeRootIgnorablePrefixes(bindings, namespaceOptions.ignorablePrefixes ?? []);
  const declarations = Array.from(bindings, ([prefix, uri]) => ` xmlns:${prefix}="${escapeXmlAttr(uri)}"`).join('');
  const documentXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:document${declarations}` +
    ` mc:Ignorable="${escapeXmlAttr(ignorable.join(' '))}">` +
    `<w:body>${bodyXml}<w:sectPr/></w:body></w:document>`;

  const contentTypesXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
    `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
    `<Default Extension="xml" ContentType="application/xml"/>` +
    `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>` +
    `</Types>`;

  const rootRelsXml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
    `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>` +
    `</Relationships>`;

  const docRelsXml = hyperlinkRelationshipsXml(hyperlinkRels);

  const zip = new JSZip();
  zip.file('[Content_Types].xml', contentTypesXml, { createFolders: false });
  zip.file('_rels/.rels', rootRelsXml, { createFolders: false });
  zip.file('word/document.xml', documentXml, { createFolders: false });
  zip.file('word/_rels/document.xml.rels', docRelsXml, { createFolders: false });

  return (await zip.generateAsync({ type: 'nodebuffer' })) as Buffer;
}

/**
 * A one-section document holding `bodyXml` whose `sectPr` selects a default
 * header holding `headerInnerXml` (the children of `w:hdr`). The header part
 * declares only the `w` namespace.
 */
export async function buildDocxWithDefaultHeaderXml(bodyXml: string, headerInnerXml: string): Promise<Buffer> {
  return buildDocxWithDefaultStoryXml(bodyXml, 'header', headerInnerXml);
}

/**
 * As {@link buildDocxWithDefaultHeaderXml}, for a default header or footer
 * holding `storyInnerXml`. The part's root declares the `w` namespace and
 * carries `rootAttributes` (raw XML, each with a leading space);
 * `documentRoot` sets the main document's.
 */
export async function buildDocxWithDefaultStoryXml(
  bodyXml: string,
  kind: 'header' | 'footer',
  storyInnerXml: string,
  rootAttributes = '',
  documentRoot: MinimalDocumentNamespaceOptions = {},
): Promise<Buffer> {
  const relationshipsNs = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const id = kind === 'header' ? 'rIdHeader' : 'rIdFooter';
  const root = kind === 'header' ? 'hdr' : 'ftr';
  const base = await buildDocxFromBodyXml(bodyXml, [], {
    ...documentRoot,
    namespaces: { ...documentRoot.namespaces, r: relationshipsNs },
  });
  const zip = await JSZip.loadAsync(base);
  const documentXml = await zip.file('word/document.xml')!.async('string');
  zip.file('word/document.xml', documentXml.replace(
    '<w:sectPr/>',
    `<w:sectPr><w:${kind}Reference w:type="default" r:id="${id}"/></w:sectPr>`,
  ), { createFolders: false });
  zip.file(
    'word/_rels/document.xml.rels',
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
      + `<Relationship Id="${id}" Type="${relationshipsNs}/${kind}" Target="${kind}1.xml"/></Relationships>`,
    { createFolders: false },
  );
  zip.file(
    `word/${kind}1.xml`,
    `<?xml version="1.0"?><w:${root} xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"${rootAttributes}>${storyInnerXml}</w:${root}>`,
    { createFolders: false },
  );
  return (await zip.generateAsync({ type: 'nodebuffer' })) as Buffer;
}

/**
 * A document holding `bodyXml` whose last paragraph references note 1 of
 * `kind`, and a footnotes or endnotes part holding the two separator notes and
 * note 1 with `noteInnerXml` (the children of the `w:footnote` or `w:endnote`).
 * `buildSyntheticDocx` escapes its note text; this builder takes raw XML.
 * `noteHyperlinkRels` gives the notes part hyperlink relationships, and its
 * root the `r` prefix, so an `r:id` in the note resolves. `notesRootNamespaces`
 * declares further prefixes on the notes part root, as Word declares them.
 */
export async function buildDocxWithNoteXml(
  bodyXml: string,
  kind: 'footnote' | 'endnote',
  noteInnerXml: string,
  noteHyperlinkRels: readonly HyperlinkRelFixture[] = [],
  notesRootNamespaces: Readonly<Record<string, string>> = {},
): Promise<Buffer> {
  const relationshipsNs = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const reference = `<w:r><w:${kind}Reference w:id="1"/></w:r>`;
  const index = bodyXml.lastIndexOf('</w:p>');
  if (index < 0) throw new Error('bodyXml needs a paragraph to hold the note reference');
  const base = await buildDocxFromBodyXml(bodyXml.slice(0, index) + reference + bodyXml.slice(index));
  const zip = await JSZip.loadAsync(base);
  const part = `${kind}s.xml`;
  const contentTypes = await zip.file('[Content_Types].xml')!.async('string');
  zip.file('[Content_Types].xml', contentTypes.replace(
    '</Types>',
    `<Override PartName="/word/${part}" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.${kind}s+xml"/></Types>`,
  ), { createFolders: false });
  zip.file(
    'word/_rels/document.xml.rels',
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
      + `<Relationship Id="rIdNotes" Type="${relationshipsNs}/${kind}s" Target="${part}"/></Relationships>`,
    { createFolders: false },
  );
  if (noteHyperlinkRels.length > 0) {
    zip.file(`word/_rels/${part}.rels`, hyperlinkRelationshipsXml(noteHyperlinkRels), { createFolders: false });
  }
  const rootPrefixes = (noteHyperlinkRels.length > 0 ? ` xmlns:r="${relationshipsNs}"` : '') +
    Object.entries(notesRootNamespaces).map(([prefix, uri]) => ` xmlns:${prefix}="${escapeXmlAttr(uri)}"`).join('');
  zip.file(
    `word/${part}`,
    `<?xml version="1.0"?><w:${kind}s xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"${rootPrefixes}>`
      + `<w:${kind} w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:${kind}>`
      + `<w:${kind} w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:${kind}>`
      + `<w:${kind} w:id="1">${noteInnerXml}</w:${kind}></w:${kind}s>`,
    { createFolders: false },
  );
  return (await zip.generateAsync({ type: 'nodebuffer' })) as Buffer;
}

/**
 * The placeholder revision date every comparison runs with, and its
 * replacement in the finished package.
 *
 * A comparison stamps its own revisions with a placeholder timestamp that
 * occurs in neither input package. The stamp then marks exactly the
 * revisions this comparison wrote, through nested-story saves and reloads,
 * so they can be told apart from preserved revisions of the same author and
 * date (a redline compared again). At the end the stamp becomes the real
 * date, or under `CompareOptions.date: null` is removed.
 *
 * `date: null` publishes the comparison's own revisions without a `w:date`
 * attribute.
 *
 * `w:date` is optional on every CT_TrackChange-derived revision element, so a
 * dateless revision is valid. The move-range start markers
 * (`w:moveFromRangeStart`, `w:moveToRangeStart`) are the exception: they are
 * CT_MoveBookmark, whose `w:date` is required (ECMA-376 Part 1 transitional
 * wml.xsd: `date use="required"`). Those markers carry the fixed neutral date
 * {@link MOVE_RANGE_NEUTRAL_DATE} instead, so the package stays schema-valid.
 *
 * Rather than threading "no date" through every emitter, the comparison runs with a placeholder timestamp that occurs in
 * neither input package, and the attribute carrying exactly that value is
 * removed from the finished package. Revisions that already existed in an
 * input keep their own dates, because none of them carries the placeholder.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.24
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.28
 */

import { DocxArchive, parseXml, serializeXml } from '@usejunior/docx-core';
import { formatDate } from '@usejunior/docx-core/revisions';

const XML_PART = /\.(xml|rels)$/i;
const FIRST_PLACEHOLDER_MS = Date.UTC(1901, 0, 1, 0, 0, 0);

async function packageXmlParts(archive: DocxArchive): Promise<Array<{ path: string; xml: string }>> {
  const parts: Array<{ path: string; xml: string }> = [];
  for (const path of archive.listFiles()) {
    if (!XML_PART.test(path)) continue;
    const xml = await archive.getFile(path);
    if (xml !== null && xml !== undefined) parts.push({ path, xml });
  }
  return parts;
}

const NAMED_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/** Decode XML character and predefined entity references, as the parser will. */
function decodeXmlReferences(xml: string): string {
  // Decoding comments/CDATA too only widens the collision search, which is
  // harmless; an out-of-range reference (literal text there) is left as is.
  return xml.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (match, ref: string) => {
    if (!ref.startsWith('#')) return NAMED_ENTITIES[ref]!;
    const code = ref.startsWith('#x') ? Number.parseInt(ref.slice(2), 16) : Number.parseInt(ref.slice(1), 10);
    return code <= 0x10ffff ? String.fromCodePoint(code) : match;
  });
}

/** Choose a placeholder revision date whose formatted value appears in neither input. */
export async function choosePlaceholderRevisionDate(inputs: readonly Buffer[]): Promise<Date> {
  const texts: string[] = [];
  for (const input of inputs) {
    const archive = await DocxArchive.load(input);
    // Search decoded text too: a reference such as `&#90;` serializes as the
    // literal character, so the encoded form would otherwise hide a collision.
    for (const { xml } of await packageXmlParts(archive)) texts.push(xml, decodeXmlReferences(xml));
  }
  // Collect every stamp-shaped string once. Two stamps cannot overlap (their
  // separators sit at fixed offsets), so this set holds every stamp a
  // substring search would find, and the search below takes at most one step
  // per collected stamp instead of rescanning every part per step (branch
  // review: 16,000 consecutive stamps took 0.6 s and grew quadratically).
  const present = new Set<string>();
  for (const text of texts) {
    for (const match of text.matchAll(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z/gu)) present.add(match[0]);
  }
  for (let offset = 0; ; offset += 1) {
    const candidate = new Date(FIRST_PLACEHOLDER_MS + offset * 1000);
    if (!present.has(formatDate(candidate))) return candidate;
  }
}

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

/**
 * The date written on move-range start markers under `date: null`, because
 * CT_MoveBookmark requires `w:date`. It is the Unix epoch, so it carries no
 * information about when the comparison ran.
 */
export const MOVE_RANGE_NEUTRAL_DATE = '1970-01-01T00:00:00Z';

/** CT_MoveBookmark elements, whose `w:date` is required by the schema. */
const DATE_REQUIRED_LOCAL_NAMES = new Set(['moveFromRangeStart', 'moveToRangeStart']);
const XML_DECLARATION = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

/**
 * Replace every WordprocessingML `date` attribute whose value is the
 * placeholder with `replacement`'s stamp, or, when `replacement` is null,
 * remove it, except on move-range start markers, where it becomes
 * {@link MOVE_RANGE_NEUTRAL_DATE}.
 *
 * The placeholder occurs in neither input and the comparison writes it only
 * as the `w:date` attribute of elements it creates, which the serializer
 * always spells ` w:date="<stamp>"`; so an exact replacement of that text
 * touches nothing else, and needs no parse. A part where the stamp is still
 * present afterwards, spelled some other way, is rewritten through the
 * parser instead, which only ever touches real attributes.
 */
export async function finalizePlaceholderRevisionDates(
  document: Buffer,
  placeholder: Date,
  replacement: Date | null,
): Promise<Buffer> {
  const stamp = formatDate(placeholder);
  const attribute = ` w:date="${stamp}"`;
  const replacementAttribute = replacement === null ? '' : ` w:date="${formatDate(replacement)}"`;
  const archive = await DocxArchive.load(document);
  let changed = false;
  for (const { path, xml } of await packageXmlParts(archive)) {
    if (!xml.includes(stamp)) continue;
    let rewritten = replacement === null
      ? xml.replace(MOVE_RANGE_START_TAG, (tag) => tag.split(attribute).join(` w:date="${MOVE_RANGE_NEUTRAL_DATE}"`))
      : xml;
    rewritten = rewritten.split(attribute).join(replacementAttribute);
    if (rewritten.includes(stamp)) rewritten = rewriteDatesThroughParser(xml, stamp, replacement);
    archive.setFile(path, rewritten);
    changed = true;
  }
  return changed ? archive.save() : document;
}

/** A `w:moveFromRangeStart` / `w:moveToRangeStart` start tag; attribute values are double-quoted by the serializer. */
const MOVE_RANGE_START_TAG = /<w:move(?:From|To)RangeStart(?:\s+[^\s=/>]+="[^"]*")*\s*\/?>/gu;

function rewriteDatesThroughParser(xml: string, stamp: string, replacement: Date | null): string {
  const replacementStamp = replacement === null ? null : formatDate(replacement);
  const doc = parseXml(xml);
  const elements = doc.getElementsByTagName('*');
  for (let index = 0; index < elements.length; index++) {
    const element = elements[index]!;
    if (element.getAttributeNS(W_NS, 'date') !== stamp) continue;
    if (replacementStamp !== null) {
      element.setAttributeNS(W_NS, 'w:date', replacementStamp);
    } else if (element.namespaceURI === W_NS && DATE_REQUIRED_LOCAL_NAMES.has(element.localName ?? '')) {
      element.setAttributeNS(W_NS, 'w:date', MOVE_RANGE_NEUTRAL_DATE);
    } else {
      element.removeAttributeNS(W_NS, 'date');
    }
  }
  const serialized = serializeXml(doc);
  return serialized.startsWith('<?xml') ? serialized : XML_DECLARATION + serialized;
}

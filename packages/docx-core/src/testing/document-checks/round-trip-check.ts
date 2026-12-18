/**
 * Round-trip check: load, save with no edits, compare the two packages.
 */
import { DocxDocument } from '../../primitives/document.js';
import { type CheckOutcome, outcomeFromThrow } from './types.js';
import {
  type PackageContents,
  decodeUtf,
  firstXmlDifference,
  parseXmlStrict,
  readPackage,
  xmlPartNames,
} from './package-reader.js';

/**
 * Differences an unedited save is allowed to make. Each entry names the part
 * (exact name or pattern), what may differ and why. Keep this list as short
 * as the evidence requires; an entry hides real regressions in its scope.
 */
export interface AllowedRoundTripDifference {
  part: RegExp;
  kind: 'any';
  reason: string;
}

export const ALLOWED_ROUND_TRIP_DIFFERENCES: readonly AllowedRoundTripDifference[] = [];

function allowed(part: string): boolean {
  return ALLOWED_ROUND_TRIP_DIFFERENCES.some((entry) => entry.part.test(part));
}

/**
 * Save options that mean "save without edits": the options the MCP `save`
 * tool uses for a clean save with no AI author (`cleanBookmarks: true,
 * minimalReserialization: true`), which strips any internal bookmarks and
 * restores untouched body blocks byte-for-byte from the original XML.
 */
export const UNEDITED_SAVE_OPTIONS = { cleanBookmarks: true, minimalReserialization: true } as const;

export async function saveUnedited(input: Uint8Array): Promise<Uint8Array> {
  const doc = await DocxDocument.load(input);
  const { buffer } = await doc.toBuffer(UNEDITED_SAVE_OPTIONS);
  return new Uint8Array(buffer);
}

/** Compare two packages; null when equal under the round-trip rules. */
export function comparePackages(before: PackageContents, after: PackageContents): CheckOutcome | null {
  const afterNames = new Set(after.names);
  const beforeNames = new Set(before.names);
  const removed = before.names.filter((n) => !afterNames.has(n) && !allowed(n));
  if (removed.length > 0) return { status: 'fail', reason: 'parts-removed', detail: removed.slice(0, 5).join(', ') };
  const added = after.names.filter((n) => !beforeNames.has(n) && !allowed(n));
  if (added.length > 0) return { status: 'fail', reason: 'parts-added', detail: added.slice(0, 5).join(', ') };

  const xmlNames = xmlPartNames(before);
  for (const name of before.names) {
    if (!afterNames.has(name) || allowed(name)) continue;
    const a = before.bytes.get(name)!;
    const b = after.bytes.get(name)!;
    if (bytesEqual(a, b)) continue;
    if (xmlNames.has(name)) {
      let aDoc: Document | null = null;
      try { aDoc = parseXmlStrict(decodeUtf(a)); } catch { aDoc = null; }
      if (aDoc) {
        let bDoc: Document;
        try {
          bDoc = parseXmlStrict(decodeUtf(b));
        } catch {
          return { status: 'fail', reason: 'xml-part-changed', detail: `${name}: saved part does not parse` };
        }
        const diff = firstXmlDifference(aDoc, bDoc);
        if (diff) return { status: 'fail', reason: 'xml-part-changed', detail: `${name}: ${diff}` };
        continue;
      }
    }
    return { status: 'fail', reason: 'binary-part-changed', detail: name };
  }
  return null;
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
}

export async function runRoundTripCheck(input: Uint8Array): Promise<CheckOutcome> {
  let saved: Uint8Array;
  try {
    saved = await saveUnedited(input);
  } catch (error) {
    return outcomeFromThrow(error);
  }
  try {
    await DocxDocument.load(saved);
  } catch (error) {
    const thrown = outcomeFromThrow(error);
    const name = thrown.status === 'refused' ? thrown.code : thrown.status === 'error' ? thrown.errorName : 'unknown';
    return { status: 'fail', reason: 'reload-failed', detail: name };
  }
  try {
    const before = await readPackage(input);
    const after = await readPackage(saved);
    return comparePackages(before, after) ?? { status: 'pass' };
  } catch (error) {
    // The independent reader could not read a package the product loaded.
    return { status: 'error', errorName: `HarnessRead:${error instanceof Error ? error.constructor.name : 'unknown'}` };
  }
}

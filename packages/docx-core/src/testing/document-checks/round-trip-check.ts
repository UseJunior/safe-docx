/**
 * Round-trip check: load, save with no edits, compare the two packages.
 */
import { DocxDocument } from '../../primitives/document.js';
import { type CheckOutcome, outcomeFromThrow } from './types.js';
import {
  type PackageContents,
  UnsupportedEncoding,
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
      try { aDoc = parseXmlStrict(decodeUtf(a)); } catch (error) { if (error instanceof UnsupportedEncoding) throw error; aDoc = null; }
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

/** Save with plain `toBuffer()` (no options): the full serializer path. */
export async function saveFull(input: Uint8Array): Promise<Uint8Array> {
  const doc = await DocxDocument.load(input);
  const { buffer } = await doc.toBuffer();
  return new Uint8Array(buffer);
}

type SaveResult = { saved: Uint8Array } | { outcome: CheckOutcome };

/** Save, then reload the saved bytes; a reload failure is `reload-failed`. */
async function saveAndReload(input: Uint8Array, save: (input: Uint8Array) => Promise<Uint8Array>, prefix: string): Promise<SaveResult> {
  let saved: Uint8Array;
  try {
    saved = await save(input);
  } catch (error) {
    return { outcome: outcomeFromThrow(error) };
  }
  try {
    await DocxDocument.load(saved);
  } catch (error) {
    const thrown = outcomeFromThrow(error);
    const name = thrown.status === 'refused' ? thrown.code : thrown.status === 'error' ? thrown.errorName : 'unknown';
    return { outcome: { status: 'fail', reason: 'reload-failed', detail: `${prefix}${name}` } };
  }
  return { saved };
}

function withPrefix(outcome: CheckOutcome, prefix: string): CheckOutcome {
  if (outcome.status !== 'fail' || !prefix) return outcome;
  return { ...outcome, detail: `${prefix}${outcome.detail ?? ''}` };
}

/**
 * Two saves, each compared with the input: first the unedited (clean) save,
 * then, once that passes, a plain `toBuffer()` save through the full
 * serializer. A failure of the second save has `detail` starting `full save: `.
 */
export async function runRoundTripCheck(input: Uint8Array): Promise<CheckOutcome> {
  let before: PackageContents | undefined;
  for (const [save, prefix] of [[saveUnedited, ''], [saveFull, 'full save: ']] as const) {
    const result = await saveAndReload(input, save, prefix);
    if ('outcome' in result) return result.outcome;
    try {
      before ??= await readPackage(input);
      const after = await readPackage(result.saved);
      const diff = comparePackages(before, after);
      if (diff) return withPrefix(diff, prefix);
    } catch (error) {
      // The independent reader could not read a package the product loaded.
      return { status: 'error', errorName: `HarnessRead:${error instanceof Error ? error.constructor.name : 'unknown'}` };
    }
  }
  return { status: 'pass' };
}

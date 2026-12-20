import { OOXML } from '../primitives/namespaces.js';

/**
 * State for allocating revision identifiers (`w:id`).
 *
 * `nextId` is the next identifier to try. `reserved` holds identifiers that
 * are already taken, in the canonical form {@link canonicalRevisionId}
 * returns; allocation skips them and records every identifier it hands out.
 * {@link reserveRevisionIds} and {@link inferStartingRevisionIdState} always
 * create the set, so a state they build can restart from 1 when it reaches
 * the 2^53 ceiling (see {@link allocateRevisionId}). A state from
 * {@link createRevisionIdState} has no set until something is reserved.
 *
 * The state is plain data: `structuredClone` copies it.
 */
export interface RevisionIdState {
  nextId: number;
  reserved?: Set<string>;
}

/**
 * Create a revision ID allocator.
 *
 * @param startId - First ID to try. Defaults to `1`. A value below 1, `NaN`
 *   or a fraction starts at 1: {@link allocateRevisionId} returns positive
 *   safe integers only.
 */
export function createRevisionIdState(startId: number = 1): RevisionIdState {
  return { nextId: startId };
}

const DECIMAL_ID = /^[+-]?\d+$/u;

/**
 * The canonical decimal form of a `w:id` value, or `null` when the value is
 * not an integer. `w:id` is `ST_DecimalNumber` (an `xsd:integer`), so `1`,
 * `01`, `+1` and ` 1 ` are one identifier, `1`; the result is exact at any
 * size. The canonical form only decides whether an identifier is taken:
 * markup keeps the spelling it was written with.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.18.10
 */
export function canonicalRevisionId(raw: string): string | null {
  const trimmed = raw.trim();
  return DECIMAL_ID.test(trimmed) ? BigInt(trimmed).toString() : null;
}

/**
 * Mark the identifier `raw` as taken: later allocations skip it, and when it
 * is a safe integer at or above `state.nextId`, allocation continues above
 * it. A value that is not an integer is ignored. An identifier at or past
 * 2^53 does not move `nextId`: allocation returns safe integers only, which
 * can never equal it.
 */
export function reserveRevisionId(state: RevisionIdState, raw: string): void {
  const id = canonicalRevisionId(raw);
  if (id === null) return;
  (state.reserved ??= new Set()).add(id);
  const value = Number(id);
  if (Number.isSafeInteger(value) && value >= state.nextId) state.nextId = value + 1;
}

function rawWordId(element: Element): string | null {
  // A `w:id` set without a namespace (`setAttribute('w:id', …)`) has no
  // namespace URI, so the qualified name is read as well.
  return element.getAttributeNS(OOXML.W_NS, 'id') || element.getAttribute('w:id') || null;
}

/**
 * Mark every numeric `w:id` under each root (the root included) as taken, on
 * any element: revisions, bookmarks, comments, notes and every other
 * annotation. New revisions then get identifiers no annotation in the
 * scanned markup holds. The specification asks for a unique revision
 * identifier, and an annotation identifier that is "unique ... within a
 * WordprocessingML document"; Word writes bookmarks, comments and revisions
 * from one counter, so their identifiers never coincide. Reserving every
 * numeric identifier satisfies both readings.
 *
 * Always leaves `state.reserved` in place, even when nothing was found, so
 * the state can restart below a taken identifier at the 2^53 ceiling.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.6.2
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.4.4
 */
export function reserveRevisionIds(state: RevisionIdState, ...roots: Node[]): void {
  state.reserved ??= new Set();
  for (const root of roots) {
    const start = root.nodeType === 9 ? (root as Document).documentElement : root as Element;
    if (!start) continue;
    for (const element of [start, ...Array.from(start.getElementsByTagName('*'))]) {
      const raw = rawWordId(element);
      if (raw !== null) reserveRevisionId(state, raw);
    }
  }
}

/**
 * Allocate the next revision ID from a shared state object: the first
 * identifier at or above `state.nextId` that is not reserved. The identifier
 * is recorded as reserved when the state has a set.
 *
 * Every identifier returned is a safe integer of at least 1; a `nextId`
 * below 1, `NaN` or a fraction is read as 1. When `nextId` would pass
 * `Number.MAX_SAFE_INTEGER`, a state with a reserved set restarts from 1 and
 * fills the lowest free identifiers; a state without one cannot tell which
 * identifiers are free and throws a `RangeError` instead of repeating one.
 */
export function allocateRevisionId(state: RevisionIdState): number {
  const { reserved } = state;
  let id = state.nextId;
  // Unsafe integers and Infinity are past the ceiling, handled below.
  if (!(id >= 1) || (Number.isFinite(id) && !Number.isInteger(id))) id = 1;
  let restarted = false;
  for (;;) {
    if (!Number.isSafeInteger(id)) {
      if (!reserved || restarted) {
        throw new RangeError('No revision identifier below 2^53 is free in this state');
      }
      id = 1;
      restarted = true;
    }
    if (!reserved?.has(String(id))) break;
    id += 1;
  }
  state.nextId = id + 1;
  reserved?.add(String(id));
  return id;
}

/**
 * The allocation state for new revisions in the supplied stories: every
 * numeric `w:id` in them is reserved (see {@link reserveRevisionIds}), and
 * allocation starts above the highest one. This does not rewrite or split
 * logical revisions; see the #926 policy.
 */
export function inferStartingRevisionIdState(...docs: Document[]): RevisionIdState {
  const state = createRevisionIdState();
  reserveRevisionIds(state, ...docs);
  return state;
}

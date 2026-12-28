import { childElements, isW } from './dom-helpers.js';
import { OOXML, W } from './namespaces.js';

/**
 * Give a note or comment reference a run of its own and return that run.
 *
 * A reference often shares its run with text: the file has it that way, or
 * opening the document merged neighbouring runs with the same formatting.
 * Marking the shared run as deleted would delete the text too (#2067). What
 * stands before and after the reference moves to runs with the same
 * formatting. A run that already holds only the reference is returned as is.
 */
export function isolateReferenceRun(run: Element, ref: Element): Element {
  if (canWrapRunAsIs(run, ref)) {
    return run;
  }

  const parent = run.parentNode;
  const doc = run.ownerDocument;
  if (!parent || !doc) {
    throw new Error('Reference run is detached');
  }

  const beforeNodes: Node[] = [];
  const afterNodes: Node[] = [];
  let seenRef = false;

  for (const child of Array.from(run.childNodes)) {
    if (child === ref) {
      seenRef = true;
      continue;
    }
    if (child.nodeType === 1 && isW(child as Element, W.rPr)) {
      continue;
    }
    if (seenRef) {
      afterNodes.push(child);
    } else {
      beforeNodes.push(child);
    }
  }

  const beforeRun = beforeNodes.length > 0 ? cloneRunShell(run) : null;
  const referenceRun = cloneRunShell(run);
  const afterRun = afterNodes.length > 0 ? cloneRunShell(run) : null;

  if (beforeRun) {
    parent.insertBefore(beforeRun, run);
    for (const child of beforeNodes) {
      beforeRun.appendChild(child);
    }
  }

  parent.insertBefore(referenceRun, run);
  run.removeChild(ref);
  referenceRun.appendChild(ref);

  if (afterRun) {
    parent.insertBefore(afterRun, run);
    for (const child of afterNodes) {
      afterRun.appendChild(child);
    }
  }

  parent.removeChild(run);
  return referenceRun;
}

function canWrapRunAsIs(run: Element, ref: Element): boolean {
  for (const child of childElements(run)) {
    if (child === ref) continue;
    if (isW(child, W.rPr)) continue;
    return false;
  }
  return true;
}

function cloneRunShell(run: Element): Element {
  const doc = run.ownerDocument;
  if (!doc) throw new Error('Run has no ownerDocument');

  const clone = doc.createElementNS(OOXML.W_NS, 'w:r');
  for (const child of childElements(run)) {
    if (isW(child, W.rPr)) {
      clone.appendChild(child.cloneNode(true));
      break;
    }
  }
  return clone;
}

/** The text of a run's `w:t` elements. Tabs, breaks and marks add nothing to it. */
export function plainRunText(run: Element): string {
  return Array.from(run.getElementsByTagNameNS(OOXML.W_NS, W.t)).map((text) => text.textContent ?? '').join('');
}

const BLANKS: ReadonlySet<string> = new Set(['tab', 'br', 'cr', 'lastRenderedPageBreak']);

/**
 * Whether a run holds the number mark of a note or comment (`mark`) and at most
 * blanks beside it: spaces, tabs or breaks. Those belong to the mark. Anything
 * else beside it is part of the note and must be read and edited like the
 * content of any other run (#2080).
 */
export function isMarkRun(run: Element, mark: string): boolean {
  return run.getElementsByTagNameNS(OOXML.W_NS, mark).length > 0 && childElements(run).every((child) =>
    isW(child, W.rPr) || isW(child, mark)
    || (child.namespaceURI === OOXML.W_NS && BLANKS.has(child.localName))
    || (isW(child, W.t) && (child.textContent ?? '').trim() === ''));
}

/**
 * Redline minimality measurement for the quality ratchet.
 *
 * Accept/Reject parity says a redline is *correct*; it says nothing about
 * whether it is *minimal*: deleting and re-inserting every paragraph is
 * correct too. This measures, for one comparison:
 *
 * - `changedTokens`: non-whitespace tokens inside revision wrappers the
 *   comparison authored (`w:ins`, `w:del`, `w:moveFrom`, `w:moveTo` whose
 *   `w:author` is the comparison author) in the returned main story;
 * - `lowerBound`: the minimal insert/delete token edit distance between the
 *   original's Reject All text and the revised document's Accept All text,
 *   computed with Myers' O(ND) diff over the same tokens. No redline that
 *   expresses the change with insertions and deletions can mark fewer tokens
 *   (a move counts in full on both sides, as the bound does);
 * - `ratio`: changedTokens / max(lowerBound, 1). 1.0 is token-minimal.
 *
 * Measured under `token-minimal` grouping, since the default
 * `readable-semantic` grouping deliberately absorbs short unchanged spans.
 * Production-hardening plan item 0.5.
 */

import { DOMParser, type Element as XmlElement, type Node as XmlNode } from '@xmldom/xmldom';
import { stripXmlLeadingNoise } from '@usejunior/docx-core';
import { DocxArchive } from '@usejunior/docx-core';
import { tokenizeComparisonText } from '../textAlignment.js';
import { acceptAllChanges, extractTextWithParagraphs, rejectAllChanges } from '../tagged/trackChangesAcceptorAst.js';

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const WRAPPERS = new Set(['ins', 'del', 'moveFrom', 'moveTo']);
const TEXT_LEAVES = new Set(['t', 'delText']);

export interface RedlineQuality {
  changedTokens: number;
  lowerBound: number;
  ratio: number;
}

/** Non-whitespace comparison tokens of a text. */
export function significantTokens(text: string): string[] {
  return tokenizeComparisonText(text).filter((token) => !/^\s+$/u.test(token));
}

/**
 * Myers' greedy O((N+M)·D) shortest edit script length (insertions plus
 * deletions) between two token sequences.
 */
export function tokenEditDistance(a: readonly string[], b: readonly string[]): number {
  // Common prefix/suffix cost nothing and shrink the search.
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start += 1;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA -= 1;
    endB -= 1;
  }
  const ids = new Map<string, number>();
  const intern = (token: string) => {
    let id = ids.get(token);
    if (id === undefined) {
      id = ids.size;
      ids.set(token, id);
    }
    return id;
  };
  const x = Int32Array.from(a.slice(start, endA), intern);
  const y = Int32Array.from(b.slice(start, endB), intern);
  const n = x.length;
  const m = y.length;
  if (n === 0 || m === 0) return n + m;
  const max = n + m;
  const offset = max + 1;
  const v = new Int32Array(2 * max + 3);
  for (let d = 0; d <= max; d += 1) {
    for (let k = -d; k <= d; k += 2) {
      let i: number;
      if (k === -d || (k !== d && v[offset + k - 1]! < v[offset + k + 1]!)) i = v[offset + k + 1]!;
      else i = v[offset + k - 1]! + 1;
      let j = i - k;
      while (i < n && j < m && x[i] === y[j]) {
        i += 1;
        j += 1;
      }
      v[offset + k] = i;
      if (i >= n && j >= m) return d;
    }
  }
  return max;
}

function parse(xml: string) {
  return new DOMParser().parseFromString(stripXmlLeadingNoise(xml), 'text/xml');
}

/** Non-whitespace tokens inside comparison-authored revision wrappers. */
export function comparisonChangedTokens(documentXml: string, author: string): number {
  const document = parse(documentXml);
  let count = 0;
  const visit = (node: XmlNode, inside: boolean): void => {
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (child.nodeType !== 1) continue;
      const element = child as XmlElement;
      if (element.namespaceURI !== W_NS) {
        visit(element, inside);
        continue;
      }
      if (WRAPPERS.has(element.localName ?? "")) {
        const ours = element.getAttributeNS(W_NS, 'author') === author;
        visit(element, inside || ours);
        continue;
      }
      if (TEXT_LEAVES.has(element.localName ?? "")) {
        if (inside) count += significantTokens(element.textContent ?? '').length;
        continue;
      }
      visit(element, inside);
    }
  };
  visit(document.documentElement as unknown as XmlNode, false);
  return count;
}

async function mainStory(bytes: Uint8Array): Promise<string> {
  const archive = await DocxArchive.load(bytes as Buffer);
  return archive.getDocumentXml();
}

/** Measure one comparison's returned main story against the token lower bound. */
export async function measureRedlineQuality(
  original: Uint8Array,
  revised: Uint8Array,
  output: Uint8Array,
  author: string,
): Promise<RedlineQuality> {
  const [originalXml, revisedXml, outputXml] = await Promise.all([
    mainStory(original),
    mainStory(revised),
    mainStory(output),
  ]);
  const before = significantTokens(extractTextWithParagraphs(rejectAllChanges(originalXml)));
  const after = significantTokens(extractTextWithParagraphs(acceptAllChanges(revisedXml)));
  const lowerBound = tokenEditDistance(before, after);
  const changedTokens = comparisonChangedTokens(outputXml, author);
  return { changedTokens, lowerBound, ratio: changedTokens / Math.max(lowerBound, 1) };
}

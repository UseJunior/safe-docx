import type { Node as MarkdocNode } from '@markdoc/markdoc';
import { HEADING_FORMAT_LEVELS, type CreationProfile, type HeadingFormatLevel } from './profile.js';
import { lineOf, soleInlineTag } from './validate.js';

/**
 * Run-in headings (#1782): which `##` and `###` headings run in to the
 * paragraph after them, read from the source and the style profile alone.
 * The lowering joins each such heading's paragraph and the next one; the
 * source oracle expects the joined paragraph. Both take the decision from
 * here, as both take keep-with-next from `keep-next-rules.ts`.
 */

/** The code of the warning a heading that cannot run in gives. */
export const RUN_IN_HEADING_WARNING = 'RUN_IN_HEADING_STANDS_ALONE' as const;

/** A heading of a run-in level that stands alone, and why. Printed on stderr; it never changes the outputs. */
export type RunInHeadingWarning = { code: typeof RUN_IN_HEADING_WARNING; message: string; line?: number };

/** The punctuation that already ends a run-in heading; any other heading is followed by a period. */
export const RUN_IN_HEADING_END = /[.:;?!]$/u;

/**
 * The headings that run in: each heading, by its node, with the paragraph
 * whose text joins it; and a warning for each heading of a run-in level that
 * stands alone.
 */
export type RunInHeadings = { joins: Map<MarkdocNode, MarkdocNode>; warnings: RunInHeadingWarning[] };

/** The `headingFormats` level of a `##` (`"1"`) or `###` (`"2"`) heading node, or undefined for any other node. */
export function headingFormatLevel(node: MarkdocNode): HeadingFormatLevel | undefined {
  return node.type === 'heading' ? HEADING_FORMAT_LEVELS[Number(node.attributes.level) - 2] : undefined;
}

/** Every id a `{% xref show="text" /%}` names, anywhere in the tree (footnote bodies and table cells included). */
function textReferenceTargets(nodes: readonly MarkdocNode[]): Set<string> {
  const out = new Set<string>();
  const visit = (node: MarkdocNode) => {
    if (node.type === 'tag' && node.tag === 'xref' && node.attributes.show === 'text' && node.attributes.to !== undefined) out.add(String(node.attributes.to));
    for (const child of node.children) visit(child);
  };
  nodes.forEach(visit);
  return out;
}

/** A footnote body: no block of the body, so a heading runs in over it to the paragraph after it. */
function isFootnoteBody(node: MarkdocNode): boolean {
  return (node.type === 'tag' ? node : soleInlineTag(node))?.tag === 'footnote';
}

/** What a block that keeps a heading from running in is, for the warning. */
function describeBlock(node: MarkdocNode): string {
  const tag = node.type === 'tag' ? node : soleInlineTag(node);
  if (tag) return `a {% ${tag.tag} %}`;
  switch (node.type) {
    case 'heading': return 'a heading';
    case 'list': return 'a list';
    case 'blockquote': return 'a quotation';
    default: return `a ${node.type}`;
  }
}

/**
 * Decide which headings run in. A heading runs in when the style profile's
 * `headingFormats` sets `runIn` for its level and the next block of the body
 * (a footnote body is skipped) is a plain paragraph: not a block tag, a
 * list, a quotation, a table or another heading. A heading that is the
 * target of a text cross-reference stands alone, since the reference would
 * otherwise show the paragraph's body text too. Every heading of a run-in
 * level that stands alone gets a warning saying why; none is an error.
 */
export function runInHeadingJoins(children: readonly MarkdocNode[], profile: Pick<CreationProfile, 'headingFormats'>): RunInHeadings {
  const joins = new Map<MarkdocNode, MarkdocNode>();
  const warnings: RunInHeadingWarning[] = [];
  const runInLevels = new Set(HEADING_FORMAT_LEVELS.filter((level) => profile.headingFormats?.[level]?.runIn === true));
  if (runInLevels.size === 0) return { joins, warnings };
  const textTargets = textReferenceTargets(children);
  children.forEach((node, index) => {
    const level = headingFormatLevel(node);
    if (level === undefined || !runInLevels.has(level)) return;
    const hashes = '#'.repeat(Number(node.attributes.level));
    const warn = (why: string) => {
      const line = lineOf(node);
      warnings.push({
        code: RUN_IN_HEADING_WARNING,
        message: `This ${hashes} heading stands alone instead of running in to the next paragraph (headingFormats "${level}" runIn): ${why}.`,
        ...(line === undefined ? {} : { line }),
      });
    };
    const id = node.attributes.id === undefined ? undefined : String(node.attributes.id);
    if (id !== undefined && textTargets.has(id)) {
      warn(`{% xref to="${id}" show="text" /%} shows its text, which would then include the body text`);
      return;
    }
    let next = index + 1;
    while (next < children.length && isFootnoteBody(children[next]!)) next += 1;
    const body = children[next];
    if (body === undefined) warn('nothing follows it');
    else if (body.type === 'paragraph' && soleInlineTag(body) === undefined) joins.set(node, body);
    else warn(`${describeBlock(body)} follows it, not a paragraph`);
  });
  return { joins, warnings };
}

import { parseXml } from '../primitives/xml.js';
import { OOXML } from '../primitives/namespaces.js';
import { appendAll } from '../primitives/bounded_spread.js';

export interface FieldStory {
  label: string;
  xml: string;
}

export type FieldStructureIssue = {
  code: string;
  message: string;
  story?: string;
  element?: string;
};

/**
 * Incremental complex-field traversal for one story, retained across paragraphs.
 * Readers omit the issue callback to tolerate malformed markers; validators
 * supply it to report the existing strict marker rules. Separators are optional.
 * A result is visible only after every enclosing field has left its code region.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.18
 */
export class FieldTraversal {
  private readonly separators: boolean[] = [];

  constructor(
    private readonly story = 'document',
    private readonly onIssue?: (issue: FieldStructureIssue) => void,
  ) {}

  isInsideFieldCode(): boolean {
    return this.separators.some((separated) => !separated);
  }

  advance(type: string | null): void {
    if (type === 'begin') {
      this.separators.push(false);
    } else if (type === 'separate') {
      if (this.separators.length === 0) {
        this.report('FIELD_STRAY_SEPARATOR', `Field separator appears outside an open field in ${this.story}`);
      } else if (this.separators[this.separators.length - 1]) {
        this.report('FIELD_DUPLICATE_SEPARATOR', `Field at depth ${this.separators.length} has more than one separator in ${this.story}`);
      } else {
        this.separators[this.separators.length - 1] = true;
      }
    } else if (type === 'end') {
      if (this.separators.length === 0) {
        this.report('FIELD_STRAY_END', `Field end appears outside an open field in ${this.story}`);
      } else {
        this.separators.pop();
      }
    } else {
      this.report('FIELD_UNKNOWN_CHAR_TYPE', `w:fldChar has missing or unknown w:fldCharType '${type ?? '(missing)'}' in ${this.story}`);
    }
  }

  finish(): void {
    if (this.separators.length > 0) {
      this.report('FIELD_UNCLOSED_DEPTH', `Field story ${this.story} ends with ${this.separators.length} unclosed field level(s)`);
    }
  }

  private report(code: string, message: string): void {
    this.onIssue?.({ code, message, story: this.story, element: 'w:fldChar' });
  }
}

function isW(el: Element, localName: string): boolean {
  return el.namespaceURI === OOXML.W_NS && el.localName === localName;
}

function getWAttr(el: Element, localName: string): string | null {
  return el.getAttributeNS(OOXML.W_NS, localName) ?? el.getAttribute(`w:${localName}`);
}

function allW(root: Document | Element, localName: string): Element[] {
  return Array.from(root.getElementsByTagNameNS(OOXML.W_NS, localName)) as Element[];
}

/**
 * @deprecated `w:fldChar` inside `<w:del>` is valid, so a `true` result is not a
 * defect. Word and Aspose both emit it. Retained only so existing callers keep
 * compiling; do not gate on it. See {@link collectFieldStructureIssues}.
 */
export function hasFldCharInsideDel(documentXml: string): boolean {
  const root = parseXml(documentXml).documentElement;
  let insideDelDepth = 0;
  let violation = false;

  function scan(node: Element): void {
    if (violation) return;
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (child.nodeType !== 1) continue;
      const el = child as Element;
      if (isW(el, 'del')) {
        insideDelDepth++;
        scan(el);
        insideDelDepth--;
        if (violation) return;
        continue;
      }
      if (isW(el, 'fldChar') && insideDelDepth > 0) {
        violation = true;
        return;
      }
      scan(el);
    }
  }

  scan(root);
  return violation;
}

/**
 * Reports structural complex-field violations without evaluating field codes.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.18
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.22
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
 * @ooxmlSpec ooxml.ecma376.5ed.part1.fields.complex-field-characters
 * @see https://github.com/UseJunior/safe-docx/issues/645
 * @see https://github.com/UseJunior/safe-docx/issues/941
 */
export function collectFieldStructureIssues(input: string | FieldStory[]): FieldStructureIssue[] {
  if (typeof input === 'string') {
    return collectFieldStructureIssuesForStory(input, 'document');
  }

  const issues: FieldStructureIssue[] = [];
  for (const story of input) {
    appendAll(issues, collectFieldStructureIssuesForStory(story.xml, story.label));
  }
  return issues;
}

/**
 * Text-placement rules added for the AI revision validator. They are NOT part
 * of `validateFieldStructure`: that boolean is pinned extensionally against
 * the comparison engine's validation model by the differential
 * differential harness, so its rule set must not grow.
 */
const TEXT_PLACEMENT_ISSUE_CODES = new Set([
  'TEXT_INSIDE_DELETION',
  'INSTRUCTION_TEXT_INSIDE_DELETION',
  'DELETED_TEXT_OUTSIDE_DELETION',
]);

export function validateFieldStructure(input: string | FieldStory[]): boolean {
  return collectFieldStructureIssues(input)
    .filter((issue) => !TEXT_PLACEMENT_ISSUE_CODES.has(issue.code))
    .length === 0;
}

function collectStrictStackIssuesForStory(xml: string, story: string): FieldStructureIssue[] {
  const root = parseXml(xml).documentElement;
  const issues: FieldStructureIssue[] = [];
  const traversal = new FieldTraversal(story, (issue) => issues.push(issue));

  function scan(node: Element): void {
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (child.nodeType !== 1) continue;
      const element = child as Element;
      if (isW(element, 'fldChar')) {
        const type = getWAttr(element, 'fldCharType');
        traversal.advance(type);
      }
      scan(element);
    }
  }

  scan(root);
  traversal.finish();
  return issues;
}

/**
 * Reports strict runtime field-story violations without changing the
 * pinned `validateFieldStructure` predicate.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.18
 */
export function collectStrictFieldStructureIssues(
  input: string | FieldStory[],
): FieldStructureIssue[] {
  const stories = typeof input === 'string'
    ? [{ label: 'document', xml: input }]
    : input;
  const issues: FieldStructureIssue[] = [];
  for (const story of stories) {
    appendAll(issues, collectFieldStructureIssuesForStory(story.xml, story.label));
    appendAll(issues, collectStrictStackIssuesForStory(story.xml, story.label));
  }
  return issues;
}

export function validateStrictFieldStructure(input: string | FieldStory[]): boolean {
  return collectStrictFieldStructureIssues(input)
    .filter((issue) => !TEXT_PLACEMENT_ISSUE_CODES.has(issue.code))
    .length === 0;
}

function collectFieldStructureIssuesForStory(documentXml: string, story: string): FieldStructureIssue[] {
  const issues: FieldStructureIssue[] = [];
  const root = parseXml(documentXml).documentElement;

  const allFldChars = allW(root, 'fldChar');
  const allInstrTexts = allW(root, 'instrText');
  const allDelInstrTexts = allW(root, 'delInstrText');
  const allText = allW(root, 't');

  let begins = 0;
  let ends = 0;
  for (const fc of allFldChars) {
    const type = getWAttr(fc, 'fldCharType');
    if (type === 'begin') begins++;
    else if (type === 'end') ends++;
  }
  if (begins !== ends) {
    issues.push({
      code: 'FIELD_BEGIN_END_MISMATCH',
      message: `Field begin/end count mismatch in ${story}: begin=${begins}, end=${ends}`,
      story,
      element: 'w:fldChar',
    });
  }

  if (
    allFldChars.length === 0 &&
    allInstrTexts.length === 0 &&
    allDelInstrTexts.length === 0 &&
    allText.length === 0
  ) {
    return issues;
  }

  let depth = 0;
  const pastSeparatorAtDepth: number[] = [];
  let insideDelDepth = 0;
  // Move sources may retain ordinary w:t. Continue accepting legacy delText
  // there, but only a true deletion requires deletion text vocabulary.
  let insideMoveFromDepth = 0;

  function push(code: string, message: string, element: string): void {
    issues.push({ code, message, story, element });
  }

  function isInsideOpenFieldCodeRegion(): boolean {
    for (let fieldDepth = 1; fieldDepth <= depth; fieldDepth++) {
      if (!pastSeparatorAtDepth[fieldDepth]) return true;
    }
    return false;
  }

  function scan(node: Element): void {
    for (let child = node.firstChild; child; child = child.nextSibling) {
      if (child.nodeType !== 1) continue;
      const el = child as Element;

      if (isW(el, 'del')) {
        insideDelDepth++;
        scan(el);
        insideDelDepth--;
        continue;
      }

      if (isW(el, 'moveFrom')) {
        insideMoveFromDepth++;
        scan(el);
        insideMoveFromDepth--;
        continue;
      }

      if (isW(el, 'fldChar')) {
        // `w:fldChar` inside `<w:del>` is NOT a violation. The Transitional WML
        // schema reaches it (w:del -> CT_RunTrackChange -> EG_ContentRunContent
        // -> w:r -> EG_RunInnerContent), and Word 16.112 and Aspose.Words 25.10
        // both emit whole deleted fields that way on real input, producing
        // schema-valid output. The rule this once enforced (issue #217) came
        // from a research summary rather than the standard; enforcing it left
        // deleted fields as unrenderable husks. See insertWholeDeletedField.
        const type = getWAttr(el, 'fldCharType');
        if (type === 'begin') {
          depth++;
          pastSeparatorAtDepth[depth] = 0;
        } else if (type === 'separate') {
          if (depth > 0) pastSeparatorAtDepth[depth] = 1;
        } else if (type === 'end') {
          if (depth > 0) depth--;
        }
      } else if (isW(el, 'instrText')) {
        if (!isInsideOpenFieldCodeRegion()) {
          push('INSTRUCTION_TEXT_OUTSIDE_FIELD_CODE', 'w:instrText must appear inside an open field code region', 'w:instrText');
        }
        // Deleted field code is w:delInstrText (ECMA-376 Part 1 §17.16.13), as
        // deleted text is w:delText (#209).
        if (insideDelDepth > 0) {
          push('INSTRUCTION_TEXT_INSIDE_DELETION', 'w:instrText must not appear inside w:del; use w:delInstrText', 'w:instrText');
        }
      } else if (isW(el, 'delInstrText')) {
        if (insideDelDepth === 0) {
          push('DELETED_INSTRUCTION_TEXT_OUTSIDE_DELETION', 'w:delInstrText must appear inside w:del', 'w:delInstrText');
        }
        if (!isInsideOpenFieldCodeRegion()) {
          push('DELETED_INSTRUCTION_TEXT_OUTSIDE_FIELD_CODE', 'w:delInstrText must appear inside an open field code region', 'w:delInstrText');
        }
      } else if (isW(el, 't') && insideDelDepth > 0) {
        push('TEXT_INSIDE_DELETION', 'w:t must not appear inside w:del; use w:delText', 'w:t');
      } else if (isW(el, 'delText') && insideDelDepth === 0 && insideMoveFromDepth === 0) {
        push('DELETED_TEXT_OUTSIDE_DELETION', 'w:delText must appear inside w:del or w:moveFrom', 'w:delText');
      }

      scan(el);
    }
  }

  scan(root);
  return issues;
}

import { describe, expect } from 'vitest';
import { testAllure } from '../testing/allure-test.js';
import { readZipText } from '../primitives/zip.js';
import { parseXml } from '../primitives/xml.js';
import { generateDocx } from './compile.js';
import { GenerationSpecError } from './errors.js';
import { checkGeneratedPackage } from './structural-checks.js';
import type { DocumentSpec, InlineSpec, ParagraphSpec } from './types.js';

const TEST_FEATURE = 'add-docx-generation';
const test = testAllure.epic('Document Generation').withLabels({ feature: TEST_FEATURE });

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

/** A body paragraph with a span-level note over "within 30 days" (two notes) and a bookmark, plus a plain paragraph. */
function rangedSpec(runs?: InlineSpec[], extra: Partial<ParagraphSpec> = {}): DocumentSpec {
  return {
    meta: { title: 'Ranges', author: 'Jane Doe', createdIso: '2026-06-11T00:00:00Z' },
    sections: [{
      blocks: [
        {
          kind: 'paragraph',
          bookmark: 'Delivery',
          runs: runs ?? [
            { kind: 'text', text: 'Deliver the Services ' },
            { kind: 'commentRange', edge: 'start', key: 'term', notes: [{ text: 'Confirm the period.' }, { text: 'Second note.', author: 'John Smith', dateIso: '2026-06-10T12:00:00Z' }] },
            { kind: 'text', text: 'within ' },
            { kind: 'text', text: '30 days', bold: true },
            { kind: 'commentRange', edge: 'end', key: 'term' },
            { kind: 'text', text: '.' },
          ],
          ...extra,
        },
        { kind: 'paragraph', runs: [{ kind: 'text', text: 'Plain.' }] },
      ],
    }],
  };
}

function children(element: Element): Element[] {
  return Array.from(element.childNodes).filter((node): node is Element => node.nodeType === 1);
}

/** The first body paragraph's children as `name` or `name:id`, a run as its text or `r:commentReference:<id>`. */
function shape(paragraph: Element): string[] {
  return children(paragraph).filter((child) => child.localName !== 'pPr').map((child) => {
    const id = child.getAttributeNS(W, 'id') || child.getAttribute('w:id');
    if (child.localName !== 'r') return `${child.localName}:${id}`;
    const reference = children(child).find((node) => node.localName === 'commentReference');
    if (reference) return `r:commentReference:${reference.getAttribute('w:id')}`;
    return `r:${children(child).filter((node) => node.localName === 't').map((node) => node.textContent).join('')}`;
  });
}

function specError(spec: DocumentSpec): Promise<GenerationSpecError | undefined> {
  return generateDocx(spec).then(() => undefined, (error: unknown) => error as GenerationSpecError);
}

describe('span-level drafting notes (comment ranges)', () => {
  test('each note of a range is one comment over exactly the span, ids shared with bookmarks', async () => {
    const buffer = await generateDocx(rangedSpec());
    expect((await checkGeneratedPackage(buffer)).issues).toEqual([]);
    const document = parseXml((await readZipText(buffer, 'word/document.xml'))!);
    const paragraph = document.getElementsByTagNameNS(W, 'p').item(0)!;
    expect(shape(paragraph)).toEqual([
      'bookmarkStart:1',
      'r:Deliver the Services ',
      'commentRangeStart:2',
      'commentRangeStart:3',
      'r:within ',
      'r:30 days',
      'commentRangeEnd:2',
      'commentRangeEnd:3',
      'r:commentReference:2',
      'r:commentReference:3',
      'r:.',
      'bookmarkEnd:1',
    ]);
    const comments = parseXml((await readZipText(buffer, 'word/comments.xml'))!);
    const entries = Array.from(comments.getElementsByTagNameNS(W, 'comment')).map((comment) => ({
      id: comment.getAttribute('w:id'),
      author: comment.getAttribute('w:author'),
      date: comment.getAttribute('w:date'),
      text: comment.textContent,
    }));
    expect(entries).toEqual([
      { id: '2', author: 'Jane Doe', date: '2026-06-11T00:00:00Z', text: 'Confirm the period.' },
      { id: '3', author: 'John Smith', date: '2026-06-10T12:00:00Z', text: 'Second note.' },
    ]);
    expect(await readZipText(buffer, 'word/commentsExtended.xml')).toContain('w15:commentEx');
    // Deterministic: the same spec gives the same bytes.
    expect(Buffer.compare(buffer, await generateDocx(rangedSpec()))).toBe(0);
  });

  test('with drafting notes disabled a range writes nothing', async () => {
    const buffer = await generateDocx(rangedSpec(), { includeDraftingNotes: false });
    const document = parseXml((await readZipText(buffer, 'word/document.xml'))!);
    expect(shape(document.getElementsByTagNameNS(W, 'p').item(0)!)).toEqual(['bookmarkStart:1', 'r:Deliver the Services ', 'r:within ', 'r:30 days', 'r:.', 'bookmarkEnd:1']);
    expect(await readZipText(buffer, 'word/comments.xml')).toBeNull();
  });

  test('malformed ranges fail spec validation', async () => {
    const text = (value: string): InlineSpec => ({ kind: 'text', text: value });
    const start = (key: string, notes: Array<{ text: string }> | undefined = [{ text: 'n' }]): InlineSpec => ({ kind: 'commentRange', edge: 'start', key, ...(notes ? { notes } : {}) });
    const end = (key: string): InlineSpec => ({ kind: 'commentRange', edge: 'end', key });
    const cases: Array<[string, DocumentSpec, RegExp]> = [
      ['unclosed', rangedSpec([start('a'), text('x')]), /opens without closing/u],
      ['unopened', rangedSpec([text('x'), end('a')]), /closes without opening/u],
      ['reopened', rangedSpec([start('a'), text('x'), end('a'), start('a'), text('y'), end('a')]), /opens more than once/u],
      ['no notes', rangedSpec([start('a', []), text('x'), end('a')]), /at least one note/u],
      ['empty note', rangedSpec([start('a', [{ text: '' }]), text('x'), end('a')]), /non-empty text/u],
      ['notes on end', rangedSpec([start('a'), text('x'), { kind: 'commentRange', edge: 'end', key: 'a', notes: [{ text: 'n' }] }]), /start edge/u],
      ['bad edge', rangedSpec([{ kind: 'commentRange', edge: 'middle' as 'start', key: 'a', notes: [{ text: 'n' }] }]), /start or end/u],
      ['no key', rangedSpec([{ kind: 'commentRange', edge: 'start', key: '', notes: [{ text: 'n' }] }, text('x')]), /non-empty key/u],
      ['in a footnote', rangedSpec([text('x'), { kind: 'footnote', blocks: [{ kind: 'paragraph', runs: [start('a'), text('n'), end('a')] }] }]), /cannot live in footnotes/u],
    ];
    for (const [name, spec, message] of cases) {
      const error = await specError(spec);
      expect(error, name).toBeInstanceOf(GenerationSpecError);
      expect(error!.message, name).toMatch(message);
    }
    const header = rangedSpec([text('x')]);
    header.sections[0]!.headers = { default: { blocks: [{ kind: 'paragraph', runs: [start('h'), text('Header'), end('h')] }] } };
    expect((await specError(header))!.message).toMatch(/headers or footers/u);
  });
});

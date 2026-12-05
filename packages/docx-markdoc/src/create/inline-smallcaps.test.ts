import JSZip from 'jszip';
import { describe, expect } from 'vitest';
import { parseXml, type ParagraphSpec } from '@usejunior/docx-core';
import { testAllure } from '../../../docx-core/src/testing/allure-test.js';
import { defaultPreset } from '../markdocx/default-theme.js';
import type { InlineStyle, Theme } from '../markdocx/engine.js';
import { renderMarkdocxToDocumentSpec } from '../markdocx/render.js';
import { createDocumentFromMarkdoc } from './create.js';
import { lowerCreationMarkdoc } from './lower.js';
import { projectSourceText } from './oracle.js';
import { pullCreationEdits } from './pull.js';

const TEST_FEATURE = 'add-markdoc-create-inline-smallcaps';
const test = testAllure.epic('DOCX Markdoc').withLabels({
  feature: TEST_FEATURE,
  story: 'Issue 1606 inline small caps in created documents',
  severity: 'critical',
});

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

/** One body run as Word sees it: its text (a w:tab reads as \t) and its direct formatting. */
type RunView = { text: string; smallCaps?: true; u?: string; b?: true; i?: true; highlight?: string };

function child(parent: Element, localName: string): Element | undefined {
  return Array.from(parent.childNodes).find((node): node is Element => node.nodeType === 1 && (node as Element).namespaceURI === W && (node as Element).localName === localName);
}

function runView(run: Element): RunView {
  const text = Array.from(run.childNodes)
    .filter((node): node is Element => node.nodeType === 1 && (node as Element).namespaceURI === W)
    .map((node) => (node.localName === 't' ? node.textContent ?? '' : node.localName === 'tab' ? '\t' : node.localName === 'br' ? '\n' : ''))
    .join('');
  const rPr = child(run, 'rPr');
  const smallCaps = rPr && child(rPr, 'smallCaps');
  const u = rPr && child(rPr, 'u');
  const highlight = rPr && child(rPr, 'highlight');
  // Only the "on" form is ever emitted: an explicit w:val would be a different (unexpected) shape.
  if (smallCaps && smallCaps.hasAttributeNS(W, 'val')) throw new Error(`unexpected w:smallCaps w:val on run "${text}"`);
  return {
    text,
    ...(smallCaps ? { smallCaps: true as const } : {}),
    ...(u ? { u: u.getAttributeNS(W, 'val') ?? '' } : {}),
    ...(rPr && child(rPr, 'b') ? { b: true as const } : {}),
    ...(rPr && child(rPr, 'i') ? { i: true as const } : {}),
    ...(highlight ? { highlight: highlight.getAttributeNS(W, 'val') ?? '' } : {}),
  };
}

/** Every body paragraph (table cells included) as its list of runs, read from the DOCX bytes through the DOM. */
async function bodyRuns(docx: Buffer): Promise<RunView[][]> {
  const document = parseXml(await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string'));
  return Array.from(document.getElementsByTagNameNS(W, 'p'))
    .map((paragraph) => Array.from(paragraph.getElementsByTagNameNS(W, 'r')).map(runView).filter((run) => run.text));
}

/** The child element names of every run property block that holds w:smallCaps, in document order. */
async function smallCapsPropertyOrders(docx: Buffer): Promise<string[][]> {
  const document = parseXml(await (await JSZip.loadAsync(docx)).file('word/document.xml')!.async('string'));
  return Array.from(document.getElementsByTagNameNS(W, 'rPr'))
    .filter((rPr) => child(rPr, 'smallCaps'))
    .map((rPr) => Array.from(rPr.childNodes).filter((node): node is Element => node.nodeType === 1).map((node) => node.localName));
}

async function failure(source: string): Promise<{ code?: string; message: string } | undefined> {
  return createDocumentFromMarkdoc(source).then(() => undefined, (error: { code?: string; message: string }) => error);
}

/** Replace exactly one occurrence of `find` in `xml`. */
function once(xml: string, find: string, replace: string): string {
  const at = xml.indexOf(find);
  if (at === -1 || xml.indexOf(find, at + 1) !== -1) throw new Error(`expected exactly one ${JSON.stringify(find)}`);
  return `${xml.slice(0, at)}${replace}${xml.slice(at + find.length)}`;
}

async function editDocument(docx: Buffer, edit: (xml: string) => string): Promise<Buffer> {
  const zip = await JSZip.loadAsync(docx);
  zip.file('word/document.xml', edit(await zip.file('word/document.xml')!.async('string')));
  return zip.generateAsync({ type: 'nodebuffer' });
}

describe('Traceability: inline small caps in created documents', () => {
  test.openspec('[SDX-MDOC-SMALLCAPS-01] an article title in small caps sets only the tagged text in small capitals')(
    'Scenario: an article title in small caps sets only the tagged text in small capitals',
    async () => {
      // The issue's repro: a paragraph holding only the tag.
      const repro = await createDocumentFromMarkdoc('---\ntitle: T\n---\n\n{% smallcaps %}Certain Definitions{% /smallcaps %}\n');
      expect(repro.certificate.passed).toBe(true);
      expect(repro.certificate.checks.roundTrip.passed).toBe(true);
      expect(await bodyRuns(repro.docx)).toContainEqual([{ text: 'Certain Definitions', smallCaps: true }]);

      const source = [
        'ARTICLE I\t{% smallcaps %}Certain Definitions{% /smallcaps %}. The terms below have these meanings.',
        '',
        'Plain text with no small caps.',
      ].join('\n');
      const created = await createDocumentFromMarkdoc(source);
      expect(created.certificate.passed).toBe(true);
      expect(created.certificate.checks.roundTrip.passed).toBe(true);

      const [title, plain] = await bodyRuns(created.docx);
      // The label, tab and period stay in ordinary letters.
      expect(title).toEqual([
        { text: 'ARTICLE I\t' },
        { text: 'Certain Definitions', smallCaps: true },
        { text: '. The terms below have these meanings.' },
      ]);
      expect(plain).toEqual([{ text: 'Plain text with no small caps.' }]);
      expect(created.readback.paragraphs).toEqual([
        'ARTICLE I\tCertain Definitions. The terms below have these meanings.',
        'Plain text with no small caps.',
      ]);
    },
  );

  test.openspec('[SDX-MDOC-SMALLCAPS-02] small caps nests with bold, italic and underline and passes the round trip')(
    'Scenario: small caps nests with bold, italic and underline and passes the round trip',
    async () => {
      const source = [
        '## {% smallcaps %}Closing{% /smallcaps %} Conditions',
        '',
        '{% smallcaps %}**Bold** and *italic*{% /smallcaps %} then **bold {% smallcaps %}inside{% /smallcaps %}** and {% u %}{% smallcaps %}both{% /smallcaps %}{% /u %} and {% smallcaps %}{% u %}***all four***{% /u %}{% /smallcaps %} and {% smallcaps %}a{% /smallcaps %}{% smallcaps %}djacent{% /smallcaps %}.',
        '',
        'Due {% smallcaps %}{% fill %}Closing Date{% /fill %}{% /smallcaps %} or {% fill %}{% smallcaps %}Outside{% /smallcaps %} Date{% /fill %}, per {% literal %}[{% smallcaps %}sic{% /smallcaps %}]{% /literal %}.',
        '',
        '{% smallcaps %}Defined Term{% /smallcaps %}',
        '',
        '1. Buyer shall deliver the {% smallcaps %}Escrow Amount{% /smallcaps %}.',
        '',
        '{% table %}',
        '* Term',
        '---',
        '* {% smallcaps %}Cash{% /smallcaps %}',
        '{% /table %}',
        '',
        '{% signer date="Date: ___" %}{% smallcaps %}Jane Roe{% /smallcaps %}, Director{% /signer %}',
      ].join('\n');
      const created = await createDocumentFromMarkdoc(source);
      expect(created.certificate.passed).toBe(true);
      expect(created.certificate.checks.roundTrip.passed).toBe(true);

      const [heading, mixed, fills, sole, item, header, cell, signer] = await bodyRuns(created.docx);
      expect(heading).toEqual([{ text: 'Closing', smallCaps: true }, { text: ' Conditions' }]);
      // Same-format neighbours merge, so adjacent {% smallcaps %} tags give one run.
      expect(mixed).toEqual([
        { text: 'Bold', smallCaps: true, b: true },
        { text: ' and ', smallCaps: true },
        { text: 'italic', smallCaps: true, i: true },
        { text: ' then ' },
        { text: 'bold ', b: true },
        { text: 'inside', smallCaps: true, b: true },
        { text: ' and ' },
        { text: 'both', smallCaps: true, u: 'single' },
        { text: ' and ' },
        { text: 'all four', smallCaps: true, u: 'single', b: true, i: true },
        { text: ' and ' },
        { text: 'adjacent', smallCaps: true },
        { text: '.' },
      ]);
      // Around a fill the brackets are small caps too; inside one only its text is. Literal content may be small caps.
      expect(fills).toEqual([
        { text: 'Due ' },
        { text: '[Closing Date]', smallCaps: true, highlight: 'yellow' },
        { text: ' or ' },
        { text: '[', highlight: 'yellow' },
        { text: 'Outside', smallCaps: true, highlight: 'yellow' },
        { text: ' Date]', highlight: 'yellow' },
        { text: ', per [' },
        { text: 'sic', smallCaps: true },
        { text: '].' },
      ]);
      expect(sole).toEqual([{ text: 'Defined Term', smallCaps: true }]);
      expect(item).toEqual([{ text: 'Buyer shall deliver the ' }, { text: 'Escrow Amount', smallCaps: true }, { text: '.' }]);
      expect(header).toEqual([{ text: 'Term', b: true }]);
      expect(cell).toEqual([{ text: 'Cash', smallCaps: true }]);
      expect(signer!.filter((run) => run.smallCaps)).toEqual([{ text: 'Jane Roe', smallCaps: true }]);

      // w:smallCaps sits where CT_RPr puts it: after b and i, before u.
      const orders = await smallCapsPropertyOrders(created.docx);
      expect(orders).toContainEqual(['b', 'bCs', 'i', 'iCs', 'smallCaps', 'u']);
      for (const order of orders) {
        const at = (name: string) => order.indexOf(name);
        if (at('b') !== -1) expect(at('b')).toBeLessThan(at('smallCaps'));
        if (at('i') !== -1) expect(at('i')).toBeLessThan(at('smallCaps'));
        if (at('u') !== -1) expect(at('smallCaps')).toBeLessThan(at('u'));
        if (at('highlight') !== -1) expect(at('smallCaps')).toBeLessThan(at('highlight'));
      }

      // {% smallcaps %} keeps its surroundings: a bracket fill-in crossing its boundary stays highlighted, a legend
      // stays unhighlighted, and a {% smallcaps %} inside another adds nothing.
      const brackets = await createDocumentFromMarkdoc([
        '---', 'fill-ins: brackets', '---', '',
        'Pay {% smallcaps %}[the{% /smallcaps %} Price] and [the {% smallcaps %}Fee]{% /smallcaps %} now.', '',
        '{% smallcaps %}outer {% smallcaps %}inner{% /smallcaps %} outer{% /smallcaps %}.', '',
        '{% legend %}The {% smallcaps %}[term]{% /smallcaps %}.{% /legend %}',
      ].join('\n'));
      expect(brackets.certificate.passed).toBe(true);
      const [crossing, nested, legend] = await bodyRuns(brackets.docx);
      expect(crossing).toEqual([
        { text: 'Pay ' },
        { text: '[the', smallCaps: true, highlight: 'yellow' },
        { text: ' Price]', highlight: 'yellow' },
        { text: ' and ' },
        { text: '[the ', highlight: 'yellow' },
        { text: 'Fee]', smallCaps: true, highlight: 'yellow' },
        { text: ' now.' },
      ]);
      expect(nested).toEqual([{ text: 'outer inner outer', smallCaps: true }, { text: '.' }]);
      expect(legend).toEqual([{ text: 'The ' }, { text: '[term]', smallCaps: true }, { text: '.' }]);

      // A paragraph holding only {% smallcaps %} is a body paragraph, both when lowered and in the oracle's own reading.
      expect(created.lowering.blocks.map((block) => block.kind)).toEqual(['heading', 'body', 'body', 'body', 'list', 'table', 'signer']);
      expect(projectSourceText(source).body.map((entry) => entry.text)).toContain('Defined Term');
      const lowered = lowerCreationMarkdoc('{% smallcaps %}Defined Term{% /smallcaps %}').spec.sections[0]!.blocks[0] as ParagraphSpec;
      expect(lowered.runs).toEqual([{ kind: 'text', text: 'Defined Term', smallCaps: true }]);
    },
  );

  test.openspec('[SDX-MDOC-SMALLCAPS-03] malformed small caps fails closed')(
    'Scenario: malformed small caps fails closed',
    async () => {
      expect(await failure('Pay the {% smallcaps %}{% /smallcaps %} now.')).toMatchObject({ code: 'INVALID_SMALL_CAPS', message: expect.stringMatching(/\{% smallcaps %\}.*line 1/) });
      expect(await failure('Pay the {% smallcaps /%} now.')).toMatchObject({ code: 'INVALID_SMALL_CAPS' });
      expect(await failure('Pay the {% smallcaps style="all" %}Price{% /smallcaps %}.')).toMatchObject({ code: 'UNSUPPORTED_CREATION_ATTRIBUTE' });
      expect(await failure('Lead.\n\n{% smallcaps %}\nCertain Definitions\n{% /smallcaps %}')).toMatchObject({ code: 'UNSUPPORTED_CREATION_TAG' });
      // Word writes a text cross-reference's result in the target's own formatting, so small caps cannot wrap one.
      expect(await failure('## Scope {% #scope %}\n\nSee {% smallcaps %}{% xref to="scope" show="text" /%}{% /smallcaps %}.')).toMatchObject({ code: 'INVALID_CROSS_REFERENCE' });
      // Inside a {% tc %} entry, which checkInline does not walk, the same attribute and empty-tag checks apply.
      expect(await failure('{% tc level=1 %}{% smallcaps style="all" %}Term{% /smallcaps %}{% /tc %}')).toMatchObject({ code: 'UNSUPPORTED_CREATION_ATTRIBUTE' });
      expect(await failure('{% tc level=1 %}**Term{% smallcaps /%}**{% /tc %}')).toMatchObject({ code: 'INVALID_SMALL_CAPS' });
      expect(await failure('{% tc level=1 %}{% u style="double" %}Term{% /u %}{% /tc %}')).toMatchObject({ code: 'UNSUPPORTED_CREATION_ATTRIBUTE' });
      const entry = await createDocumentFromMarkdoc('{% tc level=1 %}**{% smallcaps %}Term{% /smallcaps %}**{% /tc %}');
      expect(entry.certificate.passed).toBe(true);
      expect((await bodyRuns(entry.docx))[0]).toEqual([{ text: 'Term', smallCaps: true, b: true }]);
      // Footnote text cannot carry small caps (creation verifies a note by importing it as an annotation, whose runs
      // have no small caps), so a small-caps tag in a note, or a text reference in a note to a small-caps target,
      // fails before any output instead of after the build.
      expect(await failure('Text{% fnref id="n" /%}.\n\n{% footnote id="n" %}Plain {% smallcaps %}Note{% /smallcaps %}.{% /footnote %}')).toMatchObject({ code: 'INVALID_FOOTNOTE', message: expect.stringContaining('{% smallcaps %}') });
      const target = '## {% smallcaps %}Scope{% /smallcaps %} Terms {% #scope %}\n\n';
      expect(await failure(`${target}Text{% fnref id="n" /%}.\n\n{% footnote id="n" %}See {% xref to="scope" show="text" /%}.{% /footnote %}`)).toMatchObject({ code: 'XREF_TEXT_TARGET_UNSUPPORTED', message: expect.stringContaining('{% smallcaps %}') });
      // In body text the same text reference is fine and its cached result keeps the target's small caps.
      const body = await createDocumentFromMarkdoc(`${target}See {% xref to="scope" show="text" /%}.`);
      expect(body.certificate.passed).toBe(true);
      expect((await bodyRuns(body.docx))[1]).toContainEqual({ text: 'Scope', smallCaps: true });
      // Small-caps whitespace is text, not an empty tag.
      const blank = await createDocumentFromMarkdoc('Name: {% smallcaps %}   {% /smallcaps %}');
      expect((await bodyRuns(blank.docx))[0]).toEqual([{ text: 'Name: ' }, { text: '   ', smallCaps: true }]);
    },
  );

  test.openspec('[SDX-MDOC-SMALLCAPS-04] the generic engine passes small caps to the theme and the default preset sets it')(
    'Scenario: the generic engine passes small caps to the theme and the default preset sets it',
    () => {
      const spec = renderMarkdocxToDocumentSpec('Pay {% smallcaps %}**the**\n`Price`{% /smallcaps %} now.');
      const runs = (spec.sections[0]!.blocks[0] as ParagraphSpec).runs;
      expect(runs).toEqual([
        { kind: 'text', text: 'Pay ', bold: undefined, italic: undefined },
        { kind: 'text', text: 'the', bold: true, italic: undefined, smallCaps: true },
        { kind: 'text', text: ' ', bold: undefined, italic: undefined, smallCaps: true },
        { kind: 'text', text: 'Price', bold: undefined, italic: undefined, smallCaps: true },
        { kind: 'text', text: ' now.', bold: undefined, italic: undefined },
      ]);
      expect(runs.filter((run) => run.kind === 'text' && !('smallCaps' in run)).map((run) => (run.kind === 'text' ? run.text : ''))).toEqual(['Pay ', ' now.']);
      // A field inside {% smallcaps %} is set in small caps by the default preset as well, and nests with {% u %}.
      const field = renderMarkdocxToDocumentSpec('{% u %}{% smallcaps %}{% field name="price" /%}{% /smallcaps %}{% /u %}', { resolveField: () => ({ text: 'Price', filled: false }) });
      expect((field.sections[0]!.blocks[0] as ParagraphSpec).runs).toEqual([{ kind: 'text', text: '[Price]', bold: true, italic: undefined, underline: 'single', smallCaps: true }]);
      // A custom theme receives smallCaps in the inline style; turning it into run formatting is the theme's job.
      const seen: Array<[string, InlineStyle['smallCaps']]> = [];
      const recording: Theme = { ...defaultPreset.theme, renderText: (text, style) => { seen.push([text, style.smallCaps]); return [{ kind: 'text', text }]; } };
      renderMarkdocxToDocumentSpec('The {% smallcaps %}*term*{% /smallcaps %}.', { preset: { ...defaultPreset, theme: recording } });
      expect(seen).toEqual([['The ', undefined], ['term', true], ['.', undefined]]);
    },
  );

  test.openspec('[SDX-MDOC-SMALLCAPS-05] pull keeps small caps on edited text and writes it back for an added paragraph')(
    'Scenario: pull keeps small caps on edited text and writes it back for an added paragraph',
    async () => {
      const source = [
        'ARTICLE I\t{% smallcaps %}Certain Definitions{% /smallcaps %}. The terms below apply.',
        '',
        'Closing paragraph.',
        '',
      ].join('\n');
      const base = await createDocumentFromMarkdoc(source);

      // An edit inside the small-caps text keeps the tag around the new words.
      const reworded = await editDocument(base.docx, (xml) => once(xml, '>Certain Definitions<', '>Certain Defined Terms<'));
      const edited = await pullCreationEdits({ source, base, edited: reworded });
      expect(edited.diagnostics).toEqual([]);
      expect(edited.complete).toBe(true);
      expect(edited.pulledSource).toContain('{% smallcaps %}Certain Defined Terms{% /smallcaps %}');

      // A paragraph added in Word with small-caps, bold and underlined words is written back with the matching tags.
      const added = await editDocument(base.docx, (xml) => {
        const close = xml.indexOf('</w:p>', xml.indexOf('Closing paragraph.'));
        const paragraph = '<w:p><w:pPr><w:pStyle w:val="BodyText"/></w:pPr>'
          + '<w:r><w:t xml:space="preserve">Plain, </w:t></w:r>'
          + '<w:r><w:rPr><w:smallCaps/></w:rPr><w:t xml:space="preserve">small</w:t></w:r>'
          + '<w:r><w:t xml:space="preserve"> and </w:t></w:r>'
          + '<w:r><w:rPr><w:b/><w:smallCaps/><w:u w:val="single"/></w:rPr><w:t xml:space="preserve">stressed</w:t></w:r>'
          + '<w:r><w:t xml:space="preserve"> words.</w:t></w:r></w:p>';
        return `${xml.slice(0, close + '</w:p>'.length)}${paragraph}${xml.slice(close + '</w:p>'.length)}`;
      });
      const pulled = await pullCreationEdits({ source, base, edited: added });
      expect(pulled.diagnostics).toEqual([]);
      expect(pulled.complete).toBe(true);
      expect(pulled.pulledSource).toContain('Plain, {% smallcaps %}small{% /smallcaps %} and {% u %}{% smallcaps %}**stressed**{% /smallcaps %}{% /u %} words.');

      // The pulled source builds again with small caps on exactly those runs.
      const rebuilt = await createDocumentFromMarkdoc(pulled.pulledSource!);
      const runs = (await bodyRuns(rebuilt.docx)).find((paragraph) => paragraph.some((run) => run.text.startsWith('Plain')));
      expect(runs).toEqual([
        { text: 'Plain, ' },
        { text: 'small', smallCaps: true },
        { text: ' and ' },
        { text: 'stressed', smallCaps: true, u: 'single', b: true },
        { text: ' words.' },
      ]);
    },
  );
});

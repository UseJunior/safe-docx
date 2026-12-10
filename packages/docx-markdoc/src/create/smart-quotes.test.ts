import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import Markdoc from '@markdoc/markdoc';
import JSZip from 'jszip';
import { afterEach, describe, expect } from 'vitest';
import { parseXml, serializeXml } from '@usejunior/docx-core';
import { testAllure } from '../../../docx-core/src/testing/allure-test.js';
import { lintCreationSource } from './cli-create.js';
import { formatPullReport } from './cli-pull.js';
import { createDocumentFromMarkdoc, notesCheck, smartQuotesCheck } from './create.js';
import { projectSourceText } from './oracle.js';
import { pullCreationEdits } from './pull.js';
import { curlSourceQuotes, keptStraight, smartQuoteMismatch, straightenTypedQuotes } from './smart-quotes.js';

const TEST_FEATURE = 'add-created-smart-quotes';
const test = testAllure
  .epic('DOCX Markdoc')
  .withLabels({
    feature: TEST_FEATURE,
    story: 'Issue 1801 curly quotes from the style profile',
    severity: 'critical',
  });

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const PROFILE = { typography: { smartQuotes: true } };

/** Synthetic text throughout. */
const SOURCE = [
  '---',
  'heading-numbers: legal',
  'auto-xref: true',
  'footer: "The Seller\'s Copy"',
  '---',
  '# The "Widget" Agreement',
  '',
  '## Definitions {% #defs %}',
  '',
  '### Defined Terms {% #terms %}',
  '',
  '"**Widget**" means the device described in Schedule 1. The Seller\'s widgets are sold "as is" and ***without exception***.',
  '',
  'Under Section 1.01\'s terms and "Section 1.01", and {% xref to="terms" /%}\'s heading, the Buyer\'s note applies.{% fnref id="f1" /%}',
  '',
  'A \'90s design, rock \'n\' roll, a 5\'10" frame, a dash -"quote" and (‘typed’ ’90s), {% literal %}"kept"{% /literal %} and {% fill %}"Name"{% /fill %}\'s seal.',
  '',
  '{% table %}',
  '* Term',
  '* Meaning',
  '---',
  '* "Widget"',
  '* the Seller\'s device',
  '{% /table %}',
  '',
  '{% footnote id="f1" %}',
  'The "note" is the Buyer\'s.',
  '{% /footnote %}',
  '',
  '{% signer name="Pat O\'Brien" date="Date: ____" /%}',
  '',
].join('\n');

const elements = (root: Document | Element, name: string): Element[] => Array.from(root.getElementsByTagNameNS(W, name));

async function part(docx: Buffer, name: string): Promise<Document> {
  return parseXml(await (await JSZip.loadAsync(docx)).file(name)!.async('string'));
}

/** Each paragraph of a part as its w:t text. */
async function paragraphTexts(docx: Buffer, name: string): Promise<string[]> {
  return elements(await part(docx, name), 'p').map((paragraph) => elements(paragraph, 't').map((t) => t.textContent ?? '').join(''));
}

/** A copy of a DOCX with one part changed through the DOM. */
async function withPart(docx: Buffer, name: string, change: (document: Document) => void): Promise<Buffer> {
  const zip = await JSZip.loadAsync(docx);
  const document = parseXml(await zip.file(name)!.async('string'));
  change(document);
  zip.file(name, serializeXml(document));
  return zip.generateAsync({ type: 'nodebuffer' });
}

/** Replace text in the first w:t of word/document.xml holding `find`. */
async function editText(docx: Buffer, find: string, replace: string): Promise<Buffer> {
  return withPart(docx, 'word/document.xml', (document) => {
    const node = elements(document, 't').find((t) => (t.textContent ?? '').includes(find));
    if (!node) throw new Error(`no w:t holds ${find}`);
    node.textContent = node.textContent!.replace(find, replace);
  });
}

/** A source parsed and curled, as each paragraph's text. */
function curled(source: string): string[] {
  const ast = Markdoc.parse(source);
  curlSourceQuotes(ast);
  const texts: string[] = [];
  for (const node of ast.walk()) {
    if (node.type === 'inline') texts.push([...node.walk()].filter((child) => child.type === 'text').map((child) => String(child.attributes.content)).join(''));
  }
  return texts;
}

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })));
});

describe('Traceability: curly quotes from the style profile', () => {
  test.openspec('[SDX-MDOC-SMARTQ-01] smartQuotes curls the text by the rule, across inline markup and next to cross-references')(
    'Scenario: smartQuotes curls the text by the rule, across inline markup and next to cross-references',
    async () => {
      const created = await createDocumentFromMarkdoc(SOURCE, { profile: PROFILE });
      expect(created.certificate.passed).toBe(true);
      expect(created.certificate.checks.smartQuotes).toMatchObject({ passed: true, mismatches: [], negativeControlDetected: true });
      expect(created.certificate.checks.smartQuotes!.quotes).toBeGreaterThan(20);
      const body = await paragraphTexts(created.docx, 'word/document.xml');
      // The issue's repro, the title, a table cell.
      expect(body).toContain('The “Widget” Agreement');
      expect(body).toContain('“Widget” means the device described in Schedule 1. The Seller’s widgets are sold “as is” and without exception.');
      expect(body).toContain('“Widget”');
      expect(body).toContain('the Seller’s device');
      // Next to linked references (auto-xref and a typed xref): the digits and the word Section are unchanged.
      expect(body.find((text) => text.startsWith('Under '))).toBe('Under Section 1.01’s terms and “Section 1.01”, and Section 1.01’s heading, the Buyer’s note applies.');
      // The documented edge cases, a typed curly quote, a literal, and a fill-in's brackets.
      expect(body.find((text) => text.startsWith('A '))).toBe('A ‘90s design, rock ‘n’ roll, a 5’10” frame, a dash -“quote” and (‘typed’ ’90s), "kept" and [“Name”]’s seal.');
      // An attribute value (the signer's name) and the frontmatter's footer are written as typed.
      expect(body.some((text) => text.includes("Pat O'Brien"))).toBe(true);
      expect((await paragraphTexts(created.docx, 'word/footer1.xml')).join('')).toContain("The Seller's Copy");
      // The footnote.
      expect((await paragraphTexts(created.docx, 'word/footnotes.xml')).some((text) => text.includes('The “note” is the Buyer’s.'))).toBe(true);
      // The text mirror reads the curled text.
      expect(created.text).toContain('The Seller’s widgets');
    },
  );

  test.openspec('[SDX-MDOC-SMARTQ-01] smartQuotes curls the text by the rule, across inline markup and next to cross-references')(
    'Scenario: the rule reads the character before each quote across inline nodes',
    async () => {
      expect(curled('**"Widget"** and "**Widget**" and *\'x\'*')).toEqual(['“Widget” and “Widget” and ‘x’']);
      expect(curled('"\'Hi,\' she said."')).toEqual(['“‘Hi,’ she said.”']);
      expect(curled('a—"b" [\'c\'] {% u %}"d"{% /u %}')).toEqual(['a—“b” [‘c’] “d”']);
      expect(curled('A\n"c"')).toEqual(['A\u201cc\u201d']);
      // A notes-to-draft anchor is read through; its rationale paragraph is a run of its own.
      expect(curled('The {% ntd id="t" %}"term"{% /ntd %}\'s end.\n\n{% rationale for="t" visibility="external-facing" %}\n"Check" it.\n{% /rationale %}')).toEqual(['The “term”’s end.', '“Check” it.']);
      expect(straightenTypedQuotes('The “A” and ’90s', 4, '“A” and ’90s')).toBe('"A" and ’90s');
      // A {% tc %} entry's text is read where it stands in its paragraph.
      expect(curled('See{% tc level=1 %}"Index"{% /tc %} and {% tc level=1 %}Index{% /tc %}"quote".')).toEqual(['See”Index” and Index”quote”.']);
      // Right after a cross-reference's field the character before a quote reads as a word.
      expect(straightenTypedQuotes('Target (’s', 8, '’s', new Set([8]))).toBe("'s");
      expect(straightenTypedQuotes('Target (’s', 8, '’s')).toBe('’s');
    },
  );

  test.openspec('[SDX-MDOC-SMARTQ-01] smartQuotes curls the text by the rule, across inline markup and next to cross-references')(
    'Scenario: table-of-contents entries and text cross-references keep the quotes of the text they copy',
    async () => {
      const source = [
        '# T',
        '',
        '{% toc /%}',
        '',
        '## Target ( {% #t %}',
        '',
        'See{% tc level=1 %}"Index"{% /tc %} and {% tc level=1 %}Entry{% /tc %}"quote".',
        '',
        'See {% xref to="t" show="text" /%}"up" and {% xref to="t" show="text" /%} "down".',
        '',
      ].join('\n');
      const created = await createDocumentFromMarkdoc(source, { profile: PROFILE });
      expect(created.certificate.passed).toBe(true);
      expect(created.certificate.checks.smartQuotes).toMatchObject({ passed: true, negativeControlDetected: true });
      const body = created.readback.paragraphs;
      expect(body).toContain('See”Index” and Entry”quote”.');
      expect(body).toContain('See Target (”up” and Target ( “down”.');
      expect(body).toContain('”Index”');
      // A TC entry still cannot hold a backslash under smart quotes.
      await expect(createDocumentFromMarkdoc('# T\n\n{% toc /%}\n\nSee{% tc level=1 %}a\\\\b{% /tc %}.\n', { profile: PROFILE })).rejects.toMatchObject({ code: 'INVALID_TOC_ENTRY' });
    },
  );

  test.openspec('[SDX-MDOC-SMARTQ-01] smartQuotes curls the text by the rule, across inline markup and next to cross-references')(
    'Scenario: notes to draft curl in footnotes and in comments',
    async () => {
      const source = [
        '# T',
        '',
        'The Provider will deliver the {% ntd id="term" %}"Services" within 30 days{% /ntd %}.',
        '',
        '{% rationale for="term" visibility="external-facing" %}',
        'The Buyer\'s "delivery" period is open.',
        '{% /rationale %}',
        '',
      ].join('\n');
      for (const mode of ['footnotes', 'comments'] as const) {
        const created = await createDocumentFromMarkdoc(source, { profile: PROFILE, notes: { mode } });
        expect(created.certificate.passed, mode).toBe(true);
        expect(created.certificate.checks.notes?.passed, mode).toBe(true);
        expect(created.readback.paragraphs.join('\n')).toContain('the “Services” within 30 days.');
        const notes = mode === 'footnotes' ? created.readback.footnotes.flat() : created.readback.comments.flatMap((comment) => comment.body);
        expect(notes.join('\n'), mode).toContain('The Buyer’s “delivery” period is open.');
      }
    },
  );

  test.openspec('[SDX-MDOC-SMARTQ-02] without smartQuotes the text is written as typed, and invalid values fail closed')(
    'Scenario: without smartQuotes the text is written as typed, and invalid values fail closed',
    async () => {
      const house = await createDocumentFromMarkdoc(SOURCE);
      expect(house.certificate.passed).toBe(true);
      expect(house.certificate.checks.smartQuotes).toBeUndefined();
      expect(house.text).toContain('The Seller\'s widgets are sold "as is"');
      expect(house.lowering.profile).not.toHaveProperty('typography');
      for (const profile of [{ typography: {} }, { typography: { smartQuotes: false } }]) {
        const built = await createDocumentFromMarkdoc(SOURCE, { profile });
        expect(Buffer.compare(built.docx, house.docx), JSON.stringify(profile)).toBe(0);
        expect(built.text).toBe(house.text);
        expect(built.lowering.profile).not.toHaveProperty('typography');
        expect(JSON.stringify(built.certificate), JSON.stringify(profile)).toBe(JSON.stringify(house.certificate));
      }
      const directory = await mkdtemp(path.join(tmpdir(), 'smart-quotes-'));
      directories.push(directory);
      await writeFile(path.join(directory, 'source.mdoc'), '# T\n\nText.\n');
      for (const [typography, message] of [
        [true, 'typography must be an object'],
        [null, 'typography must be an object'],
        [{ curlyQuotes: true }, "typography has unknown key 'curlyQuotes'"],
        [{ smartQuotes: 'yes' }, 'typography.smartQuotes must be true or false'],
        [{ smartQuotes: null }, 'typography.smartQuotes must be true or false'],
      ] as const) {
        await expect(createDocumentFromMarkdoc('# T\n\nText.\n', { profile: { typography } }), JSON.stringify(typography)).rejects.toMatchObject({ code: 'INVALID_CREATION_PROFILE', message: expect.stringContaining(message) });
        await writeFile(path.join(directory, 'profile.json'), JSON.stringify({ typography }));
        await expect(lintCreationSource(path.join(directory, 'source.mdoc'), { profilePath: path.join(directory, 'profile.json') }), JSON.stringify(typography)).rejects.toMatchObject({ code: 'INVALID_CREATION_PROFILE', message: expect.stringContaining(message) });
      }
      // The check reserves no character: the stand-in it marks quotes with may be typed, or written as an entity.
      for (const text of ['A  "b" .', 'A &#57344; "b".']) {
        const kept = await createDocumentFromMarkdoc(`# T\n\n${text}\n`, { profile: PROFILE });
        expect(kept.certificate.passed, text).toBe(true);
        expect(kept.readback.paragraphs[1], text).toMatch(/^A  “b”/u);
      }
    },
  );

  test.openspec('[SDX-MDOC-SMARTQ-03] verification catches quotes not curled by the rule')(
    'Scenario: verification catches quotes not curled by the rule',
    async () => {
      // A lowering that leaves one quote straight fails the round trip against the curled source projection.
      const straight = createDocumentFromMarkdoc(SOURCE, {
        profile: PROFILE,
        transformLowering: (lowering) => {
          const spec = JSON.parse(JSON.stringify(lowering.spec).replace('Seller\\u2019s widgets', "Seller's widgets").replace('Seller’s widgets', "Seller's widgets"));
          return { ...lowering, spec };
        },
      });
      await expect(straight).rejects.toMatchObject({ code: 'CREATION_VERIFICATION_FAILED', message: expect.stringContaining('roundTrip') });
      // The check reads the projection against the rule: a quote turned the wrong way, left straight, or a changed
      // attribute value is reported, and a correct projection passes.
      const projection = projectSourceText(SOURCE, { profile: PROFILE });
      expect(smartQuotesCheck(SOURCE, { profile: PROFILE }, projection)).toMatchObject({ passed: true, negativeControlDetected: true });
      const index = projection.body.findIndex((entry) => entry.text.includes('Seller’s widgets'));
      for (const [from, to] of [['Seller’s', "Seller's"], ['“as is”', '”as is”'], ['Seller’s', 'Seller‘s']] as const) {
        const wrong = { ...projection, body: projection.body.map((entry, i) => (i === index ? { ...entry, text: entry.text.replace(from, to) } : entry)) };
        const check = smartQuotesCheck(SOURCE, { profile: PROFILE }, wrong);
        expect(check.passed, to).toBe(false);
        expect(check.mismatches[0]).toMatchObject({ where: `body paragraph ${index + 1}` });
      }
      const signer = projection.body.findIndex((entry) => entry.text.includes("O'Brien"));
      const curledName = { ...projection, body: projection.body.map((entry, i) => (i === signer ? { ...entry, text: entry.text.replace("O'Brien", 'O’Brien') } : entry)) };
      expect(smartQuotesCheck(SOURCE, { profile: PROFILE }, curledName).passed).toBe(false);
      const mark = '';
      const paragraph = (plain: string, marked: string, curledText: string, more = {}) => ({ where: 'p', plain, marked, curled: curledText, ...more });
      expect(smartQuoteMismatch(paragraph('"a"', `${mark}a${mark}`, '“a”'))).toBeUndefined();
      expect(smartQuoteMismatch(paragraph('"a"', `${mark}a${mark}`, '"a”'))).toMatchObject({ offset: 0, expected: '“', actual: '"' });
      expect(smartQuoteMismatch(paragraph('ab', 'ab', 'abc'))).toMatchObject({ offset: 2 });
      expect(smartQuoteMismatch(paragraph('ab', 'a', 'ab'))).toMatchObject({ offset: 1, expected: '2 characters', actual: '2 characters (1 marked)' });
      expect(smartQuoteMismatch(paragraph('ab', 'a', 'abc'))).toMatchObject({ offset: 1, expected: '2 characters', actual: '3 characters (1 marked)' });
      // A quote the rule does not read (a literal's) must stay as projected; one right after a field reads a word.
      expect(smartQuoteMismatch(paragraph('"a"', '"a"', '“a”'))).toMatchObject({ offset: 0, expected: '"' });
      expect(smartQuoteMismatch(paragraph("('s", `(${mark}s`, '(’s', { fieldEnds: new Set([1]) }))).toBeUndefined();
      expect(smartQuoteMismatch(paragraph("('s", `(${mark}s`, '(’s'))).toMatchObject({ offset: 1, expected: '‘' });
      // A copied span (a text cross-reference, a table-of-contents entry) needs only the family.
      expect(smartQuoteMismatch(paragraph('"a"', `${mark}a${mark}`, '”a“', { copied: [[0, 3]] }))).toBeUndefined();
      expect(smartQuoteMismatch(paragraph('"a"', `${mark}a${mark}`, '’a“', { copied: [[0, 3]] }))).toMatchObject({ offset: 0, expected: '”' });

      // A dropped note repeating, with straight quotes, a phrase the document shows in {% literal %} is not a leak.
      const repeated = [
        '# T',
        '',
        'See {% ntd id="t" %}the provider{% /ntd %}. {% literal %}"Displayed phrase here"{% /literal %}.',
        '',
        '{% rationale for="t" visibility="internal" %}',
        '"Displayed phrase here".',
        '{% /rationale %}',
        '',
      ].join('\n');
      const quiet = await createDocumentFromMarkdoc(repeated, { profile: PROFILE });
      expect(quiet.certificate.checks.notes).toMatchObject({ passed: true, leak: { checkedTexts: 1, negativeControlDetected: true } });
      // The note's own spelling, with its quotes curled, is still searched for exactly: planted in an attribute, it is found.
      const planted = await withPart(quiet.docx, 'word/document.xml', (document) => {
        const body = elements(document, 'body')[0]!;
        const paragraph = document.createElementNS(W, 'w:p');
        const bookmark = document.createElementNS(W, 'w:bookmarkStart');
        bookmark.setAttributeNS(W, 'w:id', '999');
        bookmark.setAttributeNS(W, 'w:name', '\u201cDisplayed phrase here\u201d.');
        paragraph.appendChild(bookmark);
        body.insertBefore(paragraph, body.lastChild);
      });
      const found = await notesCheck(repeated, quiet.lowering.notes.settings, projectSourceText(repeated, { profile: PROFILE }), quiet.readback, planted, true);
      expect(found).toMatchObject({ passed: false, leak: { leakedParts: ['word/document.xml'] } });
      // So is any other spelling of it than the document's own: one straight and one curly quote.
      const mixed = await withPart(quiet.docx, 'word/document.xml', (document) => {
        const body = elements(document, 'body')[0]!;
        const paragraph = document.createElementNS(W, 'w:p');
        const bookmark = document.createElementNS(W, 'w:bookmarkStart');
        bookmark.setAttributeNS(W, 'w:id', '999');
        bookmark.setAttributeNS(W, 'w:name', '"Displayed phrase here\u201d.');
        paragraph.appendChild(bookmark);
        body.insertBefore(paragraph, body.lastChild);
      });
      const mixedFound = await notesCheck(repeated, quiet.lowering.notes.settings, projectSourceText(repeated, { profile: PROFILE }), quiet.readback, mixed, true);
      expect(mixedFound).toMatchObject({ passed: false, leak: { leakedParts: ['word/document.xml'] } });
      // A longer note that starts with a shorter one, both shown: the longer one in a spelling of its own is found,
      // as text and as an escaped attribute value.
      const nested = [
        '# T',
        '',
        'See {% ntd id="short" %}the provider{% /ntd %} and {% ntd id="long" %}the recipient{% /ntd %}. {% literal %}"Displayed phrase here" "Additional words here".{% /literal %}',
        '',
        '{% rationale for="short" visibility="internal" %}',
        '"Displayed phrase here"',
        '{% /rationale %}',
        '',
        '{% rationale for="long" visibility="internal" %}',
        '"Displayed phrase here" "Additional words here".',
        '{% /rationale %}',
        '',
      ].join('\n');
      const nestedBuilt = await createDocumentFromMarkdoc(nested, { profile: PROFILE });
      expect(nestedBuilt.certificate.checks.notes).toMatchObject({ passed: true, leak: { leakedParts: [] } });
      for (const markup of [
        '<w:p><w:r><w:t>"Displayed phrase here" \u201cAdditional words here\u201d.</w:t></w:r></w:p>',
        '<w:p><w:bookmarkStart w:id="999" w:name="&quot;Displayed phrase here&quot; \u201cAdditional words here\u201d."/></w:p>',
        '<!--&quot;Displayed phrase here&#34; \u201cAdditional words here\u201d.-->',
        '<!--&#0034;Displayed phrase here&#x22; &#8220;Additional words here&#x201D;.-->',
      ]) {
        const zip = await JSZip.loadAsync(nestedBuilt.docx);
        zip.file('word/document.xml', (await zip.file('word/document.xml')!.async('string')).replace('</w:body>', `${markup}</w:body>`));
        const check = await notesCheck(nested, nestedBuilt.lowering.notes.settings, projectSourceText(nested, { profile: PROFILE }), nestedBuilt.readback, await zip.generateAsync({ type: 'nodebuffer' }), true);
        expect(check, markup).toMatchObject({ passed: false, leak: { leakedParts: ['word/document.xml'] } });
      }
      // A note whose curled text the document shows exactly: another spelling of it is still found.
      const visible = ['# T', '', 'See {% ntd id="v" %}the provider{% /ntd %}. The "Widget" is sold here.', '', '{% rationale for="v" visibility="internal" %}', 'The "Widget" is sold here.', '{% /rationale %}', ''].join('\n');
      const visibleBuilt = await createDocumentFromMarkdoc(visible, { profile: PROFILE });
      expect(visibleBuilt.certificate.checks.notes).toMatchObject({ passed: true, leak: { leakedParts: [] } });
      const visibleZip = await JSZip.loadAsync(visibleBuilt.docx);
      visibleZip.file('word/document.xml', (await visibleZip.file('word/document.xml')!.async('string')).replace('</w:body>', '<!--The "Widget" is sold here.--></w:body>'));
      const visibleLeak = await notesCheck(visible, visibleBuilt.lowering.notes.settings, projectSourceText(visible, { profile: PROFILE }), visibleBuilt.readback, await visibleZip.generateAsync({ type: 'nodebuffer' }), true);
      expect(visibleLeak).toMatchObject({ passed: false, leak: { leakedParts: ['word/document.xml'] } });
      // A note's text the document shows in two spellings, then in all three: the build passes, and the third spelling
      // is still found while one is left.
      for (const marks of [["'", '\u2019'], ["'", '\u2019', '\u2018']]) {
        const many = ['# T', '', 'See {% ntd id="m" %}the provider{% /ntd %}.', '', ...marks.map((mark) => `{% literal %}The provider${mark}s terms apply.{% /literal %}\n`), "{% rationale for=\"m\" visibility=\"internal\" %}", "The provider's terms apply.", '{% /rationale %}', ''].join('\n');
        const manyBuilt = await createDocumentFromMarkdoc(many, { profile: PROFILE });
        expect(manyBuilt.certificate.checks.notes).toMatchObject({ passed: true, leak: { leakedParts: [], negativeControlDetected: marks.length === 2 ? true : 'not applicable' } });
      }
      // The document's own spelling, escaped in raw XML only, is not reported.
      const ownZip = await JSZip.loadAsync(nestedBuilt.docx);
      ownZip.file('word/document.xml', (await ownZip.file('word/document.xml')!.async('string')).replace('</w:body>', '<!--&quot;Displayed phrase here&quot; &quot;Additional words here&quot;.--></w:body>'));
      const own = await notesCheck(nested, nestedBuilt.lowering.notes.settings, projectSourceText(nested, { profile: PROFILE }), nestedBuilt.readback, await ownZip.generateAsync({ type: 'nodebuffer' }), true);
      expect(own).toMatchObject({ passed: true, leak: { leakedParts: [] } });
    },
  );

  test.openspec('[SDX-MDOC-SMARTQ-04] pull writes the source back with straight quotes')(
    'Scenario: pull writes the source back with straight quotes',
    async () => {
      const base = await createDocumentFromMarkdoc(SOURCE, { profile: PROFILE });
      expect(await pullCreationEdits({ source: SOURCE, profile: PROFILE, base, edited: base.docx })).toMatchObject({ complete: true, diagnostics: [], changes: [] });

      // New text typed in Word with curly quotes the rule makes lands straight; one the rule would not make is kept.
      const typed = await editText(base.docx, 'sold “as is”', 'sold “where is” and the Buyer’s ’90s');
      const pulled = await pullCreationEdits({ source: SOURCE, profile: PROFILE, base, edited: typed });
      expect(pulled.diagnostics).toEqual([]);
      expect(pulled.complete).toBe(true);
      expect(pulled.pulledSource).toBe(SOURCE.replace('sold "as is"', 'sold "where is" and the Buyer\'s ’90s'));

      // A straight quote typed in Word is kept straight in a {% literal %}, and counted: the build would curl it.
      const straight = await editText(base.docx, 'sold “as is”', 'sold "as is"');
      const reported = await pullCreationEdits({ source: SOURCE, profile: PROFILE, base, edited: straight });
      expect(reported).toMatchObject({ complete: true, diagnostics: [], straightQuotesKept: 2 });
      const report = { edited: 'edited.docx', source: 'sample.mdoc', certificate: 'sample.verification.json', changes: reported.changes, diagnostics: [], complete: true, straightQuotesKept: 2 };
      expect(formatPullReport(report, true)).toContain('NOTE STRAIGHT_QUOTES_KEPT: 2 straight quote(s)');
      expect(formatPullReport({ ...report, straightQuotesKept: undefined }, true)).not.toContain('STRAIGHT_QUOTES_KEPT');
      expect(reported.pulledSource).toBe(SOURCE.replace('sold "as is"', 'sold {% literal %}"{% /literal %}as is{% literal %}"{% /literal %}'));
      const inserted = await editText(base.docx, 'sold “as is”', 'sold “as is” on "new" terms');
      const insertedPulled = await pullCreationEdits({ source: SOURCE, profile: PROFILE, base, edited: inserted });
      expect(insertedPulled).toMatchObject({ complete: true, diagnostics: [], straightQuotesKept: 2 });
      const rebuilt = await createDocumentFromMarkdoc(insertedPulled.pulledSource!, { profile: PROFILE });
      expect(rebuilt.readback.paragraphs.join('\n')).toContain('sold “as is” on "new" terms');
      // Inside a one-word bold span, as text and markup both stay.
      const word = '# T\n\nKeep **Target** safe.\n';
      const wordBase = await createDocumentFromMarkdoc(word, { profile: PROFILE });
      const wordPulled = await pullCreationEdits({ source: word, profile: PROFILE, base: wordBase, edited: await editText(wordBase.docx, 'Target', 'Ta"rg"et') });
      expect(wordPulled).toMatchObject({ complete: true, diagnostics: [], straightQuotesKept: 2 });
      expect(wordPulled.pulledSource).toBe('# T\n\nKeep **Ta{% literal %}"{% /literal %}rg{% literal %}"{% /literal %}et** safe.\n');
      // Private-use characters typed in Word beside a straight quote stay as typed: the stand-ins are ones the text lacks.
      const privateUse = await pullCreationEdits({ source: word, profile: PROFILE, base: wordBase, edited: await editText(wordBase.docx, 'Target', 'Ta\uE000\uE002"\uE003et') });
      expect(privateUse).toMatchObject({ complete: true, diagnostics: [], straightQuotesKept: 1 });
      expect(keptStraight('\uE000"', '\uE000"').standIns).toEqual({ '"': '\uE001', "'": '\uE002' });
      // A new paragraph typed with straight quotes keeps them too.
      const added = await withPart(base.docx, 'word/document.xml', (document) => {
        const paragraph = elements(document, 'p').find((p) => elements(p, 't').some((t) => (t.textContent ?? '').includes('sold “as is”')))!;
        const copy = paragraph.cloneNode(true) as Element;
        const texts = elements(copy, 't');
        texts.forEach((t, index) => { t.textContent = index === 0 ? 'A "plain" paragraph.' : ''; });
        paragraph.parentNode!.insertBefore(copy, paragraph.nextSibling);
      });
      const addedPulled = await pullCreationEdits({ source: SOURCE, profile: PROFILE, base, edited: added });
      expect(addedPulled).toMatchObject({ complete: true, diagnostics: [], straightQuotesKept: 2 });
      // Only quotes the pull writes are counted: deleting a paragraph with one does not offset a new one.
      const twoParagraphs = '# T\n\nRemove this {% literal %}"{% /literal %} quote.\n\nA contract applies.\n';
      const twoBase = await createDocumentFromMarkdoc(twoParagraphs, { profile: PROFILE });
      const swapped = await withPart(twoBase.docx, 'word/document.xml', (document) => {
        const paragraphs = elements(document, 'p');
        const removed = paragraphs.find((p) => (p.textContent ?? '').includes('Remove this'))!;
        removed.parentNode!.removeChild(removed);
        const kept = elements(paragraphs.find((p) => (p.textContent ?? '').includes('A contract applies.'))!, 't').find((t) => (t.textContent ?? '').includes('A contract applies.'))!;
        kept.textContent = 'A contract applies. New "terms apply.';
      });
      const swappedPulled = await pullCreationEdits({ source: twoParagraphs, profile: PROFILE, base: twoBase, edited: swapped });
      expect(swappedPulled).toMatchObject({ complete: true, diagnostics: [], straightQuotesKept: 1 });
      // A signer name is written as typed: text shaped like a literal tag in it counts nothing.
      const signer = '# T\n\n{% signer name="Jane Roe" /%}\n';
      const signerBase = await createDocumentFromMarkdoc(signer, { profile: PROFILE });
      const signerPulled = await pullCreationEdits({ source: signer, profile: PROFILE, base: signerBase, edited: await editText(signerBase.docx, 'Jane Roe', "Jane Roe {% literal %}'{% /literal %}") });
      expect(signerPulled).toMatchObject({ complete: true, diagnostics: [], straightQuotesKept: 0 });
      // With fewer than two private-use characters free, quotes stay as typed (and the rebuild check refuses the edit).
      const privateUseAll = Array.from({ length: 0xf8ff - 0xe000 + 1 }, (_, k) => String.fromCharCode(0xe000 + k)).join('');
      expect(keptStraight(`${privateUseAll}"`, `${privateUseAll}"`)).toEqual({ text: `${privateUseAll}"` });
      expect(keptStraight(`${privateUseAll.slice(1)}"`, `${privateUseAll.slice(1)}"`)).toEqual({ text: `${privateUseAll.slice(1)}"` });
      const mixed = await editText(added, 'A "plain" paragraph.', 'A "plain\uE002" paragraph.');
      const mixedPulled = await pullCreationEdits({ source: SOURCE, profile: PROFILE, base, edited: mixed });
      expect(mixedPulled).toMatchObject({ complete: true, diagnostics: [] });
      expect((await createDocumentFromMarkdoc(mixedPulled.pulledSource!, { profile: PROFILE })).readback.paragraphs).toContain('A "plain\uE002" paragraph.');
      const addedRebuilt = await createDocumentFromMarkdoc(addedPulled.pulledSource!, { profile: PROFILE });
      expect(addedRebuilt.readback.paragraphs).toContain('A "plain" paragraph.');

      // An edit that changes how a kept quote reads: the quote keeps what the DOCX shows, written curly in the source.
      const joined = await editText(base.docx, 'sold \u201cas is\u201d', 'sold\u201cas is\u201d');
      const joinedPulled = await pullCreationEdits({ source: SOURCE, profile: PROFILE, base, edited: joined });
      expect(joinedPulled.diagnostics).toEqual([]);
      expect(joinedPulled.complete).toBe(true);
      expect(joinedPulled.pulledSource).toBe(SOURCE.replace('sold "as is"', 'sold\u201cas is"'));

      // Replacing the quote before a nested one: the kept quote now reads a word, so it is written as the DOCX shows it.
      const nested = '# T\n\n"\'Hi" she said.\n';
      const nestedBase = await createDocumentFromMarkdoc(nested, { profile: PROFILE });
      const nestedPulled = await pullCreationEdits({ source: nested, profile: PROFILE, base: nestedBase, edited: await editText(nestedBase.docx, '\u201c\u2018Hi', 'x\u2018Hi') });
      expect(nestedPulled).toMatchObject({ complete: true, diagnostics: [] });
      expect(nestedPulled.pulledSource).toBe('# T\n\nx\u2018Hi" she said.\n');

      // An edit in a paragraph with a linked reference keeps the reference typed and the quotes straight.
      const near = await editText(base.docx, 'the Buyer’s note applies', 'the Seller’s note applies');
      const nearPulled = await pullCreationEdits({ source: SOURCE, profile: PROFILE, base, edited: near });
      expect(nearPulled.complete).toBe(true);
      expect(nearPulled.pulledSource).toBe(SOURCE.replace("the Buyer's note applies", "the Seller's note applies"));
    },
  );
});

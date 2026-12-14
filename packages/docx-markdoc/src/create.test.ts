import JSZip from 'jszip';
import { describe, expect } from 'vitest';
import { OOXML, parseXml } from '@usejunior/docx-core';
import { testAllure } from '../../docx-core/src/testing/allure-test.js';
import { compileMarkdoc } from './compile.js';
import { createDocumentFromMarkdoc, firstParagraphMismatch } from './create/create.js';
import { lowerCreationMarkdoc } from './create/lower.js';
import { importDocxToMarkdoc } from './import.js';
import { link, mkdir, mkdtemp, open, readFile, readdir, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { PdfRenderTools } from './pdf/tools.js';
import { runCreateCommand } from './create/cli-create.js';

const TEST_FEATURE = 'add-markdoc-document-creation';
const test = testAllure.epic('DOCX Markdoc').withLabels({
  feature: TEST_FEATURE,
  story: 'Issue 1162 template-free document creation',
  severity: 'critical',
});
const W = OOXML.W_NS;

async function part(buffer: Buffer, path: string): Promise<Document> {
  const file = (await JSZip.loadAsync(buffer)).file(path);
  expect(file, path).toBeTruthy();
  return parseXml(await file!.async('string'));
}

const wAttr = (element: Element | null | undefined, name: string): string | null =>
  element ? element.getAttributeNS(W, name) || element.getAttribute(`w:${name}`) : null;

function bodyParagraphs(document: Document): Element[] {
  const body = document.getElementsByTagNameNS(W, 'body').item(0)!;
  return Array.from(body.childNodes).filter((node): node is Element => node.nodeType === 1 && (node as Element).localName === 'p');
}

function styleOf(paragraph: Element): string | null {
  return wAttr(paragraph.getElementsByTagNameNS(W, 'pStyle').item(0), 'val');
}

function runs(paragraph: Element): Array<{ text: string; bold: boolean; italic: boolean; highlight: string | null }> {
  return Array.from(paragraph.getElementsByTagNameNS(W, 'r')).map((run) => ({
    text: Array.from(run.childNodes).map((node) => {
      const el = node as Element;
      if (el.localName === 't') return el.textContent ?? '';
      if (el.localName === 'tab') return '\t';
      if (el.localName === 'br') return '\n';
      return '';
    }).join(''),
    bold: run.getElementsByTagNameNS(W, 'b').length > 0,
    italic: run.getElementsByTagNameNS(W, 'i').length > 0,
    highlight: wAttr(run.getElementsByTagNameNS(W, 'highlight').item(0), 'val'),
  }));
}

async function expectCode(source: string, code: string, text?: RegExp): Promise<void> {
  const error = await createDocumentFromMarkdoc(source).then(() => null, (caught: unknown) => caught as { code?: string; message?: string });
  expect(error?.code, source).toBe(code);
  if (text) expect(error?.message, source).toMatch(text);
}

describe('Traceability: Markdoc document creation without a template', () => {
  test.openspec('[SDX-MDOC-CREATE-01] block grammar lowers to named styles over house defaults')(
    'Scenario: block grammar lowers to named styles over house defaults',
    async () => {
      const source = [
        '# ACME WIDGETS INC.', '', '## Approval', '', '### Detail', '',
        'Body with **bold** and *italic* text.', '', '> Quoted operative text.', '',
        '{% center %}Centred line{% /center %}', '', '{% legend %}End of page.{% /legend %}',
      ].join('\n');
      const { docx } = await createDocumentFromMarkdoc(source);
      const styles = await part(docx, 'word/styles.xml');
      const rFonts = styles.getElementsByTagNameNS(W, 'rPrDefault').item(0)!.getElementsByTagNameNS(W, 'rFonts').item(0)!;
      for (const channel of ['ascii', 'hAnsi', 'eastAsia', 'cs']) expect(wAttr(rFonts, channel), channel).toBe('Times New Roman');
      expect(wAttr(styles.getElementsByTagNameNS(W, 'rPrDefault').item(0)!.getElementsByTagNameNS(W, 'sz').item(0), 'val')).toBe('22');
      const spacing = styles.getElementsByTagNameNS(W, 'pPrDefault').item(0)!.getElementsByTagNameNS(W, 'spacing').item(0);
      expect([wAttr(spacing, 'after'), wAttr(spacing, 'line'), wAttr(spacing, 'lineRule')]).toEqual(['160', '276', 'auto']);
      const headingName = Array.from(styles.getElementsByTagNameNS(W, 'style')).find((style) => wAttr(style, 'styleId') === 'Heading1')!;
      expect(wAttr(headingName.getElementsByTagNameNS(W, 'name').item(0), 'val')).toBe('heading 1');

      const paragraphs = bodyParagraphs(await part(docx, 'word/document.xml'));
      expect(paragraphs.map(styleOf)).toEqual(['Title', 'Heading1', 'Heading2', 'BodyText', 'Quote', 'Centered', 'Legend']);
      expect(runs(paragraphs[3]!).map((run) => [run.text, run.bold, run.italic])).toEqual([
        ['Body with ', false, false], ['bold', true, false], [' and ', false, false], ['italic', false, true], [' text.', false, false],
      ]);
      for (const run of Array.from((await part(docx, 'word/document.xml')).getElementsByTagNameNS(W, 'r'))) {
        expect(run.getElementsByTagNameNS(W, 'rFonts')).toHaveLength(0);
        expect(run.getElementsByTagNameNS(W, 'sz')).toHaveLength(0);
      }
      // The legend keeps the paragraph before it on the same page.
      expect(paragraphs[5]!.getElementsByTagNameNS(W, 'keepNext')).toHaveLength(1);
    },
  );

  test.openspec('[SDX-MDOC-CREATE-02] only explicit fill-in markup is highlighted; bare brackets are literal')(
    'Scenario: only explicit fill-in markup is highlighted; bare brackets are literal',
    async () => {
      const source = [
        'Pay {% fill %}Amount {% fill %}in words{% /fill %}{% /fill %} to **{% fill %}Name{% /fill %} Inc.** by {% fill %}Date{% /fill %}.', '',
        'The court held that "[t]he Company shall pay" the amount [sic], citing Section 2[(b)].', '',
        'A stray ] bracket and an unclosed [ bracket are text too.', '',
        '{% legend %}[Remainder of page intentionally left blank.]{% /legend %}',
      ].join('\n');
      const { docx, readback } = await createDocumentFromMarkdoc(source);
      const paragraphs = bodyParagraphs(await part(docx, 'word/document.xml'));
      expect(runs(paragraphs[0]!).map((run) => [run.text, run.bold, run.highlight])).toEqual([
        ['Pay ', false, null], ['[Amount [in words]]', false, 'yellow'], [' to ', false, null],
        ['[Name]', true, 'yellow'], [' Inc.', true, null], [' by ', false, null], ['[Date]', false, 'yellow'], ['.', false, null],
      ]);
      // Quoted alterations, [sic], cross-reference brackets and unbalanced brackets: literal, never highlighted, never an error.
      for (const index of [1, 2, 3]) expect(runs(paragraphs[index]!).every((run) => run.highlight === null), String(index)).toBe(true);
      expect(readback.paragraphs.slice(1, 3)).toEqual([
        'The court held that "[t]he Company shall pay" the amount [sic], citing Section 2[(b)].',
        'A stray ] bracket and an unclosed [ bracket are text too.',
      ]);
      expect(styleOf(paragraphs[3]!)).toBe('Legend');
      await expectCode('{% literal %}{% fill %}x{% /fill %}{% /literal %}', 'INVALID_FILL_IN', /literal/);
      await expectCode('{% legend %}{% fill %}x{% /fill %}{% /legend %}', 'INVALID_FILL_IN', /legend/);
      await expectCode('Pay {% fill %} {% /fill %}.', 'INVALID_FILL_IN', /needs text/);
    },
  );

  test.openspec('[SDX-MDOC-CREATE-16] fill-ins: brackets restores automatic bracket highlighting')(
    'Scenario: fill-ins: brackets restores automatic bracket highlighting',
    async () => {
      const source = [
        '---', 'fill-ins: brackets', '---', '',
        'Pay [Amount [in words]] to **[Name] Inc.** by [Date].', '',
        'Statute {% literal %}[sic]{% /literal %} stays plain.', '',
        '{% legend %}[Remainder of page intentionally left blank.]{% /legend %}', '',
        // Bracket fills that cross an explicit fill's boundary end at their own ']'.
        '[before {% fill %}x]{% /fill %} after', '',
        '{% fill %}a [b{% /fill %} c] d',
      ].join('\n');
      const { docx } = await createDocumentFromMarkdoc(source);
      const paragraphs = bodyParagraphs(await part(docx, 'word/document.xml'));
      expect(runs(paragraphs[0]!).map((run) => [run.text, run.bold, run.highlight])).toEqual([
        ['Pay ', false, null], ['[Amount [in words]]', false, 'yellow'], [' to ', false, null],
        ['[Name]', true, 'yellow'], [' Inc.', true, null], [' by ', false, null], ['[Date]', false, 'yellow'], ['.', false, null],
      ]);
      expect(runs(paragraphs[1]!).every((run) => run.highlight === null)).toBe(true);
      expect(runs(paragraphs[2]!).every((run) => run.highlight === null)).toBe(true);
      expect(runs(paragraphs[3]!).map((run) => [run.text, run.highlight])).toEqual([['[before [x]]', 'yellow'], [' after', null]]);
      expect(runs(paragraphs[4]!).map((run) => [run.text, run.highlight])).toEqual([['[a [b] c]', 'yellow'], [' d', null]]);
      await expectCode('---\nfill-ins: brackets\n---\n\nFirst line.\n\nA stray ] bracket.', 'UNBALANCED_FILL_IN', /line 7/);
      await expectCode('---\nfill-ins: brackets\n---\n\nAn [open bracket.', 'UNBALANCED_FILL_IN', /line 5/);
      await expectCode('---\nfill-ins: sometimes\n---\n\nBody', 'UNSUPPORTED_CREATION_FRONTMATTER', /markup or brackets/);
    },
  );

  test.openspec('[SDX-MDOC-CREATE-03] unsupported and legacy syntax fails closed')(
    'Scenario: unsupported and legacy syntax fails closed',
    async () => {
      await expectCode('See [the site](https://example.com).', 'UNSUPPORTED_CREATION_SYNTAX', /link/);
      await expectCode('![logo](logo.png)', 'UNSUPPORTED_CREATION_SYNTAX', /image/);
      await expectCode('Run `code` here.', 'UNSUPPORTED_CREATION_SYNTAX', /code/);
      await expectCode('{% unknown /%}', 'UNSUPPORTED_CREATION_TAG');
      await expectCode('{% signer name="A" title="B" /%}', 'UNSUPPORTED_CREATION_ATTRIBUTE');
      await expectCode('---\ndocument_id: x\n---\n\nBody', 'UNSUPPORTED_CREATION_FRONTMATTER');
      await expectCode('#### Too deep', 'UNSUPPORTED_HEADING_LEVEL');
      await expectCode('Body\n\n---\n\nMore', 'UNSUPPORTED_CREATION_SYNTAX', /hr/);
      await expectCode('```\ncode\n```', 'UNSUPPORTED_CREATION_SYNTAX', /fence/);
      await expectCode('Body\n\n<center>Old</center>', 'LEGACY_MARKUP', /\{% center %\}.*line 3/);
      await expectCode('<signer>Jane Roe | Date: __</signer>', 'LEGACY_MARKUP', /\{% signer/);
      await expectCode('Body\n\n<!-- pagebreak -->', 'LEGACY_MARKUP', /\{% page-break \/%\}/);
      await expectCode('Body\n\n{% page-break /%}', 'DANGLING_PAGE_BREAK');
    },
  );

  test.openspec('[SDX-MDOC-CREATE-04] signer blocks align dates without spacer paragraphs')(
    'Scenario: signer blocks align dates without spacer paragraphs',
    async () => {
      const source = [
        'IN WITNESS WHEREOF, the undersigned have signed.', '',
        '{% signer name="Jane Roe, Director" date="Date: ________" /%}', '',
        '{% signer date="Date: ________" %}{% fill %}Director Name{% /fill %}, Director{% /signer %}',
      ].join('\n');
      const { docx } = await createDocumentFromMarkdoc(source);
      const paragraphs = bodyParagraphs(await part(docx, 'word/document.xml'));
      expect(paragraphs).toHaveLength(3);
      expect(paragraphs.every((paragraph) => runs(paragraph).map((run) => run.text).join('').trim().length > 0)).toBe(true);
      expect(paragraphs[0]!.getElementsByTagNameNS(W, 'keepNext')).toHaveLength(1);
      expect(runs(paragraphs[1]!).map((run) => run.text)).toEqual(['_'.repeat(30), '\n', 'Jane Roe, Director', '\t', 'Date: ________']);
      expect(runs(paragraphs[2]!).map((run) => [run.text, run.highlight])).toContainEqual(['[Director Name]', 'yellow']);
      expect(wAttr(paragraphs[1]!.getElementsByTagNameNS(W, 'spacing').item(0), 'before')).toBe('840');
      expect(paragraphs[2]!.getElementsByTagNameNS(W, 'spacing')).toHaveLength(0);
      const signature = Array.from((await part(docx, 'word/styles.xml')).getElementsByTagNameNS(W, 'style')).find((style) => wAttr(style, 'styleId') === 'Signature')!;
      expect(wAttr(signature.getElementsByTagNameNS(W, 'spacing').item(0), 'before')).toBe('600');
      expect(signature.getElementsByTagNameNS(W, 'keepLines')).toHaveLength(1);
      const tab = signature.getElementsByTagNameNS(W, 'tab').item(0);
      expect([wAttr(tab, 'val'), wAttr(tab, 'pos')]).toEqual(['left', '6120']);
    },
  );

  test.openspec('[SDX-MDOC-CREATE-15] signer content is one line of text')(
    'Scenario: signer content is one line of text',
    async () => {
      const note = '\n\n{% footnote id="a" %}Signs as Chief Executive Officer.{% /footnote %}';
      // Content the signature block would never render (#1261): a tag or text after the name's line, a block fill,
      // a line break (block or inline form), a lone tag in place of the name, or a list or heading.
      for (const [source, line] of [
        ['{% signer %}\nJane Doe\n{% fnref id="a" /%}\n{% /signer %}' + note, 3],
        ['1. Price. {% #price %}\n\n{% signer %}\nJane Doe\n{% xref to="price" /%}\n{% /signer %}', 5],
        ['{% signer %}\nJane Doe\n{% fill %}\nTitle\n{% /fill %}\n{% /signer %}', 3],
        ['{% signer %}\nJane Doe\n{% fill %}Title{% /fill %}\n{% /signer %}', 1],
        ['{% signer %}\nJane Doe\nChief Executive Officer\n{% /signer %}', 1],
        ['{% signer %}\nJane Doe  \nChief Executive Officer\n{% /signer %}', 1],
        ['{% signer %}\n{% fnref id="a" /%}\n{% /signer %}' + note, 2],
        ['{% signer %}Jane\nDoe{% /signer %}', 1],
        ['{% signer %}Jane  \nDoe{% /signer %}', 1],
        ['{% signer %}\n- Jane Doe\n{% /signer %}', 2],
        ['{% signer %}\n# Jane Doe\n{% /signer %}', 2],
      ] as const) {
        const error = await createDocumentFromMarkdoc(source).then(() => null, (caught: unknown) => caught as { code?: string; details?: { line?: number } });
        expect(error?.code, source).toBe('INVALID_SIGNER');
        expect(error?.details?.line, source).toBe(line);
      }
      // One line, in block or inline form, with a reference, a fill or formatting, still creates its signature block.
      for (const [source, name] of [
        ['{% signer %}\nJane Doe{% fnref id="a" /%}\n{% /signer %}' + note, 'Jane Doe'],
        ['{% signer date="Date: ___" %}Jane Doe{% fnref id="a" /%}{% /signer %}' + note, 'Jane Doe\tDate: ___'],
        ['{% signer %}\n{% fill %}Name{% /fill %}, **Director**\n{% /signer %}', '[Name], Director'],
      ] as const) {
        const created = await createDocumentFromMarkdoc(source);
        expect(created.readback.paragraphs.at(-1), source).toBe(`${'_'.repeat(30)}\n${name}`);
      }
    },
  );

  test.openspec('[SDX-MDOC-CREATE-05] sections carry linked or unlinked footers and page numbers')(
    'Scenario: sections carry linked or unlinked footers and page numbers',
    async () => {
      const source = [
        '---', 'page-numbers: true', '---', '', 'Resolutions.', '',
        '{% section footer="[Signature Page to Consent]" /%}', '', 'Signature page.', '',
        '{% section /%}', '', 'Exhibit.',
      ].join('\n');
      const { docx, readback } = await createDocumentFromMarkdoc(source);
      const document = await part(docx, 'word/document.xml');
      const paragraphs = bodyParagraphs(document);
      expect(paragraphs.map((paragraph) => runs(paragraph).map((run) => run.text).join(''))).toEqual(['Resolutions.', '', 'Signature page.', '', 'Exhibit.']);
      expect(paragraphs[0]!.getElementsByTagNameNS(W, 'sectPr')).toHaveLength(0);
      expect(paragraphs[1]!.getElementsByTagNameNS(W, 'sectPr')).toHaveLength(1);
      expect(paragraphs[2]!.getElementsByTagNameNS(W, 'sectPr')).toHaveLength(0);
      expect(paragraphs[3]!.getElementsByTagNameNS(W, 'sectPr')).toHaveLength(1);
      expect(readback.footers).toEqual([['<PAGE>'], ['[Signature Page to Consent]'], null]);
      const sectPrs = Array.from(document.getElementsByTagNameNS(W, 'sectPr'));
      expect(sectPrs.map((sectPr) => sectPr.getElementsByTagNameNS(W, 'footerReference').length)).toEqual([1, 1, 0]);
      const footer2 = await part(docx, 'word/footer2.xml');
      const footerRuns = runs(footer2.getElementsByTagNameNS(W, 'p').item(0)!);
      expect(footerRuns).toEqual([{ text: '[Signature Page to Consent]', bold: false, italic: true, highlight: null }]);
      await expectCode('{% section /%}\n\nBody', 'EMPTY_CREATION_SECTION');
      await expectCode('Body\n\n{% section /%}', 'EMPTY_CREATION_SECTION');
    },
  );

  test.openspec('[SDX-MDOC-CREATE-06] ordered lists use legal multilevel numbering')(
    'Scenario: ordered lists use legal multilevel numbering',
    async () => {
      const source = [
        '1. First resolution', '   1. Lettered', '      1. Roman', '', '## Break', '',
        '3. Third resolution', '', '- A bullet',
      ].join('\n');
      const { docx } = await createDocumentFromMarkdoc(source);
      const paragraphs = bodyParagraphs(await part(docx, 'word/document.xml'));
      const listed = paragraphs.filter((paragraph) => paragraph.getElementsByTagNameNS(W, 'numPr').length > 0);
      expect(listed.map((paragraph) => runs(paragraph).map((run) => run.text).join(''))).toEqual(['First resolution', 'Lettered', 'Roman', 'Third resolution', 'A bullet']);
      expect(listed.map((paragraph) => wAttr(paragraph.getElementsByTagNameNS(W, 'ilvl').item(0), 'val'))).toEqual(['0', '1', '2', '0', '0']);
      const numbering = await part(docx, 'word/numbering.xml');
      const abstracts = Array.from(numbering.getElementsByTagNameNS(W, 'abstractNum'));
      // Every ordered list shares one definition (#1252); `3.` does not continue the
      // one-item list before it, so it restarts through a start override.
      expect(abstracts).toHaveLength(2);
      const levels = (abstract: Element) => Array.from(abstract.getElementsByTagNameNS(W, 'lvl')).map((lvl) => [
        wAttr(lvl.getElementsByTagNameNS(W, 'start').item(0), 'val'),
        wAttr(lvl.getElementsByTagNameNS(W, 'numFmt').item(0), 'val'),
        wAttr(lvl.getElementsByTagNameNS(W, 'lvlText').item(0), 'val'),
      ]);
      expect(levels(abstracts[0]!)).toEqual([['1', 'decimal', '%1.'], ['1', 'lowerLetter', '(%2)'], ['1', 'lowerRoman', '(%3)']]);
      const overrides = Array.from(numbering.getElementsByTagNameNS(W, 'startOverride')).map((override) => wAttr(override, 'val'));
      expect(overrides).toEqual(['3']);
      expect(levels(abstracts[1]!)[0]![1]).toBe('bullet');
      await expectCode('1. A\n   - b', 'MIXED_LIST_NESTING');
    },
  );

  test.openspec('[SDX-MDOC-CREATE-07] tables lower with a repeated bold header row')(
    'Scenario: tables lower with a repeated bold header row',
    async () => {
      const source = ['{% table widths="30,70" %}', '* Holder', '* Shares', '---', '* {% fill %}Holder One{% /fill %}', '* 1,000', '---', '* Holder Two', '* 2,500', '{% /table %}', '', 'After the table.'].join('\n');
      const { docx, readback } = await createDocumentFromMarkdoc(source);
      const document = await part(docx, 'word/document.xml');
      const grid = Array.from(document.getElementsByTagNameNS(W, 'gridCol')).map((col) => wAttr(col, 'w'));
      expect(grid).toEqual(['2808', '6552']);
      const rows = Array.from(document.getElementsByTagNameNS(W, 'tr'));
      expect(rows[0]!.getElementsByTagNameNS(W, 'tblHeader')).toHaveLength(1);
      expect(rows[1]!.getElementsByTagNameNS(W, 'tblHeader')).toHaveLength(0);
      expect(runs(rows[0]!.getElementsByTagNameNS(W, 'p').item(0)!)[0]!.bold).toBe(true);
      expect(runs(rows[1]!.getElementsByTagNameNS(W, 'p').item(0)!)[0]!.highlight).toBe('yellow');
      expect(document.getElementsByTagNameNS(W, 'insideH').item(0)).toBeTruthy();
      expect(readback.paragraphs).toEqual(['Holder', 'Shares', '[Holder One]', '1,000', 'Holder Two', '2,500', 'After the table.']);
      const after = bodyParagraphs(document)[0]!;
      expect(wAttr(after.getElementsByTagNameNS(W, 'spacing').item(0), 'before')).toBe('160');
      await expectCode('{% table %}\n* A\n* B\n---\n* only one\n{% /table %}', 'RAGGED_CREATION_TABLE');
      await expectCode('{% table widths="30" %}\n* A\n* B\n{% /table %}', 'INVALID_TABLE_WIDTHS');
    },
  );

  test.openspec('[SDX-MDOC-CREATE-08] read-back, footer and determinism checks have negative controls')(
    'Scenario: read-back, footer and determinism checks have negative controls',
    async () => {
      const source = [
        '---', 'title: Consent', 'page-numbers: true', '---', '', '# TITLE', '',
        'Body [Fill].\\', 'Second line.', '', '1. Item', '', '{% table %}', '* A', '* B', '{% /table %}', '',
        '{% section footer="Footer text" /%}', '', '{% signer name="Jane Roe" date="Date: __" /%}',
      ].join('\n');
      const first = await createDocumentFromMarkdoc(source, { profileSource: '{}' });
      const second = await createDocumentFromMarkdoc(source, { profileSource: '{}' });
      expect(Buffer.compare(first.docx, second.docx)).toBe(0);
      const { checks } = first.certificate;
      expect(first.certificate.passed).toBe(true);
      expect(checks.readback).toMatchObject({ passed: true, negativeControlDetected: true });
      expect(checks.footers).toMatchObject({ passed: true, negativeControlDetected: true, sections: 2 });
      expect(checks.determinism.passed).toBe(true);
      expect(checks.package).toEqual({ passed: true, issues: [] });
      // The empty break paragraph after the section-ending table is read back but has nothing to anchor.
      expect(checks.brownfield).toMatchObject({ passed: true, anchoredParagraphs: 6 });
      expect(first.certificate.docxSha256).toMatch(/^[0-9a-f]{64}$/);
      expect(first.certificate.profileSha256).toMatch(/^[0-9a-f]{64}$/);
      expect(first.readback.paragraphs).toEqual(['TITLE', 'Body [Fill].\nSecond line.', 'Item', 'A', 'B', '', `${'_'.repeat(30)}\nJane Roe\tDate: __`]);
      expect(first.text.split('\n').slice(2).join('\n')).toBe(`${first.readback.paragraphs.join('\n\n')}\n`);
      expect(firstParagraphMismatch(['a', 'b'], ['a', 'b'])).toBe(-1);
      expect(firstParagraphMismatch(['a', 'b'], ['a', 'bx'])).toBe(1);
      expect(firstParagraphMismatch(['a'], ['a', ''])).toBe(1);
      // The table ends the first section, so docx-core keeps its dedicated break paragraph and the projection says so.
      expect(lowerCreationMarkdoc(source).spec.sections[0]!.breakPlacement).toBe('ownParagraph');
    },
  );

  test.openspec('[SDX-MDOC-CREATE-09] a created document is a brownfield source')(
    'Scenario: a created document is a brownfield source',
    async () => {
      const created = await createDocumentFromMarkdoc('# CONSENT\n\nThe Board approves the plan.\n\nThe officers may act.');
      expect(created.certificate.checks.brownfield).toMatchObject({ passed: true, anchoredParagraphs: 3 });
      const imported = await importDocxToMarkdoc(created.docx);
      const match = /\{% para id="([^"]+)" fingerprint="([^"]+)" style="([^"]+)" %\}\nThe Board approves the plan\.\n\{% \/para %\}/.exec(imported.markdoc);
      expect(match).toBeTruthy();
      const [block, id, fingerprint, style] = match!;
      const revised = imported.markdoc.replace(block, [
        `{% change id="${id}" fingerprint="${fingerprint}" style="${style}" edit="approve-amended-plan" format="inherit-source-paragraph" %}`,
        '{% before %}', 'The Board approves the plan.', '{% /before %}',
        '{% after %}', 'The Board approves the amended plan.', '{% /after %}', '{% /change %}',
      ].join('\n'));
      const compiled = await compileMarkdoc(imported.anchoredSource, revised, { date: new Date('2026-10-07T00:00:00Z') });
      const tracked = await part(compiled.tracked, 'word/document.xml');
      const insertions = Array.from(tracked.getElementsByTagNameNS(W, 'ins'));
      expect(insertions.map((ins) => ins.textContent)).toEqual(['amended ']);
      expect(tracked.getElementsByTagNameNS(W, 'del')).toHaveLength(0);
    },
  );

  test.openspec('[SDX-MDOC-CREATE-10] the CLI writes docx, text mirror and certificate, and the PDF check is honest')(
    'Scenario: the CLI writes docx, text mirror and certificate, and the PDF check is honest',
    async () => {
      const dir = await mkdtemp(path.join(os.tmpdir(), 'sdx-create-cli-'));
      const missingTools: PdfRenderTools = { resolve: () => null, run: async () => ({ code: 1, stdout: '', stderr: 'unused' }) };
      try {
        const source = path.join(dir, 'consent.mdoc');
        await writeFile(source, '# CONSENT\n\nThe Board approves [the plan].');
        const out = path.join(dir, 'out');
        const unexpectedLookup = () => { throw new Error('A default build must not look up PDF tools'); };
        const first = await runCreateCommand([source, out], {
          renderTools: { resolve: unexpectedLookup, run: unexpectedLookup },
        });
        expect(first.pdf).toEqual({ status: 'skipped' });
        expect(first.summary).toContain('pdf skipped');
        expect((await readdir(out)).sort()).toEqual(['consent.docx', 'consent.txt', 'consent.verification.json']);
        const mirror = await readFile(path.join(out, 'consent.txt'), 'utf8');
        expect(mirror).toBe(first.created.text);
        expect(mirror).toContain('CONSENT\n\nThe Board approves [the plan].');
        const certificate = JSON.parse(await readFile(path.join(out, 'consent.verification.json'), 'utf8'));
        expect(certificate).toMatchObject({ passed: true, pdf: { status: 'skipped' } });
        const optional = await runCreateCommand([source, path.join(dir, 'optional'), '--pdf'], { renderTools: missingTools });
        expect(optional.pdf).toMatchObject({ status: 'not_run' });
        expect(optional.summary).toContain('pdf not_run');
        expect(optional.created.docx).toEqual(first.created.docx);
        const before = await readFile(path.join(out, 'consent.docx'));

        await expect(runCreateCommand([source, out], { renderTools: missingTools })).rejects.toMatchObject({ code: 'CREATION_OUTPUT_EXISTS' });
        expect(Buffer.compare(await readFile(path.join(out, 'consent.docx')), before)).toBe(0);
        await expect(runCreateCommand([source, path.join(dir, 'strict'), '--require-pdf'], { renderTools: missingTools }))
          .rejects.toMatchObject({ code: 'CREATION_PDF_FAILED' });
        // The failed run takes back the output directory it created (#1627).
        await expect(readdir(path.join(dir, 'strict'))).rejects.toMatchObject({ code: 'ENOENT' });

        await writeFile(source, '# CONSENT\n\nThe Board approves [the amended plan].');
        const rebuilt = await runCreateCommand([source, out, '--replace', '--no-pdf']);
        expect(rebuilt.pdf).toEqual({ status: 'skipped' });
        expect(await readFile(path.join(out, 'consent.txt'), 'utf8')).toContain('[the amended plan]');
        expect((await readdir(out)).filter((name) => name.endsWith('.tmp'))).toEqual([]);
        await expect(runCreateCommand([source, out, '--no-pdf', '--require-pdf'])).rejects.toThrow(/mutually exclusive/);
        await expect(runCreateCommand([source, path.dirname(source), '--replace', '--no-pdf'])).resolves.toBeTruthy();
        // A source named notes.txt would be overwritten by its own text mirror.
        const notes = path.join(dir, 'notes.txt');
        await writeFile(notes, 'Body.');
        await expect(runCreateCommand([notes, dir, '--replace', '--no-pdf'])).rejects.toMatchObject({ code: 'CREATION_PATH_COLLISION' });
        expect(await readFile(notes, 'utf8')).toBe('Body.');
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  );

  test.openspec('[SDX-MDOC-CREATE-10] publication is one transaction and never aliases an input')(
    'Scenario: publication is one transaction and never aliases an input',
    async () => {
      const dir = await mkdtemp(path.join(os.tmpdir(), 'sdx-create-publish-'));
      const noTools: PdfRenderTools = { resolve: () => null, run: async () => ({ code: 1, stdout: '', stderr: '' }) };
      try {
        const source = path.join(dir, 'consent.mdoc');
        await writeFile(source, '# CONSENT\n\nFirst build.');
        const out = path.join(dir, 'out');
        await runCreateCommand([source, out], { renderTools: noTools });
        const snapshot = async () => Object.fromEntries(await Promise.all((await readdir(out)).sort().map(async (name) => [name, (await readFile(path.join(out, name))).toString('base64')] as const)));
        const before = await snapshot();

        // A failure while placing the second file rolls everything back.
        await writeFile(source, '# CONSENT\n\nSecond build.');
        let links = 0;
        const failingLink = async (from: string, to: string) => {
          links += 1;
          if (links === 2) throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
          await link(from, to);
        };
        await expect(runCreateCommand([source, out, '--replace'], { renderTools: noTools, fileOps: { link: failingLink } })).rejects.toThrow('disk full');
        // Every file, byte for byte, is the first build's.
        expect(await snapshot()).toEqual(before);

        // Without --replace, a file that appears during the build is never overwritten.
        const raced = path.join(dir, 'raced');
        const racingLink = async (from: string, to: string) => {
          if (to.endsWith('.docx')) await writeFile(to, 'someone else');
          await link(from, to);
        };
        await expect(runCreateCommand([source, raced], { renderTools: noTools, fileOps: { link: racingLink } })).rejects.toThrow(/EEXIST|appeared/);
        expect(await readFile(path.join(raced, 'consent.docx'), 'utf8')).toBe('someone else');
        expect((await readdir(raced)).filter((name) => name !== 'consent.docx')).toEqual([]);

        // A default rebuild retires a stale PDF only with --replace.
        await writeFile(path.join(out, 'consent.pdf'), 'old pdf');
        await expect(runCreateCommand([source, path.join(dir, 'out')])).rejects.toMatchObject({ code: 'CREATION_OUTPUT_EXISTS' });
        await runCreateCommand([source, out, '--replace']);
        expect((await readdir(out)).sort()).toEqual(['consent.docx', 'consent.txt', 'consent.verification.json']);
        expect(await readFile(path.join(out, 'consent.txt'), 'utf8')).toContain('Second build.');

        // An output directory reached through a symlink cannot overwrite the source.
        const notes = path.join(dir, 'notes.txt');
        await writeFile(notes, 'Body.');
        await symlink(dir, path.join(dir, 'alias'));
        await expect(runCreateCommand([notes, path.join(dir, 'alias'), '--replace', '--no-pdf'])).rejects.toMatchObject({ code: 'CREATION_PATH_COLLISION' });
        expect(await readFile(notes, 'utf8')).toBe('Body.');
        // A hard link to the source under the output name is refused too.
        const hard = path.join(dir, 'hard');
        await mkdir(hard);
        await link(source, path.join(hard, 'consent.txt'));
        await expect(runCreateCommand([source, hard, '--replace', '--no-pdf'])).rejects.toMatchObject({ code: 'CREATION_PATH_COLLISION' });
        // No staging directories are left behind anywhere.
        for (const target of [out, raced, hard]) expect((await readdir(target)).filter((name) => name.startsWith('.'))).toEqual([]);
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  );

  test.openspec('[SDX-MDOC-CREATE-05] an explicit page-numbers=false unlinks an empty footer instead of inheriting')(
    'Scenario: an explicit page-numbers=false unlinks an empty footer instead of inheriting',
    async () => {
      const { readback, certificate } = await createDocumentFromMarkdoc('---\npage-numbers: true\n---\n\nFirst.\n\n{% section page-numbers=false /%}\n\nSecond.');
      expect(readback.footers).toEqual([['<PAGE>'], ['']]);
      expect(certificate.passed).toBe(true);
    },
  );

  test.openspec('[SDX-MDOC-CREATE-02] a fill-in that wraps across source lines stays highlighted through the space')(
    'Scenario: a fill-in that wraps across source lines stays highlighted through the space',
    async () => {
      const { docx } = await createDocumentFromMarkdoc('Pay {% fill %}Amount in\nwords{% /fill %} now.');
      const paragraph = bodyParagraphs(await part(docx, 'word/document.xml'))[0]!;
      expect(runs(paragraph).map((run) => [run.text, run.highlight])).toEqual([['Pay ', null], ['[Amount in words]', 'yellow'], [' now.', null]]);
    },
  );

  test.openspec('[SDX-MDOC-CREATE-03] malformed Markdoc and inline HTML fail closed')(
    'Scenario: malformed Markdoc and inline HTML fail closed',
    async () => {
      await expectCode('{% center %}\nUnclosed\n\nNext', 'INVALID_CREATION_MARKDOC', /missing closing/);
      await expectCode('Hello <b>world</b>.', 'UNSUPPORTED_HTML', /<b>/);
      const literal = await createDocumentFromMarkdoc('Type {% literal %}<b>{% /literal %} to bold.');
      expect(literal.readback.paragraphs).toEqual(['Type <b> to bold.']);
      await expectCode('1. A\n\n   3. nested', 'NESTED_LIST_START');
    },
  );

  test.openspec('[SDX-MDOC-CREATE-07] a blank table cell is an anchored, editable slot')(
    'Scenario: a blank table cell is an anchored, editable slot',
    async () => {
      const { certificate, readback } = await createDocumentFromMarkdoc('{% table %}\n* Holder\n* Shares\n---\n* [Holder]\n* \n{% /table %}\n\nAfter.');
      expect(readback.paragraphs).toEqual(['Holder', 'Shares', '[Holder]', '', 'After.']);
      expect(certificate.checks.brownfield).toMatchObject({ passed: true, anchoredParagraphs: 5 });
    },
  );

  test.openspec('[SDX-MDOC-CREATE-10] overlapping runs, foreign files and failed recovery never lose an output')(
    'Scenario: overlapping runs, foreign files and failed recovery never lose an output',
    async () => {
      const dir = await mkdtemp(path.join(os.tmpdir(), 'sdx-create-recovery-'));
      try {
        const source = path.join(dir, 'doc.mdoc');
        await writeFile(source, '# DOC\n\nFirst build.');
        const listing = async (target: string) => (await readdir(target)).sort();
        const bytes = async (target: string) => Object.fromEntries(await Promise.all((await readdir(target)).filter((name) => !name.startsWith('.')).sort().map(async (name) => [name, (await readFile(path.join(target, name))).toString('base64')] as const)));

        // A second run on the same output stem while the first is publishing is refused; the first completes intact.
        const shared = path.join(dir, 'shared');
        let second: unknown = 'not run';
        const overlapping = async (from: string, to: string) => {
          if (second === 'not run') second = await runCreateCommand([source, shared, '--replace', '--no-pdf']).then(() => 'succeeded', (error: { code?: string }) => error.code);
          await link(from, to);
        };
        await runCreateCommand([source, shared, '--no-pdf'], { fileOps: { link: overlapping } });
        expect(second).toBe('CREATION_LOCKED');
        expect(await listing(shared)).toEqual(['doc.docx', 'doc.txt', 'doc.verification.json']);

        // A rollback never removes a file that someone else put at an output path in the meantime.
        const foreign = path.join(dir, 'foreign');
        let links = 0;
        const replacedMeanwhile = async (from: string, to: string) => {
          links += 1;
          if (links === 2) {
            await writeFile(`${to}.other`, 'someone else');
            await rename(`${to}.other`, path.join(path.dirname(to), 'doc.docx'));
            throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
          }
          await link(from, to);
        };
        await expect(runCreateCommand([source, foreign, '--no-pdf'], { fileOps: { link: replacedMeanwhile } })).rejects.toThrow('disk full');
        expect(await readFile(path.join(foreign, 'doc.docx'), 'utf8')).toBe('someone else');

        // Ownership comes from the staged file: a foreign file swapped in before the link call even returns is kept.
        const early = path.join(dir, 'early');
        let earlyLinks = 0;
        const swapBeforeReturn = async (from: string, to: string) => {
          earlyLinks += 1;
          if (earlyLinks === 2) throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
          await link(from, to);
          await writeFile(`${to}.foreign`, 'foreign original bytes');
          await rename(`${to}.foreign`, to);
        };
        await expect(runCreateCommand([source, early, '--no-pdf'], { fileOps: { link: swapBeforeReturn } })).rejects.toThrow('disk full');
        expect(await readFile(path.join(early, 'doc.docx'), 'utf8')).toBe('foreign original bytes');

        // A lock that cannot be initialised is closed and removed, so the stem is immediately retryable.
        const locked = path.join(dir, 'locked');
        let closed = false;
        const failingLockOpen = (async (file: string, flags: string) => {
          const handle = await open(file, flags);
          return Object.assign(Object.create(Object.getPrototypeOf(handle)), handle, {
            writeFile: async () => { throw Object.assign(new Error('no space for the lock'), { code: 'ENOSPC' }); },
            close: async () => { closed = true; await handle.close(); },
          });
        }) as unknown as typeof open;
        await expect(runCreateCommand([source, locked, '--no-pdf'], { fileOps: { open: failingLockOpen } })).rejects.toThrow('no space for the lock');
        expect(closed).toBe(true);
        // The lock is removed, and with it the empty output directory this run created (#1627).
        await expect(readdir(locked)).rejects.toMatchObject({ code: 'ENOENT' });
        await runCreateCommand([source, locked, '--no-pdf']);
        expect(await listing(locked)).toEqual(['doc.docx', 'doc.txt', 'doc.verification.json']);

        // If the originals cannot be put back, they are kept in a named recovery directory, never deleted.
        const kept = path.join(dir, 'kept');
        await runCreateCommand([source, kept, '--no-pdf']);
        const originals = await bytes(kept);
        await writeFile(source, '# DOC\n\nSecond build.');
        let publishLinks = 0;
        const failingLink = async (from: string, to: string) => {
          publishLinks += 1;
          if (publishLinks === 2) throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
          await link(from, to);
        };
        const failingRestore = async (from: string, to: string) => {
          if (from.includes(`${path.sep}replaced${path.sep}`)) throw Object.assign(new Error('permission denied'), { code: 'EACCES' });
          await rename(from, to);
        };
        const error = await runCreateCommand([source, kept, '--replace', '--no-pdf'], { fileOps: { link: failingLink, rename: failingRestore } })
          .then(() => null, (caught: { code?: string; message?: string; details?: { recoveryDir?: string } }) => caught);
        expect(error?.code).toBe('CREATION_PUBLISH_FAILED');
        expect(error?.message).toMatch(/disk full.*could not restore/);
        const recoveryDir = error!.details!.recoveryDir!;
        expect(path.dirname(recoveryDir)).toBe(await realpath(kept));
        expect(await bytes(recoveryDir)).toEqual(originals);
        expect((await listing(kept)).filter((name) => name.endsWith('.lock'))).toEqual([]);

        // A target another writer occupies during rollback keeps its original in recovery; the foreign file stays.
        const occupied = path.join(dir, 'occupied');
        await runCreateCommand([source, occupied, '--no-pdf']);
        const occupiedOriginals = await bytes(occupied);
        let occupiedLinks = 0;
        const occupyThenFail = async (from: string, to: string) => {
          occupiedLinks += 1;
          if (occupiedLinks === 2) {
            await writeFile(to, 'someone else');
            throw Object.assign(new Error('disk full'), { code: 'ENOSPC' });
          }
          await link(from, to);
        };
        const occupiedError = await runCreateCommand([source, occupied, '--replace', '--no-pdf'], { fileOps: { link: occupyThenFail } })
          .then(() => null, (caught: { code?: string; message?: string; details?: { recoveryDir?: string } }) => caught);
        expect(occupiedError?.code).toBe('CREATION_PUBLISH_FAILED');
        expect(occupiedError?.message).toMatch(/is occupied/);
        const recovered = await bytes(occupiedError!.details!.recoveryDir!);
        const restored = await bytes(occupied);
        // Every original is either back in place or in recovery; the foreign file was not touched.
        for (const [name, content] of Object.entries(occupiedOriginals)) {
          expect(restored[name] === content || recovered[name] === content, name).toBe(true);
        }
        expect(Object.values(restored)).toContain(Buffer.from('someone else').toString('base64'));
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  );

  test.openspec('[SDX-MDOC-CREATE-03] literal markup that looks like legacy pseudo-HTML is kept as text')(
    'Scenario: literal markup that looks like legacy pseudo-HTML is kept as text',
    async () => {
      const centered = await createDocumentFromMarkdoc('{% literal %}<center>text</center>{% /literal %}\n\nType {% literal %}<!-- comment -->{% /literal %} here.');
      expect(centered.readback.paragraphs).toEqual(['<center>text</center>', 'Type <!-- comment --> here.']);
      await expectCode('<center>text</center>', 'LEGACY_MARKUP', /\{% center %\}/);
    },
  );
});

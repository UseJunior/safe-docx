import { describe, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { parseXml } from '../primitives/xml.js';
import { readZipText } from '../primitives/zip.js';
import { testAllure } from '../testing/allure-test.js';
import { generateDocx } from './compile.js';
import { GenerationSpecError } from './errors.js';
import { checkGeneratedPackage } from './structural-checks.js';
import type { DocumentSpec, FootnoteNumberSeparator, FootnoteSpec, InlineSpec, ParagraphSpec } from './types.js';

const TEST_FEATURE = 'add-created-footnote-format';
const test = testAllure
  .epic('Document Generation')
  .withLabels({ feature: TEST_FEATURE })
  .conformance({ spec: 'ECMA-376', edition: 5, part: 1, section: '17.11.13' })
  .conformance({ spec: 'ECMA-376', edition: 5, part: 1, section: '17.3.3.32' });

function paragraph(runs: InlineSpec[]): ParagraphSpec {
  return { kind: 'paragraph', runs };
}

function footnote(text: string, numberSeparator?: unknown): FootnoteSpec {
  return { kind: 'footnote', blocks: [paragraph([{ kind: 'text', text }])], ...(numberSeparator === undefined ? {} : { numberSeparator: numberSeparator as FootnoteNumberSeparator }) };
}

/** A body paragraph whose notes ask for each separator in turn (`undefined`: the default). */
function spec(separators: unknown[]): DocumentSpec {
  return {
    meta: { createdIso: '2026-12-09T00:00:00Z' },
    sections: [{ blocks: [paragraph(separators.flatMap((separator, index) => [{ kind: 'text', text: `Term ${index + 1}` } as InlineSpec, footnote(`Note ${index + 1}.`, separator)]))] }],
  };
}

/** Each numbered note's first paragraph as the sequence of its run contents: `ref`, `tab`, `t:<text>`. */
function noteOpenings(footnotesXml: string): string[][] {
  const notes = Array.from(parseXml(footnotesXml).getElementsByTagName('w:footnote')).filter((note) => !note.getAttribute('w:type'));
  return notes.map((note) => Array.from(note.getElementsByTagName('w:p')[0]!.getElementsByTagName('w:r')).flatMap((run) => Array.from(run.childNodes)
    .filter((child): child is Element => child.nodeType === 1)
    .flatMap((child) => (child.nodeName === 'w:footnoteRef' ? ['ref'] : child.nodeName === 'w:tab' ? ['tab'] : child.nodeName === 'w:t' ? [`t:${child.textContent ?? ''}`] : []))));
}

function validateAgainstSchema(name: string, xml: string): void {
  const dir = mkdtempSync(resolve(tmpdir(), 'safe-docx-footnote-separators-'));
  try {
    const schema = resolve(process.cwd(), '../../spec-compliance/ecma-376/validation/wml-document-transitional.xsd');
    const path = resolve(dir, name);
    writeFileSync(path, xml);
    const result = spawnSync('xmllint', ['--noout', '--nonet', '--schema', schema, path], { encoding: 'utf8' });
    expect(result.status, result.stderr).toBe(0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('Traceability: footnote number separators in generated documents', () => {
  test.openspec('[SDX-GEN-141] a footnote opens with a space, a tab or nothing after its number, as its numberSeparator asks')(
    'Scenario: a footnote opens with a space, a tab or nothing after its number, as its numberSeparator asks',
    async () => {
      const buffer = await generateDocx(spec([undefined, 'space', 'tab', 'none']));
      const footnotesXml = (await readZipText(buffer, 'word/footnotes.xml'))!;
      expect(noteOpenings(footnotesXml)).toEqual([
        ['ref', 't: ', 't:Note 1.'],
        ['ref', 't: ', 't:Note 2.'],
        ['ref', 'tab', 't:Note 3.'],
        ['ref', 't:Note 4.'],
      ]);
      // The tab separator is a run of its own holding one w:tab and nothing else.
      const tabRun = parseXml(footnotesXml).getElementsByTagName('w:tab')[0]!.parentNode as Element;
      expect(Array.from(tabRun.childNodes).filter((child) => child.nodeType === 1).map((child) => child.nodeName)).toEqual(['w:tab']);
      expect((await checkGeneratedPackage(buffer)).issues).toEqual([]);
      expect(Buffer.compare(buffer, await generateDocx(spec([undefined, 'space', 'tab', 'none'])))).toBe(0);
      validateAgainstSchema('footnotes.xml', footnotesXml);

      // 'space' is the default: a spec that says it compiles to the same bytes as one that does not.
      expect(Buffer.compare(await generateDocx(spec(['space', 'space'])), await generateDocx(spec([undefined, undefined])))).toBe(0);

      // Any other value is refused at the note's path.
      for (const separator of ['Tab', 'nbsp', null, 1]) {
        const error = await generateDocx(spec([separator])).catch((caught: unknown) => caught);
        expect(error, String(separator)).toBeInstanceOf(GenerationSpecError);
        expect((error as GenerationSpecError).path).toBe('/sections/0/blocks/0/runs/1/numberSeparator');
        expect((error as GenerationSpecError).message).toContain('space, tab, none');
      }
    },
  );
});

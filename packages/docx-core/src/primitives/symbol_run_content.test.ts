import { describe, expect, test } from 'vitest';
import { OOXML } from './namespaces.js';
import { projectSymbolRun } from './symbol_run_content.js';
import { parseXml } from './xml.js';


function firstChildOfRun(runChildXml: string): Element {
  const document = parseXml(
    `<w:document xmlns:w="${OOXML.W_NS}"><w:body><w:p><w:r>${runChildXml}</w:r></w:p></w:body></w:document>`,
  );
  const run = document.getElementsByTagNameNS(OOXML.W_NS, 'r').item(0)!;
  for (let child = run.firstChild; child; child = child.nextSibling) {
    if (child.nodeType === 1) return child as Element;
  }
  throw new Error('run has no element child');
}

describe('w:sym character resolution', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.30
  test(
    'resolves w:char to its codepoint and leaves other run content alone',
    async () => {
      let symbol: string | undefined;
      let text: string | undefined;
      symbol = projectSymbolRun(
        firstChildOfRun('<w:sym w:font="Wingdings" w:char="F0A8"/>'),
      );
      text = projectSymbolRun(firstChildOfRun('<w:t>Alpha</w:t>'));
      expect(symbol).toBe('\uF0A8');
      expect(text).toBeUndefined();
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.30
  test(
    'keeps w:font out of the resolved value',
    async () => {
      let wingdings: string | undefined;
      let symbolFont: string | undefined;
      let otherChar: string | undefined;
      wingdings = projectSymbolRun(
        firstChildOfRun('<w:sym w:font="Wingdings" w:char="F0A8"/>'),
      );
      symbolFont = projectSymbolRun(
        firstChildOfRun('<w:sym w:font="Symbol" w:char="F0A8"/>'),
      );
      otherChar = projectSymbolRun(
        firstChildOfRun('<w:sym w:font="Wingdings" w:char="F0FE"/>'),
      );
      expect(wingdings).toBe(symbolFont);
      // Discriminating control: resolution is not returning a constant.
      expect(otherChar).not.toBe(wingdings);
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.30
  test(
    'projects an unresolved identity when w:char is outside ST_ShortHexNumber',
    async () => {
      let resolved: Array<string | undefined> = [];
      let unresolved: Array<string | undefined> = [];
      {
        resolved = ['F0A8', '0041', 'f0a8'].map((value) =>
          projectSymbolRun(firstChildOfRun(`<w:sym w:font="Wingdings" w:char="${value}"/>`)),
        );
        unresolved = ['A', 'AB', 'ABC', 'ABCDE', 'not-hex', ''].map((value) =>
          projectSymbolRun(firstChildOfRun(`<w:sym w:font="Wingdings" w:char="${value}"/>`)),
        );
        unresolved.push(projectSymbolRun(firstChildOfRun('<w:sym w:font="Wingdings"/>')));
      }
      expect(resolved).toEqual(['\uF0A8', 'A', '\uF0A8']);
      expect(new Set(unresolved)).toEqual(new Set(['__safe_docx_sym__|unresolved']));
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.3.3.30
  test(
    'the unresolved identity cannot be authored as ordinary text',
    async () => {
      let unresolved: string | undefined;
      let replacementCharacter: string | undefined;
      unresolved = projectSymbolRun(firstChildOfRun('<w:sym w:font="Wingdings"/>'));
      replacementCharacter = projectSymbolRun(
        firstChildOfRun('<w:sym w:font="Wingdings" w:char="FFFD"/>'),
      );
      expect(replacementCharacter).toBe('\uFFFD');
      expect(unresolved).not.toBe(replacementCharacter);
    },
  );
});

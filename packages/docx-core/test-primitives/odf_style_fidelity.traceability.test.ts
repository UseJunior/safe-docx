import { describe, expect, test } from 'vitest';

import {
  emitFormattingTags,
  mergeAdjacentTags,
  type AnnotatedRun,
  type FormattingBaseline,
} from '../src/primitives/formatting_tags.js';
import { tokenizeToonInline } from '../src/primitives/document_view-comments.js';
import { parseXml } from '../src/primitives/xml.js';
import {
  extractStyleRunFormatting,
  parseStylesXml,
  type RunFormatting,
  type StyleRunFormatting,
  type StylesModel,
} from '../src/primitives/styles.js';

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

const BASELINE: FormattingBaseline = { bold: false, italic: false, underline: false, suppressed: false };

function annotatedRun(text: string, formatting: Partial<RunFormatting> = {}): AnnotatedRun {
  return {
    text,
    formatting: {
      bold: false,
      italic: false,
      underline: false,
      highlightVal: false,
      fontName: '',
      fontSizePt: 0,
      colorHex: 'auto',
      ...formatting,
    },
    hyperlinkUrl: null,
    charCount: text.length,
    isHeaderRun: false,
  };
}

function stylesModelFrom(stylesBodyXml: string): StylesModel {
  return parseStylesXml(parseXml(`<w:styles xmlns:w="${W_NS}">${stylesBodyXml}</w:styles>`));
}

describe('full-mode highlight color tags', () => {
  test(
    'full mode carries the w:highlight value as a color attribute; compact mode stays value-less',
    async () => {
      let runs: AnnotatedRun[];
      let full: string;
      let compact: string;

      runs = [annotatedRun('plain '), annotatedRun('lit', { highlightVal: 'green' })];

      full = emitFormattingTags({ runs, baseline: BASELINE, formattingMode: 'full' });
      compact = emitFormattingTags({ runs, baseline: BASELINE });

      expect(full!).toContain('<highlight color="green">lit</highlight>');

      expect(compact!).toContain('<highlight>lit</highlight>');
      expect(compact!).not.toContain('color=');

      {
        const tokens = tokenizeToonInline(full!);
        expect(tokens).toContainEqual({ kind: 'tag', value: '<highlight color="green">' });
        expect(tokens.filter((t) => t.kind === 'text').map((t) => t.value).join('')).toBe('plain lit');
      }
    },
  );

  test(
    'adjacent different-color highlights collapse in compact mode and stay distinct in full mode',
    async () => {
      let runs: AnnotatedRun[];
      let compact: string;
      let full: string;

      runs = [annotatedRun('one', { highlightVal: 'green' }), annotatedRun('two', { highlightVal: 'cyan' })];

      compact = mergeAdjacentTags(emitFormattingTags({ runs, baseline: BASELINE }));
      full = mergeAdjacentTags(emitFormattingTags({ runs, baseline: BASELINE, formattingMode: 'full' }));

      expect(compact!).toBe('<highlight>onetwo</highlight>');

      expect(full!).toBe('<highlight color="green">one</highlight><highlight color="cyan">two</highlight>');
    },
  );
});

describe('style-chain run formatting extraction', () => {
  test(
    'extractStyleRunFormatting resolves the basedOn chain with tri-state semantics',
    async () => {
      let model: StylesModel;
      let resolved: StyleRunFormatting;

      {
        model = stylesModelFrom(
          `<w:style w:type="paragraph" w:styleId="Heading">` +
            `<w:name w:val="Heading"/>` +
            `<w:rPr><w:b/><w:sz w:val="40"/></w:rPr>` +
            `</w:style>` +
            `<w:style w:type="paragraph" w:styleId="Heading1">` +
            `<w:name w:val="heading 1"/>` +
            `<w:basedOn w:val="Heading"/>` +
            `<w:rPr><w:color w:val="2E74B5"/></w:rPr>` +
            `</w:style>`,
        );
      }

      resolved = extractStyleRunFormatting(model!, 'Heading1');

      expect(resolved!.bold).toBe(true);
      expect(resolved!.fontSizePt).toBe(20); // w:sz is half-points
      expect(resolved!.colorHex).toBe('2E74B5');

      expect(resolved!.italic).toBeNull();
      expect(resolved!.fontName).toBeNull();

      {
        const overrideModel = stylesModelFrom(
          `<w:style w:type="paragraph" w:styleId="Base"><w:rPr><w:b/></w:rPr></w:style>` +
            `<w:style w:type="paragraph" w:styleId="Quiet"><w:basedOn w:val="Base"/><w:rPr><w:b w:val="0"/></w:rPr></w:style>`,
        );
        expect(extractStyleRunFormatting(overrideModel, 'Quiet').bold).toBe(false);
        expect(extractStyleRunFormatting(overrideModel, 'Nope')).toEqual({
          bold: null,
          italic: null,
          fontName: null,
          fontSizePt: null,
          colorHex: null,
        });
      }
    },
  );
});

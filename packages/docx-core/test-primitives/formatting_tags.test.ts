import { describe, expect, test } from 'vitest';

import {
  computeModalBaseline,
  computeParagraphFontBaseline,
  emitFormattingTags,
  mergeAdjacentTags,
  type AnnotatedRun,
  type FormattingBaseline,
  type FontBaseline,
} from '../src/primitives/formatting_tags.js';
import type { RunFormatting } from '../src/primitives/styles.js';


function runFormatting(partial?: Partial<RunFormatting>): RunFormatting {
  return {
    bold: false,
    italic: false,
    caps: false,
    smallCaps: false,
    strike: false,
    emboss: false,
    imprint: false,
    outline: false,
    shadow: false,
    vanish: false,
    underline: false,
    highlightVal: false,
    // What the resolver reports for a run that declares no font or size (#752).
    fontName: null,
    fontSizePt: null,
    colorHex: 'auto',
    ...(partial ?? {}),
  };
}

function annotatedRun(
  text: string,
  formatting: Partial<RunFormatting> = {},
  opts?: { hyperlinkUrl?: string | null; isHeaderRun?: boolean },
): AnnotatedRun {
  return {
    text,
    formatting: runFormatting(formatting),
    hyperlinkUrl: opts?.hyperlinkUrl ?? null,
    charCount: text.length,
    isHeaderRun: opts?.isHeaderRun ?? false,
  };
}

describe('formatting_tags', () => {
  test('computeModalBaseline chooses char-weighted modal tuple and enables suppression at >= 60%', async () => {
    let baseline: ReturnType<typeof computeModalBaseline>;


    baseline = computeModalBaseline([
      annotatedRun('Plain text body', {}),
      annotatedRun('Bold', { bold: true }),
    ]);

    expect(baseline).toEqual({
      bold: false,
      italic: false,
      underline: false,
      suppressed: true,
    });
  });

  test('computeModalBaseline tie-breaks by earliest run order', async () => {
    let baseline: ReturnType<typeof computeModalBaseline>;


    baseline = computeModalBaseline([
      annotatedRun('AA', {}),
      annotatedRun('BB', { bold: true }),
    ]);

    expect(baseline.bold).toBe(false);
    expect(baseline.italic).toBe(false);
    expect(baseline.underline).toBe(false);
  });

  test('emitFormattingTags suppresses baseline b/i/u tags but keeps deviations', async () => {
    let tagged: string;


    {
      const runs: AnnotatedRun[] = [
        annotatedRun('Body ', {}),
        annotatedRun('Bold', { bold: true }),
        annotatedRun(' Tail', {}),
      ];
      const baseline = computeModalBaseline(runs);
      tagged = emitFormattingTags({ runs, baseline });
    }

    expect(tagged).toBe('Body <b>Bold</b> Tail');
  });

  test('emitFormattingTags uses absolute tags when suppression is disabled', async () => {
    let tagged: string;


    {
      const runs: AnnotatedRun[] = [
        annotatedRun('AA', { bold: true }),
        annotatedRun('BB', {}),
        annotatedRun('CC', { italic: true }),
      ];

      // Force absolute mode; otherwise tie + suppression rules would vary by fixture.
      const absoluteBaseline: FormattingBaseline = {
        bold: true,
        italic: false,
        underline: false,
        suppressed: false,
      };

      tagged = emitFormattingTags({ runs, baseline: absoluteBaseline });
    }

    expect(tagged).toContain('<b>AA</b>');

    expect(tagged).toContain('<i>CC</i>');
  });

  test('emitFormattingTags nests hyperlink + b/i/u/highlight in stable order and escapes href', async () => {
    let tagged: string;


    {
      const runs: AnnotatedRun[] = [
        annotatedRun(
          'X',
          { bold: true, italic: true, underline: true, highlightVal: 'yellow' },
          { hyperlinkUrl: 'https://example.com/a?x=1&y="2"' },
        ),
      ];

      tagged = emitFormattingTags({
        runs,
        baseline: { bold: false, italic: false, underline: false, suppressed: false },
      });
    }

    expect(tagged).toBe(
      '<a href="https://example.com/a?x=1&amp;y=&quot;2&quot;"><b><i><u><highlight>X</highlight></u></i></b></a>',
    );
  });

  // --- Paragraph-local font baselines ---

  test('computeParagraphFontBaseline suppresses uniform color', async () => {
    let fb: FontBaseline;


    {
      const runs: AnnotatedRun[] = [
        annotatedRun('Hello ', { colorHex: 'FF0000' }),
        annotatedRun('world', { colorHex: 'FF0000' }),
      ];
      fb = computeParagraphFontBaseline(runs);
    }

    expect(fb.modalColor).toBe('FF0000');
    expect(fb.colorSuppressed).toBe(true);
  });

  test('computeParagraphFontBaseline detects mixed colors', async () => {
    let fb: FontBaseline;


    {
      const runs: AnnotatedRun[] = [
        annotatedRun('Red text. ', { colorHex: 'FF0000' }),
        annotatedRun('BL', { colorHex: '0000FF' }),
      ];
      fb = computeParagraphFontBaseline(runs);
    }

    expect(fb.modalColor).toBe('FF0000');
    expect(fb.colorSuppressed).toBe(true);
  });

  test('emitFormattingTags emits <font color> for deviating run with fontBaseline', async () => {
    let tagged: string;


    {
      const runs: AnnotatedRun[] = [
        annotatedRun('Normal ', { colorHex: '000000' }),
        annotatedRun('Red', { colorHex: 'FF0000' }),
        annotatedRun(' Normal', { colorHex: '000000' }),
      ];
      const baseline: FormattingBaseline = { bold: false, italic: false, underline: false, suppressed: true };
      const fontBaseline = computeParagraphFontBaseline(runs);

      tagged = emitFormattingTags({ runs, baseline, fontBaseline });
    }

    expect(tagged).toContain('<font color="FF0000">Red</font>');

    expect(tagged).not.toContain('<font color="000000">');
  });

  test('emitFormattingTags emits no <font> tags for uniform paragraph', async () => {
    let tagged: string;


    {
      const runs: AnnotatedRun[] = [
        annotatedRun('All same color ', { colorHex: 'FF0000', fontSizePt: 12, fontName: 'Arial' }),
        annotatedRun('more text', { colorHex: 'FF0000', fontSizePt: 12, fontName: 'Arial' }),
      ];
      const baseline: FormattingBaseline = { bold: false, italic: false, underline: false, suppressed: true };
      const fontBaseline = computeParagraphFontBaseline(runs);

      tagged = emitFormattingTags({ runs, baseline, fontBaseline });
    }

    expect(tagged).not.toContain('<font');
    expect(tagged).toBe('All same color more text');
  });

  test('emitFormattingTags emits <font size> for deviating font size', async () => {
    let tagged: string;


    {
      const runs: AnnotatedRun[] = [
        annotatedRun('Normal text ', { fontSizePt: 12 }),
        annotatedRun('Big', { fontSizePt: 18 }),
        annotatedRun(' Normal', { fontSizePt: 12 }),
      ];
      const baseline: FormattingBaseline = { bold: false, italic: false, underline: false, suppressed: true };
      const fontBaseline = computeParagraphFontBaseline(runs);

      tagged = emitFormattingTags({ runs, baseline, fontBaseline });
    }

    expect(tagged).toContain('<font size="18">Big</font>');
  });

  test('emitFormattingTags emits <font face> for deviating font name', async () => {
    let tagged: string;


    {
      const runs: AnnotatedRun[] = [
        annotatedRun('Default text ', { fontName: 'Calibri' }),
        annotatedRun('Serif', { fontName: 'Times New Roman' }),
        annotatedRun(' Default', { fontName: 'Calibri' }),
      ];
      const baseline: FormattingBaseline = { bold: false, italic: false, underline: false, suppressed: true };
      const fontBaseline = computeParagraphFontBaseline(runs);

      tagged = emitFormattingTags({ runs, baseline, fontBaseline });
    }

    expect(tagged).toContain('<font face="Times New Roman">Serif</font>');
  });

  test(
    'emitFormattingTags attribute-escapes document-derived font metadata',
    async () => {
      let tagged: string;

      {
        const runs: AnnotatedRun[] = [
          annotatedRun('X', {
            colorHex: 'FF0000" onmouseover="alert(1)&<>',
            fontName: 'A&B "Display" <Fallback>',
          }),
        ];
        const baseline: FormattingBaseline = {
          bold: false,
          italic: false,
          underline: false,
          suppressed: false,
        };
        const fontBaseline = computeParagraphFontBaseline(runs, { formattingMode: 'full' });

        tagged = emitFormattingTags({
          runs,
          baseline,
          fontBaseline,
          formattingMode: 'full',
        });
      }

      expect(tagged).toBe(
        '<font color="FF0000&quot; onmouseover=&quot;alert(1)&amp;&lt;&gt;" ' +
          'face="A&amp;B &quot;Display&quot; &lt;Fallback&gt;">X</font>',
      );
    },
  );

  test('emitFormattingTags combines font and BIU tags', async () => {
    let tagged: string;


    {
      const runs: AnnotatedRun[] = [
        annotatedRun('Normal ', {}),
        annotatedRun('Bold Red', { bold: true, colorHex: 'FF0000' }),
        annotatedRun(' Normal', {}),
      ];
      const baseline: FormattingBaseline = { bold: false, italic: false, underline: false, suppressed: true };
      const fontBaseline = computeParagraphFontBaseline(runs);

      tagged = emitFormattingTags({ runs, baseline, fontBaseline });
    }

    expect(tagged).toContain('<font color="FF0000"><b>Bold Red</b></font>');
  });

  test('emitFormattingTags with mixed colors but uniform font emits only color tags', async () => {
    let tagged: string;


    {
      const runs: AnnotatedRun[] = [
        annotatedRun('Black text. ', { colorHex: '000000', fontSizePt: 12, fontName: 'Calibri' }),
        annotatedRun('Red', { colorHex: 'FF0000', fontSizePt: 12, fontName: 'Calibri' }),
        annotatedRun(' black again.', { colorHex: '000000', fontSizePt: 12, fontName: 'Calibri' }),
      ];
      const baseline: FormattingBaseline = { bold: false, italic: false, underline: false, suppressed: true };
      const fontBaseline = computeParagraphFontBaseline(runs);

      tagged = emitFormattingTags({ runs, baseline, fontBaseline });
    }

    expect(tagged).toContain('<font color="FF0000">Red</font>');

    expect(tagged).not.toContain('size=');
    expect(tagged).not.toContain('face=');
  });

  test('unresolved runs form their own modal bucket, so explicitly sized minority runs keep their tags (#752)', async () => {
    let fb: FontBaseline;
    let tagged: string;


    {
      const runs: AnnotatedRun[] = [
        annotatedRun('Unresolved majority text ', { colorHex: null }),
        annotatedRun('Big', { fontSizePt: 14, fontName: 'Georgia', colorHex: 'FF0000' }),
      ];
      fb = computeParagraphFontBaseline(runs);
      tagged = emitFormattingTags({ runs, baseline: computeModalBaseline(runs), fontBaseline: fb });
    }

    expect(fb.modalFontSizePt).toBe(0);
    expect(fb.modalFontName).toBe('');
    expect(fb.modalColor).toBeNull();
    expect(fb.fontSizeSuppressed).toBe(true);
    expect(tagged).toBe('Unresolved majority text <font color="FF0000" size="14" face="Georgia">Big</font>');
  });

  test('an unresolved run inside a resolved modal paragraph gets no fabricated size, font or colour (#752)', async () => {
    let tagged: string;


    {
      const runs: AnnotatedRun[] = [
        annotatedRun('Resolved body text here ', { fontSizePt: 12, fontName: 'Arial', colorHex: '000000' }),
        annotatedRun('odd', { fontSizePt: null, fontName: null, colorHex: null }),
      ];
      tagged = emitFormattingTags({
        runs,
        baseline: computeModalBaseline(runs),
        fontBaseline: computeParagraphFontBaseline(runs),
      });
    }

    expect(tagged).toBe('Resolved body text here odd');
  });

  test('an unresolved b/i/u modal never tags unresolved runs, and resolved deviations still tag (#752)', async () => {
    let baseline: FormattingBaseline;
    let tagged: string;


    {
      const runs: AnnotatedRun[] = [
        annotatedRun('Unresolved majority ', { bold: null, italic: null, underline: null }),
        annotatedRun('Bold', { bold: true, italic: false, underline: false }),
      ];
      baseline = computeModalBaseline(runs);
      tagged = emitFormattingTags({ runs, baseline });
    }

    expect(baseline).toEqual({ bold: null, italic: null, underline: null, suppressed: true });

    expect(tagged).toBe('Unresolved majority <b>Bold</b>');
  });

  test('explicit no-highlight and unresolved highlight emit no highlight tag (#752)', async () => {
    let tagged: string;


    tagged = emitFormattingTags({
      runs: [
        annotatedRun('none ', { highlightVal: false }),
        annotatedRun('unknown ', { highlightVal: null }),
        annotatedRun('lit', { highlightVal: 'yellow' }),
      ],
      baseline: { bold: false, italic: false, underline: false, suppressed: false },
      formattingMode: 'full',
    });

    expect(tagged).toBe('none unknown <highlight color="yellow">lit</highlight>');
  });

  test('an unresolved member does not change suppression of a resolved one (#752 review)', async () => {
    let unanimousBold: string;
    let partlyUnknownItalic: string;


    {
      const boldRuns: AnnotatedRun[] = [
        annotatedRun('aaaaa', { bold: true, italic: false }),
        annotatedRun('bbbbb', { bold: true, italic: null }),
      ];
      unanimousBold = mergeAdjacentTags(emitFormattingTags({ runs: boldRuns, baseline: computeModalBaseline(boldRuns) }));
      const italicRuns: AnnotatedRun[] = [
        annotatedRun('Mostly italic text ', { italic: true }),
        annotatedRun('unknown', { italic: null }),
      ];
      partlyUnknownItalic = emitFormattingTags({ runs: italicRuns, baseline: computeModalBaseline(italicRuns) });
    }

    expect(unanimousBold).toBe('aaaaabbbbb');

    expect(partlyUnknownItalic).toBe('<i>Mostly italic text </i>unknown');
  });
});

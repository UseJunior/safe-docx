import { describe, expect, test } from 'vitest';
import { OOXML } from './namespaces.js';
import {
  extractEffectiveRunFormatting,
  parseStylesXml,
  parseThemeXml,
  type RunFormatting,
  type StylesModel,
  type ThemeModel,
} from './styles.js';
import { parseXml } from './xml.js';


const DOC_DEFAULTS = (rPr: string): string =>
  `<w:docDefaults><w:rPrDefault><w:rPr>${rPr}</w:rPr></w:rPrDefault></w:docDefaults>`;

const CHARACTER_STYLE = (styleId: string, rPr: string): string =>
  `<w:style w:type="character" w:styleId="${styleId}"><w:rPr>${rPr}</w:rPr></w:style>`;

const THEME = parseThemeXml(
  parseXml(
    `<a:theme xmlns:a="${OOXML.A_NS}" name="T"><a:themeElements>` +
      `<a:clrScheme name="T"><a:accent1><a:srgbClr val="C0504D"/></a:accent1></a:clrScheme>` +
      `<a:fontScheme name="T"><a:majorFont><a:latin typeface="Aptos Display"/></a:majorFont>` +
      `<a:minorFont><a:latin typeface="Aptos"/></a:minorFont></a:fontScheme>` +
      `</a:themeElements></a:theme>`,
  ),
);

function stylesModel(stylesInner: string): StylesModel {
  return parseStylesXml(parseXml(`<w:styles xmlns:w="${OOXML.W_NS}">${stylesInner}</w:styles>`));
}

function extract(
  stylesInner: string,
  runProperties = '',
  opts: { inTable?: boolean; styles?: StylesModel; theme?: ThemeModel | null } = {},
): RunFormatting {
  const paragraph = `<w:p><w:r><w:rPr>${runProperties}</w:rPr><w:t>x</w:t></w:r></w:p>`;
  const body = opts.inTable
    ? `<w:tbl><w:tblPr><w:tblStyle w:val="Grid"/></w:tblPr><w:tr><w:tc>${paragraph}</w:tc></w:tr></w:tbl>`
    : paragraph;
  const document = parseXml(
    `<w:document xmlns:w="${OOXML.W_NS}"><w:body>${body}</w:body></w:document>`,
  );
  return extractEffectiveRunFormatting({
    run: document.getElementsByTagNameNS(OOXML.W_NS, 'r').item(0)!,
    paragraphPPr: null,
    paragraphStyleId: null,
    styles: opts.styles ?? stylesModel(stylesInner),
    theme: opts.theme ?? null,
  });
}

describe('unresolved effective run formatting (#752)', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.7.5.1
  test(
      'docDefaults-only declarations resolve from the document defaults (#753)',
      async () => {
        let formatting!: RunFormatting;

        formatting = extract(
          DOC_DEFAULTS(
            '<w:rFonts w:ascii="Georgia" w:hAnsi="Georgia"/><w:b/><w:color w:val="112233"/>' +
              '<w:u w:val="single"/><w:highlight w:val="yellow"/>',
          ),
        );
        expect(formatting.fontName).toBe('Georgia');
        expect(formatting.bold).toBe(true);
        expect(formatting.colorHex).toBe('112233');
        expect(formatting.underline).toBe(true);
        expect(formatting.highlightVal).toBe('yellow');
        expect(formatting.fontSizePt).toBeNull();
        // Not declared anywhere, so the OOXML default is known.
        expect(formatting.italic).toBe(false);
      },
    );

  test('properties declared nowhere resolve to their OOXML defaults, font and size stay unresolved', async () => {
    let formatting!: RunFormatting;

    formatting = extract('');
    expect(formatting.bold).toBe(false);
    expect(formatting.italic).toBe(false);
    expect(formatting.vanish).toBe(false);
    expect(formatting.underline).toBe(false);
    expect(formatting.highlightVal).toBe(false);
    expect(formatting.colorHex).toBe('auto');
    // No OOXML default exists for these: the application decides.
    expect(formatting.fontName).toBeNull();
    expect(formatting.fontSizePt).toBeNull();
  });

  test('explicit off and automatic values remain distinct from unresolved', async () => {
    let formatting!: RunFormatting;

    formatting = extract(
      DOC_DEFAULTS('<w:b/><w:u w:val="single"/><w:highlight w:val="yellow"/><w:color w:val="112233"/>'),
      '<w:b w:val="0"/><w:u w:val="none"/><w:highlight w:val="none"/><w:color w:val="auto"/>',
    );
    expect(formatting.bold).toBe(false);
    expect(formatting.underline).toBe(false);
    expect(formatting.highlightVal).toBe(false);
    expect(formatting.colorHex).toBe('auto');
  });

  test('a docDefaults declaration of the default value itself resolves to that default', async () => {
    let formatting!: RunFormatting;

    formatting = extract(
      DOC_DEFAULTS(
        '<w:b w:val="0"/><w:i w:val="false"/><w:u w:val="none"/>' +
          '<w:highlight w:val="none"/><w:color w:val="auto"/><w:sz w:val="22"/>',
      ),
    );
    expect(formatting.bold).toBe(false);
    expect(formatting.italic).toBe(false);
    expect(formatting.underline).toBe(false);
    expect(formatting.highlightVal).toBe(false);
    expect(formatting.colorHex).toBe('auto');
    expect(formatting.fontSizePt).toBe(11);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.7.3
  test(
      'a style-level toggle inverts a docDefaults toggle seed; a direct one is absolute',
      async () => {
        let styleOnly!: RunFormatting;
        let direct!: RunFormatting;
        let directThenStyle!: RunFormatting;

        {
          const styles = DOC_DEFAULTS('<w:b/>') + CHARACTER_STYLE('Strong', '<w:b/>');
          styleOnly = extract(styles, '<w:rStyle w:val="Strong"/>');
          direct = extract(styles, '<w:b/>');
          directThenStyle = extract(styles, '<w:rStyle w:val="Strong"/><w:b w:val="0"/>');
        }
        expect(styleOnly.bold).toBe(false);
        expect(direct.bold).toBe(true);
        expect(directThenStyle.bold).toBe(false);
      },
    );

  test('table-style run properties resolve for a run inside a table, not outside (#1159)', async () => {
    let inTable!: RunFormatting;
    let outsideTable!: RunFormatting;
    let declaredDirectly!: RunFormatting;
    let undefinedStyle!: RunFormatting;

    {
      const styles =
        `<w:style w:type="table" w:styleId="Grid"><w:rPr><w:b/></w:rPr><w:tblStylePr w:type="firstRow">` +
        `<w:rPr><w:color w:val="FF0000"/></w:rPr></w:tblStylePr></w:style>`;
      inTable = extract(styles, '', { inTable: true });
      outsideTable = extract(styles, '');
      declaredDirectly = extract(styles, '<w:b w:val="0"/><w:color w:val="00FF00"/>', { inTable: true });
      // The table names "Grid"; with no such style and no default table
      // style, no table-style layer applies.
      undefinedStyle = extract(
        `<w:style w:type="table" w:styleId="Other"><w:rPr><w:b/></w:rPr></w:style>`,
        '',
        { inTable: true },
      );
    }
    expect(inTable.bold).toBe(true);
    expect(inTable.colorHex).toBe('FF0000');
    expect(inTable.italic).toBe(false);
    expect(outsideTable.bold).toBe(false);
    expect(outsideTable.colorHex).toBe('auto');
    expect(declaredDirectly.bold).toBe(false);
    expect(declaredDirectly.colorHex).toBe('00FF00');
    expect(undefinedStyle.bold).toBe(false);
  });

  test('a hand-built styles model without the unread-layer fields keeps OOXML defaults', async () => {
    let formatting!: RunFormatting;

    formatting = extract('', '', { inTable: true, styles: { byId: new Map() } });
    expect(formatting.bold).toBe(false);
    expect(formatting.colorHex).toBe('auto');
    expect(formatting.fontName).toBeNull();
  });

  test('a missing styles part yields empty unread layers', async () => {
    let model!: StylesModel;

    model = parseStylesXml(null);
    expect(model.docDefaultsRPr).toBeNull();
    expect(model.tableStyleRPrs).toEqual([]);
    expect(extract('', '', { styles: model }).bold).toBe(false);
  });

  test('a theme colour or font reference that cannot be resolved is unresolved, not auto and not inherited', async () => {
    const styles = CHARACTER_STYLE('Red', '<w:color w:val="FF0000"/><w:rFonts w:ascii="Georgia"/>');
    const direct = '<w:rStyle w:val="Red"/><w:color w:val="auto" w:themeColor="accent1"/><w:rFonts w:asciiTheme="minorHAnsi"/>';
    let noTheme!: RunFormatting;
    let emptyTheme!: RunFormatting;
    let withTheme!: RunFormatting;
    let defaultsNoTheme!: RunFormatting;
    let defaultsWithTheme!: RunFormatting;
    let hexFallback!: RunFormatting;

    noTheme = extract(styles, direct);
    emptyTheme = extract(styles, direct, { theme: { fonts: new Map(), colors: new Map() } });
    withTheme = extract(styles, direct, { theme: THEME });
    defaultsNoTheme = extract(DOC_DEFAULTS('<w:color w:val="auto" w:themeColor="accent1"/>'));
    defaultsWithTheme = extract(DOC_DEFAULTS('<w:color w:val="auto" w:themeColor="accent1"/>'), '', { theme: THEME });
    hexFallback = extract('', '<w:color w:val="00FF00" w:themeColor="accent1"/>');
    expect(noTheme.colorHex).toBeNull();
    expect(noTheme.fontName).toBeNull();
    expect(emptyTheme.colorHex).toBeNull();
    expect(emptyTheme.fontName).toBeNull();
    expect(withTheme.colorHex).toBe('C0504D');
    expect(withTheme.fontName).toBe('Aptos');
    expect(defaultsNoTheme.colorHex).toBeNull();
    expect(defaultsWithTheme.colorHex).toBe('C0504D');
    // An explicit hex val remains the fallback when the theme is absent.
    expect(hexFallback.colorHex).toBe('00FF00');
  });

  test('explicit automatic colour and no-highlight stop inheritance from a character style', async () => {
    let formatting!: RunFormatting;

    formatting = extract(
      CHARACTER_STYLE('Loud', '<w:color w:val="FF0000"/><w:highlight w:val="yellow"/>'),
      '<w:rStyle w:val="Loud"/><w:color w:val="auto"/><w:highlight w:val="none"/>',
    );
    expect(formatting.colorHex).toBe('auto');
    expect(formatting.highlightVal).toBe(false);
  });
});

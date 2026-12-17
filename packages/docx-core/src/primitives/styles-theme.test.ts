import { describe, expect, test } from 'vitest';
import { OOXML } from './namespaces.js';
import { extractEffectiveRunFormatting, parseStylesXml, parseThemeXml } from './styles.js';
import { parseXml } from './xml.js';


const THEME_XML =
  `<a:theme xmlns:a="${OOXML.A_NS}" name="Test"><a:themeElements>` +
  `<a:clrScheme name="Test"><a:dk1><a:sysClr val="windowText" lastClr="000000"/></a:dk1>` +
  `<a:accent1><a:srgbClr val="C0504D"/></a:accent1></a:clrScheme>` +
  `<a:fontScheme name="Test"><a:majorFont><a:latin typeface="Aptos Display"/><a:ea typeface="Yu Mincho"/><a:cs typeface="Arial"/></a:majorFont>` +
  `<a:minorFont><a:latin typeface="Aptos"/><a:ea typeface="Yu Gothic"/><a:cs typeface="Times New Roman"/></a:minorFont>` +
  `</a:fontScheme><a:fmtScheme name="Test"/></a:themeElements></a:theme>`;

function formatting(runProperties: string, withTheme = true) {
  const document = parseXml(
    `<w:document xmlns:w="${OOXML.W_NS}"><w:body><w:p><w:r><w:rPr>${runProperties}</w:rPr><w:t>x</w:t></w:r></w:p></w:body></w:document>`,
  );
  return extractEffectiveRunFormatting({
    run: document.getElementsByTagNameNS(OOXML.W_NS, 'r').item(0)!,
    paragraphPPr: null,
    paragraphStyleId: null,
    styles: parseStylesXml(null),
    theme: withTheme ? parseThemeXml(parseXml(THEME_XML)) : null,
  });
}

describe('theme-relative effective run formatting', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.3.2.26
  test(
      'minorHAnsi resolves through the theme font scheme with direct fallback when absent',
      async () => {
        let themed!: ReturnType<typeof formatting>;
        let fallback!: ReturnType<typeof formatting>;
        {
          const rFonts = '<w:rFonts w:ascii="Georgia" w:asciiTheme="minorHAnsi"/>';
          themed = formatting(rFonts);
          fallback = formatting(rFonts, false);
        }
        expect(themed.fontName).toBe('Aptos');
        expect(fallback.fontName).toBe('Georgia');
      },
    );

  // @conformance ECMA-376 edition 5, Part 1 § 17.3.2.6
  test(
      'theme colors resolve with the WordprocessingML tint and shade transforms',
      async () => {
        let tint!: string | null;
        let shade!: string | null;
        tint = formatting('<w:color w:themeColor="accent1" w:themeTint="99"/>').colorHex;
        shade = formatting('<w:color w:themeColor="accent1" w:themeShade="80"/>').colorHex;
        expect(tint).toBe('D99694');
        expect(shade).toBe('602827');
      },
    );
});

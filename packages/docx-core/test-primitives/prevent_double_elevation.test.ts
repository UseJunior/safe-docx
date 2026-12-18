import { describe, expect, test } from 'vitest';
import { OOXML } from '../src/primitives/namespaces.js';
import { parseXml, serializeXml } from '../src/primitives/xml.js';
import { preventDoubleElevation } from '../src/primitives/prevent_double_elevation.js';

const W_NS = OOXML.W_NS;
function makeStylesDoc(innerXml: string): Document {
  return parseXml(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:styles xmlns:w="${W_NS}">${innerXml}</w:styles>`,
  );
}

/** Check if an rPr has a child element with the given localName */
function rPrHasChild(stylesDoc: Document, styleId: string, localName: string): boolean {
  const styles = stylesDoc.getElementsByTagNameNS(W_NS, 'style');
  for (let i = 0; i < styles.length; i++) {
    const el = styles.item(i)!;
    const id = el.getAttributeNS(W_NS, 'styleId') || el.getAttribute('w:styleId') || el.getAttribute('styleId');
    if (id !== styleId) continue;
    let child = el.firstChild;
    while (child) {
      if (child.nodeType === 1 && (child as Element).localName === 'rPr' && (child as Element).namespaceURI === W_NS) {
        let rChild = child.firstChild;
        while (rChild) {
          if (rChild.nodeType === 1 && (rChild as Element).localName === localName && (rChild as Element).namespaceURI === W_NS) {
            return true;
          }
          rChild = rChild.nextSibling;
        }
      }
      child = child.nextSibling;
    }
  }
  return false;
}

/** Get the val attribute of a child element in rPr */
function getRPrChildVal(stylesDoc: Document, styleId: string, localName: string): string | null {
  const styles = stylesDoc.getElementsByTagNameNS(W_NS, 'style');
  for (let i = 0; i < styles.length; i++) {
    const el = styles.item(i)!;
    const id = el.getAttributeNS(W_NS, 'styleId') || el.getAttribute('w:styleId') || el.getAttribute('styleId');
    if (id !== styleId) continue;
    let child = el.firstChild;
    while (child) {
      if (child.nodeType === 1 && (child as Element).localName === 'rPr' && (child as Element).namespaceURI === W_NS) {
        let rChild = child.firstChild;
        while (rChild) {
          if (rChild.nodeType === 1 && (rChild as Element).localName === localName && (rChild as Element).namespaceURI === W_NS) {
            return (rChild as Element).getAttributeNS(W_NS, 'val') || (rChild as Element).getAttribute('w:val') || (rChild as Element).getAttribute('val');
          }
          rChild = rChild.nextSibling;
        }
      }
      child = child.nextSibling;
    }
  }
  return null;
}

describe('prevent_double_elevation', () => {
  describe('core scenarios', () => {
    test(
      '[SDX-DE-001] remove position when vertAlign superscript is present on same style',
      async () => {
        const scenarioId = 'SDX-DE-001';
        const fixture = {
          styleId: 'FootnoteReference',
          vertAlign: 'superscript',
          position: '6',
        } as const;

        const debugContext = {
          scenario_id: scenarioId,
          style_id: fixture.styleId,
          input_vertAlign: fixture.vertAlign,
          input_position: fixture.position,
          expected_position_removed: true,
          expected_vertAlign_preserved: true,
          expected_fixes: 1,
        };

        let doc: Document;
        let result: ReturnType<typeof preventDoubleElevation>;

        {
          const styleXml =
            `<w:style w:type="character" w:styleId="${fixture.styleId}">` +
            `<w:name w:val="footnote reference"/>` +
            `<w:rPr><w:vertAlign w:val="${fixture.vertAlign}"/><w:position w:val="${fixture.position}"/></w:rPr>` +
            `</w:style>`;
          doc = makeStylesDoc(styleXml);
          const xmlBefore = serializeXml(doc);


          result = await preventDoubleElevation(doc);

          const xmlAfter = serializeXml(doc);

          expect(result.doubleElevationsFixed).toBe(1);
          expect(rPrHasChild(doc, 'FootnoteReference', 'position')).toBe(false);
          expect(rPrHasChild(doc, 'FootnoteReference', 'vertAlign')).toBe(true);

          expect(xmlAfter).not.toBe(xmlBefore);
        }
      },
    );

    test(
      '[SDX-DE-002] no-op when only vertAlign is present',
      async () => {
        const scenarioId = 'SDX-DE-002';
        const fixture = {
          styleId: 'FootnoteReference',
          vertAlign: 'superscript',
        } as const;

        const debugContext = {
          scenario_id: scenarioId,
          style_id: fixture.styleId,
          input_vertAlign: fixture.vertAlign,
          input_position: null,
          expected_unchanged: true,
          expected_fixes: 0,
        };

        let doc: Document;
        let xmlBefore: string;
        let result: ReturnType<typeof preventDoubleElevation>;

        {
          const styleXml =
            `<w:style w:type="character" w:styleId="${fixture.styleId}">` +
            `<w:name w:val="footnote reference"/>` +
            `<w:rPr><w:vertAlign w:val="${fixture.vertAlign}"/></w:rPr>` +
            `</w:style>`;
          doc = makeStylesDoc(styleXml);
          xmlBefore = serializeXml(doc);


          result = await preventDoubleElevation(doc);

          const xmlAfter = serializeXml(doc);

          expect(result.doubleElevationsFixed).toBe(0);
          expect(xmlAfter).toBe(xmlBefore);

        }
      },
    );

    test(
      '[SDX-DE-003] no-op when only position is present',
      async () => {
        let doc: Document;
        let before: string;
        {
          doc = makeStylesDoc(
            `<w:style w:type="character" w:styleId="FootnoteReference">` +
            `<w:name w:val="footnote reference"/>` +
            `<w:rPr><w:position w:val="6"/></w:rPr>` +
            `</w:style>`,
          );
          before = serializeXml(doc);
        }

        let result: ReturnType<typeof preventDoubleElevation>;
        result = preventDoubleElevation(doc!);

        expect(result!.doubleElevationsFixed).toBe(0);

        expect(serializeXml(doc!)).toBe(before!);

              },
    );

    test(
      '[SDX-DE-004] detect vertAlign through basedOn inheritance chain',
      async () => {
        let doc: Document;
        {
          doc = makeStylesDoc(
            `<w:style w:type="character" w:styleId="ParentRef">` +
            `<w:name w:val="parent ref"/>` +
            `<w:rPr><w:vertAlign w:val="superscript"/></w:rPr>` +
            `</w:style>` +
            `<w:style w:type="character" w:styleId="FootnoteReference">` +
            `<w:name w:val="footnote reference"/>` +
            `<w:basedOn w:val="ParentRef"/>` +
            `<w:rPr><w:position w:val="6"/></w:rPr>` +
            `</w:style>`,
          );
        }

        let result: ReturnType<typeof preventDoubleElevation>;
        result = preventDoubleElevation(doc!);

        expect(result!.doubleElevationsFixed).toBe(1);

        expect(rPrHasChild(doc!, 'FootnoteReference', 'position')).toBe(false);

              },
    );

    test(
      '[SDX-DE-005] child baseline overrides ancestor superscript (no fix)',
      async () => {
        let doc: Document;
        let before: string;
        {
          doc = makeStylesDoc(
            `<w:style w:type="character" w:styleId="ParentRef">` +
            `<w:name w:val="parent ref"/>` +
            `<w:rPr><w:vertAlign w:val="superscript"/></w:rPr>` +
            `</w:style>` +
            `<w:style w:type="character" w:styleId="FootnoteReference">` +
            `<w:name w:val="footnote reference"/>` +
            `<w:basedOn w:val="ParentRef"/>` +
            `<w:rPr><w:vertAlign w:val="baseline"/><w:position w:val="6"/></w:rPr>` +
            `</w:style>`,
          );
          before = serializeXml(doc);
        }

        let result: ReturnType<typeof preventDoubleElevation>;
        result = preventDoubleElevation(doc!);

        expect(result!.doubleElevationsFixed).toBe(0);

        expect(serializeXml(doc!)).toBe(before!);

              },
    );

    test(
      '[SDX-DE-006] inherited position neutralized locally',
      async () => {
        let doc: Document;
        {
          doc = makeStylesDoc(
            `<w:style w:type="character" w:styleId="ParentRef">` +
            `<w:name w:val="parent ref"/>` +
            `<w:rPr><w:position w:val="6"/></w:rPr>` +
            `</w:style>` +
            `<w:style w:type="character" w:styleId="FootnoteReference">` +
            `<w:name w:val="footnote reference"/>` +
            `<w:basedOn w:val="ParentRef"/>` +
            `<w:rPr><w:vertAlign w:val="superscript"/></w:rPr>` +
            `</w:style>`,
          );
        }

        let result: ReturnType<typeof preventDoubleElevation>;
        result = preventDoubleElevation(doc!);

        expect(result!.doubleElevationsFixed).toBe(1);

        expect(getRPrChildVal(doc!, 'FootnoteReference', 'position')).toBe('0');

        expect(getRPrChildVal(doc!, 'ParentRef', 'position')).toBe('6');

              },
    );

    test(
      '[SDX-DE-007] shared parent not mutated (sibling safety)',
      async () => {
        let doc: Document;
        {
          doc = makeStylesDoc(
            `<w:style w:type="character" w:styleId="SharedParent">` +
            `<w:name w:val="shared parent"/>` +
            `<w:rPr><w:position w:val="6"/></w:rPr>` +
            `</w:style>` +
            `<w:style w:type="character" w:styleId="FootnoteReference">` +
            `<w:name w:val="footnote reference"/>` +
            `<w:basedOn w:val="SharedParent"/>` +
            `<w:rPr><w:vertAlign w:val="superscript"/></w:rPr>` +
            `</w:style>` +
            `<w:style w:type="character" w:styleId="SiblingStyle">` +
            `<w:name w:val="sibling"/>` +
            `<w:basedOn w:val="SharedParent"/>` +
            `</w:style>`,
          );
        }

        let result: ReturnType<typeof preventDoubleElevation>;
        result = preventDoubleElevation(doc!);

        expect(result!.doubleElevationsFixed).toBe(1);

        expect(getRPrChildVal(doc!, 'FootnoteReference', 'position')).toBe('0');

        expect(getRPrChildVal(doc!, 'SharedParent', 'position')).toBe('6');

        expect(rPrHasChild(doc!, 'SiblingStyle', 'position')).toBe(false);

              },
    );

    test(
      '[SDX-DE-008] idempotent on already-fixed styles',
      async () => {
        let doc: Document;
        {
          doc = makeStylesDoc(
            `<w:style w:type="character" w:styleId="FootnoteReference">` +
            `<w:name w:val="footnote reference"/>` +
            `<w:rPr><w:vertAlign w:val="superscript"/><w:position w:val="6"/></w:rPr>` +
            `</w:style>`,
          );
          const first = preventDoubleElevation(doc);
          expect(first.doubleElevationsFixed).toBe(1);
        }

        let result: ReturnType<typeof preventDoubleElevation>;
        result = preventDoubleElevation(doc!);

        expect(result!.doubleElevationsFixed).toBe(0);

              },
    );
  });

  describe('edge cases', () => {
    test(
      '[SDX-DE-009] preserve subscript with position',
      async () => {
        let doc: Document;
        let before: string;
        {
          doc = makeStylesDoc(
            `<w:style w:type="character" w:styleId="FootnoteReference">` +
            `<w:name w:val="footnote reference"/>` +
            `<w:rPr><w:vertAlign w:val="subscript"/><w:position w:val="6"/></w:rPr>` +
            `</w:style>`,
          );
          before = serializeXml(doc);
        }

        let result: ReturnType<typeof preventDoubleElevation>;
        result = preventDoubleElevation(doc!);

        expect(result!.doubleElevationsFixed).toBe(0);

        expect(serializeXml(doc!)).toBe(before!);

              },
    );

    test(
      '[SDX-DE-010] negative position preserved',
      async () => {
        let doc: Document;
        let before: string;
        {
          doc = makeStylesDoc(
            `<w:style w:type="character" w:styleId="FootnoteReference">` +
            `<w:name w:val="footnote reference"/>` +
            `<w:rPr><w:vertAlign w:val="superscript"/><w:position w:val="-4"/></w:rPr>` +
            `</w:style>`,
          );
          before = serializeXml(doc);
        }

        let result: ReturnType<typeof preventDoubleElevation>;
        result = preventDoubleElevation(doc!);

        expect(result!.doubleElevationsFixed).toBe(0);

        expect(serializeXml(doc!)).toBe(before!);

              },
    );

    test(
      '[SDX-DE-011] non-target style is not modified',
      async () => {
        let doc: Document;
        let before: string;
        {
          doc = makeStylesDoc(
            `<w:style w:type="character" w:styleId="MyStyle">` +
            `<w:name w:val="my style"/>` +
            `<w:rPr><w:vertAlign w:val="superscript"/><w:position w:val="6"/></w:rPr>` +
            `</w:style>`,
          );
          before = serializeXml(doc);
        }

        let result: ReturnType<typeof preventDoubleElevation>;
        result = preventDoubleElevation(doc!);

        expect(result!.doubleElevationsFixed).toBe(0);

        expect(serializeXml(doc!)).toBe(before!);

              },
    );

    test(
      '[SDX-DE-012] handles both FootnoteReference and EndnoteReference',
      async () => {
        let doc: Document;
        {
          doc = makeStylesDoc(
            `<w:style w:type="character" w:styleId="FootnoteReference">` +
            `<w:name w:val="footnote reference"/>` +
            `<w:rPr><w:vertAlign w:val="superscript"/><w:position w:val="6"/></w:rPr>` +
            `</w:style>` +
            `<w:style w:type="character" w:styleId="EndnoteReference">` +
            `<w:name w:val="endnote reference"/>` +
            `<w:rPr><w:vertAlign w:val="superscript"/><w:position w:val="4"/></w:rPr>` +
            `</w:style>`,
          );
        }

        let result: ReturnType<typeof preventDoubleElevation>;
        result = preventDoubleElevation(doc!);

        expect(result!.doubleElevationsFixed).toBe(2);

        expect(rPrHasChild(doc!, 'FootnoteReference', 'position')).toBe(false);

        expect(rPrHasChild(doc!, 'EndnoteReference', 'position')).toBe(false);

              },
    );
  });

  describe('human-readable', () => {
    test('footnote numbers no longer float too high above the text line', async () => {
      let doc: Document;
      {
        doc = makeStylesDoc(
          `<w:style w:type="character" w:styleId="FootnoteReference">` +
          `<w:name w:val="footnote reference"/>` +
          `<w:rPr><w:vertAlign w:val="superscript"/><w:position w:val="6"/></w:rPr>` +
          `</w:style>`,
        );
      }

      let result: ReturnType<typeof preventDoubleElevation>;
      result = preventDoubleElevation(doc!);

      expect(result!.doubleElevationsFixed).toBe(1);
    });
  });
});

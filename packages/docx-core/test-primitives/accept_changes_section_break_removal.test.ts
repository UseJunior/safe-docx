/**
 * Native accept of a tracked paragraph-level section-break removal (#1143).
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
 * @see https://github.com/UseJunior/safe-docx/issues/1143
 */
import { describe, expect, test } from 'vitest';
import { acceptAllChanges } from '@usejunior/docx-compare';
import { acceptChanges, acceptedSectionBreakRemovalContainer } from '../src/primitives/accept_changes.js';
import { acceptAIEdits } from '../src/primitives/accept_ai_edits.js';
import { parseXml, serializeXml } from '../src/primitives/xml.js';

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

const wrapBodyXml = (bodyXml: string): string =>
  `<?xml version="1.0" encoding="UTF-8"?><w:document xmlns:w="${W_NS}"><w:body>${bodyXml}</w:body></w:document>`;

const FINAL_SECTION = '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/></w:sectPr>';

function removedBreak(id: string, author: string, text: string): string {
  return `<w:p><w:pPr><w:sectPr><w:sectPrChange w:id="${id}" w:author="${author}" w:date="2026-01-01T00:00:00Z">`
    + '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440"/></w:sectPr>'
    + `</w:sectPrChange></w:sectPr></w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`;
}

function paragraphSections(doc: Document): Element[] {
  return Array.from(doc.getElementsByTagNameNS(W_NS, 'sectPr'))
    .filter((section) => (section.parentNode as Element | null)?.localName === 'pPr');
}

function bodySections(doc: Document): Element[] {
  return Array.from(doc.getElementsByTagNameNS(W_NS, 'sectPr'))
    .filter((section) => (section.parentNode as Element | null)?.localName === 'body');
}

describe('Traceability: Accept Tracked Section-Break Removals', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  test(
    'native accept removes a tracked paragraph section-break removal',
    async () => {
      let doc!: Document;
      let summary!: ReturnType<typeof acceptChanges>;

      doc = parseXml(wrapBodyXml(removedBreak('1', 'A', 'Alpha') + '<w:p><w:r><w:t>Bravo</w:t></w:r></w:p>' + FINAL_SECTION));
      summary = acceptChanges(doc);
      expect(paragraphSections(doc)).toHaveLength(0);
      expect(serializeXml(doc)).not.toContain('sectPrChange');
      {
        expect(summary.propertyChangesResolved).toBe(1);
        expect(bodySections(doc)).toHaveLength(1);
        expect(serializeXml(bodySections(doc)[0]!)).toBe(
          `<w:sectPr xmlns:w="${W_NS}"><w:pgSz w:w="12240" w:h="15840"/></w:sectPr>`,
        );
        expect(serializeXml(doc)).toContain('<w:t>Alpha</w:t>');
      }
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  test(
    'native accept keeps an added default section break',
    async () => {
      let doc!: Document;

      doc = parseXml(wrapBodyXml(
        '<w:p><w:pPr><w:sectPr><w:sectPrChange w:id="1" w:author="A"><w:sectPr/></w:sectPrChange></w:sectPr></w:pPr>'
        + '<w:r><w:t>Added break</w:t></w:r></w:p>' + FINAL_SECTION,
      ));
      acceptChanges(doc);
      expect(paragraphSections(doc)).toHaveLength(1);
      expect(serializeXml(doc)).not.toContain('sectPrChange');
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  test(
    'native accept preserves live and final section properties',
    async () => {
      let doc!: Document;

      doc = parseXml(wrapBodyXml(
        '<w:p><w:pPr><w:sectPr><w:pgMar w:top="900"/>'
        + '<w:sectPrChange w:id="1" w:author="A"><w:sectPr><w:pgMar w:top="800"/></w:sectPr></w:sectPrChange>'
        + '</w:sectPr></w:pPr><w:r><w:t>Live section</w:t></w:r></w:p>'
        + '<w:sectPr><w:sectPrChange w:id="2" w:author="A"><w:sectPr><w:pgSz w:w="11906" w:h="16838"/></w:sectPr></w:sectPrChange></w:sectPr>',
      ));
      acceptChanges(doc);
      expect(paragraphSections(doc)).toHaveLength(1);
      expect(serializeXml(doc)).toContain('w:pgMar w:top="900"');
      expect(serializeXml(doc)).not.toContain('w:pgMar w:top="800"');
      expect(bodySections(doc)).toHaveLength(1);
      expect(serializeXml(doc)).not.toContain('sectPrChange');
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  test(
    'selective accept leaves foreign section-break history untouched',
    async () => {
      let doc!: Document;
      const foreign = removedBreak('2', 'Foreign', 'Bravo');

      doc = parseXml(wrapBodyXml(removedBreak('1', 'Target', 'Alpha') + foreign + FINAL_SECTION));
      acceptChanges(doc, { filter: (el) => el.getAttributeNS(W_NS, 'author') === 'Target' });
      {
        const remaining = paragraphSections(doc);
        expect(remaining).toHaveLength(1);
        expect(serializeXml(doc)).not.toContain('w:author="Target"');
      }
      {
        const paragraphs = Array.from(doc.getElementsByTagNameNS(W_NS, 'p'));
        expect(serializeXml(paragraphs[1]!).replace(` xmlns:w="${W_NS}"`, '')).toBe(foreign);
      }
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  test(
    'native accept and comparison accept agree on section-break removals',
    async () => {
      let xml!: string;
      let native!: Document;
      let compared!: Document;

      xml = wrapBodyXml(
        removedBreak('1', 'A', 'Removed break')
        + '<w:p><w:pPr><w:sectPr><w:sectPrChange w:id="2" w:author="A"><w:sectPr/></w:sectPrChange></w:sectPr></w:pPr>'
        + '<w:r><w:t>Added break</w:t></w:r></w:p>'
        + FINAL_SECTION,
      );
      native = parseXml(xml);
      acceptChanges(native);
      compared = parseXml(acceptAllChanges(xml));
      {
        const owners = (doc: Document) => paragraphSections(doc)
          .map((section) => section.parentNode?.parentNode?.textContent ?? '');
        expect(owners(native)).toEqual(['Added break']);
        expect(owners(compared)).toEqual(owners(native));
        expect(bodySections(compared)).toHaveLength(bodySections(native).length);
      }
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  test('recognizes the removal shape under any namespace prefix', async () => {
    let doc!: Document;

    {
      doc = parseXml(
        `<x:document xmlns:x="${W_NS}"><x:body>`
        + '<x:p><x:pPr><x:sectPr><x:sectPrChange x:id="1" x:author="A"><x:sectPr><x:pgSz x:w="12240"/></x:sectPr></x:sectPrChange></x:sectPr></x:pPr></x:p>'
        + `<p xmlns="${W_NS}"><pPr><sectPr><sectPrChange xmlns:w="${W_NS}" w:id="2" w:author="A"><sectPr><pgSz/></sectPr></sectPrChange></sectPr></pPr></p>`
        + '<x:sectPr/></x:body></x:document>',
      );
    }
    acceptChanges(doc);
    expect(paragraphSections(doc)).toHaveLength(0);
    expect(bodySections(doc)).toHaveLength(1);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  test('ignores a section snapshot nested in paragraph-property history', async () => {
    let change!: Element;

    {
      const doc = parseXml(wrapBodyXml(
        '<w:p><w:pPr><w:pPrChange w:id="8" w:author="Foreign"><w:pPr><w:sectPr>'
        + '<w:sectPrChange w:id="9" w:author="Target"><w:sectPr><w:pgSz w:w="12240"/></w:sectPr></w:sectPrChange>'
        + '</w:sectPr></w:pPr></w:pPrChange></w:pPr><w:r><w:t>Snapshot</w:t></w:r></w:p>',
      ));
      change = doc.getElementsByTagNameNS(W_NS, 'sectPrChange').item(0)!;
    }
    expect(acceptedSectionBreakRemovalContainer(change)).toBeNull();
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  test('acceptAIEdits removes only the selected revision\'s ghost section break', async () => {
    let doc!: Document;
    const foreign = removedBreak('2', 'Foreign', 'Bravo');

    doc = parseXml(wrapBodyXml(removedBreak('1', 'Target', 'Alpha') + foreign + FINAL_SECTION));
    {
      const { selectedIds, result } = acceptAIEdits(doc, { revisionIds: ['1'] });
      expect(selectedIds).toEqual(['1']);
      expect(result.propertyChangesResolved).toBe(1);
    }
    expect(paragraphSections(doc)).toHaveLength(1);
    {
      const paragraphs = Array.from(doc.getElementsByTagNameNS(W_NS, 'p'));
      expect(serializeXml(paragraphs[1]!).replace(` xmlns:w="${W_NS}"`, '')).toBe(foreign);
    }
  });
});

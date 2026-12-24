import { describe, expect, test } from 'vitest';
import {
  COMPLETE_NUMPAGES_FIELD as COMPLETE_FIELD,
  FRAGMENTED_NUMPAGES_MODIFICATION as MODIFIED_FIELD_FRAGMENTED,
} from '../testing/ooxml-fixtures.js';
import { splitStories, validateFieldStructure } from './pipeline.js';
import { collectStrictFieldStructureIssues } from '@usejunior/docx-core';
import { validateStrictFieldStructure } from '@usejunior/docx-core/testing';

const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';

function buildDoc(bodyXml: string): string {
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:document ${NS}>` +
    `<w:body>${bodyXml}<w:sectPr/></w:body></w:document>`
  );
}

describe('validateFieldStructure', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.16.13
  test(
    'field-free document is valid',
    async () => {
      let xml = '';
      let ok = false;

      {
        xml = buildDoc(`<w:p><w:r><w:t>hello</w:t></w:r></w:p>`);
      }
      ok = validateFieldStructure(xml);
      expect(ok).toBe(true);
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.16.13
  test(
    'complete NUMPAGES field is valid',
    async () => {
      let xml = '';
      let ok = false;

      {
        xml = buildDoc(`<w:p>${COMPLETE_FIELD}</w:p>`);
      }
      ok = validateFieldStructure(xml);
      expect(ok).toBe(true);
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.16.13
  test(
    'orphan w:instrText outside any field is rejected',
    async () => {
      let xml = '';
      let ok = true;

      {
        xml = buildDoc(`<w:p><w:r><w:instrText> PAGE </w:instrText></w:r></w:p>`);
      }
      ok = validateFieldStructure(xml);
      expect(ok).toBe(false);
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.16.13
  test(
    'w:instrText after the separator (in the result section) is rejected',
    async () => {
      let xml = '';
      let ok = true;

      {
        xml = buildDoc(
          `<w:p>` +
            `<w:r><w:fldChar w:fldCharType="begin"/></w:r>` +
            `<w:r><w:fldChar w:fldCharType="separate"/></w:r>` +
            `<w:r><w:instrText> NUMPAGES </w:instrText></w:r>` +
            `<w:r><w:fldChar w:fldCharType="end"/></w:r>` +
            `</w:p>`,
        );
      }
      ok = validateFieldStructure(xml);
      expect(ok).toBe(false);
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.16.13
  test(
    'unbalanced begin/end counts are rejected',
    async () => {
      let xml = '';
      let ok = true;

      {
        xml = buildDoc(
          `<w:p>` +
            `<w:r><w:fldChar w:fldCharType="begin"/></w:r>` +
            `<w:r><w:fldChar w:fldCharType="begin"/></w:r>` +
            `<w:r><w:fldChar w:fldCharType="end"/></w:r>` +
            `</w:p>`,
        );
      }
      ok = validateFieldStructure(xml);
      expect(ok).toBe(false);
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.16.13
  test(
    'ECMA-376 fragmented field modification (unwrapped fldChars + ins/del instrText) is valid',
    async () => {
      let xml = '';
      let ok = false;

      {
          xml = buildDoc(`<w:p>${MODIFIED_FIELD_FRAGMENTED}</w:p>`);
        }
      ok = validateFieldStructure(xml);
      expect(ok).toBe(true);
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.16.13
  test(
    'w:delInstrText outside <w:del> is rejected (ECMA-376 DeletedFieldCode)',
    async () => {
      let xml = '';
      let ok = true;

      {
        xml = buildDoc(
          `<w:p>` +
            `<w:r><w:fldChar w:fldCharType="begin"/></w:r>` +
            `<w:r><w:delInstrText> NUMPAGES </w:delInstrText></w:r>` +
            `<w:r><w:fldChar w:fldCharType="separate"/></w:r>` +
            `<w:r><w:fldChar w:fldCharType="end"/></w:r>` +
            `</w:p>`,
        );
      }
      ok = validateFieldStructure(xml);
      expect(ok).toBe(false);
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.16.13
  test(
    'w:delInstrText inside <w:del> but outside any field body is rejected',
    async () => {
      let xml = '';
      let ok = true;

      {
        xml = buildDoc(
          `<w:p>` +
            `<w:del><w:r><w:delInstrText> NUMPAGES </w:delInstrText></w:r></w:del>` +
            `</w:p>`,
        );
      }
      ok = validateFieldStructure(xml);
      expect(ok).toBe(false);
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.16.13
  test(
    'w:fldChar nested inside <w:del> is accepted (Word and Aspose both emit it)',
    async () => {
      let xml = '';
      let ok = true;

      {
        xml = buildDoc(
          `<w:p>` +
            `<w:del>` +
            `<w:r><w:fldChar w:fldCharType="begin"/></w:r>` +
            `<w:r><w:fldChar w:fldCharType="end"/></w:r>` +
            `</w:del>` +
            `</w:p>`,
        );
      }
      ok = validateFieldStructure(xml);
      expect(ok).toBe(true);
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.16.13
  test(
    'w:fldChar inside <w:ins> is allowed (insertion of a new field is conformant)',
    async () => {
      let xml = '';
      let ok = false;

      {
        xml = buildDoc(`<w:p><w:ins>${COMPLETE_FIELD}</w:ins></w:p>`);
      }
      ok = validateFieldStructure(xml);
      expect(ok).toBe(true);
    },
  );
});

describe('strict ancillary field structure', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.16.18
  test(
    'rejects strict-only marker defects with distinct issue codes',
    async () => {
      const cases = [
        {
          code: 'FIELD_STRAY_SEPARATOR',
          xml: buildDoc(`<w:p><w:r><w:fldChar w:fldCharType="separate"/></w:r></w:p>`),
          leanPinnedPasses: true,
        },
        {
          code: 'FIELD_STRAY_END',
          xml: buildDoc(
            `<w:p>` +
              `<w:r><w:fldChar w:fldCharType="end"/></w:r>` +
              `<w:r><w:fldChar w:fldCharType="begin"/></w:r>` +
              `</w:p>`,
          ),
          leanPinnedPasses: true,
        },
        {
          code: 'FIELD_DUPLICATE_SEPARATOR',
          xml: buildDoc(
            `<w:p>` +
              `<w:r><w:fldChar w:fldCharType="begin"/></w:r>` +
              `<w:r><w:fldChar w:fldCharType="separate"/></w:r>` +
              `<w:r><w:fldChar w:fldCharType="separate"/></w:r>` +
              `<w:r><w:fldChar w:fldCharType="end"/></w:r>` +
              `</w:p>`,
          ),
          leanPinnedPasses: true,
        },
        {
          code: 'FIELD_UNKNOWN_CHAR_TYPE',
          xml: buildDoc(`<w:p><w:r><w:fldChar w:fldCharType="mystery"/></w:r></w:p>`),
          leanPinnedPasses: true,
        },
        {
          code: 'FIELD_UNCLOSED_DEPTH',
          xml: buildDoc(`<w:p><w:r><w:fldChar w:fldCharType="begin"/></w:r></w:p>`),
          leanPinnedPasses: false,
        },
      ];
      let observed: Array<{ code: string; strict: boolean; leanPinned: boolean }> = [];

      observed = cases.map(({ code, xml }) => ({
        code,
        strict: validateStrictFieldStructure(xml),
        leanPinned: validateFieldStructure(xml),
      }));
      {
        for (const [index, item] of observed.entries()) {
          expect(item.strict).toBe(false);
          expect(collectStrictFieldStructureIssues(cases[index]!.xml).map((issue) => issue.code))
            .toContain(item.code);
          expect(item.leanPinned).toBe(cases[index]!.leanPinnedPasses);
        }
      }
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.16.18
  test(
    'accepts begin-end-only and properly stacked nested fields',
    async () => {
      let stories: string[] = [];

      {
        stories = [
          buildDoc(
            `<w:p>` +
              `<w:r><w:fldChar w:fldCharType="begin"/></w:r>` +
              `<w:r><w:fldChar w:fldCharType="end"/></w:r>` +
              `</w:p>`,
          ),
          buildDoc(
            `<w:p>` +
              `<w:r><w:fldChar w:fldCharType="begin"/></w:r>` +
              `<w:r><w:instrText> REF Outer </w:instrText></w:r>` +
              `<w:r><w:fldChar w:fldCharType="begin"/></w:r>` +
              `<w:r><w:instrText> PAGE </w:instrText></w:r>` +
              `<w:r><w:fldChar w:fldCharType="separate"/></w:r>` +
              `<w:r><w:t>1</w:t></w:r>` +
              `<w:r><w:fldChar w:fldCharType="end"/></w:r>` +
              `<w:r><w:fldChar w:fldCharType="separate"/></w:r>` +
              `<w:r><w:t>outer</w:t></w:r>` +
              `<w:r><w:fldChar w:fldCharType="end"/></w:r>` +
              `</w:p>`,
          ),
        ];
      }
      {
        for (const xml of stories) expect(validateStrictFieldStructure(xml)).toBe(true);
      }
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.16.18
  test(
    'keeps the original predicate intentionally unchanged',
    async () => {
      {
        const xml = buildDoc(`<w:p><w:r><w:fldChar w:fldCharType="separate"/></w:r></w:p>`);
        expect(validateFieldStructure(xml)).toBe(true);
        expect(validateStrictFieldStructure(xml)).toBe(false);
      }
    },
  );
});

// =============================================================================
// Per-story validation (issue #212)
//
// ECMA-376 Part 4 (fldChar topic) treats each footnote and endnote entry as
// its own document story. A complex field whose begin/end markers straddle a
// story boundary breaks Word's field state machine even when global counts
// balance — the renderer discards the field characters and emits the runs as
// literal text. These tests exercise the per-story partitioning provided by
// `splitStories` + the array-input form of `validateFieldStructure`.
// =============================================================================

function buildFootnotes(entries: Array<{ id: string; content: string; type?: string }>): string {
  const body = entries
    .map(
      (e) =>
        `<w:footnote w:id="${e.id}"${e.type ? ` w:type="${e.type}"` : ''}>${e.content}</w:footnote>`,
    )
    .join('');
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:footnotes ${NS}>${body}</w:footnotes>`
  );
}

function buildEndnotes(entries: Array<{ id: string; content: string; type?: string }>): string {
  const body = entries
    .map(
      (e) =>
        `<w:endnote w:id="${e.id}"${e.type ? ` w:type="${e.type}"` : ''}>${e.content}</w:endnote>`,
    )
    .join('');
  return (
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:endnotes ${NS}>${body}</w:endnotes>`
  );
}

const DOC_WITH_FOOTNOTE_REF = buildDoc(
  `<w:p><w:r><w:footnoteReference w:id="1"/></w:r></w:p>`,
);

const DOC_WITH_OPEN_FIELD_AND_FOOTNOTE_REF = buildDoc(
  `<w:p>` +
    `<w:r><w:fldChar w:fldCharType="begin"/></w:r>` +
    `<w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r>` +
    `<w:r><w:footnoteReference w:id="1"/></w:r>` +
    `</w:p>`,
);

describe('validateFieldStructure: per-story (issue #212)', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.16.13
  test(
    'balanced field inside a footnote entry is valid',
    async () => {
      let stories: ReturnType<typeof splitStories> = [];
      let ok = false;

      {
        const footnotesXml = buildFootnotes([
          { id: '1', content: `<w:p>${COMPLETE_FIELD}</w:p>` },
        ]);
        stories = splitStories(DOC_WITH_FOOTNOTE_REF, [footnotesXml], [null]);
      }
      ok = validateFieldStructure(stories);
      expect(ok).toBe(true);
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.16.13
  test(
    'field that opens in the main body and "ends" in a footnote is rejected',
    async () => {
      let stories: ReturnType<typeof splitStories> = [];
      let ok = true;
      let globalCountsBalance = false;

      {
          const footnotesXml = buildFootnotes([
            {
              id: '1',
              content:
                `<w:p>` +
                `<w:r><w:fldChar w:fldCharType="separate"/></w:r>` +
                `<w:r><w:t>x</w:t></w:r>` +
                `<w:r><w:fldChar w:fldCharType="end"/></w:r>` +
                `</w:p>`,
            },
          ]);
          stories = splitStories(DOC_WITH_OPEN_FIELD_AND_FOOTNOTE_REF, [footnotesXml], [null]);
          const allXml = stories.map((s) => s.xml).join('');
          const begins = (allXml.match(/w:fldCharType="begin"/g) ?? []).length;
          const ends = (allXml.match(/w:fldCharType="end"/g) ?? []).length;
          globalCountsBalance = begins === ends;
        }
      expect(globalCountsBalance).toBe(true);
      ok = validateFieldStructure(stories);
      expect(ok).toBe(false);
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.16.13
  test(
    'a footnote with an unclosed field is rejected',
    async () => {
      let stories: ReturnType<typeof splitStories> = [];
      let ok = true;

      {
        const footnotesXml = buildFootnotes([
          {
            id: '1',
            content:
              `<w:p>` +
              `<w:r><w:fldChar w:fldCharType="begin"/></w:r>` +
              `<w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r>` +
              `<w:r><w:fldChar w:fldCharType="separate"/></w:r>` +
              `<w:r><w:t>3</w:t></w:r>` +
              `</w:p>`,
          },
        ]);
        stories = splitStories(DOC_WITH_FOOTNOTE_REF, [footnotesXml], [null]);
      }
      ok = validateFieldStructure(stories);
      expect(ok).toBe(false);
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.16.13
  test(
    'separator footnote entries with no field content pass',
    async () => {
      let stories: ReturnType<typeof splitStories> = [];
      let ok = false;

      {
        const footnotesXml = buildFootnotes([
          { id: '-1', type: 'separator', content: `<w:p><w:r><w:separator/></w:r></w:p>` },
          {
            id: '0',
            type: 'continuationSeparator',
            content: `<w:p><w:r><w:continuationSeparator/></w:r></w:p>`,
          },
        ]);
        stories = splitStories(
          buildDoc(`<w:p><w:r><w:t>hi</w:t></w:r></w:p>`),
          [footnotesXml],
          [null],
        );
      }
      ok = validateFieldStructure(stories);
      expect(ok).toBe(true);
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.16.13
  test(
    'a balanced field inside an endnote entry is valid',
    async () => {
      let stories: ReturnType<typeof splitStories> = [];
      let ok = false;

      {
        const endnotesXml = buildEndnotes([
          { id: '1', content: `<w:p>${COMPLETE_FIELD}</w:p>` },
        ]);
        stories = splitStories(
          buildDoc(`<w:p><w:r><w:endnoteReference w:id="1"/></w:r></w:p>`),
          [null],
          [endnotesXml],
        );
      }
      ok = validateFieldStructure(stories);
      expect(ok).toBe(true);
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.16.13
  test(
    'missing footnote/endnote sidecars yield a single document story',
    async () => {
      let stories: ReturnType<typeof splitStories> = [];

      {
        stories = splitStories(buildDoc(`<w:p><w:r><w:t>hi</w:t></w:r></w:p>`), [null], [null]);
      }
      expect(stories).toHaveLength(1);
      expect(stories[0]?.label).toBe('document');
      expect(validateFieldStructure(stories)).toBe(true);
    },
  );
});


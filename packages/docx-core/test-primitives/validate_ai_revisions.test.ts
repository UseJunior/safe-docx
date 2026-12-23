import { describe, expect, test } from 'vitest';
import {
  DocxDocument,
  DocxZip,
  createRevisionContext,
  parseXml,
  replaceParagraphTextRange,
} from '../src/index.js';
import { validateAiRevisions } from '../src/primitives/validate_ai_revisions.js';
import { createZipBuffer } from '../src/primitives/zip.js';
import { buildRPrChangeElement } from '../src/revisions/emit.js';
import { buildDocxFromBodyXml } from '../src/testing/ooxml-fixtures.js';
import { revisionEvidence, revisionEvidenceCases } from '../src/testing/revision-evidence.js';

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const AI = 'SafeDocX AI';


function doc(bodyXml: string): Document {
  return parseXml(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:document xmlns:w="${W_NS}"><w:body>${bodyXml}</w:body></w:document>`,
  );
}

async function validateBody(bodyXml: string, touched?: Parameters<typeof validateAiRevisions>[0]['touched']) {
  return validateAiRevisions({
    aiAuthor: AI,
    stories: [{ part: 'word/document.xml', doc: doc(bodyXml) }],
    touched,
  });
}

function minimalPackageFiles(extra: Record<string, string>) {
  return {
    '[Content_Types].xml':
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
      `<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>` +
      `<Default Extension="xml" ContentType="application/xml"/>` +
      `<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>` +
      `</Types>`,
    '_rels/.rels':
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>` +
      `</Relationships>`,
    'word/document.xml':
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<w:document xmlns:w="${W_NS}"><w:body><w:p><w:r><w:t>Body</w:t></w:r></w:p></w:body></w:document>`,
    ...extra,
  };
}

describe('validateAiRevisions', () => {
  test('Scenario: valid AI revision markup passes', async () => {
    const ctx = createRevisionContext({ author: AI, date: '2026-01-01T00:00:00Z' });
    const d = doc('<w:p><w:r><w:t>Hello world</w:t></w:r></w:p>');
    const p = d.getElementsByTagNameNS(W_NS, 'p').item(0) as Element;
    replaceParagraphTextRange(p, 6, 11, 'there', ctx);
    const rPr = parseXml(`<w:rPr xmlns:w="${W_NS}"><w:b/></w:rPr>`).documentElement;
    const rPrChange = buildRPrChangeElement(rPr, ctx);
    (p.firstChild as Element).appendChild(rPrChange);

    const result = await validateAiRevisions({ aiAuthor: AI, stories: [{ part: 'word/document.xml', doc: d }] });

    expect(result.errors).toEqual([]);
  });

  test('Scenario: malformed AI revision metadata fails', async () => {
    const result = await validateBody(`<w:p><w:ins w:id="x" w:date="not-a-date"><w:r><w:t>Bad</w:t></w:r></w:ins></w:p>`, { revisionIds: ['x'] });

    expect(result.errors.map((e) => e.code)).toEqual(
      expect.arrayContaining(['REVISION_METADATA_MISSING', 'REVISION_ID_INVALID', 'REVISION_DATE_INVALID']),
    );
  });

  test('Scenario: malformed foreign revision metadata warns', async () => {
    const result = await validateBody(`<w:p><w:del w:id="abc" w:author="Human" w:date="bad"><w:r><w:delText>Old</w:delText></w:r></w:del></w:p>`);

    expect(result.errors).toHaveLength(0);
    expect(result.warnings.map((w) => w.code)).toEqual(
      expect.arrayContaining(['REVISION_ID_INVALID', 'REVISION_DATE_INVALID']),
    );
  });

  test('Scenario: AI revision IDs are unique across story parts', async () => {
    const result = await validateAiRevisions({
        aiAuthor: AI,
        stories: [
          { part: 'word/document.xml', doc: doc(`<w:p><w:ins w:id="7" w:author="${AI}" w:date="2026-01-01T00:00:00Z"><w:r><w:t>A</w:t></w:r></w:ins></w:p>`) },
          { part: 'word/comments.xml', doc: doc(`<w:p><w:ins w:id="7" w:author="${AI}" w:date="2026-01-01T00:00:00Z"><w:r><w:t>B</w:t></w:r></w:ins></w:p>`) },
        ],
      });

    expect(result.errors.some((e) => e.code === 'AI_REVISION_ID_DUPLICATE')).toBe(true);
  });

  test('Scenario: paired range markers are balanced', async () => {
    const result = await validateBody('<w:p><w:commentRangeStart w:id="3"/><w:r><w:t>Span</w:t></w:r></w:p>', { rangeIds: ['3'] });

    expect(result.errors.some((e) => e.code === 'RANGE_PAIR_UNBALANCED')).toBe(true);
  });

  test('Scenario: field structure remains valid', async () => {
    const result = await validateBody(
        `<w:p>` +
        `<w:r><w:fldChar w:fldCharType="begin"/></w:r>` +
        `<w:del w:id="9" w:author="${AI}" w:date="2026-01-01T00:00:00Z"><w:r><w:t> PAGE </w:t></w:r></w:del>` +
        `<w:r><w:fldChar w:fldCharType="end"/></w:r>` +
        `</w:p>`,
      );

    expect(result.errors.map((e) => e.code)).toContain('TEXT_INSIDE_DELETION');
  });

  test('Scenario: tracked-change placement rules are enforced', async () => {
    const result = await validateBody(`<w:p><w:cellIns w:id="10" w:author="${AI}" w:date="2026-01-01T00:00:00Z"/></w:p>`);

    expect(result.errors.some((e) => e.code === 'REVISION_PLACEMENT_INVALID')).toBe(true);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5
  test(
      '[ADV-NUMBERING-PLACEMENT-01] accepts numberingChange only under schema-valid Word parents',
      async () => {
        const metadata = `w:id="17" w:author="${AI}" w:date="2026-01-01T00:00:00Z"`;
        const valid = await validateBody(
            `<w:p><w:pPr><w:numPr><w:numberingChange ${metadata}/></w:numPr></w:pPr>` +
            `<w:r><w:fldChar w:fldCharType="begin"><w:numberingChange w:id="18" w:author="${AI}" w:date="2026-01-01T00:00:00Z"/></w:fldChar></w:r></w:p>`,
          );
        const invalid = await validateBody(
          `<w:p><w:pPr><w:numberingChange ${metadata}/></w:pPr>` +
          `<x:numPr xmlns:x="urn:not-word"><w:numberingChange w:id="18" w:author="${AI}" w:date="2026-01-01T00:00:00Z"/></x:numPr></w:p>`,
        );

        expect(valid.errors.filter((error) => error.code === 'REVISION_PLACEMENT_INVALID')).toEqual([]);
        expect(invalid.errors.filter((error) => error.code === 'REVISION_PLACEMENT_INVALID')).toHaveLength(2);
        const withoutNumberingChange = doc('<w:p><w:pPr><w:numPr/></w:pPr></w:p>');
        const removed = await validateAiRevisions({
          aiAuthor: AI,
          stories: [{ part: 'word/document.xml', doc: withoutNumberingChange }],
        });
        expect(withoutNumberingChange.getElementsByTagNameNS(W_NS, 'numberingChange')).toHaveLength(0);
        expect(removed.errors.filter((error) => error.code === 'REVISION_PLACEMENT_INVALID')).toEqual([]);
        await revisionEvidence('ADV-NUMBERING-PLACEMENT-01', revisionEvidenceCases({
          elements: ['numberingChange'], operations: ['validate'], story: 'main',
          buildFixture: () => ({ kind: 'valid' as 'valid' | 'removed' | 'corrupt' }),
          run: async (fixture) => {
            const target = fixture.kind === 'valid'
              ? doc(`<w:p><w:pPr><w:numPr><w:numberingChange ${metadata}/></w:numPr></w:pPr></w:p>`)
              : fixture.kind === 'removed'
                ? doc('<w:p><w:pPr><w:numPr/></w:pPr></w:p>')
                : doc(`<w:p><w:pPr><w:numberingChange ${metadata}/></w:pPr></w:p>`);
            return {
              target,
              validation: await validateAiRevisions({
                aiAuthor: AI,
                stories: [{ part: 'word/document.xml', doc: target }],
              }),
            };
          },
          observe: (run, element) => run.target.getElementsByTagNameNS(W_NS, element).length === 1 &&
            run.validation.errors.every((error) => error.code !== 'REVISION_PLACEMENT_INVALID'),
          mutations: () => [
            { name: 'remove-target', apply: (fixture, context) => ({ fixture: { ...fixture, kind: 'removed' as const }, context }) },
            { name: 'corrupt-target', apply: (fixture, context) => ({ fixture: { ...fixture, kind: 'corrupt' as const }, context }) },
          ],
        }));
      },
    );

  test('Scenario: relationship targets resolve to package parts', async () => {
    const buffer = await createZipBuffer(minimalPackageFiles({
      'word/_rels/document.xml.rels':
        `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
        `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="missing-comments.xml"/>` +
        `</Relationships>`,
    }));
    const zip = await DocxZip.load(buffer);

    const result = await validateAiRevisions({
        aiAuthor: AI,
        stories: [{ part: 'word/document.xml', doc: doc('<w:p/>') }],
        packageZip: zip,
        touched: { relationshipParts: ['word/_rels/document.xml.rels'] },
      });

    expect(result.errors.some((e) => e.code === 'RELATIONSHIP_TARGET_MISSING')).toBe(true);
  });

  test('Scenario: external relationship targets are exempt', async () => {
    const buffer = await createZipBuffer(minimalPackageFiles({
      'word/_rels/document.xml.rels':
        `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
        `<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://example.test" TargetMode="External"/>` +
        `</Relationships>`,
    }));
    const zip = await DocxZip.load(buffer);

    const result = await validateAiRevisions({
        aiAuthor: AI,
        stories: [{ part: 'word/document.xml', doc: doc('<w:p/>') }],
        packageZip: zip,
        touched: { relationshipParts: ['word/_rels/document.xml.rels'] },
      });

    expect(result.errors).toEqual([]);
  });

  test('Scenario: created side parts are registered', async () => {
    const buffer = await createZipBuffer(minimalPackageFiles({
      'word/comments.xml': `<w:comments xmlns:w="${W_NS}"/>`,
    }));
    const docx = await DocxDocument.load(buffer);

    const result = await docx.validateAiRevisions(AI, { sideParts: ['word/comments.xml'] });

    expect(result.errors.some((e) => e.code === 'SIDE_PART_CONTENT_TYPE_MISSING')).toBe(true);
  });

  test('w:date must be xsd:dateTime, not merely JS-parseable', async () => {
    const result = await validateBody(
      `<w:p><w:ins w:id="30" w:author="${AI}" w:date="04 Dec 1995 00:12:00 GMT"><w:r><w:t>X</w:t></w:r></w:ins>` +
      `<w:ins w:id="31" w:author="${AI}" w:date="2026"><w:r><w:t>Y</w:t></w:r></w:ins></w:p>`,
    );
    expect(result.errors.filter((e) => e.code === 'REVISION_DATE_INVALID')).toHaveLength(2);
  });

  test('AI-touched range markers require integer w:id', async () => {
    const result = await validateBody(
      `<w:p><w:commentRangeStart w:id="abc"/><w:r><w:t>Span</w:t></w:r><w:commentRangeEnd w:id="abc"/></w:p>`,
      { rangeIds: ['abc'] },
    );
    expect(result.errors.some((e) => e.code === 'RANGE_MARKER_ID_INVALID')).toBe(true);
  });

  test('range-end milestones require only w:id, not author/date', async () => {
    const result = await validateBody(
      `<w:p>` +
      `<w:moveFromRangeStart w:id="21" w:author="${AI}" w:date="2026-01-01T00:00:00Z" w:name="move1"/>` +
      `<w:moveFrom w:id="22" w:author="${AI}" w:date="2026-01-01T00:00:00Z"><w:r><w:delText>Moved</w:delText></w:r></w:moveFrom>` +
      `<w:moveFromRangeEnd w:id="21"/>` +
      `</w:p>`,
      { revisionIds: ['21', '22'] },
    );
    expect(result.errors).toEqual([]);
    expect(result.warnings.filter((w) => w.element === 'w:moveFromRangeEnd')).toEqual([]);
  });

  test('DocxDocument.validateAiRevisions walks supported side-story parts', async () => {
    const buffer = await buildDocxFromBodyXml(
      `<w:p><w:ins w:id="1" w:author="${AI}" w:date="2026-01-01T00:00:00Z"><w:r><w:t>Main</w:t></w:r></w:ins></w:p>`,
    );
    const docx = await DocxDocument.load(buffer);
    const result = await docx.validateAiRevisions(AI);
    expect(result.errors).toEqual([]);
  });
});

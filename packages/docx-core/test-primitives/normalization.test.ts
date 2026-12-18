import { describe, expect, test } from 'vitest';
import { parseXml } from '../src/primitives/xml.js';
import { OOXML, W } from '../src/primitives/namespaces.js';
import { mergeRuns } from '../src/primitives/merge_runs.js';
import { simplifyRedlines } from '../src/primitives/simplify_redlines.js';

const W_NS = OOXML.W_NS;

function makeDoc(bodyXml: string): Document {
  const xml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:document xmlns:w="${W_NS}">` +
    `<w:body>${bodyXml}</w:body>` +
    `</w:document>`;
  return parseXml(xml);
}

function countRuns(doc: Document): number {
  return doc.getElementsByTagNameNS(W_NS, W.r).length;
}

function bodyText(doc: Document): string {
  const texts: string[] = [];
  const ts = doc.getElementsByTagNameNS(W_NS, W.t);
  for (let i = 0; i < ts.length; i++) {
    texts.push(ts.item(i)!.textContent ?? '');
  }
  return texts.join('');
}

function countWrappers(doc: Document, localName: string): number {
  return doc.getElementsByTagNameNS(W_NS, localName).length;
}

describe('Traceability: Auto-Normalization on Open — Run Merging', () => {
  test('Scenario: merge adjacent runs with equivalent formatting', async () => {
    let doc: Document;
    let result: ReturnType<typeof mergeRuns>;

    doc = makeDoc(
      '<w:p>' +
      '<w:r><w:rPr><w:b/></w:rPr><w:t>Hello </w:t></w:r>' +
      '<w:r><w:rPr><w:b/></w:rPr><w:t>World</w:t></w:r>' +
      '</w:p>',
    );

    result = mergeRuns(doc);

    expect(result.runsMerged).toBeGreaterThanOrEqual(1);
    expect(countRuns(doc)).toBe(1);

    {
      expect(bodyText(doc)).toBe('Hello World');
      const rPr = doc.getElementsByTagNameNS(W_NS, W.rPr).item(0);
      expect(rPr).toBeTruthy();
      expect(rPr!.getElementsByTagNameNS(W_NS, W.b).length).toBe(1);
    }
  });

  test('Scenario: never merge across field boundaries', async () => {
    let doc: Document;
    let result: ReturnType<typeof mergeRuns>;

    doc = makeDoc(
      '<w:p>' +
      '<w:r><w:t>Before</w:t></w:r>' +
      '<w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
      '<w:r><w:instrText> MERGEFIELD Name </w:instrText></w:r>' +
      '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
      '<w:r><w:t>Value</w:t></w:r>' +
      '<w:r><w:fldChar w:fldCharType="end"/></w:r>' +
      '<w:r><w:t>After</w:t></w:r>' +
      '</w:p>',
    );

    result = mergeRuns(doc);

    expect(result.runsMerged).toBe(0);

    expect(countRuns(doc)).toBe(7);
    expect(bodyText(doc)).toContain('Before');
    expect(bodyText(doc)).toContain('After');
  });

  test('Scenario: never merge across comment range boundaries', async () => {
    let doc: Document;
    let result: ReturnType<typeof mergeRuns>;

    doc = makeDoc(
      '<w:p>' +
      '<w:r><w:t>Before</w:t></w:r>' +
      '<w:commentRangeStart w:id="0"/>' +
      '<w:r><w:t>After</w:t></w:r>' +
      '<w:commentRangeEnd w:id="0"/>' +
      '</w:p>',
    );

    result = mergeRuns(doc);

    expect(result.runsMerged).toBe(0);
    expect(countRuns(doc)).toBe(2);
  });

  test('Scenario: never merge across bookmark boundaries', async () => {
    let doc: Document;
    let result: ReturnType<typeof mergeRuns>;

    doc = makeDoc(
      '<w:p>' +
      '<w:r><w:t>Before</w:t></w:r>' +
      '<w:bookmarkStart w:id="0" w:name="bm1"/>' +
      '<w:r><w:t>After</w:t></w:r>' +
      '<w:bookmarkEnd w:id="0"/>' +
      '</w:p>',
    );

    result = mergeRuns(doc);

    expect(result.runsMerged).toBe(0);
    expect(countRuns(doc)).toBe(2);
  });

  test('Scenario: never merge across tracked-change wrapper boundaries', async () => {
    let doc: Document;
    let result: ReturnType<typeof mergeRuns>;

    doc = makeDoc(
      '<w:p>' +
      '<w:ins w:id="1" w:author="A" w:date="2025-01-01T00:00:00Z">' +
      '<w:r><w:t>Inserted1</w:t></w:r>' +
      '</w:ins>' +
      '<w:del w:id="2" w:author="A" w:date="2025-01-01T00:00:00Z">' +
      '<w:r><w:t>Deleted1</w:t></w:r>' +
      '</w:del>' +
      '</w:p>',
    );

    result = mergeRuns(doc);

    expect(result.runsMerged).toBe(0);
  });
});

describe('Traceability: Auto-Normalization on Open — Redline Simplification', () => {
  test('Scenario: merge adjacent same-author same-type tracked-change wrappers', async () => {
    let doc: Document;
    let result: ReturnType<typeof simplifyRedlines>;

    doc = makeDoc(
      '<w:p>' +
      '<w:ins w:id="1" w:author="Alice" w:date="2025-01-01T00:00:00Z">' +
      '<w:r><w:t>Hello </w:t></w:r>' +
      '</w:ins>' +
      '<w:ins w:id="2" w:author="Alice" w:date="2025-01-01T00:00:00Z">' +
      '<w:r><w:t>World</w:t></w:r>' +
      '</w:ins>' +
      '</w:p>',
    );

    result = simplifyRedlines(doc);

    expect(result.wrappersConsolidated).toBeGreaterThanOrEqual(1);
    expect(countWrappers(doc, 'ins')).toBe(1);

    expect(bodyText(doc)).toBe('Hello World');
  });

  test('Scenario: never merge wrappers from different authors', async () => {
    let doc: Document;
    let result: ReturnType<typeof simplifyRedlines>;

    doc = makeDoc(
      '<w:p>' +
      '<w:ins w:id="1" w:author="Alice" w:date="2025-01-01T00:00:00Z">' +
      '<w:r><w:t>Alice text</w:t></w:r>' +
      '</w:ins>' +
      '<w:ins w:id="2" w:author="Bob" w:date="2025-01-01T00:00:00Z">' +
      '<w:r><w:t>Bob text</w:t></w:r>' +
      '</w:ins>' +
      '</w:p>',
    );

    result = simplifyRedlines(doc);

    expect(result.wrappersConsolidated).toBe(0);
    expect(countWrappers(doc, 'ins')).toBe(2);

    {
      const wrappers = doc.getElementsByTagNameNS(W_NS, 'ins');
      const authors = new Set<string>();
      for (let i = 0; i < wrappers.length; i++) {
        authors.add(wrappers.item(i)!.getAttribute('w:author') ?? '');
      }
      expect(authors).toEqual(new Set(['Alice', 'Bob']));
    }
  });

  test('Scenario: never merge across different change types', async () => {
    let doc: Document;
    let result: ReturnType<typeof simplifyRedlines>;

    doc = makeDoc(
      '<w:p>' +
      '<w:ins w:id="1" w:author="Alice" w:date="2025-01-01T00:00:00Z">' +
      '<w:r><w:t>New</w:t></w:r>' +
      '</w:ins>' +
      '<w:del w:id="2" w:author="Alice" w:date="2025-01-01T00:00:00Z">' +
      '<w:r><w:t>Old</w:t></w:r>' +
      '</w:del>' +
      '</w:p>',
    );

    result = simplifyRedlines(doc);

    expect(result.wrappersConsolidated).toBe(0);
    expect(countWrappers(doc, 'ins')).toBe(1);
    expect(countWrappers(doc, 'del')).toBe(1);
  });
});

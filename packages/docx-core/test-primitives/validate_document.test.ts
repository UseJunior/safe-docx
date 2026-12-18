import { describe, expect, test } from 'vitest';
import { parseXml } from '../src/primitives/xml.js';
import { OOXML } from '../src/primitives/namespaces.js';
import { validateDocument } from '../src/primitives/validate_document.js';

const W_NS = OOXML.W_NS;

function makeDoc(bodyXml: string): Document {
  const xml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:document xmlns:w="${W_NS}">` +
    `<w:body>${bodyXml}</w:body>` +
    `</w:document>`;
  return parseXml(xml);
}


describe('validate_document', () => {
  describe('clean documents', () => {
    test('returns no warnings for a well-formed document', async () => {
      let doc: Document;
      let result: ReturnType<typeof validateDocument>;
      doc = makeDoc(
        '<w:p>' +
        '<w:bookmarkStart w:id="0" w:name="bm1"/>' +
        '<w:r><w:t>Hello</w:t></w:r>' +
        '<w:bookmarkEnd w:id="0"/>' +
        '</w:p>',
      );
      result = validateDocument(doc);
      expect(result.isValid).toBe(true);
      expect(result.warnings).toHaveLength(0);
    });

    test('returns no warnings for empty body', async () => {
      let doc: Document;
      let result: ReturnType<typeof validateDocument>;
      doc = makeDoc('');
      result = validateDocument(doc);
      expect(result.isValid).toBe(true);
    });

    test('returns valid for document with no body', async () => {
      let doc: Document;
      let result: ReturnType<typeof validateDocument>;
      {
        const xml =
          `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
          `<w:document xmlns:w="${W_NS}"/>`;
        doc = parseXml(xml);
      }
      result = validateDocument(doc);
      expect(result.isValid).toBe(true);
    });
  });

  describe('orphaned bookmarks', () => {
    test('detects bookmarkStart without matching bookmarkEnd', async () => {
      let doc: Document;
      let result: ReturnType<typeof validateDocument>;
      doc = makeDoc(
        '<w:p>' +
        '<w:bookmarkStart w:id="0" w:name="orphan_start"/>' +
        '<w:r><w:t>Text</w:t></w:r>' +
        '</w:p>',
      );
      result = validateDocument(doc);
      expect(result.isValid).toBe(false);
      expect(result.warnings).toHaveLength(1);
      expect(result.warnings[0].code).toBe('ORPHANED_BOOKMARK_START');
      expect(result.warnings[0].message).toContain('orphan_start');
    });

    test('detects bookmarkEnd without matching bookmarkStart', async () => {
      let doc: Document;
      let result: ReturnType<typeof validateDocument>;
      doc = makeDoc(
        '<w:p>' +
        '<w:r><w:t>Text</w:t></w:r>' +
        '<w:bookmarkEnd w:id="99"/>' +
        '</w:p>',
      );
      result = validateDocument(doc);
      expect(result.isValid).toBe(false);
      expect(result.warnings).toHaveLength(1);
      expect(result.warnings[0].code).toBe('ORPHANED_BOOKMARK_END');
    });

    test('does not flag matched bookmark pairs', async () => {
      let doc: Document;
      let result: ReturnType<typeof validateDocument>;
      doc = makeDoc(
        '<w:p>' +
        '<w:bookmarkStart w:id="1" w:name="a"/>' +
        '<w:bookmarkStart w:id="2" w:name="b"/>' +
        '<w:r><w:t>Text</w:t></w:r>' +
        '<w:bookmarkEnd w:id="1"/>' +
        '<w:bookmarkEnd w:id="2"/>' +
        '</w:p>',
      );
      result = validateDocument(doc);
      expect(result.isValid).toBe(true);
    });
  });

  describe('malformed tracked-change wrappers', () => {
    test('detects w:ins missing w:author attribute', async () => {
      let doc: Document;
      let result: ReturnType<typeof validateDocument>;
      doc = makeDoc(
        '<w:p>' +
        '<w:ins w:id="1" w:date="2025-01-01T00:00:00Z">' +
        '<w:r><w:t>Inserted</w:t></w:r>' +
        '</w:ins>' +
        '</w:p>',
      );
      result = validateDocument(doc);
      {
        expect(result.isValid).toBe(false);
        const malformed = result.warnings.filter(w => w.code === 'MALFORMED_TRACKED_CHANGE');
        expect(malformed.length).toBeGreaterThanOrEqual(1);
        expect(malformed[0].message).toContain('w:author');
      }
    });

    test('detects w:del missing w:date attribute', async () => {
      let doc: Document;
      let result: ReturnType<typeof validateDocument>;
      doc = makeDoc(
        '<w:p>' +
        '<w:del w:id="1" w:author="A">' +
        '<w:r><w:t>Deleted</w:t></w:r>' +
        '</w:del>' +
        '</w:p>',
      );
      result = validateDocument(doc);
      {
        expect(result.isValid).toBe(false);
        const malformed = result.warnings.filter(w => w.code === 'MALFORMED_TRACKED_CHANGE');
        expect(malformed.length).toBeGreaterThanOrEqual(1);
        expect(malformed[0].message).toContain('w:date');
      }
    });

    test('detects empty tracked-change wrapper', async () => {
      let doc: Document;
      let result: ReturnType<typeof validateDocument>;
      doc = makeDoc(
        '<w:p>' +
        '<w:ins w:id="1" w:author="A" w:date="2025-01-01T00:00:00Z"/>' +
        '</w:p>',
      );
      result = validateDocument(doc);
      {
        expect(result.isValid).toBe(false);
        const empty = result.warnings.filter(w => w.code === 'EMPTY_TRACKED_CHANGE');
        expect(empty).toHaveLength(1);
      }
    });

    test('does not flag well-formed tracked-change wrappers', async () => {
      let doc: Document;
      let result: ReturnType<typeof validateDocument>;
      doc = makeDoc(
        '<w:p>' +
        '<w:ins w:id="1" w:author="Alice" w:date="2025-01-01T00:00:00Z">' +
        '<w:r><w:t>Good</w:t></w:r>' +
        '</w:ins>' +
        '</w:p>',
      );
      result = validateDocument(doc);
      {
        const tcWarnings = result.warnings.filter(
          w => w.code === 'MALFORMED_TRACKED_CHANGE' || w.code === 'EMPTY_TRACKED_CHANGE',
        );
        expect(tcWarnings).toHaveLength(0);
      }
    });

    test('accepts well-formed moveFrom/moveTo wrappers', async () => {
      let doc: Document;
      let result: ReturnType<typeof validateDocument>;
      doc = makeDoc(
        '<w:p>' +
        '<w:moveFrom w:id="10" w:author="Alice" w:date="2025-01-01T00:00:00Z">' +
        '<w:r><w:t>Old</w:t></w:r>' +
        '</w:moveFrom>' +
        '<w:moveTo w:id="11" w:author="Alice" w:date="2025-01-01T00:00:00Z">' +
        '<w:r><w:t>New</w:t></w:r>' +
        '</w:moveTo>' +
        '</w:p>',
      );
      result = validateDocument(doc);
      {
        const tcWarnings = result.warnings.filter(
          w => w.code === 'MALFORMED_TRACKED_CHANGE' || w.code === 'EMPTY_TRACKED_CHANGE',
        );
        expect(tcWarnings).toHaveLength(0);
      }
    });
  });

  describe('field marker balance', () => {
    test('detects unmatched fldChar begin', async () => {
      let doc: Document;
      let result: ReturnType<typeof validateDocument>;
      doc = makeDoc(
        '<w:p>' +
        '<w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
        '<w:r><w:instrText> PAGE </w:instrText></w:r>' +
        '</w:p>',
      );
      result = validateDocument(doc);
      {
        expect(result.isValid).toBe(false);
        const field = result.warnings.filter(w => w.code === 'UNMATCHED_FIELD_BEGIN');
        expect(field).toHaveLength(1);
      }
    });

    test('detects unmatched fldChar end', async () => {
      let doc: Document;
      let result: ReturnType<typeof validateDocument>;
      doc = makeDoc(
        '<w:p>' +
        '<w:r><w:fldChar w:fldCharType="end"/></w:r>' +
        '</w:p>',
      );
      result = validateDocument(doc);
      {
        expect(result.isValid).toBe(false);
        const field = result.warnings.filter(w => w.code === 'UNMATCHED_FIELD_END');
        expect(field).toHaveLength(1);
      }
    });

    test('does not flag balanced field markers', async () => {
      let doc: Document;
      let result: ReturnType<typeof validateDocument>;
      doc = makeDoc(
        '<w:p>' +
        '<w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
        '<w:r><w:instrText> PAGE </w:instrText></w:r>' +
        '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
        '<w:r><w:t>1</w:t></w:r>' +
        '<w:r><w:fldChar w:fldCharType="end"/></w:r>' +
        '</w:p>',
      );
      result = validateDocument(doc);
      {
        const fieldWarnings = result.warnings.filter(
          w => w.code === 'UNMATCHED_FIELD_BEGIN' || w.code === 'UNMATCHED_FIELD_END',
        );
        expect(fieldWarnings).toHaveLength(0);
      }
    });
  });
});

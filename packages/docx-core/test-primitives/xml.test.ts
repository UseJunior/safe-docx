import { describe, expect, test } from 'vitest';
import { DOMImplementation, XMLSerializer } from '@xmldom/xmldom';

import { parseXml, serializeXml, textContent } from '../src/primitives/xml.js';



describe('parseXml', () => {
  test('parses valid XML and returns a Document', async () => {
    let doc!: Document;
    doc = parseXml('<root><child>hello</child></root>');
    expect(doc).toBeDefined();
    expect(doc.documentElement).toBeDefined();
    expect(doc.documentElement.tagName).toBe('root');
  });

  test('preserves element structure', async () => {
    let doc!: Document;
    doc = parseXml('<root><a><b>text</b></a></root>');
    {
      const b = doc.getElementsByTagName('b').item(0);
      expect(b).not.toBeNull();
      expect(b!.textContent).toBe('text');
    }
  });

  test('handles namespaced XML', async () => {
    let doc!: Document;
    let xml!: string;
    xml =
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body/></w:document>';
    doc = parseXml(xml);
    {
      const body = doc.getElementsByTagNameNS(
        'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
        'body',
      );
      expect(body.length).toBe(1);
    }
  });

  test('handles attributes', async () => {
    let doc!: Document;
    doc = parseXml('<root attr="value"/>');
    expect(doc.documentElement.getAttribute('attr')).toBe('value');
  });

  test('handles empty elements', async () => {
    let doc!: Document;
    doc = parseXml('<root/>');
    expect(doc.documentElement.tagName).toBe('root');
    expect(doc.documentElement.childNodes.length).toBe(0);
  });
});

describe('serializeXml', () => {
  test('rejects an injected entity-reference name in well-formed mode', () => {
    const doc = new DOMImplementation().createDocument(null, 'root', null);

    expect(() => doc.createEntityReference('safe; <injected/> &x')).toThrow();

    const reference = doc.createEntityReference('safe');
    (reference as unknown as { nodeName: string }).nodeName = 'safe; <injected/> &x';

    expect(() =>
      new XMLSerializer().serializeToString(reference, { requireWellFormed: true }),
    ).toThrowError(/not a valid XML Name/);
  });

  test('round-trips simple XML back to string', async () => {
    let doc!: Document;
    let serialized!: string;
    doc = parseXml('<root><child>hello</child></root>');
    serialized = serializeXml(doc);
    expect(serialized).toContain('<root>');
    expect(serialized).toContain('<child>hello</child>');
    expect(serialized).toContain('</root>');
  });

  test('round-trips namespaced XML', async () => {
    let doc!: Document;
    let serialized!: string;
    {
      const xml =
        '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body/></w:document>';
      doc = parseXml(xml);
    }
    serialized = serializeXml(doc);
    expect(serialized).toContain('w:document');
    expect(serialized).toContain('w:body');
  });

  test('preserves attributes through round-trip', async () => {
    let doc!: Document;
    let serialized!: string;
    doc = parseXml('<root id="123" name="test"/>');
    serialized = serializeXml(doc);
    expect(serialized).toContain('id="123"');
    expect(serialized).toContain('name="test"');
  });

  test('preserves text content through round-trip', async () => {
    let doc!: Document;
    let serialized!: string;
    doc = parseXml('<root>Some text content</root>');
    serialized = serializeXml(doc);
    expect(serialized).toContain('Some text content');
  });
});

describe('textContent', () => {
  test('returns text content of a node', async () => {
    let node!: Element;
    {
      const doc = parseXml('<root>hello world</root>');
      node = doc.documentElement;
    }
    expect(textContent(node)).toBe('hello world');
  });

  test('returns concatenated text of nested elements', async () => {
    let node!: Element;
    {
      const doc = parseXml('<root><a>hello</a> <b>world</b></root>');
      node = doc.documentElement;
    }
    expect(textContent(node)).toBe('hello world');
  });

  test('returns empty string for null', async () => {
    expect(textContent(null)).toBe('');
  });

  test('returns empty string for undefined', async () => {
    expect(textContent(undefined)).toBe('');
  });

  test('returns empty string for element with no text', async () => {
    let child!: Element | null;
    {
      const doc = parseXml('<root><child/></root>');
      child = doc.getElementsByTagName('child').item(0);
    }
    expect(textContent(child)).toBe('');
  });
});

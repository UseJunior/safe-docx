import { describe, expect, test } from 'vitest';
import { getFirstChild } from './xml-helpers.js';
import { parseXml } from './xml.js';

const NS = 'urn:safe-docx:child-lookup';

describe('direct XML child lookup', () => {
  test('direct-child identity and namespace take precedence over matching descendants', async () => {
    let document!: Document;
    let direct!: Element | null;
    let nested!: Element | null;
    {
      document = parseXml(`<root xmlns="${NS}" xmlns:other="urn:other"> text <!-- ignored --> <other:target/><container><target id="nested"/><nested-only/></container><target id="direct"/></root>`);
    }
    direct = getFirstChild(document.documentElement!, NS, 'target');
    nested = getFirstChild(document.documentElement!, NS, 'nested-only');
    expect(direct?.getAttribute('id')).toBe('direct');
    expect(nested).toBeNull();
    expect(getFirstChild(document.documentElement!, 'urn:other', 'target')?.namespaceURI).toBe('urn:other');
    expect(getFirstChild(document.documentElement!, 'urn:missing', 'target')).toBeNull();
  });

  test('Document queries inspect root children and tolerate a Document with no root', async () => {
    let document!: Document;
    let empty!: Document;
    let child!: Element | null;
    {
      document = parseXml(`<root xmlns="${NS}"><body/></root>`);
      empty = parseXml('<temporary/>');
      empty.removeChild(empty.documentElement!);
    }
    child = getFirstChild(document, NS, 'body');
    expect(child).toBe(document.documentElement!.firstChild);
    expect(getFirstChild(document, NS, 'root')).toBeNull();
    expect(getFirstChild(empty, NS, 'body')).toBeNull();
  });
});

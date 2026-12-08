import { describe, expect } from 'vitest';
import { testAllure } from '../testing/allure-test.js';
import { parseXml, withXmlParseHardening, XmlParseLimitError, XmlPartParseError } from './xml.js';

const test = testAllure.epic('Document Comparison').withLabels({ feature: 'XML parse hardening' });

const nested = (depth: number) => '<a>'.repeat(depth) + 'x' + '</a>'.repeat(depth);
const DOCTYPE = '<?xml version="1.0"?><!DOCTYPE r [<!ENTITY e "expanded">]><r>&e;</r>';

const refusal = (fn: () => unknown): unknown => {
  try {
    fn();
  } catch (error) {
    return error;
  }
  return undefined;
};

describe('XML parse hardening', () => {
  test('without hardening, parsing is unchanged', () => {
    expect(parseXml(nested(500)).documentElement.tagName).toBe('a');
    expect(parseXml(DOCTYPE, { onDiagnostic: () => {} }).doctype?.name).toBe('r');
  });

  test('a DOCTYPE is refused, naming the part', () => {
    const error = refusal(() => parseXml(DOCTYPE, { partName: 'word/document.xml', onDiagnostic: () => {}, hardening: { refuseDoctype: true } }));
    expect(error).toBeInstanceOf(XmlParseLimitError);
    expect(error).not.toBeInstanceOf(XmlPartParseError);
    expect(error).toMatchObject({ reason: 'doctype', partName: 'word/document.xml' });
  });

  test('the depth limit refuses one level past it and admits it exactly', () => {
    expect(parseXml(nested(10), { hardening: { maxElementDepth: 10 } }).documentElement.tagName).toBe('a');
    expect(refusal(() => parseXml(nested(11), { hardening: { maxElementDepth: 10 } }))).toMatchObject({ reason: 'elementDepth', limit: 10 });
    // Wide and deep siblings: the deepest branch is the last one.
    const wide = `<r>${'<b/>'.repeat(50)}<c>${nested(9)}</c></r>`;
    expect(refusal(() => parseXml(wide, { hardening: { maxElementDepth: 10 } }))).toBeInstanceOf(XmlParseLimitError);
    expect(parseXml(wide, { hardening: { maxElementDepth: 11 } }).documentElement.tagName).toBe('r');
  });

  test('a depth far past any call-stack limit is measured without recursion', () => {
    expect(refusal(() => parseXml(nested(50_000), { hardening: { maxElementDepth: 256 } }))).toBeInstanceOf(XmlParseLimitError);
  });

  test('the scope applies hardening to awaited parses inside it, and not outside', async () => {
    const inside = await withXmlParseHardening({ refuseDoctype: true }, async () => {
      await Promise.resolve();
      return refusal(() => parseXml(DOCTYPE, { onDiagnostic: () => {} }));
    });
    expect(inside).toBeInstanceOf(XmlParseLimitError);
    expect(refusal(() => parseXml(DOCTYPE, { onDiagnostic: () => {} }))).toBeUndefined();
  });
});

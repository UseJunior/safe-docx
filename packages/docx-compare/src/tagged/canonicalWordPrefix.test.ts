/**
 * canonicalizeWordprocessingPrefixes skips its parse when the declarations
 * alone prove the text is already canonical (production-hardening plan Step
 * 4.1). The result must equal the parse-based answer in every case.
 */

import { XMLSerializer } from '@xmldom/xmldom';
import { OOXML, parseXml } from '@usejunior/docx-core';
import { describe, expect } from 'vitest';
import { testAllure } from '../testing/allure-test.js';
import { canonicalizeWordprocessingPrefixes } from './xmlToWmlElement.js';

const test = testAllure.epic('Document Comparison').withLabels({ feature: 'DOCX Comparison' });

const W = OOXML.W_NS;

/** The parse-based decision the fast path must agree with. */
function needsCanonicalPrefix(xml: string): boolean {
  const doc = parseXml(xml);
  return Array.from(doc.getElementsByTagNameNS(W, '*')).some((element) =>
    element.prefix !== 'w' || Array.from(element.attributes).some((attribute) => attribute.namespaceURI === W && attribute.prefix !== 'w'));
}

const CASES: Array<[string, string]> = [
  ['canonical', `<w:document xmlns:w="${W}"><w:body><w:p><w:r><w:t>a</w:t></w:r></w:p></w:body></w:document>`],
  ['single-quoted canonical', `<w:document xmlns:w='${W}'><w:body/></w:document>`],
  ['another prefix', `<x:document xmlns:x="${W}"><x:body><x:p/></x:body></x:document>`],
  ['the default namespace', `<document xmlns="${W}"><body><p/></body></document>`],
  ['a second prefix on one element', `<w:document xmlns:w="${W}"><w:body><v:p xmlns:v="${W}"/></w:body></w:document>`],
  ['an attribute in another prefix', `<w:document xmlns:w="${W}" xmlns:v="${W}"><w:body><w:p v:rsidR="00A1"/></w:body></w:document>`],
  ['a URI spelled with a reference', `<x:document xmlns:x="http://schemas.openxmlformats.org/wordprocessingml/2006/m&#97;in"><x:body/></x:document>`],
  ['w rebound to another namespace', `<w:document xmlns:w="urn:other"><w:body/></w:document>`],
];

describe('canonicalizeWordprocessingPrefixes', () => {
  for (const [label, xml] of CASES) {
    test(`agrees with the parse-based decision: ${label}`, () => {
      const result = canonicalizeWordprocessingPrefixes(xml);
      if (needsCanonicalPrefix(xml)) {
        expect(result).not.toBe(xml);
        expect(needsCanonicalPrefix(result)).toBe(false);
        expect(new XMLSerializer().serializeToString(parseXml(result))).toContain('w:body');
      } else {
        expect(result).toBe(xml);
      }
    });
  }
});

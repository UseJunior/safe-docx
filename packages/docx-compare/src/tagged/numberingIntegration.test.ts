import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';
import { parseXml } from '@usejunior/docx-core';
import { computeNumberingIdentities } from './numberingIntegration.js';
import { constructTaggedTree } from './taggedTreeConstruction.js';

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const EVIDENCE_DIR = resolve(fileURLToPath(new URL('.', import.meta.url)), '../../../../scripts/oracle/word/evidence');

interface OracleEvidence {
  numberingXml: string;
  stylesXml: string;
  fixtures: Record<string, { bodyXml: string; paragraphs: Array<{ text: string; word: string }> }>;
}

/** Word for Mac 16.114 measurements recorded for #1243 (shared w:num) and #1244 (style numbering). */
function evidence(issue: 1243 | 1244): OracleEvidence {
  return JSON.parse(readFileSync(resolve(EVIDENCE_DIR, `issue-${issue}-word-16.114.json`), 'utf8')) as OracleEvidence;
}

function documentBody(bodyXml: string): Element {
  return parseXml(`<w:document xmlns:w="${W_NS}"><w:body>${bodyXml}</w:body></w:document>`)
    .getElementsByTagNameNS(W_NS, 'body')[0]!;
}

/** The identity of every body paragraph, in order, '' for an unnumbered one. */
function identitiesInOrder(body: Element, numberingXml: string, stylesXml?: string): string[] {
  const identities = computeNumberingIdentities(body, { numberingXml, stylesXml });
  return Array.from(body.getElementsByTagNameNS(W_NS, 'p')).map((p) => identities.get(p) ?? '');
}

/** The label part of a `numId:ilvl:label` identity. */
function label(identity: string): string {
  return identity.split(':').slice(2).join(':');
}

describe('comparison numbering identities follow Word list numbering', () => {
  test('continues one sequence across w:num instances of one abstract definition', async () => {
    // @conformance ECMA-376 edition 5, Part 1 § 17.9.15
    const oracle = evidence(1243);
    const fixture = oracle.fixtures['a_shared_no_override']!;
    let identities: string[] = [];
    identities = identitiesInOrder(documentBody(fixture.bodyXml), oracle.numberingXml);
    expect(identities.map(label)).toEqual(fixture.paragraphs.map((p) => p.word));
    expect(identities).toEqual(['1:0:1.', '1:0:2.', '2:0:3.', '1:0:4.', '2:0:5.']);
  });

  test('labels paragraphs numbered through their paragraph style', async () => {
    // @conformance ECMA-376 edition 5, Part 1 § 17.9.23
    const oracle = evidence(1244);
    const fixture = oracle.fixtures['s_a_heading_styles']!;
    let identities: string[] = [];
    identities = identitiesInOrder(documentBody(fixture.bodyXml), oracle.numberingXml, oracle.stylesXml);
    expect(identities.map(label)).toEqual(fixture.paragraphs.map((p) => p.word));
    expect(identities[0]).toBe('10:0:ARTICLE I');
    expect(identities[1]).toBe('10:1:Section 1.01');
  });

  test('renders the 28th lowerLetter item as "bb"', async () => {
    // @conformance ECMA-376 edition 5, Part 1 § 17.18.59
    const numberingXml = `<w:numbering xmlns:w="${W_NS}">`
      + '<w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0">'
      + '<w:start w:val="1"/><w:numFmt w:val="lowerLetter"/><w:lvlText w:val="(%1)"/>'
      + '</w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>';
    const paragraph = '<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>'
      + '<w:r><w:t>Item</w:t></w:r></w:p>';
    let identities: string[] = [];
    identities = identitiesInOrder(documentBody(paragraph.repeat(28)), numberingXml);
    expect(identities.slice(25).map(label)).toEqual(['(z)', '(aa)', '(bb)']);
  });

  test('tells a style-numbered heading from an unnumbered paragraph with the same text', async () => {
    const oracle = evidence(1244);
    const heading = '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Notices</w:t></w:r></w:p>';
    const plain = '<w:p><w:r><w:t>Notices</w:t></w:r></w:p>';
    const original = documentBody(heading + plain);
    const revised = documentBody(plain);
    const [headingOriginal, plainOriginal] = Array.from(original.getElementsByTagNameNS(W_NS, 'p'));
    const tagged = (stylesXml: string | undefined) => constructTaggedTree(original, revised, {
      detectMoves: false,
      originalNumberingXml: oracle.numberingXml,
      revisedNumberingXml: oracle.numberingXml,
      originalStylesXml: stylesXml,
      revisedStylesXml: stylesXml,
    }).tree.children;
    let withoutStyles: ReturnType<typeof tagged> = [];
    let withStyles: ReturnType<typeof tagged> = [];
    withoutStyles = tagged(undefined);
    withStyles = tagged(oracle.stylesXml);
    expect(withoutStyles[0]?.tag === 'both' ? withoutStyles[0].original : undefined).toBe(headingOriginal);
    expect(withStyles.map((child) => child.tag)).toEqual(['original', 'both']);
    expect(withStyles[0]?.tag === 'original' ? withStyles[0].node : undefined).toBe(headingOriginal);
    expect(withStyles[1]?.tag === 'both' ? withStyles[1].original : undefined).toBe(plainOriginal);
  });

  test('pairs a clause renumbered by an inserted clause instead of deleting and reinserting it', async () => {
    const numberingXml = `<w:numbering xmlns:w="${W_NS}">`
      + '<w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0">'
      + '<w:start w:val="1"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/>'
      + '</w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>';
    const clause = (text: string) => '<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>'
      + `<w:r><w:t>${text}</w:t></w:r></w:p>`;
    const original = documentBody(clause('The Company shall give notice in writing.'));
    const revised = documentBody(
      clause('The Investors shall consent in advance.') + clause('The Company shall give notice in writing.'),
    );
    let children: ReturnType<typeof constructTaggedTree>['tree']['children'] = [];
    children = constructTaggedTree(original, revised, {
      detectMoves: false,
      originalNumberingXml: numberingXml,
      revisedNumberingXml: numberingXml,
    }).tree.children;
    expect(children.map((child) => child.tag)).toEqual(['revised', 'both']);
    expect(children[1]?.tag === 'both' ? children[1].revised.textContent : undefined)
      .toBe('The Company shall give notice in writing.');
  });
  test('pairs duplicate clauses by their list label', async () => {
    const numberingStartingAt = (start: number) => `<w:numbering xmlns:w="${W_NS}">`
      + '<w:abstractNum w:abstractNumId="0"><w:lvl w:ilvl="0">'
      + `<w:start w:val="${start}"/><w:numFmt w:val="decimal"/><w:lvlText w:val="%1."/>`
      + '</w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>';
    const clause = '<w:p><w:pPr><w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr></w:pPr>'
      + '<w:r><w:t>[Reserved]</w:t></w:r></w:p>';
    const original = documentBody(clause + clause);
    const revised = documentBody(clause);
    const [, secondOriginal] = Array.from(original.getElementsByTagNameNS(W_NS, 'p'));
    let children: ReturnType<typeof constructTaggedTree>['tree']['children'] = [];
    children = constructTaggedTree(original, revised, {
      detectMoves: false,
      originalNumberingXml: numberingStartingAt(1),
      revisedNumberingXml: numberingStartingAt(2),
    }).tree.children;
    expect(children.map((child) => child.tag)).toEqual(['original', 'both']);
    expect(children[1]?.tag === 'both' ? children[1].original : undefined).toBe(secondOriginal);
  });
});

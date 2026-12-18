import { describe, expect, test } from 'vitest';
import { parseXml, serializeXml, textContent } from '../src/primitives/xml.js';


describe('Traceability: docx-primitives — XML Round-Trip', () => {
  test('Scenario: parse and serialize preserves element structure', async () => {
    const input = '<root><child attr="val">hello</child><sibling/></root>';
    let result!: { doc: ReturnType<typeof parseXml>; output: string };

    {
      const doc = parseXml(input);
      const output = serializeXml(doc);
            result = { doc, output };
    }

    expect(result.output).toContain('child');
    expect(result.output).toContain('attr="val"');
    expect(result.output).toContain('hello');
    expect(result.output).toContain('sibling');
  });

  test('Scenario: namespaced XML preserved through round-trip', async () => {
    const input = '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p/></w:body></w:document>';
    let result!: string;

    {
      const doc = parseXml(input);
      result = serializeXml(doc);
          }

    expect(result).toContain('w:document');
    expect(result).toContain('w:body');
    expect(result).toContain('xmlns:w=');
  });

  test('Scenario: textContent returns concatenated text of nested elements', async () => {
    const xml = '<root><a>Hello </a><b>World</b></root>';
    const doc = parseXml(xml);
    let result!: string;

    result = textContent(doc.documentElement);

    expect(result).toBe('Hello World');
  });

  test('Scenario: textContent returns empty string for null or undefined input', async () => {
    let resultNull!: string;
    let resultUndefined!: string;

    resultNull = textContent(null);

    resultUndefined = textContent(undefined);

    expect(resultNull).toBe('');
    expect(resultUndefined).toBe('');
  });
});

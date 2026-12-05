/**
 * xmldom reports recoverable problems (an undefined entity, an unquoted
 * attribute, trailing content) through its error handler, and parseXml used
 * to print each one to the console. A library entry point that parses
 * untrusted input must be able to keep its own stderr quiet, so a caller can
 * route diagnostics per parse or for a whole async operation. Without either,
 * the default is unchanged.
 */

import { afterEach, describe, expect, vi } from 'vitest';
import { testAllure } from '../testing/allure-test.js';
import {
  IGNORE_XML_DIAGNOSTICS,
  parseXml,
  withXmlDiagnosticSink,
  type XmlDiagnosticLevel,
} from './xml.js';

const test = testAllure
  .epic('Document Comparison')
  .withLabels({ feature: 'XML parse diagnostic sink' });

const UNDEFINED_ENTITY = '<a>&nbsp;</a>';
const UNQUOTED_ATTRIBUTE = '<a x=1/>';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('parseXml diagnostics', () => {
  test('without a sink, a recoverable diagnostic still goes to console.error', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    parseXml(UNDEFINED_ENTITY);
    expect(consoleError).toHaveBeenCalledOnce();
    expect(String(consoleError.mock.calls[0]?.[0])).toContain('entity not found');
  });

  test('a per-call sink receives the diagnostics and the console stays quiet', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const seen: Array<[XmlDiagnosticLevel, string]> = [];
    parseXml(UNQUOTED_ATTRIBUTE, { onDiagnostic: (level, message) => seen.push([level, message]) });
    expect(seen).toHaveLength(1);
    expect(seen[0]?.[0]).toBe('warning');
    expect(consoleError).not.toHaveBeenCalled();
  });

  test('a scoped sink covers parses in awaited work, and ends with the scope', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    const seen: string[] = [];
    await withXmlDiagnosticSink((level) => seen.push(level), async () => {
      parseXml(UNDEFINED_ENTITY);
      await new Promise((resolve) => setTimeout(resolve, 1));
      parseXml(UNQUOTED_ATTRIBUTE);
    });
    expect(seen).toEqual(['error', 'warning']);
    expect(consoleError).not.toHaveBeenCalled();

    parseXml(UNDEFINED_ENTITY);
    expect(consoleError).toHaveBeenCalledOnce();
  });

  test('concurrent scopes do not see each other\'s diagnostics', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const left: string[] = [];
    const right: string[] = [];
    const tick = () => new Promise((resolve) => setTimeout(resolve, 1));
    await Promise.all([
      withXmlDiagnosticSink((_, message) => left.push(message), async () => {
        await tick();
        parseXml(UNDEFINED_ENTITY);
      }),
      withXmlDiagnosticSink((_, message) => right.push(message), async () => {
        parseXml(UNQUOTED_ATTRIBUTE);
        await tick();
      }),
    ]);
    expect(left).toHaveLength(1);
    expect(left[0]).toContain('entity not found');
    expect(right).toHaveLength(1);
    expect(right[0]).toContain('missed quot');
  });

  test('a fatal error still throws inside a quiet scope', () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(() => withXmlDiagnosticSink(IGNORE_XML_DIAGNOSTICS, () => parseXml('<a><b></a>'))).toThrow();
    expect(consoleError).not.toHaveBeenCalled();
  });
});

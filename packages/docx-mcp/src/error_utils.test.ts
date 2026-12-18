import { describe, expect, test } from 'vitest';
import { errorMessage, errorCode } from './error_utils.js';


describe('errorMessage', () => {
  test('extracts message from Error instance', async () => {
    let result: string;
    (() => {})();
    (() => { result = errorMessage(new Error('boom')); })();
    (() => { expect(result).toBe('boom'); })();
  });

  test('extracts message from object with message property', async () => {
    let result: string;
    (() => {})();
    (() => { result = errorMessage({ message: 'oops' }); })();
    (() => { expect(result).toBe('oops'); })();
  });

  test('returns String(value) for string input', async () => {
    let result: string;
    (() => {})();
    (() => { result = errorMessage('plain string'); })();
    (() => { expect(result).toBe('plain string'); })();
  });

  test('returns String(value) for null', async () => {
    let result: string;
    (() => {})();
    (() => { result = errorMessage(null); })();
    (() => { expect(result).toBe('null'); })();
  });

  test('returns String(value) for undefined', async () => {
    let result: string;
    (() => {})();
    (() => { result = errorMessage(undefined); })();
    (() => { expect(result).toBe('undefined'); })();
  });

  test('returns String(value) for number', async () => {
    let result: string;
    (() => {})();
    (() => { result = errorMessage(42); })();
    (() => { expect(result).toBe('42'); })();
  });

  test('ignores non-string message property', async () => {
    let result: string;
    (() => {})();
    (() => { result = errorMessage({ message: 123 }); })();
    (() => { expect(result).toBe('[object Object]'); })();
  });

  test('handles Error subclass', async () => {
    let result: string;
    (() => {})();
    (() => { result = errorMessage(new TypeError('bad type')); })();
    (() => { expect(result).toBe('bad type'); })();
  });
});

describe('errorCode', () => {
  test('extracts string code from object', async () => {
    let result: string | undefined;
    (() => {})();
    (() => { result = errorCode({ code: 'ENOENT' }); })();
    (() => { expect(result).toBe('ENOENT'); })();
  });

  test('extracts code from Error with code property', async () => {
    let result: string | undefined;
    let err: Error;
    (() => {
      err = new Error('fail');
      (err as unknown as Record<string, unknown>).code = 'CUSTOM_CODE';
    })();
    (() => { result = errorCode(err); })();
    (() => { expect(result).toBe('CUSTOM_CODE'); })();
  });

  test('returns undefined for object without code', async () => {
    let result: string | undefined;
    (() => {})();
    (() => { result = errorCode({ message: 'no code here' }); })();
    (() => { expect(result).toBeUndefined(); })();
  });

  test('returns undefined for null', async () => {
    let result: string | undefined;
    (() => {})();
    (() => { result = errorCode(null); })();
    (() => { expect(result).toBeUndefined(); })();
  });

  test('returns undefined for undefined', async () => {
    let result: string | undefined;
    (() => {})();
    (() => { result = errorCode(undefined); })();
    (() => { expect(result).toBeUndefined(); })();
  });

  test('returns undefined for non-string code', async () => {
    let result: string | undefined;
    (() => {})();
    (() => { result = errorCode({ code: 404 }); })();
    (() => { expect(result).toBeUndefined(); })();
  });

  test('returns undefined for primitive string', async () => {
    let result: string | undefined;
    (() => {})();
    (() => { result = errorCode('just a string'); })();
    (() => { expect(result).toBeUndefined(); })();
  });
});

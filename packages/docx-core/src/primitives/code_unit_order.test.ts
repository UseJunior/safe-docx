import { describe, expect } from 'vitest';
import { testAllure } from '../testing/allure-test.js';
import { compareCodeUnits } from './code_unit_order.js';

const test = testAllure.epic('Document Comparison').withLabels({ feature: 'Code-unit string order' });

describe('compareCodeUnits', () => {
  test('orders by UTF-16 code unit, unlike locale collation', () => {
    expect(['b', 'a', 'B', '_', 'A'].sort(compareCodeUnits)).toEqual(['A', 'B', '_', 'a', 'b']);
    // NFC and NFD forms of é collate as equal under ICU but are distinct here.
    expect(compareCodeUnits('é', 'é')).not.toBe(0);
    expect(compareCodeUnits('same', 'same')).toBe(0);
  });
});

import { describe, expect, test } from 'vitest';
import * as publicApi from './index.js';

describe('public API removal inventory', () => {
  test(
    'does not export the superseded atom-era move markup entry points',
    () => {
      expect(publicApi).not.toHaveProperty('generateMoveSourceMarkup');
      expect(publicApi).not.toHaveProperty('generateMoveDestinationMarkup');
      expect(publicApi).not.toHaveProperty('allocateMoveIds');
    },
  );
});

/**
 * Quality ratchet over comparison pairs: each pair's redline minimality
 * (see redlineQuality.ts) may not get worse than its recorded baseline.
 *
 * The baseline lives in src/integration/redline-quality-baseline.json, keyed
 * `<pair>:<direction>`. A missing entry or a worse ratio fails. A better ratio
 * passes and is reported so the baseline can be tightened. To (re)record,
 * run the suites with SAFE_DOCX_UPDATE_QUALITY_BASELINE=1, then review the
 * JSON diff like any other behaviour change. Production-hardening plan 0.5.
 */

import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { RedlineQuality } from './redlineQuality.js';

export const QUALITY_BASELINE_PATH = fileURLToPath(
  new URL('../integration/redline-quality-baseline.json', import.meta.url),
);
export const UPDATE_QUALITY_BASELINE = process.env.SAFE_DOCX_UPDATE_QUALITY_BASELINE === '1';

type Baseline = Record<string, RedlineQuality>;

function readBaseline(): Baseline {
  try {
    return JSON.parse(readFileSync(QUALITY_BASELINE_PATH, 'utf8')) as Baseline;
  } catch {
    return {};
  }
}

/** Record one measurement (update mode only). Keys stay sorted. */
export function recordQualityBaseline(key: string, quality: RedlineQuality): void {
  const baseline = readBaseline();
  baseline[key] = {
    changedTokens: quality.changedTokens,
    lowerBound: quality.lowerBound,
    ratio: Number(quality.ratio.toFixed(6)),
  };
  const sorted = Object.fromEntries(Object.entries(baseline).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));
  writeFileSync(QUALITY_BASELINE_PATH, `${JSON.stringify(sorted, null, 2)}\n`);
}

export interface RatchetVerdict {
  ok: boolean;
  message: string;
}

/** Compare a measurement with its baseline entry. */
export function ratchetVerdict(key: string, quality: RedlineQuality): RatchetVerdict {
  const recorded = readBaseline()[key];
  if (!recorded) {
    return {
      ok: false,
      message: `${key}: no baseline entry; record it with SAFE_DOCX_UPDATE_QUALITY_BASELINE=1 and review the JSON`,
    };
  }
  const ratio = Number(quality.ratio.toFixed(6));
  if (quality.lowerBound !== recorded.lowerBound) {
    return {
      ok: false,
      message: `${key}: lower bound moved ${recorded.lowerBound} → ${quality.lowerBound}; the inputs or tokenizer changed, so re-record the baseline deliberately`,
    };
  }
  if (ratio > recorded.ratio) {
    return {
      ok: false,
      message: `${key}: redline got less minimal: ${recorded.changedTokens} → ${quality.changedTokens} changed tokens (ratio ${recorded.ratio} → ${ratio}, bound ${quality.lowerBound})`,
    };
  }
  return {
    ok: true,
    message: ratio < recorded.ratio
      ? `${key}: improved ${recorded.ratio} → ${ratio}; tighten the baseline`
      : `${key}: unchanged at ${ratio}`,
  };
}

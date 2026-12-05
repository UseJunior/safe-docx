/**
 * The checked-in comparison pairs the safety-net suites (final-package proof,
 * quality ratchet) run over, split by cost: synthetic pairs run in the default
 * package suite, real-world pairs with the real-corpus suites.
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export interface ComparisonPair {
  name: string;
  originalPath: string;
  revisedPath: string;
}

const FIXTURES = new URL('./fixtures/', import.meta.url);
const REPO = new URL('../../../../', import.meta.url);

interface ManifestFixture {
  name: string;
  original: string;
  revised: string;
  tags?: string[];
}

function manifestFixtures(): ManifestFixture[] {
  return (JSON.parse(readFileSync(new URL('manifest.json', FIXTURES), 'utf8')) as { fixtures: ManifestFixture[] }).fixtures;
}

const toPair = (fixture: ManifestFixture): ComparisonPair => ({
  name: fixture.name,
  originalPath: fileURLToPath(new URL(fixture.original, FIXTURES)),
  revisedPath: fileURLToPath(new URL(fixture.revised, FIXTURES)),
});

/** Synthetic manifest fixtures plus the small Word-authored text-box pair. */
export function defaultSuitePairs(): ComparisonPair[] {
  return [
    ...manifestFixtures().filter((fixture) => !fixture.tags?.includes('real-world')).map(toPair),
    {
      name: 'word-authored text box',
      originalPath: fileURLToPath(new URL('tests/test_documents/text-box/source.docx', REPO)),
      revisedPath: fileURLToPath(new URL('tests/test_documents/text-box/revised.docx', REPO)),
    },
  ];
}

/** Real-world manifest fixtures (ILPA, p-unit): slow, run with the corpus suites. */
export function realWorldPairs(): ComparisonPair[] {
  return manifestFixtures().filter((fixture) => fixture.tags?.includes('real-world')).map(toPair);
}

/** Both directions of a pair, as [label, original bytes, revised bytes]. */
export function directions(pair: ComparisonPair): Array<[string, Buffer, Buffer]> {
  const a = readFileSync(pair.originalPath);
  const b = readFileSync(pair.revisedPath);
  return [[`${pair.name}:forward`, a, b], [`${pair.name}:reverse`, b, a]];
}

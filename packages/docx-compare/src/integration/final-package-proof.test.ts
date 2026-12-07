/**
 * Final-package proof over the checked-in comparison fixtures.
 *
 * The publication gate proves Accept/Reject parity on the main story before
 * stories are assembled, ids renumbered and style revisions written. This
 * suite checks the bytes the comparison actually returns: Accept All must give
 * the revised document and Reject All the original, story by story, under both
 * comparison's acceptor and docx-core's, and every story, style and numbering
 * part must validate with intact package wiring. Witness cases prove each check
 * can fail on a damaged package. Real-world pairs run in
 * final-package-proof.corpus.test.ts. Production-hardening plan item 0.4.
 */

import JSZip from 'jszip';
import { describe, expect } from 'vitest';
import { testAllure } from '../testing/allure-test.js';
import { compareDocuments } from '../index.js';
import { defaultSuitePairs, directions } from '../testing/comparisonPairs.js';
import { compareForProof, finalPackageProofFailures } from '../testing/finalPackageProof.js';

const TEST_FEATURE = 'docx-comparison';

const test = testAllure
  .epic('Document Comparison')
  .withLabels({
    feature: TEST_FEATURE,
    story: 'Final Package Proof',
    severity: 'critical',
  });

const DATE = new Date('2026-01-02T03:04:05Z');
/** Per-test budget: a comparison, two acceptor passes and an xmllint run. */
const TIMEOUT_MS = 60_000;

describe('final-package proof: checked-in fixtures', () => {
  for (const pair of defaultSuitePairs()) {
    for (const [label, original, revised] of directions(pair)) {
      test(`${label} passes the proof on the returned bytes`, async () => {
        const { result, bookmarkRenames } = await compareForProof(original, revised, { author: 'Proof', date: DATE });
        const failures = await finalPackageProofFailures(original, revised, result.document, {
          bookmarkRenames,
          unrepresentedChanges: result.unrepresentedChanges,
        });
        expect(failures).toEqual([]);
      }, TIMEOUT_MS);
    }
  }
});

describe('final-package proof: witnesses', () => {
  const [, original, revised] = directions(defaultSuitePairs().find((pair) => pair.name === 'simple-word-change')!)[0]!;

  async function rewrite(bytes: Uint8Array, path: string, edit: (xml: string) => string): Promise<Buffer> {
    const zip = await JSZip.loadAsync(bytes);
    zip.file(path, edit(await zip.file(path)!.async('string')));
    return zip.generateAsync({ type: 'nodebuffer' });
  }

  test('compareForProof returns the same document bytes compareDocuments does for a fixed date', async () => {
    const viaProof = await compareForProof(original, revised, { author: 'Proof', date: DATE });
    const viaPublic = await compareDocuments(original, revised, { author: 'Proof', date: DATE });
    const parts = async (bytes: Uint8Array) => {
      const zip = await JSZip.loadAsync(bytes);
      const names = Object.keys(zip.files).filter((name) => !zip.files[name]!.dir).sort();
      return Promise.all(names.map(async (name) => [name, await zip.file(name)!.async('string')]));
    };
    expect(await parts(viaProof.result.document)).toEqual(await parts(viaPublic.document));
  }, TIMEOUT_MS);

  test('a dropped deletion fails Reject parity under both acceptors', async () => {
    const { result } = await compareForProof(original, revised, { author: 'Proof', date: DATE });
    const damaged = await rewrite(result.document, 'word/document.xml', (xml) => {
      const stripped = xml.replace(/<w:del\b[^>]*>[\s\S]*?<\/w:del>/u, '');
      expect(stripped).not.toBe(xml);
      return stripped;
    });
    const failures = await finalPackageProofFailures(original, revised, damaged, { schema: false });
    expect(failures.map((failure) => failure.check).sort()).toEqual(['fidelity:comparison', 'fidelity:core']);
    expect(failures.every((failure) => failure.detail.includes('reject word/document.xml'))).toBe(true);
  }, TIMEOUT_MS);

  test('a relationship id the package does not define fails the schema and wiring gate', async () => {
    const { result } = await compareForProof(original, revised, { author: 'Proof', date: DATE });
    const damaged = await rewrite(result.document, 'word/document.xml', (xml) =>
      xml.replace(
        /<w:body>/u,
        '<w:body><w:p><w:hyperlink xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="rIdMissing"><w:r><w:t>x</w:t></w:r></w:hyperlink></w:p>',
      ));
    const failures = await finalPackageProofFailures(damaged, damaged, damaged, { acceptors: [] });
    expect(failures).toHaveLength(1);
    expect(failures[0]!.check).toBe('schema');
    expect(failures[0]!.detail).toMatch(/r:id="rIdMissing"/u);
  }, TIMEOUT_MS);
});

import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import JSZip from 'jszip';
import { describe, expect, test } from 'vitest';
import { parseXml } from '@usejunior/docx-core';
import { runCreateCommand } from './cli-create.js';
import { createDocumentFromMarkdoc } from './create.js';

const CP = 'http://schemas.openxmlformats.org/package/2006/metadata/core-properties';
const DC = 'http://purl.org/dc/elements/1.1/';
const DCTERMS = 'http://purl.org/dc/terms/';
const EP = 'http://schemas.openxmlformats.org/officeDocument/2006/extended-properties';

function source(frontmatter: string[]): string {
  return [
    ...(frontmatter.length > 0 ? ['---', ...frontmatter, '---', ''] : []),
    '# Mutual Nondisclosure Agreement',
    '',
    'Each party may disclose confidential information to the other party under this Agreement.',
    '',
  ].join('\n');
}

const KEYED = [
  'author: Jane Roe',
  'date: 2026-01-02',
  'modified: 2026-02-03T04:05:06Z',
  'last-modified-by: Outside Counsel',
  'application: Acme Drafting',
];

/** dc:creator, the two dates, cp:lastModifiedBy and every Application, read from the DOCX bytes through the DOM. */
async function docProps(docx: Buffer) {
  const zip = await JSZip.loadAsync(docx);
  const core = parseXml(await zip.file('docProps/core.xml')!.async('string'));
  const app = parseXml(await zip.file('docProps/app.xml')!.async('string'));
  const text = (ns: string, name: string) => core.getElementsByTagNameNS(ns, name)[0]?.textContent ?? null;
  return {
    creator: text(DC, 'creator'),
    created: text(DCTERMS, 'created'),
    modified: text(DCTERMS, 'modified'),
    lastModifiedBy: text(CP, 'lastModifiedBy'),
    applications: Array.from(app.getElementsByTagNameNS(EP, 'Application')).map((element) => element.textContent),
  };
}

describe('Traceability: document properties of created documents', () => {
  test(
    'Scenario: frontmatter chooses the modified date, last author and application',
    async () => {
      const keyed = source(KEYED);
      const omitted = source([...KEYED.slice(0, -1), 'application: none']);
      const built = {
        keyed: [await createDocumentFromMarkdoc(keyed), await createDocumentFromMarkdoc(keyed)],
        omitted: [await createDocumentFromMarkdoc(omitted), await createDocumentFromMarkdoc(omitted)],
      };

      expect(await docProps(built.keyed[0]!.docx)).toEqual({
        creator: 'Jane Roe',
        created: '2026-01-02T00:00:00Z',
        modified: '2026-02-03T04:05:06Z',
        lastModifiedBy: 'Outside Counsel',
        applications: ['Acme Drafting'],
      });
      expect(built.keyed[0]!.certificate.checks.properties).toMatchObject({ passed: true, negativeControlDetected: true });

      expect((await docProps(built.omitted[0]!.docx)).applications).toEqual([]);
      expect(built.omitted[0]!.certificate.checks.properties.values['app.application']).toBeNull();

      expect(built.keyed[0]!.docx.equals(built.keyed[1]!.docx)).toBe(true);
      expect(built.omitted[0]!.docx.equals(built.omitted[1]!.docx)).toBe(true);
      expect(built.keyed[0]!.certificate.checks.determinism.passed).toBe(true);
    },
  );

  test(
    'Scenario: the properties are read back with a negative control and the 2006 default is reported',
    async () => {
      const dir = await mkdtemp(path.join(os.tmpdir(), 'docprops-create-'));
      try {
        const sourceFile = path.join(dir, 'nda.mdoc');
        await writeFile(sourceFile, source([]));
        const result = await runCreateCommand([sourceFile, path.join(dir, 'out'), '--no-pdf']);

        const { properties } = result.created.certificate.checks;
        expect(properties).toMatchObject({ passed: true, negativeControlDetected: true });
        expect(properties.values).toMatchObject({
          'core.created': '2006-01-01T00:00:00Z',
          'core.modified': '2006-01-01T00:00:00Z',
          'app.application': 'safe-docx',
        });
        const written = JSON.parse(await readFile(result.outputs.certificate, 'utf8'));
        expect(written.checks.properties.passed).toBe(true);

        expect(result.summary).toContain('properties ok (created and modified 2006-01-01T00:00:00Z (no frontmatter date; set date: to choose them); application "safe-docx"; negative control ok)');

        const keyedFile = path.join(dir, 'keyed.mdoc');
        await writeFile(keyedFile, source(KEYED));
        const keyed = await runCreateCommand([keyedFile, path.join(dir, 'out-keyed'), '--no-pdf']);
        expect(keyed.summary).toContain('properties ok (created 2026-01-02T00:00:00Z, modified 2026-02-03T04:05:06Z; application "Acme Drafting"; negative control ok)');

        const modifiedOnlyFile = path.join(dir, 'modified-only.mdoc');
        await writeFile(modifiedOnlyFile, source(['modified: 2026-02-03T04:05:06Z']));
        const modifiedOnly = await runCreateCommand([modifiedOnlyFile, path.join(dir, 'out-modified'), '--no-pdf']);
        expect(modifiedOnly.summary).toContain('properties ok (created 2006-01-01T00:00:00Z (no frontmatter date; set date: to choose it), modified 2026-02-03T04:05:06Z; application "safe-docx"; negative control ok)');

        await expect(createDocumentFromMarkdoc(source(KEYED), {
          transformLowering(lowering) {
            return { ...lowering, spec: { ...lowering.spec, meta: { ...lowering.spec.meta, application: 'Tampered' } } };
          },
        })).rejects.toMatchObject({ code: 'CREATION_VERIFICATION_FAILED', message: expect.stringContaining('app.application') });
      } finally {
        await rm(dir, { recursive: true, force: true });
      }
    },
  );

  test(
    'Scenario: invalid property keys are refused',
    async () => {
      for (const frontmatter of [
        ['modified: last week'],
        ['date: 2026-03-01', 'modified: 2026-02-28'],
        ['date: 2026-03-01T10:00:00Z', 'modified: 2026-03-01T09:59:59Z'],
        ['date: 2026-03-01T00:00:00.0001Z', 'modified: 2026-03-01T00:00:00.0000Z'],
        ['application: ""'],
        ['last-modified-by: '],
      ]) {
        await expect(createDocumentFromMarkdoc(source(frontmatter)), frontmatter.join(' / ')).rejects.toMatchObject({ code: 'UNSUPPORTED_CREATION_FRONTMATTER' });
      }
      // modified equal to date is allowed.
      await expect(createDocumentFromMarkdoc(source(['date: 2026-03-01', 'modified: 2026-03-01']))).resolves.toBeDefined();
      await expect(createDocumentFromMarkdoc(source(['date: 2026-03-01T00:00:00.5Z', 'modified: 2026-03-01T00:00:00.50Z']))).resolves.toBeDefined();
    },
  );
});

/**
 * Caller-chosen document properties (`DocumentSpec.meta`).
 *
 * A generated document's docProps/core.xml and docProps/app.xml carry what
 * the spec asks for: a modified date apart from the created one, the last
 * author, and an Application that can be renamed or left out. A spec without
 * the new keys keeps the bytes it always compiled to.
 */

import { describe, expect, test } from 'vitest';
import { readZipText } from '../primitives/zip.js';
import { parseXml } from '../primitives/xml.js';
import { generateDocx } from './compile.js';
import { GenerationSpecError } from './errors.js';
import { checkGeneratedPackage } from './structural-checks.js';
import type { DocumentSpec } from './types.js';

const CP = 'http://schemas.openxmlformats.org/package/2006/metadata/core-properties';
const DCTERMS = 'http://purl.org/dc/terms/';
const XSI = 'http://www.w3.org/2001/XMLSchema-instance';
const EP = 'http://schemas.openxmlformats.org/officeDocument/2006/extended-properties';

function spec(meta: DocumentSpec['meta']): DocumentSpec {
  return {
    meta,
    sections: [{ blocks: [{ kind: 'paragraph', runs: [{ kind: 'text', text: 'Body' }] }] }],
  };
}

const BASE = { title: 'Props', author: 'Jane Roe', createdIso: '2026-01-02T03:04:05Z' };

async function core(buffer: Buffer): Promise<Document> {
  return parseXml((await readZipText(buffer, 'docProps/core.xml'))!);
}

async function applications(buffer: Buffer): Promise<string[]> {
  const app = parseXml((await readZipText(buffer, 'docProps/app.xml'))!);
  return Array.from(app.getElementsByTagNameNS(EP, 'Application')).map((element) => element.textContent ?? '');
}

describe('Caller-chosen document properties', () => {
  // @conformance ECMA-376 edition 5, Part 2 § 8.3.4.3
  // @conformance ECMA-376 edition 5, Part 1 § 22.2
  test(
    'Scenario: meta writes the chosen modified date, last author and application, and null omits the application',
    async () => {
      const descriptive = { subject: 'Terms & schedules', description: 'Sample <text>', keywords: 'alpha, beta', category: 'Draft' };
      const chosenSpec = spec({ ...BASE, ...descriptive, modifiedIso: '2026-02-03T04:05:06Z', lastModifiedBy: 'Counsel', application: 'Acme Drafting' });
      const omittedSpec = spec({ ...BASE, application: null });
      const plainSpec = spec(BASE);
      let chosen!: Buffer;
      let omitted!: Buffer;
      let plain!: Buffer;
      chosen = await generateDocx(chosenSpec);
      omitted = await generateDocx(omittedSpec);
      plain = await generateDocx(plainSpec);

      {
        const doc = await core(chosen);
        const created = doc.getElementsByTagNameNS(DCTERMS, 'created')[0]!;
        const modified = doc.getElementsByTagNameNS(DCTERMS, 'modified')[0]!;
        expect(created.textContent).toBe('2026-01-02T03:04:05Z');
        expect(modified.textContent).toBe('2026-02-03T04:05:06Z');
        for (const date of [created, modified]) {
          expect(date.prefix).toBe('dcterms');
          expect(date.getAttributeNS(XSI, 'type')).toBe('dcterms:W3CDTF');
        }
        expect(doc.getElementsByTagNameNS(CP, 'lastModifiedBy')[0]!.textContent).toBe('Counsel');
        expect(await applications(chosen)).toEqual(['Acme Drafting']);
      }

      {
        const withProperties = await core(chosen);
        const withoutProperties = await core(plain);
        for (const [name, value] of Object.entries(descriptive)) {
          const ns = name === 'subject' || name === 'description' ? 'http://purl.org/dc/elements/1.1/' : CP;
          expect(withProperties.getElementsByTagNameNS(ns, name)[0]?.textContent).toBe(value);
          expect(withoutProperties.getElementsByTagNameNS(ns, name)).toHaveLength(0);
        }
      }

      expect(await applications(omitted)).toEqual([]);

      {
        const doc = await core(plain);
        expect(doc.getElementsByTagNameNS(DCTERMS, 'modified')[0]!.textContent).toBe('2026-01-02T03:04:05Z');
        expect(doc.getElementsByTagNameNS(CP, 'lastModifiedBy')).toHaveLength(0);
        expect(await applications(plain)).toEqual(['safe-docx']);
      }

      {
        for (const [buffer, source] of [[chosen, chosenSpec], [omitted, omittedSpec], [plain, plainSpec]] as const) {
          const result = await checkGeneratedPackage(buffer);
          expect(result.ok, JSON.stringify(result.issues)).toBe(true);
          expect((await generateDocx(source)).equals(buffer)).toBe(true);
        }
      }

      await expect(generateDocx(spec({ ...BASE, modifiedIso: '2026-02-30T00:00:00Z' }))).rejects.toBeInstanceOf(GenerationSpecError);
      await expect(generateDocx(spec({ ...BASE, application: '' }))).rejects.toThrow(/application/);
      await expect(generateDocx(spec({ ...BASE, lastModifiedBy: 'bad\u0007name' }))).rejects.toBeInstanceOf(GenerationSpecError);
      await expect(generateDocx(spec({ ...BASE, createdIso: 'yesterday' }))).rejects.toThrow(/createdIso/);
    },
  );
});

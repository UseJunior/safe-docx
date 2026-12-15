import { describe, expect } from 'vitest';
import { DocxZip, parseXml } from '@usejunior/docx-core';
import { testAllure } from '../../../docx-core/src/testing/allure-test.js';
import { createDocumentFromMarkdoc as create } from './create.js';
import { pullCreationEdits } from './pull.js';

const TEST_FEATURE = 'add-created-core-properties';
const test = testAllure.epic('DOCX Markdoc').withLabels({
  feature: TEST_FEATURE,
  story: 'Descriptive Document Properties',
  severity: 'normal',
}).conformance({ spec: 'ECMA-376', edition: 5, part: 2, section: '8.2' });

const properties = { subject: 'Goods & services', description: 'Note: <sample>', keywords: 'one, two', category: 'Draft' };
const lines = Object.entries(properties).map(([key, value]) => key + ': ' + value);
const source = ['---', ...lines, '---', '', 'Deliver the goods today.'].join('\n');
const dc = 'http://purl.org/dc/elements/1.1/';
const cp = 'http://schemas.openxmlformats.org/package/2006/metadata/core-properties';

async function core(docx: Buffer) {
  return parseXml(await (await DocxZip.load(docx)).readText('docProps/core.xml'));
}

describe('Descriptive document properties', () => {
  test.openspec('[SDX-MDOC-COREMETA-01] Descriptive properties are written and checked')(
    'Scenario: Descriptive properties are written and checked',
    async () => {
      const built = await create(source);
      const xml = await core(built.docx);
      const plain = await core((await create('Deliver the goods today.')).docx);
      expect(built.certificate.checks.properties).toMatchObject({ passed: true, negativeControlDetected: true });
      for (const [key, value] of Object.entries(properties)) {
        const ns = key === 'subject' || key === 'description' ? dc : cp;
        expect(xml.getElementsByTagNameNS(ns, key)[0]?.textContent).toBe(value);
        expect(plain.getElementsByTagNameNS(ns, key)).toHaveLength(0);
        expect(built.certificate.checks.properties.values['core.' + key]).toBe(value);
        await expect(create(source, {
          transformLowering(lowering) {
            return { ...lowering, spec: { ...lowering.spec, meta: { ...lowering.spec.meta, [key]: 'Changed' } } };
          },
        })).rejects.toMatchObject({ code: 'CREATION_VERIFICATION_FAILED', message: expect.stringContaining('core.' + key) });
        await expect(create(source.replace(value, ''))).rejects.toMatchObject({ code: 'UNSUPPORTED_CREATION_FRONTMATTER' });
      }
    },
  );

  test.openspec('[SDX-MDOC-COREMETA-02] Pull preserves source properties and reports edits')(
    'Scenario: Pull preserves source properties and reports edits',
    async () => {
      const base = await create(source);
      const next = source.replace('goods today', 'items today');
      const pulled = await pullCreationEdits({ source, base, edited: (await create(next)).docx });
      expect(pulled).toMatchObject({ complete: true, pulledSource: next });
      const plain = 'Deliver the goods today.';
      const plainBase = await create(plain);
      const zip = await DocxZip.load(plainBase.docx);
      const xml = await zip.readText('docProps/core.xml');
      for (const name of ['dc:subject', 'dc:description', 'cp:keywords', 'cp:category']) {
        zip.writeText('docProps/core.xml', xml.replace('</cp:coreProperties>', '<' + name + '/></cp:coreProperties>'));
        const empty = await pullCreationEdits({ source: plain, base: plainBase, edited: await zip.toBuffer() });
        expect(empty.diagnostics).toContainEqual(expect.objectContaining({ code: 'PULL_DOCUMENT_PROPERTIES' }));
      }
      const both = await pullCreationEdits({ source, base, edited: (await create(next.replace('Draft', 'Final'))).docx });
      expect(both.pulledSource).toBe(next);
      expect(both.diagnostics).toContainEqual(expect.objectContaining({ code: 'PULL_DOCUMENT_PROPERTIES' }));
      for (const value of Object.values(properties)) {
        const edited = (await create(source.replace(value, 'Changed'))).docx;
        const result = await pullCreationEdits({ source, base, edited });
        expect(result.diagnostics).toContainEqual(expect.objectContaining({ code: 'PULL_DOCUMENT_PROPERTIES' }));
      }
    },
  );
});

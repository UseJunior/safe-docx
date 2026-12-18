/**
 * Baseline settings part (issue #487).
 *
 * Word-authored documents carry word/settings.xml with a w:compat →
 * compatibilityMode=15 compatSetting. generateDocx used to emit settings.xml
 * only when a section needed w:evenAndOddHeaders (or theme-relative authoring
 * needed w:clrSchemeMapping), and even then without a compat block — so Word
 * opened every generated document in legacy "Compatibility Mode". These
 * assertions prove settings.xml is now emitted on every package, fully wired
 * (content type + resolving relationship, registered exactly once), carries the
 * compatibilityMode=15 compatSetting, and that the conditional even/odd-header
 * setting still emits alongside the compat block.
 */

import JSZip from 'jszip';
import { describe, expect, test } from 'vitest';
import { childElements } from '../primitives/dom-helpers.js';
import { readZipText } from '../primitives/zip.js';
import { parseXml } from '../primitives/xml.js';
import { generateDocx } from './compile.js';
import { checkGeneratedPackage } from './structural-checks.js';
import type { DocumentSpec } from './types.js';

/** A minimal spec that needs no conditional settings (no even headers, no theme). */
function plainSpec(): DocumentSpec {
  return {
    meta: { title: 'Baseline', author: 'safe-docx', createdIso: '2026-01-01T00:00:00Z' },
    sections: [
      { blocks: [{ kind: 'paragraph', runs: [{ kind: 'text', text: 'Hello world' }] }] },
    ],
  };
}

/** A spec whose section declares an even-page header, forcing w:evenAndOddHeaders. */
function evenHeaderSpec(): DocumentSpec {
  return {
    meta: { title: 'Even', author: 'safe-docx', createdIso: '2026-01-01T00:00:00Z' },
    sections: [
      {
        blocks: [{ kind: 'paragraph', runs: [{ kind: 'text', text: 'Body' }] }],
        headers: { even: { blocks: [{ kind: 'paragraph', runs: [{ kind: 'text', text: 'Even header' }] }] } },
      },
    ],
  };
}

/** A custom-theme spec that forces every currently authored settings child. */
function themedEvenHeaderSpec(): DocumentSpec {
  return {
    ...evenHeaderSpec(),
    theme: { colors: { accent1: '117086' } },
  };
}

describe('Baseline settings part', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 11.3.3
  // @conformance ECMA-376 edition 5, Part 1 § 17.15.3.4
  test(
    'Scenario: the baseline settings part is emitted with compatibilityMode=15',
    async () => {
      let buffer!: Buffer;
      let zipNames!: string[];
      {
        buffer = await generateDocx(plainSpec());
        const zip = await JSZip.loadAsync(buffer);
        zipNames = Object.keys(zip.files);
              }

      expect(zipNames, 'missing word/settings.xml').toContain('word/settings.xml');
      expect(zipNames.filter((name) => name.endsWith('/')), 'wall-clock-stamped directory entries').toEqual([]);

      {
        const contentTypes = (await readZipText(buffer, '[Content_Types].xml'))!;
        // A single content-type Override for the settings part.
        const overrides = contentTypes.split('PartName="/word/settings.xml"').length - 1;
        expect(overrides, 'settings.xml registered more than once').toBe(1);
        expect(contentTypes).toContain('wordprocessingml.settings+xml');

        const rels = parseXml((await readZipText(buffer, 'word/_rels/document.xml.rels'))!);
        const settingsRels = Array.from(rels.getElementsByTagName('Relationship')).filter(
          (r) => r.getAttribute('Target') === 'settings.xml',
        );
        expect(settingsRels, 'settings relationship missing or duplicated').toHaveLength(1);
        expect(settingsRels[0]!.getAttribute('Type')).toContain('/relationships/settings');
      }

      let settingsXml!: string;
      settingsXml = (await readZipText(buffer, 'word/settings.xml'))!;

      {
        const settings = parseXml(settingsXml);
        const compat = settings.getElementsByTagName('w:compat');
        expect(compat, 'missing w:compat').toHaveLength(1);
        const settingEls = Array.from(compat[0]!.getElementsByTagName('w:compatSetting'));
        const compatMode = settingEls.find((el) => el.getAttribute('w:name') === 'compatibilityMode');
        expect(compatMode, 'missing compatibilityMode compatSetting').toBeTruthy();
        expect(compatMode!.getAttribute('w:uri')).toBe('http://schemas.microsoft.com/office/word');
        expect(compatMode!.getAttribute('w:val')).toBe('15');
      }

      {
        const result = await checkGeneratedPackage(buffer);
        expect(result.ok, JSON.stringify(result.issues)).toBe(true);
        const again = await generateDocx(plainSpec());
        expect(again.equals(buffer)).toBe(true);
      }
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 11.3.3
  // @conformance ECMA-376 edition 5, Part 1 § 17.15.3.4
  test(
    'Scenario: conditional even/odd headers still emit alongside the compat block',
    async () => {
      let settingsXml!: string;
      {
        const buffer = await generateDocx(evenHeaderSpec());
        settingsXml = (await readZipText(buffer, 'word/settings.xml'))!;
      }

      {
        const settings = parseXml(settingsXml);
        expect(settings.getElementsByTagName('w:evenAndOddHeaders'), 'missing w:evenAndOddHeaders').toHaveLength(1);
        const compat = settings.getElementsByTagName('w:compat');
        expect(compat, 'missing w:compat').toHaveLength(1);
        const compatMode = Array.from(compat[0]!.getElementsByTagName('w:compatSetting')).find(
          (el) => el.getAttribute('w:name') === 'compatibilityMode',
        );
        expect(compatMode!.getAttribute('w:val')).toBe('15');
      }
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 11.3.3
  // @conformance ECMA-376 edition 5, Part 1 § 17.15.3.4
  test(
    'Scenario: custom-theme settings follow the CT_Settings child sequence',
    async () => {
      let settings!: Document;
      {
        const buffer = await generateDocx(themedEvenHeaderSpec());
        settings = parseXml((await readZipText(buffer, 'word/settings.xml'))!);
      }

      expect(childElements(settings.documentElement!).map((child) => child.localName)).toEqual([
        'evenAndOddHeaders',
        'compat',
        'clrSchemeMapping',
      ]);
    },
  );
});

/**
 * Word renumbers a document's relationships when it saves it, and gives the
 * runs of every part new editing-session ids. An unchanged header or footer
 * then sits in a part that is not the same bytes, under a reference that is
 * not the same id. A section's properties hold its references and
 * `w:sectPrChange` cannot record them, so Reject All keeps the revised
 * reference. That is no difference to a reader when both parts show the same
 * story, and it has to be reported when they do not.
 *
 * The pairs have the same `mc:Ignorable` list, so nothing else marks the two
 * parts as known to differ (`pipeline-header-footer-ignorable-namespaces`).
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.5
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
 * @see https://github.com/UseJunior/safe-docx/issues/1666
 */

import { describe, expect, test } from 'vitest';
import { DocxArchive, OOXML, parseXml } from '@usejunior/docx-core';
import { compareDocuments, type UnrepresentedChange } from '../index.js';
import { buildDocxFromBodyXml, paragraphWithText } from '../testing/ooxml-fixtures.js';
import { effectiveStorySlot, resolveEffectiveStoryBindings } from './effectiveStoryBindings.js';
import { acceptAllChanges, rejectAllChanges } from './trackChangesAcceptorAst.js';

const R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PACKAGE_RELS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const COMPARE_OPTIONS = { author: 'Comparison', date: new Date('2026-12-22T00:00:00Z') };

type Kind = 'header' | 'footer';
type Role = 'default' | 'first' | 'even';
/** `id` and `path` fix what a save would otherwise number for itself. */
interface Story { kind: Kind; role?: Role; text: string; link?: string; id?: string; path?: string }
/** One Word save: the first relationship id it hands out and the session id it stamps on runs. */
interface Save { firstId: number; rsid: string }
const FIRST_SAVE: Save = { firstId: 9, rsid: '00A10001' };
const LATER_SAVE: Save = { firstId: 8, rsid: '00B20002' };

const relationships = (entries: readonly string[]): string =>
  `<Relationships xmlns="${PACKAGE_RELS}">${entries.join('')}</Relationships>`;

/** A document whose sections hold `sections[n].stories`, written by `save`. */
async function build(sections: ReadonlyArray<{ text: string; stories: readonly Story[] }>, save: Save): Promise<Buffer> {
  const parts: Array<{ id: string; path: string; story: Story }> = [];
  const sectionXml = sections.map(({ stories }) => {
    const references = stories.map((story) => {
      const id = story.id ?? `rId${save.firstId + parts.length}`;
      parts.push({ id, path: story.path ?? `${story.kind}${parts.length + 1}.xml`, story });
      return `<w:${story.kind}Reference w:type="${story.role ?? 'default'}" r:id="${id}"/>`;
    });
    const titlePage = stories.some(({ role }) => role === 'first') ? '<w:titlePg/>' : '';
    return `<w:sectPr>${references.join('')}${titlePage}</w:sectPr>`;
  });
  const body = sections.map(({ text }, index) => paragraphWithText(text) +
    (index < sections.length - 1 ? `<w:p><w:pPr>${sectionXml[index]!}</w:pPr></w:p>` : '')).join('');
  const archive = await DocxArchive.load(await buildDocxFromBodyXml(body, [], { namespaces: { r: R_NS } }));
  archive.setDocumentXml((await archive.getDocumentXml()).replace('<w:sectPr/>', sectionXml.at(-1)!));
  archive.setFile('word/_rels/document.xml.rels', relationships(parts.map(({ id, path, story }) =>
    `<Relationship Id="${id}" Type="${R_NS}/${story.kind}" Target="${path}"/>`)));
  for (const { path, story } of parts) {
    const root = story.kind === 'header' ? 'hdr' : 'ftr';
    const run = `<w:r w:rsidR="${save.rsid}"><w:t>${story.text}</w:t></w:r>`;
    archive.setFile(`word/${path}`, `<?xml version="1.0"?><w:${root} xmlns:w="${OOXML.W_NS}" xmlns:r="${R_NS}">` +
      `<w:p>${story.link ? `<w:hyperlink r:id="rId1">${run}</w:hyperlink>` : run}</w:p></w:${root}>`);
    if (story.link) {
      archive.setFile(`word/_rels/${path}.rels`, relationships([
        `<Relationship Id="rId1" Type="${R_NS}/hyperlink" Target="${story.link}" TargetMode="External"/>`]));
    }
  }
  const contentTypes = (await archive.getFile('[Content_Types].xml'))!;
  archive.setFile('[Content_Types].xml', contentTypes.replace('</Types>', parts.map(({ path, story }) =>
    `<Override PartName="/word/${path}" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.${story.kind}+xml"/>`,
  ).join('') + '</Types>'));
  return archive.save();
}

/** What a reader sees in one slot of a section once `project` is applied everywhere. */
async function shown(document: Buffer, project: (xml: string) => string, kind: Kind, role: Role, sectionOrdinal: number): Promise<string | undefined> {
  const archive = await DocxArchive.load(document);
  const bindings = resolveEffectiveStoryBindings({
    documentXml: project(await archive.getDocumentXml()),
    relationshipsXml: await archive.getFile('word/_rels/document.xml.rels'),
  });
  const path = effectiveStorySlot(bindings, { sectionOrdinal, kind, role })?.targetPath;
  const xml = path ? await archive.getFile(path) : null;
  return xml === null ? undefined : parseXml(project(xml)).documentElement!.textContent ?? '';
}

interface Outcome { document: Buffer; insertions: number; deletions: number; listed: UnrepresentedChange[] }
async function compared(original: Buffer, revised: Buffer): Promise<Outcome> {
  const { document, stats, unrepresentedChanges } = await compareDocuments(original, revised, COMPARE_OPTIONS);
  return { document: document as Buffer, insertions: stats.insertions, deletions: stats.deletions, listed: unrepresentedChanges ?? [] };
}

/** What a listed link names: its text and where it led and leads (#2124). */
const NEW_ADDRESS = {
  linkAddresses: [{ text: 'Terms', original: 'https://example.com/one', revised: 'https://example.com/two' }],
};

describe('an unchanged header or footer whose reference a save renumbered (#1666)', () => {
  for (const kind of ['header', 'footer'] as const) {
    for (const [direction, before, after] of [['a later', FIRST_SAVE, LATER_SAVE], ['an earlier', LATER_SAVE, FIRST_SAVE]] as const) {
      // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
      test(`${kind}: only the body edit is reported when the revision is ${direction} save`, async () => {
        const sections = (first: string) => [
          { text: first, stories: [{ kind, text: 'Agreement' }] },
          { text: 'Schedule text.', stories: [{ kind, text: 'Schedule' }] },
        ];
        const { document, insertions, deletions, listed } =
          await compared(await build(sections('Term one.'), before), await build(sections('Term two.'), after));
        expect({ insertions, deletions, listed }).toEqual({ insertions: 1, deletions: 1, listed: [] });
        for (const project of [rejectAllChanges, acceptAllChanges]) {
          expect(await shown(document, project, kind, 'default', 0)).toBe('Agreement');
          expect(await shown(document, project, kind, 'default', 1)).toBe('Schedule');
        }
      });
    }

    // Section 2 of the original shows section 1's story by inheritance.
    // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
    test(`${kind}: nothing is reported when the revision repeats an inherited ${kind} in a part of its own`, async () => {
      const story: Story = { kind, text: 'Agreement' };
      const { insertions, deletions, listed } = await compared(
        await build([{ text: 'One.', stories: [story] }, { text: 'Two.', stories: [] }], FIRST_SAVE),
        await build([{ text: 'One.', stories: [story] }, { text: 'Two.', stories: [story] }], LATER_SAVE));
      expect({ insertions, deletions, listed }).toEqual({ insertions: 0, deletions: 0, listed: [] });
    });

    // Reject All keeps the revised reference and with it the new address. The
    // publication gate accepts a section's references of one kind together,
    // so beside a slot that reads the same the link would pass unseen if it
    // were not named, whether or not its own reference changed.
    for (const role of ['first', 'even'] as const) {
      for (const own of ['renumbered too', 'the same in both'] as const) {
        // @conformance ECMA-376 edition 5, Part 1 § 17.16.22
        // @conformance ECMA-376 edition 5, Part 1 § 17.10.6
        test(`${kind}: a link that leads elsewhere in the ${role}-page ${kind} is listed beside a renumbered one, its reference ${own}`, async () => {
          const section = (link: string, id: string) => [{
            text: 'Body.',
            stories: [
              { kind, text: 'Agreement', id },
              { kind, role, text: 'Terms', link, ...(own === 'the same in both' ? { id: 'rId30' } : {}) },
            ],
          }];
          const { listed } = await compared(
            await build(section('https://example.com/one', 'rId20'), FIRST_SAVE),
            await build(section('https://example.com/two', 'rId21'), LATER_SAVE));
          expect(listed).toEqual([{ scope: kind, kind: 'changed', sectionIndex: 0, role, ...NEW_ADDRESS }]);
        });
      }
    }

    for (const [name, defaultId] of [['is renumbered', undefined], ['has the same reference', 'rId20']] as const) {
      // @conformance ECMA-376 edition 5, Part 1 § 17.16.22
      test(`${kind}: a link that leads elsewhere in one section is listed when another section's ${kind} ${name}`, async () => {
        const sections = (link: string) => [
          { text: 'One.', stories: [{ kind, text: 'Agreement', id: defaultId }] },
          { text: 'Two.', stories: [{ kind, text: 'Terms', link, id: 'rId30' }] },
        ];
        const { listed } = await compared(
          await build(sections('https://example.com/one'), FIRST_SAVE),
          await build(sections('https://example.com/two'), LATER_SAVE));
        expect(listed).toEqual([{ scope: kind, kind: 'changed', sectionIndex: 1, role: 'default', ...NEW_ADDRESS }]);
      });
    }

    // A bookmark named like a relationship id leaves the story unresolved, so
    // the relationships are compared instead, whatever their order in the file.
    for (const [name, address, expected] of [
      ['lists', 'https://example.com/two', [{ scope: kind, kind: 'changed', sectionIndex: 0, role: 'default', ...NEW_ADDRESS }]],
      ['does not list', 'https://example.com/one', []],
    ] as const) {
      // @conformance ECMA-376 edition 5, Part 2 § 6.5.3.4
      test(`${kind}: ${name} a story that cannot be resolved when its link address is ${expected.length ? 'new' : 'unchanged'}`, async () => {
        const unresolved = async (link: string, save: Save, spacing: string) => {
          const archive = await DocxArchive.load(await build([{ text: 'Body.', stories: [{ kind, text: 'Terms', link, id: 'rId30' }] }], save));
          const path = `word/${kind}1.xml`;
          archive.setFile(path, (await archive.getFile(path))!.replace('<w:hyperlink', '<w:bookmarkStart w:id="0" w:name="rId1"/><w:bookmarkEnd w:id="0"/><w:hyperlink'));
          const relationships = `word/_rels/${kind}1.xml.rels`;
          archive.setFile(relationships, (await archive.getFile(relationships))!.replace('<Relationship ', `${spacing}<Relationship `));
          return archive.save();
        };
        const { listed } = await compared(await unresolved('https://example.com/one', FIRST_SAVE, ''), await unresolved(address, LATER_SAVE, '\n'));
        expect(listed).toEqual(expected);
      });
    }

    // The first-page reference is new, and listed; the default one is not.
    // @conformance ECMA-376 edition 5, Part 1 § 17.16.22
    test(`${kind}: a link that leads elsewhere is listed beside an added first-page ${kind}`, async () => {
      const linked = (link: string): Story => ({ kind, text: 'Terms', link, id: 'rId30' });
      const { listed } = await compared(
        await build([{ text: 'Body.', stories: [linked('https://example.com/one')] }], FIRST_SAVE),
        await build([{ text: 'Body.', stories: [linked('https://example.com/two'), { kind, role: 'first', text: 'Cover' }] }], LATER_SAVE));
      expect(listed).toContainEqual({ scope: kind, kind: 'changed', sectionIndex: 0, role: 'default', ...NEW_ADDRESS });
    });

    for (const [name, before, after] of [
      ['relationship id', { id: 'rId30' }, { id: 'rId31' }],
      ['part name', { id: 'rId30', path: `${kind}1.xml` }, { id: 'rId30', path: `${kind}7.xml` }],
    ] as const) {
      // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
      test(`${kind}: nothing is reported when only the ${name} and the session ids changed`, async () => {
        const { insertions, deletions, listed } = await compared(
          await build([{ text: 'Body.', stories: [{ kind, text: 'Agreement', ...before }] }], FIRST_SAVE),
          await build([{ text: 'Body.', stories: [{ kind, text: 'Agreement', ...after }] }], LATER_SAVE));
        expect({ insertions, deletions, listed }).toEqual({ insertions: 0, deletions: 0, listed: [] });
      });
    }

    for (const [name, before, after] of [['added', 2, 3], ['removed', 3, 2]] as const) {
      // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
      test(`${kind}: an unchanged ${kind} is not listed when a section is ${name}`, async () => {
        const sections = (count: number) => Array.from({ length: count }, (_, index) =>
          ({ text: `Section ${index}.`, stories: [{ kind, text: 'Agreement' }] }));
        const { document, listed } = await compared(await build(sections(before), FIRST_SAVE), await build(sections(after), LATER_SAVE));
        expect(listed).toEqual([]);
        for (const [project, count] of [[rejectAllChanges, before], [acceptAllChanges, after]] as const) {
          for (let ordinal = 0; ordinal < count; ordinal++) {
            expect(await shown(document, project, kind, 'default', ordinal)).toBe('Agreement');
          }
        }
      });
    }

    // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
    test(`${kind}: an edit is still tracked`, async () => {
      const section = (text: string) => [{ text: 'Body.', stories: [{ kind, text }] }];
      const { document, insertions, deletions, listed } =
        await compared(await build(section('Draft one'), FIRST_SAVE), await build(section('Draft two'), LATER_SAVE));
      expect({ insertions, deletions, listed }).toEqual({ insertions: 1, deletions: 1, listed: [] });
      expect(await shown(document, rejectAllChanges, kind, 'default', 0)).toBe('Draft one');
      expect(await shown(document, acceptAllChanges, kind, 'default', 0)).toBe('Draft two');
    });
  }
});

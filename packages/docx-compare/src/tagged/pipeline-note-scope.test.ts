/**
 * An `mc:Choice` names the namespaces it requires by prefix, and a reader
 * shows the Choice only when it understands every namespace those prefixes
 * are bound to; otherwise it shows the `mc:Fallback`. Two notes that read the
 * same as written can therefore show different content when a prefix is bound
 * to another namespace. Such notes are not the same note: the comparison
 * treats them as it does any other changed note.
 *
 * White space is decided by scope too. `xml:space` is inherited (XML 1.0
 * §2.10), so a `preserve` on an `mc:Fallback`, a paragraph or the notes part
 * root decides whether a space in a run shows. Two notes whose readings then
 * differ only by such a space are not the same note either.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.11.10
 * @conformance ECMA-376 edition 5, Part 1 § 17.11.14
 * @see https://github.com/UseJunior/safe-docx/issues/1980
 */

import { describe, expect, test } from 'vitest';
import { DocxArchive, OOXML, parseXml } from '@usejunior/docx-core';
import { compareDocuments, type CompareStats } from '../index.js';
import { isUnselectedAlternateContentDescendant, MC_NAMESPACE } from '../markupCompatibility.js';
import { buildDocxWithNoteXml } from '../testing/ooxml-fixtures.js';
import { acceptAllChanges, rejectAllChanges } from './trackChangesAcceptorAst.js';

const W_NS = OOXML.W_NS;
const W14 = OOXML.W14_NS;
const UNRECOGNIZED = 'urn:unrecognized-feature';
const COMPARE_OPTIONS = { author: 'Comparison', date: new Date('2026-12-22T00:00:00Z') };
const BODY = '<w:p><w:r><w:t>Body text.</w:t></w:r></w:p>';
const KINDS = ['footnote', 'endnote'] as const;
type Kind = (typeof KINDS)[number];

/** A paragraph that shows "Choice" when the reader understands what `requires` names, else "Fallback". */
const alternate = (requires: string, declarations = ''): string =>
  `<w:p><w:r><mc:AlternateContent xmlns:mc="${MC_NAMESPACE}"${declarations}>` +
  `<mc:Choice Requires="${requires}"><w:t>Choice</w:t></mc:Choice>` +
  '<mc:Fallback><w:t>Fallback</w:t></mc:Fallback></mc:AlternateContent></w:r></w:p>';

/**
 * An inline picture. A note pair holding one keeps its two definitions
 * rather than being compared in place, so the deleted note keeps its own
 * declarations in the redline.
 */
const PICTURE =
  '<w:p><w:r><w:drawing xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"' +
  ' xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"' +
  ' xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"' +
  ' xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">' +
  '<wp:inline><wp:extent cx="100000" cy="100000"/><wp:docPr id="7" name="Logo"/>' +
  '<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
  '<pic:pic><pic:nvPicPr><pic:cNvPr id="7" name="Logo"/><pic:cNvPicPr/></pic:nvPicPr>' +
  '<pic:blipFill><a:blip r:embed="rIdImage"/></pic:blipFill><pic:spPr/></pic:pic>' +
  '</a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>';

/** A package whose note 1 holds `noteXml`, its notes part root declaring `roots`, with the picture's image part. */
async function notePackage(kind: Kind, noteXml: string, roots: Record<string, string> = {}): Promise<Buffer> {
  const archive = await DocxArchive.load(await buildDocxWithNoteXml(BODY, kind, noteXml, [], roots));
  if (noteXml.includes('rIdImage')) {
    archive.setFile(`word/_rels/${kind}s.xml.rels`,
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
      '<Relationship Id="rIdImage" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image"' +
      ' Target="media/image1.png"/></Relationships>');
    const types = '[Content_Types].xml';
    archive.setFile(types, (await archive.getFile(types))!.replace('</Types>', '<Default Extension="png" ContentType="image/png"/></Types>'));
    archive.setFile('word/media/image1.png', Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));
  }
  return archive.save();
}

/** A reader that understands w14 and nothing newer, as Word 2010 does. */
const W14_READER = {
  isChoiceSatisfiable: (_choice: Element, requires: readonly { namespaceURI: string | null }[]) =>
    requires.every(({ namespaceURI }) => namespaceURI === W14),
};

const elements = (root: Document | Element, name: string): Element[] =>
  Array.from(root.getElementsByTagNameNS(W_NS, name));

/** The note a package's single reference cites. */
async function citedNote(archive: DocxArchive, kind: Kind, project: (xml: string) => string): Promise<Element> {
  const references = elements(parseXml(project(await archive.getDocumentXml())), `${kind}Reference`);
  expect(references).toHaveLength(1);
  const id = references[0]!.getAttributeNS(W_NS, 'id');
  const notes = elements(parseXml(project((await archive.getFile(`word/${kind}s.xml`))!)), kind)
    .filter((note) => note.getAttributeNS(W_NS, 'id') === id);
  expect(notes).toHaveLength(1);
  return notes[0]!;
}

/** The Choice or Fallback text the note that a package's single reference cites shows. */
async function citedBranch(archive: DocxArchive, kind: Kind, project: (xml: string) => string = (xml) => xml): Promise<string> {
  return elements(await citedNote(archive, kind, project), 't')
    .filter((text) => !isUnselectedAlternateContentDescendant(text, W14_READER))
    .map((text) => text.textContent ?? '')
    .filter((text) => text === 'Choice' || text === 'Fallback')
    .join('');
}

const nonZeroStatistics = (stats: CompareStats): Record<string, number> =>
  Object.fromEntries(Object.entries(stats).filter(([, value]) => typeof value === 'number' && value !== 0));

async function compareNotes(kind: Kind, original: Buffer, revised: Buffer) {
  const result = await compareDocuments(original, revised, COMPARE_OPTIONS);
  const archive = await DocxArchive.load(result.document);
  return {
    statistics: nonZeroStatistics(result.stats),
    listed: result.unrepresentedChanges ?? [],
    reject: await citedBranch(archive, kind, rejectAllChanges),
    accept: await citedBranch(archive, kind, acceptAllChanges),
    references: elements(parseXml(await archive.getDocumentXml()), `${kind}Reference`)
      .map((reference) => reference.getAttributeNS(W_NS, 'id')),
  };
}

/** `document` with its note renumbered from 1 to 2. */
async function renumbered(kind: Kind, document: Buffer): Promise<Buffer> {
  const archive = await DocxArchive.load(document);
  archive.setDocumentXml((await archive.getDocumentXml()).replace(`<w:${kind}Reference w:id="1"/>`, `<w:${kind}Reference w:id="2"/>`));
  const part = `word/${kind}s.xml`;
  archive.setFile(part, (await archive.getFile(part))!.replace(`<w:${kind} w:id="1">`, `<w:${kind} w:id="2">`));
  return archive.save();
}

describe('a note whose Choice requires a prefix bound to another namespace is not the same note', () => {
  for (const kind of KINDS) {
    // The first review's reproduction: the binding is on mc:AlternateContent.
    // @conformance ECMA-376 edition 5, Part 1 § 17.11.10
    test(`${kind}: bound on mc:AlternateContent, Reject All shows the original's branch and Accept All the revised's`, async () => {
      const outcome = await compareNotes(kind,
        await notePackage(kind, alternate('feat', ` xmlns:feat="${W14}"`) + PICTURE),
        await notePackage(kind, alternate('feat', ` xmlns:feat="${UNRECOGNIZED}"`) + PICTURE));
      expect(outcome.statistics).not.toEqual({});
      expect({ listed: outcome.listed, reject: outcome.reject, accept: outcome.accept })
        .toEqual({ listed: [], reject: 'Choice', accept: 'Fallback' });
    });

    // Word declares prefixes on the notes part root. The separate deleted
    // definition is then read under the revised root, so Reject All shows
    // the Fallback, as on main (see the PR's Not covered); the note is still
    // not taken as unchanged.
    // @conformance ECMA-376 edition 5, Part 1 § 17.11.10
    test(`${kind}: bound on the notes part root, the note is counted as replaced`, async () => {
      const outcome = await compareNotes(kind,
        await notePackage(kind, alternate('feat') + PICTURE, { feat: W14 }),
        await notePackage(kind, alternate('feat') + PICTURE, { feat: UNRECOGNIZED }));
      expect(outcome.statistics).toMatchObject({ insertions: 1, deletions: 1 });
      expect(outcome.accept).toBe('Fallback');
    });

    // Another prefix spelling for the same namespace is the same note.
    // @conformance ECMA-376 edition 5, Part 1 § 17.11.10
    test(`${kind}: the same namespace under another prefix is the same note`, async () => {
      const outcome = await compareNotes(kind,
        await notePackage(kind, alternate('a') + PICTURE, { a: W14 }),
        await notePackage(kind, alternate('b') + PICTURE, { b: W14 }));
      expect(outcome).toEqual({ statistics: {}, listed: [], reject: 'Choice', accept: 'Choice', references: ['1'] });
    });

    // A note renumbered by the revision is compared in place with a copy of
    // the original definition; the copy must still read by its part's root.
    // @conformance ECMA-376 edition 5, Part 1 § 17.11.10
    test(`${kind}: a renumbered note under another prefix for the same namespace is unchanged`, async () => {
      const outcome = await compareNotes(kind,
        await notePackage(kind, alternate('a'), { a: W14 }),
        await renumbered(kind, await notePackage(kind, alternate('b'), { b: W14 })));
      expect({ listed: outcome.listed, reject: outcome.reject, accept: outcome.accept })
        .toEqual({ listed: [], reject: 'Choice', accept: 'Choice' });
    });

    // The xml prefix is bound whether or not a document declares it
    // (Namespaces in XML §3), though a DOM lookup finds it only when declared.
    // @conformance ECMA-376 edition 5, Part 1 § 17.11.10
    test(`${kind}: the xml prefix names the same namespace declared or not`, async () => {
      const mustUnderstand = (declaration: string): string =>
        alternate('feat', ` xmlns:feat="${W14}" mc:MustUnderstand="xml"${declaration}`);
      const outcome = await compareNotes(kind,
        await notePackage(kind, mustUnderstand('')),
        await notePackage(kind, mustUnderstand(' xmlns:xml="http://www.w3.org/XML/1998/namespace"')));
      expect(outcome).toEqual({ statistics: {}, listed: [], reject: 'Choice', accept: 'Choice', references: ['1'] });
    });
  }
});

const XML_NS = 'http://www.w3.org/XML/1998/namespace';

/**
 * The text the note that a package's single reference cites shows: the
 * selected branch of each `mc:AlternateContent`, and white space at either
 * end of a `w:t` only where the nearest `xml:space` on it or an ancestor is
 * `preserve`.
 */
async function citedText(archive: DocxArchive, kind: Kind, project: (xml: string) => string = (xml) => xml): Promise<string> {
  return elements(await citedNote(archive, kind, project), 't')
    .filter((text) => !isUnselectedAlternateContentDescendant(text, W14_READER))
    .map((text) => {
      let node: Node | null = text;
      while (node && node.nodeType === 1 && !(node as Element).hasAttributeNS(XML_NS, 'space')) node = node.parentNode;
      const preserved = node?.nodeType === 1 && (node as Element).getAttributeNS(XML_NS, 'space') === 'preserve';
      const shown = text.textContent ?? '';
      return preserved ? shown : shown.replace(/^[ \t\r\n]+|[ \t\r\n]+$/gu, '');
    })
    .join('');
}

/** `notePackage` with `xml:space="preserve"` on its notes part root. */
async function preservedOnRoot(kind: Kind, noteXml: string): Promise<Buffer> {
  const archive = await DocxArchive.load(await notePackage(kind, noteXml));
  const part = `word/${kind}s.xml`;
  archive.setFile(part, (await archive.getFile(part))!.replace(`<w:${kind}s `, `<w:${kind}s xml:space="preserve" `));
  return archive.save();
}

/** "A" and " B" as two runs; the second's leading space shows only where white space is preserved. */
const A_SPACE_B = '<w:r><w:t>A</w:t></w:r><w:r><w:t> B</w:t></w:r>';
/** "A" and " B", the second set to drop its leading space whatever it inherits. */
const A_B = '<w:r><w:t>A</w:t></w:r><w:r><w:t xml:space="default"> B</w:t></w:r>';

/** `runs` in an mc:Fallback that preserves white space, under a Choice no reader understands. */
const preservingFallback = (runs: string): string =>
  `<w:p><mc:AlternateContent xmlns:mc="${MC_NAMESPACE}" xmlns:feat="${UNRECOGNIZED}">` +
  '<mc:Choice Requires="feat"><w:r><w:t>Choice</w:t></w:r></mc:Choice>' +
  `<mc:Fallback xml:space="preserve">${runs}</mc:Fallback></mc:AlternateContent></w:p>`;

/**
 * Where a scope preserves white space. With a picture the note keeps its two
 * definitions (the collision pass decides); without one it is compared in
 * place (the in-place shortcut decides).
 */
const SPACE_SCOPES: readonly { name: string; build: (kind: Kind, runs: string, picture: string) => Promise<Buffer> }[] = [
  { name: 'an mc:Fallback around the runs', build: (kind, runs, picture) => notePackage(kind, preservingFallback(runs) + picture) },
  { name: 'the paragraph', build: (kind, runs, picture) => notePackage(kind, `<w:p xml:space="preserve">${runs}</w:p>` + picture) },
  { name: 'the notes part root', build: (kind, runs, picture) => preservedOnRoot(kind, `<w:p>${runs}</w:p>` + picture) },
];

describe('a note whose space shows only by an inherited xml:space is not the same note', () => {
  for (const kind of KINDS) {
    for (const scope of SPACE_SCOPES) {
      for (const picture of [PICTURE, '']) {
        // @conformance ECMA-376 edition 5, Part 1 § 17.11.10
        test(`${kind}: preserved on ${scope.name}${picture ? ' with a picture' : ''}, Reject All shows "A B" and Accept All "AB"`, async () => {
          const original = await scope.build(kind, A_SPACE_B, picture);
          const revised = await scope.build(kind, A_B, picture);
          const result = await compareDocuments(original, revised, COMPARE_OPTIONS);
          const archive = await DocxArchive.load(result.document);
          expect(nonZeroStatistics(result.stats)).not.toEqual({});
          expect({
            original: await citedText(await DocxArchive.load(original), kind),
            revised: await citedText(await DocxArchive.load(revised), kind),
            reject: await citedText(archive, kind, rejectAllChanges),
            accept: await citedText(archive, kind, acceptAllChanges),
          }).toEqual({ original: 'A B', revised: 'AB', reject: 'A B', accept: 'AB' });
        });
      }
    }

    // A part root that preserves white space on one side only. The redline
    // has one notes part root, the revised one, so Reject All cannot show a
    // space only the original root preserved; the note is still counted as
    // changed, not taken as the same note.
    for (const preservedSide of ['original', 'revised'] as const) {
      // @conformance ECMA-376 edition 5, Part 1 § 17.11.10
      // @conformance ECMA-376 edition 5, Part 1 § 17.11.15
      test(`${kind}: a renumbered note whose ${preservedSide} part root alone preserves white space is changed`, async () => {
        const note = `<w:p>${A_SPACE_B}</w:p>`;
        const build = (side: 'original' | 'revised') =>
          side === preservedSide ? preservedOnRoot(kind, note) : notePackage(kind, note);
        const original = await build('original');
        const revised = await renumbered(kind, await build('revised'));
        const result = await compareDocuments(original, revised, COMPARE_OPTIONS);
        const archive = await DocxArchive.load(result.document);
        expect(nonZeroStatistics(result.stats)).not.toEqual({});
        expect(await citedText(archive, kind, acceptAllChanges)).toBe(await citedText(await DocxArchive.load(revised), kind));
      });
    }

    // xml:space on a text element is read by the note's own reading, so it
    // does not keep two identical notes from being the same note.
    for (const picture of [PICTURE, '']) {
      // @conformance ECMA-376 edition 5, Part 1 § 17.11.10
      test(`${kind}: preserved on w:t only, identical notes${picture ? ' with a picture' : ''} are the same note`, async () => {
        const note = '<w:p><w:r><w:t>A</w:t></w:r><w:r><w:t xml:space="preserve"> B</w:t></w:r></w:p>' + picture;
        const outcome = await compareNotes(kind, await notePackage(kind, note), await notePackage(kind, note));
        expect({ statistics: outcome.statistics, listed: outcome.listed, references: outcome.references })
          .toEqual({ statistics: {}, listed: [], references: ['1'] });
      });
    }
  }
});

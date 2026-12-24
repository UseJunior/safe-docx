import { DocxArchive, OOXML, parseXml, posix } from '@usejunior/docx-core';
import { buildDocxWithAncillaryParts } from '@usejunior/docx-core/testing';
import { describe, expect, test } from 'vitest';
import { compareDocuments } from '../index.js';
import { acceptAllChanges, rejectAllChanges } from './trackChangesAcceptorAst.js';

const PLACES = [
  'body', 'body text box', 'header', 'header text box', 'footer', 'footnote',
  'footnote stored elsewhere', 'header text box stored elsewhere',
] as const;
type Place = typeof PLACES[number];
type LinkKind = 'text' | 'picture';
const CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.';
/** Where the inputs keep the story. The redline has footnotes at the usual path. */
const PART: Record<Place, string> = {
  'body': 'word/document.xml', 'body text box': 'word/document.xml',
  'header': 'word/header1.xml', 'header text box': 'word/header1.xml', 'footer': 'word/footer1.xml', 'footnote': 'word/footnotes.xml',
  'footnote stored elsewhere': 'word/notes/footnotes.xml', 'header text box stored elsewhere': 'parts/header1.xml',
};
const OUTPUT_PART: Record<Place, string> = { ...PART, 'footnote stored elsewhere': 'word/footnotes.xml' };
const relationshipsOf = (part: string) => `${posix.dirname(part)}/_rels/${posix.basename(part)}.rels`;
const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;

function linkMarkup(kind: LinkKind): string {
  return kind === 'text'
    ? `<w:hyperlink r:id="rIdLink">${run('see there')}</w:hyperlink>`
    : '<w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">'
      + '<wp:extent cx="9525" cy="9525"/><wp:docPr id="1" name="Picture 1">'
      + '<a:hlinkClick xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" r:id="rIdLink"/></wp:docPr></wp:inline></w:drawing></w:r>';
}

/** A document whose one link, in `place`, is a relationship with the given target. */
async function linked(place: Place, kind: LinkKind, target: string, word: string): Promise<Buffer> {
  const boxed = place.includes('text box');
  const content = `<w:p>${run(`${word} text `)}${linkMarkup(kind)}</w:p>`;
  const story = boxed
    ? `<w:p><w:r><w:pict><v:shape xmlns:v="urn:schemas-microsoft-com:vml" id="box1"><v:textbox><w:txbxContent>${content}</w:txbxContent></v:textbox></v:shape></w:pict></w:r></w:p>`
    : content;
  const targetMode = target.startsWith('#') ? '' : ' TargetMode="External"';
  const namespaces = `xmlns:w="${OOXML.W_NS}" xmlns:r="${OOXML.R_NS}"`;
  const part = PART[place];
  const roots: Record<string, [string, string]> = { header1: ['hdr', 'header'], footer1: ['ftr', 'footer'], footnotes: ['footnotes', 'footnotes'] };
  const own = Object.entries(roots).find(([name]) => posix.basename(part) === `${name}.xml`);
  const type = own?.[1][1];
  const inner = type === 'footnotes'
    ? '<w:footnote w:type="separator" w:id="-1"><w:p><w:r><w:separator/></w:r></w:p></w:footnote>'
      + `<w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:r><w:continuationSeparator/></w:r></w:p></w:footnote><w:footnote w:id="1">${story}</w:footnote>`
    : story;
  return buildDocxWithAncillaryParts({
    bodyXml: `<w:p>${run('Body')}${type === 'footnotes' ? '<w:r><w:footnoteReference w:id="1"/></w:r>' : ''}</w:p>`
      + `<w:p><w:bookmarkStart w:id="7" w:name="bmk1"/>${run('Target')}<w:bookmarkEnd w:id="7"/></w:p>${own ? '' : story}<w:p>${run('End')}</w:p>`,
    sectPrXml: type === 'header' || type === 'footer'
      ? `<w:sectPr><w:${type}Reference w:type="default" r:id="rIdPart"/></w:sectPr>` : '<w:sectPr/>',
    relationships: own
      ? [{ id: 'rIdPart', type: `${OOXML.R_NS}/${type}`, target: `/${part}` }]
      : [{ id: 'rIdLink', type: `${OOXML.R_NS}/hyperlink`, target, ...(targetMode ? { targetMode: 'External' as const } : {}) }],
    parts: own ? [
      { path: part, contentType: `${CONTENT_TYPE}${type}+xml`, xml: `<w:${own[1][0]} ${namespaces}>${inner}</w:${own[1][0]}>` },
      {
        path: relationshipsOf(part),
        contentType: 'application/vnd.openxmlformats-package.relationships+xml',
        xml: `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">`
          + `<Relationship Id="rIdLink" Type="${OOXML.R_NS}/hyperlink" Target="${target}"${targetMode}/></Relationships>`,
      },
    ] : [],
  });
}

/** Where each link in a story leads once every change is accepted or rejected, and the story's text. */
async function answered(document: Buffer, place: Place, side: 'accept' | 'reject'): Promise<{ links: string[]; text: string }> {
  const archive = await DocxArchive.load(document);
  const xml = (await archive.getFile(OUTPUT_PART[place]))!;
  const story = parseXml(side === 'accept' ? acceptAllChanges(xml) : rejectAllChanges(xml));
  const relationships = parseXml((await archive.getFile(relationshipsOf(OUTPUT_PART[place])))!);
  const targets = new Map(Array.from(relationships.getElementsByTagName('Relationship'))
    .map((relationship) => [relationship.getAttribute('Id')!, relationship.getAttribute('Target')!]));
  const references = [
    ...Array.from(story.getElementsByTagNameNS(OOXML.W_NS, 'hyperlink')),
    ...Array.from(story.getElementsByTagNameNS('http://schemas.openxmlformats.org/drawingml/2006/main', 'hlinkClick')),
  ];
  const text = Array.from(story.getElementsByTagNameNS(OOXML.W_NS, 't')).map((element) => element.textContent).join('');
  return { links: references.map((element) => targets.get(element.getAttributeNS(OOXML.R_NS, 'id')!)!), text };
}

/**
 * A relationship target `#name` leads to a bookmark in the same document. It
 * was resolved as the path of a part, which may not hold `#`, so comparing any
 * document with such a link ended in an internal error (#2079).
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.22
 */
describe('comparing documents with a link to a bookmark stored as a relationship', () => {
  for (const place of PLACES) for (const kind of ['text', 'picture'] as const) for (const next of ['#bmk1', '#bmk2']) {
    test(`${place}, on ${kind}: ${next === '#bmk1' ? 'the link stays' : 'the link leads to another bookmark'}`, async () => {
      const outcome = async (from: string, to: string) => {
        const [original, revised] = [await linked(place, kind, from, 'Old'), await linked(place, kind, to, 'New')];
        const result = await compareDocuments(original, revised, { errorDetail: 'full' });
        return {
          accepted: await answered(result.document, place, 'accept'), rejected: await answered(result.document, place, 'reject'),
          listed: result.unrepresentedChanges ?? [], insertions: result.stats.insertions, deletions: result.stats.deletions,
        };
      };
      const result = await outcome('#bmk1', next);
      expect(result.accepted.links).toEqual([next]);
      expect(result.accepted.text).toContain('New text ');
      // A header or footer whose own link changes is listed whole, not tracked.
      if ((place === 'header' || place === 'footer') && next !== '#bmk1') {
        expect(result.listed).toMatchObject([{ scope: place, kind: 'changed' }]);
      } else {
        expect(result.listed).toEqual([]);
        expect(result.rejected.links).toEqual(['#bmk1']);
        expect(result.rejected.text).toContain('Old text ');
      }
      // The same documents with an external address in the link come out alike.
      const external = await outcome('https://example.com/1', next === '#bmk1' ? 'https://example.com/1' : 'https://example.com/2');
      expect(result.listed.map(({ scope }) => scope)).toEqual(external.listed.map(({ scope }) => scope));
      expect([result.insertions, result.deletions]).toEqual([external.insertions, external.deletions]);
    });
  }
});

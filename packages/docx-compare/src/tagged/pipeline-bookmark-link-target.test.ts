import { DocxArchive, OOXML, parseXml, posix } from '@usejunior/docx-core';
import { buildDocxWithAncillaryParts } from '@usejunior/docx-core/testing';
import { describe, expect, test } from 'vitest';
import { compareDocuments } from '../index.js';
import { alignRenumberedNoteIds } from './noteRenumberAlignment.js';
import { acceptAllChanges, rejectAllChanges } from './trackChangesAcceptorAst.js';

const PLACES = [
  'body', 'body text box', 'header', 'header text box', 'footer', 'footnote',
  'footnote stored elsewhere', 'header text box stored elsewhere',
] as const;
type Place = typeof PLACES[number];
type LinkKind = 'text' | 'picture';
const CHART = 'http://schemas.openxmlformats.org/drawingml/2006/chart';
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

/** Two footnotes, each with one link stored as a relationship. */
function noted(ids: [number, number], targets: [string, string]): Promise<Buffer> {
  const mode = targets[0].startsWith('#') ? '' : ' TargetMode="External"';
  const note = (id: number, link: string) => `<w:footnote w:id="${id}"><w:p>${run(`Note ${link} `)}<w:hyperlink r:id="${link}">${run('see there')}</w:hyperlink></w:p></w:footnote>`;
  return buildDocxWithAncillaryParts({
    bodyXml: ids.map((id) => `<w:p>${run('Body')}<w:r><w:footnoteReference w:id="${id}"/></w:r></w:p>`).join(''),
    sectPrXml: '<w:sectPr/>',
    relationships: [{ id: 'rIdPart', type: `${OOXML.R_NS}/footnotes`, target: 'footnotes.xml' }],
    parts: [
      { path: 'word/footnotes.xml', contentType: `${CONTENT_TYPE}footnotes+xml`, xml: `<w:footnotes xmlns:w="${OOXML.W_NS}" xmlns:r="${OOXML.R_NS}">${note(ids[0], 'rIdA')}${note(ids[1], 'rIdB')}</w:footnotes>` },
      {
        path: relationshipsOf('word/footnotes.xml'),
        contentType: 'application/vnd.openxmlformats-package.relationships+xml',
        xml: '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
          + ['rIdA', 'rIdB'].map((id, index) => `<Relationship Id="${id}" Type="${OOXML.R_NS}/hyperlink" Target="${targets[index]}"${mode}/>`).join('') + '</Relationships>',
      },
    ],
  });
}

/**
 * A relationship target `#name` leads to a bookmark in the same document. It
 * was resolved as the path of a part, which may not hold `#`, so comparing any
 * document with such a link ended in an internal error (#2079).
 * After Accept All and Reject All each link must lead where its relationship says.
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

  // The redline holds a moved bookmark twice, so the original's copy gets
  // another name. Most of 60 unchanged paragraphs are set aside first.
  for (const [kind, unchanged, mode] of [
    ['text', 6, undefined], ['text', 60, undefined], ['text', 6, 'External'], ['picture', 6, undefined], ['picture', 60, undefined],
  ] as const) {
    test(`on ${kind}, ${unchanged} unchanged paragraphs${mode ? `, TargetMode="${mode}"` : ''}: the link follows its bookmark when the paragraph moves`, async () => {
      const moved = `<w:p><w:bookmarkStart w:id="7" w:name="bmk1"/>${run('Alpha beta gamma delta original heading')}<w:bookmarkEnd w:id="7"/></w:p>`;
      const stable = Array.from({ length: unchanged }, (_, index) =>
        `<w:p>${run(`Paragraph ${index} stays the same.`)}${index === unchanged - 3 ? linkMarkup(kind) : ''}</w:p>`).join('');
      const build = (bodyXml: string) => buildDocxWithAncillaryParts({
        bodyXml, sectPrXml: '<w:sectPr/>', relationships: [{ id: 'rIdLink', type: `${OOXML.R_NS}/hyperlink`, target: '#bmk1', ...(mode ? { targetMode: mode } : {}) }], parts: [],
      });
      const [original, revised] = [await build(moved + stable), await build(stable + moved)];
      // The opt-in check still refuses every picture with such a link, moved or not (#2062).
      const { document } = await compareDocuments(original, revised, { errorDetail: 'full', revisionFidelity: kind === 'text' });
      const xml = (await (await DocxArchive.load(document)).getFile('word/document.xml'))!;
      for (const [side, resolve] of [['accept', acceptAllChanges], ['reject', rejectAllChanges]] as const) {
        const bookmarks = Array.from(parseXml(resolve(xml)).getElementsByTagNameNS(OOXML.W_NS, 'bookmarkStart'))
          .map((start) => `#${start.getAttributeNS(OOXML.W_NS, 'name')}`);
        expect(bookmarks, side).toHaveLength(1);
        expect((await answered(document, 'body', side)).links, side).toEqual(bookmarks);
      }
    });
  }

  test('notes that only get new numbers count as unchanged, as with external addresses', async () => {
    for (const targets of [['#bmk1', '#bmk2'], ['https://example.com/1', 'https://example.com/2']] as [string, string][]) {
      const { stats } = await compareDocuments(await noted([1, 2], targets), await noted([5, 9], targets), { errorDetail: 'full' });
      expect([stats.insertions, stats.deletions], targets[0]).toEqual([0, 0]);
    }
  });

  test('notes whose link leads to a part, or has no relationship, are not taken for renumbered ones', async () => {
    const renumbered = async (change: (relationships: string) => string): Promise<boolean> => {
      const [original, revised] = await Promise.all(([[1, 2], [5, 9]] as [number, number][]).map(async (ids) => {
        const archive = await DocxArchive.load(await noted(ids, ['#bmk1', '#bmk2']));
        const path = relationshipsOf('word/footnotes.xml');
        archive.setFile(path, change((await archive.getFile(path))!));
        return archive;
      }));
      const before = await original!.getFile('word/footnotes.xml');
      await alignRenumberedNoteIds(original!, revised!);
      return await original!.getFile('word/footnotes.xml') !== before;
    };
    expect(await renumbered((relationships) => relationships)).toBe(true);
    for (const change of [
      (relationships: string) => relationships.replace(/#bmk/gu, 'part'),
      (relationships: string) => relationships.replace(/Id="rId/gu, 'Id="other'),
      (relationships: string) => relationships.replace(/ Target="[^"]*"/gu, ''),
    ]) expect(await renumbered(change), change.toString()).toBe(false);
  });

  test('a chart whose own link leads to a bookmark: accept and reject give the right chart', async () => {
    const charted = (target: string) => {
      const mode = target.startsWith('#') ? '' : ' TargetMode="External"';
      return buildDocxWithAncillaryParts({
        bodyXml: `<w:p>${run('Before')}</w:p><w:p><w:r><w:drawing><wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">`
          + '<wp:extent cx="9525" cy="9525"/><wp:docPr id="1" name="Chart 1"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">'
          + `<a:graphicData uri="${CHART}"><c:chart xmlns:c="${CHART}" r:id="rIdChart"/></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`,
        sectPrXml: '<w:sectPr/>',
        relationships: [{ id: 'rIdChart', type: `${OOXML.R_NS}/chart`, target: 'charts/chart1.xml' }],
        parts: [
          { path: 'word/charts/chart1.xml', contentType: 'application/vnd.openxmlformats-officedocument.drawingml.chart+xml', xml: `<c:chartSpace xmlns:c="${CHART}" xmlns:r="${OOXML.R_NS}"/>` },
          {
            path: 'word/charts/_rels/chart1.xml.rels', contentType: 'application/vnd.openxmlformats-package.relationships+xml',
            xml: `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdLink" Type="${OOXML.R_NS}/hyperlink" Target="${target}"${mode}/></Relationships>`,
          },
        ],
      });
    };
    /** Where the link of the chart that is left leads. */
    const leads = async (document: Buffer, resolve: (xml: string) => string) => {
      const archive = await DocxArchive.load(document);
      const chart = parseXml(resolve((await archive.getFile('word/document.xml'))!)).getElementsByTagNameNS(CHART, 'chart').item(0)!;
      const target = async (rels: string, id: string) => Array.from(parseXml((await archive.getFile(rels))!).getElementsByTagName('Relationship'))
        .find((relationship) => relationship.getAttribute('Id') === id)!.getAttribute('Target')!;
      const part = await target('word/_rels/document.xml.rels', chart.getAttributeNS(OOXML.R_NS, 'id')!);
      return target(relationshipsOf(posix.join('word', part)), 'rIdLink');
    };
    for (const [from, to] of [['#bmk1', '#bmk1'], ['#bmk1', '#bmk2'], ['https://example.com/1', 'https://example.com/2']] as const) {
      const { document } = await compareDocuments(await charted(from), await charted(to), { errorDetail: 'full' });
      expect([await leads(document, rejectAllChanges), await leads(document, acceptAllChanges)]).toEqual([from, to]);
    }
  });
});

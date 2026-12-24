import { DocxArchive, OOXML, parseXml } from '@usejunior/docx-core';
import { buildDocxWithAncillaryParts } from '@usejunior/docx-core/testing';
import { describe, expect, test } from 'vitest';
import { compareDocuments } from '../index.js';
import { acceptAllChanges, rejectAllChanges } from './trackChangesAcceptorAst.js';

const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const char = (type: string) => `<w:r><w:fldChar w:fldCharType="${type}"/></w:r>`;
const REFERENCES = {
  'a REF field': `${char('begin')}<w:r><w:instrText xml:space="preserve"> REF _Ref100 \\h </w:instrText></w:r>${char('separate')}${run('Liability')}${char('end')}`,
  'a REF field in one element': `<w:fldSimple w:instr=" REF _Ref100 \\h ">${run('Liability')}</w:fldSimple>`,
  'a link by anchor': `<w:hyperlink w:anchor="_Ref100">${run('Liability')}</w:hyperlink>`,
  'a link by relationship': `<w:hyperlink r:id="rIdLink">${run('Liability')}</w:hyperlink>`,
};
type Kind = 'footnote' | 'endnote';

/** Unchanged paragraphs, one of which cites a note that refers to the heading, with the heading before or after them. */
async function cited(kind: Kind, reference: string, options: { headingFirst: boolean; paragraphs: number; note?: string }): Promise<Buffer> {
  const heading = `<w:p><w:bookmarkStart w:id="1" w:name="_Ref100"/>${run('Limitation of liability')}<w:bookmarkEnd w:id="1"/></w:p>`;
  const others = Array.from({ length: options.paragraphs }, (_, index) =>
    `<w:p>${run(`Paragraph ${index} stays the same.`)}${index === 3 ? `<w:r><w:${kind}Reference w:id="1"/></w:r>` : ''}</w:p>`).join('');
  return buildDocxWithAncillaryParts({
    bodyXml: options.headingFirst ? heading + others : others + heading,
    sectPrXml: '<w:sectPr/>',
    relationships: [{ id: 'rIdN', type: `${OOXML.R_NS}/${kind}s`, target: `${kind}s.xml` }],
    parts: [{
      path: `word/${kind}s.xml`,
      contentType: `application/vnd.openxmlformats-officedocument.wordprocessingml.${kind}s+xml`,
      xml: `<w:${kind}s xmlns:w="${OOXML.W_NS}" xmlns:r="${OOXML.R_NS}"><w:${kind} w:id="1"><w:p><w:r><w:${kind}Ref/></w:r>`
        + `${run(options.note ?? ' See ')}${reference}${run(' for the cap.')}</w:p></w:${kind}></w:${kind}s>`,
    }, {
      path: `word/_rels/${kind}s.xml.rels`,
      contentType: 'application/vnd.openxmlformats-package.relationships+xml',
      xml: '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
        + `<Relationship Id="rIdLink" Type="${OOXML.R_NS}/hyperlink" Target="#_Ref100"/></Relationships>`,
    }],
  });
}

/** The heading's bookmark, the bookmark the cited note refers to, and the note's text, on one side. */
async function read(document: Buffer, kind: Kind, resolve: (xml: string) => string) {
  const archive = await DocxArchive.load(document);
  const story = async (path: string) => parseXml(resolve((await archive.getFile(path))!));
  const all = (parent: Document | Element, name: string) => Array.from(parent.getElementsByTagNameNS(OOXML.W_NS, name));
  const body = await story('word/document.xml');
  const ids = all(body, `${kind}Reference`).map((element) => element.getAttributeNS(OOXML.W_NS, 'id'));
  const notes = all(await story(`word/${kind}s.xml`), kind).filter((note) => ids.includes(note.getAttributeNS(OOXML.W_NS, 'id')));
  const targets = new Map(Array.from(parseXml((await archive.getFile(`word/_rels/${kind}s.xml.rels`))!).getElementsByTagName('Relationship'))
    .map((relationship) => [relationship.getAttribute('Id'), relationship.getAttribute('Target')!.slice(1)]));
  return {
    bookmarks: all(body, 'bookmarkStart').map((start) => start.getAttributeNS(OOXML.W_NS, 'name')!),
    references: notes.flatMap((note) => [
      ...all(note, 'instrText').map((instruction) => instruction.textContent!.trim().split(' ')[1]!),
      ...all(note, 'fldSimple').map((field) => field.getAttributeNS(OOXML.W_NS, 'instr')!.trim().split(' ')[1]!),
      ...all(note, 'hyperlink').filter((link) => link.textContent)
        .map((link) => link.getAttributeNS(OOXML.W_NS, 'anchor') || targets.get(link.getAttributeNS(OOXML.R_NS, 'id'))!),
    ]),
    text: notes.map((note) => all(note, 't').map((element) => element.textContent).join('')),
  };
}

/**
 * The redline holds a moved paragraph twice, so the original's bookmark gets a
 * new name. A note that refers to it was compared before that, and kept only
 * the revised name: after Reject All its cross-reference led nowhere (#2086).
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.5.45
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.22
 */
describe('a note that refers to a paragraph that moves', () => {
  for (const kind of ['footnote', 'endnote'] as const) for (const [name, reference] of Object.entries(REFERENCES)) {
    for (const [paragraphs, note] of [[6, ' See '], [60, ' See '], [6, ' Now see ']] as const) {
      test(`${kind}, ${name}, ${paragraphs} other paragraphs, ${note === ' See ' ? 'text unchanged' : 'text edited'}: leads to the paragraph on both sides`, async () => {
        const original = await cited(kind, reference, { headingFirst: true, paragraphs });
        const revised = await cited(kind, reference, { headingFirst: false, paragraphs, note });
        const { document, unrepresentedChanges } = await compareDocuments(original, revised, { errorDetail: 'full' });
        expect(unrepresentedChanges ?? []).toEqual([]);
        for (const [side, resolve, before] of [['accept', acceptAllChanges, note], ['reject', rejectAllChanges, ' See ']] as const) {
          const result = await read(document, kind, resolve);
          expect(result.bookmarks, side).toHaveLength(1);
          expect(result.references, side).toEqual(result.bookmarks);
          expect(result.text, side).toEqual([`${before}Liability for the cap.`]);
        }
      });
    }
  }

  test('a note without such a reference is not touched', async () => {
    const pair = await Promise.all([true, false].map((headingFirst) => cited('footnote', run('clause 5'), { headingFirst, paragraphs: 6 })));
    const { document } = await compareDocuments(pair[0]!, pair[1]!, { errorDetail: 'full' });
    expect(await (await DocxArchive.load(document)).getFile('word/footnotes.xml')).not.toMatch(/<w:(ins|del)\b/);
  });
});

const HEADING = `<w:p><w:bookmarkStart w:id="1" w:name="_Ref100"/>${run('Limitation of liability')}<w:bookmarkEnd w:id="1"/></w:p>`;
const OTHERS = Array.from({ length: 6 }, (_, index) => `<w:p>${run(`Paragraph ${index} stays the same.`)}</w:p>`).join('');
const HYPERLINK_RELATIONSHIPS = '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
  + `<Relationship Id="rIdLink" Type="${OOXML.R_NS}/hyperlink" Target="#_Ref100"/></Relationships>`;
type Story = { path: string; kind: 'header' | 'footer' | 'comments'; content: string };

function storied(bodyXml: string, stories: Story[], sectPrXml: string): Promise<Buffer> {
  return buildDocxWithAncillaryParts({
    bodyXml,
    sectPrXml,
    relationships: stories.map(({ path, kind }) => ({ id: `rId_${path}`, type: `${OOXML.R_NS}/${kind}`, target: `${path}.xml` })),
    parts: stories.flatMap(({ path, kind, content }) => {
      const root = { header: 'hdr', footer: 'ftr', comments: 'comments' }[kind];
      return [{
        path: `word/${path}.xml`,
        contentType: `application/vnd.openxmlformats-officedocument.wordprocessingml.${kind}+xml`,
        xml: `<w:${root} xmlns:w="${OOXML.W_NS}" xmlns:r="${OOXML.R_NS}">${content}</w:${root}>`,
      }, {
        path: `word/_rels/${path}.xml.rels`,
        contentType: 'application/vnd.openxmlformats-package.relationships+xml',
        xml: HYPERLINK_RELATIONSHIPS,
      }];
    }),
  });
}

/** The text of a story part, or of the first text box of the main document, on one side. */
async function storyText(document: Buffer, path: string, resolve: (xml: string) => string, within?: string): Promise<string> {
  const story = parseXml(resolve((await (await DocxArchive.load(document)).getFile(path))!));
  const parent = within ? story.getElementsByTagNameNS(OOXML.W_NS, within)[0]! : story;
  return Array.from(parent.getElementsByTagNameNS(OOXML.W_NS, '*'))
    .filter((element) => ['t', 'instrText'].includes(element.localName) || element.hasAttributeNS(OOXML.W_NS, 'anchor'))
    .map((element) => element.getAttributeNS(OOXML.W_NS, 'anchor') ? `[${element.getAttributeNS(OOXML.W_NS, 'anchor')}]` : element.textContent).join('');
}

/**
 * A changed field code keeps a whole header or footer from being tracked. So
 * its text stays tracked, and the part is listed for its reference (#2086).
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.5.45
 * @conformance ECMA-376 edition 5, Part 1 § 17.16.22
 */
describe('a header or footer that refers to a paragraph that moves', () => {
  for (const kind of ['header', 'footer'] as const) for (const [name, reference] of Object.entries(REFERENCES)) {
    test(`${kind}, ${name}: tracks the text and lists the part`, async () => {
      const make = (body: string, before: string) => storied(
        body, [{ path: `${kind}1`, kind, content: `<w:p>${run(before)}${reference}</w:p>` }],
        `<w:sectPr><w:${kind}Reference w:type="default" r:id="rId_${kind}1"/></w:sectPr>`,
      );
      const { document, unrepresentedChanges } = await compareDocuments(
        await make(HEADING + OTHERS, 'See '), await make(OTHERS + HEADING, 'Now see '), { errorDetail: 'full' },
      );
      expect(unrepresentedChanges).toEqual([{ scope: kind, kind: 'changed', sectionIndex: 0, role: 'default' }]);
      expect(await storyText(document, `word/${kind}1.xml`, rejectAllChanges)).toMatch(/^See /);
      expect(await storyText(document, `word/${kind}1.xml`, acceptAllChanges)).toMatch(/^Now see /);
    });
  }

  const link = REFERENCES['a link by anchor'];
  const reference = (path: string) => `<w:sectPr><w:headerReference w:type="default" r:id="rId_${path}"/></w:sectPr>`;

  for (const [name, form] of Object.entries(REFERENCES)) for (const stayingRefers of [true, false]) {
    test(`${name}: lists the header of a removed section${stayingRefers ? ' and the one that stays' : ' only, when the one that stays does not refer'}`, async () => {
      const goes: Story = { path: 'header1', kind: 'header', content: `<w:p>${run('First ')}${form}</w:p>` };
      const stays: Story = { path: 'header2', kind: 'header', content: `<w:p>${run('Second ')}${stayingRefers ? form : ''}</w:p>` };
      const { document, unrepresentedChanges } = await compareDocuments(
        await storied(`<w:p>${run('Only in the first section.')}</w:p><w:p><w:pPr>${reference('header1')}</w:pPr></w:p>${HEADING}${OTHERS}`, [goes, stays], reference('header2')),
        await storied(OTHERS + HEADING, [stays], reference('header2')),
        { errorDetail: 'full' },
      );
      const expected = [
        ...(stayingRefers ? [{ scope: 'header', kind: 'changed', sectionIndex: 0, role: 'default' }] : []),
        { scope: 'header', kind: 'removed', sectionIndex: 0, role: 'default' },
      ];
      // A renamed field code also makes the two headers differ as wholes, which has always been listed.
      expect(unrepresentedChanges).toEqual(name.startsWith('a link') ? expected : expect.arrayContaining(expected));
      expect(await storyText(document, 'word/header1.xml', rejectAllChanges)).toMatch(/^First /);
    });
  }

  test('lists the header when the paragraph moved and was edited too, which leaves its bookmark elsewhere', async () => {
    const header: Story = { path: 'header1', kind: 'header', content: `<w:p>${run('See ')}${link}</w:p>` };
    const paragraphs = OTHERS.split(/(?<=<\/w:p>)/u);
    const edited = HEADING.replace('Limitation of liability', 'Limitation of liability and indemnity');
    expect(edited).not.toBe(HEADING);
    const { unrepresentedChanges } = await compareDocuments(
      await storied(HEADING + OTHERS, [header], reference('header1')),
      await storied([...paragraphs.slice(0, 3), edited, ...paragraphs.slice(3)].join(''), [header], reference('header1')),
      { errorDetail: 'full' },
    );
    expect(unrepresentedChanges).toEqual([{ scope: 'header', kind: 'changed', sectionIndex: 0, role: 'default' }]);
  });

  test('lists nothing when the header refers to a bookmark of its own', async () => {
    const own = `<w:bookmarkStart w:id="9" w:name="_RefOwn"/>${run('Here')}<w:bookmarkEnd w:id="9"/>`;
    const header: Story = { path: 'header1', kind: 'header', content: `<w:p>${own}${link.replace('_Ref100', '_RefOwn')}</w:p>` };
    const { unrepresentedChanges } = await compareDocuments(
      await storied(HEADING + OTHERS, [header], reference('header1')),
      await storied(OTHERS + HEADING, [header], reference('header1')),
      { errorDetail: 'full' },
    );
    expect(unrepresentedChanges ?? []).toEqual([]);
  });

  test('lists only the header when a paragraph moves within it and stays untracked', async () => {
    const own = `<w:p><w:bookmarkStart w:id="9" w:name="_RefOwn"/>${run('Header title')}<w:bookmarkEnd w:id="9"/></w:p>`;
    const lines = Array.from({ length: 5 }, (_, index) => `<w:p>${run(`Header line ${index} stays the same.`)}</w:p>`).join('');
    const make = (content: string) => storied(OTHERS, [
      { path: 'header1', kind: 'header', content },
      { path: 'footer1', kind: 'footer', content: `<w:p>${run('See ')}${link.replace('_Ref100', '_RefOwn')}</w:p>` },
    ], '<w:sectPr><w:headerReference w:type="default" r:id="rId_header1"/><w:footerReference w:type="default" r:id="rId_footer1"/></w:sectPr>');
    const { document, unrepresentedChanges } = await compareDocuments(await make(own + lines), await make(lines + own), { errorDetail: 'full' });
    expect(await (await DocxArchive.load(document)).getFile('word/header1.xml')).toContain('w:name="_RefOwn"');
    expect((unrepresentedChanges ?? []).map(({ scope }) => scope)).toEqual(['header']);
  });

  test('lists a header once when its text box is listed for its own change', async () => {
    const box = (text: string) => `<w:p>${run('Outside the box')}<w:r><w:pict><v:shape xmlns:v="urn:schemas-microsoft-com:vml" id="s1" style="width:200pt;height:50pt"><v:textbox>`
      + `<w:txbxContent><w:p>${run(text)}${REFERENCES['a REF field']}</w:p></w:txbxContent></v:textbox></v:shape></w:pict></w:r></w:p>`;
    const make = (body: string, text: string) => storied(body, [{ path: 'header1', kind: 'header', content: box(text) }], reference('header1'));
    const { unrepresentedChanges } = await compareDocuments(
      await make(HEADING + OTHERS, 'See '), await make(OTHERS + HEADING, 'Now see '), { errorDetail: 'full' },
    );
    expect(unrepresentedChanges).toEqual([{ scope: 'header', kind: 'changed', sectionIndex: 0, role: 'default' }]);
  });

  test('the header of an added section is not listed; the one that both have is', async () => {
    const both: Story = { path: 'header2', kind: 'header', content: `<w:p>${run('Second ')}${link}</w:p>` };
    const added: Story = { path: 'header1', kind: 'header', content: `<w:p>${run('First ')}${link}</w:p>` };
    const { unrepresentedChanges } = await compareDocuments(
      await storied(HEADING + OTHERS, [both], reference('header2')),
      await storied(`<w:p>${run('Only in the first section.')}</w:p><w:p><w:pPr>${reference('header1')}</w:pPr></w:p>${OTHERS}${HEADING}`, [added, both], reference('header2')),
      { errorDetail: 'full' },
    );
    expect(unrepresentedChanges).toEqual([{ scope: 'header', kind: 'changed', sectionIndex: 1, role: 'default' }]);
  });

  test('lists nothing when the header refers to a paragraph that stays, or to none in the original', async () => {
    const other = `<w:p><w:bookmarkStart w:id="2" w:name="_Ref200"/>${run('A heading that stays')}<w:bookmarkEnd w:id="2"/></w:p>`;
    const header: Story = { path: 'header1', kind: 'header', content: `<w:p>${link.replace('_Ref100', '_Ref200')}${link.replace('_Ref100', '_Ref300')}</w:p>` };
    const { unrepresentedChanges } = await compareDocuments(
      await storied(other + HEADING + OTHERS, [header], reference('header1')),
      await storied(other + OTHERS + HEADING, [header], reference('header1')),
      { errorDetail: 'full' },
    );
    expect(unrepresentedChanges ?? []).toEqual([]);
  });
});

/** Two copies of a comment would look like a change to it. */
test('a comment that links to a paragraph that moves stays one comment', async () => {
  const commented = `<w:p><w:commentRangeStart w:id="0"/>${run('Commented')}<w:commentRangeEnd w:id="0"/><w:r><w:commentReference w:id="0"/></w:r></w:p>`;
  const comments: Story = {
    path: 'comments', kind: 'comments',
    content: `<w:comment w:id="0" w:author="A" w:initials="A"><w:p>${run('See ')}${REFERENCES['a link by anchor']}</w:p></w:comment>`,
  };
  const { document } = await compareDocuments(
    await storied(HEADING + OTHERS + commented, [comments], '<w:sectPr/>'),
    await storied(OTHERS + commented + HEADING, [comments], '<w:sectPr/>'),
    { errorDetail: 'full' },
  );
  const story = parseXml((await (await DocxArchive.load(document)).getFile('word/comments.xml'))!);
  expect(story.getElementsByTagNameNS(OOXML.W_NS, 'comment')).toHaveLength(1);
});

/** @conformance ECMA-376 edition 5, Part 1 § 17.16.22 */
describe('a text box that refers to a paragraph that moves', () => {
  for (const [name, reference] of Object.entries(REFERENCES).filter(([key]) => key !== 'a link by relationship')) {
    for (const before of ['See ', 'Now see ']) {
      test(`${name}, text ${before === 'See ' ? 'unchanged' : 'edited'}: leads to the paragraph on both sides`, async () => {
        const make = (headingFirst: boolean, text: string) => {
          const box = '<w:p><w:r><w:pict><v:shape xmlns:v="urn:schemas-microsoft-com:vml" id="s1" style="width:200pt;height:50pt"><v:textbox>'
            + `<w:txbxContent><w:p>${run(text)}${reference}</w:p></w:txbxContent></v:textbox></v:shape></w:pict></w:r></w:p>`;
          return storied(headingFirst ? HEADING + OTHERS + box : OTHERS + box + HEADING, [], '<w:sectPr/>');
        };
        const { document, unrepresentedChanges } = await compareDocuments(await make(true, 'See '), await make(false, before), { errorDetail: 'full' });
        expect(unrepresentedChanges ?? []).toEqual([]);
        const names = async (resolve: (xml: string) => string) => {
          const xml = resolve(await (await DocxArchive.load(document)).getDocumentXml());
          return new Set(xml.match(/_Ref100|_safe_docx_original_\d+/g));
        };
        expect([...await names(acceptAllChanges)]).toEqual(['_Ref100']);
        expect([...await names(rejectAllChanges)]).toEqual(['_safe_docx_original_1']);
        expect(await storyText(document, 'word/document.xml', acceptAllChanges, 'txbxContent')).toMatch(new RegExp(`^${before}`));
        expect(await storyText(document, 'word/document.xml', rejectAllChanges, 'txbxContent')).toMatch(/^See /);
      });
    }
  }
});

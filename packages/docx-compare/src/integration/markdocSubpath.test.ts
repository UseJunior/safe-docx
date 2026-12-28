/**
 * The `@usejunior/docx-compare/markdoc` subpath (production-hardening plan
 * Step 7, OpenSpec task 4.2): docx-markdoc's attribution comparison, without
 * the deprecated `compareDocumentsAtomizer` or its private options. It must
 * produce exactly what that call produced with `readable-whitespace`
 * grouping, and must be reachable through the package's export map.
 */

import { readFileSync } from 'node:fs';
import { DocxArchive, DocxDocument, OOXML, parseXml } from '@usejunior/docx-core';
import { buildDocxWithAncillaryParts, buildSyntheticDocx } from '@usejunior/docx-core/testing';
import { describe, expect, test } from 'vitest';
import { compareDocumentsAtomizer } from '../tagged/pipeline.js';
import { compareDocuments } from '../index.js';
import { compareWithRevisionAttribution, type RevisionAttributionRange } from '../markdoc.js';

async function pair(): Promise<{ original: Buffer; revised: Buffer; ranges: RevisionAttributionRange[] }> {
  const anchored = await DocxDocument.load(await buildSyntheticDocx({
    paragraphs: ['Alpha old term remains bounded.', 'Beta old cadence remains separate.'],
  }));
  anchored.insertParagraphBookmarks('markdoc-subpath');
  const original = (await anchored.toBuffer({ cleanBookmarks: false })).buffer;
  const ids = anchored.buildDocumentView().nodes.map((node) => node.id);
  const edited = await DocxDocument.load(original);
  edited.replaceTextAtRange({ targetParagraphId: ids[0]!, start: 6, end: 9, replaceText: 'new' });
  edited.replaceTextAtRange({ targetParagraphId: ids[1]!, start: 5, end: 8, replaceText: 'new' });
  const revised = (await edited.toBuffer({ cleanBookmarks: false })).buffer;
  const range = (operationId: string, id: string, start: number, end: number): RevisionAttributionRange =>
    ({ operationId, side: 'revised', startParagraphId: id, start, endParagraphId: id, end });
  return { original, revised, ranges: [range('alpha', ids[0]!, 6, 9), range('beta', ids[1]!, 5, 8)] };
}

const STORY_KINDS = ['header', 'footer'] as const;
type StoryKind = typeof STORY_KINDS[number];

/** One body paragraph under the bookmark `opA`, beside a header, a footer or a text box. */
async function besideStory(
  text: string,
  { header, footer, textBox }: Partial<Record<StoryKind | 'textBox', string>>,
): Promise<Buffer> {
  const paragraph = (content: string) => `<w:p><w:r><w:t xml:space="preserve">${content}</w:t></w:r></w:p>`;
  const stories = STORY_KINDS.flatMap((kind) => {
    const content = { header, footer }[kind];
    return content === undefined ? [] : [{ kind, content }];
  });
  return buildDocxWithAncillaryParts({
    bodyXml: `<w:p><w:bookmarkStart w:id="1" w:name="opA"/><w:r><w:t>${text}</w:t></w:r><w:bookmarkEnd w:id="1"/></w:p>`
      + (textBox === undefined ? '' : '<w:p><w:r><w:pict><v:shape xmlns:v="urn:schemas-microsoft-com:vml" id="box1"><v:textbox><w:txbxContent>'
        + `${paragraph(textBox)}</w:txbxContent></v:textbox></v:shape></w:pict></w:r></w:p>`),
    sectPrXml: `<w:sectPr>${stories.map(({ kind }) => `<w:${kind}Reference w:type="default" r:id="rId-${kind}"/>`).join('')}</w:sectPr>`,
    relationships: stories.map(({ kind }) => ({ id: `rId-${kind}`, type: `${OOXML.R_NS}/${kind}`, target: `${kind}1.xml` })),
    parts: stories.map(({ kind, content }) => ({
      path: `word/${kind}1.xml`,
      contentType: `application/vnd.openxmlformats-officedocument.wordprocessingml.${kind}+xml`,
      xml: `<w:${kind === 'header' ? 'hdr' : 'ftr'} xmlns:w="${OOXML.W_NS}">${paragraph(content)}</w:${kind === 'header' ? 'hdr' : 'ftr'}>`,
    })),
  });
}

describe('markdoc comparison subpath', () => {
  test('produces the same redline and attributions as the readable-whitespace atomizer call', async () => {
    const { original, revised, ranges } = await pair();
    const options = { author: 'Subpath', date: new Date('2026-08-17T12:00:00.000Z'), revisionAttributionRanges: ranges };
    const viaSubpath = await compareWithRevisionAttribution(original, revised, options);
    const viaAtomizer = await compareDocumentsAtomizer(original, revised, { ...options, revisionGrouping: 'readable-whitespace' });
    expect(viaSubpath.engine).toBe('tagged-tree');
    expect(viaSubpath.revisionAttributions.map((entry) => entry.operationId)).toEqual(['alpha', 'beta']);
    expect(viaSubpath.revisionAttributions).toEqual(viaAtomizer.revisionAttributions);
    expect(Buffer.from(viaSubpath.document).equals(Buffer.from(viaAtomizer.document))).toBe(true);
  });

  test('a range whose edit emitted no revision is a typed UnsupportedContent refusal', async () => {
    const { original, revised, ranges } = await pair();
    const unchanged: RevisionAttributionRange = { ...ranges[0]!, operationId: 'unchanged', start: 0, end: 5 };
    await expect(compareWithRevisionAttribution(original, revised, {
      date: new Date('2026-08-17T12:00:00.000Z'),
      revisionAttributionRanges: [unchanged],
      errorDetail: 'full',
    })).rejects.toMatchObject({
      code: 'REVISION_ATTRIBUTION_UNAVAILABLE',
      family: 'UnsupportedContent',
      message: 'operation unchanged has no emitted attributed revision',
    });
  });

  /**
   * Headers, footers and text boxes are compared as stories of their own. A
   * range names a paragraph of the body, which no such story holds, so the
   * lookup failed there and the whole comparison stopped (#1966).
   */
  test('a range in the body is attributed when a header, footer or text box changes too', async () => {
    const range: RevisionAttributionRange =
      { operationId: 'opA', side: 'revised', startParagraphId: 'opA', start: 0, endParagraphId: 'opA', end: 3 };
    const options = { author: 'Subpath', date: new Date('2026-08-17T12:00:00.000Z'), errorDetail: 'full' as const };
    const stories: Record<string, [Parameters<typeof besideStory>[1], Parameters<typeof besideStory>[1]]> = {
      'header': [{ header: 'Old header.' }, { header: 'New header.' }],
      'footer': [{ footer: 'Old footer.' }, { footer: 'New footer.' }],
      'text box': [{ textBox: 'Old box.' }, { textBox: 'New box.' }],
      'all three': [{ header: 'Old header.', footer: 'Old footer.', textBox: 'Old box.' },
        { header: 'New header.', footer: 'New footer.', textBox: 'New box.' }],
      'header added': [{}, { header: 'New header.' }],
      'header removed': [{ header: 'Old header.' }, {}],
    };
    for (const [name, [before, after]] of Object.entries(stories)) {
      const original = await besideStory('Old text here.', before);
      const revised = await besideStory('New text here.', after);
      const result = await compareWithRevisionAttribution(original, revised, { ...options, revisionAttributionRanges: [range] });
      const plain = await compareDocuments(original, revised, options);
      expect(result.stats.insertions, name).toBe(plain.stats.insertions);
      expect(result.stats.deletions, name).toBe(plain.stats.deletions);
      expect(result.unrepresentedChanges, name).toEqual(plain.unrepresentedChanges);

      // The attribution names the body's own insertion in the finished document.
      const [attribution] = result.revisionAttributions;
      expect(result.revisionAttributions, name).toHaveLength(1);
      expect(attribution!.operationId, name).toBe('opA');
      const body = parseXml(await (await DocxArchive.load(result.document)).getDocumentXml());
      const named = Array.from(body.getElementsByTagName(`w:${attribution!.startRevision.type}`))
        .filter((element) => element.getAttribute('w:id') === attribution!.startRevision.id);
      expect(named.map((element) => element.textContent), name).toEqual(['New']);
    }
  });

  test('a range that names no paragraph of the body stays an error', async () => {
    const original = await besideStory('Old text here.', { header: 'Old header.' });
    const revised = await besideStory('New text here.', { header: 'New header.' });
    await expect(compareWithRevisionAttribution(original, revised, {
      revisionAttributionRanges: [
        { operationId: 'lost', side: 'revised', startParagraphId: 'nowhere', start: 0, endParagraphId: 'nowhere', end: 3 },
      ],
      errorDetail: 'full',
    })).rejects.toThrow('operation lost names an unavailable paragraph attribution anchor');
  });

  test('the package export map names the subpath and its built files', () => {
    const manifest = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8')) as {
      exports: Record<string, unknown>;
    };
    expect(manifest.exports['./markdoc']).toEqual({ types: './dist/markdoc.d.ts', default: './dist/markdoc.js' });
  });
});

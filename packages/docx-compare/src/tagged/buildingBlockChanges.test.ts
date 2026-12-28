import { DocxArchive, OOXML } from '@usejunior/docx-core';
import { buildDocxWithAncillaryParts, completeField, delInstrText, instrText } from '@usejunior/docx-core/testing';
import { describe, expect, test } from 'vitest';
import { compareDocuments, formatUnrepresentedChangeWarnings } from '../index.js';

type Block = { name: string; body: string; gallery?: string };
const run = (text: string) => `<w:r><w:t xml:space="preserve">${text}</w:t></w:r>`;
const clause = (text: string, name = 'Clause A'): Block => ({ name, body: `<w:p>${run(text)}</w:p>` });
const paragraph = (content: string): Block => ({ name: 'Clause A', body: `<w:p>${content}</w:p>` });
const placeholder = (text: string, name = 'P1'): Block => ({ ...clause(text, name), gallery: 'placeholder' });

type Options = { path?: string; body?: string; notes?: string; noteKind?: 'footnote' | 'endnote'; storedAs?: string };
const noteRelationships = '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
  + ['footnotes', 'endnotes'].map((type) => `<Relationship Id="${type}" Type="${OOXML.R_NS}/${type}" Target="${type}.xml"/>`).join('') + '</Relationships>';

function documentWith(blocks: Block[] | string | undefined, options: Options = {}): Promise<Buffer> {
  const path = options.path ?? 'glossary/document.xml';
  const xml = Array.isArray(blocks) ? `<w:glossaryDocument xmlns:w="${OOXML.W_NS}"><w:docParts>${blocks.map(({ name, body, gallery = 'autoTxt' }) =>
    `<w:docPart><w:docPartPr><w:name w:val="${name}"/><w:category><w:name w:val="General"/><w:gallery w:val="${gallery}"/></w:category></w:docPartPr>`
    + `<w:docPartBody>${body}</w:docPartBody></w:docPart>`).join('')}</w:docParts></w:glossaryDocument>` : blocks;
  return buildDocxWithAncillaryParts({
    bodyXml: `<w:p>${run(options.body ?? 'Body')}</w:p>`,
    sectPrXml: '<w:sectPr/>',
    relationships: [
      { id: 'rIdS', type: `${OOXML.R_NS}/webSettings`, target: 'webSettings.xml' },
      ...(xml === undefined ? [] : [{ id: 'rIdG', type: `${OOXML.R_NS}/glossaryDocument`, target: path }]),
    ],
    parts: [{
      path: 'word/webSettings.xml',
      contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.webSettings+xml',
      xml: `<w:webSettings xmlns:w="${OOXML.W_NS}"/>`,
    }, ...(xml === undefined ? [] : [{
      path: `word/${options.storedAs ?? path}`,
      contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.glossary+xml',
      xml,
    }, ...(options.notes === undefined ? [] : (['footnote', 'endnote'] as const).map((kind) => ({
      path: `word/glossary/${kind}s.xml`,
      contentType: `application/vnd.openxmlformats-officedocument.wordprocessingml.${kind}s+xml`,
      xml: `<w:${kind}s xmlns:w="${OOXML.W_NS}"><w:${kind} w:id="2"><w:p>${run(kind === (options.noteKind ?? 'footnote') ? options.notes! : 'Same')}</w:p></w:${kind}></w:${kind}s>`,
    }))), ...(options.notes === undefined ? [] : [{
      path: 'word/glossary/_rels/Document.xml.rels', // other letter case than the part's
      contentType: 'application/vnd.openxmlformats-package.relationships+xml',
      xml: noteRelationships,
    }])])],
  });
}

const listed = (kind: 'added' | 'removed' | 'changed', name = 'Clause A', gallery = 'autoTxt', partPath = 'word/glossary/document.xml') =>
  ({ scope: 'buildingBlock', kind, sectionIndex: 0, buildingBlock: { partPath, name, gallery } });

/**
 * A stored clause that differed was neither tracked nor listed (#2072). The
 * redline carries the revised document's.
 */
describe('building blocks whose text differs', () => {
  const old = clause('Old clause text');
  for (const [name, before, after, expected] of [
    ['a changed text', [old], [clause('New clause text')], [listed('changed')]],
    ['an added block', [old], [old, clause('Another', 'Clause B')], [listed('added', 'Clause B')]],
    ['a removed block', [old, clause('Another', 'Clause B')], [old], [listed('removed', 'Clause B')]],
    ['blocks where the original had none', undefined, [old], [listed('added')]],
    ['no blocks where the original had one', [old], undefined, [listed('removed')]],
    ['one of two blocks with the same name', [old, clause('Second')], [old, clause('Second, changed')], [listed('changed')]],
    ['the same text in another gallery', [old], [{ ...old, gallery: 'coverPg' }], [listed('removed'), listed('added', 'Clause A', 'coverPg')]],
    ['another field code', [{ name: 'F', body: '<w:p><w:fldSimple w:instr=" REF a "/></w:p>' }], [{ name: 'F', body: '<w:p><w:fldSimple w:instr=" REF b "/></w:p>' }], [listed('changed', 'F')]],
    ['another paragraph division', [clause('One two')], [{ name: 'Clause A', body: `<w:p>${run('One')}</w:p><w:p>${run(' two')}</w:p>` }], [listed('changed')]],
    ['an equation', [paragraph('<m:oMath xmlns:m="M"><m:r><m:t>x+1</m:t></m:r></m:oMath>')], [paragraph('<m:oMath xmlns:m="M"><m:r><m:t>x+2</m:t></m:r></m:oMath>')], [listed('changed')]],
    ['deleted text', [paragraph('<w:del w:id="1" w:author="A"><w:r><w:delText>One</w:delText></w:r></w:del>')], [paragraph('<w:del w:id="1" w:author="A"><w:r><w:delText>Two</w:delText></w:r></w:del>')], [listed('changed')]],
    ['a field code in several parts', [paragraph(instrText('PA') + instrText('GE'))], [paragraph(instrText('DA') + instrText('TE'))], [listed('changed')]],
    ['a field code and result that read the same together', [paragraph(completeField('REF A', 'BC'))], [paragraph(completeField('REF AB', 'C'))], [listed('changed')]],
    ['the same in a simple field', [paragraph(`<w:fldSimple w:instr="REF A">${run('BC')}</w:fldSimple>`)], [paragraph(`<w:fldSimple w:instr="REF AB">${run('C')}</w:fldSimple>`)], [listed('changed')]],
    ['a deleted field code', [paragraph(`<w:del w:id="1" w:author="A">${delInstrText('PAGE')}</w:del>`)], [paragraph(`<w:del w:id="1" w:author="A">${delInstrText('DATE')}</w:del>`)], [listed('changed')]],
    ['a carriage return', [paragraph('<w:r><w:cr/></w:r>')], [paragraph('')], [listed('changed')]],
    ['a symbol', [paragraph('<w:r><w:sym w:font="Wingdings" w:char="F0FC"/></w:r>')], [paragraph('<w:r><w:sym w:font="Wingdings" w:char="F0FB"/></w:r>')], [listed('changed')]],
    ['a hyphen that does not break', [paragraph('<w:r><w:noBreakHyphen/></w:r>')], [paragraph('')], [listed('changed')]],
    ['a tab', [paragraph('<w:r><w:tab/></w:r>')], [paragraph('')], [listed('changed')]],
    ['a line break', [paragraph('<w:r><w:br/></w:r>')], [paragraph('')], [listed('changed')]],
    ['two blocks that swap their texts', [clause('x', 'A'), clause('y', 'B')], [clause('y', 'A'), clause('x', 'B')], [listed('changed', 'A'), listed('changed', 'B')]],
    ['the right one of two blocks with the same text', [clause('x', 'A'), clause('x', 'B')], [clause('x', 'B')], [listed('removed', 'A')]],
    ['a changed placeholder', [placeholder('Enter a name')], [placeholder('Enter a date')], [listed('changed', 'P1', 'placeholder')]],
  ] as const) {
    test(`lists ${name}`, async () => {
      const { unrepresentedChanges, stats } = await compareDocuments(
        await documentWith(before as Block[] | undefined), await documentWith(after as Block[] | undefined), { errorDetail: 'full' },
      );
      expect(unrepresentedChanges).toEqual(expected);
      expect(stats).toMatchObject({ insertions: 0, deletions: 0 });
    });
  }

  for (const [name, before, after] of [
    ['the same blocks', [old], [old]],
    ['the same blocks in another order', [old, clause('B', 'B')], [clause('B', 'B'), old]],
    ['a renamed block', [old], [{ ...old, name: 'Clause Z' }]],
    ['a block whose text has other runs and formatting', [old], [{ name: 'Clause A', body: `<w:p>${run('Old ')}<w:r><w:rPr><w:b/></w:rPr><w:t>clause text</w:t></w:r></w:p>` }]],
    ['a field code divided over other runs', [paragraph(instrText('REF A') + run('B'))], [paragraph(instrText('REF ') + instrText('A') + run('B'))]],
    ['a field stored in the other form', [paragraph(completeField('REF A', 'B'))], [paragraph(`<w:fldSimple w:instr="REF A">${run('B')}</w:fldSimple>`)]],
    ['a tab stop, which is formatting', [old], [{ name: 'Clause A', body: `<w:p><w:pPr><w:tabs><w:tab w:val="left" w:pos="720"/></w:tabs></w:pPr>${run('Old clause text')}</w:p>` }]],
    ['a content control added around the text of a block', [old], [{ name: 'Clause A', body: `<w:sdt><w:sdtPr><w:placeholder><w:docPart w:val="P1"/></w:placeholder></w:sdtPr><w:sdtContent>${old.body}</w:sdtContent></w:sdt>` }]],
    ['placeholders that were added and removed', [placeholder('Enter a name')], [placeholder('Enter a date', 'P2'), placeholder('Enter a place', 'P3')]],
    ['a part that cannot be read', [old], '<w:glossaryDocument'],
  ] as const) {
    test(`lists nothing for ${name}`, async () => {
      const { unrepresentedChanges } = await compareDocuments(
        await documentWith(before as unknown as Block[]), await documentWith(after as unknown as Block[] | string), { errorDetail: 'full' },
      );
      expect(unrepresentedChanges ?? []).toEqual([]);
    });
  }

  test('finds the blocks by their relationship, beside other changes, and carries the revised ones', async () => {
    const { document, unrepresentedChanges, stats } = await compareDocuments(
      await documentWith([old], { path: 'stored/blocks.xml' }),
      await documentWith([clause('New clause text')], { path: 'stored/other.xml', body: 'Body, edited' }),
      { errorDetail: 'full' },
    );
    expect(unrepresentedChanges).toEqual([listed('changed', 'Clause A', 'autoTxt', 'word/stored/other.xml')]);
    expect(stats.insertions).toBe(1);
    expect(await (await DocxArchive.load(document)).getFile('word/stored/other.xml')).toContain('New clause text');
  });

  for (const noteKind of ['footnote', 'endnote'] as const) {
    test(`lists a block whose ${noteKind} differs, and not one that cites another note`, async () => {
      const citing = [clause('No note', 'B'), paragraph(`${run('Text')}<w:r><w:${noteKind}Reference w:id="2"/></w:r>`),
        { ...paragraph(`<w:r><w:${noteKind === 'footnote' ? 'endnote' : 'footnote'}Reference w:id="2"/></w:r>`), name: 'C' }];
      const { unrepresentedChanges } = await compareDocuments(
        await documentWith(citing, { notes: 'Old note', noteKind }), await documentWith(citing, { notes: 'New note', noteKind }), { errorDetail: 'full' },
      );
      expect(unrepresentedChanges).toEqual([listed('changed')]);
    });
  }

  test('finds a part whose name differs from the relationship in letter case', async () => {
    const { unrepresentedChanges } = await compareDocuments(
      await documentWith([old], { storedAs: 'Glossary/Document.xml' }), await documentWith([clause('New')]), { errorDetail: 'full' },
    );
    expect(unrepresentedChanges).toEqual([listed('changed')]);
  });

  test('warns with the name of the block and what Reject All does', async () => {
    const warnings = (before: Block[], after: Block[]) => Promise.all([documentWith(before), documentWith(after)])
      .then(([original, revised]) => compareDocuments(original, revised))
      .then((result) => formatUnrepresentedChangeWarnings(result.unrepresentedChanges));
    expect(await warnings([old], [clause('New')])).toEqual([
      'Unrepresented change: changed building block "Clause A" (gallery autoTxt) in word/glossary/document.xml: its text is stored in the document '
      + 'and can be inserted, but no page shows it. The redline carries the revised document\'s version, which Reject All keeps. Review it manually.',
    ]);
    expect(await warnings([old], [])).toEqual([expect.stringContaining('Reject All does not restore it')]);
    expect(await warnings([placeholder('Name')], [placeholder('Date')])).toEqual([expect.stringContaining('placeholder text of a content control')]);
  });
});

import { describe, expect, it, test } from 'vitest';
import JSZip from 'jszip';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { DocxDocument, getParagraphRuns, parseXml } from '@usejunior/docx-core';
import { buildDocxFromBodyXml, buildDocxWithAncillaryParts, buildSyntheticDocx } from '@usejunior/docx-core/testing';
import { compileMarkdoc } from './compile.js';
import { importDocxToMarkdoc } from './import.js';
import { requireMarkdoc } from './markdoc.js';

const identity = {
  author: 'Synthetic Reviewer',
  initials: 'SR',
  date: new Date('2026-08-16T14:30:00.000Z'),
};
const compileOptions = { author: 'Synthetic Revision Author', date: identity.date, rationaleComments: identity };

function replaceOperation(markdoc: string, before: string, after: string, operationId = 'edit'): string {
  const paragraph = requireMarkdoc(markdoc).scaffold.find((item) => item.originalText === before);
  if (!paragraph) throw new Error(`Synthetic paragraph not found: ${before}`);
  const block = new RegExp(`\\{% para id="${paragraph.id}"[\\s\\S]*?\\{% /para %\\}`);
  return markdoc.replace(block, [
    `{% change id="${paragraph.id}" fingerprint="${paragraph.fingerprint}" style="${paragraph.style}" edit="${operationId}" format="inherit-source-paragraph" %}`,
    '{% before %}', before, '{% /before %}',
    '{% after %}', after, '{% /after %}',
    '{% /change %}',
  ].join('\n'));
}

function rationale(operationId: string, visibility: 'internal' | 'external-facing', text = 'Explain the synthetic edit.'): string {
  return `\n{% rationale for="${operationId}" visibility="${visibility}" %}\n${text}\n{% /rationale %}\n`;
}

function compilationProfile(markdoc: string, externalComments: 'include' | 'omit' = 'include'): string {
  const profile = [
    '{% compilation revision-author="Profile Revision Author" comment-author="Profile Reviewer"',
    `comment-initials="PR" build-date="2026-08-16T14:30:00.000Z" external-comments="${externalComments}" /%}`,
  ].join(' ');
  return markdoc.replace('\n\n', `\n\n${profile}\n\n`);
}

async function parts(buffer: Buffer): Promise<{ document: string; comments: string }> {
  const zip = await JSZip.loadAsync(buffer);
  return {
    document: (await zip.file('word/document.xml')?.async('string')) ?? '',
    comments: (await zip.file('word/comments.xml')?.async('string')) ?? '',
  };
}

function componentCounts(xml: string): number[] {
  const doc = parseXml(xml);
  return ['commentRangeStart', 'commentRangeEnd', 'commentReference']
    .map((name) => doc.getElementsByTagNameNS('http://schemas.openxmlformats.org/wordprocessingml/2006/main', name).length);
}

function expectNonOverlappingCommentRanges(xml: string, expected: number): void {
  const document = parseXml(xml);
  const stack: string[] = [];
  const completed = new Set<string>();
  for (const element of Array.from(document.getElementsByTagName('*'))) {
    if (element.localName === 'commentRangeStart') {
      // One operation owns one bounded interval. Another range cannot begin
      // until the current operation's interval has closed.
      expect(stack).toHaveLength(0);
      stack.push(element.getAttribute('w:id') ?? '');
    } else if (element.localName === 'commentRangeEnd') {
      const id = element.getAttribute('w:id') ?? '';
      expect(stack.pop()).toBe(id);
      completed.add(id);
    }
  }
  expect(stack).toEqual([]);
  expect(completed.size).toBe(expected);
}

describe('external-facing rationale comments', () => {
  it('[SDX-MDOC-49][SDX-MDOC-58] compiles attributed external comments from Markdoc alone', async () => {
    const source = await buildSyntheticDocx({ paragraphs: ['Alpha term.'] });
    const imported = await importDocxToMarkdoc(source);
    const markdoc = compilationProfile(replaceOperation(imported.markdoc, 'Alpha term.', 'Beta term.'))
      + rationale('edit', 'external-facing', 'Synthetic explanation.');
    const result = await compileMarkdoc(imported.anchoredSource, markdoc);
    const output = await parts(result.tracked);
    expect(output.comments).toContain('w:author="Profile Reviewer"');
    expect(output.comments).toContain('w:initials="PR"');
    expect(output.comments).toContain('w:date="2026-08-16T14:30:00.000Z"');
    expect(result.certificate.commentRendering).toMatchObject({
      configurationSource: 'markdoc',
      buildDate: '2026-08-16T14:30:00.000Z',
      revisionAuthor: 'Profile Revision Author',
      externalCommentsIncluded: true,
      internalCommentsIncluded: false,
      warnings: [],
    });
  });

  it('[SDX-MDOC-52][SDX-MDOC-59] lets CLI policy suppress external comments with a warning', async () => {
    const source = await buildSyntheticDocx({ paragraphs: ['Alpha term.'] });
    const imported = await importDocxToMarkdoc(source);
    const markdoc = compilationProfile(replaceOperation(imported.markdoc, 'Alpha term.', 'Beta term.'))
      + rationale('edit', 'external-facing');
    const result = await compileMarkdoc(imported.anchoredSource, markdoc, {
      externalComments: false,
      configurationSource: 'cli',
    });
    expect((await parts(result.tracked)).comments).toBe('');
    expect(result.certificate.commentRendering).toMatchObject({
      configurationSource: 'cli',
      externalRationalesFound: 1,
      externalCommentsIncluded: false,
      warnings: ['1 external-facing rationale(s) were present but not included.'],
    });
  });

  it('[SDX-MDOC-53][SDX-MDOC-54] requires explicit dangerous API capability for internal comments', async () => {
    const source = await buildSyntheticDocx({ paragraphs: ['Alpha term.'] });
    const imported = await importDocxToMarkdoc(source);
    const markdoc = compilationProfile(replaceOperation(imported.markdoc, 'Alpha term.', 'Beta term.'))
      + rationale('edit', 'internal', 'Internal synthetic explanation.');
    const ordinary = await compileMarkdoc(imported.anchoredSource, markdoc);
    expect((await parts(ordinary.tracked)).comments).toBe('');
    expect(ordinary.certificate.commentRendering.warnings).toEqual([]);
    const dangerous = await compileMarkdoc(imported.anchoredSource, markdoc, {
      dangerouslyIncludeInternalComments: true,
      configurationSource: 'api',
    });
    expect((await parts(dangerous.tracked)).comments).toContain('Internal synthetic explanation.');
    expect(dangerous.certificate.commentRendering.internalCommentsIncluded).toBe(true);
  });

  it('[SDX-MDOC-34][SDX-MDOC-37] selects external visibility and emits deterministic identity', async () => {
    const source = await buildSyntheticDocx({ paragraphs: ['Alpha term.'] });
    const imported = await importDocxToMarkdoc(source);
    const markdoc = replaceOperation(imported.markdoc, 'Alpha term.', 'Beta term.')
      + rationale('edit', 'external-facing', 'Synthetic explanation.');
    const first = await compileMarkdoc(imported.anchoredSource, markdoc, compileOptions);
    const second = await compileMarkdoc(imported.anchoredSource, markdoc, compileOptions);
    const firstParts = await parts(first.tracked);
    const secondParts = await parts(second.tracked);
    expect(firstParts.comments).toBe(secondParts.comments);
    expect(firstParts.document).toBe(secondParts.document);
    expect(firstParts.comments).toContain('w:author="Synthetic Reviewer"');
    expect(firstParts.comments).toContain('w:initials="SR"');
    expect(firstParts.comments).toContain('w:date="2026-08-16T14:30:00.000Z"');
    expect(firstParts.comments).toContain('Synthetic explanation.');
  });

  it('[SDX-MDOC-36] rejects duplicate selected rationales before compilation', async () => {
    const source = await buildSyntheticDocx({ paragraphs: ['Alpha term.'] });
    const imported = await importDocxToMarkdoc(source);
    const markdoc = replaceOperation(imported.markdoc, 'Alpha term.', 'Beta term.')
      + rationale('edit', 'external-facing', 'First synthetic explanation.')
      + rationale('edit', 'external-facing', 'Second synthetic explanation.');
    await expect(compileMarkdoc(imported.anchoredSource, markdoc, compileOptions)).rejects.toMatchObject({
      code: 'INVALID_MARKDOC',
      issues: expect.arrayContaining([expect.objectContaining({ code: 'DUPLICATE_RATIONALE_VISIBILITY' })]),
    });
  });

  test(
    '[SDX-MDOC-60] keeps internal reasoning private while exporting a paired external rationale',
    async () => {
    const source = await buildSyntheticDocx({ paragraphs: ['Alpha term.'] });
    const imported = await importDocxToMarkdoc(source);
    const internalText = 'Private synthetic decision record.';
    const externalText = 'External synthetic explanation.';
    const markdoc = compilationProfile(replaceOperation(imported.markdoc, 'Alpha term.', 'Beta term.'))
      + rationale('edit', 'internal', internalText)
      + rationale('edit', 'external-facing', externalText);
    const result = await compileMarkdoc(imported.anchoredSource, markdoc);
    const zip = await JSZip.loadAsync(result.tracked);
    const contents = await Promise.all(Object.values(zip.files)
      .filter((entry) => !entry.dir)
      .map((entry) => entry.async('string')));
    expect(contents.join('\n')).toContain(externalText);
    expect(contents.join('\n')).not.toContain(internalText);
    expect(contents.join('\n')).not.toContain('data-safe-docx-operation');
    expect(contents.join('\n')).not.toContain('safe-docx-rationale-');
    expect(result.certificate.commentRendering).toMatchObject({
      externalRationalesFound: 1,
      internalRationalesFound: 1,
      externalCommentsIncluded: true,
      internalCommentsIncluded: false,
    });
    },
  );

  it('[SDX-MDOC-62] dangerous compilation renders both paired rationales as distinct comments', async () => {
    const source = await buildSyntheticDocx({ paragraphs: ['Alpha term.'] });
    const imported = await importDocxToMarkdoc(source);
    const internalText = 'Private synthetic decision record.';
    const externalText = 'External synthetic explanation.';
    const markdoc = compilationProfile(replaceOperation(imported.markdoc, 'Alpha term.', 'Beta term.'))
      + rationale('edit', 'internal', internalText)
      + rationale('edit', 'external-facing', externalText);
    const result = await compileMarkdoc(imported.anchoredSource, markdoc, {
      dangerouslyIncludeInternalComments: true,
      configurationSource: 'cli',
    });
    const output = await parts(result.tracked);
    expect(output.comments).toContain(internalText);
    expect(output.comments).toContain(externalText);
    expect((output.comments.match(/<w:comment /g) ?? [])).toHaveLength(2);
  });

  test(
    '[SDX-MDOC-44][SDX-MDOC-60][SDX-MDOC-62] keeps paired attribution stable for multi-operation partial rewrites',
    async () => {
    const firstBefore = 'The purchaser shall ensure all personnel remain employees of the purchaser.';
    const firstAfter = 'The purchaser shall ensure all personnel remain employees of the purchaser, and not the supplier.';
    const secondBefore = 'Reports are delivered monthly.';
    const secondAfter = 'Reports are delivered every calendar month.';
    const source = await buildSyntheticDocx({ paragraphs: [firstBefore, secondBefore] });
    const imported = await importDocxToMarkdoc(source);
    const internalText = 'Private synthetic attribution record.';
    const externalText = 'Clarifies responsibility for the assigned personnel.';
    let markdoc = replaceOperation(imported.markdoc, firstBefore, firstAfter, 'personnel');
    markdoc = replaceOperation(markdoc, secondBefore, secondAfter, 'reports');
    markdoc = compilationProfile(markdoc)
      + rationale('personnel', 'internal', internalText)
      + rationale('personnel', 'external-facing', externalText)
      + rationale('reports', 'external-facing', 'Clarifies the reporting cadence.');

    const externalOnly = await compileMarkdoc(imported.anchoredSource, markdoc);
    const externalZip = await JSZip.loadAsync(externalOnly.tracked);
    const externalContents = (await Promise.all(Object.values(externalZip.files)
      .filter((entry) => !entry.dir)
      .map((entry) => entry.async('string')))).join('\n');
    expect(externalContents).toContain(externalText);
    expect(externalContents).not.toContain(internalText);
    const externalDocumentXml = (await externalZip.file('word/document.xml')?.async('string')) ?? '';
    expect(componentCounts(externalDocumentXml)).toEqual([2, 2, 2]);
    expectNonOverlappingCommentRanges(externalDocumentXml, 2);
    expect(externalContents).not.toContain('data-safe-docx-operation');
    expect(externalContents).not.toContain('safe-docx-rationale-');
    expect(externalOnly.certificate).toMatchObject({
      rejectAllEqualsSource: true,
      acceptAllEqualsClean: true,
      rejectAllFormattingEqualsSource: true,
      acceptAllFormattingEqualsClean: true,
    });

    const dangerous = await compileMarkdoc(imported.anchoredSource, markdoc, {
      dangerouslyIncludeInternalComments: true,
      configurationSource: 'cli',
    });
    const dangerousComments = (await parts(dangerous.tracked)).comments;
    expect(dangerousComments).toContain(internalText);
    expect(dangerousComments).toContain(externalText);
    expect((dangerousComments.match(/<w:comment /g) ?? [])).toHaveLength(3);
    },
  );

  for (const visibility of ['internal', 'external-facing'] as const) {
    it(`[SDX-MDOC-61] rejects duplicate ${visibility} rationales`, async () => {
      const source = await buildSyntheticDocx({ paragraphs: ['Alpha term.'] });
      const imported = await importDocxToMarkdoc(source);
      const markdoc = replaceOperation(imported.markdoc, 'Alpha term.', 'Beta term.')
        + rationale('edit', visibility, 'First synthetic explanation.')
        + rationale('edit', visibility, 'Second synthetic explanation.');
      await expect(compileMarkdoc(imported.anchoredSource, markdoc, compileOptions)).rejects.toMatchObject({
        code: 'INVALID_MARKDOC',
        issues: expect.arrayContaining([expect.objectContaining({ code: 'DUPLICATE_RATIONALE_VISIBILITY' })]),
      });
    });
  }

  for (const visibility of ['External-facing', 'external-facing ', '']) {
    it(`[SDX-MDOC-57] rejects ${visibility || 'unclassified'} rationale visibility`, async () => {
      const source = await buildSyntheticDocx({ paragraphs: ['Alpha term.'] });
      const imported = await importDocxToMarkdoc(source);
      const visibilityAttribute = visibility ? ` visibility="${visibility}"` : '';
      const markdoc = replaceOperation(imported.markdoc, 'Alpha term.', 'Beta term.')
        + `\n{% rationale for="edit"${visibilityAttribute} %}\nPrivate synthetic note.\n{% /rationale %}\n`;
      await expect(compileMarkdoc(imported.anchoredSource, markdoc, compileOptions))
        .rejects.toMatchObject({ code: 'INVALID_MARKDOC' });
    });
  }

  it('[SDX-MDOC-35][SDX-MDOC-51] leaves internal rationale passive without a warning', async () => {
    const source = await buildSyntheticDocx({ paragraphs: ['Alpha term.'] });
    const imported = await importDocxToMarkdoc(source);
    const markdoc = replaceOperation(imported.markdoc, 'Alpha term.', 'Beta term.') + rationale('edit', 'internal');
    const result = await compileMarkdoc(imported.anchoredSource, markdoc, compileOptions);
    expect((await parts(result.tracked)).comments).toBe('');
    expect(result.certificate.commentRendering.warnings).toEqual([]);
  });

  it('[SDX-MDOC-50][SDX-MDOC-56] rejects invalid compilation metadata identically before replay', async () => {
    const source = await buildSyntheticDocx({ paragraphs: ['Alpha term.'] });
    const imported = await importDocxToMarkdoc(source);
    const duplicate = imported.markdoc.replace('\n\n', [
      '\n\n{% compilation build-date="not-a-date" /%}',
      '{% compilation build-date="2026-08-16T14:30:00.000Z" /%}\n\n',
    ].join('\n'));
    let validateCode = '';
    try {
      requireMarkdoc(duplicate);
    } catch (error) {
      validateCode = (error as { code?: string }).code ?? '';
    }
    await expect(compileMarkdoc(imported.anchoredSource, duplicate)).rejects.toMatchObject({ code: validateCode });
    expect(validateCode).toBe('INVALID_MARKDOC');
  });

  it('[SDX-MDOC-38] rejects missing or invalid comment identity without fallback', async () => {
    const source = await buildSyntheticDocx({ paragraphs: ['Alpha term.'] });
    const imported = await importDocxToMarkdoc(source);
    const markdoc = replaceOperation(imported.markdoc, 'Alpha term.', 'Beta term.') + rationale('edit', 'external-facing');
    await expect(compileMarkdoc(imported.anchoredSource, markdoc, {
      rationaleComments: { author: ' ', initials: 'SR' },
    })).rejects.toMatchObject({ code: 'INVALID_RATIONALE_COMMENT_IDENTITY' });
  });

  it('[SDX-MDOC-39] anchors insertion comments to inserted text only', async () => {
    const source = await buildSyntheticDocx({ paragraphs: ['Anchor text.', 'Tail text.'] });
    const imported = await importDocxToMarkdoc(source);
    const anchor = requireMarkdoc(imported.markdoc).scaffold[0]!;
    const insertion = `\n{% insert-after anchor="${anchor.id}" edit="add" %}\n{% after %}\nInserted synthetic text.\n{% /after %}\n{% /insert-after %}`;
    const result = await compileMarkdoc(imported.anchoredSource, imported.markdoc + insertion + rationale('add', 'external-facing'), compileOptions);
    const xml = (await parts(result.tracked)).document;
    expect(xml).toMatch(/commentRangeStart[\s\S]*?<w:ins\b[\s\S]*?Inserted synthetic text\.[\s\S]*?<\/w:ins>[\s\S]*?commentRangeEnd/u);
  });

  it('[SDX-MDOC-40] anchors deletion comments around deleted markup', async () => {
    const source = await buildSyntheticDocx({ paragraphs: ['Keep prefix obsolete words keep suffix.'] });
    const imported = await importDocxToMarkdoc(source);
    const markdoc = replaceOperation(imported.markdoc, 'Keep prefix obsolete words keep suffix.', 'Keep prefix keep suffix.', 'remove')
      + rationale('remove', 'external-facing');
    const result = await compileMarkdoc(imported.anchoredSource, markdoc, compileOptions);
    const xml = (await parts(result.tracked)).document;
    const range = xml.slice(xml.indexOf('commentRangeStart'), xml.indexOf('commentRangeEnd'));
    expect(range).toContain('<w:del');
    expect(range).toContain('obsolete');
    expect(range).toContain('words');
  });

  it('[SDX-MDOC-41][SDX-MDOC-44] replacement comments prefer inserted text and preserve projections', async () => {
    const source = await buildSyntheticDocx({ paragraphs: ['Keep old value here.'] });
    const imported = await importDocxToMarkdoc(source);
    const markdoc = replaceOperation(imported.markdoc, 'Keep old value here.', 'Keep new value here.')
      + rationale('edit', 'external-facing', 'Why the value changed.');
    const result = await compileMarkdoc(imported.anchoredSource, markdoc, compileOptions);
    const xml = (await parts(result.tracked)).document;
    expect(xml).toMatch(/commentRangeStart[\s\S]*?<w:ins\b[\s\S]*?new[\s\S]*?<\/w:ins>[\s\S]*?commentRangeEnd/u);
    const range = xml.slice(xml.indexOf('commentRangeStart'), xml.indexOf('commentRangeEnd'));
    expect(range).not.toContain('old');
    expect(result.certificate).toMatchObject({
      rejectAllEqualsSource: true,
      acceptAllEqualsClean: true,
      rejectAllFormattingEqualsSource: true,
      acceptAllFormattingEqualsClean: true,
    });
    const accepted = await DocxDocument.load(result.tracked);
    const rejected = await DocxDocument.load(result.tracked);
    await accepted.acceptChanges();
    await rejected.rejectChanges();
    const projected = await Promise.all([
      accepted.toBuffer({ cleanBookmarks: false }),
      rejected.toBuffer({ cleanBookmarks: false }),
    ]);
    for (const artifact of [
      imported.anchoredSource,
      result.clean,
      result.tracked,
      projected[0].buffer,
      projected[1].buffer,
    ]) {
      expect(JSON.stringify(await parts(artifact))).not.toContain('safe-docx-rationale-');
      expect(JSON.stringify(await parts(artifact))).not.toContain('data-safe-docx-operation');
    }
  });

  it('[SDX-MDOC-44] preserves boundary whitespace through tagged provenance stripping', async () => {
    const source = await buildSyntheticDocx({ paragraphs: ['Letter of Intent'] });
    const imported = await importDocxToMarkdoc(source);
    const markdoc = replaceOperation(imported.markdoc, 'Letter of Intent', 'Mutual Letter of Intent')
      + rationale('edit', 'external-facing');
    const result = await compileMarkdoc(imported.anchoredSource, markdoc, compileOptions);
    const xml = (await parts(result.tracked)).document;
    expect(xml).toContain('<w:t xml:space="preserve">Mutual </w:t>');
    expect(result.certificate).toMatchObject({ acceptAllEqualsClean: true, rejectAllEqualsSource: true });
  });

  it('[SDX-MDOC-42] emits one bounded comment across a multi-paragraph insertion', async () => {
    const source = await buildSyntheticDocx({ paragraphs: ['Anchor text.', 'Tail text.'] });
    const imported = await importDocxToMarkdoc(source);
    const anchor = requireMarkdoc(imported.markdoc).scaffold[0]!;
    const insertion = `\n{% insert-after anchor="${anchor.id}" edit="add-many" %}\n{% after %}\nFirst inserted paragraph.\n\nSecond inserted paragraph.\n{% /after %}\n{% /insert-after %}`;
    const result = await compileMarkdoc(imported.anchoredSource, imported.markdoc + insertion + rationale('add-many', 'external-facing'), compileOptions);
    const clean = await DocxDocument.load(result.clean);
    expect(clean.buildDocumentView().nodes.map((node) => node.raw_text)).toEqual([
      'Anchor text.', 'First inserted paragraph.', 'Second inserted paragraph.', 'Tail text.',
    ]);
    expect(componentCounts((await parts(result.tracked)).document)).toEqual([1, 1, 1]);
  });

  it('[SDX-MDOC-43] fails closed when an operation has no anchorable tracked content', async () => {
    const source = await buildSyntheticDocx({ paragraphs: ['Unchanged synthetic text.'] });
    const imported = await importDocxToMarkdoc(source);
    const markdoc = replaceOperation(imported.markdoc, 'Unchanged synthetic text.', 'Unchanged synthetic text.')
      + rationale('edit', 'external-facing');
    await expect(compileMarkdoc(imported.anchoredSource, markdoc, compileOptions))
      .rejects.toMatchObject({ code: 'RATIONALE_ANCHOR_UNAVAILABLE' });
  });

  it('[SDX-MDOC-48] accept and reject retain balanced comments and collapse removed anchors', async () => {
    const source = await buildSyntheticDocx({ paragraphs: ['Keep old value here.'] });
    const imported = await importDocxToMarkdoc(source);
    const markdoc = replaceOperation(imported.markdoc, 'Keep old value here.', 'Keep new value here.')
      + rationale('edit', 'external-facing');
    const result = await compileMarkdoc(imported.anchoredSource, markdoc, compileOptions);
    const accepted = await DocxDocument.load(result.tracked);
    const rejected = await DocxDocument.load(result.tracked);
    await accepted.acceptChanges();
    await rejected.rejectChanges();
    for (const projected of [accepted, rejected]) {
      const buffer = (await projected.toBuffer({ cleanBookmarks: false })).buffer;
      const xml = (await parts(buffer)).document;
      expect(componentCounts(xml)).toEqual([1, 1, 1]);
      expect((await projected.getComments())).toHaveLength(1);
    }
    expect(getParagraphRuns(rejected.getParagraphs()[0]!).map((run) => run.text).join('')).toBe('Keep old value here.');
  });

  it('[SDX-MDOC-47] keeps rationale fixtures synthetic and public-safe', async () => {
    const source = await buildSyntheticDocx({ paragraphs: ['Synthetic source text.'] });
    const imported = await importDocxToMarkdoc(source);
    const markdoc = replaceOperation(imported.markdoc, 'Synthetic source text.', 'Synthetic revised text.')
      + rationale('edit', 'external-facing', 'Synthetic public rationale.');
    const result = await compileMarkdoc(imported.anchoredSource, markdoc, compileOptions);
    const serialized = JSON.stringify(await parts(result.tracked));
    expect(serialized).toContain('Synthetic public rationale.');
    expect(serialized).not.toMatch(/matter|client|privileged|private corpus/iu);
  });

  it('[SDX-MDOC-13][SDX-MDOC-44][SDX-MDOC-60] attributes paired rationale modes on a real public agreement', async () => {
    const fixture = fileURLToPath(new URL(
      '../../../tests/test_documents/open-agreements/letter-of-intent.docx',
      import.meta.url,
    ));
    const imported = await importDocxToMarkdoc(await readFile(fixture));
    const importedIr = requireMarkdoc(imported.markdoc);
    const importedDocument = await DocxDocument.load(imported.anchoredSource);
    const eligibleParagraphIds = new Set(importedDocument.buildDocumentView({ includeSemanticTags: false, showFormatting: false }).nodes
      .filter((node) => !node.table_context && !node.footnote_refs?.length && !node.comments?.length)
      .map((node) => node.id));
    const annotationParagraphIds = new Set(importedIr.annotations.flatMap((annotation) => annotation.anchor.kind === 'point'
      ? [annotation.anchor.point.paragraphId]
      : [annotation.anchor.start.paragraphId, annotation.anchor.end.paragraphId]));
    const paragraph = importedIr.scaffold.find((item) =>
      item.originalText.length >= 30 &&
      item.originalText.length <= 180 &&
      !item.originalText.includes('\n') &&
      eligibleParagraphIds.has(item.id) &&
      !annotationParagraphIds.has(item.id));
    if (!paragraph) throw new Error('real rationale smoke paragraph not found');
    const block = new RegExp(`\\{% para id="${paragraph.id}"[\\s\\S]*?\\{% /para %\\}`);
    const replacement = [
      `{% change id="${paragraph.id}" fingerprint="${paragraph.fingerprint}" style="${paragraph.style}" edit="real-rationale" format="inherit-source-paragraph" %}`,
      '{% before %}', paragraph.originalText, '{% /before %}',
      '{% after %}', `${paragraph.originalText} Clarified.`, '{% /after %}',
      '{% /change %}',
    ].join('\n');
    const internalText = 'Internal synthetic review note for the public fixture.';
    const externalText = 'Clarifies the public agreement language.';
    const markdoc = imported.markdoc.replace(block, replacement)
      + rationale('real-rationale', 'internal', internalText)
      + rationale('real-rationale', 'external-facing', externalText);

    const annotationPresentation = { unspecified: { as: 'preserve' as const } };
    const externalOnly = await compileMarkdoc(imported.anchoredSource, markdoc, { ...compileOptions, annotationPresentation });
    const externalParts = JSON.stringify(await parts(externalOnly.tracked));
    expect(externalOnly.certificate).toMatchObject({
      passed: true,
      rejectAllEqualsSource: true,
      acceptAllEqualsClean: true,
    });
    expect(externalParts).toContain(externalText);
    expect(externalParts).not.toContain(internalText);
    expect(externalParts).not.toContain('data-safe-docx-operation');

    const paired = await compileMarkdoc(imported.anchoredSource, markdoc, {
      ...compileOptions,
      annotationPresentation,
      dangerouslyIncludeInternalComments: true,
    });
    const pairedParts = JSON.stringify(await parts(paired.tracked));
    expect(paired.certificate.passed).toBe(true);
    expect(pairedParts).toContain(externalText);
    expect(pairedParts).toContain(internalText);
    expect(pairedParts).not.toContain('data-safe-docx-operation');
  // This smoke compiles the real agreement twice through the sole tagged-tree
  // comparison spine; shared CI runners can exceed the former 60-second budget.
  }, 120_000);
});

describe('rationale comments on added paragraphs', () => {
  const paragraph = (text: string): string => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
  const cell = (content: string): string => '<w:tbl><w:tblPr/><w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid>'
    + `<w:tr><w:tc><w:tcPr><w:tcW w:w="4000" w:type="dxa"/></w:tcPr>${content}</w:tc></w:tr></w:tbl>`;

  async function resolved(buffer: Buffer, resolve: 'acceptChanges' | 'rejectChanges'): Promise<Document> {
    const document = await DocxDocument.load(buffer);
    await document[resolve]();
    return document.getDocumentXmlClone();
  }

  async function texts(buffer: Buffer, resolve: 'acceptChanges' | 'rejectChanges'): Promise<string[]> {
    const xml = await resolved(buffer, resolve);
    return Array.from(xml.getElementsByTagNameNS('http://schemas.openxmlformats.org/wordprocessingml/2006/main', 'p'))
      .map((element) => element.textContent ?? '');
  }

  /** Every element that contains the only mark of comment `id`, outermost first. */
  function referencePath(xml: string, id: string): string[] {
    const references = Array.from(parseXml(xml).getElementsByTagName('w:commentReference'))
      .filter((element) => element.getAttribute('w:id') === id);
    expect(references).toHaveLength(1);
    const path: string[] = [];
    for (let node = references[0]!.parentNode; node?.nodeType === 1; node = node.parentNode) path.unshift(node.nodeName);
    return path;
  }

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.4.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  it.each([
    ['the last paragraph', paragraph('Alpha.') + paragraph('Omega.'), 'Omega.', ['New.']],
    ['two last paragraphs', paragraph('Alpha.') + paragraph('Omega.'), 'Omega.', ['New.', 'Newer.']],
    ['a paragraph in the middle', paragraph('Alpha.') + paragraph('Omega.'), 'Alpha.', ['New.']],
    ['the last paragraph of a table cell', cell(paragraph('Alpha.')) + paragraph('Omega.'), 'Alpha.', ['New.']],
  ])('tracks the comment mark with %s (#2078)', async (_, body, anchorText, added) => {
    const imported = await importDocxToMarkdoc(await buildDocxFromBodyXml(body));
    const anchor = requireMarkdoc(imported.markdoc).scaffold.find((item) => item.originalText === anchorText)!;
    const insertion = [
      `{% insert-after anchor="${anchor.id}" edit="add" style-source="${anchor.id}" %}`,
      '{% after %}', added.join('\n\n'), '{% /after %}',
      '{% /insert-after %}',
    ].join('\n');
    const result = await compileMarkdoc(
      imported.anchoredSource,
      `${imported.markdoc}\n${insertion}\n${rationale('add', 'external-facing', 'First.')}${rationale('add', 'internal', 'Second.')}`,
      { ...compileOptions, dangerouslyIncludeInternalComments: true },
    );
    const before = await texts(imported.anchoredSource, 'rejectChanges');
    const at = before.indexOf(anchorText) + 1;
    expect(await texts(result.tracked, 'rejectChanges')).toEqual(before);
    expect(await texts(result.tracked, 'acceptChanges')).toEqual([...before.slice(0, at), ...added, ...before.slice(at)]);
    const { document } = await parts(result.tracked);
    expect(componentCounts(document)).toEqual([2, 2, 2]);
    const marks = async (resolve: 'acceptChanges' | 'rejectChanges') =>
      (await resolved(result.tracked, resolve)).getElementsByTagName('w:commentReference').length;
    expect([await marks('acceptChanges'), await marks('rejectChanges')]).toEqual([2, 0]);
    for (const id of ['0', '1']) expect(referencePath(document, id).slice(-3)).toEqual(['w:p', 'w:ins', 'w:r']);
  });

  it('numbers the comment marks apart from the changes in a header', async () => {
    const w = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
    const names = ['Alpha.', 'Beta.', 'Gamma.'];
    const imported = await importDocxToMarkdoc(await buildDocxWithAncillaryParts({
      bodyXml: [...names, 'Omega.'].map(paragraph).join(''),
      sectPrXml: '<w:sectPr><w:headerReference w:type="default" r:id="rIdHeader"/></w:sectPr>',
      relationships: [{
        id: 'rIdHeader', type: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/header', target: 'header1.xml',
      }],
      parts: [{
        path: 'word/header1.xml',
        contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml',
        xml: `<w:hdr xmlns:w="${w}">${paragraph('Draft one')}</w:hdr>`,
      }],
    }));
    const { scaffold } = requireMarkdoc(imported.markdoc);
    const additions = names.map((name, index) => {
      const { id } = scaffold.find((item) => item.originalText === name)!;
      return `{% insert-after anchor="${id}" edit="add-${index}" style-source="${id}" %}\n{% after %}\nNew ${index}.\n{% /after %}\n{% /insert-after %}\n`
        + rationale(`add-${index}`, 'external-facing') + rationale(`add-${index}`, 'internal');
    });
    const headerEdit = imported.markdoc.replace(/\{% para ([^%]*)%\}\nDraft one\n\{% \/para %\}/, (_, attributes) => [
      `{% change ${attributes}edit="header" format="inherit-source-paragraph" %}`,
      '{% before %}', 'Draft one', '{% /before %}', '{% after %}', 'Draft two', '{% /after %}', '{% /change %}',
    ].join('\n'));
    const { tracked } = await compileMarkdoc(
      imported.anchoredSource, `${headerEdit}\n${additions.join('\n')}`, { ...compileOptions, dangerouslyIncludeInternalComments: true },
    );
    const zip = await JSZip.loadAsync(tracked);
    const numbers = await Promise.all(['word/document.xml', 'word/header1.xml'].map(async (part) => {
      const xml = parseXml(await zip.file(part)!.async('string'));
      return ['ins', 'del'].flatMap((name) => Array.from(xml.getElementsByTagNameNS(w, name)).map((element) => element.getAttribute('w:id')));
    }));
    expect(numbers[1]!.length).toBeGreaterThan(0);
    expect(new Set(numbers.flat()).size).toBe(numbers.flat().length);
  });

  it('leaves the comment mark of an edit in a kept paragraph untracked', async () => {
    const imported = await importDocxToMarkdoc(await buildSyntheticDocx({ paragraphs: ['Alpha term.'] }));
    const markdoc = replaceOperation(imported.markdoc, 'Alpha term.', 'Beta term.') + rationale('edit', 'external-facing');
    const { document } = await parts((await compileMarkdoc(imported.anchoredSource, markdoc, compileOptions)).tracked);
    expect(referencePath(document, '0').slice(-2)).toEqual(['w:p', 'w:r']);
  });
});

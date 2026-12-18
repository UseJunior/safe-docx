import { describe, expect, test } from 'vitest';
import { DocxDocument } from '../primitives/document.js';
import { readZipText } from '../primitives/zip.js';
import { parseXml } from '../primitives/xml.js';
import { generateDocx } from './compile.js';
import { checkGeneratedPackage } from './structural-checks.js';
import type { DocumentSpec } from './types.js';

const COMMENT_PARTS = ['word/comments.xml', 'word/commentsExtended.xml', 'word/people.xml'] as const;

function notedSpec(): DocumentSpec {
  return {
    meta: { title: 'Drafting notes', author: 'Jane Doe', createdIso: '2026-06-11T00:00:00Z' },
    sections: [
      {
        blocks: [
          { kind: 'paragraph', runs: [{ kind: 'text', text: 'Recitals.' }] },
          {
            kind: 'paragraph',
            note: { text: 'Confirm the survival period with the client.', author: 'John Smith', dateIso: '2026-06-10T12:00:00Z' },
            runs: [{ kind: 'text', text: 'Confidentiality survives three years.' }],
          },
          {
            kind: 'paragraph',
            note: { text: 'Mirror the governing-law choice from the MSA.' },
            runs: [{ kind: 'text', text: 'Governing law: Delaware.' }],
          },
        ],
      },
    ],
  };
}

/** The same content with no notes declared at all. */
function bareSpec(): DocumentSpec {
  const spec = notedSpec();
  for (const block of spec.sections[0]!.blocks) {
    if (block.kind === 'paragraph') delete block.note;
  }
  return spec;
}

async function generatedCommentXml(): Promise<{ documentXml: string; commentsXml: string }> {
  const buffer = await generateDocx(notedSpec());
  return {
    documentXml: (await readZipText(buffer, 'word/document.xml'))!,
    commentsXml: (await readZipText(buffer, 'word/comments.xml'))!,
  };
}

function directElementChildren(element: Element): Element[] {
  return Array.from(element.childNodes).filter((node): node is Element => node.nodeType === 1);
}

describe('Traceability: separable drafting-note layer', () => {
  test(
    'Scenario: a drafting note becomes an anchored comment',
    async () => {
      let buffer!: Buffer;
      buffer = await generateDocx(notedSpec());
      expect((await checkGeneratedPackage(buffer)).issues).toEqual([]);

      let documentXml!: string;
      let commentsXml!: string;
      documentXml = (await readZipText(buffer, 'word/document.xml'))!;
      commentsXml = (await readZipText(buffer, 'word/comments.xml'))!;
      expect(commentsXml).toBeTruthy();

      {
        for (const part of ['word/commentsExtended.xml', 'word/people.xml']) {
          expect(await readZipText(buffer, part)).toBeTruthy();
        }
        const comments = Array.from(parseXml(commentsXml).getElementsByTagName('w:comment'));
        expect(comments).toHaveLength(2);
        expect(comments[0]!.getAttribute('w:author')).toBe('John Smith');
        expect(comments[0]!.getAttribute('w:date')).toBe('2026-06-10T12:00:00Z');
        // Authorless note falls back to the document author; dateless to createdIso.
        expect(comments[1]!.getAttribute('w:author')).toBe('Jane Doe');
        expect(comments[1]!.getAttribute('w:date')).toBe('2026-06-11T00:00:00Z');
        expect(commentsXml).toContain('Confirm the survival period with the client.');
      }

      {
        const dom = parseXml(documentXml);
        const starts = Array.from(dom.getElementsByTagName('w:commentRangeStart'));
        const ends = Array.from(dom.getElementsByTagName('w:commentRangeEnd'));
        const refs = Array.from(dom.getElementsByTagName('w:commentReference'));
        expect(starts.map((el) => el.getAttribute('w:id'))).toEqual(['1', '2']);
        expect(ends.map((el) => el.getAttribute('w:id'))).toEqual(['1', '2']);
        expect(refs.map((el) => el.getAttribute('w:id'))).toEqual(['1', '2']);
      }
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.4.6
  test(
    'w:comments is the root of the generated comment collection',
    async () => {
      let commentsXml!: string;
      let root!: Element;
      ({ commentsXml } = await generatedCommentXml());
      root = parseXml(commentsXml).documentElement!;
      expect(root.namespaceURI).toBe('http://schemas.openxmlformats.org/wordprocessingml/2006/main');
      expect(root.localName).toBe('comments');
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.4.2
  test(
    'each generated comment ID matches its range and reference IDs',
    async () => {
      let documentXml!: string;
      let commentsXml!: string;
      ({ documentXml, commentsXml } = await generatedCommentXml());
      {
        const comments = parseXml(commentsXml);
        const document = parseXml(documentXml);
        const ids = (name: string, dom: Document) =>
          Array.from(dom.getElementsByTagName(`w:${name}`)).map((element) => element.getAttribute('w:id'));
        expect(ids('comment', comments)).toEqual(['1', '2']);
        expect(ids('commentRangeStart', document)).toEqual(ids('comment', comments));
        expect(ids('commentRangeEnd', document)).toEqual(ids('comment', comments));
        expect(ids('commentReference', document)).toEqual(ids('comment', comments));
      }
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.4.4
  test(
    'commentRangeStart is a direct paragraph child before the anchored content',
    async () => {
      let documentXml!: string;
      ({ documentXml } = await generatedCommentXml());
      {
        const start = parseXml(documentXml).getElementsByTagName('w:commentRangeStart').item(0)!;
        const paragraph = start.parentNode as Element;
        const children = directElementChildren(paragraph);
        const startIndex = children.indexOf(start);
        expect(paragraph.localName).toBe('p');
        expect(startIndex).toBeGreaterThanOrEqual(0);
        expect(children[startIndex + 1]?.localName).toBe('r');
        expect(children[startIndex + 1]?.textContent).toContain('Confidentiality survives three years.');
      }
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.4.3
  test(
    'commentRangeEnd is a direct paragraph child after the anchored content',
    async () => {
      let documentXml!: string;
      ({ documentXml } = await generatedCommentXml());
      {
        const end = parseXml(documentXml).getElementsByTagName('w:commentRangeEnd').item(0)!;
        const paragraph = end.parentNode as Element;
        const children = directElementChildren(paragraph);
        const endIndex = children.indexOf(end);
        expect(paragraph.localName).toBe('p');
        expect(children[endIndex - 1]?.localName).toBe('r');
        expect(children[endIndex - 1]?.textContent).toContain('Confidentiality survives three years.');
      }
    },
  );

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.4.5
  test(
    'commentReference is inside the trailing paragraph run',
    async () => {
      let documentXml!: string;
      ({ documentXml } = await generatedCommentXml());
      {
        const document = parseXml(documentXml);
        const reference = document.getElementsByTagName('w:commentReference').item(0)!;
        const run = reference.parentNode as Element;
        const paragraph = run.parentNode as Element;
        const children = directElementChildren(paragraph);
        expect(run.localName).toBe('r');
        expect(paragraph.localName).toBe('p');
        expect(directElementChildren(run)).toEqual([reference]);
        expect(children.at(-1)).toBe(run);
        expect(children.at(-2)?.localName).toBe('commentRangeEnd');
      }
    },
  );

  test(
    'Scenario: compile-time omission leaves the body identical',
    async () => {
      let withNotes!: Buffer;
      let disabledViaSpec!: Buffer;
      let disabledViaOpts!: Buffer;
      let bare!: Buffer;
      withNotes = await generateDocx(notedSpec());
      disabledViaSpec = await generateDocx({ ...notedSpec(), options: { includeDraftingNotes: false } });
      disabledViaOpts = await generateDocx(notedSpec(), { includeDraftingNotes: false });
      bare = await generateDocx(bareSpec());

      let disabledDocumentXml!: string;
      disabledDocumentXml = (await readZipText(disabledViaSpec, 'word/document.xml'))!;
      expect(disabledDocumentXml).toBeTruthy();

      expect(disabledViaSpec.equals(bare)).toBe(true);
      expect(disabledViaOpts.equals(bare)).toBe(true);

      {
        for (const part of COMMENT_PARTS) {
          expect(await readZipText(disabledViaSpec, part)).toBeNull();
          expect(await readZipText(withNotes, part)).toBeTruthy();
        }
        expect(disabledDocumentXml).not.toMatch(/commentRangeStart|commentRangeEnd|commentReference/);
      }
    },
  );

  test(
    'Scenario: notes can be stripped after generation',
    async () => {
      let doc!: DocxDocument;
      {
        const buffer = await generateDocx(notedSpec());
        doc = await DocxDocument.load(buffer);
        expect((await readZipText(buffer, 'word/comments.xml'))!).toContain('Mirror the governing-law');
      }

      let stripped!: Buffer;
      await doc.deleteComment({ commentId: 1 });
      await doc.deleteComment({ commentId: 2 });
      stripped = (await doc.toBuffer()).buffer;

      {
        const documentXml = (await readZipText(stripped, 'word/document.xml'))!;
        expect(documentXml).not.toMatch(/commentRangeStart|commentRangeEnd|commentReference/);
        const commentsXml = await readZipText(stripped, 'word/comments.xml');
        if (commentsXml !== null) {
          expect(parseXml(commentsXml).getElementsByTagName('w:comment')).toHaveLength(0);
        }
      }

      {
        const result = await checkGeneratedPackage(stripped);
        expect(result.issues).toEqual([]);
        const reloaded = await DocxDocument.load(stripped);
        reloaded.insertParagraphBookmarks('sdx-gen-082');
        const texts = reloaded.readParagraphs().paragraphs.map((p) => p.text);
        expect(texts.join('\n')).toContain('Confidentiality survives three years.');
      }
    },
  );

  test(
    'Scenario: comment metadata is deterministic',
    async () => {
      let spec!: DocumentSpec;
      spec = notedSpec();
      expect(spec.sections[0]!.blocks.some((b) => b.kind === 'paragraph' && b.note?.dateIso)).toBe(true);

      let first!: Buffer;
      let second!: Buffer;
      first = await generateDocx(spec);
      second = await generateDocx(spec);

      expect(second.equals(first)).toBe(true);
      expect(first.length).toBeGreaterThan(0);

      {
        const commentsXml = (await readZipText(first, 'word/comments.xml'))!;
        const comments = Array.from(parseXml(commentsXml).getElementsByTagName('w:comment'));
        expect(comments.map((c) => c.getAttribute('w:id'))).toEqual(['1', '2']);
        const extendedXml = (await readZipText(first, 'word/commentsExtended.xml'))!;
        const paraIds = Array.from(parseXml(extendedXml).getElementsByTagName('w15:commentEx')).map((el) =>
          el.getAttribute('w15:paraId'),
        );
        expect(paraIds).toEqual(['00000001', '00000002']);
        expect(commentsXml).toContain('w14:paraId="00000001"');
              }
    },
  );

  test('phase 6 drafting-notes artifact loads with comments visible to the comment APIs', async () => {
    const buffer = await generateDocx(notedSpec());
    const doc = await DocxDocument.load(buffer);
    doc.insertParagraphBookmarks('sdx-gen-phase6');
    const texts = doc.readParagraphs().paragraphs.map((p) => p.text);
    expect(texts.join('\n')).toContain('Governing law: Delaware.');
    const commentsXml = (await readZipText(buffer, 'word/comments.xml'))!;
    expect(commentsXml).toContain('Mirror the governing-law choice from the MSA.');
    const { writeIntegrationArtifact } = await import('../integration/output-artifacts.js');
    const outputPath = await writeIntegrationArtifact('generation-phase6-drafting-notes.docx', buffer);
    expect(outputPath).toContain('generation-phase6-drafting-notes.docx');
  });
});

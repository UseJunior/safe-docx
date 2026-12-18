/**
 * VML text boxes host nested WordprocessingML paragraph stories.
 *
 * @conformance ECMA-376 edition 5, Part 4 § 14.9.1.1
 * @conformance ECMA-376 edition 5, Part 4 § 19.1.2.22
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
 * @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.5
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.3
 * @see https://github.com/UseJunior/safe-docx/issues/713
 * @see https://github.com/UseJunior/safe-docx/issues/726
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import JSZip from 'jszip';
import { XMLSerializer } from '@xmldom/xmldom';
import { describe, expect, test } from 'vitest';
import { DocxArchive, OOXML, parseXml } from '@usejunior/docx-core';
import {
  buildDocxFromBodyXml,
  COMPLETE_PAGE_FIELD,
} from '../testing/ooxml-fixtures.js';
import { groupElementsByTagNameNS } from '../markupCompatibility.js';
import {
  compareDocumentsAtomizer as compareDocumentsAtomizerRedacted,
} from './pipeline.js';
import {
  UnsupportedTextBoxRevisionError,
} from './textBoxRevisionSafety.js';
import {
  acceptAllChanges,
  rejectAllChanges,
} from './trackChangesAcceptorAst.js';

// These tests read refusal details, which the default errorDetail
// ('redacted') removes; ask for them explicitly.
const compareDocumentsAtomizer: typeof compareDocumentsAtomizerRedacted = (original, revised, options = {}) =>
  compareDocumentsAtomizerRedacted(original, revised, { errorDetail: 'full', ...options });



const TEXT_BOX_NAMESPACES = {
  v: 'urn:schemas-microsoft-com:vml',
  o: 'urn:schemas-microsoft-com:office:office',
  r: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
} as const;
const DRAWINGML_NAMESPACES = {
  wp: 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing',
  a: 'http://schemas.openxmlformats.org/drawingml/2006/main',
  wps: 'http://schemas.microsoft.com/office/word/2010/wordprocessingShape',
} as const;
const HEADER_RELATIONSHIP =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/header';
const FOOTER_RELATIONSHIP =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer';

function paragraph(text: string): string {
  return `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
}

interface TextBoxFixtureOptions {
  paragraphId?: string;
  shapeId?: string;
  hyperlinkId?: string;
}

function paragraphWithTextBox(
  text: string,
  {
    paragraphId = '20000001',
    shapeId = 'shape1',
    hyperlinkId,
  }: TextBoxFixtureOptions = {},
): string {
  const storyText = hyperlinkId
    ? `<w:hyperlink r:id="${hyperlinkId}"><w:r><w:t>${text}</w:t></w:r></w:hyperlink>`
    : `<w:r><w:t>${text}</w:t></w:r>`;
  return paragraphWithTextBoxStory(storyText, {
    paragraphId,
    shapeId,
  });
}

function paragraphWithTextBoxStory(
  storyXml: string,
  {
    paragraphId = '20000001',
    shapeId = 'shape1',
  }: TextBoxFixtureOptions = {},
): string {
  return (
    `<w:p><w:r><w:pict>` +
    `<v:shape id="${shapeId}" o:spid="_x0000_s1026">` +
    `<v:textbox><w:txbxContent>` +
    `<w:p w14:paraId="${paragraphId}" w14:textId="${paragraphId}">` +
    storyXml +
    `</w:p>` +
    `</w:txbxContent></v:textbox>` +
    `</v:shape></w:pict></w:r></w:p>`
  );
}

function paragraphWithTextBoxParagraphs(storyParagraphs: string): string {
  return (
    '<w:p><w:r><w:pict><v:shape id="bookmark-shape" o:spid="_x0000_s1099">' +
    '<v:textbox><w:txbxContent>' + storyParagraphs +
    '</w:txbxContent></v:textbox></v:shape></w:pict></w:r></w:p>'
  );
}

/**
 * A DrawingML text box: `wps:txbx/w:txbxContent`, with no VML anywhere.
 *
 * `w:txbxContent` is in the `w:` namespace whichever host wraps it, so the
 * story walk finds this box exactly as it finds a VML one — but there is no
 * `v:shape` ancestor for `scaffoldFingerprint` to describe.
 * `spec-compliance/CONFORMANCE.md` (ECMA-PART4-14-9-1-1) puts this box
 * outside the covered subset. See issue #795.
 */
/** The `w:drawing` payload of a DrawingML text box, without its paragraph. */
function drawingMlBoxContent(text: string): string {
  return (
    `<w:drawing><wp:inline>` +
    `<wp:extent cx="2000000" cy="500000"/>` +
    `<wp:docPr id="1" name="Box 1"/>` +
    `<a:graphic><a:graphicData>` +
    `<wps:wsp><wps:txbx><w:txbxContent>` +
    `<w:p w14:paraId="30000001" w14:textId="30000001"><w:r><w:t>${text}</w:t></w:r></w:p>` +
    `</w:txbxContent></wps:txbx></wps:wsp>` +
    `</a:graphicData></a:graphic></wp:inline></w:drawing>`
  );
}

/** The `w:pict` payload of a VML text box, without its paragraph. */
function vmlBoxContent(text: string): string {
  return (
    `<w:pict><v:shape id="shape1" o:spid="_x0000_s1026">` +
    `<v:textbox><w:txbxContent>` +
    `<w:p w14:paraId="20000001" w14:textId="20000001"><w:r><w:t>${text}</w:t></w:r></w:p>` +
    `</w:txbxContent></v:textbox>` +
    `</v:shape></w:pict>`
  );
}

function paragraphWithDrawingMlTextBox(
  text: string,
  { extentCx = '2000000', shapeName = 'Box 1' } = {},
): string {
  return (
    `<w:p><w:r><w:drawing><wp:inline>` +
    `<wp:extent cx="${extentCx}" cy="500000"/>` +
    `<wp:docPr id="1" name="${shapeName}"/>` +
    `<a:graphic><a:graphicData>` +
    `<wps:wsp><wps:txbx><w:txbxContent>` +
    `<w:p w14:paraId="30000001" w14:textId="30000001"><w:r><w:t>${text}</w:t></w:r></w:p>` +
    `</w:txbxContent></wps:txbx></wps:wsp>` +
    `</a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`
  );
}

function drawingMlAncillaryStory(
  kind: 'header' | 'footer',
  text: string,
): string {
  const root = kind === 'header' ? 'hdr' : 'ftr';
  return (
    `<?xml version="1.0"?>` +
    `<w:${root} xmlns:w="${OOXML.W_NS}"` +
    ` xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml"` +
    ` xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"` +
    Object.entries(DRAWINGML_NAMESPACES)
      .map(([prefix, uri]) => ` xmlns:${prefix}="${uri}"`)
      .join('') +
    `>` +
    paragraphWithDrawingMlTextBox(text) +
    `</w:${root}>`
  );
}

function ancillaryStory(
  kind: 'header' | 'footer',
  text: string,
  shapeId = 'shape1',
  hyperlinkId?: string,
): string {
  const root = kind === 'header' ? 'hdr' : 'ftr';
  return (
    `<?xml version="1.0"?>` +
    `<w:${root} xmlns:w="${OOXML.W_NS}"` +
    ` xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml"` +
    ` xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"` +
    ` xmlns:v="urn:schemas-microsoft-com:vml"` +
    ` xmlns:o="urn:schemas-microsoft-com:office:office">` +
    paragraphWithTextBox(text, { shapeId, hyperlinkId }) +
    `</w:${root}>`
  );
}

interface SelectedStoryFixtureOptions {
  text: string;
  target?: string;
  shapeId?: string;
  bodyXml?: string;
  sectPrXml?: string;
  storyHyperlinkId?: string;
  storyHyperlinkTarget?: string;
}

async function selectedStoryFixture(
  kind: 'header' | 'footer',
  options: SelectedStoryFixtureOptions,
): Promise<Buffer> {
  const target = options.target ?? `${kind}1.xml`;
  const relationshipId = kind === 'header' ? 'rIdHeader' : 'rIdFooter';
  const archive = await DocxArchive.load(
    await buildDocxFromBodyXml(
      options.bodyXml ?? paragraph('Body'),
      [],
      {
        namespaces: {
          r: 'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
        },
      },
    ),
  );
  archive.setDocumentXml(
    (await archive.getDocumentXml()).replace(
      '<w:sectPr/>',
      options.sectPrXml ??
        `<w:sectPr><w:${kind}Reference w:type="default" r:id="${relationshipId}"/></w:sectPr>`,
    ),
  );
  archive.setFile(
    'word/_rels/document.xml.rels',
    `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
      `<Relationship Id="${relationshipId}"` +
      ` Type="${kind === 'header' ? HEADER_RELATIONSHIP : FOOTER_RELATIONSHIP}"` +
      ` Target="${target}"/>` +
      `</Relationships>`,
  );
  archive.setFile(
    `word/${target}`,
    ancillaryStory(
      kind,
      options.text,
      options.shapeId,
      options.storyHyperlinkId,
    ),
  );
  if (options.storyHyperlinkId && options.storyHyperlinkTarget) {
    archive.setFile(
      `word/_rels/${target}.rels`,
      `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">` +
        `<Relationship Id="${options.storyHyperlinkId}"` +
        ` Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink"` +
        ` Target="${options.storyHyperlinkTarget}" TargetMode="External"/>` +
        `</Relationships>`,
    );
  }
  return archive.save();
}

function selectedHeaderFixture(options: SelectedStoryFixtureOptions): Promise<Buffer> {
  return selectedStoryFixture('header', options);
}

function selectedFooterFixture(options: SelectedStoryFixtureOptions): Promise<Buffer> {
  return selectedStoryFixture('footer', options);
}

async function documentXml(docx: Buffer): Promise<string> {
  return (await DocxArchive.load(docx)).getDocumentXml();
}

function textBoxText(documentXml: string, index = 0): string {
  return (
    parseXml(documentXml)
      .getElementsByTagNameNS(OOXML.W_NS, 'txbxContent')
      .item(index)?.textContent ?? ''
  );
}

function paragraphText(documentXml: string, index = 0): string {
  return (
    parseXml(documentXml)
      .getElementsByTagNameNS(OOXML.W_NS, 'p')
      .item(index)?.textContent ?? ''
  );
}

function hasTrackedRevisionAncestor(element: Element): boolean {
  let ancestor: Node | null = element.parentNode;
  while (ancestor?.nodeType === 1) {
    const candidate = ancestor as Element;
    if (
      candidate.namespaceURI === OOXML.W_NS &&
      (candidate.localName === 'ins' || candidate.localName === 'del')
    ) {
      return true;
    }
    ancestor = ancestor.parentNode;
  }
  return false;
}

// These round trips compare multi-story DOCX packages end to end. They finish
// well inside vitest's 5s default alone but overrun it when the whole suite runs
// in parallel (release preflight), so the file sets an explicit per-test timeout
// instead of raising the global default.
const LOAD_SENSITIVE_TIMEOUT_MS = 30_000;

describe('VML text-box story comparison (#713)', { timeout: LOAD_SENSITIVE_TIMEOUT_MS }, () => {
  // @conformance ECMA-376 edition 5, Part 4 § 14.9.1.1
  // @conformance ECMA-376 edition 5, Part 4 § 19.1.2.22
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  test('reserves generated bookmark names across outer and text-box stories', async () => {
    const original = await buildDocxFromBodyXml(
      '<w:p><w:bookmarkStart w:id="1" w:name="OuterRange"/>' +
        '<w:r><w:t>outer doomed</w:t></w:r></w:p>' +
        '<w:p><w:r><w:t xml:space="preserve">outer </w:t></w:r><w:r><w:t>survivor</w:t></w:r>' +
          '<w:bookmarkEnd w:id="1"/></w:p>' +
        paragraphWithTextBoxParagraphs(
          '<w:p w14:paraId="21000001" w14:textId="21000001">' +
            '<w:bookmarkStart w:id="2" w:name="BoxRange"/>' +
            '<w:r><w:t>box doomed</w:t></w:r></w:p>' +
          '<w:p w14:paraId="21000002" w14:textId="21000002">' +
            '<w:r><w:t xml:space="preserve">box </w:t></w:r><w:r><w:t>survivor</w:t></w:r>' +
            '<w:bookmarkEnd w:id="2"/></w:p>',
        ),
      [],
      { namespaces: TEXT_BOX_NAMESPACES },
    );
    const revised = await buildDocxFromBodyXml(
      // Revised starts sit after the first word, a position Accept All cannot
      // reach from the original starts, so both splits (and names) stand.
      '<w:p><w:r><w:t xml:space="preserve">outer </w:t></w:r>' +
        '<w:bookmarkStart w:id="1" w:name="OuterRange"/>' +
        '<w:r><w:t>survivor</w:t></w:r><w:bookmarkEnd w:id="1"/></w:p>' +
        paragraphWithTextBoxParagraphs(
          '<w:p w14:paraId="21000002" w14:textId="21000002">' +
            '<w:r><w:t xml:space="preserve">box </w:t></w:r>' +
            '<w:bookmarkStart w:id="2" w:name="BoxRange"/>' +
            '<w:r><w:t>survivor</w:t></w:r><w:bookmarkEnd w:id="2"/></w:p>',
        ),
      [],
      { namespaces: TEXT_BOX_NAMESPACES },
    );

    const result = await compareDocumentsAtomizer(original, revised);
    const output = parseXml(await documentXml(result.document));
    const names = Array.from(output.getElementsByTagName('w:bookmarkStart'))
      .map((start) => start.getAttribute('w:name'))
      .filter((name): name is string => name !== null);
    const generatedNames = names.filter((name) => name.startsWith('_safe_docx_original_'));

    expect(new Set(names).size).toBe(names.length);
    expect(generatedNames).toHaveLength(2);
    expect(new Set(generatedNames).size).toBe(2);
  });

  // @conformance ECMA-376 edition 5, Part 4 § 14.9.1.1
  // @conformance ECMA-376 edition 5, Part 4 § 19.1.2.22
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  test('emits a text-only revision inside w:txbxContent', async () => {
    const original = await buildDocxFromBodyXml(
        paragraphWithTextBox('05 Main Street'),
        [],
        { namespaces: TEXT_BOX_NAMESPACES },
      );
    const revised = await buildDocxFromBodyXml(
        paragraphWithTextBox('405 Main Street'),
        [],
        { namespaces: TEXT_BOX_NAMESPACES },
      );

    const result = await compareDocumentsAtomizer(original, revised, {
      });
    const outputXml = await documentXml(result.document);

    {
      const output = parseXml(outputXml);
      const textBox = output
        .getElementsByTagNameNS(OOXML.W_NS, 'txbxContent')
        .item(0);
      expect(textBox).not.toBeNull();
      expect(
        textBox!.getElementsByTagNameNS(OOXML.W_NS, 'ins').length,
      ).toBeGreaterThan(0);
      expect(
        textBox!.getElementsByTagNameNS(OOXML.W_NS, 'del').length,
      ).toBeGreaterThan(0);
      const shapes = output.getElementsByTagNameNS(
        'urn:schemas-microsoft-com:vml',
        'shape',
      );
      const pict = output.getElementsByTagNameNS(OOXML.W_NS, 'pict').item(0);
      expect(shapes.length).toBe(1);
      expect(pict).not.toBeNull();
      expect(hasTrackedRevisionAncestor(pict!)).toBe(false);
    }
    expect(textBoxText(acceptAllChanges(outputXml))).toBe('405 Main Street');
    expect(textBoxText(rejectAllChanges(outputXml))).toBe('05 Main Street');
  });

  // @conformance ECMA-376 edition 5, Part 4 § 14.9.1.1
  // @conformance ECMA-376 edition 5, Part 4 § 19.1.2.22
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  test('represents mixed body and text-box edits independently', async () => {
    const original = await buildDocxFromBodyXml(
        paragraph('Original body') + paragraphWithTextBox('Original notice'),
        [],
        { namespaces: TEXT_BOX_NAMESPACES },
      );
    const revised = await buildDocxFromBodyXml(
        paragraph('Revised body') + paragraphWithTextBox('Revised notice'),
        [],
        { namespaces: TEXT_BOX_NAMESPACES },
      );

    const result = await compareDocumentsAtomizer(original, revised, {
      });
    const outputXml = await documentXml(result.document);

    {
      const accepted = acceptAllChanges(outputXml);
      const rejected = rejectAllChanges(outputXml);
      expect(paragraphText(accepted)).toBe('Revised body');
      expect(textBoxText(accepted)).toBe('Revised notice');
      expect(paragraphText(rejected)).toBe('Original body');
      expect(textBoxText(rejected)).toBe('Original notice');
    }
  });

  // @conformance ECMA-376 edition 5, Part 4 § 14.9.1.1
  // @conformance ECMA-376 edition 5, Part 4 § 19.1.2.22
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  test('keeps multiple changed stories in their original shape order', async () => {
    const original = await buildDocxFromBodyXml(
        paragraphWithTextBox('Alpha', {
          paragraphId: '20000001',
          shapeId: 'shape1',
        }) +
          paragraphWithTextBox('Beta', {
            paragraphId: '20000002',
            shapeId: 'shape2',
          }),
        [],
        { namespaces: TEXT_BOX_NAMESPACES },
      );
    const revised = await buildDocxFromBodyXml(
        paragraphWithTextBox('Alpha revised', {
          paragraphId: '20000001',
          shapeId: 'shape1',
        }) +
          paragraphWithTextBox('Beta revised', {
            paragraphId: '20000002',
            shapeId: 'shape2',
          }),
        [],
        { namespaces: TEXT_BOX_NAMESPACES },
      );

    const result = await compareDocumentsAtomizer(original, revised, {
      });
    const outputXml = await documentXml(result.document);

    {
      const accepted = acceptAllChanges(outputXml);
      const rejected = rejectAllChanges(outputXml);
      expect([textBoxText(accepted, 0), textBoxText(accepted, 1)]).toEqual([
        'Alpha revised',
        'Beta revised',
      ]);
      expect([textBoxText(rejected, 0), textBoxText(rejected, 1)]).toEqual([
        'Alpha',
        'Beta',
      ]);
    }
  });

  // @conformance ECMA-376 edition 5, Part 4 § 14.9.1.1
  // @conformance ECMA-376 edition 5, Part 4 § 19.1.2.22
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  test('supports a stable resolved hyperlink around changed story text', async () => {
    const relationships = [{ id: 'rId5', target: 'https://example.test/' }];
    const original = await buildDocxFromBodyXml(
        paragraphWithTextBox('Original notice', { hyperlinkId: 'rId5' }),
        relationships,
        { namespaces: TEXT_BOX_NAMESPACES },
      );
    const revised = await buildDocxFromBodyXml(
        paragraphWithTextBox('Revised notice', { hyperlinkId: 'rId5' }),
        relationships,
        { namespaces: TEXT_BOX_NAMESPACES },
      );

    const result = await compareDocumentsAtomizer(original, revised, {
      });
    const outputXml = await documentXml(result.document);

    {
      const output = parseXml(outputXml);
      const textBox = output
        .getElementsByTagNameNS(OOXML.W_NS, 'txbxContent')
        .item(0)!;
      expect(
        textBox.getElementsByTagNameNS(OOXML.W_NS, 'hyperlink').length,
      ).toBe(1);
      expect(textBoxText(acceptAllChanges(outputXml))).toBe('Revised notice');
      expect(textBoxText(rejectAllChanges(outputXml))).toBe('Original notice');
    }
  });

  // @conformance ECMA-376 edition 5, Part 4 § 14.9.1.1
  // @conformance ECMA-376 edition 5, Part 4 § 19.1.2.22
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  test('preserves direct formatting and an unchanged complex field', async () => {
    const story = (text: string): string =>
      `<w:r><w:rPr><w:b/></w:rPr><w:t>${text}</w:t></w:r>` +
      COMPLETE_PAGE_FIELD;
    const original = await buildDocxFromBodyXml(
        paragraphWithTextBoxStory(story('Original notice ')),
        [],
        { namespaces: TEXT_BOX_NAMESPACES },
      );
    const revised = await buildDocxFromBodyXml(
        paragraphWithTextBoxStory(story('Revised notice ')),
        [],
        { namespaces: TEXT_BOX_NAMESPACES },
      );

    const result = await compareDocumentsAtomizer(original, revised, {
      });
    const outputXml = await documentXml(result.document);

    {
      const output = parseXml(outputXml);
      const textBox = output
        .getElementsByTagNameNS(OOXML.W_NS, 'txbxContent')
        .item(0)!;
      expect(textBox.getElementsByTagNameNS(OOXML.W_NS, 'b').length)
        .toBeGreaterThan(0);
      expect(textBox.getElementsByTagNameNS(OOXML.W_NS, 'fldChar').length)
        .toBe(3);
      expect(textBoxText(acceptAllChanges(outputXml)))
        .toBe('Revised notice  PAGE 1');
      expect(textBoxText(rejectAllChanges(outputXml)))
        .toBe('Original notice  PAGE 1');
    }
  });

  // @conformance ECMA-376 edition 5, Part 4 § 14.9.1.1
  // @conformance ECMA-376 edition 5, Part 4 § 19.1.2.22
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  test('tracks the story and lists the drawing when the VML shape scaffold changes', async () => {
    const original = await buildDocxFromBodyXml(
        paragraphWithTextBox('Original', { shapeId: 'shape1' }),
        [],
        { namespaces: TEXT_BOX_NAMESPACES },
      );
    // The same shape (same id) resized: a scaffold change on a paired box.
    // Until #1382 this refused the comparison. Drawing geometry has no
    // revision markup, so the story is tracked, the revised shape carried and
    // the drawing listed; pipeline-text-box-drawing-shape.test.ts covers the
    // representation in detail. A changed shape *id* is a different box,
    // tracked as deleted and inserted (#1031).
    const revised = await buildDocxFromBodyXml(
        paragraphWithTextBox('Revised', { shapeId: 'shape1' }).replace(
          '<v:shape id="shape1"',
          '<v:shape id="shape1" style="width:300pt"',
        ),
        [],
        { namespaces: TEXT_BOX_NAMESPACES },
      );

    const result = await compareDocumentsAtomizer(original, revised, {});
    const outputXml = await documentXml(result.document);

    expect(textBoxText(acceptAllChanges(outputXml))).toBe('Revised');
    expect(textBoxText(rejectAllChanges(outputXml))).toBe('Original');
    expect(result.unrepresentedChanges).toEqual([
      expect.objectContaining({
        scope: 'drawing',
        drawing: expect.objectContaining({ partPath: 'word/document.xml', index: 0, name: 'shape1' }),
      }),
    ]);
  });

  // @conformance ECMA-376 edition 5, Part 4 § 14.9.1.1
  // @conformance ECMA-376 edition 5, Part 4 § 19.1.2.22
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  test('tracks a story edit in a DrawingML text box with no VML fallback', async () => {
    // The scaffolds are byte-identical on both sides. Until #1383 the box was
    // refused because no v:shape was there to fingerprint (#795); its
    // wps:wsp host is now fingerprinted instead, so the story is redlined.
    const originalBody = paragraphWithDrawingMlTextBox('Original');
    const revisedBody = paragraphWithDrawingMlTextBox('Revised');
    const scaffoldOf = (body: string): string =>
      body.slice(0, body.indexOf('<w:txbxContent'));

    const original = await buildDocxFromBodyXml(originalBody, [], {
        namespaces: DRAWINGML_NAMESPACES,
      });
    const revised = await buildDocxFromBodyXml(revisedBody, [], {
        namespaces: DRAWINGML_NAMESPACES,
      });

    const result = await compareDocumentsAtomizer(original, revised, {});
    const outputXml = await documentXml(result.document);

    expect(scaffoldOf(revisedBody)).toBe(scaffoldOf(originalBody));
    expect(originalBody).not.toContain('<v:shape');
    expect(result.engine).toBe('tagged-tree');
    expect(textBoxText(acceptAllChanges(outputXml))).toBe('Revised');
    expect(textBoxText(rejectAllChanges(outputXml))).toBe('Original');
    expect(result.unrepresentedChanges).toBeUndefined();
  });

  // @conformance ECMA-376 edition 5, Part 4 § 14.9.1.1
  // @conformance ECMA-376 edition 5, Part 4 § 19.1.2.22
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  test('tracks a story edit in a header DrawingML text box with no VML fallback', async () => {
    const withDrawingMlHeader = async (text: string): Promise<Buffer> => {
      const archive = await DocxArchive.load(
        await selectedHeaderFixture({ text: 'placeholder' }),
      );
      archive.setFile('word/header1.xml', drawingMlAncillaryStory('header', text));
      return archive.save();
    };
    const original = await withDrawingMlHeader('Original header');
    const revised = await withDrawingMlHeader('Revised header');

    const result = await compareDocumentsAtomizer(original, revised, {});
    const headerXml = (await (await DocxArchive.load(result.document)).getFile('word/header1.xml'))!;

    expect(textBoxText(acceptAllChanges(headerXml))).toBe('Revised header');
    expect(textBoxText(rejectAllChanges(headerXml))).toBe('Original header');
    expect(result.unrepresentedChanges).toBeUndefined();
  });

  // @conformance ECMA-376 edition 5, Part 4 § 14.9.1.1
  // @conformance ECMA-376 edition 5, Part 4 § 19.1.2.22
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  test('control: non-v:shape VML hosts stay pairable', async () => {
    // `v:textbox` belongs to `EG_ShapeElements`, so `v:rect`, `v:roundrect`
    // and `v:oval` host stories exactly as `v:shape` does. Failing closed on
    // an unpairable scaffold must not sweep these up: recognising the host by
    // the literal name `v:shape` reports "no scaffold" for all three and
    // refuses VML the engine handles fine.
    const hostedBox = (host: string, text: string): string =>
      `<w:p><w:r><w:pict>` +
      `<v:${host} id="host1" o:spid="_x0000_s1026">` +
      `<v:textbox><w:txbxContent>` +
      `<w:p w14:paraId="20000001" w14:textId="20000001"><w:r><w:t>${text}</w:t></w:r></w:p>` +
      `</w:txbxContent></v:textbox>` +
      `</v:${host}></w:pict></w:r></w:p>`;
    const redlined: string[] = [];

    {
      for (const host of ['rect', 'roundrect', 'oval']) {
        const result = await compareDocumentsAtomizer(
          await buildDocxFromBodyXml(hostedBox(host, 'Original'), [], {
            namespaces: TEXT_BOX_NAMESPACES,
          }),
          await buildDocxFromBodyXml(hostedBox(host, 'Revised'), [], {
            namespaces: TEXT_BOX_NAMESPACES,
          }),
          {},
        );
        const outputXml = await documentXml(result.document);
        if (
          textBoxText(acceptAllChanges(outputXml)) === 'Revised' &&
          textBoxText(rejectAllChanges(outputXml)) === 'Original'
        ) {
          redlined.push(host);
        }
      }
    }

    expect(redlined).toEqual(['rect', 'roundrect', 'oval']);
  });

  // @conformance ECMA-376 edition 5, Part 4 § 14.9.1.1
  // @conformance ECMA-376 edition 5, Part 4 § 19.1.2.22
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  test('control: an mc:AlternateContent twin box is not refused', async () => {
    // Word stores an ordinary text box twice — a DrawingML `mc:Choice` and a
    // VML `mc:Fallback`. The DrawingML copy has no VML host of its own, so a
    // scaffold guard that fails closed without noticing the twin would refuse
    // the commonest text box Word produces. Which copy of a twin governs is
    // the mc-aware story walk's question (#794); this pins that #795 does not
    // answer it by refusing the document.
    const twin = (text: string): string =>
      `<w:p><w:r><mc:AlternateContent>` +
      `<mc:Choice Requires="wps">${drawingMlBoxContent(text)}</mc:Choice>` +
      `<mc:Fallback>${vmlBoxContent(text)}</mc:Fallback>` +
      `</mc:AlternateContent></w:r></w:p>`;
    const namespaces = { ...TEXT_BOX_NAMESPACES, ...DRAWINGML_NAMESPACES };
    const original = await buildDocxFromBodyXml(twin('Original'), [], { namespaces });
    const revised = await buildDocxFromBodyXml(twin('Revised'), [], { namespaces });

    const result = await compareDocumentsAtomizer(original, revised, {
      });

    expect(result.engine).toBe('tagged-tree');
  });

  // @conformance ECMA-376 edition 5, Part 4 § 14.9.1.1
  // @conformance ECMA-376 edition 5, Part 4 § 19.1.2.22
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  test('control: a pairable VML scaffold still admits the story change', async () => {
    // Negative control for the two tests above. Tightening the guard to reject
    // an unpairable scaffold must not make it reject everything: an identical,
    // *pairable* v:shape scaffold has to stay green, or the red tests above
    // would pass for the wrong reason.
    const original = await buildDocxFromBodyXml(paragraphWithTextBox('Original'), [], {
        namespaces: TEXT_BOX_NAMESPACES,
      });
    const revised = await buildDocxFromBodyXml(paragraphWithTextBox('Revised'), [], {
        namespaces: TEXT_BOX_NAMESPACES,
      });

    const result = await compareDocumentsAtomizer(original, revised, {
      });
    const outputXml = await documentXml(result.document);

    expect(result.engine).toBe('tagged-tree');
    expect(textBoxText(acceptAllChanges(outputXml))).toBe('Revised');
    expect(textBoxText(rejectAllChanges(outputXml))).toBe('Original');
  });

  // @conformance ECMA-376 edition 5, Part 4 § 14.9.1.1
  // @conformance ECMA-376 edition 5, Part 4 § 19.1.2.22
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  test('tracks an inserted text box instead of refusing its topology', async () => {
    // Until #1031 this pinned an UnsupportedTextBoxRevisionError. An inserted
    // box is now a tracked object insertion; pipeline-text-box-lifecycle.test.ts
    // covers the representation in detail.
    const original = await buildDocxFromBodyXml(paragraph('Body'));
    const revised = await buildDocxFromBodyXml(
        paragraph('Body') + paragraphWithTextBox('Inserted'),
        [],
        { namespaces: TEXT_BOX_NAMESPACES },
      );

    const result = await compareDocumentsAtomizer(original, revised);
    const outputXml = await documentXml(result.document);

    expect(textBoxText(acceptAllChanges(outputXml))).toBe('Inserted');
    expect(
      parseXml(rejectAllChanges(outputXml))
        .getElementsByTagNameNS(OOXML.W_NS, 'txbxContent'),
    ).toHaveLength(0);
  });

  // @conformance ECMA-376 edition 5, Part 4 § 14.9.1.1
  // @conformance ECMA-376 edition 5, Part 4 § 19.1.2.22
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  test('tracks an outer-story edit in a box holding a nested text box (#1380)', async () => {
    const nestedStory = (text: string): string =>
      `<w:r><w:t>${text}</w:t></w:r>` +
      `<w:r><w:pict><v:shape id="nested" o:spid="_x0000_s1099">` +
      `<v:textbox><w:txbxContent><w:p><w:r><w:t>Nested</w:t></w:r></w:p>` +
      `</w:txbxContent></v:textbox></v:shape></w:pict></w:r>`;
    const original = await buildDocxFromBodyXml(
        paragraphWithTextBoxStory(nestedStory('Original')),
        [],
        { namespaces: TEXT_BOX_NAMESPACES },
      );
    const revised = await buildDocxFromBodyXml(
        paragraphWithTextBoxStory(nestedStory('Revised')),
        [],
        { namespaces: TEXT_BOX_NAMESPACES },
      );

    const result = await compareDocumentsAtomizer(original, revised, {});
    const outputXml = await documentXml(result.document);

    {
      const accepted = acceptAllChanges(outputXml);
      const rejected = rejectAllChanges(outputXml);
      expect(textBoxText(accepted)).toBe('RevisedNested');
      expect(textBoxText(rejected)).toBe('OriginalNested');
      const nested = parseXml(outputXml)
        .getElementsByTagNameNS(OOXML.W_NS, 'txbxContent')
        .item(1);
      expect(nested?.textContent).toBe('Nested');
      expect(hasTrackedRevisionAncestor(nested!)).toBe(false);
    }
  });

  // @conformance ECMA-376 edition 5, Part 4 § 14.9.1.1
  // @conformance ECMA-376 edition 5, Part 4 § 19.1.2.22
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  test('uses per-story tagged safety for a changed story', async () => {
    const original = await buildDocxFromBodyXml(
        paragraphWithTextBox('Original'),
        [],
        { namespaces: TEXT_BOX_NAMESPACES },
      );
    const revised = await buildDocxFromBodyXml(
        paragraphWithTextBox('Revised'),
        [],
        { namespaces: TEXT_BOX_NAMESPACES },
      );
    let result!: Awaited<ReturnType<typeof compareDocumentsAtomizer>>;

    result = await compareDocumentsAtomizer(original, revised);

    {
      const xml = await (await DocxArchive.load(result.document)).getDocumentXml();
      expect(parseXml(acceptAllChanges(xml)).documentElement.textContent).toContain('Revised');
      expect(parseXml(rejectAllChanges(xml)).documentElement.textContent).toContain('Original');
    }
  });

  // @conformance ECMA-376 edition 5, Part 4 § 14.9.1.1
  // @conformance ECMA-376 edition 5, Part 4 § 19.1.2.22
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  test('tracks a story hyperlink whose target changes', async () => {
    const original = await buildDocxFromBodyXml(
        paragraphWithTextBox('Original', { hyperlinkId: 'rId5' }),
        [{ id: 'rId5', target: 'https://example.test/original' }],
        { namespaces: TEXT_BOX_NAMESPACES },
      );
    const revised = await buildDocxFromBodyXml(
        paragraphWithTextBox('Revised', { hyperlinkId: 'rId5' }),
        [{ id: 'rId5', target: 'https://example.test/revised' }],
        { namespaces: TEXT_BOX_NAMESPACES },
      );
    const result = await compareDocumentsAtomizer(original, revised);

    {
      const archive = await DocxArchive.load(result.document);
      const xml = await archive.getDocumentXml();
      const targets = new Map(
        Array.from(
          parseXml((await archive.getFile('word/_rels/document.xml.rels'))!)
            .getElementsByTagName('Relationship'),
        ).map((relationship) => [
          relationship.getAttribute('Id'),
          relationship.getAttribute('Target'),
        ]),
      );
      const linkTarget = (projected: string): string | null | undefined => {
        const hyperlink = parseXml(projected)
          .getElementsByTagNameNS(OOXML.W_NS, 'txbxContent')
          .item(0)
          ?.getElementsByTagNameNS(OOXML.W_NS, 'hyperlink')
          .item(0);
        return targets.get(hyperlink?.getAttributeNS(OOXML.R_NS, 'id') ?? '');
      };
      expect(textBoxText(acceptAllChanges(xml))).toBe('Revised');
      expect(textBoxText(rejectAllChanges(xml))).toBe('Original');
      expect(linkTarget(acceptAllChanges(xml))).toBe('https://example.test/revised');
      expect(linkTarget(rejectAllChanges(xml))).toBe('https://example.test/original');
    }
  });

  // @conformance ECMA-376 edition 5, Part 4 § 14.9.1.1
  // @conformance ECMA-376 edition 5, Part 4 § 19.1.2.22
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  test('ignores unselected header text boxes instead of pairing raw filenames', async () => {
    const withHeaderStory = async (text: string): Promise<Buffer> => {
      const archive = await DocxArchive.load(
        await buildDocxFromBodyXml(paragraph('Body')),
      );
      archive.setFile(
        'word/header1.xml',
        `<?xml version="1.0"?>` +
          `<w:hdr xmlns:w="${OOXML.W_NS}"` +
          ` xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml"` +
          ` xmlns:v="urn:schemas-microsoft-com:vml"` +
          ` xmlns:o="urn:schemas-microsoft-com:office:office">` +
          paragraphWithTextBox(text) +
          `</w:hdr>`,
      );
      return archive.save();
    };
    const original = await withHeaderStory('Original header');
    const revised = await withHeaderStory('Revised header');
    const result = await compareDocumentsAtomizer(original, revised, {
      });

    expect(result.stats.insertions).toBe(0);
    expect(result.stats.deletions).toBe(0);
  });

  // @conformance ECMA-376 edition 5, Part 4 § 14.9.1.1
  // @conformance ECMA-376 edition 5, Part 4 § 19.1.2.22
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  test('compares a same-path selected header text box', async () => {
    const original = await selectedHeaderFixture({ text: 'Original header' });
    const revised = await selectedHeaderFixture({ text: 'Revised header' });

    const result = await compareDocumentsAtomizer(original, revised);
    const archive = await DocxArchive.load(result.document);
    const output = await archive.getFile('word/header1.xml');

    {
      expect(output).not.toBeNull();
      const textBox = parseXml(output!)
        .getElementsByTagNameNS(OOXML.W_NS, 'txbxContent')
        .item(0);
      expect(textBox?.getElementsByTagNameNS(OOXML.W_NS, 'ins').length).toBeGreaterThan(0);
      expect(textBox?.getElementsByTagNameNS(OOXML.W_NS, 'del').length).toBeGreaterThan(0);
      expect(textBoxText(acceptAllChanges(output!))).toBe('Revised header');
      expect(textBoxText(rejectAllChanges(output!))).toBe('Original header');
    }
  });

  // @conformance ECMA-376 edition 5, Part 4 § 14.9.1.1
  // @conformance ECMA-376 edition 5, Part 4 § 19.1.2.22
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  test('pairs a selected header across physical-part renumbering', async () => {
    const original = await selectedHeaderFixture({ text: 'Original header', target: 'header1.xml' });
    const revised = await selectedHeaderFixture({ text: 'Revised header', target: 'header9.xml' });

    const result = await compareDocumentsAtomizer(original, revised, {
      });
    const output = await (await DocxArchive.load(result.document))
      .getFile('word/header9.xml');

    expect(output).not.toBeNull();
    expect(textBoxText(acceptAllChanges(output!))).toBe('Revised header');
    expect(textBoxText(rejectAllChanges(output!))).toBe('Original header');
  });

  // @conformance ECMA-376 edition 5, Part 4 § 14.9.1.1
  // @conformance ECMA-376 edition 5, Part 4 § 19.1.2.22
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  test('preserves a selected story hyperlink across relationship-id renumbering', async () => {
    const original = await selectedHeaderFixture({
        text: 'Original linked header',
        storyHyperlinkId: 'rIdLink1',
        storyHyperlinkTarget: 'https://example.test/notice',
      });
    const revised = await selectedHeaderFixture({
        text: 'Revised linked header',
        storyHyperlinkId: 'rIdLink9',
        storyHyperlinkTarget: 'https://example.test/notice',
      });

    const result = await compareDocumentsAtomizer(original, revised, {
      });
    const archive = await DocxArchive.load(result.document);
    const [output, relationships] = await Promise.all([
      archive.getFile('word/header1.xml'),
      archive.getFile('word/_rels/header1.xml.rels'),
    ]);

    {
      const outputRelationshipId = parseXml(output!)
        .getElementsByTagNameNS(OOXML.W_NS, 'hyperlink')[0]
        ?.getAttributeNS(OOXML.R_NS, 'id');
      const relationship = Array.from(
        parseXml(relationships!).getElementsByTagName('Relationship'),
      ).find((candidate) => candidate.getAttribute('Id') === outputRelationshipId);
      expect(outputRelationshipId).toBeTruthy();
      expect(relationship?.getAttribute('Target')).toBe('https://example.test/notice');
      expect(relationship?.getAttribute('TargetMode')).toBe('External');
      expect(textBoxText(acceptAllChanges(output!))).toBe('Revised linked header');
      expect(textBoxText(rejectAllChanges(output!))).toBe('Original linked header');
    }
  });

  // @conformance ECMA-376 edition 5, Part 4 § 14.9.1.1
  // @conformance ECMA-376 edition 5, Part 4 § 19.1.2.22
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  test('allows a side-only footer story owned by an inserted section', async () => {
    const original = await buildDocxFromBodyXml(paragraph('Body'));
    const insertedSection =
      `<w:p><w:pPr><w:sectPr>` +
      `<w:footerReference w:type="default" r:id="rIdFooter"/>` +
      `</w:sectPr></w:pPr><w:r><w:t>Inserted section</w:t></w:r></w:p>`;
    const revised = await selectedFooterFixture({
        text: 'New section footer',
        target: 'footer9.xml',
        bodyXml: paragraph('Body') + insertedSection,
        sectPrXml: '<w:sectPr/>',
      });

    const result = await compareDocumentsAtomizer(original, revised, {
      });

    expect(result.engine).toBe('tagged-tree');
    expect(result.stats.insertions).toBeGreaterThan(0);
  });

  // @conformance ECMA-376 edition 5, Part 4 § 14.9.1.1
  // @conformance ECMA-376 edition 5, Part 4 § 19.1.2.22
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  test('tracks a header box whose anchor identity changed as replaced, across a renamed part', async () => {
    const original = await selectedHeaderFixture({
        text: 'Original header',
        target: 'header1.xml',
        shapeId: 'shape1',
      });
    const revised = await selectedHeaderFixture({
        text: 'Revised header',
        target: 'header9.xml',
        shapeId: 'shape9',
      });
    const result = await compareDocumentsAtomizer(original, revised, {});

    {
      const header = (await (await DocxArchive.load(result.document)).getFile('word/header9.xml'))!;
      const boxTexts = (xml: string): string[] =>
        Array.from(parseXml(xml).getElementsByTagNameNS(OOXML.W_NS, 'txbxContent'))
          .map((box) => Array.from(box.getElementsByTagNameNS(OOXML.W_NS, 't'))
            .map((text) => text.textContent ?? '').join(''));
      expect(boxTexts(acceptAllChanges(header))).toEqual(['Revised header']);
      expect(boxTexts(rejectAllChanges(header))).toEqual(['Original header']);
      expect(textBoxText(header, 0)).toBe('Original header');
      expect(textBoxText(header, 1)).toBe('Revised header');
    }
  });
});

/**
 * The guards above are established on hand-built XML, which exercises the
 * fixture builder as much as the code. These run the same guards against a
 * before/after pair authored in Microsoft Word — the first document in the
 * corpus to contain a text box at all.
 *
 * **What is Word-authored and what is Word-derived.** Two cases run the
 * untouched files: the counting case and the twin admission case, which is
 * what Word actually produces. The standalone-DrawingML and non-`v:shape`
 * cases run markup *derived* from those files by keeping one
 * `mc:AlternateContent` branch and discarding the twin. That is stronger than
 * hand-writing the XML — every byte inside the surviving branch is Word's —
 * but it is not a claim that some producer emits a bare `wps:txbx` with no
 * `mc:AlternateContent` wrapper. No such fixture is in the corpus, and the
 * standalone case should be read as Word-derived, not Word-authored.
 *
 * @see tests/test_documents/text-box/README.md
 * @see https://github.com/UseJunior/safe-docx/issues/795
 * @see https://github.com/UseJunior/safe-docx/issues/794
 */
describe('Word-authored text-box corpus (#795)', { timeout: LOAD_SENSITIVE_TIMEOUT_MS }, () => {
  const CORPUS = join(
    import.meta.dirname,
    '../../../..',
    'tests/test_documents/text-box',
  );
  const SOURCE = join(CORPUS, 'source.docx');
  const REVISED = join(CORPUS, 'revised.docx');
  const MC_NS = 'http://schemas.openxmlformats.org/markup-compatibility/2006';

  async function rewriteDocumentXml(
    path: string,
    rewrite: (xml: string) => string,
  ): Promise<Buffer> {
    const zip = await JSZip.loadAsync(readFileSync(path));
    zip.file('word/document.xml', rewrite(await documentXml(readFileSync(path))));
    return zip.generateAsync({ type: 'nodebuffer' });
  }

  /**
   * Keep one branch of every `mc:AlternateContent` and discard the twin.
   *
   * Both branches are markup Word itself wrote, so this derives the
   * standalone-DrawingML and plain-VML shapes without hand-authoring any of
   * their content: what varies is which of Word's two spellings survives.
   */
  function keepBranch(
    branch: 'Choice' | 'Fallback',
    only?: number,
  ): (xml: string) => string {
    return (xml) => {
      let seen = -1;
      return xml.replace(
        /<mc:AlternateContent\b[^>]*>([\s\S]*?)<\/mc:AlternateContent>/g,
        (whole: string, inner: string): string => {
          seen += 1;
          if (only !== undefined && seen !== only) return whole;
          const kept = new RegExp(
            `<mc:${branch}\\b[^>]*>([\\s\\S]*?)</mc:${branch}>`,
          ).exec(inner);
          return kept?.[1] ?? whole;
        },
      );
    };
  }

  /** Every stored `w:txbxContent`'s text, in document order — twins included. */
  function storedStoryTexts(xml: string): string[] {
    return [
      ...xml.matchAll(/<w:txbxContent\b[\s\S]*?<\/w:txbxContent>/g),
    ].map(([story]) =>
      [...story.matchAll(/<w:t(?: [^>]*)?>([\s\S]*?)<\/w:t>/g)]
        .map(([, text]) => text ?? '')
        .join(''),
    );
  }

  /** Each standalone `w:drawing`, with its story emptied, read through the DOM. */
  function drawingMlBoxScaffolds(xml: string): string[] {
    return Array.from(parseXml(xml).getElementsByTagNameNS(OOXML.W_NS, 'drawing')).map((drawing) => {
      const clone = drawing.cloneNode(true) as Element;
      for (const story of Array.from(clone.getElementsByTagNameNS(OOXML.W_NS, 'txbxContent'))) {
        while (story.firstChild) story.removeChild(story.firstChild);
      }
      return new XMLSerializer().serializeToString(clone);
    });
  }

  /** The text each stored copy deletes and inserts, read through the DOM. */
  function trackedCopyTexts(xml: string): string[] {
    return Array.from(parseXml(xml).getElementsByTagNameNS(OOXML.W_NS, 'txbxContent')).map((story) => {
      const within = (element: Element, name: string): boolean => {
        for (let node = element.parentNode; node && node !== story; node = node.parentNode) {
          if ((node as Element).localName === name) return true;
        }
        return false;
      };
      const texts = Array.from(story.getElementsByTagName('*'))
        .filter((element) => element.namespaceURI === OOXML.W_NS && ['t', 'delText'].includes(element.localName));
      return texts.map((text) =>
        `${text.localName === 'delText' ? '-' : within(text, 'ins') ? '+' : '='}${text.textContent}`).join('|');
    });
  }

  /** The DrawingML scaffold of each box, with its story blanked out. */
  function drawingMlScaffolds(xml: string): string[] {
    return [
      ...xml.matchAll(/<mc:Choice\b[^>]*>([\s\S]*?)<\/mc:Choice>/g),
    ].map(([, inner]) =>
      (inner ?? '').replace(
        /<w:txbxContent\b[\s\S]*?<\/w:txbxContent>/g,
        '<story/>',
      ),
    );
  }

  function textOf(element: Element): string {
    return Array.from(element.getElementsByTagNameNS(OOXML.W_NS, 't'))
      .map((node) => node.textContent ?? '')
      .join('');
  }

  // @conformance ECMA-376 edition 5, Part 4 § 14.9.1.1
  // @conformance ECMA-376 edition 5, Part 4 § 19.1.2.22
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  test('stores two authored boxes as four w:txbxContent, and counts them as two', async () => {
    // Word writes each box twice inside one `mc:AlternateContent` — a
    // DrawingML `mc:Choice` and a VML `mc:Fallback` — and renders one. This
    // pins the storage shape the counting guards have to cope with, on a file
    // Word produced rather than one this suite built. See issue #794.
    let counts: Array<{
      label: string;
      stored: number;
      visual: number;
      alternateContent: number;
      texts: string[];
    }> = [];

    const documents = await ({
      source: readFileSync(SOURCE),
      revised: readFileSync(REVISED),
    });

    {
      counts = await Promise.all(
        (['source', 'revised'] as const).map(async (label) => {
          const xml = await documentXml(documents[label]);
          const document = parseXml(xml);
          const groups = groupElementsByTagNameNS(
            document,
            OOXML.W_NS,
            'txbxContent',
          );
          return {
            label,
            stored: document.getElementsByTagNameNS(OOXML.W_NS, 'txbxContent')
              .length,
            visual: groups.length,
            alternateContent: document.getElementsByTagNameNS(
              MC_NS,
              'AlternateContent',
            ).length,
            texts: groups.map((group) => textOf(group.selected)),
          };
        }),
      );
    }

    {
      for (const side of counts) {
        expect(side).toMatchObject({
          stored: 4,
          visual: 2,
          alternateContent: 2,
        });
      }
      expect(counts.map(({ texts }) => texts)).toEqual([
        ['Text box 1', 'Text box 2'],
        ['1st Text box is first. . .', 'This is text box number two.'],
      ]);
    }
  });

  // @conformance ECMA-376 edition 5, Part 4 § 14.9.1.1
  // @conformance ECMA-376 edition 5, Part 4 § 19.1.2.22
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  test('admits the mc:AlternateContent twin, and round-trips both branches', async () => {
    // Failing closed on a missing VML host without noticing the twin would
    // refuse the commonest text box Word makes. Admitting it is only safe if
    // the redline is reversible, so assert the round trip rather than the mere
    // presence of revisions: accept-all must reproduce the revised text and
    // reject-all the original, in *both* stored branches, with the DrawingML
    // scaffold Word wrote left alone. See issue #795.
    let redlined = '';
    let accepted = '';
    let rejected = '';
    let sourceXml = '';
    let revisedXml = '';

    const documents = await ({
      source: readFileSync(SOURCE),
      revised: readFileSync(REVISED),
    });

    {
      const result = await compareDocumentsAtomizer(
        documents.source,
        documents.revised,
        {},
      );
      redlined = await documentXml(result.document);
      accepted = acceptAllChanges(redlined);
      rejected = rejectAllChanges(redlined);
      sourceXml = await documentXml(documents.source);
      revisedXml = await documentXml(documents.revised);
    }

    {
      // The refusal path throws, so reaching here is itself the admission.
      expect(storedStoryTexts(redlined)).toHaveLength(4);
      expect(redlined).toMatch(/<w:ins\b/);
      expect(redlined).toMatch(/<w:del\b/);

      // Reversibility, per stored copy — this covers the unrendered
      // `mc:Fallback` twin as well as the `mc:Choice` Word renders.
      expect(rejected && storedStoryTexts(rejected)).toEqual(
        storedStoryTexts(sourceXml),
      );
      expect(accepted && storedStoryTexts(accepted)).toEqual(
        storedStoryTexts(revisedXml),
      );

      // Both branches of each visual box still say the same thing. A redline
      // that updated only the rendered copy would leave the document saying
      // two different things depending on which Word opened it.
      for (const side of [accepted, rejected]) {
        const [choice1, fallback1, choice2, fallback2] = storedStoryTexts(side);
        expect(choice1).toBe(fallback1);
        expect(choice2).toBe(fallback2);
      }

      // The scaffold is not the story's to change.
      expect(drawingMlScaffolds(rejected)).toEqual(drawingMlScaffolds(sourceXml));
      expect(drawingMlScaffolds(accepted)).toEqual(drawingMlScaffolds(revisedXml));
    }
  });

  // @conformance ECMA-376 edition 5, Part 4 § 14.9.1.1
  // @conformance ECMA-376 edition 5, Part 4 § 19.1.2.22
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  test('control: the admission path leaves the unchanged body paragraph alone', async () => {
    // An integration control over the admission path, not an isolated
    // measurement of guard scope: it necessarily reds whenever the guard stops
    // admitting the twin, because then there is no redline to inspect. That
    // coupling is the point — it catches a guard that has gone over-broad and
    // refuses documents wholesale, and separately catches a comparison that
    // has gone over-eager and marks up text nobody touched.
    let outsideTextBoxes: string | undefined;

    const documents = await ({
      source: readFileSync(SOURCE),
      revised: readFileSync(REVISED),
    });

    {
      const result = await compareDocumentsAtomizer(
        documents.source,
        documents.revised,
        {},
      );
      outsideTextBoxes = (await documentXml(result.document)).replace(
        /<w:txbxContent\b[\s\S]*?<\/w:txbxContent>/g,
        '',
      );
    }

    expect(outsideTextBoxes).toContain('Body text');
    expect(outsideTextBoxes).not.toMatch(/<w:ins\b/);
    expect(outsideTextBoxes).not.toMatch(/<w:del\b/);
  });

  // @conformance ECMA-376 edition 5, Part 4 § 14.9.1.1
  // @conformance ECMA-376 edition 5, Part 4 § 19.1.2.22
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  test('numbers a refusal by the box a reader sees, not the copy Word stored', async () => {
    // #803 separated the storage address from the ordinal a reader can act on.
    // Strip the twin from the *second* authored box only, leaving the first as
    // Word wrote it, and give the revised second box a footnote reference a
    // text-box story may not hold. The refusal must name box `[1]` — the
    // second visual box — where a walk counting stored copies would say `[2]`,
    // the second copy of the *first* box, and send a reader somewhere that
    // does not exist.
    let failure: unknown;
    let sourceXml = '';

    const derived = await (async () => {
      const secondOnly = keepBranch('Choice', 1);
      const withCommentInThirdCopy = (xml: string): string => {
        let seen = -1;
        return secondOnly(xml).replace(/<\/w:p><\/w:txbxContent>/g, (whole: string): string => {
          seen += 1;
          return seen === 2 ? `<w:r><w:footnoteReference w:id="9"/></w:r>${whole}` : whole;
        });
      };
      const source = await rewriteDocumentXml(SOURCE, secondOnly);
      const revised = await rewriteDocumentXml(REVISED, withCommentInThirdCopy);
      sourceXml = await documentXml(source);
      return { source, revised };
    })();

    {
      try {
        await compareDocumentsAtomizer(derived.source, derived.revised, {
        });
      } catch (error) {
        failure = error;
      }
    }

    expect(sourceXml.match(/<mc:AlternateContent\b/g)).toHaveLength(1);
    expect(storedStoryTexts(sourceXml)).toEqual([
      'Text box 1',
      'Text box 1',
      'Text box 2',
    ]);

    expect(failure).toBeInstanceOf(UnsupportedTextBoxRevisionError);
    expect((failure as UnsupportedTextBoxRevisionError).changes).toEqual([
      expect.objectContaining({
        index: 1,
        partPath: 'word/document.xml',
        reason: 'nested w:footnoteReference is not supported in this story slice',
      }),
    ]);
    expect((failure as Error).message).toContain('#w:txbxContent[1]');
  });

  // @conformance ECMA-376 edition 5, Part 4 § 14.9.1.1
  // @conformance ECMA-376 edition 5, Part 4 § 19.1.2.22
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  test('tracks a standalone DrawingML box derived from the same document', async () => {
    // Keeping only Word's `mc:Choice` leaves a DrawingML box with no VML twin.
    // Until #1383 it was refused for want of a VML scaffold; its `wps:wsp`
    // host is the scaffold now, so the edit is redlined and reversible.
    let redlined = '';
    let sourceXml = '';
    let revisedXml = '';

    const derived = await (async () => {
      const source = await rewriteDocumentXml(SOURCE, keepBranch('Choice'));
      const revised = await rewriteDocumentXml(REVISED, keepBranch('Choice'));
      sourceXml = await documentXml(source);
      revisedXml = await documentXml(revised);
      return { source, revised };
    })();

    redlined = await documentXml(
      (await compareDocumentsAtomizer(derived.source, derived.revised, {})).document,
    );

    {
      for (const xml of [sourceXml, revisedXml]) {
        expect(xml).not.toContain('<v:shape');
        expect(xml).not.toContain('<mc:AlternateContent');
        expect(xml).toContain('<wps:txbx');
      }
      expect(storedStoryTexts(redlined)).toHaveLength(2);
      expect(storedStoryTexts(rejectAllChanges(redlined))).toEqual(storedStoryTexts(sourceXml));
      expect(storedStoryTexts(acceptAllChanges(redlined))).toEqual(storedStoryTexts(revisedXml));
      expect(drawingMlBoxScaffolds(rejectAllChanges(redlined))).toEqual(drawingMlBoxScaffolds(sourceXml));
    }
  });

  // @conformance ECMA-376 edition 5, Part 4 § 14.9.1.1
  // @conformance ECMA-376 edition 5, Part 4 § 19.1.2.22
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  test('tracks Word boxes saved VML-only against the twinned boxes Word wrote', async () => {
    // The original keeps only Word's `mc:Fallback` VML, as a pre-2010 writer
    // stores a box; the revised document is Word's own twinned markup. The
    // VML spelling both sides store keeps its shape id, so each box pairs and
    // its edit is tracked in both stored copies (#1383).
    let redlined = '';
    let sourceXml = '';
    let revisedXml = '';

    const derived = await (async () => {
      const source = await rewriteDocumentXml(SOURCE, keepBranch('Fallback'));
      sourceXml = await documentXml(source);
      revisedXml = await documentXml(readFileSync(REVISED));
      return { source, revised: readFileSync(REVISED) };
    })();

    let listed: unknown;
    {
      const result = await compareDocumentsAtomizer(derived.source, derived.revised, {});
      listed = result.unrepresentedChanges;
      redlined = await documentXml(result.document);
    }

    {
      expect(sourceXml).not.toContain('<mc:AlternateContent');
      // The DrawingML spelling only the revised side stores cannot be shown
      // to draw what the shared VML spelling draws, so each box's drawing is
      // listed once, by the drawing Word renders.
      expect((listed as Array<{ scope: string; drawing: { element: string; index: number } }>)
        .map((change) => [change.scope, change.drawing.element, change.drawing.index]))
        .toEqual([['drawing', 'drawing', 0], ['drawing', 'drawing', 1]]);
      expect(storedStoryTexts(redlined)).toHaveLength(4);
      expect(storedStoryTexts(acceptAllChanges(redlined))).toEqual(storedStoryTexts(revisedXml));
      expect(storedStoryTexts(rejectAllChanges(redlined))).toEqual(
        storedStoryTexts(sourceXml).flatMap((text) => [text, text]),
      );
      const [choice1, fallback1, choice2, fallback2] = trackedCopyTexts(redlined);
      expect(choice1).toMatch(/[-+]/);
      expect(choice1).toBe(fallback1);
      expect(choice2).toBe(fallback2);
    }
  });

  // @conformance ECMA-376 edition 5, Part 4 § 14.9.1.1
  // @conformance ECMA-376 edition 5, Part 4 § 19.1.2.22
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.10.3
  test('control: admits schema-valid non-v:shape VML hosts', async () => {
    // `v:textbox` belongs to `EG_ShapeElements`, which `CT_Shape` shares with
    // `CT_Rect`, `CT_RoundRect` and `CT_Oval`. Matching the host by the
    // literal name `v:shape` would report "no scaffold" for these and — now
    // that callers fail closed on that — refuse VML the engine handles.
    // Derived from the `mc:Fallback` branch Word wrote, so only the host
    // element name varies. See issue #795.
    const hosts = ['shape', 'rect', 'roundrect', 'oval'] as const;
    let admitted: string[] = [];


    {
      admitted = [];
      for (const host of hosts) {
        const rehost = (xml: string): string =>
          keepBranch('Fallback')(xml)
            .replace(/<v:shape\b/g, `<v:${host}`)
            .replace(/<\/v:shape>/g, `</v:${host}>`);
        const source = await rewriteDocumentXml(SOURCE, rehost);
        const revised = await rewriteDocumentXml(REVISED, rehost);
        const sourceXml = await documentXml(source);
        expect(
          sourceXml.match(new RegExp(`<v:${host}\\b`, 'g')),
        ).toHaveLength(2);
        expect(sourceXml).not.toContain('<mc:AlternateContent');

        const result = await compareDocumentsAtomizer(source, revised, {
        });
        if (result.engine === 'tagged-tree') admitted.push(host);
      }
    }

    expect(admitted).toEqual([...hosts]);
  });
});

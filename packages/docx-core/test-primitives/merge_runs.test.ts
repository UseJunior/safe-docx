import { describe, expect, test } from 'vitest';
import { parseXml } from '../src/primitives/xml.js';
import { OOXML, W } from '../src/primitives/namespaces.js';
import { mergeRuns } from '../src/primitives/merge_runs.js';

const W_NS = OOXML.W_NS;

function makeDoc(bodyXml: string): Document {
  const xml =
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
    `<w:document xmlns:w="${W_NS}">` +
    `<w:body>${bodyXml}</w:body>` +
    `</w:document>`;
  return parseXml(xml);
}


function countRuns(doc: Document): number {
  return doc.getElementsByTagNameNS(W_NS, W.r).length;
}

function bodyText(doc: Document): string {
  const texts: string[] = [];
  const ts = doc.getElementsByTagNameNS(W_NS, W.t);
  for (let i = 0; i < ts.length; i++) {
    texts.push(ts.item(i)!.textContent ?? '');
  }
  return texts.join('');
}

describe('merge_runs', () => {
  describe('basic merging', () => {
    test('merges two adjacent runs with identical formatting', async () => {
      let doc!: Document;
      let result!: ReturnType<typeof mergeRuns>;
      doc = makeDoc(
        '<w:p>' +
        '<w:r><w:rPr><w:b/></w:rPr><w:t>Hello </w:t></w:r>' +
        '<w:r><w:rPr><w:b/></w:rPr><w:t>World</w:t></w:r>' +
        '</w:p>',
      );
      result = mergeRuns(doc);
      expect(result.runsMerged).toBe(1);
      expect(countRuns(doc)).toBe(1);
      expect(bodyText(doc)).toBe('Hello World');
    });

    test('merges three adjacent identical runs into one', async () => {
      let doc!: Document;
      let result!: ReturnType<typeof mergeRuns>;
      doc = makeDoc(
        '<w:p>' +
        '<w:r><w:t>A</w:t></w:r>' +
        '<w:r><w:t>B</w:t></w:r>' +
        '<w:r><w:t>C</w:t></w:r>' +
        '</w:p>',
      );
      result = mergeRuns(doc);
      expect(result.runsMerged).toBe(2);
      expect(countRuns(doc)).toBe(1);
      expect(bodyText(doc)).toBe('ABC');
    });

    test('does not merge runs with different formatting', async () => {
      let doc!: Document;
      let result!: ReturnType<typeof mergeRuns>;
      doc = makeDoc(
        '<w:p>' +
        '<w:r><w:rPr><w:b/></w:rPr><w:t>Bold</w:t></w:r>' +
        '<w:r><w:rPr><w:i/></w:rPr><w:t>Italic</w:t></w:r>' +
        '</w:p>',
      );
      result = mergeRuns(doc);
      expect(result.runsMerged).toBe(0);
      expect(countRuns(doc)).toBe(2);
    });

    test('merges runs that differ only in rsid attributes', async () => {
      let doc!: Document;
      let result!: ReturnType<typeof mergeRuns>;
      doc = makeDoc(
        '<w:p>' +
        '<w:r w:rsidR="00A1"><w:rPr><w:b/></w:rPr><w:t>A</w:t></w:r>' +
        '<w:r w:rsidR="00B2"><w:rPr><w:b/></w:rPr><w:t>B</w:t></w:r>' +
        '</w:p>',
      );
      result = mergeRuns(doc);
      expect(result.runsMerged).toBe(1);
      expect(countRuns(doc)).toBe(1);
      expect(bodyText(doc)).toBe('AB');
    });

    test('preserveRsidIdentity still merges adjacent runs with matching rsid attributes (#286)', async () => {
      let doc!: Document;
      let result!: ReturnType<typeof mergeRuns>;
      doc = makeDoc(
        '<w:p>' +
        '<w:r w:rsidR="00A1"><w:rPr><w:b/></w:rPr><w:t>A</w:t></w:r>' +
        '<w:r w:rsidR="00A1"><w:rPr><w:b/></w:rPr><w:t>B</w:t></w:r>' +
        '</w:p>',
      );
      result = mergeRuns(doc, { preserveRsidIdentity: true });
      expect(result.runsMerged).toBe(1);
      expect(countRuns(doc)).toBe(1);
      {
        const runs = Array.from(doc.getElementsByTagNameNS(W_NS, W.r));
        expect(runs[0]?.getAttribute('w:rsidR')).toBe('00A1');
        expect(bodyText(doc)).toBe('AB');
      }
    });

    test('preserveRsidIdentity blocks merging runs that differ only in rsid attributes (#286)', async () => {
      let doc!: Document;
      let result!: ReturnType<typeof mergeRuns>;
      doc = makeDoc(
        '<w:p>' +
        '<w:r w:rsidR="00A1"><w:rPr><w:b/></w:rPr><w:t>A</w:t></w:r>' +
        '<w:r w:rsidR="00B2"><w:rPr><w:b/></w:rPr><w:t>B</w:t></w:r>' +
        '</w:p>',
      );
      result = mergeRuns(doc, { preserveRsidIdentity: true });
      expect(result.runsMerged).toBe(0);
      expect(countRuns(doc)).toBe(2);
      {
        const runs = Array.from(doc.getElementsByTagNameNS(W_NS, W.r));
        expect(runs[0]?.getAttribute('w:rsidR')).toBe('00A1');
        expect(runs[1]?.getAttribute('w:rsidR')).toBe('00B2');
      }
    });

    test('handles runs with no rPr (both empty = identical)', async () => {
      let doc!: Document;
      let result!: ReturnType<typeof mergeRuns>;
      doc = makeDoc(
        '<w:p>' +
        '<w:r><w:t>A</w:t></w:r>' +
        '<w:r><w:t>B</w:t></w:r>' +
        '</w:p>',
      );
      result = mergeRuns(doc);
      expect(result.runsMerged).toBe(1);
      expect(bodyText(doc)).toBe('AB');
    });
  });

  describe('proofErr removal', () => {
    test('removes proofErr elements from paragraphs', async () => {
      let doc!: Document;
      let result!: ReturnType<typeof mergeRuns>;
      doc = makeDoc(
        '<w:p>' +
        '<w:proofErr w:type="spellStart"/>' +
        '<w:r><w:t>teh</w:t></w:r>' +
        '<w:proofErr w:type="spellEnd"/>' +
        '</w:p>',
      );
      result = mergeRuns(doc);
      expect(result.proofErrRemoved).toBe(2);
      {
        const proofErrs = doc.getElementsByTagNameNS(W_NS, 'proofErr');
        expect(proofErrs.length).toBe(0);
      }
    });
  });

  describe('safety barriers', () => {
    test('does NOT merge across fldChar boundaries (as sibling)', async () => {
      let doc!: Document;
      let result!: ReturnType<typeof mergeRuns>;
      doc = makeDoc(
        '<w:p>' +
        '<w:r><w:t>Before</w:t></w:r>' +
        '<w:fldChar w:fldCharType="begin"/>' +
        '<w:r><w:t>After</w:t></w:r>' +
        '</w:p>',
      );
      result = mergeRuns(doc);
      expect(result.runsMerged).toBe(0);
      expect(countRuns(doc)).toBe(2);
    });

    test('does NOT merge runs that contain fldChar children', async () => {
      let doc!: Document;
      let result!: ReturnType<typeof mergeRuns>;
      doc = makeDoc(
        '<w:p>' +
        '<w:r><w:t>Amount: </w:t></w:r>' +
        '<w:r><w:fldChar w:fldCharType="begin"/></w:r>' +
        '<w:r><w:instrText> MERGEFIELD Amount </w:instrText></w:r>' +
        '<w:r><w:fldChar w:fldCharType="separate"/></w:r>' +
        '<w:r><w:t>100</w:t></w:r>' +
        '<w:r><w:fldChar w:fldCharType="end"/></w:r>' +
        '<w:r><w:t> due.</w:t></w:r>' +
        '</w:p>',
      );
      result = mergeRuns(doc);
      expect(result.runsMerged).toBe(0);
      expect(countRuns(doc)).toBe(7);
    });

    test('does NOT merge across instrText boundaries', async () => {
      let doc!: Document;
      let result!: ReturnType<typeof mergeRuns>;
      doc = makeDoc(
        '<w:p>' +
        '<w:r><w:t>Before</w:t></w:r>' +
        '<w:instrText> PAGE </w:instrText>' +
        '<w:r><w:t>After</w:t></w:r>' +
        '</w:p>',
      );
      result = mergeRuns(doc);
      expect(result.runsMerged).toBe(0);
      expect(countRuns(doc)).toBe(2);
    });

    test('does NOT merge across bookmarkStart boundaries', async () => {
      let doc!: Document;
      let result!: ReturnType<typeof mergeRuns>;
      doc = makeDoc(
        '<w:p>' +
        '<w:r><w:t>Before</w:t></w:r>' +
        '<w:bookmarkStart w:id="0" w:name="bm1"/>' +
        '<w:r><w:t>After</w:t></w:r>' +
        '</w:p>',
      );
      result = mergeRuns(doc);
      expect(result.runsMerged).toBe(0);
      expect(countRuns(doc)).toBe(2);
    });

    test('does NOT merge across bookmarkEnd boundaries', async () => {
      let doc!: Document;
      let result!: ReturnType<typeof mergeRuns>;
      doc = makeDoc(
        '<w:p>' +
        '<w:r><w:t>Before</w:t></w:r>' +
        '<w:bookmarkEnd w:id="0"/>' +
        '<w:r><w:t>After</w:t></w:r>' +
        '</w:p>',
      );
      result = mergeRuns(doc);
      expect(result.runsMerged).toBe(0);
      expect(countRuns(doc)).toBe(2);
    });

    test('does NOT merge across commentRangeStart boundaries', async () => {
      let doc!: Document;
      let result!: ReturnType<typeof mergeRuns>;
      doc = makeDoc(
        '<w:p>' +
        '<w:r><w:t>Before</w:t></w:r>' +
        '<w:commentRangeStart w:id="0"/>' +
        '<w:r><w:t>After</w:t></w:r>' +
        '</w:p>',
      );
      result = mergeRuns(doc);
      expect(result.runsMerged).toBe(0);
      expect(countRuns(doc)).toBe(2);
    });

    test('does NOT merge across commentRangeEnd boundaries', async () => {
      let doc!: Document;
      let result!: ReturnType<typeof mergeRuns>;
      doc = makeDoc(
        '<w:p>' +
        '<w:r><w:t>Before</w:t></w:r>' +
        '<w:commentRangeEnd w:id="0"/>' +
        '<w:r><w:t>After</w:t></w:r>' +
        '</w:p>',
      );
      result = mergeRuns(doc);
      expect(result.runsMerged).toBe(0);
      expect(countRuns(doc)).toBe(2);
    });

    test('does NOT merge runs in different tracked-change wrappers', async () => {
      let doc!: Document;
      let result!: ReturnType<typeof mergeRuns>;
      doc = makeDoc(
        '<w:p>' +
        '<w:ins w:id="1" w:author="A" w:date="2025-01-01T00:00:00Z">' +
        '<w:r><w:t>Inserted1</w:t></w:r>' +
        '</w:ins>' +
        '<w:ins w:id="2" w:author="A" w:date="2025-01-01T00:00:00Z">' +
        '<w:r><w:t>Inserted2</w:t></w:r>' +
        '</w:ins>' +
        '</w:p>',
      );
      result = mergeRuns(doc);
      expect(result.runsMerged).toBe(0);
    });
  });

  describe('merging inside tracked-change wrappers', () => {
    test('merges identical runs within the same w:ins wrapper', async () => {
      let doc!: Document;
      let result!: ReturnType<typeof mergeRuns>;
      doc = makeDoc(
        '<w:p>' +
        '<w:ins w:id="1" w:author="A" w:date="2025-01-01T00:00:00Z">' +
        '<w:r><w:t>A</w:t></w:r>' +
        '<w:r><w:t>B</w:t></w:r>' +
        '</w:ins>' +
        '</w:p>',
      );
      result = mergeRuns(doc);
      expect(result.runsMerged).toBe(1);
      expect(bodyText(doc)).toBe('AB');
    });
  });

  describe('edge cases', () => {
    test('returns zeros for empty body', async () => {
      let doc!: Document;
      let result!: ReturnType<typeof mergeRuns>;
      doc = makeDoc('');
      result = mergeRuns(doc);
      expect(result.runsMerged).toBe(0);
      expect(result.proofErrRemoved).toBe(0);
    });

    test('handles single-run paragraphs without error', async () => {
      let doc!: Document;
      let result!: ReturnType<typeof mergeRuns>;
      doc = makeDoc(
        '<w:p><w:r><w:t>Only</w:t></w:r></w:p>',
      );
      result = mergeRuns(doc);
      expect(result.runsMerged).toBe(0);
      expect(bodyText(doc)).toBe('Only');
    });

    test('handles document with no body element', async () => {
      let doc!: Document;
      let result!: ReturnType<typeof mergeRuns>;
      {
        const xml =
          `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
          `<w:document xmlns:w="${W_NS}"/>`;
        doc = parseXml(xml);
      }
      result = mergeRuns(doc);
      expect(result.runsMerged).toBe(0);
      expect(result.proofErrRemoved).toBe(0);
    });
  });
});

// ── Embedded-object barriers (#739) ────────────────────────────────────

const BARRIER_DRAWING =
  '<w:drawing>' +
  '<wp:inline xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing">' +
  '<wp:extent cx="914400" cy="914400"/><wp:docPr id="1" name="Picture 1"/>' +
  '<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">' +
  '<a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
  '<pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">' +
  '<pic:nvPicPr><pic:cNvPr id="1" name="Picture 1"/><pic:cNvPicPr/></pic:nvPicPr>' +
  '<pic:blipFill><a:blip xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:embed="rId9"/></pic:blipFill>' +
  '<pic:spPr/></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing>';

const BARRIER_PICT =
  '<w:pict><v:shape xmlns:v="urn:schemas-microsoft-com:vml" id="_s1" style="width:100pt;height:80pt"/></w:pict>';

const BARRIER_OBJECT =
  '<w:object><v:shape xmlns:v="urn:schemas-microsoft-com:vml" id="_s2" style="width:60pt;height:20pt"/></w:object>';

describe('merge_runs — embedded-object barriers', () => {
  test('does not merge a drawing-only run into an adjacent format-identical text run', async () => {
    let doc!: Document;
    let result!: ReturnType<typeof mergeRuns>;

    {
      doc = makeDoc(
        '<w:p>' +
        '<w:r><w:t xml:space="preserve">Figure 1 caption.</w:t></w:r>' +
        `<w:r>${BARRIER_DRAWING}</w:r>` +
        '</w:p>',
      );
    }

    result = mergeRuns(doc);

    {
      expect(result.runsMerged).toBe(0);
      expect(countRuns(doc)).toBe(2);
      const drawing = doc.getElementsByTagNameNS(W_NS, 'drawing').item(0)!;
      const drawingRun = drawing.parentNode as Element;
      expect(drawingRun.localName).toBe(W.r);
      expect(drawingRun.getElementsByTagNameNS(W_NS, W.t)).toHaveLength(0);
    }
  });

  test('does not merge a text run into a preceding pict-only run', async () => {
    let doc!: Document;
    let result!: ReturnType<typeof mergeRuns>;

    {
      doc = makeDoc(
        '<w:p>' +
        `<w:r>${BARRIER_PICT}</w:r>` +
        '<w:r><w:t>after the picture</w:t></w:r>' +
        '</w:p>',
      );
    }

    result = mergeRuns(doc);

    expect(result.runsMerged).toBe(0);
    expect(countRuns(doc)).toBe(2);
  });

  test('does not merge an embedded-object run with its neighbors', async () => {
    let doc!: Document;
    let result!: ReturnType<typeof mergeRuns>;

    {
      doc = makeDoc(
        '<w:p>' +
        '<w:r><w:t>lead</w:t></w:r>' +
        `<w:r>${BARRIER_OBJECT}</w:r>` +
        '<w:r><w:t>tail</w:t></w:r>' +
        '</w:p>',
      );
    }

    result = mergeRuns(doc);

    expect(result.runsMerged).toBe(0);
    expect(countRuns(doc)).toBe(3);
    expect(bodyText(doc)).toBe('leadtail');
  });

  test('does not merge a run already carrying both text and a drawing', async () => {
    let doc!: Document;
    let result!: ReturnType<typeof mergeRuns>;

    {
      doc = makeDoc(
        '<w:p>' +
        `<w:r><w:t>caption</w:t>${BARRIER_DRAWING}</w:r>` +
        '<w:r><w:t>plain</w:t></w:r>' +
        '</w:p>',
      );
    }

    result = mergeRuns(doc);

    expect(result.runsMerged).toBe(0);
    expect(countRuns(doc)).toBe(2);
  });

  test('does not merge a contentPart reference run into an adjacent text run', async () => {
    let doc!: Document;
    let result!: ReturnType<typeof mergeRuns>;

    doc = makeDoc(
      '<w:p>' +
      '<w:r><w:t>imported content follows</w:t></w:r>' +
      '<w:r><w:contentPart xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="rId5"/></w:r>' +
      '</w:p>',
    );

    result = mergeRuns(doc);

    expect(result.runsMerged).toBe(0);
    expect(countRuns(doc)).toBe(2);
    expect(doc.getElementsByTagNameNS(W_NS, 'contentPart')).toHaveLength(1);
  });

  test('still merges plain text runs in a paragraph that also contains a drawing run', async () => {
    let doc!: Document;
    let result!: ReturnType<typeof mergeRuns>;

    {
      doc = makeDoc(
        '<w:p>' +
        '<w:r><w:t>Hello </w:t></w:r>' +
        '<w:r><w:t>World</w:t></w:r>' +
        `<w:r>${BARRIER_DRAWING}</w:r>` +
        '</w:p>',
      );
    }

    result = mergeRuns(doc);

    expect(result.runsMerged).toBe(1);
    expect(countRuns(doc)).toBe(2);
    expect(bodyText(doc)).toBe('Hello World');
    expect(doc.getElementsByTagNameNS(W_NS, 'drawing')).toHaveLength(1);
  });
});

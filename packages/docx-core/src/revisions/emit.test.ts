import { XMLSerializer } from '@xmldom/xmldom';
import { describe, expect, test } from 'vitest';
import { childElements } from '../primitives/dom-helpers.js';
import { OOXML } from '../primitives/namespaces.js';
import { parseXml } from '../primitives/xml.js';
import {
  allocateRevisionId,
  buildPPrChangeElement,
  buildRPrChangeElement,
  buildSectPrBaseSnapshot,
  buildSectPrChangeElement,
  buildTcPrChangeElement,
  buildTrPrChangeElement,
  convertSerializedDeletionContent,
  createPropertyChangeRecord,
  createRevisionContainer,
  createRevisionContext,
  createRevisionIdState,
  wrapElementWithDel,
  wrapElementWithIns,
  wrapSerializedContentWithDel,
} from './emit.js';


function parseFragment(fragment: string): Element {
  const doc = parseXml(
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>` +
      `<root xmlns:w="${OOXML.W_NS}">${fragment}</root>`,
  );
  const element = childElements(doc.documentElement)[0];
  if (!element) throw new Error('missing fragment root');
  return element;
}

function serialize(element: Element): string {
  return new XMLSerializer().serializeToString(element);
}

describe('track-changes-emitter', () => {
  test('wrapElementWithIns emits a valid w:ins wrapper', async () => {
    let run: Element;
    let serialized: string;

    run = parseFragment('<w:r><w:t>Hello</w:t></w:r>');

    serialized = serialize(
      wrapElementWithIns(
        run,
        createRevisionContext({
          author: 'Comparison',
          date: '2026-05-03T14:15:16Z',
          idState: createRevisionIdState(),
        }),
      ),
    );

    expect(serialized).toContain('<w:ins ');
    expect(serialized).toContain('w:id="1"');
    expect(serialized).toContain('w:author="Comparison"');
    expect(serialized).toContain('w:date="2026-05-03T14:15:16Z"');
    expect(serialized).toContain('<w:r><w:t>Hello</w:t></w:r>');
  });

  test('wrapElementWithDel converts text and field instruction descendants', async () => {
    let run: Element;
    let serialized: string;

    run = parseFragment(
      '<w:r><w:t xml:space="preserve"> Hello </w:t><w:instrText>PAGE</w:instrText></w:r>',
    );

    serialized = serialize(
      wrapElementWithDel(
        run,
        createRevisionContext({
          author: 'Comparison',
          date: '2026-05-03T14:15:16Z',
          idState: createRevisionIdState(),
        }),
      ),
    );

    expect(serialized).toContain('<w:del ');
    expect(serialized).toContain('<w:delText xml:space="preserve"> Hello </w:delText>');
    expect(serialized).toContain('<w:delInstrText>PAGE</w:delInstrText>');
    expect(serialized).not.toContain('<w:t');
    expect(serialized).not.toContain('<w:instrText');
  });

  test('createRevisionContainer allocates tracked-change metadata for caller-owned content', async () => {
    let doc: Document;
    let serialized: string;

    {
      doc = parseXml(`<?xml version="1.0" encoding="UTF-8"?><root xmlns:w="${OOXML.W_NS}"/>`);
    }

    serialized = serialize(
      createRevisionContainer(
        doc,
        'del',
        createRevisionContext({
          author: 'Comparison',
          date: '2026-05-03T14:15:16Z',
          idState: createRevisionIdState(),
        }),
      ),
    );

    expect(serialized).toContain('<w:del ');
    expect(serialized).toContain('w:id="1"');
    expect(serialized).toContain('w:author="Comparison"');
    expect(serialized).toContain('w:date="2026-05-03T14:15:16Z"');
    expect(serialized).not.toContain('<w:r');
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.22
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.25
  test('createRevisionContainer emits w:moveFrom and w:moveTo with the run-level revision attributes', () => {
    const doc = parseXml(`<?xml version="1.0" encoding="UTF-8"?><root xmlns:w="${OOXML.W_NS}"/>`);
    const ctx = createRevisionContext({
      author: 'Comparison',
      date: '2026-05-03T14:15:16Z',
      idState: createRevisionIdState(7),
    });

    const moveFrom = createRevisionContainer(doc, 'moveFrom', ctx);
    const moveTo = createRevisionContainer(doc, 'moveTo', ctx);

    expect(serialize(moveFrom)).toBe(
      `<w:moveFrom xmlns:w="${OOXML.W_NS}" w:id="7" w:author="Comparison" w:date="2026-05-03T14:15:16Z"/>`,
    );
    expect(serialize(moveTo)).toBe(
      `<w:moveTo xmlns:w="${OOXML.W_NS}" w:id="8" w:author="Comparison" w:date="2026-05-03T14:15:16Z"/>`,
    );
    expect(moveFrom.ownerDocument).toBe(doc);
  });

  test('RevisionIdState allocates monotonically increasing unique IDs', async () => {
    let ids: number[];

    ids = [];

    {
      const state = createRevisionIdState();
      ids = [allocateRevisionId(state), allocateRevisionId(state), allocateRevisionId(state)];
    }

    expect(ids).toEqual([1, 2, 3]);
    expect(new Set(ids).size).toBe(3);
  });

  test('buildPPrChangeElement snapshots prior paragraph properties in CT_PPrBase form', async () => {
    let pPr: Element;
    let serialized: string;

    pPr = parseFragment(
      '<w:pPr><w:spacing w:before="120"/><w:rPr><w:b/></w:rPr><w:sectPr/></w:pPr>',
    );

    serialized = serialize(
      buildPPrChangeElement(
        pPr,
        createRevisionContext({
          author: 'Comparison',
          date: '2026-05-03T14:15:16Z',
          idState: createRevisionIdState(),
        }),
      ),
    );

    expect(serialized).toContain('<w:pPrChange ');
    expect(serialized).toContain('<w:pPr><w:spacing w:before="120"/></w:pPr>');
    expect(serialized).not.toContain('<w:rPr>');
    expect(serialized).not.toContain('<w:sectPr');
  });

  test('buildTrPrChangeElement snapshots prior row properties without nested trPrChange or row revision markers', async () => {
    let trPr: Element;
    let serialized: string;

    trPr = parseFragment(
      '<w:trPr><w:trHeight w:val="360" w:hRule="atLeast"/><w:ins w:id="50"/><w:del w:id="51"/><w:trPrChange w:id="99"/></w:trPr>',
    );

    serialized = serialize(
      buildTrPrChangeElement(
        trPr,
        createRevisionContext({
          author: 'Comparison',
          date: '2026-05-03T14:15:16Z',
          idState: createRevisionIdState(),
        }),
      ),
    );

    expect(serialized).toContain('<w:trPrChange ');
    expect(serialized).toContain('<w:trPr><w:trHeight w:val="360" w:hRule="atLeast"/></w:trPr>');
    expect(serialized).not.toContain('w:trPrChange w:id="99"');
    expect(serialized).not.toContain('<w:ins ');
    expect(serialized).not.toContain('<w:del ');
  });

  test('row snapshots filter revision children by namespace rather than source prefix', () => {
    const row = parseFragment('<w:trPr xmlns:q="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><q:trHeight q:val="360"/><q:ins q:id="50"/><q:del q:id="51"/><q:trPrChange q:id="99"/></w:trPr>');
    const record = buildTrPrChangeElement(row, createRevisionContext({ author: 'Comparison', idState: createRevisionIdState() }));
    const ns = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
    expect(record.getElementsByTagNameNS(ns, 'trHeight')).toHaveLength(1);
    expect(record.getElementsByTagNameNS(ns, 'ins')).toHaveLength(0);
    expect(record.getElementsByTagNameNS(ns, 'del')).toHaveLength(0);
    expect(record.getElementsByTagNameNS(ns, 'trPrChange')).toHaveLength(0);
  });

  test('buildTcPrChangeElement snapshots prior cell properties preserving cell-topology revision children but stripping nested tcPrChange', async () => {
    let tcPr: Element;
    let serialized: string;

    tcPr = parseFragment(
      '<w:tcPr><w:tcMar><w:top w:w="100" w:type="dxa"/></w:tcMar><w:cellIns w:id="40"/><w:cellDel w:id="41"/><w:cellMerge w:id="42"/><w:tcPrChange w:id="99"/></w:tcPr>',
    );

    serialized = serialize(
      buildTcPrChangeElement(
        tcPr,
        createRevisionContext({
          author: 'Comparison',
          date: '2026-05-03T14:15:16Z',
          idState: createRevisionIdState(),
        }),
      ),
    );

    expect(serialized).toContain('<w:tcPrChange ');
    // The stale change-of-a-change marker is dropped.
    expect(serialized).not.toContain('w:tcPrChange w:id="99"');
    // Cell-topology revisions are part of CT_TcPrInner and must be preserved.
    expect(serialized).toContain('<w:cellIns w:id="40"/>');
    expect(serialized).toContain('<w:cellDel w:id="41"/>');
    expect(serialized).toContain('<w:cellMerge w:id="42"/>');
    // tcMar is also part of CT_TcPrInner and must be preserved.
    expect(serialized).toContain('<w:tcMar><w:top w:w="100" w:type="dxa"/></w:tcMar>');
  });

  test('buildRPrChangeElement snapshots prior run properties without nested rPrChange', async () => {
    let rPr: Element;
    let serialized: string;

    rPr = parseFragment('<w:rPr><w:b/><w:rPrChange w:id="99"/></w:rPr>');

    serialized = serialize(
      buildRPrChangeElement(
        rPr,
        createRevisionContext({
          author: 'Comparison',
          date: '2026-05-03T14:15:16Z',
          idState: createRevisionIdState(),
        }),
      ),
    );

    expect(serialized).toContain('<w:rPrChange ');
    expect(serialized).toContain('<w:rPr><w:b/></w:rPr>');
    expect(serialized).not.toContain('w:rPrChange w:id="99"');
  });

  test('buildRPrChangeElement excludes alternate-prefix WML changes and preserves extension markup', () => {
    const rPr = parseFragment(
      '<w:rPr xmlns:q="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:x="urn:example:extension"><w:b/><q:rPrChange q:id="99"><q:rPr/></q:rPrChange><x:rPrChange x:keep="yes"/></w:rPr>',
    );

    const result = buildRPrChangeElement(
      rPr,
      createRevisionContext({
        author: 'Comparison',
        date: '2026-05-03T14:15:16Z',
        idState: createRevisionIdState(),
      }),
    );
    const snapshot = result.getElementsByTagNameNS(
      'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
      'rPr',
    ).item(0) as Element;

    expect(
      snapshot.getElementsByTagNameNS(
        'http://schemas.openxmlformats.org/wordprocessingml/2006/main',
        'rPrChange',
      ).length,
    ).toBe(0);
    expect(
      snapshot
        .getElementsByTagNameNS('urn:example:extension', 'rPrChange')
        .item(0)
        ?.getAttribute('x:keep'),
    ).toBe('yes');
  });

  test('convertSerializedDeletionContent converts entity-laden text without corrupting it', async () => {
    let content: string;
    let converted: string;

    content =
      '<w:r><w:t xml:space="preserve">if a &lt; b &amp;&amp; b &gt; c</w:t></w:r>';

    converted = convertSerializedDeletionContent(content);

    expect(converted).toBe(
      '<w:r><w:delText xml:space="preserve">if a &lt; b &amp;&amp; b &gt; c</w:delText></w:r>',
    );
  });

  test('convertSerializedDeletionContent converts every w:t in a run with multiple text children', async () => {
    let content: string;
    let converted: string;

    content =
      '<w:r><w:t>first</w:t><w:t xml:space="preserve"> second</w:t><w:instrText>PAGEREF _Ref1</w:instrText></w:r>';

    converted = convertSerializedDeletionContent(content);

    expect(converted).toBe(
      '<w:r><w:delText>first</w:delText><w:delText xml:space="preserve"> second</w:delText><w:delInstrText>PAGEREF _Ref1</w:delInstrText></w:r>',
    );
  });

  test('convertSerializedDeletionContent converts shapes the legacy regex sweep missed', async () => {
    let selfClosing: string;
    let gtInAttribute: string;

    selfClosing = '<w:r><w:t/></w:r>';
    gtInAttribute = '<w:r><w:t w14:textId="a>b">text</w:t></w:r>';

    selfClosing = convertSerializedDeletionContent(selfClosing);
    gtInAttribute = convertSerializedDeletionContent(gtInAttribute);

    expect(selfClosing).toBe('<w:r><w:delText/></w:r>');
    expect(gtInAttribute).toContain('<w:delText ');
    expect(gtInAttribute).toContain('text</w:delText>');
    expect(gtInAttribute).not.toContain('<w:t');
  });

  test('convertSerializedDeletionContent leaves non-text run content untouched', async () => {
    let content: string;
    let converted: string;

    content = '<w:r><w:rPr><w:b/></w:rPr><w:tab/><w:br w:type="page"/></w:r>';

    converted = convertSerializedDeletionContent(content);

    expect(converted).toBe(content);
  });

  test('wrapSerializedContentWithDel wraps converted content with revision metadata', async () => {
    let wrapped: string;

    wrapped = '';

    wrapped = wrapSerializedContentWithDel(
      '<w:r><w:t>gone</w:t></w:r>',
      createRevisionContext({
        author: 'Comparison',
        date: '2026-05-03T14:15:16Z',
        idState: createRevisionIdState(),
      }),
    );

    expect(wrapped).toBe(
      '<w:del w:id="1" w:author="Comparison" w:date="2026-05-03T14:15:16Z">' +
        '<w:r><w:delText>gone</w:delText></w:r></w:del>',
    );
  });

  test(
    'wrapSerializedContentWithDel keeps a quote-bearing date in one attribute',
    async () => {
      const date = '2026-05-03T14:15:16Z" data-injected="yes&<>';
      let wrapper: Element | undefined;

      {
        const wrapped = wrapSerializedContentWithDel(
          '<w:r><w:t>gone</w:t></w:r>',
          createRevisionContext({
            author: 'Comparison',
            date,
            idState: createRevisionIdState(),
          }),
        );
        wrapper = parseFragment(wrapped);
      }

      {
        if (!wrapper) throw new Error('missing revision wrapper');
        expect(wrapper.getAttributeNS(OOXML.W_NS, 'date')).toBe(date);
        expect(wrapper.hasAttribute('data-injected')).toBe(false);
        expect(wrapper.attributes).toHaveLength(3);
      }
    },
  );
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  test(
      'buildSectPrBaseSnapshot keeps only CT_SectPrBase content under any WML prefix (#944)',
      () => {
        const R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
        const doc = parseXml(
          `<root xmlns:x="${OOXML.W_NS}" xmlns:r="${R_NS}">` +
            `<x:sectPr x:rsidR="00AB12CD" x:rsidSect="00EF3456">` +
            `<x:headerReference x:type="default" r:id="rId1"/>` +
            `<x:footerReference x:type="even" r:id="rId2"/>` +
            `<x:pgSz x:w="12240" x:h="15840"/><x:titlePg/>` +
            `<x:sectPrChange x:id="1" x:author="Prior" x:date="2026-01-01T00:00:00Z"><x:sectPr/></x:sectPrChange>` +
            `</x:sectPr></root>`,
        );
        const live = childElements(doc.documentElement)[0]!;

        const snapshot = buildSectPrBaseSnapshot(live, doc);
        expect(snapshot.localName).toBe('sectPr');
        expect(childElements(snapshot).map((child) => child.localName)).toEqual(['pgSz', 'titlePg']);
        expect(snapshot.getAttributeNS(OOXML.W_NS, 'rsidR')).toBe('00AB12CD');
        expect(snapshot.getAttributeNS(OOXML.W_NS, 'rsidSect')).toBe('00EF3456');
        expect(childElements(buildSectPrBaseSnapshot(null, doc))).toHaveLength(0);

        // The primitive emitter shares the same policy.
        const change = buildSectPrChangeElement(live, createRevisionContext({ author: 'A', date: new Date(0) }));
        expect(childElements(childElements(change)[0]!).map((child) => child.localName))
          .toEqual(['pgSz', 'titlePg']);
      },
    );
});

const PIN_W_DECL = `xmlns:w="${OOXML.W_NS}"`;
const PIN_ATTRS = 'w:id="7" w:author="Reviewer" w:date="2026-05-03T14:15:16Z"';

function pinContext() {
  return createRevisionContext({
    author: 'Reviewer',
    date: '2026-05-03T14:15:16Z',
    idState: createRevisionIdState(7),
  });
}

/**
 * Exact output of each property-change builder for one representative input.
 * The strings were recorded from the builders before they were changed to
 * create their record element with `createPropertyChangeRecord`, so a change
 * to element creation or attribute order shows up here.
 */
describe('property-change builder output', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
  test('buildPPrChangeElement output is pinned', () => {
    const old = parseFragment('<w:pPr><w:jc w:val="center"/><w:rPr><w:b/></w:rPr></w:pPr>');
    expect(serialize(buildPPrChangeElement(old, pinContext()))).toBe(
      `<w:pPrChange ${PIN_W_DECL} ${PIN_ATTRS}><w:pPr><w:jc w:val="center"/></w:pPr></w:pPrChange>`,
    );
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.36
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.37
  test.each([
    ['buildPPrChangeElement', buildPPrChangeElement, '<w:pPr><w:jc w:val="center"/></w:pPr>'],
    ['buildRPrChangeElement', buildRPrChangeElement, '<w:rPr><w:b/></w:rPr>'],
    ['buildTrPrChangeElement', buildTrPrChangeElement, '<w:trPr><w:cantSplit/></w:trPr>'],
    ['buildTcPrChangeElement', buildTcPrChangeElement, '<w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr>'],
    ['buildSectPrChangeElement', buildSectPrChangeElement, '<w:sectPr><w:pgSz w:w="12240" w:h="15840"/></w:sectPr>'],
  ] as const)('%s creates its record in the properties\' document and consumes one id', (_name, build, fragment) => {
    const old = parseFragment(fragment);
    const ctx = pinContext();
    const record = build(old, ctx);

    expect(record.ownerDocument).toBe(old.ownerDocument);
    expect(childElements(record)[0]!.ownerDocument).toBe(old.ownerDocument);
    expect(record.getAttributeNS(OOXML.W_NS, 'id')).toBe('7');
    expect(ctx.idState.nextId).toBe(8);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
  test('buildRPrChangeElement output is pinned', () => {
    const old = parseFragment('<w:rPr><w:b/><w:sz w:val="24"/></w:rPr>');
    expect(serialize(buildRPrChangeElement(old, pinContext()))).toBe(
      `<w:rPrChange ${PIN_W_DECL} ${PIN_ATTRS}><w:rPr><w:b/><w:sz w:val="24"/></w:rPr></w:rPrChange>`,
    );
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.37
  test('buildTrPrChangeElement output is pinned', () => {
    const old = parseFragment('<w:trPr><w:cantSplit/><w:ins w:id="3" w:author="X"/></w:trPr>');
    expect(serialize(buildTrPrChangeElement(old, pinContext()))).toBe(
      `<w:trPrChange ${PIN_W_DECL} ${PIN_ATTRS}><w:trPr><w:cantSplit/></w:trPr></w:trPrChange>`,
    );
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.36
  test('buildTcPrChangeElement output is pinned', () => {
    const old = parseFragment('<w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr>');
    expect(serialize(buildTcPrChangeElement(old, pinContext()))).toBe(
      `<w:tcPrChange ${PIN_W_DECL} ${PIN_ATTRS}><w:tcPr><w:tcW w:w="2000" w:type="dxa"/></w:tcPr></w:tcPrChange>`,
    );
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  test('buildSectPrChangeElement output is pinned', () => {
    const old = parseFragment(
      '<w:sectPr w:rsidR="00AB"><w:headerReference w:type="default"/><w:pgSz w:w="12240" w:h="15840"/></w:sectPr>',
    );
    expect(serialize(buildSectPrChangeElement(old, pinContext()))).toBe(
      `<w:sectPrChange ${PIN_W_DECL} ${PIN_ATTRS}><w:sectPr w:rsidR="00AB"><w:pgSz w:w="12240" w:h="15840"/></w:sectPr></w:sectPrChange>`,
    );
  });
});

// @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
// @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
// @conformance ECMA-376 edition 5, Part 1 § 17.13.5.22
// @conformance ECMA-376 edition 5, Part 1 § 17.13.5.25
test.each(['ins', 'del', 'moveFrom', 'moveTo'] as const)(
  'createRevisionContainer output for w:%s is pinned',
  (kind) => {
    const doc = parseXml(`<w:document xmlns:w="${OOXML.W_NS}"/>`);
    const ctx = pinContext();
    const container = createRevisionContainer(doc, kind, ctx);

    expect(serialize(container)).toBe(`<w:${kind} ${PIN_W_DECL} ${PIN_ATTRS}/>`);
    expect(container.ownerDocument).toBe(doc);
    expect(ctx.idState.nextId).toBe(8);
  },
);

const PROPERTY_CHANGE_RECORD_KINDS = [
  'rPrChange',
  'pPrChange',
  'sectPrChange',
  'tblPrChange',
  'tblPrExChange',
  'trPrChange',
  'tcPrChange',
] as const;

describe('createPropertyChangeRecord', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.30
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.34
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.35
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.36
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.37
  test.each(PROPERTY_CHANGE_RECORD_KINDS)('creates an empty w:%s with id, author and date in order', (kind) => {
    const doc = parseXml(`<w:document xmlns:w="${OOXML.W_NS}"/>`);
    const record = createPropertyChangeRecord(doc, kind, pinContext());
    doc.documentElement.appendChild(record);

    expect(serialize(record)).toBe(`<w:${kind} ${PIN_W_DECL} ${PIN_ATTRS}/>`);
    expect(record.ownerDocument).toBe(doc);
    expect(record.namespaceURI).toBe(OOXML.W_NS);
    expect(record.localName).toBe(kind);
    expect(record.childNodes).toHaveLength(0);
    const attributes = Array.from({ length: record.attributes.length }, (_, i) => record.attributes.item(i)!);
    expect(attributes.map((a) => [a.namespaceURI, a.name, a.value])).toEqual([
      [OOXML.W_NS, 'w:id', '7'],
      [OOXML.W_NS, 'w:author', 'Reviewer'],
      [OOXML.W_NS, 'w:date', '2026-05-03T14:15:16Z'],
    ]);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
  test('consumes one id from the context per call', () => {
    const doc = parseXml(`<w:document xmlns:w="${OOXML.W_NS}"/>`);
    const ctx = pinContext();
    const ids = PROPERTY_CHANGE_RECORD_KINDS.map(
      (kind) => createPropertyChangeRecord(doc, kind, ctx).getAttributeNS(OOXML.W_NS, 'id'),
    );
    expect(ids).toEqual(['7', '8', '9', '10', '11', '12', '13']);
    expect(ctx.idState.nextId).toBe(14);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
  test('stays w-prefixed in a document whose WordprocessingML prefix is not w', () => {
    const doc = parseXml(`<x:document xmlns:x="${OOXML.W_NS}" xmlns:w="urn:example:other"><x:pPr/></x:document>`);
    const pPr = childElements(doc.documentElement)[0]!;
    pPr.appendChild(createPropertyChangeRecord(doc, 'pPrChange', pinContext()));

    expect(serialize(doc.documentElement)).toBe(
      `<x:document xmlns:x="${OOXML.W_NS}" xmlns:w="urn:example:other"><x:pPr>` +
        `<w:pPrChange xmlns:w="${OOXML.W_NS}" ${PIN_ATTRS}/></x:pPr></x:document>`,
    );
  });
});

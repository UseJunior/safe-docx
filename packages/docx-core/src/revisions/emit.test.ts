import { XMLSerializer } from '@xmldom/xmldom';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, test } from 'vitest';
import { childElements } from '../primitives/dom-helpers.js';
import { OOXML } from '../primitives/namespaces.js';
import { parseXml, serializeXml } from '../primitives/xml.js';
import { REVISION_RANGE_ELEMENT_NAMES } from './vocabulary.js';
import {
  allocateRevisionId,
  buildPPrChangeElement,
  buildRPrChangeElement,
  buildSectPrBaseSnapshot,
  buildSectPrChangeElement,
  buildTcPrChangeElement,
  buildTrPrChangeElement,
  convertSerializedDeletionContent,
  createCustomXmlRangeStart,
  createMoveRangeStart,
  createPropertyChangeRecord,
  createRevisionContainer,
  createRevisionContext,
  createRevisionIdState,
  createRevisionRangeEnd,
  createTableGridChangeRecord,
  wrapElementWithDel,
  wrapElementWithIns,
  wrapSerializedContentWithDel,
  wrapSerializedContentWithIns,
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

// An author that needs escaping in an attribute value, and a move name that
// does too. The name also starts with a space and ends with a tab, and the
// date is not in the form `formatDate` writes, so a builder that trimmed the
// name or re-formatted the date would fail the exact-output tests.
const ESCAPE_AUTHOR = 'A & B <"Reviewer">';
const ESCAPED_AUTHOR = 'A &amp; B &lt;&quot;Reviewer&quot;&gt;';
const ESCAPE_NAME = ' move<1> & "x"\t';
const ESCAPED_NAME = ' move&lt;1&gt; &amp; &quot;x&quot;&#9;';
const RANGE_DATE = '2026-05-03T14:15:16.789+02:00';

function escapeContext(startId = 7) {
  return createRevisionContext({
    author: ESCAPE_AUTHOR,
    date: RANGE_DATE,
    idState: createRevisionIdState(startId),
  });
}

function attributeTriples(element: Element): [string | null, string, string][] {
  return Array.from({ length: element.attributes.length }, (_, i) => element.attributes.item(i)!)
    .map((a) => [a.namespaceURI, a.name, a.value]);
}

function emptyDocument(): Document {
  return parseXml(`<w:document xmlns:w="${OOXML.W_NS}"/>`);
}

function validateAgainstTransitionalSchema(xml: string): void {
  const schema = fileURLToPath(
    new URL('../../../../spec-compliance/ecma-376/validation/wml-document-transitional.xsd', import.meta.url),
  );
  const result = spawnSync('xmllint', ['--noout', '--nonet', '--schema', schema, '-'], { input: xml, encoding: 'utf8' });
  expect(result.status, result.stderr).toBe(0);
}

const MOVE_RANGE_START_KINDS = ['moveFromRangeStart', 'moveToRangeStart'] as const;
const CUSTOM_XML_RANGE_START_KINDS = [
  'customXmlInsRangeStart',
  'customXmlDelRangeStart',
  'customXmlMoveFromRangeStart',
  'customXmlMoveToRangeStart',
] as const;
const REVISION_RANGE_END_KINDS = [
  'moveFromRangeEnd',
  'moveToRangeEnd',
  'customXmlInsRangeEnd',
  'customXmlDelRangeEnd',
  'customXmlMoveFromRangeEnd',
  'customXmlMoveToRangeEnd',
] as const;

describe('range-marker kinds', () => {
  test('the builders cover exactly the range elements of the shared vocabulary', () => {
    // A range element added to the vocabulary without a builder kind, or the
    // reverse, should be a decision and not an oversight.
    expect(
      [...MOVE_RANGE_START_KINDS, ...CUSTOM_XML_RANGE_START_KINDS, ...REVISION_RANGE_END_KINDS].sort(),
    ).toEqual([...REVISION_RANGE_ELEMENT_NAMES].sort());
  });
});

describe('createMoveRangeStart', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.24
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.28
  test.each(MOVE_RANGE_START_KINDS)('creates w:%s with id, name, author and date in order', (kind) => {
    const doc = emptyDocument();
    const ctx = escapeContext();
    const marker = createMoveRangeStart(doc, kind, ESCAPE_NAME, ctx);

    expect(serialize(marker)).toBe(
      `<w:${kind} ${PIN_W_DECL} w:id="7" w:name="${ESCAPED_NAME}" w:author="${ESCAPED_AUTHOR}" w:date="${RANGE_DATE}"/>`,
    );
    expect(attributeTriples(marker)).toEqual([
      [OOXML.W_NS, 'w:id', '7'],
      [OOXML.W_NS, 'w:name', ESCAPE_NAME],
      [OOXML.W_NS, 'w:author', ESCAPE_AUTHOR],
      [OOXML.W_NS, 'w:date', RANGE_DATE],
    ]);
    expect(marker.ownerDocument).toBe(doc);
    expect(marker.namespaceURI).toBe(OOXML.W_NS);
    expect(marker.prefix).toBe('w');
    expect(marker.localName).toBe(kind);
    expect(marker.childNodes).toHaveLength(0);
    expect(ctx.idState.nextId).toBe(8);
  });
});

describe('createCustomXmlRangeStart', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.5
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.7
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.9
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.11
  test.each(CUSTOM_XML_RANGE_START_KINDS)('creates w:%s with id, author and date in order', (kind) => {
    const doc = emptyDocument();
    const ctx = escapeContext();
    const marker = createCustomXmlRangeStart(doc, kind, ctx);

    expect(serialize(marker)).toBe(
      `<w:${kind} ${PIN_W_DECL} w:id="7" w:author="${ESCAPED_AUTHOR}" w:date="${RANGE_DATE}"/>`,
    );
    expect(attributeTriples(marker)).toEqual([
      [OOXML.W_NS, 'w:id', '7'],
      [OOXML.W_NS, 'w:author', ESCAPE_AUTHOR],
      [OOXML.W_NS, 'w:date', RANGE_DATE],
    ]);
    expect(marker.ownerDocument).toBe(doc);
    expect(marker.namespaceURI).toBe(OOXML.W_NS);
    expect(marker.prefix).toBe('w');
    expect(marker.childNodes).toHaveLength(0);
    expect(ctx.idState.nextId).toBe(8);
  });
});

describe('createRevisionRangeEnd', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.4
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.6
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.8
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.10
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.23
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.27
  test.each(REVISION_RANGE_END_KINDS)('creates w:%s with the given id only', (kind) => {
    const doc = emptyDocument();
    const marker = createRevisionRangeEnd(doc, kind, 42);

    expect(serialize(marker)).toBe(`<w:${kind} ${PIN_W_DECL} w:id="42"/>`);
    expect(attributeTriples(marker)).toEqual([[OOXML.W_NS, 'w:id', '42']]);
    expect(marker.ownerDocument).toBe(doc);
    expect(marker.namespaceURI).toBe(OOXML.W_NS);
    expect(marker.prefix).toBe('w');
    expect(marker.childNodes).toHaveLength(0);
  });
});

describe('createTableGridChangeRecord', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.33
  test('creates an empty w:tblGridChange with an id and no author or date', () => {
    const doc = emptyDocument();
    const ctx = escapeContext();
    const record = createTableGridChangeRecord(doc, ctx);

    expect(serialize(record)).toBe(`<w:tblGridChange ${PIN_W_DECL} w:id="7"/>`);
    expect(attributeTriples(record)).toEqual([[OOXML.W_NS, 'w:id', '7']]);
    expect(record.ownerDocument).toBe(doc);
    expect(record.namespaceURI).toBe(OOXML.W_NS);
    expect(record.prefix).toBe('w');
    expect(record.childNodes).toHaveLength(0);
    expect(ctx.idState.nextId).toBe(8);
  });
});

describe('range-marker id allocation', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.7
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.24
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.28
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.33
  test('each context-taking builder consumes one id per call from the shared context', () => {
    const doc = emptyDocument();
    const ctx = escapeContext(3);
    const ids = [
      createMoveRangeStart(doc, 'moveFromRangeStart', 'm', ctx),
      createCustomXmlRangeStart(doc, 'customXmlInsRangeStart', ctx),
      createTableGridChangeRecord(doc, ctx),
      createMoveRangeStart(doc, 'moveToRangeStart', 'm', ctx),
    ].map((element) => element.getAttributeNS(OOXML.W_NS, 'id'));
    expect(ids).toEqual(['3', '4', '5', '6']);
    expect(ctx.idState.nextId).toBe(7);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.23
  test('createRevisionRangeEnd allocates no id and leaves the context untouched', () => {
    const doc = emptyDocument();
    const ctx = escapeContext(3);
    const start = createMoveRangeStart(doc, 'moveFromRangeStart', 'm', ctx);
    const before = structuredClone(ctx.idState);
    const end = createRevisionRangeEnd(doc, 'moveFromRangeEnd', Number(start.getAttributeNS(OOXML.W_NS, 'id')));

    expect(end.getAttributeNS(OOXML.W_NS, 'id')).toBe('3');
    expect(ctx.idState).toEqual(before);
  });
});

describe('range markers validate against the Transitional schema', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.22
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.23
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.24
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.25
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.27
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.28
  test('a complete move pair built with the builders validates', () => {
    const doc = parseXml(`<w:document xmlns:w="${OOXML.W_NS}"><w:body><w:p/><w:p/></w:body></w:document>`);
    const [source, destination] = childElements(childElements(doc.documentElement)[0]!);
    const ctx = escapeContext(1);
    const addMove = (paragraph: Element, side: 'From' | 'To') => {
      const start = createMoveRangeStart(doc, `move${side}RangeStart`, ESCAPE_NAME, ctx);
      const container = createRevisionContainer(doc, `move${side}`, ctx);
      const run = paragraph.ownerDocument!.createElementNS(OOXML.W_NS, 'w:r');
      const text = paragraph.ownerDocument!.createElementNS(OOXML.W_NS, 'w:t');
      text.appendChild(doc.createTextNode('moved'));
      run.appendChild(text);
      container.appendChild(run);
      const end = createRevisionRangeEnd(doc, `move${side}RangeEnd`, Number(start.getAttributeNS(OOXML.W_NS, 'id')));
      paragraph.appendChild(start);
      paragraph.appendChild(container);
      paragraph.appendChild(end);
    };
    addMove(source!, 'From');
    addMove(destination!, 'To');

    validateAgainstTransitionalSchema(serializeXml(doc));
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.6
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.7
  test('a custom XML insertion range pair around paragraph content validates', () => {
    const doc = parseXml(`<w:document xmlns:w="${OOXML.W_NS}"><w:body><w:p><w:r><w:t>x</w:t></w:r></w:p></w:body></w:document>`);
    const paragraph = doc.getElementsByTagNameNS(OOXML.W_NS, 'p')[0]!;
    const run = doc.getElementsByTagNameNS(OOXML.W_NS, 'r')[0]!;
    const start = createCustomXmlRangeStart(doc, 'customXmlInsRangeStart', escapeContext(1));
    paragraph.insertBefore(start, run);
    paragraph.appendChild(createRevisionRangeEnd(doc, 'customXmlInsRangeEnd', Number(start.getAttributeNS(OOXML.W_NS, 'id'))));

    validateAgainstTransitionalSchema(serializeXml(doc));
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.33
  test('a table-grid change record with its w:tblGrid snapshot appended validates', () => {
    const doc = parseXml(
      `<w:document xmlns:w="${OOXML.W_NS}"><w:body><w:tbl><w:tblPr/>` +
        `<w:tblGrid><w:gridCol w:w="4000"/></w:tblGrid>` +
        `<w:tr><w:tc><w:p/></w:tc></w:tr></w:tbl><w:p/></w:body></w:document>`,
    );
    const grid = doc.getElementsByTagNameNS(OOXML.W_NS, 'tblGrid')[0]!;
    const record = createTableGridChangeRecord(doc, escapeContext(1));
    const previousGrid = doc.createElementNS(OOXML.W_NS, 'w:tblGrid');
    const previousColumn = doc.createElementNS(OOXML.W_NS, 'w:gridCol');
    previousColumn.setAttributeNS(OOXML.W_NS, 'w:w', '3000');
    previousGrid.appendChild(previousColumn);
    record.appendChild(previousGrid);
    grid.appendChild(record);

    validateAgainstTransitionalSchema(serializeXml(doc));
  });
});

/**
 * A context built with `date: null` builds dateless revisions: every builder
 * that writes `w:date` leaves it out, except the move-range start markers,
 * whose schema type requires it and which get the Unix epoch.
 */
describe('dateless revision context', () => {
  const datelessContext = (startId = 7) =>
    createRevisionContext({ author: 'Reviewer', date: null, idState: createRevisionIdState(startId) });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  test('date: null gives a context without a date; undefined still means now', () => {
    const dateless = datelessContext();
    expect('date' in dateless).toBe(false);
    expect(dateless.author).toBe('Reviewer');
    expect(dateless.idState.nextId).toBe(7);

    const before = Date.now();
    const now = createRevisionContext({ author: 'Reviewer' });
    expect(now.date).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    expect(Date.parse(now.date!)).toBeGreaterThanOrEqual(Math.floor(before / 1000) * 1000);
    expect(createRevisionContext({ author: 'Reviewer', date: new Date(0) }).date).toBe('1970-01-01T00:00:00Z');
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.22
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.25
  test.each(['ins', 'del', 'moveFrom', 'moveTo'] as const)('createRevisionContainer writes w:%s with id and author only', (kind) => {
    const container = createRevisionContainer(emptyDocument(), kind, datelessContext());
    expect(attributeTriples(container)).toEqual([
      [OOXML.W_NS, 'w:id', '7'],
      [OOXML.W_NS, 'w:author', 'Reviewer'],
    ]);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
  test.each(PROPERTY_CHANGE_RECORD_KINDS)('createPropertyChangeRecord writes w:%s with id and author only', (kind) => {
    const record = createPropertyChangeRecord(emptyDocument(), kind, datelessContext());
    expect(attributeTriples(record)).toEqual([
      [OOXML.W_NS, 'w:id', '7'],
      [OOXML.W_NS, 'w:author', 'Reviewer'],
    ]);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.5
  test.each(CUSTOM_XML_RANGE_START_KINDS)('createCustomXmlRangeStart writes w:%s with id and author only', (kind) => {
    const marker = createCustomXmlRangeStart(emptyDocument(), kind, datelessContext());
    expect(attributeTriples(marker)).toEqual([
      [OOXML.W_NS, 'w:id', '7'],
      [OOXML.W_NS, 'w:author', 'Reviewer'],
    ]);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.24
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.28
  test.each(MOVE_RANGE_START_KINDS)('createMoveRangeStart writes w:%s with the epoch date the schema requires', (kind) => {
    const marker = createMoveRangeStart(emptyDocument(), kind, 'm1', datelessContext());
    expect(attributeTriples(marker)).toEqual([
      [OOXML.W_NS, 'w:id', '7'],
      [OOXML.W_NS, 'w:name', 'm1'],
      [OOXML.W_NS, 'w:author', 'Reviewer'],
      [OOXML.W_NS, 'w:date', '1970-01-01T00:00:00Z'],
    ]);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.31
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.36
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.37
  test('the snapshot builders and wrappers write no w:date', () => {
    const run = parseFragment('<w:r><w:t>x</w:t></w:r>');
    const ctx = datelessContext(1);
    const built = [
      wrapElementWithIns(run, ctx),
      wrapElementWithDel(run, ctx),
      buildPPrChangeElement(parseFragment('<w:pPr><w:jc w:val="center"/></w:pPr>'), ctx),
      buildRPrChangeElement(parseFragment('<w:rPr><w:b/></w:rPr>'), ctx),
      buildTrPrChangeElement(parseFragment('<w:trPr><w:jc w:val="center"/></w:trPr>'), ctx),
      buildTcPrChangeElement(parseFragment('<w:tcPr><w:noWrap/></w:tcPr>'), ctx),
      buildSectPrChangeElement(parseFragment('<w:sectPr><w:titlePg/></w:sectPr>'), ctx),
    ];
    expect(built.map((element) => element.getAttributeNS(OOXML.W_NS, 'id'))).toEqual(['1', '2', '3', '4', '5', '6', '7']);
    for (const element of built) {
      expect(element.hasAttributeNS(OOXML.W_NS, 'date')).toBe(false);
      expect(element.getAttributeNS(OOXML.W_NS, 'author')).toBe('Reviewer');
    }
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  test('the serialized wrappers write no w:date', () => {
    const ctx = datelessContext(1);
    expect(wrapSerializedContentWithIns('<w:r><w:t>new</w:t></w:r>', ctx)).toBe(
      '<w:ins w:id="1" w:author="Reviewer"><w:r><w:t>new</w:t></w:r></w:ins>',
    );
    expect(wrapSerializedContentWithDel('<w:r><w:t>gone</w:t></w:r>', ctx)).toBe(
      '<w:del w:id="2" w:author="Reviewer"><w:r><w:delText>gone</w:delText></w:r></w:del>',
    );
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.24
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.28
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
  test('a dateless document built with the builders validates', () => {
    const doc = parseXml(
      `<w:document xmlns:w="${OOXML.W_NS}"><w:body>` +
        `<w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:t>kept</w:t></w:r></w:p><w:p/><w:p/></w:body></w:document>`,
    );
    const [first, source, destination] = childElements(childElements(doc.documentElement)[0]!);
    const ctx = datelessContext(1);
    const pPr = childElements(first!)[0]!;
    pPr.appendChild(buildPPrChangeElement(parseFragment('<w:pPr><w:jc w:val="left"/></w:pPr>'), ctx));
    const run = childElements(first!)[1]!;
    first!.replaceChild(wrapElementWithIns(run, ctx), run);
    const addMove = (paragraph: Element, side: 'From' | 'To') => {
      const start = createMoveRangeStart(doc, `move${side}RangeStart`, 'm1', ctx);
      const container = createRevisionContainer(doc, `move${side}`, ctx);
      const moved = doc.createElementNS(OOXML.W_NS, 'w:r');
      const text = doc.createElementNS(OOXML.W_NS, 'w:t');
      text.appendChild(doc.createTextNode('moved'));
      moved.appendChild(text);
      container.appendChild(moved);
      paragraph.appendChild(start);
      paragraph.appendChild(container);
      paragraph.appendChild(createRevisionRangeEnd(doc, `move${side}RangeEnd`, Number(start.getAttributeNS(OOXML.W_NS, 'id'))));
    };
    addMove(source!, 'From');
    addMove(destination!, 'To');

    validateAgainstTransitionalSchema(serializeXml(doc));
  });
});

describe('builders given an identifier the caller holds', () => {
  const builds: Array<[string, (doc: Document, ctx: ReturnType<typeof escapeContext>, id: number) => Element]> = [
    ['createRevisionContainer', (doc, ctx, id) => createRevisionContainer(doc, 'ins', ctx, { id })],
    ['createPropertyChangeRecord', (doc, ctx, id) => createPropertyChangeRecord(doc, 'pPrChange', ctx, { id })],
    ['createMoveRangeStart', (doc, ctx, id) => createMoveRangeStart(doc, 'moveFromRangeStart', 'm', ctx, { id })],
    ['createCustomXmlRangeStart', (doc, ctx, id) => createCustomXmlRangeStart(doc, 'customXmlInsRangeStart', ctx, { id })],
    ['createTableGridChangeRecord', (doc, ctx, id) => createTableGridChangeRecord(doc, ctx, { id })],
    ['buildRPrChangeElement', (doc, ctx, id) => buildRPrChangeElement(doc.createElementNS(OOXML.W_NS, 'w:rPr'), ctx, { id })],
    ['buildTrPrChangeElement', (doc, ctx, id) => buildTrPrChangeElement(doc.createElementNS(OOXML.W_NS, 'w:trPr'), ctx, { id })],
  ];

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.18
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.29
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.24
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.7
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.33
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.30
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.37
  test.each(builds)('%s writes the held id and leaves the state untouched', (_name, build) => {
    const doc = emptyDocument();
    const ctx = escapeContext(7);
    ctx.idState.reserved = new Set(['3']);
    const before = structuredClone(ctx.idState);
    const element = build(doc, ctx, 42);
    expect(element.getAttributeNS(OOXML.W_NS, 'id')).toBe('42');
    expect(ctx.idState).toEqual(before);
    // Without one, the same builder allocates from the state as before.
    expect(build(doc, ctx, undefined as unknown as number).getAttributeNS(OOXML.W_NS, 'id')).toBe('7');
    expect(ctx.idState.nextId).toBe(8);
  });
});

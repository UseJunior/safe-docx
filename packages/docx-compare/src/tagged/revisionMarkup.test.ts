import { describe, expect, test } from 'vitest';
import { XMLSerializer } from '@xmldom/xmldom';
import { parseXml } from '@usejunior/docx-core';
import {
  addParagraphMarkRevisionMarker,
  allocateRevisionId,
  createRevisionIdState,
  wrapRunWithTrackChange,
} from './revisionMarkup.js';

/**
 * Characterisation of the tracked-change wrappers and paragraph-mark markers
 * comparison writes for lifecycle stories (note bodies, text boxes). The
 * serialised strings are pinned exactly, so moving their construction to
 * docx-core's emitter cannot change a byte of the output (#1911).
 */

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const AUTHOR = 'Comparison Author';
const DATE = '2024-01-02T03:04:05Z';
const serializer = new XMLSerializer();

function documentWith(bodyXml: string): Document {
  return parseXml(`<w:document xmlns:w="${W_NS}"><w:body>${bodyXml}</w:body></w:document>`);
}

function firstElement(document: Document, localName: string): Element {
  const element = document.getElementsByTagNameNS(W_NS, localName).item(0);
  if (!element) throw new Error(`missing w:${localName}`);
  return element;
}

function bodyXml(document: Document): string {
  return serializer.serializeToString(firstElement(document, 'body'));
}

function paragraphXml(document: Document): string {
  return serializer.serializeToString(firstElement(document, 'p'));
}

const BODY_OPEN = `<w:body xmlns:w="${W_NS}">`;

/** A date, an empty date, and none (`null`, a dateless comparison: no `w:date` at all). */
const DATE_CASES = [['with a date', DATE], ['with an empty date', ''], ['without a date', null]] as const;
const dateAttribute = (date: string | null): string => (date === null ? '' : ` w:date="${date}"`);

describe('wrapRunWithTrackChange', () => {
  // The one case where moving wrapper construction to docx-core's emitter
  // changed output bytes: a part whose WordprocessingML prefix is not `w`.
  // The serializer must declare `w` on the wrapper. The hand-built wrapper
  // carried attributes with no namespace, so the declaration came after
  // them; the emitter's attributes are namespaced, so it comes first. Both
  // forms parse to the same element and the same three namespaced attributes.
  test('declares the w prefix on the wrapper when the part uses another prefix', () => {
    const document = parseXml(
      `<x:footnotes xmlns:x="${W_NS}"><x:p><x:r><x:t>New</x:t></x:r></x:p></x:footnotes>`,
    );
    const state = createRevisionIdState();
    wrapRunWithTrackChange({ run: firstElement(document, 'r'), tagName: 'w:ins', author: AUTHOR, dateStr: DATE, state });
    const serialised = serializer.serializeToString(document);
    expect(serialised).toBe(
      `<x:footnotes xmlns:x="${W_NS}"><x:p>` +
      `<w:ins xmlns:w="${W_NS}" w:id="1" w:author="${AUTHOR}" w:date="${DATE}">` +
      '<x:r><x:t>New</x:t></x:r></w:ins></x:p></x:footnotes>',
    );

    const formerOutput =
      `<x:footnotes xmlns:x="${W_NS}"><x:p>` +
      `<w:ins w:id="1" w:author="${AUTHOR}" w:date="${DATE}" xmlns:w="${W_NS}">` +
      '<x:r><x:t>New</x:t></x:r></w:ins></x:p></x:footnotes>';
    const revisionAttributes = (xml: string): string[] => {
      const wrapper = firstElement(parseXml(xml), 'ins');
      return ['id', 'author', 'date'].map((name) => `${name}=${wrapper.getAttributeNS(W_NS, name)}`);
    };
    expect(revisionAttributes(serialised)).toEqual(['id=1', `author=${AUTHOR}`, `date=${DATE}`]);
    expect(revisionAttributes(formerOutput)).toEqual(revisionAttributes(serialised));
  });

  for (const [label, date] of DATE_CASES) {
    test(`wraps an inserted run ${label}`, () => {
      const document = documentWith('<w:p><w:r><w:rPr><w:b/></w:rPr><w:t>New</w:t></w:r></w:p>');
      const state = createRevisionIdState();
      const run = firstElement(document, 'r');
      expect(wrapRunWithTrackChange({ run, tagName: 'w:ins', author: AUTHOR, dateStr: date, state })).toBe(true);
      expect(bodyXml(document)).toBe(
        `${BODY_OPEN}<w:p><w:ins w:id="1" w:author="${AUTHOR}"${dateAttribute(date)}>` +
        '<w:r><w:rPr><w:b/></w:rPr><w:t>New</w:t></w:r></w:ins></w:p></w:body>',
      );
      expect(paragraphXml(document)).toBe(
        `<w:p xmlns:w="${W_NS}"><w:ins w:id="1" w:author="${AUTHOR}"${dateAttribute(date)}>` +
        '<w:r><w:rPr><w:b/></w:rPr><w:t>New</w:t></w:r></w:ins></w:p>',
      );
      // A run is wrapped once.
      expect(wrapRunWithTrackChange({ run, tagName: 'w:ins', author: AUTHOR, dateStr: date, state })).toBe(false);
    });

    test(`wraps a deleted run and converts its text ${label}`, () => {
      const document = documentWith(
        '<w:p><w:r><w:t xml:space="preserve"> Old </w:t><w:instrText xml:space="preserve"> PAGE </w:instrText>' +
        '<w:t>tail</w:t></w:r></w:p>',
      );
      const state = createRevisionIdState();
      wrapRunWithTrackChange({
        run: firstElement(document, 'r'),
        tagName: 'w:del',
        author: AUTHOR,
        dateStr: date,
        state,
        convertTextToDelText: true,
      });
      expect(paragraphXml(document)).toBe(
        `<w:p xmlns:w="${W_NS}"><w:del w:id="1" w:author="${AUTHOR}"${dateAttribute(date)}>` +
        '<w:r><w:delText xml:space="preserve"> Old </w:delText>' +
        '<w:delInstrText xml:space="preserve"> PAGE </w:delInstrText><w:delText>tail</w:delText></w:r>' +
        '</w:del></w:p>',
      );
    });
  }

  test('escapes the author and date as attribute text', () => {
    const document = documentWith('<w:p><w:r><w:t>x</w:t></w:r></w:p>');
    wrapRunWithTrackChange({
      run: firstElement(document, 'r'),
      tagName: 'w:ins',
      author: 'A & "B" <C>',
      dateStr: DATE,
      state: createRevisionIdState(),
    });
    expect(paragraphXml(document)).toBe(
      `<w:p xmlns:w="${W_NS}"><w:ins w:id="1" w:author="A &amp; &quot;B&quot; &lt;C&gt;" w:date="${DATE}">` +
      '<w:r><w:t>x</w:t></w:r></w:ins></w:p>',
    );
  });

  test('carries the id the comparison allocator chose when held ids force a gap', () => {
    const document = documentWith(
      '<w:p><w:ins w:id="1" w:author="Prior" w:date="2020-01-01T00:00:00Z"><w:r><w:t>a</w:t></w:r></w:ins>' +
      '<w:r><w:t>b</w:t></w:r><w:del w:id="3" w:author="Prior" w:date="2020-01-01T00:00:00Z">' +
      '<w:r><w:delText>c</w:delText></w:r></w:del><w:r><w:t>d</w:t></w:r></w:p>',
    );
    const state = createRevisionIdState([document.documentElement]);
    const runs = Array.from(document.getElementsByTagNameNS(W_NS, 'r'));
    wrapRunWithTrackChange({ run: runs[1]!, tagName: 'w:ins', author: AUTHOR, dateStr: DATE, state });
    wrapRunWithTrackChange({ run: runs[3]!, tagName: 'w:ins', author: AUTHOR, dateStr: DATE, state });
    const wrappers = Array.from(document.getElementsByTagNameNS(W_NS, 'ins'))
      .filter(element => element.getAttribute('w:author') === AUTHOR);
    expect(wrappers.map(element => element.getAttribute('w:id'))).toEqual(['2', '4']);
    // The allocator moves on past the ids it handed out.
    expect(allocateRevisionId(state)).toBe(5);
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.22
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.25
  test.each([['w:moveFrom', DATE], ['w:moveTo', null]] as const)('wraps a run in %s through docx-core in the run\'s document', (tagName, date) => {
    const document = documentWith('<w:p><w:r><w:t>moved</w:t></w:r></w:p>');
    wrapRunWithTrackChange({ run: firstElement(document, 'r'), tagName, author: AUTHOR, dateStr: date, state: createRevisionIdState() });
    const wrapper = firstElement(document, tagName.slice(2));
    expect(wrapper.ownerDocument).toBe(document);
    expect(paragraphXml(document)).toBe(
      `<w:p xmlns:w="${W_NS}"><${tagName} w:id="1" w:author="${AUTHOR}"${dateAttribute(date)}>` +
      `<w:r><w:t>moved</w:t></w:r></${tagName}></w:p>`,
    );
  });
});

describe('addParagraphMarkRevisionMarker', () => {
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.14
  test('restamps an existing marker, and removes its date for a dateless comparison', () => {
    for (const date of [DATE, null]) {
      const document = documentWith(
        '<w:p><w:pPr><w:rPr><w:ins w:id="7" w:author="Prior" w:date="2020-01-01T00:00:00Z"/></w:rPr></w:pPr></w:p>',
      );
      addParagraphMarkRevisionMarker(firstElement(document, 'p'), 'w:ins', AUTHOR, date, createRevisionIdState([document.documentElement]));
      expect(paragraphXml(document)).toBe(
        `<w:p xmlns:w="${W_NS}"><w:pPr><w:rPr><w:ins w:id="7" w:author="${AUTHOR}"${dateAttribute(date)}/></w:rPr></w:pPr></w:p>`,
      );
    }
  });

  for (const [label, date] of DATE_CASES) {
    test(`adds a marker to a paragraph with no properties ${label}`, () => {
      const document = documentWith('<w:p><w:r><w:t>x</w:t></w:r></w:p>');
      addParagraphMarkRevisionMarker(firstElement(document, 'p'), 'w:ins', AUTHOR, date, createRevisionIdState());
      expect(paragraphXml(document)).toBe(
        `<w:p xmlns:w="${W_NS}"><w:pPr><w:rPr><w:ins w:id="1" w:author="${AUTHOR}"${dateAttribute(date)}/>` +
        '</w:rPr></w:pPr><w:r><w:t>x</w:t></w:r></w:p>',
      );
    });

    test(`adds a marker to paragraph properties with no w:rPr ${label}`, () => {
      const document = documentWith(
        '<w:p><w:pPr><w:jc w:val="center"/><w:pPrChange w:id="9" w:author="P"><w:pPr/></w:pPrChange></w:pPr></w:p>',
      );
      addParagraphMarkRevisionMarker(firstElement(document, 'p'), 'w:del', AUTHOR, date, createRevisionIdState());
      expect(paragraphXml(document)).toBe(
        `<w:p xmlns:w="${W_NS}"><w:pPr><w:jc w:val="center"/>` +
        `<w:rPr><w:del w:id="1" w:author="${AUTHOR}"${dateAttribute(date)}/></w:rPr>` +
        '<w:pPrChange w:id="9" w:author="P"><w:pPr/></w:pPrChange></w:pPr></w:p>',
      );
    });

    test(`adds a marker ahead of existing mark formatting ${label}`, () => {
      const document = documentWith('<w:p><w:pPr><w:rPr><w:b/><w:sz w:val="20"/></w:rPr></w:pPr></w:p>');
      addParagraphMarkRevisionMarker(firstElement(document, 'p'), 'w:ins', AUTHOR, date, createRevisionIdState());
      expect(paragraphXml(document)).toBe(
        `<w:p xmlns:w="${W_NS}"><w:pPr><w:rPr><w:ins w:id="1" w:author="${AUTHOR}"${dateAttribute(date)}/>` +
        '<w:b/><w:sz w:val="20"/></w:rPr></w:pPr></w:p>',
      );
    });

    test(`places a deletion marker after an existing insertion marker ${label}`, () => {
      const document = documentWith(
        '<w:p><w:pPr><w:rPr><w:ins w:id="7" w:author="Prior" w:date="2020-01-01T00:00:00Z"/><w:b/></w:rPr></w:pPr></w:p>',
      );
      const state = createRevisionIdState([document.documentElement]);
      addParagraphMarkRevisionMarker(firstElement(document, 'p'), 'w:del', AUTHOR, date, state);
      expect(paragraphXml(document)).toBe(
        `<w:p xmlns:w="${W_NS}"><w:pPr><w:rPr>` +
        '<w:ins w:id="7" w:author="Prior" w:date="2020-01-01T00:00:00Z"/>' +
        `<w:del w:id="1" w:author="${AUTHOR}"${dateAttribute(date)}/><w:b/></w:rPr></w:pPr></w:p>`,
      );
    });

    test(`places an insertion marker before an existing deletion marker ${label}`, () => {
      const document = documentWith(
        '<w:p><w:pPr><w:rPr><w:b/><w:del w:id="1" w:author="Prior" w:date="2020-01-01T00:00:00Z"/></w:rPr></w:pPr></w:p>',
      );
      const state = createRevisionIdState([document.documentElement]);
      addParagraphMarkRevisionMarker(firstElement(document, 'p'), 'w:ins', AUTHOR, date, state);
      expect(paragraphXml(document)).toBe(
        `<w:p xmlns:w="${W_NS}"><w:pPr><w:rPr><w:ins w:id="2" w:author="${AUTHOR}"${dateAttribute(date)}/>` +
        '<w:b/><w:del w:id="1" w:author="Prior" w:date="2020-01-01T00:00:00Z"/></w:rPr></w:pPr></w:p>',
      );
    });
  }
});

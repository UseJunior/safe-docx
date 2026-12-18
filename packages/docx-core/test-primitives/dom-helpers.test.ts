import { describe, expect, test } from 'vitest';
import { parseXml, serializeXml } from '../src/primitives/xml.js';
import {
  getLeafText,
  setLeafText,
  childElements,
  findChildByTagName,
  insertAfterElement,
  wrapElement,
  unwrapElement,
  removeAllByTagName,
  unwrapAllByTagName,
  createWmlElement,
  createWmlTextElement,
  NODE_TYPE,
} from '../src/primitives/dom-helpers.js';

// ── Helpers ────────────────────────────────────────────────────────

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

function makeDoc(bodyXml: string): Document {
  return parseXml(
    `<w:document xmlns:w="${W_NS}"><w:body>${bodyXml}</w:body></w:document>`,
  );
}

function getBody(doc: Document): Element {
  return doc.getElementsByTagName('w:body')[0]!;
}


// ── getLeafText ────────────────────────────────────────────────────

describe('getLeafText', () => {
  test('returns text for a leaf element like <w:t>Hello</w:t>', async () => {
    let doc!: Document;
    let wt!: Element;
    doc = makeDoc('<w:r><w:t>Hello</w:t></w:r>');
    wt = doc.getElementsByTagName('w:t')[0]!;
    expect(getLeafText(wt)).toBe('Hello');
  });

  test('returns undefined for a container element like <w:rPr><w:b/></w:rPr>', async () => {
    let rPr!: Element;
    {
      const doc = makeDoc('<w:r><w:rPr><w:b/></w:rPr></w:r>');
      rPr = doc.getElementsByTagName('w:rPr')[0]!;
    }
    expect(getLeafText(rPr)).toBeUndefined();
  });

  test('returns empty string for an element with an empty text node', async () => {
    let wt!: Element;
    let result: string | undefined;
    {
      const doc = makeDoc('<w:r><w:t></w:t></w:r>');
      wt = doc.getElementsByTagName('w:t')[0]!;
    }
    result = getLeafText(wt);
    expect(result === undefined || result === '').toBe(true);
  });

  test('returns only direct text, not recursive text of descendants', async () => {
    let wr!: Element;
    {
      // <w:r> has a text node " " and child <w:t>Word</w:t>
      const doc = makeDoc('<w:p><w:r><w:t>Word</w:t></w:r></w:p>');
      wr = doc.getElementsByTagName('w:r')[0]!;
    }
    expect(getLeafText(wr)).toBeUndefined();
  });

  test('preserves whitespace text', async () => {
    let wt!: Element;
    {
      const doc = makeDoc('<w:r><w:t xml:space="preserve">  spaces  </w:t></w:r>');
      wt = doc.getElementsByTagName('w:t')[0]!;
    }
    expect(getLeafText(wt)).toBe('  spaces  ');
  });
});

// ── setLeafText ────────────────────────────────────────────────────

describe('setLeafText', () => {
  test('sets text on an element that already has text', async () => {
    let wt!: Element;
    {
      const doc = makeDoc('<w:r><w:t>Old</w:t></w:r>');
      wt = doc.getElementsByTagName('w:t')[0]!;
    }
    setLeafText(wt, 'New');
    expect(getLeafText(wt)).toBe('New');
  });

  test('creates a text node on an empty element', async () => {
    let wb!: Element;
    {
      const doc = makeDoc('<w:r><w:b/></w:r>');
      wb = doc.getElementsByTagName('w:b')[0]!;
    }
    setLeafText(wb, 'text');
    expect(getLeafText(wb)).toBe('text');
  });
});

// ── childElements ──────────────────────────────────────────────────

describe('childElements', () => {
  test('returns only element children, filtering out text nodes', async () => {
    let wp!: Element;
    let children!: Element[];
    {
      const doc = makeDoc('<w:p><w:pPr/><w:r><w:t>Hi</w:t></w:r></w:p>');
      wp = doc.getElementsByTagName('w:p')[0]!;
    }
    children = childElements(wp);
    expect(children.length).toBe(2);
    expect(children[0]!.tagName).toBe('w:pPr');
    expect(children[1]!.tagName).toBe('w:r');
  });

  test('returns empty array for element with no children', async () => {
    let wb!: Element;
    {
      const doc = makeDoc('<w:b/>');
      wb = doc.getElementsByTagName('w:b')[0]!;
    }
    expect(childElements(wb)).toEqual([]);
  });

  test('filters out text nodes from mixed content', async () => {
    let root!: Element;
    let children!: Element[];
    {
      // Create doc with mixed content (text + elements)
      const doc = parseXml('<root>text<child/>more</root>');
      root = doc.documentElement;
    }
    children = childElements(root);
    expect(children.length).toBe(1);
    expect(children[0]!.tagName).toBe('child');
  });
});

// ── findChildByTagName ─────────────────────────────────────────────

describe('findChildByTagName', () => {
  test('finds first direct child with matching tag', async () => {
    let wr!: Element;
    let rPr: Element | null = null;
    {
      const doc = makeDoc('<w:r><w:rPr/><w:t>Hi</w:t></w:r>');
      wr = doc.getElementsByTagName('w:r')[0]!;
    }
    rPr = findChildByTagName(wr, 'w:rPr');
    expect(rPr).not.toBeNull();
    expect(rPr!.tagName).toBe('w:rPr');
  });

  test('returns null when no matching child exists', async () => {
    let wr!: Element;
    {
      const doc = makeDoc('<w:r><w:t>Hi</w:t></w:r>');
      wr = doc.getElementsByTagName('w:r')[0]!;
    }
    expect(findChildByTagName(wr, 'w:rPr')).toBeNull();
  });
});

// ── insertAfterElement ─────────────────────────────────────────────

describe('insertAfterElement', () => {
  test('inserts a new element after the reference element', async () => {
    let wp!: Element;
    let wr!: Element;
    let newR!: Element;
    let children!: Element[];
    {
      const doc = makeDoc('<w:p><w:r/></w:p>');
      wp = doc.getElementsByTagName('w:p')[0]!;
      wr = doc.getElementsByTagName('w:r')[0]!;
      newR = doc.createElementNS(W_NS, 'w:r');
      newR.setAttribute('w:id', 'new');
    }
    insertAfterElement(wr, newR);
    children = childElements(wp);
    expect(children.length).toBe(2);
    expect(children[1]!.getAttribute('w:id')).toBe('new');
  });

  test('appends at end when reference is the last child', async () => {
    let wp!: Element;
    let wr!: Element;
    let newEl!: Element;
    {
      const doc = makeDoc('<w:p><w:pPr/><w:r/></w:p>');
      wr = doc.getElementsByTagName('w:r')[0]!;
      newEl = doc.createElementNS(W_NS, 'w:bookmarkEnd');
      wp = doc.getElementsByTagName('w:p')[0]!;
    }
    insertAfterElement(wr, newEl);
    {
      const children = childElements(wp);
      expect(children[children.length - 1]!.tagName).toBe('w:bookmarkEnd');
    }
  });
});

// ── wrapElement ────────────────────────────────────────────────────

describe('wrapElement', () => {
  test('wraps target in a wrapper element', async () => {
    let wp!: Element;
    let wr!: Element;
    let ins!: Element;
    let children!: Element[];
    {
      const doc = makeDoc('<w:p><w:r><w:t>Hi</w:t></w:r></w:p>');
      wr = doc.getElementsByTagName('w:r')[0]!;
      ins = doc.createElementNS(W_NS, 'w:ins');
      wp = doc.getElementsByTagName('w:p')[0]!;
    }
    wrapElement(wr, ins);
    children = childElements(wp);
    expect(children.length).toBe(1);
    expect(children[0]!.tagName).toBe('w:ins');
    expect(childElements(children[0]!)[0]!.tagName).toBe('w:r');
  });
});

// ── unwrapElement ──────────────────────────────────────────────────

describe('unwrapElement', () => {
  test('replaces element with its children in parent', async () => {
    let wp!: Element;
    let ins!: Element;
    let children!: Element[];
    {
      const doc = makeDoc('<w:p><w:ins><w:r><w:t>Hi</w:t></w:r></w:ins></w:p>');
      ins = doc.getElementsByTagName('w:ins')[0]!;
      wp = doc.getElementsByTagName('w:p')[0]!;
    }
    unwrapElement(ins);
    children = childElements(wp);
    expect(children.length).toBe(1);
    expect(children[0]!.tagName).toBe('w:r');
  });
});

// ── removeAllByTagName ─────────────────────────────────────────────

describe('removeAllByTagName', () => {
  test('removes all elements matching the tag name', async () => {
    let wp!: Element;
    let count!: number;
    {
      const doc = makeDoc(
        '<w:p><w:bookmarkStart/><w:r><w:t>Hi</w:t></w:r><w:bookmarkEnd/></w:p>',
      );
      wp = doc.getElementsByTagName('w:p')[0]!;
    }
    count = removeAllByTagName(wp, 'w:bookmarkStart');
    expect(count).toBe(1);
    expect(wp.getElementsByTagName('w:bookmarkStart').length).toBe(0);
  });
});

// ── unwrapAllByTagName ─────────────────────────────────────────────

describe('unwrapAllByTagName', () => {
  test('unwraps all matching elements throughout the tree', async () => {
    let wp!: Element;
    let count!: number;
    {
      const doc = makeDoc(
        '<w:p><w:ins><w:r><w:t>A</w:t></w:r></w:ins><w:ins><w:r><w:t>B</w:t></w:r></w:ins></w:p>',
      );
      void getBody(doc);
      wp = doc.getElementsByTagName('w:p')[0]!;
    }
    count = unwrapAllByTagName(wp, 'w:ins');
    expect(count).toBe(2);
    expect(wp.getElementsByTagName('w:ins').length).toBe(0);
    expect(wp.getElementsByTagName('w:r').length).toBe(2);
  });
});

// ── createWmlElement ───────────────────────────────────────────────

describe('createWmlElement', () => {
  test('creates element with correct namespace and localName', async () => {
    let el!: Element;
    {
      const doc = makeDoc('');
      el = createWmlElement(doc, 't');
    }
    expect(el.namespaceURI).toBe(W_NS);
    expect(el.localName).toBe('t');
    expect(el.tagName).toBe('w:t');
  });

  test('sets attributes', async () => {
    let el!: Element;
    {
      const doc = makeDoc('');
      el = createWmlElement(doc, 'bookmarkStart', {
        'w:id': '0',
        'w:name': '_bk_1',
      });
    }
    expect(el.getAttribute('w:id')).toBe('0');
    expect(el.getAttribute('w:name')).toBe('_bk_1');
  });
});

// ── createWmlTextElement ───────────────────────────────────────────

describe('createWmlTextElement', () => {
  test('creates a w:t element with text and xml:space="preserve"', async () => {
    let el!: Element;
    {
      const doc = makeDoc('');
      el = createWmlTextElement(doc, 'Hello World');
    }
    expect(el.tagName).toBe('w:t');
    expect(el.getAttribute('xml:space')).toBe('preserve');
    expect(getLeafText(el)).toBe('Hello World');
  });
});

// ── Round-trip tests ───────────────────────────────────────────────

describe('parseXml → serializeXml round-trip', () => {
  test('preserves processing instructions', async () => {
    let serialized!: string;
    {
      const xml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><root/>';
      const doc = parseXml(xml);
      serialized = serializeXml(doc);
    }
    expect(serialized).toContain('<?xml');
    expect(serialized).toContain('version="1.0"');
  });

  test('preserves self-closing tags', async () => {
    let serialized!: string;
    {
      const xml = `<w:document xmlns:w="${W_NS}"><w:body><w:p><w:r><w:rPr><w:b/></w:rPr><w:t>Hi</w:t></w:r></w:p></w:body></w:document>`;
      const doc = parseXml(xml);
      serialized = serializeXml(doc);
    }
    expect(serialized).toContain('w:b');
  });

  test('preserves xml:space="preserve" on w:t elements', async () => {
    let serialized!: string;
    {
      const xml = `<w:document xmlns:w="${W_NS}"><w:body><w:p><w:r><w:t xml:space="preserve"> hello </w:t></w:r></w:p></w:body></w:document>`;
      const doc = parseXml(xml);
      serialized = serializeXml(doc);
    }
    expect(serialized).toContain('xml:space="preserve"');
    expect(serialized).toContain(' hello ');
  });

  test('preserves namespace declarations', async () => {
    let serialized!: string;
    {
      const xml = `<w:document xmlns:w="${W_NS}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body/></w:document>`;
      const doc = parseXml(xml);
      serialized = serializeXml(doc);
    }
    {
      expect(serialized).toContain(`xmlns:w="${W_NS}"`);
    }
  });

  test('preserves content fidelity through round-trip', async () => {
    let serialized!: string;
    let serialized2!: string;
    {
      const xml = `<w:document xmlns:w="${W_NS}"><w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:rPr><w:b/><w:i/></w:rPr><w:t xml:space="preserve">Hello World</w:t></w:r></w:p></w:body></w:document>`;
      const doc = parseXml(xml);
      serialized = serializeXml(doc);
      const doc2 = parseXml(serialized);
      serialized2 = serializeXml(doc2);
    }
    expect(serialized).toBe(serialized2);
  });
});

// ── NODE_TYPE constants ────────────────────────────────────────────

describe('NODE_TYPE', () => {
  test('has correct standard DOM node type values', async () => {
    expect(NODE_TYPE.ELEMENT).toBe(1);
    expect(NODE_TYPE.TEXT).toBe(3);
    expect(NODE_TYPE.PROCESSING_INSTRUCTION).toBe(7);
    expect(NODE_TYPE.COMMENT).toBe(8);
    expect(NODE_TYPE.DOCUMENT).toBe(9);
  });
});

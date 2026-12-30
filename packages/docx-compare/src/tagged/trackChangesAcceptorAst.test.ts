import { describe, expect, test } from 'vitest';
import {
  acceptAllChanges,
  rejectAllChanges,
  extractTextContent,
  extractTextWithParagraphs,
  normalizeText,
  compareTexts,
  followingBlockKind,
} from './trackChangesAcceptorAst.js';
import { parseDocumentXml } from './xmlToWmlElement.js';
import { findAllByTagName, parseXml, serializeXml } from '@usejunior/docx-core';
import {
  acceptChanges as acceptChangesPrimitive,
  rejectChanges as rejectChangesPrimitive,
} from '@usejunior/docx-core/testing';

describe('trackChangesAcceptorAst', () => {
  test('followingBlockKind steps over range marks and never reads all of the siblings', () => {
    const kinds = (after: string) => {
      const body = parseXml('<w:body xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
        `<w:p/><w:bookmarkEnd w:id="1"/><w:ins><w:bookmarkStart w:id="2"/></w:ins>${after}</w:body>`).documentElement!;
      const first = body.firstChild as Element;
      Object.defineProperty(body, 'childNodes', { get: () => { throw new Error('read all siblings'); } });
      return followingBlockKind(first);
    };
    expect(['<w:p/>', '<w:tbl/>', '<w:sdt/>', '<w:customXml/>', '<w:sectPr/>', ''].map(kinds))
      .toEqual(['paragraph', 'table', 'contentControl', 'other', 'end', 'end']);
  });

  describe('acceptAllChanges', () => {
    test('should remove w:del elements entirely', async () => {
      let input: string;
      let result: string;

      {
        input = `<?xml version="1.0"?>
        <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
          <w:body>
            <w:p>
              <w:r>
                <w:t>Hello </w:t>
              </w:r>
              <w:del w:id="1" w:author="Test">
                <w:r>
                  <w:delText>old </w:delText>
                </w:r>
              </w:del>
              <w:r>
                <w:t>World</w:t>
              </w:r>
            </w:p>
          </w:body>
        </w:document>`;
      }

      result = acceptAllChanges(input);

      expect(result).not.toContain('w:del');

      expect(result).not.toContain('old');

      expect(result).toContain('Hello');
      expect(result).toContain('World');
    });

    test('should unwrap w:ins elements but keep content', async () => {
      let input: string;
      let result: string;

      {
        input = `<?xml version="1.0"?>
        <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
          <w:body>
            <w:p>
              <w:r>
                <w:t>Hello </w:t>
              </w:r>
              <w:ins w:id="1" w:author="Test">
                <w:r>
                  <w:t>new </w:t>
                </w:r>
              </w:ins>
              <w:r>
                <w:t>World</w:t>
              </w:r>
            </w:p>
          </w:body>
        </w:document>`;
      }

      result = acceptAllChanges(input);

      expect(result).not.toContain('w:ins');

      expect(result).toContain('new');
      expect(result).toContain('Hello');
      expect(result).toContain('World');
    });

    test('should handle nested w:ins and w:del', async () => {
      let input: string;
      let result: string;

      {
        input = `<?xml version="1.0"?>
        <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
          <w:body>
            <w:p>
              <w:ins w:id="1">
                <w:r>
                  <w:t>inserted </w:t>
                </w:r>
                <w:del w:id="2">
                  <w:r>
                    <w:delText>nested-deleted</w:delText>
                  </w:r>
                </w:del>
              </w:ins>
            </w:p>
          </w:body>
        </w:document>`;
      }

      result = acceptAllChanges(input);

      expect(result).not.toContain('w:ins');
      expect(result).not.toContain('w:del');

      expect(result).toContain('inserted');
      expect(result).not.toContain('nested-deleted');
    });

    test('should remove rPrChange elements', async () => {
      let input: string;
      let result: string;

      {
        input = `<?xml version="1.0"?>
        <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
          <w:body>
            <w:p>
              <w:r>
                <w:rPr>
                  <w:b/>
                  <w:rPrChange w:id="1" w:author="Test">
                    <w:rPr/>
                  </w:rPrChange>
                </w:rPr>
                <w:t>Bold text</w:t>
              </w:r>
            </w:p>
          </w:body>
        </w:document>`;
      }

      result = acceptAllChanges(input);

      expect(result).not.toContain('w:rPrChange');

      expect(result).toContain('w:b');
      expect(result).toContain('Bold text');
    });

    test('should remove move range markers', async () => {
      let input: string;
      let result: string;

      {
        input = `<?xml version="1.0"?>
        <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
          <w:body>
            <w:p>
              <w:moveFromRangeStart w:id="1" w:name="move1"/>
              <w:moveFrom w:id="1">
                <w:r><w:t>moved</w:t></w:r>
              </w:moveFrom>
              <w:moveFromRangeEnd w:id="1"/>
            </w:p>
            <w:p>
              <w:moveToRangeStart w:id="2" w:name="move1"/>
              <w:moveTo w:id="2">
                <w:r><w:t>moved</w:t></w:r>
              </w:moveTo>
              <w:moveToRangeEnd w:id="2"/>
            </w:p>
          </w:body>
        </w:document>`;
      }

      result = acceptAllChanges(input);

      expect(result).not.toContain('w:moveFrom');
      expect(result).not.toContain('w:moveTo');
      expect(result).not.toContain('w:moveFromRangeStart');
      expect(result).not.toContain('w:moveFromRangeEnd');
      expect(result).not.toContain('w:moveToRangeStart');
      expect(result).not.toContain('w:moveToRangeEnd');

      expect(result).toContain('moved');
    });
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  test(
      'Scenario: live and final section properties are preserved',
      () => {
        const input = `<?xml version="1.0"?>
          <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
            <w:body>
              <w:p><w:pPr><w:sectPr><w:pgMar w:top="900"/>
                <w:sectPrChange w:id="1"><w:sectPr><w:pgMar w:top="800"/></w:sectPr></w:sectPrChange>
              </w:sectPr></w:pPr><w:r><w:t>Invented live section</w:t></w:r></w:p>
              <w:sectPr><w:pgSz w:w="12240" w:h="15840"/></w:sectPr>
            </w:body>
          </w:document>`;

        const result = acceptAllChanges(input);
        const root = parseDocumentXml(result);
        const sections = findAllByTagName(root, 'w:sectPr');

        expect(sections).toHaveLength(2);
        expect(result).toContain('w:pgMar w:top="900"');
        expect(result).toContain('w:pgSz w:w="12240" w:h="15840"');
        expect(result).not.toContain('w:sectPrChange');
        expect(result).not.toContain('w:pgMar w:top="800"');
      },
    );

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.32
  test(
      'Scenario: an added default section break survives accept-all',
      () => {
        const input = `<?xml version="1.0"?>
          <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
            <w:body>
              <w:p><w:pPr><w:sectPr><w:sectPrChange w:id="1"><w:sectPr/></w:sectPrChange></w:sectPr></w:pPr>
                <w:r><w:t>Invented added break</w:t></w:r></w:p>
              <w:sectPr/>
            </w:body>
          </w:document>`;

        const result = acceptAllChanges(input);
        const root = parseDocumentXml(result);
        const paragraphSections = findAllByTagName(root, 'w:sectPr')
          .filter((section) => (section.parentNode as Element | null)?.tagName === 'w:pPr');

        expect(paragraphSections).toHaveLength(1);
        expect(findAllByTagName(root, 'w:sectPr')).toHaveLength(2);
        expect(result).not.toContain('w:sectPrChange');
      },
    );

  describe('rejectAllChanges', () => {
    test('should remove w:ins elements entirely', async () => {
      let input: string;
      let result: string;

      {
        input = `<?xml version="1.0"?>
        <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
          <w:body>
            <w:p>
              <w:r>
                <w:t>Hello </w:t>
              </w:r>
              <w:ins w:id="1" w:author="Test">
                <w:r>
                  <w:t>new </w:t>
                </w:r>
              </w:ins>
              <w:r>
                <w:t>World</w:t>
              </w:r>
            </w:p>
          </w:body>
        </w:document>`;
      }

      result = rejectAllChanges(input);

      expect(result).not.toContain('w:ins');
      expect(result).not.toContain('new');

      expect(result).toContain('Hello');
      expect(result).toContain('World');
    });

    test('should unwrap w:del elements and convert w:delText to w:t', async () => {
      let input: string;
      let result: string;

      {
        input = `<?xml version="1.0"?>
        <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
          <w:body>
            <w:p>
              <w:r>
                <w:t>Hello </w:t>
              </w:r>
              <w:del w:id="1" w:author="Test">
                <w:r>
                  <w:delText>old </w:delText>
                </w:r>
              </w:del>
              <w:r>
                <w:t>World</w:t>
              </w:r>
            </w:p>
          </w:body>
        </w:document>`;
      }

      result = rejectAllChanges(input);

      expect(result).not.toContain('w:del');
      expect(result).not.toContain('w:delText');

      expect(result).toContain('<w:t>old </w:t>');
      expect(result).toContain('Hello');
      expect(result).toContain('World');
    });

    test('should handle nested structures correctly', async () => {
      let input: string;
      let result: string;

      {
        input = `<?xml version="1.0"?>
        <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
          <w:body>
            <w:p>
              <w:del w:id="1">
                <w:r>
                  <w:delText>deleted </w:delText>
                </w:r>
                <w:ins w:id="2">
                  <w:r>
                    <w:t>nested-inserted</w:t>
                  </w:r>
                </w:ins>
              </w:del>
            </w:p>
          </w:body>
        </w:document>`;
      }

      result = rejectAllChanges(input);

      expect(result).not.toContain('w:del');
      expect(result).not.toContain('w:ins');

      expect(result).toContain('deleted');
      // nested-inserted is removed because it's inside ins which is removed
      // before del is unwrapped
      expect(result).not.toContain('nested-inserted');
    });

    test('should handle move operations', async () => {
      let input: string;
      let result: string;

      {
        input = `<?xml version="1.0"?>
        <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
          <w:body>
            <w:p>
              <w:moveFrom w:id="1">
                <w:r><w:t>moved content</w:t></w:r>
              </w:moveFrom>
            </w:p>
            <w:p>
              <w:moveTo w:id="2">
                <w:r><w:t>moved content</w:t></w:r>
              </w:moveTo>
            </w:p>
          </w:body>
        </w:document>`;
      }

      result = rejectAllChanges(input);

      expect(result).not.toContain('w:moveFrom');
      expect(result).not.toContain('w:moveTo');

      {
        // Content from moveFrom should remain (original position)
        // Count occurrences - should only appear once (from moveFrom, not moveTo)
        const matches = result.match(/moved content/g);
        expect(matches).toHaveLength(1);
      }
    });

    test('preserves bookmarkStart when inserted paragraph is removed but bookmarkEnd is retained', async () => {
      let input: string;
      let result: string;
      let startIds: string[];
      let endIds: string[];
      let startNames: string[];

      {
        input = `<?xml version="1.0"?>
        <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
          <w:body>
            <w:p>
              <w:pPr>
                <w:rPr><w:ins w:id="1"/></w:rPr>
              </w:pPr>
              <w:bookmarkStart w:id="700" w:name="_RefKeepStart"/>
              <w:ins w:id="2"><w:r><w:t>Inserted paragraph content</w:t></w:r></w:ins>
            </w:p>
            <w:p>
              <w:r><w:t>Retained paragraph</w:t></w:r>
              <w:bookmarkEnd w:id="700"/>
            </w:p>
          </w:body>
        </w:document>`;
      }

      {
        result = rejectAllChanges(input);
        const root = parseDocumentXml(result);
        const starts = findAllByTagName(root, 'w:bookmarkStart');
        const ends = findAllByTagName(root, 'w:bookmarkEnd');
        startIds = starts.map((n) => n.getAttribute('w:id')).filter((id): id is string => Boolean(id));
        endIds = ends.map((n) => n.getAttribute('w:id')).filter((id): id is string => Boolean(id));
        startNames = starts
          .map((n) => n.getAttribute('w:name'))
          .filter((name): name is string => Boolean(name));
      }

      expect(result).not.toContain('Inserted paragraph content');

      expect(startIds).toContain('700');

      expect(endIds).toContain('700');

      expect(startNames).toContain('_RefKeepStart');
    });

    test('preserves bookmarkEnd when inserted paragraph is removed but bookmarkStart is retained', async () => {
      let input: string;
      let result: string;
      let startIds: string[];
      let endIds: string[];
      let startNames: string[];

      {
        input = `<?xml version="1.0"?>
        <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
          <w:body>
            <w:p>
              <w:bookmarkStart w:id="701" w:name="_RefKeepEnd"/>
              <w:r><w:t>Retained paragraph</w:t></w:r>
            </w:p>
            <w:p>
              <w:pPr>
                <w:rPr><w:ins w:id="3"/></w:rPr>
              </w:pPr>
              <w:ins w:id="4"><w:r><w:t>Inserted paragraph content</w:t></w:r></w:ins>
              <w:bookmarkEnd w:id="701"/>
            </w:p>
          </w:body>
        </w:document>`;
      }

      {
        result = rejectAllChanges(input);
        const root = parseDocumentXml(result);
        const starts = findAllByTagName(root, 'w:bookmarkStart');
        const ends = findAllByTagName(root, 'w:bookmarkEnd');
        startIds = starts.map((n) => n.getAttribute('w:id')).filter((id): id is string => Boolean(id));
        endIds = ends.map((n) => n.getAttribute('w:id')).filter((id): id is string => Boolean(id));
        startNames = starts
          .map((n) => n.getAttribute('w:name'))
          .filter((name): name is string => Boolean(name));
      }

      expect(result).not.toContain('Inserted paragraph content');

      expect(startIds).toContain('701');

      expect(endIds).toContain('701');

      expect(startNames).toContain('_RefKeepEnd');
    });

    test('does not preserve bookmarks that are fully contained within removed inserted paragraphs', async () => {
      let input: string;
      let result: string;
      let startIds: string[];
      let endIds: string[];
      let startNames: string[];

      {
        input = `<?xml version="1.0"?>
        <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
          <w:body>
            <w:p>
              <w:r><w:t>Retained paragraph</w:t></w:r>
            </w:p>
            <w:p>
              <w:pPr>
                <w:rPr><w:ins w:id="5"/></w:rPr>
              </w:pPr>
              <w:bookmarkStart w:id="702" w:name="_RefInsertedOnly"/>
              <w:ins w:id="6"><w:r><w:t>Inserted-only content</w:t></w:r></w:ins>
              <w:bookmarkEnd w:id="702"/>
            </w:p>
          </w:body>
        </w:document>`;
      }

      {
        result = rejectAllChanges(input);
        const root = parseDocumentXml(result);
        const starts = findAllByTagName(root, 'w:bookmarkStart');
        const ends = findAllByTagName(root, 'w:bookmarkEnd');
        startIds = starts.map((n) => n.getAttribute('w:id')).filter((id): id is string => Boolean(id));
        endIds = ends.map((n) => n.getAttribute('w:id')).filter((id): id is string => Boolean(id));
        startNames = starts
          .map((n) => n.getAttribute('w:name'))
          .filter((name): name is string => Boolean(name));
      }

      expect(result).not.toContain('Inserted-only content');

      expect(startIds).not.toContain('702');
      expect(endIds).not.toContain('702');
      expect(startNames).not.toContain('_RefInsertedOnly');
    });

    test('preserves fully-contained removed bookmarks when surviving field codes still reference them', async () => {
      let input: string;
      let result: string;
      let startIds: string[];
      let endIds: string[];
      let startNames: string[];

      {
        input = `<?xml version="1.0"?>
        <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
          <w:body>
            <w:p>
              <w:r><w:t>Retained paragraph with field: </w:t></w:r>
              <w:r><w:instrText xml:space="preserve"> REF _RefKeepReferenced \\h </w:instrText></w:r>
            </w:p>
            <w:p>
              <w:pPr>
                <w:rPr><w:ins w:id="7"/></w:rPr>
              </w:pPr>
              <w:bookmarkStart w:id="703" w:name="_RefKeepReferenced"/>
              <w:ins w:id="8"><w:r><w:t>Inserted-only content</w:t></w:r></w:ins>
              <w:bookmarkEnd w:id="703"/>
            </w:p>
          </w:body>
        </w:document>`;
      }

      {
        result = rejectAllChanges(input);
        const root = parseDocumentXml(result);
        const starts = findAllByTagName(root, 'w:bookmarkStart');
        const ends = findAllByTagName(root, 'w:bookmarkEnd');
        startIds = starts.map((n) => n.getAttribute('w:id')).filter((id): id is string => Boolean(id));
        endIds = ends.map((n) => n.getAttribute('w:id')).filter((id): id is string => Boolean(id));
        startNames = starts
          .map((n) => n.getAttribute('w:name'))
          .filter((name): name is string => Boolean(name));
      }

      expect(result).not.toContain('Inserted-only content');

      expect(startIds).toContain('703');
      expect(endIds).toContain('703');
      expect(startNames).toContain('_RefKeepReferenced');
    });

    test('does not duplicate bookmark boundaries when removed paragraphs already have surviving counterparts', async () => {
      let input: string;
      let result: string;
      let starts: Element[];
      let ends: Element[];

      {
        input = `<?xml version="1.0"?>
        <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
          <w:body>
            <w:p>
              <w:bookmarkStart w:id="800" w:name="_RefDup"/>
              <w:r><w:t>Retained bookmark owner</w:t></w:r>
              <w:bookmarkEnd w:id="800"/>
              <w:r><w:instrText xml:space="preserve"> REF _RefDup \\h </w:instrText></w:r>
            </w:p>
            <w:p>
              <w:pPr>
                <w:rPr><w:ins w:id="9"/></w:rPr>
              </w:pPr>
              <w:bookmarkStart w:id="800" w:name="_RefDup"/>
              <w:ins w:id="10"><w:r><w:t>Inserted duplicate bookmark owner</w:t></w:r></w:ins>
              <w:bookmarkEnd w:id="800"/>
            </w:p>
          </w:body>
        </w:document>`;
      }

      {
        result = rejectAllChanges(input);
        const root = parseDocumentXml(result);
        starts = findAllByTagName(root, 'w:bookmarkStart')
          .filter((n) => n.getAttribute('w:id') === '800');
        ends = findAllByTagName(root, 'w:bookmarkEnd')
          .filter((n) => n.getAttribute('w:id') === '800');
      }

      expect(result).not.toContain('Inserted duplicate bookmark owner');

      expect(starts).toHaveLength(1);
      expect(ends).toHaveLength(1);
    });
  });

  describe('extractTextContent', () => {
    test('should extract text from w:t elements', async () => {
      let input: string;
      let result: string;

      {
        input = `<?xml version="1.0"?>
        <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
          <w:body>
            <w:p>
              <w:r><w:t>Hello </w:t></w:r>
              <w:r><w:t>World</w:t></w:r>
            </w:p>
          </w:body>
        </w:document>`;
      }

      result = extractTextContent(input);

      expect(result).toBe('Hello World');
    });

    test('should include w:delText content', async () => {
      let input: string;
      let result: string;

      {
        input = `<?xml version="1.0"?>
        <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
          <w:body>
            <w:p>
              <w:r><w:t>Hello </w:t></w:r>
              <w:del><w:r><w:delText>deleted </w:delText></w:r></w:del>
              <w:r><w:t>World</w:t></w:r>
            </w:p>
          </w:body>
        </w:document>`;
      }

      result = extractTextContent(input);

      expect(result).toContain('Hello');
      expect(result).toContain('World');
      expect(result).toContain('deleted');
    });
  });

  describe('extractTextWithParagraphs', () => {
    test('should separate paragraphs with newlines', async () => {
      let input: string;
      let result: string;

      {
        input = `<?xml version="1.0"?>
        <w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
          <w:body>
            <w:p><w:r><w:t>First paragraph</w:t></w:r></w:p>
            <w:p><w:r><w:t>Second paragraph</w:t></w:r></w:p>
          </w:body>
        </w:document>`;
      }

      result = extractTextWithParagraphs(input);

      expect(result).toBe('First paragraph\nSecond paragraph');
    });
  });

  describe('normalizeText', () => {
    test('should normalize CRLF to LF', async () => {
      expect(normalizeText('a\r\nb')).toBe('a\nb');
    });

    test('should normalize CR to LF', async () => {
      expect(normalizeText('a\rb')).toBe('a\nb');
    });

    test('should convert tabs to spaces', async () => {
      expect(normalizeText('a\tb')).toBe('a b');
    });

    test('should collapse multiple spaces', async () => {
      expect(normalizeText('a   b')).toBe('a b');
    });

    test('should strip trailing spaces from lines', async () => {
      expect(normalizeText('a  \nb')).toBe('a\nb');
    });

    test('should strip leading spaces from lines', async () => {
      expect(normalizeText('a\n  b')).toBe('a\nb');
    });

    test('should collapse multiple newlines', async () => {
      expect(normalizeText('a\n\n\nb')).toBe('a\nb');
    });

    test('should trim leading and trailing whitespace', async () => {
      expect(normalizeText('  hello  ')).toBe('hello');
    });
  });

  describe('compareTexts', () => {
    test('should report identical texts', async () => {
      let result: ReturnType<typeof compareTexts>;


      result = compareTexts('hello', 'hello');

      expect(result.identical).toBe(true);
      expect(result.normalizedIdentical).toBe(true);
      expect(result.differences).toHaveLength(0);
    });

    test('should report different texts', async () => {
      let result: ReturnType<typeof compareTexts>;


      result = compareTexts('hello', 'world');

      expect(result.identical).toBe(false);
      expect(result.differences.length).toBeGreaterThan(0);
    });

    test('should handle whitespace differences', async () => {
      let result: ReturnType<typeof compareTexts>;


      result = compareTexts('hello  world', 'hello world');

      expect(result.identical).toBe(false);
      expect(result.normalizedIdentical).toBe(true);
    });

    test('should report lengths', async () => {
      let result: ReturnType<typeof compareTexts>;


      result = compareTexts('abc', 'abcd');

      expect(result.expectedLength).toBe(3);
      expect(result.actualLength).toBe(4);
    });
  });
});

describe('table property change projections', () => {
  const document = (tableProperties: string): string =>
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>` +
    `<w:tbl><w:tr><w:trPr>${tableProperties}</w:trPr><w:tc><w:tcPr>` +
    `<w:tcW w:w="2400" w:type="dxa"/><w:tcPrChange w:id="8" w:author="T"><w:tcPr>` +
    `<w:tcW w:w="1200" w:type="dxa"/></w:tcPr></w:tcPrChange></w:tcPr>` +
    `<w:p><w:r><w:t>x</w:t></w:r></w:p></w:tc></w:tr></w:tbl>` +
    `<w:sectPr/></w:body></w:document>`;

  const tracked = document(
    `<w:tblHeader/><w:trPrChange w:id="7" w:author="T"><w:trPr><w:cantSplit/></w:trPr></w:trPrChange>`,
  );

  test('accept keeps revised row/cell properties and strips their snapshots', () => {
    const accepted = acceptAllChanges(tracked);
    expect(accepted).toContain('<w:tblHeader/>');
    expect(accepted).toContain('w:w="2400"');
    expect(accepted).not.toContain('w:cantSplit');
    expect(accepted).not.toContain('PrChange');
  });

  test('reject restores exact original row/cell properties and strips revised values', () => {
    const rejected = rejectAllChanges(tracked);
    expect(rejected).toContain('<w:cantSplit/>');
    expect(rejected).toContain('w:w="1200"');
    expect(rejected).not.toContain('w:tblHeader');
    expect(rejected).not.toContain('w:w="2400"');
    expect(rejected).not.toContain('PrChange');
  });

  test('property additions disappear completely on reject for rows and cells', () => {
    const added =
      `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>` +
      `<w:tbl><w:tr><w:trPr><w:tblHeader/><w:trPrChange w:id="1" w:author="T"><w:trPr/></w:trPrChange></w:trPr>` +
      `<w:tc><w:tcPr><w:gridSpan w:val="2"/><w:tcPrChange w:id="2" w:author="T"><w:tcPr/></w:tcPrChange></w:tcPr>` +
      `<w:p/></w:tc></w:tr></w:tbl><w:sectPr/></w:body></w:document>`;
    const accepted = acceptAllChanges(added);
    expect(accepted).toContain('<w:tblHeader/>');
    expect(accepted).toContain('<w:gridSpan w:val="2"/>');
    const rejected = rejectAllChanges(added);
    expect(rejected).not.toContain('<w:trPr');
    expect(rejected).not.toContain('<w:tcPr');
    expect(rejected).not.toContain('PrChange');
  });

  test('property removals leave no empty containers on accept and restore originals on reject', () => {
    const removed =
      `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>` +
      `<w:tbl><w:tr><w:trPr><w:trPrChange w:id="1" w:author="T"><w:trPr><w:cantSplit/></w:trPr></w:trPrChange></w:trPr>` +
      `<w:tc><w:tcPr><w:tcPrChange w:id="2" w:author="T"><w:tcPr><w:gridSpan w:val="2"/></w:tcPr></w:tcPrChange></w:tcPr>` +
      `<w:p/></w:tc></w:tr></w:tbl><w:sectPr/></w:body></w:document>`;
    const accepted = acceptAllChanges(removed);
    expect(accepted).not.toContain('<w:trPr');
    expect(accepted).not.toContain('<w:tcPr');
    const rejected = rejectAllChanges(removed);
    expect(rejected).toContain('<w:cantSplit/>');
    expect(rejected).toContain('<w:gridSpan w:val="2"/>');
    expect(rejected).not.toContain('PrChange');
  });
});

// ── G5 regression: Accept-All paragraph-mark handling is purely mark-based (both accept paths) ──
//
// Closes G5 — the accept-side mirror of #337's reject fix. Both accept entry points — the
// baseline-atomizer `acceptAllChanges` (string→string) and the primitive `acceptChanges`
// (Document, mutated in place) — must resolve a paragraph IFF its paragraph MARK is PPR-DEL
// (<w:pPr><w:rPr><w:del/></w:rPr>), never via a content-based heuristic. A run-level deletion
// (or moveFrom) under an UNTRACKED mark means text removed from a pre-existing paragraph, which
// Word/LibreOffice keep (empty) on accept. Resolving a PPR-DEL mark merges the paragraph into
// the following one (#431) — only the break is deleted, not the contents. The two paths must
// agree on every case.
describe('Accept-All paragraph removal is mark-based (G5, both accept paths agree)', () => {
  const wrapBody = (inner: string): string =>
    `<?xml version="1.0"?>` +
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
    `<w:body>${inner}</w:body></w:document>`;

  // Count <w:p> opens, matching self-closing empties (<w:p/>) too; never matches <w:pPr>/<w:pPrChange>.
  const countParagraphs = (xml: string): number => (xml.match(/<w:p(?:\s|\/|>)/g) ?? []).length;

  const KEEP_PARA = `<w:p><w:r><w:t>keep</w:t></w:r></w:p>`;

  // Run a body fragment through BOTH accept entry points (fresh parse for the in-place primitive).
  const acceptBoth = (inner: string): { ast: string; primitive: string } => {
    const ast = acceptAllChanges(wrapBody(inner));
    const doc = parseXml(wrapBody(inner));
    acceptChangesPrimitive(doc);
    return { ast, primitive: serializeXml(doc) };
  };

  test('PPR-DEL-marked paragraph: both paths MERGE it into the following paragraph', async () => {
    // The PPR-DEL mark deletes only the paragraph BREAK (ECMA-376 § 17.13.5.15); the
    // paragraph's untracked content is NOT deleted and must survive the merge (#431).
    let out: { ast: string; primitive: string };
    {
      out = acceptBoth(
        `<w:p><w:pPr><w:rPr><w:del w:id="1" w:author="T"/></w:rPr></w:pPr><w:r><w:t>merged</w:t></w:r></w:p>` +
          KEEP_PARA,
      );
    }
    {
      expect(countParagraphs(out.ast)).toBe(1);
      expect(countParagraphs(out.primitive)).toBe(1);
      for (const xml of [out.ast, out.primitive]) {
        expect(xml).toContain('merged');
        expect(xml).toContain('keep');
        expect(xml.indexOf('merged')).toBeLessThan(xml.indexOf('keep'));
      }
    }
  });

  test('del-only paragraph with an untracked mark: both paths KEEP an empty <w:p>', async () => {
    let out: { ast: string; primitive: string };
    {
      out = acceptBoth(
        `<w:p><w:del w:id="1" w:author="T"><w:r><w:delText>x</w:delText></w:r></w:del></w:p>` + KEEP_PARA,
      );
    }
    expect(countParagraphs(out.ast)).toBe(2);
    expect(countParagraphs(out.primitive)).toBe(2);
    expect(out.ast).not.toContain('w:del');
    expect(out.primitive).not.toContain('w:del');
  });

  test('moveFrom-only paragraph with an untracked mark: both paths KEEP an empty <w:p>', async () => {
    let out: { ast: string; primitive: string };
    {
      out = acceptBoth(
        `<w:p><w:moveFrom w:id="1" w:author="T"><w:r><w:t>moved</w:t></w:r></w:moveFrom></w:p>` + KEEP_PARA,
      );
    }
    expect(countParagraphs(out.ast)).toBe(2);
    expect(countParagraphs(out.primitive)).toBe(2);
    expect(out.ast).not.toContain('w:moveFrom');
    expect(out.primitive).not.toContain('w:moveFrom');
  });

  test('pPrChange snapshot holding a nested w:del is NOT a live mark: both paths KEEP the paragraph', async () => {
    let out: { ast: string; primitive: string };
    {
      out = acceptBoth(
        `<w:p><w:pPr><w:rPr/>` +
          `<w:pPrChange w:id="1" w:author="T"><w:pPr><w:rPr><w:del/></w:rPr></w:pPr></w:pPrChange>` +
          `</w:pPr><w:r><w:t>survives</w:t></w:r></w:p>`,
      );
    }
    expect(countParagraphs(out.ast)).toBe(1);
    expect(countParagraphs(out.primitive)).toBe(1);
    expect(out.ast).toContain('survives');
    expect(out.primitive).toContain('survives');
  });
});

// ── #431: a paragraph-mark revision merges the paragraph into the following one ──
//
// ECMA-376 Part 1 § 17.13.5.15 (del / Deleted Paragraph) and § 17.13.5.20 (ins /
// Inserted Paragraph) make the paragraph MARK the revision target; the paragraph's
// contents are not implicitly part of the revision. Accepting a deleted mark (or
// rejecting an inserted one) therefore removes only the paragraph BREAK: the
// paragraph's surviving content merges into the following paragraph. Formatting
// ownership is separately measured by paragraphMergeFormatting.test.ts. Both engine paths — the
// baseline-atomizer string functions and the in-place primitives — must agree.
describe('Paragraph-mark revisions merge into the following paragraph (#431)', () => {

  const wrapBody = (inner: string): string =>
    `<?xml version="1.0"?>` +
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
    `<w:body>${inner}</w:body></w:document>`;

  // Count <w:p> opens, matching self-closing empties (<w:p/>) too; never matches <w:pPr>/<w:pPrChange>.
  const countParagraphs = (xml: string): number => (xml.match(/<w:p(?:\s|\/|>)/g) ?? []).length;

  const stripTags = (s: string): string => {
    // Loop until stable so nested/adjacent angle brackets cannot leave a
    // freshly-formed "<...>" behind after a single replace pass.
    let out = s;
    let prev: string;
    do {
      prev = out;
      out = out.replace(/<[^>]+>/g, '');
    } while (out !== prev);
    return out;
  };
  const extractText = (xml: string): string =>
    (xml.match(/<w:t[^>]*>([^<]*)<\/w:t>/g) ?? [])
      .map((t) => stripTags(t))
      .join('');

  const acceptBoth = (inner: string): { ast: string; primitive: string } => {
    const ast = acceptAllChanges(wrapBody(inner));
    const doc = parseXml(wrapBody(inner));
    acceptChangesPrimitive(doc);
    return { ast, primitive: serializeXml(doc) };
  };

  const rejectBoth = (inner: string): { ast: string; primitive: string } => {
    const ast = rejectAllChanges(wrapBody(inner));
    const doc = parseXml(wrapBody(inner));
    rejectChangesPrimitive(doc);
    return { ast, primitive: serializeXml(doc) };
  };

  const DEL_MARK = `<w:del w:id="1" w:author="T" w:date="2024-01-01T00:00:00Z"/>`;
  const INS_MARK = `<w:ins w:id="1" w:author="T" w:date="2024-01-01T00:00:00Z"/>`;

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test('accepting a deleted paragraph mark merges the preceding content into the next paragraph', async () => {
    // The docx-platform-tests acceptDeletedParagraphMarkMergesParagraphs scenario.
    let out: { ast: string; primitive: string };
    {
      out = acceptBoth(
        `<w:p><w:pPr><w:rPr>${DEL_MARK}</w:rPr></w:pPr><w:r><w:t xml:space="preserve">First half </w:t></w:r></w:p>` +
          `<w:p><w:r><w:t>second half</w:t></w:r></w:p>`,
      );
    }
    {
      for (const xml of [out.ast, out.primitive]) {
        expect(countParagraphs(xml)).toBe(1);
        expect(extractText(xml)).toBe('First half second half');
      }
    }
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.20
  test('rejecting an inserted paragraph mark merges the preceding content into the next paragraph', async () => {
    // The docx-platform-tests rejectInsertedParagraphMarkMergesParagraphs scenario.
    let out: { ast: string; primitive: string };
    {
      out = rejectBoth(
        `<w:p><w:pPr><w:rPr>${INS_MARK}</w:rPr></w:pPr><w:r><w:t xml:space="preserve">First half </w:t></w:r></w:p>` +
          `<w:p><w:r><w:t>second half</w:t></w:r></w:p>`,
      );
    }
    {
      for (const xml of [out.ast, out.primitive]) {
        expect(countParagraphs(xml)).toBe(1);
        expect(extractText(xml)).toBe('First half second half');
      }
    }
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test('the merged paragraph keeps the following paragraph\'s formatting (#2059)', async () => {
    let out: { ast: string; primitive: string };
    {
      out = acceptBoth(
        `<w:p><w:pPr><w:rPr>${DEL_MARK}</w:rPr><w:jc w:val="center"/></w:pPr><w:r><w:t>head</w:t></w:r></w:p>` +
          `<w:p><w:pPr><w:pStyle w:val="Quote"/></w:pPr><w:r><w:t>tail</w:t></w:r></w:p>`,
      );
    }
    {
      for (const xml of [out.ast, out.primitive]) {
        expect(countParagraphs(xml)).toBe(1);
        expect(extractText(xml)).toBe('headtail');
        expect(xml).toContain('Quote');
        expect(xml).not.toContain('center');
      }
    }
  });

  // As Word does: scripts/oracle/word/evidence/issue-2059-word-16.118.1.json
  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test('text that joins across a deleted table or an unwrapped control takes the following paragraph\'s formatting (#2059)', () => {
    const del = (id: number) => `<w:del w:id="${id}" w:author="T" w:date="2024-01-01T00:00:00Z"/>`;
    const marked = (id: number, jc: string, runs: string) =>
      `<w:p><w:pPr><w:jc w:val="${jc}"/><w:rPr>${del(id)}</w:rPr></w:pPr>${runs}</w:p>`;
    const run = (value: string) => `<w:r><w:t>${value}</w:t></w:r>`;
    const last = `<w:p><w:pPr><w:jc w:val="center"/></w:pPr>${run('tail')}</w:p>`;
    const table = `<w:tbl><w:tr><w:trPr>${del(3)}</w:trPr><w:tc>` +
      marked(4, 'both', `<w:del w:id="5" w:author="T" w:date="2024-01-01T00:00:00Z"><w:r><w:delText>cell</w:delText></w:r></w:del>`) +
      '</w:tc></w:tr></w:tbl>';
    const control = '<w:customXmlDelRangeStart w:id="6" w:author="T" w:date="2024-01-01T00:00:00Z"/>' +
      `<w:sdt><w:sdtContent>${marked(7, 'left', run('inner '))}</w:sdtContent></w:sdt><w:customXmlDelRangeEnd w:id="6"/>`;
    for (const [between, expected] of [[table, 'head tail'], [control, 'head inner tail']] as const) {
      const out = acceptBoth(marked(2, 'right', run('head ')) + between + last);
      for (const xml of [out.ast, out.primitive]) {
        expect(countParagraphs(xml)).toBe(1);
        expect(extractText(xml)).toBe(expected);
        expect(xml).toContain('<w:jc w:val="center"/>');
        for (const removed of ['right', 'left', 'both']) expect(xml).not.toContain(`w:val="${removed}"`);
      }
    }
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test('consecutive mark-deleted paragraphs cascade into the first surviving paragraph', async () => {
    let out: { ast: string; primitive: string };
    {
      out = acceptBoth(
        `<w:p><w:pPr><w:rPr>${DEL_MARK}</w:rPr></w:pPr><w:r><w:t>one </w:t></w:r></w:p>` +
          `<w:p><w:pPr><w:rPr><w:del w:id="2" w:author="T" w:date="2024-01-01T00:00:00Z"/></w:rPr></w:pPr><w:r><w:t>two </w:t></w:r></w:p>` +
          `<w:p><w:r><w:t>three</w:t></w:r></w:p>`,
      );
    }
    {
      for (const xml of [out.ast, out.primitive]) {
        expect(countParagraphs(xml)).toBe(1);
        expect(extractText(xml)).toBe('one two three');
      }
    }
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test('a trailing mark-deleted paragraph with surviving content is KEPT (no break to remove, no data loss)', async () => {
    let out: { ast: string; primitive: string };
    {
      out = acceptBoth(
        `<w:p><w:r><w:t>lead</w:t></w:r></w:p>` +
          `<w:p><w:pPr><w:rPr>${DEL_MARK}</w:rPr></w:pPr><w:r><w:t>tail</w:t></w:r></w:p>`,
      );
    }
    {
      for (const xml of [out.ast, out.primitive]) {
        expect(countParagraphs(xml)).toBe(2);
        expect(extractText(xml)).toBe('leadtail');
      }
    }
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test('a trailing mark-deleted paragraph emptied by its own w:del content is removed (comparison round-trip shape)', async () => {
    // wrapParagraphAsDeleted emits all runs inside w:del + the PPR-DEL mark; once the
    // run-level deletions are accepted nothing remains to merge or keep.
    let out: { ast: string; primitive: string };
    {
      out = acceptBoth(
        `<w:p><w:r><w:t>lead</w:t></w:r></w:p>` +
          `<w:p><w:pPr><w:rPr>${DEL_MARK}</w:rPr></w:pPr>` +
          `<w:del w:id="2" w:author="T" w:date="2024-01-01T00:00:00Z"><w:r><w:delText>gone</w:delText></w:r></w:del></w:p>`,
      );
    }
    {
      for (const xml of [out.ast, out.primitive]) {
        expect(countParagraphs(xml)).toBe(1);
        expect(extractText(xml)).toBe('lead');
      }
    }
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test('a mark-deleted paragraph directly before a table is KEPT (no paragraph to merge into)', async () => {
    let out: { ast: string; primitive: string };
    {
      out = acceptBoth(
        `<w:p><w:pPr><w:rPr>${DEL_MARK}</w:rPr></w:pPr><w:r><w:t>before table</w:t></w:r></w:p>` +
          `<w:tbl><w:tr><w:tc><w:p><w:r><w:t>cell</w:t></w:r></w:p></w:tc></w:tr></w:tbl>` +
          `<w:p><w:r><w:t>after</w:t></w:r></w:p>`,
      );
    }
    {
      for (const xml of [out.ast, out.primitive]) {
        expect(extractText(xml)).toBe('before tablecellafter');
        // The content stays in its own paragraph before the table.
        expect(xml.indexOf('before table')).toBeLessThan(xml.indexOf('<w:tbl'));
      }
    }
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.20
  test('consecutive mark-inserted paragraphs cascade into the first surviving paragraph on reject', async () => {
    let out: { ast: string; primitive: string };
    {
      out = rejectBoth(
        `<w:p><w:pPr><w:rPr>${INS_MARK}</w:rPr></w:pPr><w:r><w:t>one </w:t></w:r></w:p>` +
          `<w:p><w:pPr><w:rPr><w:ins w:id="2" w:author="T" w:date="2024-01-01T00:00:00Z"/></w:rPr></w:pPr><w:r><w:t>two </w:t></w:r></w:p>` +
          `<w:p><w:r><w:t>three</w:t></w:r></w:p>`,
      );
    }
    {
      for (const xml of [out.ast, out.primitive]) {
        expect(countParagraphs(xml)).toBe(1);
        expect(extractText(xml)).toBe('one two three');
      }
    }
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.20
  test('on reject the merged paragraph keeps the following paragraph\'s formatting (#2059)', async () => {
    let out: { ast: string; primitive: string };
    {
      out = rejectBoth(
        `<w:p><w:pPr><w:rPr>${INS_MARK}</w:rPr><w:jc w:val="center"/></w:pPr><w:r><w:t>head</w:t></w:r></w:p>` +
          `<w:p><w:pPr><w:pStyle w:val="Quote"/></w:pPr><w:r><w:t>tail</w:t></w:r></w:p>`,
      );
    }
    {
      for (const xml of [out.ast, out.primitive]) {
        expect(countParagraphs(xml)).toBe(1);
        expect(extractText(xml)).toBe('headtail');
        expect(xml).toContain('Quote');
        expect(xml).not.toContain('center');
      }
    }
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.20
  test('a trailing mark-inserted paragraph with surviving content is KEPT on reject', async () => {
    let out: { ast: string; primitive: string };
    {
      out = rejectBoth(
        `<w:p><w:r><w:t>lead</w:t></w:r></w:p>` +
          `<w:p><w:pPr><w:rPr>${INS_MARK}</w:rPr></w:pPr><w:r><w:t>tail</w:t></w:r></w:p>`,
      );
    }
    {
      for (const xml of [out.ast, out.primitive]) {
        expect(countParagraphs(xml)).toBe(2);
        expect(extractText(xml)).toBe('leadtail');
      }
    }
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.20
  test('a trailing mark-inserted paragraph emptied by its own w:ins content is removed on reject', async () => {
    // wrapParagraphAsInserted emits all runs inside w:ins + the PPR-INS mark; once the
    // run-level insertions are rejected nothing remains to merge or keep.
    let out: { ast: string; primitive: string };
    {
      out = rejectBoth(
        `<w:p><w:r><w:t>lead</w:t></w:r></w:p>` +
          `<w:p><w:pPr><w:rPr>${INS_MARK}</w:rPr></w:pPr>` +
          `<w:ins w:id="2" w:author="T" w:date="2024-01-01T00:00:00Z"><w:r><w:t>gone</w:t></w:r></w:ins></w:p>`,
      );
    }
    {
      for (const xml of [out.ast, out.primitive]) {
        expect(countParagraphs(xml)).toBe(1);
        expect(extractText(xml)).toBe('lead');
      }
    }
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.20
  test('a mark-inserted paragraph directly before a table is KEPT on reject', async () => {
    let out: { ast: string; primitive: string };
    {
      out = rejectBoth(
        `<w:p><w:pPr><w:rPr>${INS_MARK}</w:rPr></w:pPr><w:r><w:t>before table</w:t></w:r></w:p>` +
          `<w:tbl><w:tr><w:tc><w:p><w:r><w:t>cell</w:t></w:r></w:p></w:tc></w:tr></w:tbl>` +
          `<w:p><w:r><w:t>after</w:t></w:r></w:p>`,
      );
    }
    {
      for (const xml of [out.ast, out.primitive]) {
        expect(extractText(xml)).toBe('before tablecellafter');
        expect(xml.indexOf('before table')).toBeLessThan(xml.indexOf('<w:tbl'));
      }
    }
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test('block-level customXml range markup between the paragraphs does not block the merge', async () => {
    // EG_RangeMarkupElements members are valid block-level siblings (wml.xsd);
    // the merge-target scan must skip them, not bail out.
    let out: { ast: string; primitive: string };
    {
      out = acceptBoth(
        `<w:p><w:pPr><w:rPr>${DEL_MARK}</w:rPr></w:pPr><w:r><w:t xml:space="preserve">First half </w:t></w:r></w:p>` +
          `<w:customXmlInsRangeEnd w:id="9"/>` +
          `<w:p><w:r><w:t>second half</w:t></w:r></w:p>`,
      );
    }
    {
      for (const xml of [out.ast, out.primitive]) {
        expect(countParagraphs(xml)).toBe(1);
        expect(extractText(xml)).toBe('First half second half');
      }
    }
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.20
  test('a direct-child bookmark boundary keeps its position relative to merged content on reject', async () => {
    // Regression: bookmark preservation must not pre-relocate direct-child
    // bookmarks of a merging paragraph — the merge carries them in document
    // order, and an early move would put the start BEFORE the surviving
    // untracked content it follows.
    let out: { ast: string; primitive: string };
    {
      out = rejectBoth(
        `<w:p><w:pPr><w:rPr>${INS_MARK}</w:rPr></w:pPr><w:r><w:t xml:space="preserve">head </w:t></w:r><w:bookmarkStart w:id="7" w:name="bm"/></w:p>` +
          `<w:p><w:bookmarkEnd w:id="7"/><w:r><w:t>tail</w:t></w:r></w:p>`,
      );
    }
    {
      for (const xml of [out.ast, out.primitive]) {
        expect(countParagraphs(xml)).toBe(1);
        expect(extractText(xml)).toBe('head tail');
        expect(xml.indexOf('head')).toBeLessThan(xml.indexOf('bookmarkStart'));
        expect(xml.indexOf('bookmarkStart')).toBeLessThan(xml.indexOf('bookmarkEnd'));
        expect(xml.indexOf('bookmarkEnd')).toBeLessThan(xml.indexOf('tail'));
      }
    }
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test('an emptied mark-deleted paragraph after a trailing table is KEPT (a table must not become the last block)', async () => {
    let out: { ast: string; primitive: string };
    {
      out = acceptBoth(
        `<w:p><w:r><w:t>lead</w:t></w:r></w:p>` +
          `<w:tbl><w:tr><w:tc><w:p><w:r><w:t>cell</w:t></w:r></w:p></w:tc></w:tr></w:tbl>` +
          `<w:p><w:pPr><w:rPr>${DEL_MARK}</w:rPr></w:pPr>` +
          `<w:del w:id="2" w:author="T" w:date="2024-01-01T00:00:00Z"><w:r><w:delText>gone</w:delText></w:r></w:del></w:p>`,
      );
    }
    {
      for (const xml of [out.ast, out.primitive]) {
        expect(extractText(xml)).toBe('leadcell');
        // lead + cell paragraph + kept empty trailing paragraph
        expect(countParagraphs(xml)).toBe(3);
        expect(xml.indexOf('</w:tbl>')).toBeLessThan(xml.lastIndexOf('<w:p'));
      }
    }
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test('an emptied mark-deleted paragraph between two tables is KEPT (adjacent tables would merge)', async () => {
    let out: { ast: string; primitive: string };
    {
      out = acceptBoth(
        `<w:tbl><w:tr><w:tc><w:p><w:r><w:t>alpha</w:t></w:r></w:p></w:tc></w:tr></w:tbl>` +
          `<w:p><w:pPr><w:rPr>${DEL_MARK}</w:rPr></w:pPr>` +
          `<w:del w:id="2" w:author="T" w:date="2024-01-01T00:00:00Z"><w:r><w:delText>gone</w:delText></w:r></w:del></w:p>` +
          `<w:tbl><w:tr><w:tc><w:p><w:r><w:t>beta</w:t></w:r></w:p></w:tc></w:tr></w:tbl>` +
          `<w:p><w:r><w:t>after</w:t></w:r></w:p>`,
      );
    }
    {
      for (const xml of [out.ast, out.primitive]) {
        expect(extractText(xml)).toBe('alphabetaafter');
        // alpha cell + separator + beta cell + after
        expect(countParagraphs(xml)).toBe(4);
      }
    }
  });

  // @conformance ECMA-376 edition 5, Part 1 § 17.13.5.15
  test('a lone emptied mark-deleted paragraph in a table cell is KEPT (a cell needs a block element)', async () => {
    let out: { ast: string; primitive: string };
    {
      out = acceptBoth(
        `<w:tbl><w:tr><w:tc>` +
          `<w:p><w:pPr><w:rPr>${DEL_MARK}</w:rPr></w:pPr>` +
          `<w:del w:id="2" w:author="T" w:date="2024-01-01T00:00:00Z"><w:r><w:delText>gone</w:delText></w:r></w:del></w:p>` +
          `</w:tc></w:tr></w:tbl>` +
          `<w:p><w:r><w:t>after</w:t></w:r></w:p>`,
      );
    }
    {
      for (const xml of [out.ast, out.primitive]) {
        expect(extractText(xml)).toBe('after');
        // the kept empty cell paragraph + the body paragraph
        expect(countParagraphs(xml)).toBe(2);
      }
    }
  });
});

describe('Reject All resolves a paragraph-mark insertion recorded in a formatting snapshot', () => {
  const body = (inner: string): string =>
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
    `<w:body>${inner}<w:sectPr/></w:body></w:document>`;
  const paragraphTexts = (xml: string): string[] =>
    findAllByTagName(parseDocumentXml(xml), 'w:p').map((p) => p.textContent ?? '');

  test('a mark whose w:rPrChange snapshot holds w:ins merges away on Reject, as LibreOffice resolves it', async () => {
    // The snapshot (CT_ParaRPrOriginal, ECMA-376 Part 1 § 17.13.5.30) records
    // the mark as an insertion. Rejecting the format change restores it, and
    // rejecting the restored insertion removes the break: no empty paragraph.
    let rejected = '';
    rejected = rejectAllChanges(body(
      '<w:p><w:r><w:t>Alpha</w:t></w:r></w:p>' +
      '<w:p><w:pPr><w:rPr><w:rPrChange w:id="9" w:author="C"><w:rPr><w:ins w:id="1" w:author="S"/></w:rPr></w:rPrChange></w:rPr></w:pPr>' +
      '<w:del w:id="10" w:author="C"><w:ins w:id="2" w:author="S"><w:r><w:delText>Added</w:delText></w:r></w:ins></w:del>' +
      '<w:ins w:id="11" w:author="C"><w:r><w:t>Added</w:t></w:r></w:ins></w:p>' +
      '<w:p><w:r><w:t>Omega</w:t></w:r></w:p>',
    ));
    expect(paragraphTexts(rejected)).toEqual(['Alpha', 'Omega']);
  });
});

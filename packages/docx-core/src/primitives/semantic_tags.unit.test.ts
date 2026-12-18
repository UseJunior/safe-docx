import { describe, expect, test } from 'vitest';
import {
  hasFormattingTags,
  stripFormattingTags,
  hasHyperlinkTags,
  stripHyperlinkTags,
  hasHighlightTags,
  stripHighlightTags,
  hasFontTags,
  stripFontTags,
  stripAllInlineTags,
} from './semantic_tags.js';


// ── Formatting tags ─────────────────────────────────────────────────

describe('hasFormattingTags / stripFormattingTags', () => {
  test('detects <b>, <i>, <u> tags', async () => {
    expect(hasFormattingTags('<b>bold</b> <i>italic</i> <u>underline</u>')).toBe(true);
  });

  test('returns false when no formatting tags', async () => {
    expect(hasFormattingTags('plain text')).toBe(false);
  });

  test('strips <b> tags', async () => {
    expect(stripFormattingTags('<b>bold</b>')).toBe('bold');
  });

  test('strips <i> tags', async () => {
    expect(stripFormattingTags('<i>italic</i>')).toBe('italic');
  });

  test('strips <u> tags', async () => {
    expect(stripFormattingTags('<u>underline</u>')).toBe('underline');
  });

  test('strips nested formatting tags', async () => {
    expect(stripFormattingTags('<b><i>bold italic</i></b>')).toBe('bold italic');
  });

  test('strips multiple formatting tags', async () => {
    expect(stripFormattingTags('<b>A</b> and <i>B</i> and <u>C</u>')).toBe('A and B and C');
  });

  test('preserves non-formatting content', async () => {
    expect(stripFormattingTags('no tags here')).toBe('no tags here');
  });

  test('handles consecutive strip calls (global regex lastIndex reset)', async () => {
    expect(stripFormattingTags('<b>first</b>')).toBe('first');
    expect(stripFormattingTags('<b>second</b>')).toBe('second');
  });
});

// ── Hyperlink tags ──────────────────────────────────────────────────

describe('hasHyperlinkTags / stripHyperlinkTags', () => {
  test('detects <a href> tag', async () => {
    expect(hasHyperlinkTags('<a href="https://example.com">link</a>')).toBe(true);
  });

  test('detects closing </a> tag alone', async () => {
    expect(hasHyperlinkTags('text</a>')).toBe(true);
  });

  test('returns false when no hyperlink tags', async () => {
    expect(hasHyperlinkTags('plain text')).toBe(false);
  });

  test('strips hyperlink tags preserving text', async () => {
    expect(stripHyperlinkTags('<a href="https://example.com">click here</a>')).toBe('click here');
  });

  test('strips multiple hyperlink tags', async () => {
    expect(
      stripHyperlinkTags('<a href="https://a.com">A</a> and <a href="https://b.com">B</a>')
    ).toBe('A and B');
  });
});

// ── Highlight tags ──────────────────────────────────────────────────

describe('hasHighlightTags / stripHighlightTags', () => {
  test('detects <highlight> tag', async () => {
    expect(hasHighlightTags('<highlight>marked</highlight>')).toBe(true);
  });

  test('detects <highlighting> variant', async () => {
    expect(hasHighlightTags('<highlighting>marked</highlighting>')).toBe(true);
  });

  test('returns false when no highlight tags', async () => {
    expect(hasHighlightTags('plain text')).toBe(false);
  });

  test('strips <highlight> tags', async () => {
    expect(stripHighlightTags('<highlight>marked</highlight>')).toBe('marked');
  });

  test('strips <highlighting> tags', async () => {
    expect(stripHighlightTags('<highlighting>marked</highlighting>')).toBe('marked');
  });

  test('strips both variants together', async () => {
    expect(
      stripHighlightTags('<highlight>A</highlight> and <highlighting>B</highlighting>')
    ).toBe('A and B');
  });
});

// ── Font tags ───────────────────────────────────────────────────────

describe('hasFontTags / stripFontTags', () => {
  test('detects <font> tag with attributes', async () => {
    expect(hasFontTags('<font name="Arial" size="12">text</font>')).toBe(true);
  });

  test('detects closing </font> tag', async () => {
    expect(hasFontTags('text</font>')).toBe(true);
  });

  test('returns false when no font tags', async () => {
    expect(hasFontTags('plain text')).toBe(false);
  });

  test('strips <font> tags preserving text', async () => {
    expect(stripFontTags('<font name="Arial" size="12">styled text</font>')).toBe('styled text');
  });

  test('strips multiple font tags', async () => {
    expect(
      stripFontTags('<font name="Arial">A</font> and <font name="Times">B</font>')
    ).toBe('A and B');
  });

  test('handles consecutive calls (global regex lastIndex reset)', async () => {
    stripFontTags('<font name="Arial">first</font>');
    expect(stripFontTags('<font name="Arial">second</font>')).toBe('second');
  });
});

// ── stripAllInlineTags ──────────────────────────────────────────────

describe('stripAllInlineTags', () => {
  test('strips formatting tags', async () => {
    expect(stripAllInlineTags('<b>bold</b> <i>italic</i> <u>underline</u>')).toBe(
      'bold italic underline'
    );
  });

  test('strips hyperlink tags', async () => {
    expect(stripAllInlineTags('<a href="https://example.com">link</a>')).toBe('link');
  });

  test('strips highlight tags', async () => {
    expect(stripAllInlineTags('<highlight>A</highlight> <highlighting>B</highlighting>')).toBe(
      'A B'
    );
  });

  test('strips font tags', async () => {
    expect(stripAllInlineTags('<font name="Arial">styled</font>')).toBe('styled');
  });

  test('strips header tags', async () => {
    expect(stripAllInlineTags('<header>heading</header>')).toBe('heading');
  });

  test('strips RunInHeader tags', async () => {
    expect(stripAllInlineTags('<RunInHeader>content</RunInHeader>')).toBe('content');
  });

  test('strips definition tags', async () => {
    expect(stripAllInlineTags('<definition>term</definition>')).toBe('term');
  });

  test('strips all tag types combined', async () => {
    let input: string;

    input =
      '<b>bold</b> <i>italic</i> <a href="https://x.com">link</a> ' +
      '<highlight>hl</highlight> <font name="Arial">font</font> ' +
      '<header>hdr</header> <RunInHeader>rih</RunInHeader> <definition>def</definition>';


    expect(stripAllInlineTags(input)).toBe('bold italic link hl font hdr rih def');
  });

  test('handles empty tags', async () => {
    expect(stripAllInlineTags('<b></b>')).toBe('');
  });

  test('handles text with special chars in attributes', async () => {
    expect(stripAllInlineTags('<a href="https://x.com/a?b=1&c=2">link</a>')).toBe('link');
  });

  test('preserves text without any tags', async () => {
    expect(stripAllInlineTags('no tags at all')).toBe('no tags at all');
  });

  test('handles consecutive calls (global regex lastIndex reset)', async () => {
    stripAllInlineTags('<b>first</b>');
    expect(stripAllInlineTags('<b>second</b>')).toBe('second');
  });
});

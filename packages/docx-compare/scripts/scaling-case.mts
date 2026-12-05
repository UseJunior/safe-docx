/**
 * One scaling case, run by scripts/scaling-harness.mjs in its own child
 * process (a synchronous DP loop cannot be interrupted from its own thread).
 *
 *   tsx scripts/scaling-case.mts <tier> <size> <profile>
 *
 * Builds a deterministic original/revised pair for the tier, size and edit
 * profile, runs one comparison inside an operation-counting window, and
 * prints one JSON line: wall time, peak RSS, counters, outcome.
 * Production-hardening plan item 0.1.
 */

import JSZip from 'jszip';
import { startOperationCounting, stopOperationCounting } from '@usejunior/docx-core';
import { compareDocuments } from '../src/index.js';
import { renderFuzzDocx, type FuzzBlock, type FuzzDocument, type FuzzParagraph } from '../src/testing/structuralFuzz.js';

export const TIERS = ['paragraphs', 'tableRows', 'nestedTables', 'footnotes', 'headerStories', 'images', 'singleParagraph'] as const;
export const PROFILES = ['sparse', 'dense', 'rewrite', 'reorder', 'resegment', 'numbering'] as const;
type Tier = (typeof TIERS)[number];
type Profile = (typeof PROFILES)[number];

// ------------------------------------------------------------ deterministic text

function prng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const VOCABULARY = (
  'the company shall pay purchaser seller within thirty days after closing agreement section notice ' +
  'party parties hereunder obligation indemnify losses claims material adverse effect representation warranty ' +
  'covenant consent written prior business day date effective term terminate breach cure period amount'
).split(' ');

function sentence(random: () => number, words: number): string {
  return Array.from({ length: words }, () => VOCABULARY[Math.floor(random() * VOCABULARY.length)]).join(' ');
}

const para = (text: string, extra: Partial<FuzzParagraph> = {}): FuzzParagraph =>
  ({ kind: 'p', runs: [{ text, bold: false, italic: false }], ...extra });

// ------------------------------------------------------------------ profiles

/** Apply an edit profile to a list of paragraph texts. */
function editTexts(texts: string[], profile: Profile, random: () => number): string[] {
  switch (profile) {
    case 'sparse':
    case 'dense': {
      const rate = profile === 'sparse' ? 0.01 : 0.3;
      return texts.map((text) => (random() < rate ? `${text} amended ${sentence(random, 3)}` : text));
    }
    case 'rewrite':
      return texts.map((text) => sentence(random, text.split(' ').length));
    case 'reorder': {
      // Swap adjacent blocks of 10 paragraphs.
      const out = [...texts];
      for (let i = 0; i + 20 <= out.length; i += 20) {
        const a = out.slice(i, i + 10);
        out.splice(i, 10, ...out.slice(i + 10, i + 20));
        out.splice(i + 10, 10, ...a);
      }
      return out;
    }
    case 'resegment': {
      // Same words, different paragraph boundaries: join pairs.
      const out: string[] = [];
      for (let i = 0; i < texts.length; i += 2) out.push(texts.slice(i, i + 2).join(' '));
      return out;
    }
    case 'numbering':
      return texts;
  }
}

// --------------------------------------------------------------------- tiers

function paragraphsPair(size: number, profile: Profile, random: () => number): [FuzzDocument, FuzzDocument] {
  const texts = Array.from({ length: size }, () => sentence(random, 12));
  const listed = (level: 0 | 1 | undefined) => (text: string) => para(text, level === undefined ? {} : { listLevel: level });
  if (profile === 'numbering') {
    return [{ blocks: texts.map(listed(0)) }, { blocks: texts.map(listed(1)) }];
  }
  return [{ blocks: texts.map(listed(undefined)) }, { blocks: editTexts(texts, profile, random).map(listed(undefined)) }];
}

function table(rows: string[][]): FuzzBlock {
  return { kind: 'table', columns: rows[0]!.length, rows: rows.map((row) => row.map((text) => ({ text, span: 1 }))), verticalMergeFirstColumn: false };
}

function tableRowsPair(size: number, profile: Profile, random: () => number): [FuzzDocument, FuzzDocument] {
  const cells = Array.from({ length: size * 3 }, () => sentence(random, 4));
  const edited = editTexts(cells, profile === 'resegment' || profile === 'numbering' ? 'sparse' : profile, random);
  const rows = (flat: string[]) => Array.from({ length: Math.floor(flat.length / 3) }, (_, r) => flat.slice(r * 3, r * 3 + 3));
  return [{ blocks: [para('Schedule'), table(rows(cells))] }, { blocks: [para('Schedule'), table(rows(edited))] }];
}

function footnotesPair(size: number, profile: Profile, random: () => number): [FuzzDocument, FuzzDocument] {
  const notes = Array.from({ length: size }, () => sentence(random, 8));
  const edited = editTexts(notes, profile === 'resegment' || profile === 'numbering' || profile === 'reorder' ? 'sparse' : profile, random);
  const doc = (texts: string[]) => ({ blocks: texts.map((note, i) => para(`Clause ${i} ${sentence(prng(i), 6)}`, { note })) });
  return [doc(notes), doc(edited)];
}

function singleParagraphPair(size: number, profile: Profile, random: () => number): [FuzzDocument, FuzzDocument] {
  const words = sentence(random, size).split(' ');
  const chunks = Array.from({ length: Math.ceil(words.length / 50) }, (_, i) => words.slice(i * 50, i * 50 + 50).join(' '));
  const edited = editTexts(chunks, profile === 'resegment' || profile === 'numbering' ? 'sparse' : profile, random);
  return [{ blocks: [para(chunks.join(' '))] }, { blocks: [para(edited.join(' '))] }];
}

/** Raw body XML for nested tables of depth 3 (size = outer rows). */
function nestedTablesBodies(size: number, profile: Profile, random: () => number): [string, string] {
  const cellTexts = Array.from({ length: size * 4 }, () => sentence(random, 4));
  const edited = editTexts(cellTexts, profile === 'resegment' || profile === 'numbering' ? 'sparse' : profile, random);
  const p = (text: string) => `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
  const tbl = (rows: string[]) => `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/></w:tblPr><w:tblGrid><w:gridCol w:w="3000"/></w:tblGrid>${rows.map((content) => `<w:tr><w:tc><w:tcPr><w:tcW w:w="3000" w:type="dxa"/></w:tcPr>${content}</w:tc></w:tr>`).join('')}</w:tbl>`;
  const body = (texts: string[]) => {
    const rows: string[] = [];
    for (let r = 0; r < size; r++) {
      const [a, b, c, d] = texts.slice(r * 4, r * 4 + 4);
      const depth3 = tbl([p(d!)]) + p('');
      const depth2 = tbl([p(c!) + depth3]) + p('');
      rows.push(p(a!) + p(b!) + depth2);
    }
    return tbl(rows) + p('');
  };
  return [body(cellTexts), body(edited)];
}

const ONE_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');

/** Add `count` images or header stories to a rendered package. */
async function decorate(bytes: Buffer, tier: 'images' | 'headerStories', size: number, edit: boolean): Promise<Buffer> {
  const zip = await JSZip.loadAsync(bytes);
  let documentXml = await zip.file('word/document.xml')!.async('string');
  let rels = await zip.file('word/_rels/document.xml.rels')!.async('string');
  let types = await zip.file('[Content_Types].xml')!.async('string');
  const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const additions: string[] = [];
  if (tier === 'images') {
    types = types.replace('</Types>', '<Default Extension="png" ContentType="image/png"/></Types>');
    for (let i = 0; i < size; i++) {
      zip.file(`word/media/image${i}.png`, ONE_PIXEL_PNG);
      additions.push(`<Relationship Id="rIdImg${i}" Type="${R}/image" Target="media/image${i}.png"/>`);
    }
    const drawing = (i: number) =>
      `<w:p><w:r><w:t xml:space="preserve">Figure ${i}${edit && i % 50 === 0 ? ' revised' : ''} </w:t></w:r><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="9525" cy="9525"/><wp:docPr id="${i + 1}" name="Picture ${i}"/>` +
      `<a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture">` +
      `<pic:nvPicPr><pic:cNvPr id="${i + 1}" name="image${i}.png"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rIdImg${i}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>` +
      `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="9525" cy="9525"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
    documentXml = documentXml
      .replace('<w:document ', '<w:document xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" ')
      .replace('<w:body>', `<w:body>${Array.from({ length: size }, (_, i) => drawing(i)).join('')}`);
  } else {
    const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
    const sections: string[] = [];
    for (let i = 0; i < size; i++) {
      const text = `Section ${i} running header${edit && i % 10 === 0 ? ' revised' : ''}`;
      zip.file(`word/header${i}.xml`, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:hdr xmlns:w="${W}"><w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p></w:hdr>`);
      types = types.replace('</Types>', `<Override PartName="/word/header${i}.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/></Types>`);
      additions.push(`<Relationship Id="rIdHdr${i}" Type="${R}/header" Target="header${i}.xml"/>`);
      const sectPr = `<w:sectPr><w:headerReference w:type="default" r:id="rIdHdr${i}"/><w:pgSz w:w="12240" w:h="15840"/></w:sectPr>`;
      sections.push(i < size - 1
        ? `<w:p><w:pPr>${sectPr}</w:pPr><w:r><w:t>Body of section ${i}</w:t></w:r></w:p>`
        : `<w:p><w:r><w:t>Body of section ${i}</w:t></w:r></w:p>`);
    }
    const last = `<w:sectPr><w:headerReference w:type="default" r:id="rIdHdr${size - 1}"/><w:pgSz w:w="12240" w:h="15840"/>`;
    documentXml = documentXml.replace(/<w:body>[\s\S]*<w:sectPr>/u, `<w:body>${sections.join('')}${last}`);
  }
  rels = rels.replace('</Relationships>', `${additions.join('')}</Relationships>`);
  zip.file('word/document.xml', documentXml);
  zip.file('word/_rels/document.xml.rels', rels);
  zip.file('[Content_Types].xml', types);
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
}

export async function buildCase(tier: Tier, size: number, profile: Profile): Promise<[Buffer, Buffer]> {
  const random = prng(size * 31 + PROFILES.indexOf(profile));
  switch (tier) {
    case 'paragraphs': {
      const [a, b] = paragraphsPair(size, profile, random);
      return [await renderFuzzDocx(a), await renderFuzzDocx(b)];
    }
    case 'tableRows': {
      const [a, b] = tableRowsPair(size, profile, random);
      return [await renderFuzzDocx(a), await renderFuzzDocx(b)];
    }
    case 'footnotes': {
      const [a, b] = footnotesPair(size, profile, random);
      return [await renderFuzzDocx(a), await renderFuzzDocx(b)];
    }
    case 'singleParagraph': {
      const [a, b] = singleParagraphPair(size, profile, random);
      return [await renderFuzzDocx(a), await renderFuzzDocx(b)];
    }
    case 'nestedTables': {
      const [a, b] = nestedTablesBodies(size, profile, random);
      return [await renderFuzzDocx({ blocks: [] }, a), await renderFuzzDocx({ blocks: [] }, b)];
    }
    case 'images':
    case 'headerStories': {
      const base = await renderFuzzDocx({ blocks: [para('Body text')] });
      return [await decorate(base, tier, size, false), await decorate(base, tier, size, true)];
    }
  }
}

async function main(): Promise<void> {
  const [tier, sizeText, profile] = process.argv.slice(2) as [Tier, string, Profile];
  if (!TIERS.includes(tier) || !PROFILES.includes(profile) || !Number.isFinite(Number(sizeText))) {
    throw new Error(`usage: scaling-case.mts <${TIERS.join('|')}> <size> <${PROFILES.join('|')}>`);
  }
  const [original, revised] = await buildCase(tier, Number(sizeText), profile);
  startOperationCounting();
  const started = performance.now();
  let outcome = 'success';
  try {
    await compareDocuments(original, revised, { author: 'Scaling', date: new Date('2026-01-02T03:04:05Z') });
  } catch (error) {
    outcome = `error:${error instanceof Error ? `${error.name}: ${error.message.slice(0, 120)}` : String(error)}`;
  }
  const wallMs = Math.round(performance.now() - started);
  const counters = stopOperationCounting();
  process.stdout.write(`${JSON.stringify({
    tier, size: Number(sizeText), profile, outcome, wallMs,
    peakRssMb: Math.round(process.resourceUsage().maxRSS / 1024),
    inputBytes: original.byteLength + revised.byteLength,
    counters,
  })}\n`);
}

await main();

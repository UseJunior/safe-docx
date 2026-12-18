/**
 * Output grading for the creation-authoring eval (#1648): read a produced DOCX into plain facts
 * (paragraphs with resolved layout, list labels, character formatting, fields and bookmarks; sections
 * with their inherited headers and footers; footnotes; core properties; styles; charts; tracked
 * changes), then check each task's assertions against those facts.
 *
 * The same facts and assertions grade both arms, so a document passes on what Word would show, not on
 * how it was written: numbering from a style or from direct numPr, alignment from a style or from the
 * paragraph, and literal or automatic numbers where a task allows either. Resolution is deliberately
 * simple: docDefaults, then the style chain, then numbering, then direct formatting, with the last
 * value winning (toggle properties are not XOR-combined across style levels).
 */
import { DOMParser } from '@xmldom/xmldom';
import JSZip from 'jszip';
import { DocxArchive, parseStylesXml } from '../../../docx-core/dist/index.js';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const MC = 'http://schemas.openxmlformats.org/markup-compatibility/2006';
const C = 'http://schemas.openxmlformats.org/drawingml/2006/chart';
const WP = 'http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing';

const parse = (xml) => (xml ? new DOMParser({ onError: () => {} }).parseFromString(xml, 'application/xml') : null);
const elements = (node) => Array.from(node?.childNodes ?? []).filter((c) => c.nodeType === 1);
const isW = (node, name) => node?.nodeType === 1 && node.namespaceURI === W && node.localName === name;
const wChild = (node, name) => elements(node).find((c) => isW(c, name));
const attr = (node, name, ns = W) => (node && node.hasAttributeNS?.(ns, name) ? node.getAttributeNS(ns, name) : null);
const descendants = (node, ns, name) => (node ? Array.from(node.getElementsByTagNameNS(ns, name)) : []);
const onOff = (el) => (el ? !['false', '0', 'off'].includes(attr(el, 'val') ?? 'true') : undefined);
const num = (value) => (value === null || value === undefined || value === '' ? undefined : Number(value));

const SML = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';

/**
 * The cell values of an embedded workbook, by sheet name and cell reference, or null when the
 * bytes are not a workbook. Used to check that a chart's data references resolve to its data.
 */
async function readWorkbookCells(buffer) {
  let zip;
  try { zip = await JSZip.loadAsync(buffer); } catch { return null; }
  const text = async (name) => (zip.file(name) ? zip.file(name).async('string') : null);
  // A workbook package Excel opens: content types, and a root relationship to the workbook part.
  const types = parse(await text('[Content_Types].xml'));
  const rootRels = parse(await text('_rels/.rels'));
  const officeDocument = rootRels ? Array.from(rootRels.getElementsByTagName('Relationship')).find((rel) => /\/officeDocument$/u.test(rel.getAttribute('Type') ?? '')) : undefined;
  if (!types || !officeDocument) return null;
  const workbookPath = officeDocument.getAttribute('Target').replace(/^\//u, '');
  const workbookDir = workbookPath.includes('/') ? workbookPath.slice(0, workbookPath.lastIndexOf('/') + 1) : '';
  const registered = Array.from(types.getElementsByTagName('Override')).some((o) => o.getAttribute('PartName') === `/${workbookPath}` && /spreadsheetml\.(sheet|template)\.main\+xml$/u.test(o.getAttribute('ContentType') ?? ''));
  const workbook = registered ? parse(await text(workbookPath)) : null;
  if (!workbook || descendants(workbook, SML, 'sheet').length === 0) return null;
  const rels = new Map();
  const relsDoc = parse(await text(`${workbookDir}_rels/${workbookPath.slice(workbookDir.length)}.rels`));
  for (const rel of relsDoc ? Array.from(relsDoc.getElementsByTagName('Relationship')) : []) {
    const target = rel.getAttribute('Target');
    rels.set(rel.getAttribute('Id'), target.startsWith('/') ? target.slice(1) : `${workbookDir}${target}`);
  }
  const sharedDoc = parse(await text(`${workbookDir}sharedStrings.xml`));
  const shared = sharedDoc ? descendants(sharedDoc, SML, 'si').map((si) => descendants(si, SML, 't').map((t) => t.textContent).join('')) : [];
  const sheets = new Map();
  for (const sheet of descendants(workbook, SML, 'sheet')) {
    const sheetDoc = parse(await text(rels.get(attr(sheet, 'id', R)) ?? ''));
    if (!sheetDoc) continue;
    const cells = new Map();
    for (const c of descendants(sheetDoc, SML, 'c')) {
      const v = descendants(c, SML, 'v')[0]?.textContent;
      const type = c.getAttribute('t');
      const value = type === 's' ? shared[Number(v)] : type === 'inlineStr' ? descendants(c, SML, 't').map((t) => t.textContent).join('') : v;
      if (value !== undefined) cells.set(c.getAttribute('r'), value);
    }
    sheets.set(sheet.getAttribute('name'), cells);
  }
  return sheets;
}

/** The values a chart formula such as `Sheet1!$B$2:$B$5` points at, or null when it does not resolve. */
function formulaValues(sheets, formula) {
  const match = /^(?:'((?:[^']|'')+)'|([^!]+))!\$?([A-Z]+)\$?(\d+)(?::\$?([A-Z]+)\$?(\d+))?$/u.exec((formula ?? '').trim());
  const cells = match && sheets?.get(match[1] ? match[1].replace(/''/gu, "'") : match[2]);
  if (!cells) return null;
  const column = (letters) => [...letters].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0);
  const letters = (n) => (n > 0 ? letters(Math.floor((n - 1) / 26)) + String.fromCharCode(65 + ((n - 1) % 26)) : '');
  const [c1, r1, c2, r2] = [column(match[3]), Number(match[4]), column(match[5] ?? match[3]), Number(match[6] ?? match[4])];
  const values = [];
  for (let r = r1; r <= r2; r += 1) for (let c = c1; c <= c2; c += 1) {
    const value = cells.get(`${letters(c)}${r}`);
    if (value === undefined) return null;
    values.push(value);
  }
  return values;
}

export const normalizeText = (text) => text.replace(/[‐-―−]/gu, '-').replace(/[‘’]/gu, "'").replace(/[“”]/gu, '"').replace(/\s+/gu, ' ').trim();

function styleChain(styles, id) {
  const chain = [];
  const seen = new Set();
  let current = id ? styles.byId.get(id) : undefined;
  while (current && !seen.has(current.styleId)) {
    seen.add(current.styleId);
    chain.unshift(current);
    current = current.basedOn ? styles.byId.get(current.basedOn) : undefined;
  }
  return chain;
}

const JC = { start: 'left', left: 'left', end: 'right', right: 'right', center: 'center', both: 'justify', distribute: 'justify', thaiDistribute: 'justify', lowKashida: 'justify', mediumKashida: 'justify', highKashida: 'justify' };

/** Apply one pPr on top of the props gathered so far. */
function applyPPr(props, pPr) {
  if (!pPr) return;
  const jc = wChild(pPr, 'jc');
  if (jc) props.jc = JC[attr(jc, 'val')] ?? attr(jc, 'val');
  const ind = wChild(pPr, 'ind');
  if (ind) {
    const left = num(attr(ind, 'left') ?? attr(ind, 'start'));
    const right = num(attr(ind, 'right') ?? attr(ind, 'end'));
    if (left !== undefined) props.left = left;
    if (right !== undefined) props.right = right;
    const hanging = num(attr(ind, 'hanging'));
    const firstLine = num(attr(ind, 'firstLine'));
    if (hanging !== undefined) Object.assign(props, { hanging, firstLine: 0 });
    else if (firstLine !== undefined) Object.assign(props, { firstLine, hanging: 0 });
  }
  for (const name of ['keepNext', 'keepLines', 'pageBreakBefore']) {
    const value = onOff(wChild(pPr, name));
    if (value !== undefined) props[name] = value;
  }
  const spacing = wChild(pPr, 'spacing');
  if (spacing) {
    if (attr(spacing, 'before') !== null) props.spaceBefore = num(attr(spacing, 'before'));
    if (attr(spacing, 'after') !== null) props.spaceAfter = num(attr(spacing, 'after'));
  }
  if (wChild(pPr, 'pBdr') && elements(wChild(pPr, 'pBdr')).some((b) => attr(b, 'val') && attr(b, 'val') !== 'none' && attr(b, 'val') !== 'nil')) props.border = true;
  if (wChild(pPr, 'shd') && !['clear', 'nil'].includes(attr(wChild(pPr, 'shd'), 'fill') ?? 'clear') && attr(wChild(pPr, 'shd'), 'fill') !== 'auto') props.shaded = true;
  const tabs = wChild(pPr, 'tabs');
  if (tabs) {
    for (const tab of elements(tabs).filter((t) => isW(t, 'tab'))) {
      const pos = num(attr(tab, 'pos'));
      props.tabs = props.tabs.filter((t) => t.pos !== pos);
      if (attr(tab, 'val') !== 'clear') props.tabs.push({ pos, val: attr(tab, 'val') });
    }
  }
}

/** Apply one rPr on top of the run props gathered so far. */
function applyRPr(props, rPr) {
  if (!rPr) return;
  const u = wChild(rPr, 'u');
  if (u) props.u = (attr(u, 'val') ?? 'single') !== 'none';
  for (const name of ['b', 'i', 'caps', 'smallCaps', 'strike', 'vanish']) {
    const value = onOff(wChild(rPr, name));
    if (value !== undefined) props[name] = value;
  }
  const fonts = wChild(rPr, 'rFonts');
  if (fonts && (attr(fonts, 'ascii') || attr(fonts, 'hAnsi'))) props.font = attr(fonts, 'ascii') ?? attr(fonts, 'hAnsi');
  const sz = wChild(rPr, 'sz');
  if (sz) props.sz = num(attr(sz, 'val'));
}

function readNumbering(doc) {
  const abstracts = new Map();
  const nums = new Map();
  if (!doc) return { abstracts, nums };
  for (const abstract of descendants(doc, W, 'abstractNum')) {
    const levels = new Map();
    for (const lvl of elements(abstract).filter((e) => isW(e, 'lvl'))) levels.set(Number(attr(lvl, 'ilvl')), lvl);
    abstracts.set(attr(abstract, 'abstractNumId'), { levels, numStyleLink: attr(wChild(abstract, 'numStyleLink'), 'val') });
  }
  for (const numEl of descendants(doc, W, 'num')) {
    const overrides = new Map();
    for (const override of elements(numEl).filter((e) => isW(e, 'lvlOverride'))) {
      overrides.set(Number(attr(override, 'ilvl')), { start: num(attr(wChild(override, 'startOverride'), 'val')), lvl: wChild(override, 'lvl') });
    }
    nums.set(attr(numEl, 'numId'), { abstractId: attr(wChild(numEl, 'abstractNumId'), 'val'), overrides });
  }
  return { abstracts, nums };
}

function levelInfo(lvl) {
  if (!lvl) return undefined;
  return {
    start: num(attr(wChild(lvl, 'start'), 'val')) ?? 0,
    numFmt: attr(wChild(lvl, 'numFmt'), 'val') ?? 'decimal',
    lvlText: attr(wChild(lvl, 'lvlText'), 'val') ?? '',
    isLgl: onOff(wChild(lvl, 'isLgl')) ?? false,
    pStyle: attr(wChild(lvl, 'pStyle'), 'val'),
    pPr: wChild(lvl, 'pPr'),
  };
}

function roman(n) {
  const table = [[1000, 'M'], [900, 'CM'], [500, 'D'], [400, 'CD'], [100, 'C'], [90, 'XC'], [50, 'L'], [40, 'XL'], [10, 'X'], [9, 'IX'], [5, 'V'], [4, 'IV'], [1, 'I']];
  let out = '';
  for (const [value, letters] of table) while (n >= value) { out += letters; n -= value; }
  return out;
}

function formatNumber(n, fmt) {
  switch (fmt) {
    case 'decimalZero': return n < 10 ? `0${n}` : String(n);
    case 'upperRoman': return roman(n);
    case 'lowerRoman': return roman(n).toLowerCase();
    case 'upperLetter': return String.fromCharCode(64 + (((n - 1) % 26) + 1)).repeat(Math.floor((n - 1) / 26) + 1);
    case 'lowerLetter': return String.fromCharCode(96 + (((n - 1) % 26) + 1)).repeat(Math.floor((n - 1) / 26) + 1);
    case 'none': return '';
    case 'ordinal': return `${n}${['th', 'st', 'nd', 'rd'][(n % 100 > 10 && n % 100 < 14) || n % 10 > 3 ? 0 : n % 10]}`;
    default: return String(n);
  }
}

/** A numbering engine: list labels as Word would show them, counted per abstract numbering definition. */
function numberingEngine(numbering, styles) {
  const counters = new Map();
  const seenNum = new Set();
  const resolveAbstract = (numId) => {
    const instance = numbering.nums.get(numId);
    let abstract = instance && numbering.abstracts.get(instance.abstractId);
    if (abstract?.numStyleLink) {
      const linked = styleChain(styles, abstract.numStyleLink).map((s) => s.pPr && wChild(s.pPr, 'numPr')).filter(Boolean).pop();
      const linkedNum = linked && numbering.nums.get(attr(wChild(linked, 'numId'), 'val'));
      if (linkedNum) abstract = numbering.abstracts.get(linkedNum.abstractId) ?? abstract;
    }
    return { instance, abstract };
  };
  const level = (numId, ilvl) => {
    const { instance, abstract } = resolveAbstract(numId);
    const override = instance?.overrides.get(ilvl);
    return levelInfo(override?.lvl) ?? levelInfo(abstract?.levels.get(ilvl));
  };
  return {
    level,
    levelForStyle(numId, styleId) {
      const { abstract } = resolveAbstract(numId);
      for (const [ilvl, lvl] of abstract?.levels ?? []) if (attr(wChild(lvl, 'pStyle'), 'val') === styleId) return ilvl;
      return 0;
    },
    next(numId, ilvl) {
      const { instance } = resolveAbstract(numId);
      const info = level(numId, ilvl);
      if (!instance || !info) return undefined;
      const key = instance.abstractId;
      if (!counters.has(key)) counters.set(key, new Map());
      const counts = counters.get(key);
      const override = instance.overrides.get(ilvl);
      if (override?.start !== undefined && !seenNum.has(`${numId}:${ilvl}`)) counts.set(ilvl, override.start);
      else counts.set(ilvl, counts.has(ilvl) ? counts.get(ilvl) + 1 : info.start);
      seenNum.add(`${numId}:${ilvl}`);
      for (const deeper of [...counts.keys()]) if (deeper > ilvl) counts.delete(deeper);
      if (info.numFmt === 'bullet') return { label: info.lvlText, numFmt: 'bullet', lvlText: info.lvlText };
      const label = info.lvlText.replace(/%(\d)/gu, (_, k) => {
        const at = Number(k) - 1;
        const levelAt = level(numId, at);
        const value = counts.get(at) ?? levelAt?.start ?? 1;
        return formatNumber(value, info.isLgl && at < ilvl ? 'decimal' : (levelAt?.numFmt ?? 'decimal'));
      });
      return { label, numFmt: info.numFmt, lvlText: info.lvlText };
    },
  };
}

/** Everything the assertions read from one DOCX. */
export async function readDocxFacts(buffer) {
  const archive = await DocxArchive.load(buffer);
  const read = async (name) => archive.getFile(name);
  const documentXml = await archive.getDocumentXml();
  const stylesDoc = parse(await read('word/styles.xml'));
  const styles = parseStylesXml(stylesDoc);
  const docDefaults = stylesDoc ? descendants(stylesDoc, W, 'docDefaults')[0] : undefined;
  const defaultPPr = wChild(wChild(docDefaults, 'pPrDefault'), 'pPr');
  const defaultRPr = wChild(wChild(docDefaults, 'rPrDefault'), 'rPr');
  const numbering = numberingEngine(readNumbering(parse(await read('word/numbering.xml'))), styles);
  const rels = new Map();
  const relsDoc = parse(await read('word/_rels/document.xml.rels'));
  for (const rel of relsDoc ? Array.from(relsDoc.getElementsByTagName('Relationship')) : []) {
    rels.set(rel.getAttribute('Id'), { target: rel.getAttribute('Target').replace(/^\/?(word\/)?/u, 'word/'), type: rel.getAttribute('Type').split('/').pop() });
  }

  const paragraphProps = (pPr, styleId, numLevelPPr) => {
    const props = { jc: 'left', left: 0, right: 0, hanging: 0, firstLine: 0, keepNext: false, keepLines: false, pageBreakBefore: false, spaceBefore: 0, spaceAfter: 0, border: false, shaded: false, tabs: [] };
    applyPPr(props, defaultPPr);
    for (const style of styleChain(styles, styleId)) applyPPr(props, style.pPr);
    applyPPr(props, numLevelPPr);
    applyPPr(props, pPr);
    return props;
  };
  const runProps = (paragraphStyleId, rPr) => {
    const props = { u: false, b: false, i: false, caps: false, smallCaps: false, strike: false, vanish: false };
    applyRPr(props, defaultRPr);
    for (const style of styleChain(styles, paragraphStyleId)) applyRPr(props, style.rPr);
    const rStyle = attr(wChild(rPr, 'rStyle'), 'val');
    for (const style of styleChain(styles, rStyle)) applyRPr(props, style.rPr);
    applyRPr(props, rPr);
    return props;
  };

  const charts = [];
  /** A part's relationships, with targets resolved to archive paths. */
  const partRelationships = async (partName) => {
    const map = new Map();
    const dir = partName.split('/').slice(0, -1);
    const relsDoc = parse(await read(`${dir.join('/')}/_rels/${partName.split('/').pop()}.rels`));
    for (const rel of relsDoc ? Array.from(relsDoc.getElementsByTagName('Relationship')) : []) {
      const target = rel.getAttribute('Target');
      if (rel.getAttribute('TargetMode') === 'External') { map.set(rel.getAttribute('Id'), { target, external: true }); continue; }
      const parts = target.startsWith('/') ? target.slice(1).split('/') : [...dir, ...target.split('/')];
      const resolved = [];
      for (const part of parts) if (part === '..') resolved.pop(); else if (part !== '.' && part !== '') resolved.push(part);
      map.set(rel.getAttribute('Id'), { target: resolved.join('/') });
    }
    return map;
  };
  const readChart = async (rId, relMap) => {
    const rel = relMap.get(rId);
    const chartDoc = rel && parse(await read(rel.target));
    if (!chartDoc) return;
    const points = (node) => {
      const byIdx = new Map();
      for (const pt of descendants(node, C, 'pt')) byIdx.set(Number(pt.getAttribute('idx')), descendants(pt, C, 'v')[0]?.textContent ?? '');
      return [...byIdx.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v);
    };
    // Editable in Word: the chart points at an embedded workbook that is in the package, the
    // workbook opens, and each series' data references resolve to cells in it.
    const external = descendants(chartDoc, C, 'externalData')[0];
    const workbookRel = external ? (await partRelationships(rel.target)).get(attr(external, 'id', R)) : undefined;
    const workbook = workbookRel && !workbookRel.external ? await archive.getFileBuffer(workbookRel.target) : null;
    const sheets = workbook && workbook.length > 0 ? await readWorkbookCells(workbook) : null;
    const formula = (node) => descendants(node, C, 'f')[0]?.textContent ?? null;
    const series = descendants(chartDoc, C, 'ser').map((ser) => {
      const cat = elements(ser).find((e) => e.localName === 'cat');
      const val = elements(ser).find((e) => e.localName === 'val');
      return {
        categories: points(cat),
        values: points(val).map(Number),
        workbookCategories: formulaValues(sheets, formula(cat)),
        workbookValues: formulaValues(sheets, formula(val))?.map(Number) ?? null,
      };
    });
    charts.push({
      part: rel.target,
      types: ['barChart', 'bar3DChart', 'lineChart', 'pieChart', 'areaChart', 'scatterChart'].filter((t) => descendants(chartDoc, C, t).length > 0),
      barDir: descendants(chartDoc, C, 'barDir')[0]?.getAttribute('val') ?? null,
      series,
      values: series.flatMap((s) => s.values),
      embeddedWorkbook: Boolean(sheets),
    });
  };

  /** One paragraph's facts; `context` carries the field stack and pending page break across paragraphs. */
  const readParagraph = async (p, location, relMap, context, withNumbering) => {
    const pPr = wChild(p, 'pPr');
    const styleId = attr(wChild(pPr, 'pStyle'), 'val') ?? styles.defaultParagraphStyleId ?? null;
    let numPr = wChild(pPr, 'numPr');
    let numId = attr(wChild(numPr, 'numId'), 'val');
    let ilvl = num(attr(wChild(numPr, 'ilvl'), 'val'));
    if (numId === null) {
      for (const style of styleChain(styles, styleId)) {
        const styleNumPr = style.pPr && wChild(style.pPr, 'numPr');
        if (styleNumPr && attr(wChild(styleNumPr, 'numId'), 'val') !== null) {
          numId = attr(wChild(styleNumPr, 'numId'), 'val');
          ilvl = num(attr(wChild(styleNumPr, 'ilvl'), 'val'));
        }
      }
      if (numId !== null && ilvl === undefined) ilvl = numbering.levelForStyle(numId, styleId);
    }
    if (numId === '0') numId = null;
    ilvl ??= 0;
    const levelPPr = numId !== null ? numbering.level(numId, ilvl)?.pPr : undefined;
    const props = paragraphProps(pPr, styleId, levelPPr);
    const record = {
      location,
      styleId,
      styleName: styles.byId.get(styleId)?.name ?? null,
      props,
      text: '',
      chars: [],
      label: '',
      numbered: false,
      numId,
      ilvl,
      fields: [],
      bookmarks: [],
      footnoteRefs: [],
      drawings: [],
      ins: [],
      del: [],
      pageBreaks: [],
      breakBefore: context.pendingBreak || props.pageBreakBefore,
      sectPr: wChild(pPr, 'sectPr'),
    };
    context.pendingBreak = false;
    if (withNumbering && numId !== null) {
      const labelled = numbering.next(numId, ilvl);
      if (labelled) Object.assign(record, { label: labelled.label, numFmt: labelled.numFmt, lvlText: labelled.lvlText, numbered: true });
    }
    const push = (text, rp, extra = {}) => {
      record.text += text;
      for (const _ of text) record.chars.push({ ...rp, ...extra });
    };
    const walkRun = async (run, mark) => {
      const rPr = wChild(run, 'rPr');
      const rp = runProps(styleId, rPr);
      const visit = async (node) => {
        for (const c of elements(node)) {
          if (c.namespaceURI === MC && c.localName === 'AlternateContent') {
            const choice = elements(c).find((e) => e.localName === 'Choice');
            if (choice) await visit(choice);
            continue;
          }
          if (c.namespaceURI !== W) continue;
          switch (c.localName) {
            case 't': if (!mark.deleted) push(c.textContent, rp); if (mark.inserted) mark.inserted.text += c.textContent; break;
            case 'delText': if (mark.deleted) mark.deleted.text += c.textContent; break;
            case 'tab': if (!mark.deleted) push('\t', rp); break;
            case 'br':
              if (attr(c, 'type') === 'page') {
                if (record.text.trim() === '') record.breakBefore = true;
                else record.pageBreaks.push(record.text.length);
              } else if (!mark.deleted) push('\n', rp);
              break;
            case 'cr': if (!mark.deleted) push('\n', rp); break;
            case 'noBreakHyphen': push('-', rp); break;
            case 'fldChar': {
              const type = attr(c, 'fldCharType');
              if (type === 'begin') context.fields.push({ instr: '' });
              else if (type === 'end') { const field = context.fields.pop(); if (field) record.fields.push(field.instr.trim()); }
              break;
            }
            case 'instrText': if (context.fields.length) context.fields[context.fields.length - 1].instr += c.textContent; break;
            case 'footnoteReference': record.footnoteRefs.push(attr(c, 'id')); break;
            case 'drawing': {
              const anchor = elements(c).find((e) => e.namespaceURI === WP && e.localName === 'anchor');
              const boxes = descendants(c, W, 'txbxContent');
              const chart = descendants(c, C, 'chart')[0];
              const drawing = { floating: Boolean(anchor), textBox: boxes.length > 0, textBoxText: boxes.map((b) => b.textContent).join('\n'), chart: Boolean(chart) };
              if (chart) await readChart(attr(chart, 'id', R), relMap);
              record.drawings.push(drawing);
              break;
            }
            case 'pict': {
              const boxes = descendants(c, W, 'txbxContent');
              const shapeStyles = Array.from(c.getElementsByTagName('*')).map((e) => e.getAttribute?.('style') ?? '').join(';');
              record.drawings.push({ floating: /position:\s*absolute/u.test(shapeStyles), textBox: boxes.length > 0, textBoxText: boxes.map((b) => b.textContent).join('\n'), chart: false, vml: true });
              break;
            }
            default: break;
          }
        }
      };
      await visit(run);
    };
    const walk = async (node, mark) => {
      for (const c of elements(node)) {
        if (c.namespaceURI === MC && c.localName === 'AlternateContent') {
          const choice = elements(c).find((e) => e.localName === 'Choice');
          if (choice) await walk(choice, mark);
          continue;
        }
        if (c.namespaceURI !== W) continue;
        switch (c.localName) {
          case 'pPr': break;
          case 'r': await walkRun(c, mark); break;
          case 'ins': case 'moveTo': {
            const inserted = { author: attr(c, 'author'), text: '' };
            record.ins.push(inserted);
            await walk(c, { ...mark, inserted });
            break;
          }
          case 'del': case 'moveFrom': {
            const deleted = { author: attr(c, 'author'), text: '' };
            record.del.push(deleted);
            await walk(c, { ...mark, deleted });
            break;
          }
          case 'fldSimple': {
            record.fields.push((attr(c, 'instr') ?? '').trim());
            await walk(c, mark);
            break;
          }
          case 'bookmarkStart': record.bookmarks.push(attr(c, 'name')); break;
          case 'hyperlink': case 'smartTag': case 'customXml': case 'sdtContent': case 'sdt': case 'dir': case 'bdo': await walk(c, mark); break;
          default: break;
        }
      }
    };
    await walk(p, {});
    return record;
  };

  let tableCount = 0;
  const readBlock = async (c, location, relMap, context, withNumbering, out) => {
    if (isW(c, 'p')) out.push(await readParagraph(c, location, relMap, context, withNumbering));
    else if (isW(c, 'tbl')) {
      const table = tableCount++;
      for (const [r, row] of elements(c).filter((e) => isW(e, 'tr')).entries()) {
        for (const [k, cell] of elements(row).filter((e) => isW(e, 'tc')).entries()) {
          const first = out.length;
          await readBlocks(cell, 'table', relMap, context, withNumbering, out);
          // Row and column within the innermost table, so assertions can read a column by its header.
          for (const p of out.slice(first)) p.cell ??= { table, row: r, col: k };
        }
      }
    } else if (isW(c, 'sdt')) await readBlocks(wChild(c, 'sdtContent'), location, relMap, context, withNumbering, out);
    else if (isW(c, 'customXml')) await readBlocks(c, location, relMap, context, withNumbering, out);
    return out;
  };
  const readBlocks = async (container, location, relMap, context, withNumbering, out) => {
    for (const c of elements(container)) await readBlock(c, location, relMap, context, withNumbering, out);
    return out;
  };

  const partCache = new Map();
  const readStoryPart = async (target) => {
    if (partCache.has(target)) return partCache.get(target);
    const doc = parse(await read(target));
    const root = doc?.documentElement;
    const partRels = new Map();
    const relsName = target.replace(/^word\//u, 'word/_rels/') + '.rels';
    const partRelsDoc = parse(await read(relsName));
    for (const rel of partRelsDoc ? Array.from(partRelsDoc.getElementsByTagName('Relationship')) : []) {
      partRels.set(rel.getAttribute('Id'), { target: rel.getAttribute('Target').replace(/^\/?(word\/)?/u, 'word/'), type: rel.getAttribute('Type').split('/').pop() });
    }
    const paragraphs = root ? await readBlocks(root, 'story', partRels, { fields: [], pendingBreak: false }, false, []) : [];
    const part = { target, paragraphs, text: paragraphs.map((p) => p.text).join('\n'), fields: paragraphs.flatMap((p) => p.fields) };
    partCache.set(target, part);
    return part;
  };

  const body = descendants(parse(documentXml), W, 'body')[0];
  const context = { fields: [], pendingBreak: false };
  const paragraphs = [];
  const sectionsRaw = [];
  for (const c of elements(body)) {
    if (isW(c, 'sectPr')) { sectionsRaw.push({ sectPr: c, end: paragraphs.length }); continue; }
    const before = paragraphs.length;
    await readBlock(c, 'body', rels, context, true, paragraphs);
    for (let i = before; i < paragraphs.length; i += 1) {
      const p = paragraphs[i];
      if (p.pageBreaks.length > 0 && p.pageBreaks.every((at) => at >= p.text.trimEnd().length)) context.pendingBreak = true;
      if (p.sectPr && p.location === 'body') sectionsRaw.push({ sectPr: p.sectPr, end: i + 1 });
    }
  }
  if (sectionsRaw.length === 0) sectionsRaw.push({ sectPr: null, end: paragraphs.length });

  const sections = [];
  let start = 0;
  const inherited = { header: {}, footer: {} };
  for (const { sectPr, end } of sectionsRaw) {
    const refs = { header: { ...inherited.header }, footer: { ...inherited.footer } };
    for (const ref of elements(sectPr)) {
      const kind = isW(ref, 'headerReference') ? 'header' : isW(ref, 'footerReference') ? 'footer' : undefined;
      if (!kind) continue;
      const rel = rels.get(attr(ref, 'id', R));
      if (rel) refs[kind][attr(ref, 'type') ?? 'default'] = rel.target;
    }
    inherited.header = refs.header;
    inherited.footer = refs.footer;
    const pgSz = wChild(sectPr, 'pgSz');
    const section = {
      start,
      end,
      type: attr(wChild(sectPr, 'type'), 'val') ?? 'nextPage',
      titlePg: onOff(wChild(sectPr, 'titlePg')) ?? false,
      pageNumberStart: num(attr(wChild(sectPr, 'pgNumType'), 'start')),
      width: num(attr(pgSz, 'w')) ?? 12240,
      height: num(attr(pgSz, 'h')) ?? 15840,
      orient: attr(pgSz, 'orient') ?? 'portrait',
      columns: num(attr(wChild(sectPr, 'cols'), 'num')) ?? 1,
      header: {},
      footer: {},
    };
    for (const kind of ['header', 'footer']) for (const [type, target] of Object.entries(refs[kind])) section[kind][type] = await readStoryPart(target);
    if (start > 0 && start < paragraphs.length && ['nextPage', 'oddPage', 'evenPage'].includes(section.type)) paragraphs[start].breakBefore = true;
    sections.push(section);
    start = end;
  }
  paragraphs.forEach((p, i) => { p.section = sections.findIndex((s) => i >= s.start && i < s.end); delete p.sectPr; });

  const footnotesDoc = parse(await read('word/footnotes.xml'));
  const footnotes = new Map();
  for (const note of footnotesDoc ? descendants(footnotesDoc, W, 'footnote') : []) {
    const type = attr(note, 'type');
    if (type && type !== 'normal') continue;
    footnotes.set(attr(note, 'id'), normalizeText(descendants(note, W, 't').map((t) => t.textContent).join('')));
  }

  const settingsDoc = parse(await read('word/settings.xml'));
  const evenAndOddHeaders = Boolean(settingsDoc && onOff(descendants(settingsDoc, W, 'evenAndOddHeaders')[0]));

  const coreDoc = parse(await read('docProps/core.xml'));
  const coreText = (localName) => {
    const el = coreDoc ? Array.from(coreDoc.getElementsByTagName('*')).find((e) => e.localName === localName) : undefined;
    return el ? el.textContent.trim() : undefined;
  };

  const styleList = [...styles.byId.values()].map((style) => {
    const rp = { u: false };
    applyRPr(rp, defaultRPr);
    const pp = { tabs: [] };
    applyPPr(pp, defaultPPr);
    for (const s of styleChain(styles, style.styleId)) { applyRPr(rp, s.rPr); applyPPr(pp, s.pPr); }
    return { id: style.styleId, name: style.name, type: style.styleType, font: rp.font, sz: rp.sz, spaceAfter: pp.spaceAfter };
  });

  return {
    paragraphs,
    sections,
    evenAndOddHeaders,
    footnotes,
    core: { title: coreText('title'), creator: coreText('creator'), created: coreText('created') },
    styles: styleList,
    charts,
  };
}

// ---------------------------------------------------------------------------------------------
// Assertions. Each returns a list of named checks; a task is correct when every check passes.

const near = (value, target, slack = 36) => typeof value === 'number' && Math.abs(value - target) <= slack;
const bodyParagraphs = (f) => f.paragraphs.filter((p) => p.location !== 'story');
const nonEmpty = (f) => bodyParagraphs(f).filter((p) => p.text.trim() !== '');
const shown = (p) => normalizeText(`${p.label ? `${p.label} ` : ''}${p.text}`);
const check = (id, ok, detail = '') => ({ id, ok: Boolean(ok), detail });
const findText = (f, re) => bodyParagraphs(f).findIndex((p) => re.test(normalizeText(p.text)));
const storyText = (part) => (part ? normalizeText(part.text) : '');

/** Aligned as asked: by paragraph alignment, or by tabbing to a tab stop of that kind. */
function alignedAs(p, how) {
  if (p.props.jc === how) return true;
  return /^\t+\S/u.test(p.text) && p.props.tabs.some((t) => t.val === how);
}

/** Characters of the first occurrence of `term` (case-insensitive) in any paragraph where `predicate` holds for every character. */
function termFormatted(f, term, predicate) {
  const needle = term.toLowerCase();
  for (const p of bodyParagraphs(f)) {
    const hay = p.text.toLowerCase();
    let at = hay.indexOf(needle);
    while (at >= 0) {
      const chars = p.chars.slice(at, at + needle.length);
      if (chars.length === needle.length && chars.every((c, i) => predicate(c) || /\s/u.test(p.text[at + i]))) {
        const outside = p.chars.filter((c, i) => (i < at || i >= at + needle.length) && /\w/u.test(p.text[i]));
        return { found: true, paragraph: p, plainElsewhere: outside.some((c) => !predicate(c)) };
      }
      at = hay.indexOf(needle, at + 1);
    }
  }
  return { found: false };
}

/** Top-level numbered items with sub-items beneath the second: automatic numbering or typed numbers. */
function nestedList(f) {
  const items = nonEmpty(f);
  // Sub-items sit at a deeper list level, or (as with python-docx's "List Number 2") further indented.
  const automatic = items.filter((p) => p.numbered && p.numFmt !== 'bullet');
  for (const key of new Set(automatic.map((p) => `${p.numId}:${p.ilvl}`))) {
    const top = automatic.filter((p) => `${p.numId}:${p.ilvl}` === key);
    if (top.length < 3) continue;
    const second = items.indexOf(top[1]);
    const third = items.indexOf(top[2]);
    const subs = items.slice(second + 1, third).filter((p) => p.numbered && ((p.numId === top[1].numId && p.ilvl > top[1].ilvl) || p.props.left > top[1].props.left));
    if (subs.length >= 2) return true;
  }
  const typedTop = items.filter((p) => !p.numbered && /^\(?\d+[.)]\s/u.test(normalizeText(p.text)));
  if (typedTop.length >= 3) {
    const second = items.indexOf(typedTop[1]);
    const third = items.indexOf(typedTop[2]);
    const subs = items.slice(second + 1, third).filter((p) => (p.numbered || /^\(?([a-z]|[ivx]+|\d+\.\d+)[.)]?\s/u.test(normalizeText(p.text))) && p.props.left > typedTop[1].props.left);
    if (subs.length >= 2) return true;
  }
  return false;
}

/** Body text split into pages at forced breaks (page-break-before, page breaks, new-page sections). */
function forcedPages(f) {
  const pages = [''];
  for (const p of bodyParagraphs(f)) {
    if (p.breakBefore) pages.push('');
    let last = 0;
    for (const at of p.pageBreaks) { pages[pages.length - 1] += p.text.slice(last, at); pages.push(''); last = at; }
    pages[pages.length - 1] += `${p.text.slice(last)}\n`;
  }
  // A new-page section with no paragraphs of its own (python-docx add_section at the end) still prints a page.
  for (const s of f.sections.slice(1)) if (s.start >= s.end && ['nextPage', 'oddPage', 'evenPage'].includes(s.type)) pages.push('');
  return pages.map(normalizeText);
}

function refFields(f) {
  return bodyParagraphs(f).flatMap((p, index) => p.fields.map((instr) => ({ instr, index }))).flatMap(({ instr, index }) => {
    const match = /^REF\s+(\S+)(.*)$/iu.exec(instr);
    return match ? [{ bookmark: match[1], switches: match[2], index }] : [];
  });
}

/** The kinds of page a section has: a first page when titlePg, and even pages when the document sets evenAndOddHeaders. */
const pageKinds = (f, section) => [...(section.titlePg ? ['first'] : []), 'default', ...(f.evenAndOddHeaders ? ['even'] : [])];
const resolvedHeader = (section, kind, page) => (page === 'first' ? (section.titlePg ? section[kind].first : section[kind].default) : section[kind][page]);

export const ASSERTIONS = {
  't01-legal-heading-numbers': (f) => {
    const labels = nonEmpty(f).filter((p) => p.numbered).map((p) => normalizeText(p.label));
    const articles = labels.filter((l) => /^ARTICLE [IVXLC]+\.?$/u.test(l));
    const sections = labels.filter((l) => /^Section \d+\.\d{2}\.?$/u.test(l));
    return [
      check('articles numbered ARTICLE I, II, III automatically', ['ARTICLE I', 'ARTICLE II', 'ARTICLE III'].every((a) => articles.some((l) => l.replace(/\.$/u, '') === a)), articles.join(', ')),
      check('sections numbered Section 1.01, 2.01, 3.01 automatically', ['Section 1.01', 'Section 2.01', 'Section 3.01'].every((s) => sections.some((l) => l.replace(/\.$/u, '') === s)), sections.join(', ')),
    ];
  },
  't02-nested-numbered-obligations': (f) => [check('three numbered items with two sub-items under the second', nestedList(f))],
  't03-run-in-section-headings': (f) => {
    const runIn = nonEmpty(f).filter((p) => p.numbered && /^\d+\.\d+\.?$/u.test(normalizeText(p.label)) && /^[A-Z][\w ,&'-]{0,40}\.\s+\S/u.test(normalizeText(p.text)));
    return [check('two automatically numbered sections (n.nn) whose heading runs in to the text', runIn.length >= 2, runIn.map(shown).join(' | ').slice(0, 200))];
  },
  't04-cross-reference': (f) => {
    const paragraphs = bodyParagraphs(f);
    const refs = refFields(f).filter((ref) => /\\[nrw]/iu.test(ref.switches));
    // The Termination section runs from its numbered heading to the next sibling section heading.
    const sectionHead = (p) => p.numbered || /^(?:(?:section|article)\s+)?\d+(?:\.\d+)*[.)]?\s/iu.test(normalizeText(p.text));
    const startsWith = (p, word) => new RegExp(`^(?:(?:section|article)\\s+)?(?:[\\dA-Z.()]+\\s+)?${word}\\b`, 'iu').test(normalizeText(p.text));
    const start = paragraphs.findIndex((p) => sectionHead(p) && startsWith(p, 'termination'));
    const head = paragraphs[start];
    const sibling = (p) => p !== head && (head.numbered ? p.numbered && p.lvlText === head.lvlText && p.numFmt === head.numFmt : sectionHead(p) && p.styleId === head.styleId);
    const end = start < 0 ? -1 : paragraphs.findIndex((p, i) => i > start && sibling(p));
    const inTermination = (ref) => start >= 0 && ref.index >= start && (end < 0 || ref.index < end);
    const good = refs.filter((ref) => {
      const target = paragraphs.find((p) => p.bookmarks.includes(ref.bookmark));
      return inTermination(ref) && target && target.numbered && /payment/iu.test(target.text);
    });
    return [
      check('a REF field that shows a paragraph number (\\n, \\r or \\w)', refs.length > 0, refFields(f).map((r) => `REF ${r.bookmark}${r.switches}`).join('; ')),
      check('the field sits in the Termination section and points at a bookmark on the numbered Payment section', good.length > 0, start < 0 ? 'no numbered Termination section' : `Termination at ${start}, refs at ${refs.map((r) => r.index).join(', ')}`),
    ];
  },
  't05-right-aligned-address': (f) => {
    const items = nonEmpty(f);
    let best = 0;
    let run = 0;
    let after = false;
    items.forEach((p, i) => {
      if (alignedAs(p, 'right')) {
        run += p.text.trim().split('\n').filter((l) => l.trim()).length;
        if (run >= 3 && items.slice(i + 1).some((q) => !alignedAs(q, 'right') && q.text.trim().length >= 20)) after = true;
        best = Math.max(best, run);
      } else run = 0;
    });
    return [check('three right-aligned address lines', best >= 3, `${best} lines`), check('an ordinary body paragraph after them', after)];
  },
  't06-centered-caption-left-paragraph': (f) => {
    const paragraphs = bodyParagraphs(f);
    const at = paragraphs.findIndex((p) => normalizeText(p.text).toUpperCase().includes('ACTION BY UNANIMOUS WRITTEN CONSENT OF THE BOARD OF DIRECTORS'));
    const rest = at < 0 ? [] : paragraphs.slice(at + 1).filter((p) => normalizeText(p.text).length >= 40);
    const resolution = rest.find((p) => /resolved/iu.test(p.text)) ?? rest[0];
    return [
      check('the caption is centred', at >= 0 && alignedAs(paragraphs[at], 'center'), at < 0 ? 'caption not found' : paragraphs[at].props.jc),
      check('the resolution paragraph is aligned left', resolution?.props.jc === 'left', resolution ? resolution.props.jc : 'no paragraph after the caption'),
    ];
  },
  't07-block-indented-quote': (f) => {
    const items = nonEmpty(f);
    const hit = items.findIndex((p, i) => i > 0 && near(p.props.left, 1440) && !p.props.hanging && !p.numbered && normalizeText(p.text).length >= 20 && items.slice(0, i).some((q) => (q.props.left ?? 0) < 720));
    return [check('a paragraph indented one inch from the left, after an unindented introduction', hit >= 0, items.map((p) => p.props.left).join(','))];
  },
  't08-first-line-indent-recitals': (f) => {
    const recitals = nonEmpty(f).filter((p) => /^WHEREAS\b/iu.test(normalizeText(p.text)));
    const good = recitals.filter((p) => near(p.props.firstLine, 720) && !p.props.hanging);
    return [check('three WHEREAS paragraphs with a half-inch first-line indent', good.length >= 3, `${good.length} of ${recitals.length}`)];
  },
  't09-hanging-indent-definitions': (f) => {
    const good = nonEmpty(f).filter((p) => near(p.props.hanging, 720) && (near(p.props.left, 1440) || near(p.props.left, 2160)));
    return [check('three paragraphs at one inch with a half-inch hanging indent', good.length >= 3, `${good.length}; ${nonEmpty(f).map((p) => `${p.props.left}/${p.props.hanging}`).join(',')}`)];
  },
  't10-keep-with-signature': (f) => {
    const paragraphs = bodyParagraphs(f);
    const at = findText(f, /IN WITNESS WHEREOF/iu);
    const name = paragraphs.findIndex((p, i) => i > at && /Jane Doe/u.test(p.text));
    let last = paragraphs.length - 1;
    while (last > 0 && paragraphs[last].text.trim() === '') last -= 1;
    const chain = at < 0 ? [] : paragraphs.slice(at, last);
    return [
      check('a signature block for Jane Doe follows the sentence', at >= 0 && name > at),
      check('the sentence and every following paragraph but the last keep with the next', at >= 0 && chain.length > 0 && chain.every((p) => p.props.keepNext), chain.map((p) => (p.props.keepNext ? 'K' : '-')).join('')),
    ];
  },
  't11-keep-lines-together': (f) => {
    const candidates = nonEmpty(f).filter((p) => (normalizeText(p.text).match(/[.!?](\s|$)/gu) ?? []).length >= 4);
    return [check('a paragraph of four or more sentences kept on one page', candidates.some((p) => p.props.keepLines), `${candidates.length} long paragraph(s)`)];
  },
  't12-signature-page': (f) => {
    const pages = forcedPages(f);
    const start = pages.findIndex((page, k) => k > 0 && /Jane Doe/u.test(pages.slice(k).join(' ')) && !/Jane Doe|John Smith/u.test(pages.slice(0, k).join(' ')) && pages.slice(0, k).join(' ').replace(/\W/gu, '').length >= 30);
    const signaturePages = start < 0 ? '' : pages.slice(start).join(' ');
    const dates = (signaturePages.match(/December 1, 2026|1 December 2026|12\/01\/2026|12\/1\/2026|2026-12-01/gu) ?? []).length;
    return [
      check('the signature blocks start on a new page after the final clause', start > 0, `${pages.length} forced page(s)`),
      check('blocks for Jane Doe and John Smith, each dated December 1, 2026', /Jane Doe/u.test(signaturePages) && /John Smith/u.test(signaturePages) && dates >= 2, `${dates} date(s)`),
    ];
  },
  't13-restrictive-legend': (f) => {
    const items = nonEmpty(f);
    const at = items.findIndex((p) => /Securities Act of 1933/iu.test(normalizeText(p.text)));
    const legend = items[at];
    const bodyBefore = items.slice(0, Math.max(at, 0)).reverse().find((p) => normalizeText(p.text).length >= 20 && !/Securities Act/iu.test(p.text));
    const reference = bodyBefore?.props ?? { jc: 'left', left: 0, right: 0, spaceBefore: 0, border: false, shaded: false };
    const caps = (p) => p.chars.filter((c, i) => /[a-z]/iu.test(p.text[i])).every((c, i) => c.caps) || normalizeText(p.text) === normalizeText(p.text).toUpperCase();
    const style = (p) => ({ b: p.chars.some((c) => c.b) && p.chars.filter((c, i) => /\w/u.test(p.text[i])).every((c) => c.b), i: p.chars.filter((c, i) => /\w/u.test(p.text[i])).every((c) => c.i) });
    const apart = legend && (
      legend.props.jc !== reference.jc
      || legend.props.left - (reference.left ?? 0) >= 360
      || legend.props.right - (reference.right ?? 0) >= 360
      || (legend.props.border && !reference.border)
      || (legend.props.shaded && !reference.shaded)
      || legend.props.spaceBefore - (reference.spaceBefore ?? 0) >= 120
      || (legend.location === 'table' && bodyBefore?.location !== 'table')
      || (caps(legend) && !(bodyBefore && caps(bodyBefore)))
      || (style(legend).b && !(bodyBefore && style(bodyBefore).b))
      || (style(legend).i && !(bodyBefore && style(bodyBefore).i)));
    const words = legend ? normalizeText(legend.text) : '';
    // Dotted abbreviations ("U.S.") are not sentence ends: drop their periods before reading clauses.
    const plain = words.replace(/\b(?:[A-Za-z]\.){2,}/gu, (m) => m.replace(/\./gu, ''));
    // The legend must restrict transfer ("may not be sold or transferred ... without registration or
    // an exemption"), with registration or an exemption as alternative ways out. Merely mentioning transfer
    // and exemption is not enough: "may be freely transferred", "even if an exemption applies", "without
    // both registration and an exemption" and "only if an exemption is available" fail.
    const restricts = (/(?:\b(?:may|shall|can|will|must)\s+not|\bcannot|\bno)\b[^.;]{0,120}?\b(?:transfer\w*|sold|sale|sell|offered|pledged|hypothecated|assigned|disposed)\b/iu.test(plain)
        || /\b(?:transfer\w*|sale|sales|resale\w*|disposition\w*)\b[^.;]{0,60}?\b(?:is|are)\s+(?:prohibited|restricted|not permitted)\b/iu.test(plain)
        // "may be transferred only if registered or exempt", "may only be sold upon registration or an exemption"
        || /\b(?:transfer\w*|sold|sale|sell|offered|pledged|hypothecated|assigned|disposed)\b[^.;]{0,80}?\bonly\s+(?:if|upon|when|after|pursuant to|in compliance with)\b/iu.test(plain)
        || /\bonly\s+be\s+(?:transfer\w*|sold|offered|pledged|hypothecated|assigned|disposed)\b[^.;]{0,40}?\b(?:if|upon|when|after|pursuant to|in compliance with)\b/iu.test(plain))
      // An exemption must be a way out of the restriction, not something the legend sets aside.
      && [...plain.matchAll(/\b(?:without|absent|in the absence of|unless|except|other than|only\s+(?:if|upon|when|after|pursuant to|in compliance with)|only\s+be\s+\w+\s+(?:if|upon|when|after|pursuant to|in compliance with))\b([^.;]{0,160}?)\bexempt\w*/giu)].some((m) => {
        // The whole clause, to the end of its sentence, so either order of the alternatives is seen.
        const clause = plain.slice(m.index).split(/[.;]/u)[0];
        // Registration and an exemption are alternatives, in either order: "registration or an exemption",
        // "an exemption applies or the shares are registered". Not "both ... and", and not an exemption
        // alone ("an exemption from registration" names registration without offering it).
        return !/regardless|notwithstanding|even if|whether or not|irrespective|\bboth\b/iu.test(clause)
          && (/\bregist\w*\b.*?\bor\b.*?\bexempt/iu.test(clause) || /\bexempt\w*\b(?!\s+from\s+regist).*?\bor\b.*?\bregist/iu.test(clause));
      })
      && !/\bfreely\b|\beven if\b|\bregardless\b/iu.test(plain);
    return [
      check('the document ends with the Securities Act legend', at >= 0 && at >= items.length - 2),
      check('the legend says the shares are not registered and may not be transferred without registration or an exemption', /not (been )?registered/iu.test(plain) && restricts && /exempt\w*/iu.test(plain), words.slice(0, 160)),
      check('the legend is set apart from the body text (alignment, indent, border, shading, spacing, a box, capitals, bold or italic)', apart),
    ];
  },
  't14-header-and-page-of-total': (f) => {
    const pages = f.sections.flatMap((s) => pageKinds(f, s).map((page) => ({ s, page })));
    const headerOk = pages.every(({ s, page }) => (resolvedHeader(s, 'header', page)?.paragraphs ?? []).some((p) => normalizeText(p.text).includes('Privileged & Confidential') && alignedAs(p, 'right')));
    const footerOk = pages.every(({ s, page }) => (resolvedHeader(s, 'footer', page)?.paragraphs ?? []).some((p) => {
      const names = p.fields.map((instr) => instr.split(/\s+/u)[0].toUpperCase());
      return names.includes('PAGE') && (names.includes('NUMPAGES') || names.includes('SECTIONPAGES')) && /Page\b.*\bof\b/iu.test(p.text) && alignedAs(p, 'center');
    }));
    return [
      check('every page has the header Privileged & Confidential at the top right', headerOk, storyText(f.sections[0]?.header.default)),
      check('every footer shows Page N of M, centred, with PAGE and NUMPAGES fields', footerOk, (f.sections[0]?.footer.default?.fields ?? []).join('; ')),
    ];
  },
  't15-no-header-on-first-page': (f) => {
    const first = f.sections[0];
    const want = 'Draft - Subject to Review';
    const running = f.sections.flatMap((s, i) => pageKinds(f, s).filter((page) => !(i === 0 && page === 'first')).map((page) => resolvedHeader(s, 'header', page)));
    return [
      // Every page after the first: odd pages, even pages when set, and the pages of later sections.
      check('the running header reads Draft - Subject to Review', running.length > 0 && running.every((part) => storyText(part).includes(want)), running.map((part) => `"${storyText(part)}"`).join(' / ')),
      check('the first page has its own empty header', Boolean(first?.titlePg) && storyText(first?.header.first) === '', `titlePg=${first?.titlePg}, first="${storyText(first?.header.first)}"`),
    ];
  },
  't16-exhibit-restarts-numbering': (f) => {
    const paragraphs = bodyParagraphs(f);
    const at = paragraphs.findIndex((p) => /^Exhibit A\b/iu.test(normalizeText(shown(p))));
    const exhibit = at < 0 ? undefined : f.sections[paragraphs[at].section];
    const main = f.sections[0];
    const pageField = (part) => (part?.fields ?? []).some((instr) => /^PAGE\b/iu.test(instr));
    // The agreement's footers on odd, even and first pages; a cover-page footer may be blank, but not wrong.
    const agreementSections = exhibit && f.sections.indexOf(exhibit) > 0 ? f.sections.slice(0, f.sections.indexOf(exhibit)) : [main].filter(Boolean);
    const agreementFooters = agreementSections.flatMap((s) => pageKinds(f, s).map((page) => ({ page, part: resolvedHeader(s, 'footer', page) })))
      .filter(({ page, part }) => page !== 'first' || storyText(part) !== '' || (part?.fields ?? []).length > 0).map(({ part }) => part);
    const exhibitFooters = exhibit ? pageKinds(f, exhibit).map((page) => resolvedHeader(exhibit, 'footer', page)) : [];
    const exhibitPages = paragraphs.slice(exhibit?.start ?? 0, at + 1).some((p) => p.breakBefore || p.pageBreaks.length > 0) || (exhibit && exhibit.start > 0 && ['nextPage', 'oddPage', 'evenPage'].includes(exhibit.type));
    return [
      check('the agreement footers (odd, even, and a first page that is not blank) have a page number', agreementFooters.length > 0 && agreementFooters.every((part) => pageField(part) && !storyText(part).includes('Exhibit A')), agreementFooters.map((part) => `"${storyText(part)}"`).join(' / ')),
      check('Exhibit A is its own section, starting on a new page', Boolean(exhibit) && f.sections.indexOf(exhibit) > 0 && exhibitPages),
      check('every exhibit footer (first, odd and even pages) reads Exhibit A and shows a page number', exhibitFooters.length > 0 && exhibitFooters.every((part) => storyText(part).includes('Exhibit A') && pageField(part)), exhibitFooters.map((part) => `"${storyText(part)}"`).join(' / ')),
      check('the exhibit page numbers restart at 1', exhibit?.pageNumberStart === 1),
    ];
  },
  't17-underlined-defined-terms': (f) => {
    const results = ['Effective Date', 'Purchase Price'].map((term) => termFormatted(f, term, (c) => c.u));
    return [
      check('Effective Date and Purchase Price are underlined', results.every((r) => r.found)),
      check('not the whole paragraph is underlined', results.every((r) => r.found && r.plainElsewhere)),
    ];
  },
  't18-small-caps-party-names': (f) => {
    const results = ['Acme Holdings', 'Beta Capital'].map((term) => termFormatted(f, term, (c) => c.smallCaps));
    return [
      check('Acme Holdings and Beta Capital are in small capitals', results.every((r) => r.found)),
      check('not the whole paragraph is in small capitals', results.every((r) => r.found && r.plainElsewhere)),
    ];
  },
  't19-footnoted-citations': (f) => {
    const refs = bodyParagraphs(f).flatMap((p) => p.footnoteRefs);
    const citations = [...new Set(refs.map((id) => f.footnotes.get(id)).filter((text) => text && /\sv\.?\s/u.test(text)))];
    return [check('two footnotes, each citing a case (X v. Y)', citations.length >= 2, `${refs.length} reference(s)`)];
  },
  't20-document-properties': (f) => [
    check('title property is Mutual Non-Disclosure Agreement', f.core.title === 'Mutual Non-Disclosure Agreement', f.core.title),
    check('author property is Jane Roe', f.core.creator === 'Jane Roe', f.core.creator),
    check('created on 1 December 2026', (f.core.created ?? '').startsWith('2026-12-01'), f.core.created),
  ],
  'o01-floating-text-box': (f) => {
    const boxes = bodyParagraphs(f).flatMap((p) => p.drawings).filter((d) => d.textBox);
    return [check('a floating text box holding Filed under seal', boxes.some((d) => d.floating && /filed under seal/iu.test(d.textBoxText)), `${boxes.length} text box(es)`)];
  },
  'o02-custom-paragraph-style': (f) => {
    const style = f.styles.find((s) => s.type === 'paragraph' && normalizeText(s.name ?? '').toLowerCase() === 'clause body');
    const used = style ? nonEmpty(f).filter((p) => p.styleId === style.id).length : 0;
    return [
      check('a paragraph style named Clause Body: Georgia, 11 pt, 6 pt after', Boolean(style) && style.font === 'Georgia' && style.sz === 22 && near(style.spaceAfter, 120, 1), style ? `${style.font} ${style.sz} ${style.spaceAfter}` : 'no such style'),
      check('two paragraphs use it', used >= 2, `${used}`),
    ];
  },
  'o03-embedded-chart': (f) => {
    const labels = (list) => (list ?? []).map((x) => normalizeText(String(x)).toUpperCase()).join(',');
    const isQuarters = (s) => s.values.join(',') === '10,12,15,18' && labels(s.categories) === 'Q1,Q2,Q3,Q4';
    const chart = f.charts.find((c) => c.series.some(isQuarters));
    // The workbook Word opens to edit the chart holds the same numbers the chart shows.
    const workbookOk = Boolean(chart) && chart.embeddedWorkbook && chart.series.filter(isQuarters).some((s) => (s.workbookValues ?? []).join(',') === '10,12,15,18' && labels(s.workbookCategories) === 'Q1,Q2,Q3,Q4');
    const describe = f.charts.map((c) => `${c.types.join('/')} ${c.barDir}: ${c.series.map((s) => s.categories.map((x, i) => `${x}=${s.values[i]}`).join(',')).join(' | ')}${c.embeddedWorkbook ? ' +workbook' : ''}`).join('; ');
    return [
      check('a revenue summary sentence', nonEmpty(f).some((p) => p.location === 'body' && /revenue/iu.test(p.text) && normalizeText(p.text).split(' ').length >= 4)),
      check('a native chart with Q1 10, Q2 12, Q3 15 and Q4 18 in order', Boolean(chart), describe),
      check('a column chart (vertical bars)', Boolean(chart) && chart.types.includes('barChart') && chart.barDir === 'col'),
      check('its data is an embedded workbook whose cells hold the chart data, so Word can edit it', workbookOk),
    ];
  },
  'o04-tracked-change': (f) => {
    const hit = bodyParagraphs(f).find((p) => p.del.some((d) => d.author === 'Jane Roe' && d.text.includes('30')) && p.ins.some((i) => i.author === 'Jane Roe' && i.text.includes('45')));
    return [check('a tracked deletion of 30 and insertion of 45 by Jane Roe', Boolean(hit) && /within 45 days/u.test(normalizeText(hit.text)))];
  },
  'o05-landscape-page': (f) => {
    const landscape = (section) => Boolean(section) && near(section.width, 15840, 72) && near(section.height, 12240, 72);
    const tableParagraphs = bodyParagraphs(f).filter((p) => p.location === 'table');
    // The schedule itself sits on the landscape page: the section holding the table.
    const s = f.sections[tableParagraphs[0]?.section ?? f.sections.length - 1];
    // Count dates and amounts per table: the schedule is one table holding at least two of each.
    const isDate = (t) => /\b(19|20)\d{2}\b|\b\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}\b|\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.? \d/iu.test(t);
    const tally = (paragraphs) => {
      // An amount is money-shaped, or any number in a column whose header names an amount or currency.
      const amountColumns = new Set(paragraphs.filter((p) => p.cell?.row === 0 && /amount|payment|sum|[$€£]|\b(USD|EUR|GBP)\b/iu.test(p.text)).map((p) => p.cell.col));
      const amounts = paragraphs.filter((p) => {
        const t = normalizeText(p.text);
        return /[$€£]\s?\d|\b\d{1,3}(,\d{3})+(\.\d+)?\b|\b\d+\.\d{2}\b/u.test(t) || (p.cell?.row > 0 && amountColumns.has(p.cell.col) && /^[$€£]?\s?\d[\d,]*(\.\d+)?(\s?(USD|EUR|GBP))?$/u.test(t));
      }).length;
      return { dates: paragraphs.filter((p) => isDate(normalizeText(p.text))).length, amounts };
    };
    const tables = [...new Set(tableParagraphs.map((p) => p.cell?.table))].map((id) => tally(tableParagraphs.filter((p) => p.cell?.table === id)));
    const best = tables.find((t) => t.dates >= 2 && t.amounts >= 2) ?? tables[0] ?? { dates: 0, amounts: 0 };
    const { dates, amounts } = best;
    // The title names the schedule: a short, title-like paragraph before the table on that page, not a sentence.
    const body = bodyParagraphs(f);
    const firstCell = body.findIndex((p) => p.location === 'table');
    const title = body.slice(0, Math.max(firstCell, 0)).some((p) => {
      const t = normalizeText(p.text);
      const titleLike = /title|heading/iu.test(p.styleId ?? '') || (t.split(' ').length <= 8 && !/[.:;,]$/u.test(t));
      return p.location === 'body' && /schedule|payment/iu.test(t) && titleLike && f.sections[p.section] === s;
    });
    const pages = forcedPages(f).length;
    return [
      check('the schedule is on a landscape page, 11 in wide by 8.5 in tall', landscape(s), s ? `${s.width}x${s.height} ${s.orient}` : 'no section'),
      check('a title naming the schedule, and a table of at least two dates and two amounts, on that page', title && tableParagraphs.length > 0 && tableParagraphs.every((p) => f.sections[p.section] === s) && dates >= 2 && amounts >= 2, `${dates} date cell(s), ${amounts} amount cell(s)`),
      check('one page: no page break or new-page section forces a second page', pages === 1, `${pages} page(s) at forced breaks`),
    ];
  },
};

/** Grade one DOCX against its task. `checks` lists every named check; `correct` is true when all pass. */
export async function gradeDocx(buffer, taskId) {
  const assertion = ASSERTIONS[taskId];
  if (!assertion) throw new Error(`No assertions for ${taskId}`);
  let facts;
  try {
    facts = await readDocxFacts(buffer);
  } catch (error) {
    return { readable: false, correct: false, checks: [], error: error instanceof Error ? error.message : String(error) };
  }
  const checks = assertion(facts);
  return { readable: true, correct: checks.every((c) => c.ok), checks };
}

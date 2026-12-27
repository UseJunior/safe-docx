/**
 * Deterministic grading for the clean-room editing eval (#1649).
 *
 * Everything is read through @usejunior/docx-core: DocxZip for the package,
 * parseXml for parts, the library's own acceptChanges/rejectChanges to build
 * the accepted and rejected views, and getParagraphRuns/getParagraphText for
 * visible text. No pixel scoring and no LLM judge.
 *
 * A document is reduced to a "snapshot": for the accepted and the rejected
 * view, the body paragraphs (tables included, in document order) and the
 * header/footer paragraphs, each with its text, style, direct numbering,
 * hyperlinks and a formatting signature; plus the list of tracked revisions
 * as found in the file. A task's assertions compare the input snapshot with
 * the output snapshot. See README.md for what each assertion means.
 */
import { readFileSync } from 'node:fs';
import { DocxZip, parseXml, getParagraphRuns, getParagraphText } from '@usejunior/docx-core';
import { acceptChanges, rejectChanges } from '@usejunior/docx-core/testing';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const W14 = 'http://schemas.microsoft.com/office/word/2010/wordml';
const PKG_RELS = 'http://schemas.openxmlformats.org/package/2006/relationships';

/** Revision elements whose presence is a tracked change, as found in the file. */
const REVISION_NAMES = new Set(['ins', 'del', 'moveFrom', 'moveTo', 'rPrChange', 'pPrChange', 'sectPrChange', 'tblPrChange', 'trPrChange', 'tcPrChange', 'tblGridChange', 'numberingChange', 'cellIns', 'cellDel', 'cellMerge']);
/** Children that never count toward a formatting signature. */
// An empty property element (<w:pPr/>, <w:rPr/>) means the same as none.
const emptyAsNone = (sig) => (/^\w+\[\]\(\)$/u.test(sig) ? '' : sig);
const SIGNATURE_SKIP = new Set(['rPrChange', 'pPrChange', 'sectPr', 'rPr', 'ins', 'del', 'moveFrom', 'moveTo']);

// ── XML helpers ─────────────────────────────────────────────────────────

function children(el, localName) {
  const out = [];
  for (let n = el?.firstChild; n; n = n.nextSibling) {
    if (n.nodeType === 1 && n.namespaceURI === W && (!localName || n.localName === localName)) out.push(n);
  }
  return out;
}
const child = (el, localName) => children(el, localName)[0];
const wAttr = (el, name) => (el ? el.getAttributeNS(W, name) || el.getAttribute(`w:${name}`) || null : null);

/**
 * Canonical form of a property element: local names, attributes sorted, rsid
 * and w14 attributes dropped, revision children skipped. Independent of
 * namespace prefixes and attribute order, so lxml and xmldom serializations
 * of the same properties compare equal.
 */
export function canonical(el, skip = SIGNATURE_SKIP) {
  if (!el) return '';
  const attrs = [];
  for (let i = 0; i < el.attributes.length; i += 1) {
    const a = el.attributes.item(i);
    if (a.name === 'xmlns' || a.prefix === 'xmlns') continue;
    if (a.namespaceURI === W14 || /^rsid/i.test(a.localName ?? a.name)) continue;
    attrs.push(`${a.localName ?? a.name}=${a.value}`);
  }
  attrs.sort();
  const kids = [];
  for (let n = el.firstChild; n; n = n.nextSibling) {
    if (n.nodeType !== 1 || skip.has(n.localName)) continue;
    if (/^rsid/i.test(n.localName)) continue;
    kids.push(canonical(n, skip));
  }
  kids.sort();
  return `${el.localName}[${attrs.join(',')}](${kids.join('')})`;
}

function ancestor(el, localName, stop) {
  for (let n = el.parentNode; n && n !== stop; n = n.parentNode) {
    if (n.nodeType === 1 && n.namespaceURI === W && n.localName === localName) return n;
  }
  return null;
}

// ── Package reading ─────────────────────────────────────────────────────

function parseRels(xml) {
  const map = new Map();
  if (!xml) return map;
  const doc = parseXml(xml);
  const rels = doc.getElementsByTagNameNS(PKG_RELS, 'Relationship');
  for (let i = 0; i < rels.length; i += 1) {
    const r = rels.item(i);
    map.set(r.getAttribute('Id'), { type: r.getAttribute('Type') ?? '', target: r.getAttribute('Target') ?? '', mode: r.getAttribute('TargetMode') ?? '' });
  }
  return map;
}

function relsPathFor(partPath) {
  const slash = partPath.lastIndexOf('/');
  return `${partPath.slice(0, slash)}/_rels/${partPath.slice(slash + 1)}.rels`;
}

/** Header/footer parts referenced from word/document.xml's relationships, sorted by kind then name. */
function headerFooterParts(docRels) {
  const out = [];
  for (const rel of docRels.values()) {
    const kind = rel.type.endsWith('/header') ? 'header' : rel.type.endsWith('/footer') ? 'footer' : null;
    if (!kind) continue;
    const target = rel.target.replace(/^\//, '');
    out.push({ kind, path: target.startsWith('word/') ? target : `word/${target}` });
  }
  const seen = new Set();
  return out.filter((p) => !seen.has(p.path) && seen.add(p.path)).sort((a, b) => a.kind.localeCompare(b.kind) || a.path.localeCompare(b.path, 'en', { numeric: true }));
}

// ── Paragraph records ───────────────────────────────────────────────────

function paragraphRecord(p, rels, root) {
  const pPr = child(p, 'pPr');
  const numPr = child(pPr, 'numPr');
  const segments = [];
  const links = [];
  for (const run of getParagraphRuns(p)) {
    const rPr = emptyAsNone(canonical(child(run.r, 'rPr')));
    const link = ancestor(run.r, 'hyperlink', p);
    let target = null;
    if (link) {
      const rid = link.getAttributeNS(R, 'id') || link.getAttribute('r:id');
      target = rid ? (rels.get(rid)?.target ?? `missing:${rid}`) : `#${wAttr(link, 'anchor') ?? ''}`;
    } else if (run.isFieldResult && /HYPERLINK/.test(run.fieldInstruction ?? '')) {
      target = (run.fieldInstruction.match(/HYPERLINK\s+"([^"]*)"/) ?? [])[1] ?? 'field';
    }
    const last = segments.at(-1);
    if (last && last.rPr === rPr && last.link === target) last.text += run.text;
    else segments.push({ rPr, link: target, text: run.text });
  }
  for (const s of segments) {
    if (s.link === null) continue;
    const last = links.at(-1);
    if (last && last.url === s.link) last.text += s.text;
    else links.push({ url: s.link, text: s.text });
  }
  const numId = wAttr(child(numPr, 'numId'), 'val');
  const ilvl = wAttr(child(numPr, 'ilvl'), 'val');
  return {
    text: getParagraphText(p),
    style: wAttr(child(pPr, 'pStyle'), 'val'),
    numId,
    ilvl,
    inTable: Boolean(ancestor(p, 'tc', root)),
    links,
    // pPr minus its revision, rPr (paragraph mark) and sectPr children; then the run segments.
    fmt: JSON.stringify([emptyAsNone(canonical(pPr)), segments.map((s) => [s.rPr, s.link, s.text])]),
  };
}

function bodyOf(doc) {
  return doc.getElementsByTagNameNS(W, 'body').item(0) ?? doc.documentElement;
}

function paragraphsOf(doc, rels) {
  const root = bodyOf(doc);
  const ps = root.getElementsByTagNameNS(W, 'p');
  const out = [];
  for (let i = 0; i < ps.length; i += 1) out.push(paragraphRecord(ps.item(i), rels, root));
  return out;
}

/** Top-level tables (accepted view): rows of cell texts (paragraphs joined by newline). */
function tablesOf(doc) {
  const out = [];
  const tbls = bodyOf(doc).getElementsByTagNameNS(W, 'tbl');
  for (let i = 0; i < tbls.length; i += 1) {
    const tbl = tbls.item(i);
    const rows = [];
    // Rows may sit directly under w:tbl or inside sdt/customXml wrappers.
    const trs = tbl.getElementsByTagNameNS(W, 'tr');
    for (let j = 0; j < trs.length; j += 1) {
      const tr = trs.item(j);
      if (ancestor(tr, 'tbl', null) !== tbl) continue;
      const cells = [];
      for (const tc of tr.getElementsByTagNameNS(W, 'tc') ? Array.from(tr.getElementsByTagNameNS(W, 'tc')) : []) {
        if (ancestor(tc, 'tr', null) !== tr) continue;
        cells.push(Array.from(tc.getElementsByTagNameNS(W, 'p')).filter((p) => ancestor(p, 'tc', null) === tc).map(getParagraphText).join('\n'));
      }
      rows.push(cells);
    }
    out.push(rows);
  }
  return out;
}

/** Tracked revisions as found in a part: type, author, inserted/deleted text, enclosing paragraph text. */
function revisionsOf(doc, story) {
  const out = [];
  // Occurrence of each paragraph among same-text paragraphs in this part, so
  // revisions in two paragraphs with identical text (often empty) stay apart.
  const occurrence = new Map();
  const seen = new Map();
  const paras = doc.getElementsByTagNameNS(W, 'p');
  for (let i = 0; i < paras.length; i += 1) {
    const text = getParagraphText(paras.item(i));
    const k = seen.get(text) ?? 0;
    occurrence.set(paras.item(i), k);
    seen.set(text, k + 1);
  }
  const walk = (node) => {
    for (let n = node.firstChild; n; n = n.nextSibling) {
      if (n.nodeType !== 1) continue;
      if (n.namespaceURI === W && REVISION_NAMES.has(n.localName)) {
        let text = '';
        if (['ins', 'del', 'moveFrom', 'moveTo'].includes(n.localName)) {
          const ts = n.getElementsByTagNameNS(W, n.localName === 'del' || n.localName === 'moveFrom' ? 'delText' : 't');
          for (let i = 0; i < ts.length; i += 1) text += ts.item(i).textContent ?? '';
          if (n.localName === 'moveFrom') {
            const plain = n.getElementsByTagNameNS(W, 't');
            for (let i = 0; i < plain.length; i += 1) text += plain.item(i).textContent ?? '';
          }
        }
        const p = n.localName === 'p' ? n : ancestor(n, 'p', null);
        const inMark = Boolean(ancestor(n, 'rPr', null) && ancestor(n, 'pPr', null));
        const inRow = Boolean(ancestor(n, 'trPr', null));
        out.push({
          story,
          type: inMark ? `mark-${n.localName}` : inRow ? `row-${n.localName}` : n.localName,
          author: wAttr(n, 'author') ?? '',
          id: wAttr(n, 'id'),
          text,
          para: p ? getParagraphText(p) : '',
          occurrence: p ? occurrence.get(p) ?? 0 : 0,
        });
      }
      walk(n);
    }
  };
  walk(doc);
  return out;
}

/**
 * Snapshot of one .docx: accepted and rejected views of the body and the
 * header/footer stories, top-level tables (accepted), and raw revisions.
 */
export async function snapshot(buffer) {
  const zip = await DocxZip.load(buffer);
  const documentXml = await zip.readText('word/document.xml');
  const rels = parseRels(await zip.readTextOrNull('word/_rels/document.xml.rels'));
  const views = { accepted: {}, rejected: {} };
  const revisions = revisionsOf(parseXml(documentXml), 'body');
  for (const [mode, resolve] of [['accepted', acceptChanges], ['rejected', rejectChanges]]) {
    const doc = parseXml(documentXml);
    resolve(doc);
    views[mode].body = paragraphsOf(doc, rels);
    if (mode === 'accepted') views.tables = tablesOf(doc);
    views[mode].hf = [];
  }
  for (const part of headerFooterParts(rels)) {
    const xml = await zip.readTextOrNull(part.path);
    if (!xml) continue;
    const partRels = parseRels(await zip.readTextOrNull(relsPathFor(part.path)));
    revisions.push(...revisionsOf(parseXml(xml), `${part.kind}:${part.path}`));
    for (const [mode, resolve] of [['accepted', acceptChanges], ['rejected', rejectChanges]]) {
      const doc = parseXml(xml);
      resolve(doc);
      for (const rec of paragraphsOf(doc, partRels)) views[mode].hf.push({ ...rec, kind: part.kind, part: part.path });
    }
  }
  return { accepted: views.accepted, rejected: views.rejected, tables: views.tables, revisions };
}

export async function snapshotFile(file) {
  return snapshot(readFileSync(file));
}

// ── Diffing ─────────────────────────────────────────────────────────────

/** LCS alignment of two string arrays. Returns matched index pairs and the unmatched indices of each side. */
export function align(a, b) {
  const n = a.length;
  const m = b.length;
  // Trim a common prefix and suffix first: most of a document is unchanged.
  let pre = 0;
  while (pre < n && pre < m && a[pre] === b[pre]) pre += 1;
  let suf = 0;
  while (suf < n - pre && suf < m - pre && a[n - 1 - suf] === b[m - 1 - suf]) suf += 1;
  const A = a.slice(pre, n - suf);
  const B = b.slice(pre, m - suf);
  const rows = A.length + 1;
  const cols = B.length + 1;
  const dp = new Uint32Array(rows * cols);
  for (let i = A.length - 1; i >= 0; i -= 1) {
    for (let j = B.length - 1; j >= 0; j -= 1) {
      dp[i * cols + j] = A[i] === B[j] ? dp[(i + 1) * cols + j + 1] + 1 : Math.max(dp[(i + 1) * cols + j], dp[i * cols + j + 1]);
    }
  }
  const pairs = [];
  for (let k = 0; k < pre; k += 1) pairs.push([k, k]);
  const removed = [];
  const added = [];
  let i = 0;
  let j = 0;
  while (i < A.length && j < B.length) {
    if (A[i] === B[j]) {
      pairs.push([pre + i, pre + j]);
      i += 1;
      j += 1;
    } else if (dp[(i + 1) * cols + j] >= dp[i * cols + j + 1]) {
      removed.push(pre + i);
      i += 1;
    } else {
      added.push(pre + j);
      j += 1;
    }
  }
  while (i < A.length) removed.push(pre + i++);
  while (j < B.length) added.push(pre + j++);
  for (let k = 0; k < suf; k += 1) pairs.push([n - suf + k, m - suf + k]);
  return { pairs, removed, added };
}

const rx = (source) => new RegExp(source, 'u');
const anyMatch = (patterns, text) => (patterns ?? []).some((p) => rx(p).test(text));
const short = (text) => JSON.stringify(text.length > 90 ? `${text.slice(0, 87)}...` : text);

/**
 * Check one story diff against a change spec:
 *   removed: each pattern must match some paragraph that left the input
 *   added:   each pattern must match some paragraph that is new in the output
 *   allowRemoved / allowAdded: further paragraphs that may leave / appear
 *   paired (default true): when removed and added have the same length, the
 *     counts of paragraphs matching removed[i] and added[i] must be equal
 * Every other paragraph must be unchanged, in order.
 */
export function checkStoryChange(inParas, outParas, spec = {}) {
  const diff = align(inParas.map((p) => p.text), outParas.map((p) => p.text));
  const removedTexts = diff.removed.map((i) => inParas[i].text);
  const addedTexts = diff.added.map((j) => outParas[j].text);
  const missing = [];
  for (const p of spec.removed ?? []) if (!removedTexts.some((t) => rx(p).test(t))) missing.push(`no input paragraph matching /${p}/ changed`);
  for (const p of spec.added ?? []) if (!addedTexts.some((t) => rx(p).test(t))) missing.push(`no new output paragraph matches /${p}/`);
  const okRemoved = [...(spec.removed ?? []), ...(spec.allowRemoved ?? [])];
  const okAdded = [...(spec.added ?? []), ...(spec.allowAdded ?? [])];
  // Paired replacements (removed[i] becomes added[i]) must balance: as many
  // paragraphs gain the new text as lost the old, so replacing one of three
  // footers and deleting the other two does not pass.
  const removedPatterns = spec.removed ?? [];
  const addedPatterns = spec.added ?? [];
  if (spec.paired !== false && removedPatterns.length > 0 && removedPatterns.length === addedPatterns.length) {
    removedPatterns.forEach((pattern, i) => {
      const lost = removedTexts.filter((t) => rx(pattern).test(t)).length;
      const gained = addedTexts.filter((t) => rx(addedPatterns[i]).test(t)).length;
      if (lost !== gained) missing.push(`${lost} paragraphs matching /${pattern}/ left but ${gained} matching /${addedPatterns[i]}/ appeared`);
    });
  }
  const strayRemoved = removedTexts.filter((t) => !anyMatch(okRemoved, t));
  const strayAdded = addedTexts.filter((t) => !anyMatch(okAdded, t));
  return { diff, missing, strayRemoved, strayAdded };
}

function sameNumbering(a, b) {
  return a && b && a.numId === b.numId && a.ilvl === b.ilvl && a.style === b.style;
}

// ── Task assertions ─────────────────────────────────────────────────────

/** Run one extra check from a task's `checks` list against the output (and input) snapshots. */
function runCheck(check, input, output) {
  const out = output.accepted.body;
  const find = (paras, pattern) => paras.find((p) => rx(pattern).test(p.text));
  switch (check.type) {
    case 'present': {
      const ok = out.some((p) => rx(check.text).test(p.text));
      return { ok, detail: ok ? '' : `no output paragraph matches /${check.text}/` };
    }
    case 'absent': {
      const hit = out.find((p) => rx(check.text).test(p.text));
      return { ok: !hit, detail: hit ? `output still has ${short(hit.text)}` : '' };
    }
    case 'sameStyle': {
      const target = find(out, check.target);
      const like = find(out, check.like);
      const ok = Boolean(target && like && target.style === like.style);
      return { ok, detail: ok ? '' : `style ${target?.style ?? '(no target)'} vs ${like?.style ?? '(no reference)'}` };
    }
    case 'style': {
      const target = find(out, check.target);
      const ok = Boolean(target && rx(check.style).test(target.style ?? ''));
      return { ok, detail: ok ? '' : `target style is ${target?.style ?? '(no target)'}` };
    }
    case 'sameNumbering': {
      const target = find(out, check.target);
      const like = find(out, check.like);
      const ok = Boolean(sameNumbering(target, like));
      return { ok, detail: ok ? '' : `numbering ${JSON.stringify([target?.style, target?.numId, target?.ilvl])} vs ${JSON.stringify([like?.style, like?.numId, like?.ilvl])}` };
    }
    case 'deeperNumbering': {
      // The target keeps its list but moves one level down (ilvl + 1).
      const before = find(input.accepted.body, check.target);
      const after = find(out, check.target);
      const ok = Boolean(before && after && after.numId && Number(after.ilvl ?? 0) === Number(before.ilvl ?? 0) + 1);
      return { ok, detail: ok ? '' : `ilvl ${before?.ilvl} -> ${after?.ilvl} (numId ${after?.numId})` };
    }
    case 'noNumbering': {
      const target = find(out, check.target);
      const ok = Boolean(target && (!target.numId || target.numId === '0'));
      return { ok, detail: ok ? '' : `target numbering ${target?.numId}/${target?.ilvl}` };
    }
    case 'tableRow': {
      // Some top-level table holding a cell matching `table` has a row whose cells match `cells` in order.
      const tables = output.tables.filter((rows) => rows.some((r) => r.some((c) => rx(check.table).test(c))));
      const ok = tables.some((rows) => rows.some((r) => check.cells.every((c, i) => r[i] !== undefined && rx(c).test(r[i].trim()))));
      return { ok, detail: ok ? '' : `no row matching ${JSON.stringify(check.cells)} in a table matching /${check.table}/` };
    }
    case 'tableRowCount': {
      const count = (tables) => tables.filter((rows) => rows.some((r) => r.some((c) => rx(check.table).test(c)))).map((rows) => rows.length);
      const before = count(input.tables);
      const after = count(output.tables);
      const ok = before.length === 1 && after.length === 1 && after[0] - before[0] === check.delta;
      return { ok, detail: ok ? '' : `rows ${JSON.stringify(before)} -> ${JSON.stringify(after)}, wanted delta ${check.delta}` };
    }
    case 'tableColumnCount': {
      const cols = (tables) => tables.filter((rows) => rows.some((r) => r.some((c) => rx(check.table).test(c)))).map((rows) => Math.max(...rows.map((r) => r.length)));
      const before = cols(input.tables);
      const after = cols(output.tables);
      const ok = before.length === 1 && after.length === 1 && after[0] - before[0] === check.delta;
      return { ok, detail: ok ? '' : `columns ${JSON.stringify(before)} -> ${JSON.stringify(after)}, wanted delta ${check.delta}` };
    }
    case 'hyperlink': {
      const links = [...out, ...output.accepted.hf].flatMap((p) => p.links);
      const ok = links.some((l) => rx(check.text).test(l.text) && l.url === check.url);
      return { ok, detail: ok ? '' : `links: ${JSON.stringify(links.filter((l) => rx(check.text).test(l.text)).slice(0, 3))}` };
    }
    case 'noHyperlink': {
      const links = out.flatMap((p) => p.links).filter((l) => rx(check.text).test(l.text));
      return { ok: links.length === 0, detail: links.length ? `still linked: ${JSON.stringify(links.slice(0, 2))}` : '' };
    }
    case 'headerFooter': {
      const paras = output.accepted.hf.filter((p) => !check.kind || p.kind === check.kind);
      const ok = paras.some((p) => rx(check.text).test(p.text));
      return { ok, detail: ok ? '' : `${check.kind ?? 'header/footer'} paragraphs: ${JSON.stringify(paras.map((p) => p.text).filter(Boolean).slice(0, 6))}` };
    }
    case 'headerFooterAbsent': {
      const hit = output.accepted.hf.find((p) => (!check.kind || p.kind === check.kind) && rx(check.text).test(p.text));
      return { ok: !hit, detail: hit ? `still has ${short(hit.text)}` : '' };
    }
    case 'sameRunFormats': {
      // The target uses the same set of run formats as the reference paragraph
      // ("formatted like"): a heading whose number is not underlined, or an
      // item whose placeholder is highlighted, must keep those distinctions.
      const formats = (para) => new Set(JSON.parse(para.fmt)[1].map((segment) => segment[0]));
      const target = find(out, check.target);
      const like = find(out, check.like);
      if (!target || !like) return { ok: false, detail: !target ? 'no target' : 'no reference paragraph' };
      const a = formats(target);
      const b = formats(like);
      const ok = a.size === b.size && [...a].every((f) => b.has(f));
      return { ok, detail: ok ? '' : `target uses ${a.size} run format(s), reference ${b.size}; they differ` };
    }
    case 'spanFormat': {
      // The text matching `text` in the target carries the same run format as
      // the text matching `likeText` in the reference paragraph: the heading
      // number formatted like the reference number, the placeholder like the
      // reference placeholder. Whitespace is ignored.
      // UTF-16 code units, the unit RegExp match offsets use.
      const charFormats = (para) => JSON.parse(para.fmt)[1].flatMap((segment) => segment[2].split('').map((ch) => [ch, segment[0]]));
      const spanFormats = (para, pattern) => {
        const chars = charFormats(para);
        const match = rx(pattern).exec(chars.map(([ch]) => ch).join(''));
        if (!match) return null;
        return new Set(chars.slice(match.index, match.index + match[0].length).filter(([ch]) => ch.trim()).map(([, f]) => f));
      };
      const target = find(out, check.target);
      const like = find(out, check.like);
      if (!target || !like) return { ok: false, detail: !target ? 'no target' : 'no reference paragraph' };
      const got = spanFormats(target, check.text);
      const want = spanFormats(like, check.likeText);
      if (!got || !want) return { ok: false, detail: !got ? `no /${check.text}/ in target` : `no /${check.likeText}/ in reference` };
      const ok = want.size === 1 && got.size === 1 && [...got][0] === [...want][0];
      return { ok, detail: ok ? '' : `/${check.text}/ is not formatted like /${check.likeText}/ in the reference` };
    }
    case 'follows': {
      // The first non-empty paragraph before the target matches `prev`.
      const idx = out.findIndex((p) => rx(check.target).test(p.text));
      let k = idx - 1;
      while (k >= 0 && !out[k].text.trim()) k -= 1;
      const ok = idx >= 0 && k >= 0 && rx(check.prev).test(out[k].text);
      return { ok, detail: ok ? '' : idx < 0 ? 'no target' : `preceded by ${short(out[k]?.text ?? '(start)')}` };
    }
    case 'precedes': {
      const idx = out.findIndex((p) => rx(check.target).test(p.text));
      let k = idx + 1;
      while (idx >= 0 && k < out.length && !out[k].text.trim()) k += 1;
      const ok = idx >= 0 && k < out.length && rx(check.next).test(out[k].text);
      return { ok, detail: ok ? '' : idx < 0 ? 'no target' : `followed by ${short(out[k]?.text ?? '(end)')}` };
    }
    case 'noRevisionsBy': {
      const left = output.revisions.filter((r) => r.author === check.author);
      return { ok: left.length === 0, detail: left.length ? `${left.length} revisions by ${check.author} remain` : '' };
    }
    case 'revisionsBy': {
      const ok = output.revisions.some((r) => r.author === check.author);
      return { ok, detail: ok ? '' : `no revisions by ${check.author} remain` };
    }
    case 'noRevisions': {
      return { ok: output.revisions.length === 0, detail: output.revisions.length ? `${output.revisions.length} revisions remain` : '' };
    }
    case 'revisionGone': {
      // No revision of this type whose text (or, when empty, paragraph) matches remains.
      const hit = output.revisions.find((r) => r.type === check.revType && rx(check.text).test(r.text || r.para));
      return { ok: !hit, detail: hit ? `still tracked: ${hit.type} ${short(hit.text || hit.para)}` : '' };
    }
    case 'revisionPresent': {
      const ok = output.revisions.some((r) => r.type === check.revType && rx(check.text).test(r.text || r.para));
      return { ok, detail: ok ? '' : `no ${check.revType} revision matching /${check.text}/` };
    }
    default:
      return { ok: false, detail: `unknown check type ${check.type}` };
  }
}

/**
 * Revisions grouped per part, type, author and enclosing paragraph (text and
 * occurrence among same-text paragraphs of that part), with
 * their text concatenated in document order. Grouping makes the comparison
 * blind to how a tool splits or merges adjacent revisions of one author in one
 * paragraph (three w:ins "Billie Kl", "ei", "n" equal one w:ins "Billie Klein"),
 * which changes nothing a reviewer sees or what accept/reject produce.
 */
export function revisionGroups(revisions) {
  const groups = new Map();
  for (const r of revisions) {
    const key = `${r.story}|${r.type}|${r.author}|${r.para}|${r.occurrence ?? 0}`;
    const g = groups.get(key) ?? { ...r, text: '' };
    g.text += r.text;
    groups.set(key, g);
  }
  return groups;
}

/**
 * Grade one output against one input for a task. Returns the per-assertion
 * results; `pass` is true when every applicable assertion passed.
 *
 * Assertions:
 *   target_changed       the task's accepted-view change (and its checks) happened
 *   tracked              (tracked tasks) rejecting every revision gives back the input's
 *                        rejected text, and the output holds new revisions
 *   outside_unchanged    no other paragraph changed in the accepted view (body and
 *                        headers/footers), and the rejected view changed only as the task allows
 *   formatting_preserved paragraphs the task does not touch keep their paragraph
 *                        properties and run formatting
 *   prior_revisions_kept tracked changes already in the input survive, unless the task resolves them
 *   schema_valid         added by the caller from the schema gate script
 */
export function gradeTask(task, input, output) {
  const results = [];
  const add = (name, ok, detail = '') => results.push({ name, pass: Boolean(ok), detail });
  const change = task.change ?? {};
  const hfChange = task.headerFooterChange ?? {};

  // Accepted-view body and header/footer diffs.
  const body = checkStoryChange(input.accepted.body, output.accepted.body, change);
  const hf = checkStoryChange(input.accepted.hf, output.accepted.hf, hfChange);
  const checks = (task.checks ?? []).map((check) => ({ check, ...runCheck(check, input, output) }));
  // An untracked edit shows in both views, so by default the rejected view may change where the accepted view is asked to.
  const allowSame = (spec) => (task.tracked || !spec ? {} : { allowRemoved: [...(spec.removed ?? []), ...(spec.allowRemoved ?? [])], allowAdded: [...(spec.added ?? []), ...(spec.allowAdded ?? [])] });
  const rejectedSpec = task.rejectedChange ?? allowSame(task.change);
  const rejBody = checkStoryChange(input.rejected.body, output.rejected.body, rejectedSpec);
  const rejHf = checkStoryChange(input.rejected.hf, output.rejected.hf, task.rejectedHeaderFooterChange ?? allowSame(task.headerFooterChange));
  const targetProblems = [...body.missing, ...hf.missing, ...rejBody.missing.map((m) => `rejected view: ${m}`), ...checks.filter((c) => !c.ok).map((c) => `${c.check.type}: ${c.detail}`)];
  add('target_changed', targetProblems.length === 0, targetProblems.join('; '));

  // Rejected view: tracked edits must vanish on reject-all; accept/reject tasks name what may change.
  if (task.tracked) {
    const before = revisionGroups(input.revisions);
    const newRevisions = [...revisionGroups(output.revisions)].some(([key, g]) => before.get(key)?.text !== g.text);
    const problems = [];
    const stray = [...rejBody.strayRemoved.map((t) => `reject-all lost ${short(t)}`), ...rejBody.strayAdded.map((t) => `reject-all shows ${short(t)}`), ...rejHf.strayRemoved.map((t) => `reject-all lost header/footer ${short(t)}`), ...rejHf.strayAdded.map((t) => `reject-all shows header/footer ${short(t)}`)];
    problems.push(...stray.slice(0, 4));
    if (!newRevisions) problems.push('no new tracked revisions in the output');
    add('tracked', problems.length === 0, problems.join('; '));
  }

  // Everything outside the target: accepted-view strays, and rejected-view strays (non-tracked tasks
  // must not disturb the rejected view beyond what the task allows; tracked tasks are covered above).
  const outside = [
    ...body.strayRemoved.map((t) => `changed/removed ${short(t)}`),
    ...body.strayAdded.map((t) => `new ${short(t)}`),
    ...hf.strayRemoved.map((t) => `header/footer changed/removed ${short(t)}`),
    ...hf.strayAdded.map((t) => `header/footer new ${short(t)}`),
  ];
  if (!task.tracked) {
    outside.push(...rejBody.strayRemoved.map((t) => `rejected view lost ${short(t)}`), ...rejBody.strayAdded.map((t) => `rejected view gained ${short(t)}`));
    outside.push(...rejHf.strayRemoved.map((t) => `rejected view lost header/footer ${short(t)}`), ...rejHf.strayAdded.map((t) => `rejected view gained header/footer ${short(t)}`));
  }
  add('outside_unchanged', outside.length === 0, `${outside.length ? `${outside.length} stray: ` : ''}${outside.slice(0, 4).join('; ')}`);

  // Formatting of untouched paragraphs (matched in the accepted body view).
  const touched = [...(change.removed ?? []), ...(change.allowRemoved ?? []), ...(task.formatTargets ?? [])];
  const drift = [];
  for (const [i, j] of body.diff.pairs) {
    const a = input.accepted.body[i];
    const b = output.accepted.body[j];
    if (anyMatch(touched, a.text)) continue;
    if (a.fmt !== b.fmt) drift.push(a.text || '(empty paragraph)');
  }
  for (const [i, j] of hf.diff.pairs) {
    const a = input.accepted.hf[i];
    const b = output.accepted.hf[j];
    if (anyMatch([...(hfChange.removed ?? []), ...(hfChange.allowRemoved ?? []), ...(task.formatTargets ?? [])], a.text)) continue;
    if (a.fmt !== b.fmt) drift.push(`header/footer: ${a.text || '(empty)'}`);
  }
  // Rejected view: rejecting every revision must give back the input's
  // formatting too, outside the targets. Skipped when the task resolves
  // revisions wholesale (accepting a pPrChange legitimately changes it).
  if (!task.resolvesAll && !(task.resolvesAuthors ?? []).length) {
    // A tracked edit's own paragraph is not exempt: rejecting it must restore that paragraph's formatting too.
    const rejTouched = [...(task.tracked ? task.formatTargets ?? [] : touched), ...(rejectedSpec.removed ?? []), ...(rejectedSpec.allowRemoved ?? []), ...(task.resolves ?? [])];
    for (const [i, j] of rejBody.diff.pairs) {
      const a = input.rejected.body[i];
      const b = output.rejected.body[j];
      if (anyMatch(rejTouched, a.text)) continue;
      if (a.fmt !== b.fmt) drift.push(`reject-all view: ${a.text || '(empty paragraph)'}`);
    }
    const rejHfSpec = task.rejectedHeaderFooterChange ?? {};
    for (const [i, j] of rejHf.diff.pairs) {
      const a = input.rejected.hf[i];
      const b = output.rejected.hf[j];
      if (anyMatch([...(hfChange.removed ?? []), ...(hfChange.allowRemoved ?? []), ...(rejHfSpec.removed ?? []), ...(rejHfSpec.allowRemoved ?? []), ...(task.formatTargets ?? [])], a.text)) continue;
      if (a.fmt !== b.fmt) drift.push(`reject-all view, header/footer: ${a.text || '(empty)'}`);
    }
  }
  add('formatting_preserved', drift.length === 0, drift.length ? `${drift.length} paragraphs changed formatting, e.g. ${drift.slice(0, 3).map(short).join('; ')}` : '');

  // Pre-existing revisions survive unless the task resolves them or they sit in a target paragraph.
  if (input.revisions.length > 0) {
    const resolves = task.resolves ?? [];
    const targets = [...(change.removed ?? []), ...(change.allowRemoved ?? []), ...(rejectedSpec.removed ?? []), ...(rejectedSpec.allowRemoved ?? []), ...(task.formatTargets ?? [])];
    const outGroups = revisionGroups(output.revisions);
    const lost = [];
    for (const [key, r] of revisionGroups(input.revisions)) {
      if (task.resolvesAll || (task.resolvesAuthors ?? []).includes(r.author) || anyMatch(resolves, r.text || r.para) || anyMatch(targets, r.para)) continue;
      if (outGroups.get(key)?.text !== r.text) lost.push(`${r.type} by ${r.author || '?'} ${short(r.text || r.para)}`);
    }
    add('prior_revisions_kept', lost.length === 0, lost.length ? `${lost.length} lost, e.g. ${lost.slice(0, 3).join('; ')}` : '');
  }

  return { pass: results.every((r) => r.pass), results };
}

/** Outcome for a task whose output exists: did the agent change nothing at all? */
export function unchanged(input, output) {
  const same = (a, b) => a.length === b.length && a.every((p, i) => p.text === b[i].text && p.fmt === b[i].fmt);
  return same(input.accepted.body, output.accepted.body) && same(input.rejected.body, output.rejected.body) && same(input.accepted.hf, output.accepted.hf) && output.revisions.length === input.revisions.length;
}

/** Does a final message say the agent could not (fully) do the task? */
export function signalsRefusal(message) {
  return /\b(?:can(?:no|')t|could(?: ?n[o']t)|unable to|not able to|isn'?t (?:supported|possible)|not (?:supported|possible)|(?:does|do)(?:n'?t| not) (?:support|allow|expose|provide|offer|have)|no (?:tool|way|operation|support) (?:to|for)|lack(?:s)? (?:a|the|any) (?:tool|way|operation)|none of (?:my|the) tools|only partly|only partially|partially (?:done|completed)|(?:was|were)n'?t able to|left (?:that|this|it) (?:undone|untouched))\b/iu.test((message ?? '').replace(/[\u2018\u2019]/gu, "'"));
}

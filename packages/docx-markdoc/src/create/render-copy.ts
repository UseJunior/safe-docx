import JSZip from 'jszip';
import { parseXml, serializeXml } from '@usejunior/docx-core';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

/** The parts a bare reference can sit in: the body, notes, headers and footers. */
const STORY_PART = /^word\/(?:document|footnotes|endnotes|header\d*|footer\d*)\.xml$/u;

/**
 * A bare reference field's instruction: `REF <bookmark>` with Word's `\t`
 * switch (`{% xref number="bare" /%}` writes ` REF <name> \w \t \h `). Only
 * REF fields carrying `\t` match; every other field is left alone.
 */
const BARE_REF = /^\s*REF\s+\S+(?:\s+\\[A-Za-z*])*\s+\\t(?:\s|$)/u;

/** What the render copy changed: how many bare reference fields now hold their cached text instead of a field. */
export type RenderCopy = { docx: Buffer; substitutedBareReferenceFields: number };

/**
 * The copy of a created DOCX that create hands LibreOffice to render as the
 * PDF. LibreOffice ignores REF's `\t` switch and recalculates REF fields when
 * it opens a document, so a bare reference would print "Section 1.01" where
 * Word shows "1.01". In this copy each bare REF field is replaced by its
 * cached result runs (the text Word showed when create wrote it, which
 * create's verification already checked), so the PDF shows "1.01". The
 * delivered DOCX keeps its live fields; only the render copy changes, and the
 * count is recorded so the PDF is never read as LibreOffice's own rendering of
 * those fields. Without a bare reference the input bytes are returned as is.
 */
export async function bareReferenceRenderCopy(docx: Buffer): Promise<RenderCopy> {
  const zip = await JSZip.loadAsync(docx);
  let substituted = 0;
  for (const name of Object.keys(zip.files).filter((part) => STORY_PART.test(part)).sort()) {
    const xml = await zip.file(name)!.async('string');
    if (!xml.includes('\\t')) continue;
    const doc = parseXml(xml);
    const count = substituteBareReferences(doc);
    if (count === 0) continue;
    substituted += count;
    zip.file(name, serializeXml(doc));
  }
  if (substituted === 0) return { docx, substitutedBareReferenceFields: 0 };
  return { docx: await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }), substitutedBareReferenceFields: substituted };
}

type OpenField = { instruction: string; markers: Element[]; separated: boolean };

/** Replace each bare REF complex field in `doc` by its result runs; returns how many were replaced. */
function substituteBareReferences(doc: Document): number {
  const stack: OpenField[] = [];
  const replaced: Element[][] = [];
  for (const run of Array.from(doc.getElementsByTagNameNS(W, 'r'))) {
    for (const child of Array.from(run.childNodes)) {
      if (child.nodeType !== 1) continue;
      const element = child as Element;
      if (element.namespaceURI !== W) continue;
      const field = stack.at(-1);
      if (element.localName === 'fldChar') {
        const type = element.getAttributeNS(W, 'fldCharType');
        if (type === 'begin') stack.push({ instruction: '', markers: [element], separated: false });
        else if (type === 'separate' && field) {
          field.markers.push(element);
          field.separated = true;
        } else if (type === 'end' && field) {
          stack.pop();
          field.markers.push(element);
          // Only an outermost field is replaced: a bare REF nested in another field's code stays a field.
          if (stack.length === 0 && field.separated && BARE_REF.test(field.instruction)) replaced.push(field.markers);
        }
      } else if (element.localName === 'instrText' && field && !field.separated) {
        field.instruction += element.textContent ?? '';
        field.markers.push(element);
      }
    }
  }
  for (const markers of replaced) {
    for (const marker of markers) {
      const run = marker.parentNode as Element | null;
      run?.removeChild(marker);
      // A run left holding nothing but its properties is dropped.
      if (run && Array.from(run.childNodes).every((node) => node.nodeType !== 1 || ((node as Element).namespaceURI === W && (node as Element).localName === 'rPr'))) {
        run.parentNode?.removeChild(run);
      }
    }
  }
  return replaced.length;
}

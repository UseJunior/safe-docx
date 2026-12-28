import { type DocxArchive, OOXML, parseXml } from '@usejunior/docx-core';
import type { UnrepresentedChange } from '../compare-types.js';
import { rethrowIfAborting } from '../errors.js';
import { relationshipsPartPath, resolvePartPath } from './picturePayload.js';
import { storedEntry } from './storedPartPath.js';

const MAIN_DOCUMENT = 'word/document.xml';

interface BuildingBlock {
  name: string;
  gallery: string;
  text: string;
}

/** The stored path of the part that `owner` refers to by a relationship type ending in `/${type}`, if there is one. */
async function relatedPart(archive: DocxArchive, owner: string, type: string): Promise<string | undefined> {
  const relationshipsPath = relationshipsPartPath(owner);
  const relationships = await archive.getFile(storedEntry(archive, relationshipsPath) ?? relationshipsPath);
  if (!relationships?.includes(`/${type}`)) return undefined;
  const target = Array.from(parseXml(relationships).getElementsByTagNameNS('*', 'Relationship'))
    .find((element) => element.getAttribute('Type')?.endsWith(`/${type}`))?.getAttribute('Target');
  if (!target) return undefined;
  const path = resolvePartPath(owner, target);
  return storedEntry(archive, path) ?? path;
}

// Around a field code, so that it cannot run into the text beside it. XML text cannot hold these characters.
const CODE_START = '\u0013';
const CODE_END = '\u0014';

/** The text in an element, with field codes, tabs, breaks and the text of the notes it cites. */
function textOf(parent: Element, notes: ReadonlyMap<string, string>): string {
  return Array.from(parent.getElementsByTagNameNS('*', '*')).map((element) => {
    switch (element.localName) {
      case 't': case 'delText': return element.textContent ?? ''; // also `m:t` and `a:t`
      case 'instrText': case 'delInstrText': return `${CODE_START}${element.textContent ?? ''}${CODE_END}`;
      case 'fldSimple': return `${CODE_START}${element.getAttributeNS(OOXML.W_NS, 'instr') ?? ''}${CODE_END}`;
      case 'sym': return element.getAttributeNS(OOXML.W_NS, 'char') ?? '';
      case 'noBreakHyphen': return '\u2011';
      case 'tab': return element.parentElement?.localName === 'r' ? '\t' : '';
      case 'br': case 'cr': case 'p': return '\n';
      case 'footnoteReference': case 'endnoteReference':
        return notes.get(`${element.localName} ${element.getAttributeNS(OOXML.W_NS, 'id')}`) ?? '';
      default: return '';
    }
  }).join('').replaceAll(`${CODE_END}${CODE_START}`, ''); // One code can be in several runs.
}

/** The text of the footnotes and endnotes of the building blocks, by reference element and id. */
async function noteTexts(archive: DocxArchive, glossaryPath: string): Promise<Map<string, string>> {
  const texts = new Map<string, string>();
  for (const kind of ['footnote', 'endnote']) {
    const path = await relatedPart(archive, glossaryPath, `${kind}s`);
    const xml = path === undefined ? null : await archive.getFile(path);
    if (!xml) continue;
    for (const note of Array.from(parseXml(xml).getElementsByTagNameNS(OOXML.W_NS, kind))) {
      texts.set(`${kind}Reference ${note.getAttributeNS(OOXML.W_NS, 'id')}`, textOf(note, new Map()));
    }
  }
  return texts;
}

async function buildingBlocks(archive: DocxArchive, path: string | undefined): Promise<BuildingBlock[]> {
  const xml = path === undefined ? null : await archive.getFile(path);
  if (!path || !xml) return [];
  const notes = await noteTexts(archive, path);
  // A content control in a block also has a `w:docPart`: it names a placeholder.
  const blocks = Array.from(parseXml(xml).getElementsByTagNameNS(OOXML.W_NS, 'docPart'))
    .filter((element) => element.parentElement?.localName === 'docParts');
  return blocks.map((block) => {
    const value = (name: string) => block.getElementsByTagNameNS(OOXML.W_NS, name)[0]?.getAttributeNS(OOXML.W_NS, 'val') ?? '';
    const body = block.getElementsByTagNameNS(OOXML.W_NS, 'docPartBody')[0];
    return { name: value('name'), gallery: value('gallery'), text: body ? textOf(body, notes) : '' };
  });
}

/** Take out of both lists each pair of blocks that `same` accepts, and return the pairs. */
function takePairs(
  before: BuildingBlock[],
  after: BuildingBlock[],
  same: (was: BuildingBlock, is: BuildingBlock) => boolean,
): BuildingBlock[] {
  const paired: BuildingBlock[] = [];
  for (const was of [...before]) {
    const index = after.findIndex((is) => same(was, is));
    if (index < 0) continue;
    before.splice(before.indexOf(was), 1);
    paired.push(after[index]!);
    after.splice(index, 1);
  }
  return paired;
}

/**
 * List the building blocks whose text Reject All does not restore: stored
 * text that a user can insert. The redline carries the revised document's
 * blocks without a revision.
 *
 * Not listed: a block with the same text under another name, one that differs
 * only in formatting, pictures or comments, and any block when the part cannot
 * be read in one of the documents.
 *
 * The placeholder text of content controls is stored in such blocks too, and
 * comes and goes with the controls, which are compared where they stand. So
 * a placeholder is listed only when one of the same name has another text.
 *
 * @see https://github.com/UseJunior/safe-docx/issues/2072
 */
export async function buildingBlockChanges(original: DocxArchive, redline: DocxArchive): Promise<UnrepresentedChange[]> {
  let before: BuildingBlock[];
  let after: BuildingBlock[];
  let partPath: string;
  try {
    const [originalPath, redlinePath] = await Promise.all(
      [original, redline].map((archive) => relatedPart(archive, MAIN_DOCUMENT, 'glossaryDocument')),
    );
    if (originalPath === undefined && redlinePath === undefined) return [];
    partPath = (redlinePath ?? originalPath)!;
    [before, after] = await Promise.all([buildingBlocks(original, originalPath), buildingBlocks(redline, redlinePath)]);
  } catch (error) {
    rethrowIfAborting(error);
    return []; // Such a pair compares without this list; an unreadable part must not start refusing it here.
  }
  takePairs(before, after, (was, is) => was.gallery === is.gallery && was.name === is.name && was.text === is.text);
  const changed = takePairs(before, after, (was, is) => was.gallery === is.gallery && was.name === is.name);
  takePairs(before, after, (was, is) => was.gallery === is.gallery && was.text === is.text);
  const listed = (kind: UnrepresentedChange['kind'], blocks: BuildingBlock[]): UnrepresentedChange[] =>
    blocks.map(({ name, gallery }) => ({
      scope: 'buildingBlock', kind, sectionIndex: 0, buildingBlock: { partPath, name, gallery },
    }));
  const shown = (blocks: BuildingBlock[]) => blocks.filter(({ gallery }) => gallery !== 'placeholder');
  return [...listed('changed', changed), ...listed('removed', shown(before)), ...listed('added', shown(after))];
}

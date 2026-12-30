/**
 * What a listed header or footer change leaves unmarked, in words.
 *
 * A header or footer the redline could not track in full is listed in
 * `unrepresentedChanges`. This reads the finished redline once more, section
 * by section, and names in each entry the text that Reject All or Accept All
 * gets wrong there, and the address of each link that stays the revised
 * document's. A slot with such a difference that no entry names yet gets one,
 * so no changed wording in a header or footer goes unsaid.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.5
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.2
 * @see https://github.com/UseJunior/safe-docx/issues/2124
 */

import { DocxArchive, parseXml } from '@usejunior/docx-core';
import { XMLSerializer } from '@xmldom/xmldom';
import type { UnrepresentedChange } from '../compare-types.js';
import { extractRoundTripComparisonText } from '../fieldComparisonSemantics.js';
import {
  effectiveStorySlot,
  resolveEffectiveStoryBindings,
  STORY_KINDS,
  STORY_ROLES,
  type EffectiveStoryBindings,
} from './effectiveStoryBindings.js';
import { differsOnlyInWords, hidingStyles, storyContent, storySlotKey, type StoryContent } from './listedDifferences.js';
import { readSettingsXml } from './settingsPart.js';
import { owningRelationshipsPath } from './storyRelationshipIdentity.js';
import { stylesPartPath } from './styleDefinitionRevisions.js';
import { acceptAllChanges, rejectAllChanges } from './trackChangesAcceptorAst.js';

const W_NS = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const RELS_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
/** Namespaces besides WordprocessingML whose `t` element holds text a reader sees: equations and DrawingML. */
const OTHER_TEXT_NAMESPACES = [
  'http://schemas.openxmlformats.org/officeDocument/2006/math',
  'http://schemas.openxmlformats.org/drawingml/2006/main',
];
const VML_NS = 'urn:schemas-microsoft-com:vml';
const MC_NS = 'http://schemas.openxmlformats.org/markup-compatibility/2006';

interface StoryLink {
  text: string;
  address: string;
  relationshipId: string;
}

interface StoryWords {
  text: string;
  links: StoryLink[];
  /** Relationships that something other than a text link uses, such as a clickable picture. */
  usedElsewhere: ReadonlySet<string>;
  content: StoryContent;
}

const NO_STORY: StoryWords = { text: '', links: [], usedElsewhere: new Set(), content: 'words' };

/** A link in the redline that Reject All leaves at the revised document's address. */
export interface KeptLinkAddress {
  partPath: string;
  relationshipId: string;
  /** The address the original has there. */
  original: string;
}

interface StoryView {
  bindings: EffectiveStoryBindings;
  words: (partPath: string | undefined) => Promise<StoryWords>;
}

async function storyView(archive: DocxArchive, project: (xml: string) => string): Promise<StoryView> {
  const cache = new Map<string, Promise<StoryWords>>();
  const stylesPath = await stylesPartPath(archive);
  const stylesThatHide = hidingStyles(stylesPath === undefined ? null : await archive.getFile(stylesPath));
  const read = async (partPath: string): Promise<StoryWords> => {
    const xml = await archive.getFile(partPath);
    if (xml === null) return NO_STORY;
    const document = parseXml(project(xml));
    // A fallback repeats the choice beside it for older readers.
    for (const fallback of Array.from(document.getElementsByTagNameNS(MC_NS, 'Fallback'))) {
      fallback.parentNode?.removeChild(fallback);
    }
    const addresses = new Map<string, string>();
    const relationships = await archive.getFile(owningRelationshipsPath(partPath));
    if (relationships) {
      for (const relationship of Array.from(parseXml(relationships).getElementsByTagNameNS(RELS_NS, 'Relationship'))) {
        if (relationship.getAttribute('TargetMode') !== 'External') continue;
        addresses.set(relationship.getAttribute('Id') ?? '', relationship.getAttribute('Target') ?? '');
      }
    }
    const links = Array.from(document.getElementsByTagNameNS(W_NS, 'hyperlink')).flatMap((link): StoryLink[] => {
      const relationshipId = link.getAttributeNS(R_NS, 'id') ?? '';
      const address = addresses.get(relationshipId);
      return address === undefined ? [] : [{
        text: Array.from(link.getElementsByTagNameNS(W_NS, 't')).map((text) => text.textContent ?? '').join(''),
        address,
        relationshipId,
      }];
    });
    const usedElsewhere = new Set(Array.from(document.getElementsByTagName('*'))
      .filter((element) => !(element.namespaceURI === W_NS && element.localName === 'hyperlink'))
      .flatMap((element) => Array.from(element.attributes))
      .filter((attribute) => attribute.namespaceURI === R_NS)
      .map((attribute) => attribute.value));
    const content = storyContent(new XMLSerializer().serializeToString(document), stylesThatHide);
    const showAsText = (element: Element, value: string): void => {
      const readable = document.createElementNS(W_NS, 'w:t');
      readable.appendChild(document.createTextNode(value));
      element.parentNode!.replaceChild(readable, element);
    };
    for (const namespace of OTHER_TEXT_NAMESPACES) {
      for (const text of Array.from(document.getElementsByTagNameNS(namespace, 't'))) showAsText(text, text.textContent ?? '');
    }
    // WordArt, such as a watermark, keeps its words in an attribute.
    for (const art of Array.from(document.getElementsByTagNameNS(VML_NS, 'textpath'))) {
      showAsText(art, art.getAttribute('string') ?? '');
    }
    const text = extractRoundTripComparisonText(new XMLSerializer().serializeToString(document), { layoutCharacters: true })
      .replace(/^\n+|\n+$/gu, '');
    return { text, links, usedElsewhere, content };
  };
  return {
    bindings: resolveEffectiveStoryBindings({
      documentXml: project(await archive.getDocumentXml()),
      relationshipsXml: await archive.getFile('word/_rels/document.xml.rels'),
      settingsXml: await readSettingsXml(archive),
    }),
    words: (partPath) => {
      if (partPath === undefined) return Promise.resolve(NO_STORY);
      let words = cache.get(partPath);
      if (!words) cache.set(partPath, (words = read(partPath)));
      return words;
    },
  };
}

/** Name the unmarked wording and link addresses of each header and footer. */
export async function describeUntrackedStoryWording(
  original: DocxArchive,
  revised: DocxArchive,
  redline: DocxArchive,
  listed: readonly UnrepresentedChange[],
): Promise<{ changes: UnrepresentedChange[]; keptLinkAddresses: KeptLinkAddress[]; namedStorySlots: string[] }> {
  const [originalView, revisedView, rejected, accepted] = await Promise.all([
    storyView(original, rejectAllChanges),
    storyView(revised, acceptAllChanges),
    storyView(redline, rejectAllChanges),
    storyView(redline, acceptAllChanges),
  ]);
  const changes = [...listed];
  const keptLinkAddresses: KeptLinkAddress[] = [];
  const kept = new Set<string>();
  // Where Reject All differs from the original in words alone, and the list has them.
  const namedStorySlots: string[] = [];
  // The parts each entry was read from, to tell an inherited story from a like one.
  const readFrom = new Map<UnrepresentedChange, string>();

  const sides = [
    { input: originalView, output: rejected, reject: true },
    { input: revisedView, output: accepted, reject: false },
  ];
  for (const { input, output, reject } of sides) {
    // The section counts differ only where a section change is listed or
    // refused elsewhere; each input section is still read against its ordinal.
    for (let sectionOrdinal = 0; sectionOrdinal < input.bindings.sectionCount; sectionOrdinal += 1) {
      for (const kind of STORY_KINDS) {
        for (const role of STORY_ROLES) {
          const slot = { sectionOrdinal, kind, role };
          const outputPath = effectiveStorySlot(output.bindings, slot)?.targetPath;
          const inputPath = effectiveStorySlot(input.bindings, slot)?.targetPath;
          const parts = JSON.stringify([reject, inputPath, outputPath]);
          const [expected, actual] = await Promise.all([
            input.words(inputPath),
            output.words(outputPath),
          ]);
          const textDiffers = expected.text !== actual.text;
          const sameLinks = expected.links.length === actual.links.length &&
            expected.links.every((link, index) => link.text === actual.links[index]!.text);
          const linkAddresses = !textDiffers && sameLinks
            ? expected.links.flatMap((link, index) => {
              const shown = actual.links[index]!;
              if (link.address === shown.address) return [];
              // Another use of the relationship is not listed, so it is not excused.
              if (reject && outputPath !== undefined && !actual.usedElsewhere.has(shown.relationshipId)) {
                const key = `${outputPath}\u0000${shown.relationshipId}\u0000${link.address}`;
                if (!kept.has(key)) {
                  kept.add(key);
                  keptLinkAddresses.push({ partPath: outputPath, relationshipId: shown.relationshipId, original: link.address });
                }
              }
              return [{
                text: link.text,
                original: reject ? link.address : shown.address,
                revised: reject ? shown.address : link.address,
              }];
            })
            : [];
          if (!textDiffers && linkAddresses.length === 0) continue;
          // In a section the other document does not have, the redline's text is not that document's.
          const other = expected.text !== '' && sectionOrdinal >= (reject ? revisedView : originalView).bindings.sectionCount
            ? ''
            : actual.text;
          const wording = reject
            ? { original: expected.text, revised: other }
            : { original: other, revised: expected.text };
          const detail: Pick<UnrepresentedChange, 'wording' | 'linkAddresses'> = {
            ...(textDiffers ? { wording } : {}),
            ...(linkAddresses.length > 0 ? { linkAddresses } : {}),
          };
          if (reject && wording.revised === actual.text && differsOnlyInWords(expected, actual)) {
            namedStorySlots.push(storySlotKey(slot));
          }
          const position = changes.findIndex((change) =>
            change.scope === kind && change.role === role && change.sectionIndex === sectionOrdinal);
          if (position >= 0) {
            // What Reject All loses is named first and is not overwritten.
            const entry = { ...detail, ...changes[position]! };
            if (entry.wording === detail.wording) readFrom.set(entry, parts);
            changes[position] = entry;
            continue;
          }
          // A section that inherits its header shows the one an earlier
          // section's entry has already named.
          const inherited = changes.some((change) =>
            change.scope === kind && change.role === role && change.sectionIndex < sectionOrdinal && readFrom.get(change) === parts &&
            JSON.stringify([change.wording, change.linkAddresses]) === JSON.stringify([detail.wording, detail.linkAddresses]));
          if (inherited) continue;
          const entry: UnrepresentedChange = {
            scope: kind,
            kind: !textDiffers ? 'changed' : wording.original === '' ? 'added' : wording.revised === '' ? 'removed' : 'changed',
            sectionIndex: sectionOrdinal,
            role,
            ...detail,
          };
          readFrom.set(entry, parts);
          changes.push(entry);
        }
      }
    }
  }
  return { changes, keptLinkAddresses, namedStorySlots };
}

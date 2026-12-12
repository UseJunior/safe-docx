/**
 * Publish a change of `w:evenAndOddHeaders` the way Word's comparison does.
 *
 * `w:evenAndOddHeaders` (ECMA-376 Part 1 §17.10.1) lives in the settings
 * part, which has no revision markup, so no redline can carry a change of it.
 * Word's comparison keeps the switch on when either document has it on, and
 * tracks the even header and footer as inserted (switch turned on) or deleted
 * (switch turned off) content (Word for Mac 16.115.3,
 * `scripts/oracle/word/evidence/issue-1665-word-16.115.3.json`). The
 * comparison does the same: before anything else reads the inputs, the side
 * with the switch off gets it turned on, so every slot is compared under the
 * switch the redline carries, and the change is reported as one unrepresented
 * `settings` entry. Its projection (Reject All of a switch turned on, Accept
 * All of a switch turned off) keeps even pages on, so its even pages show the
 * even header and footer slots, which may be empty, where that document
 * showed its default ones.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.1
 * @see https://github.com/UseJunior/safe-docx/issues/1665
 */

import { DocxArchive, OOXML, parseXml, posix } from '@usejunior/docx-core';
import { XMLSerializer } from '@xmldom/xmldom';
import type { UnrepresentedChange } from '../compare-types.js';
import { evenAndOddHeadersEnabled } from './effectiveStoryBindings.js';
import {
  DOCUMENT_RELATIONSHIPS_PATH,
  SETTINGS_RELATIONSHIP_TYPE,
  selectedSettingsEntry,
  storedPartPath,
} from './settingsPart.js';
import { UnsupportedTextBoxRevisionError } from './textBoxRevisionSafety.js';

const PACKAGE_RELATIONSHIPS_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const CONTENT_TYPES_NS = 'http://schemas.openxmlformats.org/package/2006/content-types';
const SETTINGS_CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml';
const CONTENT_TYPES_PATH = '[Content_Types].xml';

/**
 * The `CT_Settings` children that precede `w:evenAndOddHeaders` in the
 * schema's sequence, so the element is inserted where the schema expects it.
 */
const PRECEDING_SETTINGS = new Set([
  'writeProtection', 'view', 'zoom', 'removePersonalInformation', 'removeDateAndTime',
  'doNotDisplayPageBoundaries', 'displayBackgroundShape', 'printPostScriptOverText',
  'printFractionalCharacterWidth', 'printFormsData', 'embedTrueTypeFonts', 'embedSystemFonts',
  'saveSubsetFonts', 'saveFormsData', 'mirrorMargins', 'alignBordersAndEdges',
  'bordersDoNotSurroundHeader', 'bordersDoNotSurroundFooter', 'gutterAtTop', 'hideSpellingErrors',
  'hideGrammaticalErrors', 'activeWritingStyle', 'proofState', 'formsDesign', 'attachedTemplate',
  'linkStyles', 'stylePaneFormatFilter', 'stylePaneSortMethod', 'documentType', 'mailMerge',
  'revisionView', 'trackRevisions', 'doNotTrackMoves', 'doNotTrackFormatting', 'documentProtection',
  'autoFormatOverride', 'styleLockTheme', 'styleLockQFSet', 'defaultTabStop', 'autoHyphenation',
  'consecutiveHyphenLimit', 'hyphenationZone', 'doNotHyphenateCaps', 'showEnvelope', 'summaryLength',
  'clickAndTypeStyle', 'defaultTableStyle',
]);

/** Both inputs under the switch the redline carries, and the change it hides, if any. */
export interface EvenAndOddHeadersAlignment {
  original: Buffer;
  revised: Buffer;
  /**
   * The loaded packages, in the state of `original` and `revised`, so the
   * next pass can read them without loading the bytes again.
   */
  archives: { original: DocxArchive; revised: DocxArchive };
  /** The `settings` entry to report when the inputs' switches differ. */
  change?: UnrepresentedChange;
}

const isElement = (node: Node): node is Element => node.nodeType === 1;
const isWml = (element: Element, name?: string): boolean =>
  element.namespaceURI === OOXML.W_NS && (name === undefined || element.localName === name);

/**
 * Where a child of `w:settings` falls relative to `w:evenAndOddHeaders` in
 * the `CT_Settings` sequence. A WordprocessingML setting is `preceding` or
 * `following`; any other element (`mc:AlternateContent` and its branches, an
 * extension element, a wrapper whose content a reader processes) stands for
 * the settings it holds, at any depth: `neutral` when it holds none, and
 * `mixed` when it holds settings on both sides. `switch` marks one holding
 * `w:evenAndOddHeaders` itself.
 */
type SettingPosition = 'preceding' | 'following' | 'neutral' | 'mixed' | 'switch';

function settingPosition(element: Element): SettingPosition {
  if (isWml(element, 'evenAndOddHeaders')) return 'switch';
  if (isWml(element)) return PRECEDING_SETTINGS.has(element.localName ?? '') ? 'preceding' : 'following';
  const held = new Set(Array.from(element.childNodes).filter(isElement).map(settingPosition));
  if (held.has('switch')) return 'switch';
  if (held.has('mixed') || (held.has('preceding') && held.has('following'))) return 'mixed';
  if (held.has('preceding')) return 'preceding';
  if (held.has('following')) return 'following';
  return 'neutral';
}

/**
 * Refuse settings the comparison cannot read or write safely: a
 * `w:evenAndOddHeaders` held by another element (an `mc:AlternateContent`
 * branch at any depth, or a wrapper whose content a reader processes), where
 * the branch a reader takes decides the switch; and, in the part the switch
 * is written into, an element that holds settings on both sides of it, where
 * no single position keeps every branch's sequence valid.
 */
function refuseUnsupportedSettings(settings: Document, path: string, side: string, writing: boolean): void {
  const refuse = (reason: string): never => {
    throw new UnsupportedTextBoxRevisionError([{
      index: 0,
      partPath: path,
      container: `${path} w:evenAndOddHeaders (${side} document)`,
      reason,
    }]);
  };
  for (const child of Array.from(settings.documentElement!.childNodes).filter(isElement)) {
    if (isWml(child)) continue;
    const position = settingPosition(child);
    if (position === 'switch') {
      refuse('w:evenAndOddHeaders inside mc:AlternateContent or another wrapper: which branch a reader selects ' +
        'decides whether even pages show the even header and footer, so the comparison cannot tell which pages ' +
        'each story is on');
    }
    if (writing && position === 'mixed') {
      refuse('a settings element whose branches hold settings on both sides of w:evenAndOddHeaders: no single ' +
        'position for the switch keeps every branch in schema order');
    }
  }
}

/** A package's selected settings part, parsed, or null when it selects none. */
interface SettingsState {
  path: string | null;
  xml: string | null;
  document: Document | null;
}

async function readSettings(archive: DocxArchive, side: string): Promise<SettingsState> {
  const path = await selectedSettingsEntry(archive);
  const xml = path === null ? null : await archive.getFile(path);
  const document = xml === null ? null : parseXml(xml);
  if (document) refuseUnsupportedSettings(document, path!, side, false);
  return { path, xml, document };
}

/**
 * Turn `w:evenAndOddHeaders` on in a package. A package whose relationships
 * select no settings part gets a new one, at a name no other part uses, with
 * the relationship that selects it and its content type.
 */
async function turnOnEvenAndOddHeaders(archive: DocxArchive, current: SettingsState, side: string): Promise<string> {
  let path = current.path;
  if (path === null) {
    // Part names compare ignoring ASCII case, so a new part avoids every
    // stored name that matches it that way.
    path = 'word/settings.xml';
    for (let index = 1; storedPartPath(archive.listFiles(), path) !== undefined; index++) path = `word/settings${index}.xml`;
  }
  const settings = current.document ?? parseXml(`<w:settings xmlns:w="${OOXML.W_NS}"/>`);
  if (current.document) refuseUnsupportedSettings(settings, path, side, true);
  const root = settings.documentElement!;
  for (const element of Array.from(root.childNodes).filter(isElement)) {
    if (isWml(element, 'evenAndOddHeaders')) root.removeChild(element);
  }
  const switchElement = settings.createElementNS(OOXML.W_NS, `${root.prefix ? `${root.prefix}:` : ''}evenAndOddHeaders`);
  // After the last child that is, or stands for, a preceding setting; a
  // wrapper holding no settings does not constrain the position.
  const children = Array.from(root.childNodes).filter(isElement);
  const lastPreceding = children.reduce<Element | undefined>(
    (last, element) => (settingPosition(element) === 'preceding' ? element : last),
    undefined,
  );
  const following = lastPreceding ? children[children.indexOf(lastPreceding) + 1] : children[0];
  root.insertBefore(switchElement, following ?? null);
  archive.setFile(path, new XMLSerializer().serializeToString(settings));
  if (current.path === null) {
    const relationshipsXml = await archive.getFile(DOCUMENT_RELATIONSHIPS_PATH) ??
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${PACKAGE_RELATIONSHIPS_NS}"/>`;
    const relationships = parseXml(relationshipsXml);
    const ids = new Set(Array.from(relationships.getElementsByTagNameNS(PACKAGE_RELATIONSHIPS_NS, 'Relationship'))
      .map((element) => element.getAttribute('Id')));
    let index = 1;
    while (ids.has(`rIdSettings${index}`)) index++;
    const relationship = relationships.createElementNS(PACKAGE_RELATIONSHIPS_NS, 'Relationship');
    relationship.setAttribute('Id', `rIdSettings${index}`);
    relationship.setAttribute('Type', SETTINGS_RELATIONSHIP_TYPE);
    relationship.setAttribute('Target', posix.relative('word', path));
    relationships.documentElement!.appendChild(relationship);
    archive.setFile(DOCUMENT_RELATIONSHIPS_PATH, new XMLSerializer().serializeToString(relationships));
  }
  if (current.xml !== null) return path;
  const contentTypesXml = await archive.getFile(CONTENT_TYPES_PATH);
  if (!contentTypesXml) return path;
  const contentTypes = parseXml(contentTypesXml);
  const partName = `/${path}`;
  const declared = Array.from(contentTypes.getElementsByTagNameNS(CONTENT_TYPES_NS, 'Override'))
    .some((element) => element.getAttribute('PartName')?.toLowerCase() === partName.toLowerCase());
  if (declared) return path;
  const override = contentTypes.createElementNS(CONTENT_TYPES_NS, 'Override');
  override.setAttribute('PartName', partName);
  override.setAttribute('ContentType', SETTINGS_CONTENT_TYPE);
  contentTypes.documentElement!.appendChild(override);
  archive.setFile(CONTENT_TYPES_PATH, new XMLSerializer().serializeToString(contentTypes));
  return path;
}

/**
 * Put both inputs under the `w:evenAndOddHeaders` the redline will carry: on
 * when either document has it on, as Word's comparison publishes it. Inputs
 * whose switches agree are returned unchanged.
 */
export async function alignEvenAndOddHeaders(
  original: Buffer,
  revised: Buffer,
): Promise<EvenAndOddHeadersAlignment> {
  const [originalArchive, revisedArchive] = await Promise.all([
    DocxArchive.load(original),
    DocxArchive.load(revised),
  ]);
  const [originalSettings, revisedSettings] = await Promise.all([
    readSettings(originalArchive, 'original'),
    readSettings(revisedArchive, 'revised'),
  ]);
  const originalOn = evenAndOddHeadersEnabled(originalSettings.xml);
  const revisedOn = evenAndOddHeadersEnabled(revisedSettings.xml);
  const archives = { original: originalArchive, revised: revisedArchive };
  if (originalOn === revisedOn) return { original, revised, archives };
  const turnedOn = revisedOn;
  const [archive, settings, side] = turnedOn
    ? [originalArchive, originalSettings, 'original']
    : [revisedArchive, revisedSettings, 'revised'];
  const writtenPath = await turnOnEvenAndOddHeaders(archive, settings, side);
  const aligned = await archive.save();
  return {
    original: turnedOn ? aligned : original,
    revised: turnedOn ? revised : aligned,
    archives,
    change: {
      scope: 'settings',
      kind: turnedOn ? 'added' : 'removed',
      sectionIndex: 0,
      setting: {
        name: 'w:evenAndOddHeaders',
        // The redline is built on the revised package, so it carries this part.
        partPath: turnedOn ? revisedSettings.path! : writtenPath,
        projection: turnedOn ? 'reject' : 'accept',
      },
    },
  };
}

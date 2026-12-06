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
  settingsPartLocation,
} from './settingsPart.js';
import { UnsupportedTextBoxRevisionError } from './textBoxRevisionSafety.js';

const PACKAGE_RELATIONSHIPS_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const CONTENT_TYPES_NS = 'http://schemas.openxmlformats.org/package/2006/content-types';
const MC_NS = 'http://schemas.openxmlformats.org/markup-compatibility/2006';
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
  /** The `settings` entry to report when the inputs' switches differ. */
  change?: UnrepresentedChange;
}

const isElement = (node: Node): node is Element => node.nodeType === 1;
const isWml = (element: Element, name?: string): boolean =>
  element.namespaceURI === OOXML.W_NS && (name === undefined || element.localName === name);

/**
 * The WordprocessingML settings an `mc:AlternateContent` child of
 * `w:settings` may stand for: the children of each of its `mc:Choice` and
 * `mc:Fallback` branches.
 */
function alternateSettings(element: Element): Element[] {
  return Array.from(element.childNodes).filter(isElement)
    .filter((branch) => branch.namespaceURI === MC_NS)
    .flatMap((branch) => Array.from(branch.childNodes).filter(isElement));
}

/**
 * Refuse a settings part whose `w:evenAndOddHeaders` sits in an
 * `mc:AlternateContent` branch: which branch a reader takes decides the
 * switch, and the comparison reads only a direct child.
 */
function refuseAlternateSwitch(settings: Document, path: string, side: string): void {
  const wrapped = Array.from(settings.documentElement!.childNodes).filter(isElement)
    .some((child) => child.namespaceURI === MC_NS && alternateSettings(child)
      .some((setting) => isWml(setting, 'evenAndOddHeaders')));
  if (!wrapped) return;
  throw new UnsupportedTextBoxRevisionError([{
    index: 0,
    partPath: path,
    container: `${path} w:evenAndOddHeaders (${side} document)`,
    reason: 'w:evenAndOddHeaders inside mc:AlternateContent: which branch a reader selects decides whether even ' +
      'pages show the even header and footer, so the comparison cannot tell which pages each story is on',
  }]);
}

/** A package's settings part, parsed, with where it lives. */
async function readSettings(archive: DocxArchive, side: string): Promise<{
  path: string;
  related: boolean;
  xml: string | null;
  document: Document | null;
}> {
  const location = settingsPartLocation(await archive.getFile(DOCUMENT_RELATIONSHIPS_PATH));
  const xml = await archive.getFile(location.path);
  const document = xml === null ? null : parseXml(xml);
  if (document) refuseAlternateSwitch(document, location.path, side);
  return { ...location, xml, document };
}

/** Turn `w:evenAndOddHeaders` on in a package, creating its settings part if it has none. */
async function turnOnEvenAndOddHeaders(
  archive: DocxArchive,
  current: Awaited<ReturnType<typeof readSettings>>,
): Promise<void> {
  const { path, related } = current;
  const settings = current.document ?? parseXml(`<w:settings xmlns:w="${OOXML.W_NS}"/>`);
  const root = settings.documentElement!;
  for (const element of Array.from(root.childNodes).filter(isElement)) {
    if (isWml(element, 'evenAndOddHeaders')) root.removeChild(element);
  }
  const switchElement = settings.createElementNS(OOXML.W_NS, `${root.prefix ? `${root.prefix}:` : ''}evenAndOddHeaders`);
  // An mc:AlternateContent that stands for a preceding setting precedes the
  // switch too, so the sequence holds whichever branch a reader selects.
  const precedes = (element: Element): boolean =>
    (isWml(element) && PRECEDING_SETTINGS.has(element.localName ?? '')) ||
    (element.namespaceURI === MC_NS && alternateSettings(element)
      .some((setting) => isWml(setting) && PRECEDING_SETTINGS.has(setting.localName ?? '')));
  const children = Array.from(root.childNodes).filter(isElement);
  const lastPreceding = children.reduce<Element | undefined>((last, element) => (precedes(element) ? element : last), undefined);
  const following = lastPreceding
    ? children.slice(children.indexOf(lastPreceding) + 1)[0]
    : children[0];
  root.insertBefore(switchElement, following ?? null);
  archive.setFile(path, new XMLSerializer().serializeToString(settings));
  if (current.xml !== null && related) return;
  if (!related) {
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
  const contentTypesXml = await archive.getFile(CONTENT_TYPES_PATH);
  if (!contentTypesXml) return;
  const contentTypes = parseXml(contentTypesXml);
  const partName = `/${path}`;
  const declared = Array.from(contentTypes.getElementsByTagNameNS(CONTENT_TYPES_NS, 'Override'))
    .some((element) => element.getAttribute('PartName')?.toLowerCase() === partName.toLowerCase());
  if (declared) return;
  const override = contentTypes.createElementNS(CONTENT_TYPES_NS, 'Override');
  override.setAttribute('PartName', partName);
  override.setAttribute('ContentType', SETTINGS_CONTENT_TYPE);
  contentTypes.documentElement!.appendChild(override);
  archive.setFile(CONTENT_TYPES_PATH, new XMLSerializer().serializeToString(contentTypes));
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
  if (originalOn === revisedOn) return { original, revised };
  const turnedOn = revisedOn;
  const [archive, settings] = turnedOn
    ? [originalArchive, originalSettings]
    : [revisedArchive, revisedSettings];
  await turnOnEvenAndOddHeaders(archive, settings);
  const aligned = await archive.save();
  return {
    original: turnedOn ? aligned : original,
    revised: turnedOn ? revised : aligned,
    change: {
      scope: 'settings',
      kind: turnedOn ? 'added' : 'removed',
      sectionIndex: 0,
      setting: {
        name: 'w:evenAndOddHeaders',
        // The redline is built on the revised package, so it carries this part.
        partPath: revisedSettings.path,
        projection: turnedOn ? 'reject' : 'accept',
      },
    },
  };
}

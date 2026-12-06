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
 * even header and footer, where that document showed its default ones.
 *
 * @conformance ECMA-376 edition 5, Part 1 § 17.10.1
 * @see https://github.com/UseJunior/safe-docx/issues/1665
 */

import { DocxArchive, OOXML, parseXml, posix } from '@usejunior/docx-core';
import { XMLSerializer } from '@xmldom/xmldom';
import type { UnrepresentedChange } from '../compare-types.js';
import { evenAndOddHeadersEnabled } from './effectiveStoryBindings.js';

const R_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PACKAGE_RELATIONSHIPS_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const CONTENT_TYPES_NS = 'http://schemas.openxmlformats.org/package/2006/content-types';
const SETTINGS_RELATIONSHIP = `${R_NS}/settings`;
const SETTINGS_CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml';
const DOCUMENT_RELATIONSHIPS_PATH = 'word/_rels/document.xml.rels';
const CONTENT_TYPES_PATH = '[Content_Types].xml';
const DEFAULT_SETTINGS_PATH = 'word/settings.xml';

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

/** The settings part a package's document relationships name, else `word/settings.xml`. */
async function settingsPartPath(archive: DocxArchive): Promise<{ path: string; related: boolean }> {
  const relationshipsXml = await archive.getFile(DOCUMENT_RELATIONSHIPS_PATH);
  if (relationshipsXml) {
    const relationship = Array.from(
      parseXml(relationshipsXml).getElementsByTagNameNS(PACKAGE_RELATIONSHIPS_NS, 'Relationship'),
    ).find((element) => element.getAttribute('Type') === SETTINGS_RELATIONSHIP &&
      element.getAttribute('TargetMode') !== 'External');
    const target = relationship?.getAttribute('Target');
    if (target) {
      return {
        path: (target.startsWith('/') ? posix.normalize(target) : posix.normalize(posix.join('word', target)))
          .replace(/^\/+/u, ''),
        related: true,
      };
    }
  }
  return { path: DEFAULT_SETTINGS_PATH, related: false };
}

/** Turn `w:evenAndOddHeaders` on in a package, creating its settings part if it has none. */
async function turnOnEvenAndOddHeaders(archive: DocxArchive): Promise<void> {
  const { path, related } = await settingsPartPath(archive);
  const existing = await archive.getFile(path);
  const settings = parseXml(existing ?? `<w:settings xmlns:w="${OOXML.W_NS}"/>`);
  const root = settings.documentElement!;
  for (const element of Array.from(root.getElementsByTagNameNS(OOXML.W_NS, 'evenAndOddHeaders'))) {
    if (element.parentNode === root) root.removeChild(element);
  }
  const switchElement = settings.createElementNS(OOXML.W_NS, `${root.prefix ? `${root.prefix}:` : ''}evenAndOddHeaders`);
  const following = Array.from(root.childNodes).find((node) =>
    node.nodeType === 1 && !((node as Element).namespaceURI === OOXML.W_NS &&
      PRECEDING_SETTINGS.has((node as Element).localName ?? '')));
  root.insertBefore(switchElement, following ?? null);
  archive.setFile(path, new XMLSerializer().serializeToString(settings));
  if (existing !== null && related) return;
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
    relationship.setAttribute('Type', SETTINGS_RELATIONSHIP);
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
  const switchOf = async (archive: DocxArchive): Promise<boolean> =>
    evenAndOddHeadersEnabled(await archive.getFile((await settingsPartPath(archive)).path));
  const [originalOn, revisedOn] = await Promise.all([switchOf(originalArchive), switchOf(revisedArchive)]);
  if (originalOn === revisedOn) return { original, revised };
  const turnedOn = revisedOn;
  const target = turnedOn ? originalArchive : revisedArchive;
  await turnOnEvenAndOddHeaders(target);
  const aligned = await target.save();
  return {
    original: turnedOn ? aligned : original,
    revised: turnedOn ? revised : aligned,
    change: {
      scope: 'settings',
      kind: turnedOn ? 'added' : 'removed',
      sectionIndex: 0,
      setting: {
        element: 'evenAndOddHeaders',
        // The redline is built on the revised package, so it carries this part.
        partPath: (await settingsPartPath(revisedArchive)).path,
        projection: turnedOn ? 'reject' : 'accept',
      },
    },
  };
}

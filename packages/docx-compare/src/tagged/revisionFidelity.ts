import {
  assertRevisionFidelity, DocxArchive, parseXml, posix, readRevisionFidelityParts, RevisionFidelityViolation, serializeXml,
  type RevisionFidelityFailure, type RevisionFidelityParts,
} from '@usejunior/docx-core';
import { owningRelationshipsPath } from './storyRelationshipIdentity.js';
import { withFieldsInOneForm } from './fieldForms.js';
import type { TaggedCompareResult } from './pipeline.js';
import type { KeptLinkAddress } from './untrackedStoryWording.js';
import { withOriginalControlProperties, wordlessNoteSeparators } from './listedDifferences.js';
import { readSettingsXml, settingsXmlFromParts } from './settingsPart.js';
import { prepareInputs } from './preparedInputs.js';
import { renameBookmarkTargetsInXml, writeBookmarkLinksAsAnchors } from './bookmarkProjectionCompatibility.js';
import { resolveEffectiveStoryBindings } from './effectiveStoryBindings.js';
import { normalizeVolatilePagerefCachesForComparison } from '../fieldComparisonSemantics.js';
import { acceptAllChanges, rejectAllChanges, normalizeLayoutPreservingText } from './trackChangesAcceptorAst.js';

/**
 * The parts with text links to bookmarks written as `w:anchor`. The comparison
 * can rename a bookmark, and a name in a relationship cannot be put back for
 * the Reject view alone; an anchor can (#2079).
 */
function linksByBookmarkName(parts: RevisionFidelityParts): RevisionFidelityParts {
  return Object.fromEntries(Object.entries(parts).map(([path, xml]) => [
    path,
    /^word\/.*\.xml$/u.test(path)
      ? writeBookmarkLinksAsAnchors(xml, parts[posix.join(posix.dirname(path), '_rels', `${posix.basename(path)}.rels`)])
      : xml,
  ]));
}

/**
 * Validate final published bytes using comparison's established field and
 * revision projections. The inputs are read as they were compared: without
 * Word's `_GoBack` bookmark (#2116), and the source with the style ids of the
 * output, which decide whether a page number stands in a table of contents
 * (#2156).
 */
export async function assertComparisonRevisionFidelity(
  source: Uint8Array,
  intended: Uint8Array,
  output: Uint8Array,
  originalBookmarkNames: ReadonlyMap<string, string>,
  listed: Pick<TaggedCompareResult, 'keptLinkAddresses' | 'namedStorySlots' | 'unrepresentedChanges'> = {},
): Promise<void> {
  const prepared = await prepareInputs(source as Buffer, intended as Buffer);
  const [sourceParts, intendedParts, outputParts] = await Promise.all(
    [prepared.original, prepared.revised, output].map(async (bytes) => linksByBookmarkName(await readRevisionFidelityParts(bytes))),
  ) as [RevisionFidelityParts, RevisionFidelityParts, RevisionFidelityParts];
  // The parts inventory holds XML parts by their `.xml`/`.rels` names only,
  // so each package's selected settings part is read from its archive, as the
  // comparison read it (#1665).
  const settingsByParts = new Map<object, string | null>(await Promise.all(
    ([[sourceParts, source], [intendedParts, intended], [outputParts, output]] as const)
      .map(async ([parts, bytes]) => [parts, await readSettingsXml(await DocxArchive.load(bytes))] as [object, string | null]),
  ));
  const check = (output: RevisionFidelityParts): void => assertRevisionFidelity({source:sourceParts,intended:intendedParts,output},{
    project:(xml,side) => side === 'accept' ? acceptAllChanges(xml) : rejectAllChanges(xml),
    normalizeXml: (xml, side) => {
      const restored = side === 'reject' && originalBookmarkNames.size > 0
        ? renameBookmarkTargetsInXml(xml, originalBookmarkNames).xml
        : xml;
      return withFieldsInOneForm(
        /PAGEREF/iu.test(restored) ? normalizeVolatilePagerefCachesForComparison(restored) : restored);
    },
    normalizeText:normalizeLayoutPreservingText,
    checkFormatting: false,
    checkAnchors: false,
    resolveStoryBindings: (documentXml, parts) => resolveEffectiveStoryBindings({
      documentXml,
      relationshipsXml: parts['word/_rels/document.xml.rels'],
      settingsXml: settingsByParts.has(parts) ? settingsByParts.get(parts)! : settingsXmlFromParts(parts),
    }).slots.flatMap(slot => slot.targetPath ? [{ ...slot, targetPath: slot.targetPath }] : []),
  });
  const published = failuresOf(() => check(outputParts));
  if (published.length === 0) return;
  const { keptLinkAddresses = [], namedStorySlots = [], unrepresentedChanges = [] } = listed;
  // Reject All is read with each listed link and control property as the
  // original has it, and without the differences the list names in full.
  // Accept All is read as published.
  const restoredParts = withOriginalControlProperties(
    withOriginalLinkAddresses(outputParts, keptLinkAddresses), sourceParts, unrepresentedChanges);
  settingsByParts.set(restoredParts, settingsByParts.get(outputParts) ?? null);
  const named = new Set([...namedStorySlots, ...wordlessNoteSeparators(outputParts, sourceParts, unrepresentedChanges)]);
  const failures = [
    ...failuresOf(() => check(restoredParts)).filter(({ side, part }) => side === 'reject' && !named.has(part)),
    ...published.filter(({ side }) => side === 'accept'),
  ];
  if (failures.length > 0) throw new RevisionFidelityViolation(failures);
}

function failuresOf(check: () => void): RevisionFidelityFailure[] {
  try {
    check();
    return [];
  } catch (error) {
    if (error instanceof RevisionFidelityViolation) return error.failures;
    throw error;
  }
}

/**
 * The output with each link that `unrepresentedChanges` lists put back to the
 * original's address (#2124). Nothing else about the link is changed, so its
 * words and its place are still checked.
 */
function withOriginalLinkAddresses(
  parts: RevisionFidelityParts,
  keptLinkAddresses: readonly KeptLinkAddress[],
): RevisionFidelityParts {
  const restored: Record<string, string> = { ...parts };
  for (const { partPath, relationshipId, original } of keptLinkAddresses) {
    const path = owningRelationshipsPath(partPath);
    if (!restored[path]) continue;
    const document = parseXml(restored[path]);
    for (const relationship of Array.from(document.getElementsByTagName('*'))) {
      if (relationship.localName === 'Relationship' && relationship.getAttribute('Id') === relationshipId) {
        relationship.setAttribute('Target', original);
      }
    }
    restored[path] = serializeXml(document);
  }
  return restored;
}

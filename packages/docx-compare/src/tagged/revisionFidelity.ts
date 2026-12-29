import { assertRevisionFidelity, DocxArchive, posix, readRevisionFidelityParts, type RevisionFidelityParts } from '@usejunior/docx-core';
import { readSettingsXml, settingsXmlFromParts } from './settingsPart.js';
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

/** Validate final published bytes using comparison's established field and revision projections. */
export async function assertComparisonRevisionFidelity(
  source: Uint8Array,
  intended: Uint8Array,
  output: Uint8Array,
  originalBookmarkNames: ReadonlyMap<string, string>,
): Promise<void> {
  const [sourceParts, intendedParts, outputParts] = await Promise.all(
    [source, intended, output].map(async (bytes) => linksByBookmarkName(await readRevisionFidelityParts(bytes))),
  ) as [RevisionFidelityParts, RevisionFidelityParts, RevisionFidelityParts];
  // The parts inventory holds XML parts by their `.xml`/`.rels` names only,
  // so each package's selected settings part is read from its archive, as the
  // comparison read it (#1665).
  const settingsByParts = new Map<object, string | null>(await Promise.all(
    ([[sourceParts, source], [intendedParts, intended], [outputParts, output]] as const)
      .map(async ([parts, bytes]) => [parts, await readSettingsXml(await DocxArchive.load(bytes))] as [object, string | null]),
  ));
  assertRevisionFidelity({source:sourceParts,intended:intendedParts,output:outputParts},{
    project:(xml,side) => side === 'accept' ? acceptAllChanges(xml) : rejectAllChanges(xml),
    normalizeXml: (xml, side) => {
      const restored = side === 'reject' && originalBookmarkNames.size > 0
        ? renameBookmarkTargetsInXml(xml, originalBookmarkNames).xml
        : xml;
      return /PAGEREF/iu.test(restored) ? normalizeVolatilePagerefCachesForComparison(restored) : restored;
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
}

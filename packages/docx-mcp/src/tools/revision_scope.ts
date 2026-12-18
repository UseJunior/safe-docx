import {
  classifyRevisionStory,
  listNumberingPropertyChanges,
  listStylePropertyChanges,
  type DocxDocument,
  type RevisionStory,
} from '@usejunior/docx-core';

/**
 * What `has_tracked_changes` and `extract_revisions` inspect (#1643).
 *
 * Content stories are the ones the accept/reject sweeps visit, taken from
 * docx-core's own enumeration (`DocxDocument.getRevisionStoryClones`) so the
 * two read tools can never check a different set of parts than accept/reject
 * resolve. Definition parts (style and numbering definitions) hold
 * property-change records accept/reject also resolve; the read tools skip
 * them unless the caller passes `include_definition_changes`, because
 * definition edits are usually formatting noise, but they always report how
 * many records they skipped.
 */

export type RevisionScopeStory = {
  part: string;
  story: RevisionStory | null;
  doc: Document;
};

export type RevisionScopeDefinition = {
  part: string;
  story: 'style_definitions' | 'numbering_definitions';
  doc: Document;
  /** Property-change records accept/reject would resolve in this part. */
  records: number;
};

export type RevisionScope = {
  stories: RevisionScopeStory[];
  definitions: RevisionScopeDefinition[];
};

/** Fields both tools add to their responses to say what was checked. */
export type RevisionScopeReport = {
  scope: 'all_stories' | 'all_stories_and_definitions';
  include_definition_changes: boolean;
  /** Every part inspected, document.xml first. */
  parts_checked: string[];
  /** Definition parts present in the package but not inspected (empty when included). */
  definition_parts_not_checked: string[];
  /** Property-change records in the parts not inspected (0 when included). */
  definition_changes_skipped: number;
};

const STORY_ORDER: ReadonlyArray<RevisionStory> = [
  'body', 'header', 'footer', 'footnote', 'endnote', 'comment', 'glossary',
];

function storyRank(story: RevisionStory | null): number {
  const rank = story ? STORY_ORDER.indexOf(story) : -1;
  return rank === -1 ? STORY_ORDER.length : rank;
}

export async function collectRevisionScope(doc: DocxDocument): Promise<RevisionScope> {
  const stories = (await doc.getRevisionStoryClones())
    .map((s, index) => ({ part: s.part, story: classifyRevisionStory(s.doc), doc: s.doc, index }))
    // Reading order (body, headers/footers, notes, comments, glossary); the
    // enumeration's path order is kept within one kind.
    .sort((a, b) => storyRank(a.story) - storyRank(b.story) || a.index - b.index)
    .map(({ part, story, doc }) => ({ part, story, doc }));

  const { styles, numbering } = doc.getRevisionDefinitionPartClones();
  const definitions: RevisionScopeDefinition[] = [];
  if (styles) {
    definitions.push({
      part: styles.part,
      story: 'style_definitions',
      doc: styles.doc,
      records: listStylePropertyChanges(styles.doc).length,
    });
  }
  if (numbering) {
    definitions.push({
      part: numbering.part,
      story: 'numbering_definitions',
      doc: numbering.doc,
      records: listNumberingPropertyChanges(numbering.doc).length,
    });
  }
  return { stories, definitions };
}

/** The part names (and definition record counts) a report is built from; cacheable. */
export type RevisionScopeSummary = {
  stories: ReadonlyArray<{ part: string }>;
  definitions: ReadonlyArray<{ part: string; records: number }>;
};

export function summarizeRevisionScope(scope: RevisionScope): RevisionScopeSummary {
  return {
    stories: scope.stories.map((s) => ({ part: s.part })),
    definitions: scope.definitions.map((d) => ({ part: d.part, records: d.records })),
  };
}

export function reportRevisionScope(scope: RevisionScopeSummary, includeDefinitions: boolean): RevisionScopeReport {
  const storyParts = scope.stories.map((s) => s.part);
  const definitionParts = scope.definitions.map((d) => d.part);
  return {
    scope: includeDefinitions ? 'all_stories_and_definitions' : 'all_stories',
    include_definition_changes: includeDefinitions,
    parts_checked: includeDefinitions ? [...storyParts, ...definitionParts] : storyParts,
    definition_parts_not_checked: includeDefinitions ? [] : definitionParts,
    definition_changes_skipped: includeDefinitions
      ? 0
      : scope.definitions.reduce((sum, d) => sum + d.records, 0),
  };
}

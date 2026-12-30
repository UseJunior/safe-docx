import type { UnrepresentedChange } from './compare-types.js';

function describeScope(change: UnrepresentedChange): string {
  if (change.scope === 'section') return 'section properties';
  if (change.scope === 'contentControl') {
    const control = change.contentControl;
    const identity = [
      control?.tag !== undefined ? `tag "${control.tag}"` : undefined,
      control?.alias !== undefined ? `alias "${control.alias}"` : undefined,
      control?.id !== undefined ? `id ${control.id}` : undefined,
      control?.customXmlElement !== undefined ? `element "${control.customXmlElement}"` : undefined,
      control?.customXmlUri !== undefined ? `namespace "${control.customXmlUri}"` : undefined,
    ].filter((part) => part !== undefined);
    if (control?.element === 'sdt' || control?.element === 'customXml') {
      const noun = control.element === 'sdt' ? 'block content control' : 'block custom XML element';
      return `${noun} (w:${control.element} #${control.index + 1}${identity.length > 0 ? `, ${identity.join(', ')}` : ''})`;
    }
    const noun = control?.element === 'customXmlPr' ? 'custom XML element' : 'content control';
    const ordinal = control ? `${noun} #${control.index + 1}` : noun;
    const element = control?.element ?? 'sdtPr';
    const story = control?.story !== undefined
      ? ` in ${control.story} ${control.noteId ?? ''} (${control.partPath ?? `word/${control.story}s.xml`})`.replace('  ', ' ')
      : '';
    return `properties (w:${element}${control?.properties?.length ? `: ${control.properties.join(', ')}` : ''}) of ${ordinal}${identity.length > 0 ? ` (${identity.join(', ')})` : ''}${story}`;
  }
  if (change.scope === 'picture') {
    const picture = change.picture;
    if (!picture) return 'picture';
    const story = picture.story === 'body'
      ? 'the main story'
      : `the ${change.role ? `${change.role} ` : ''}${picture.story} (${picture.partPath})`;
    const name = picture.name !== undefined ? ` "${picture.name}"` : '';
    const target = picture.target !== undefined ? ` -> ${picture.target}` : '';
    return `picture${name} (w:${picture.element} #${picture.index + 1}, relationship ${picture.relationshipId}${target}) ` +
      `in ${story}`;
  }
  if (change.scope === 'drawing') {
    const drawing = change.drawing;
    const shape = 'drawing (text box or picture size, position or wrap)';
    if (!drawing) return shape;
    const story = drawing.story === 'body'
      ? 'the main story'
      : `the ${change.role ? `${change.role} ` : ''}${drawing.story} (${drawing.partPath})`;
    const name = drawing.name !== undefined ? ` "${drawing.name}"` : '';
    return `${shape}${name} (w:${drawing.element}, text box #${drawing.index + 1}) in ${story}`;
  }
  if (change.scope === 'table') {
    const source = change.kind === 'added' ? 'revised' : 'original';
    return `table with no rows${change.table ? ` (w:tbl #${change.table.index + 1} of the ${source} document)` : ''}`;
  }
  if (change.scope === 'numbering') {
    const numbering = change.numbering;
    if (!numbering) return 'list definition';
    const definition = numbering.definition === 'abstractNum'
      ? `abstract list definition ${numbering.abstractNumId ?? ''}`.trim()
      : `list instance ${numbering.numId ?? ''}`.trim();
    const level = numbering.ilvl !== undefined ? `, level ${numbering.ilvl}` : '';
    return `${definition}${level} (${numbering.elements.join(', ')}) in ${numbering.partPath}`;
  }
  if (change.scope === 'style') {
    const style = change.style;
    if (!style) return 'style definition';
    if (style.type === 'documentDefaults') {
      return `document default formatting (${style.elements.join(', ')}) in ${style.partPath}`;
    }
    const detail = change.kind === 'changed' ? ` (${style.elements.join(', ')})` : '';
    return `${style.type} style ${style.styleId}${detail} in ${style.partPath}`;
  }
  return change.role ? `${change.role} ${change.scope}` : change.scope;
}

/**
 * The warning for a setting no revision can carry (`settings` scope). For
 * `w:evenAndOddHeaders` the redline keeps the switch on, so one projection's
 * even pages differ from its source document (#1665).
 */
function settingWarning(change: UnrepresentedChange): string {
  const name = change.setting?.name ?? 'a setting';
  const partPath = change.setting?.partPath ?? 'word/settings.xml';
  const projection = change.setting?.projection === undefined
    ? undefined
    : change.setting.projection === 'reject' ? 'Reject All' : 'Accept All';
  if (name === 'w:evenAndOddHeaders') {
    const source = projection === 'Accept All' ? 'revised' : 'original';
    return `Unrepresented change: different even-page headers and footers (${name} in ${partPath}) ` +
      `turned ${change.kind === 'added' ? 'on' : 'off'} by the revised document. The settings part takes no ` +
      'revision, so the redline keeps the setting on, as Word\'s comparison does' +
      (projection
        ? `, and ${projection} keeps it on too: its even pages show the even header and footer, which may be ` +
          `empty, where the ${source} document shows the default ones.`
        : '.') +
      ' Review that part manually.';
  }
  return `Unrepresented change: ${change.kind} setting ${name} in ${partPath}: the settings part takes no revision, ` +
    'so the output carries the revised value without one' +
    (projection ? `, and ${projection} displays differently from its source document` : '') +
    '. Review that part manually.';
}

/** The warning for a footnote or endnote separator or continuation notice (`noteSeparator` scope, #2011). */
function noteSeparatorWarning(change: UnrepresentedChange): string {
  const names = {
    separator: 'separator', continuationSeparator: 'continuation separator', continuationNotice: 'continuation notice',
  };
  const entry = change.noteSeparator;
  const notes = entry?.partPath === 'word/endnotes.xml' ? 'endnote' : 'footnote';
  return `Unrepresented change: ${change.kind} ${notes} ${entry ? names[entry.type] : 'separator'}` +
    `${entry ? ` in ${entry.partPath}` : ''} has no tracked-change markup in the redline; ` +
    (change.kind === 'removed'
      ? 'the redline leaves it out, as the revised document does, and Reject All does not restore it.'
      : 'the redline carries the revised document\'s version, which Reject All keeps.') +
    ' Review that part manually.';
}

/** The warning for text stored for later use (`buildingBlock` scope, #2072). */
function buildingBlockWarning(change: UnrepresentedChange): string {
  const block = change.buildingBlock;
  return `Unrepresented change: ${change.kind} building block${block ? ` "${block.name}" (gallery ${block.gallery}) in ${block.partPath}` : ''}: ` +
    (block?.gallery === 'placeholder'
      ? 'it holds the placeholder text of a content control. '
      : 'its text is stored in the document and can be inserted, but no page shows it. ') +
    (change.kind === 'removed'
      ? 'The redline leaves it out, as the revised document does, and Reject All does not restore it.'
      : 'The redline carries the revised document\'s version, which Reject All keeps.') +
    ' Review it manually.';
}

/** The warning for a deleted or changed reply (#2109), or for a comment that was resolved or reopened (#2150): `comment` scope. */
function commentWarning(change: UnrepresentedChange): string {
  const { comment } = change;
  const text = comment && comment.text.length > 80 ? `${comment.text.slice(0, 79)}…` : comment?.text;
  const name = comment ? ` "${text}" by ${comment.author || 'an unnamed author'}` : '';
  if (comment?.resolved !== undefined) {
    const [is, was] = comment.resolved ? ['resolved', 'open'] : ['open', 'resolved'];
    return `Unrepresented change: the comment${name} is ${is} in the revised document and ${was} in the original. ` +
      'Word cannot track this, and Accept All and Reject All do not change it. Set the state manually.';
  }
  const reply = `reply${name} to a comment`;
  if (change.kind === 'changed') {
    return `Unrepresented change: the ${reply} stands at another place in the revised document. ` +
      'The redline has it twice, because Word would remove the whole thread with a tracked deletion of the first. ' +
      'Accept All keeps both. Delete one of them manually.';
  }
  return `Unrepresented change: the revised document no longer has the ${reply}. ` +
    'The redline keeps it without a tracked deletion, because Word would remove the whole thread with it. ' +
    'Accept All keeps it too. If its text changed, the new reply is tracked as added. Delete the old reply manually.';
}

/** The unmarked words and link addresses of a header or footer (#2124). */
function storyWordingWarning(change: UnrepresentedChange): string {
  const quoted = (text: string): string => (text === '' ? 'no text' : `"${text}"`);
  return (change.wording
    ? ` Original text: ${quoted(change.wording.original)}. Revised text: ${quoted(change.wording.revised)}.`
    : '') +
    (change.linkAddresses ?? []).map(({ text, original, revised }) =>
      ` The link ${quoted(text)} led to ${original} and now leads to ${revised}.`).join('');
}

function isWholeContainer(change: UnrepresentedChange): boolean {
  return change.scope === 'contentControl'
    && (change.contentControl?.element === 'sdt' || change.contentControl?.element === 'customXml');
}

/**
 * Render one caller-facing warning per unrepresented change.
 *
 * `compareDocuments` reports `unrepresentedChanges` when an input difference
 * is preserved in the output package (always revised-based) without any
 * revision markup describing it. A caller that only reads `stats` sees a
 * clean success and never learns that part of the difference is missing from
 * the redline (#1029). Every surface that writes a redline passes the
 * structured list through and emits these strings as `warnings`.
 */
export function formatUnrepresentedChangeWarnings(
  changes: readonly UnrepresentedChange[] | undefined,
): string[] {
  if (!changes || changes.length === 0) return [];
  return changes.map((change) => change.scope === 'formatting' && change.formatting
    ? `Reject All may leave different formatting in ${change.formatting.partPath}` +
      (change.formatting.textBoxIndex === undefined ? '' : `, text box ${change.formatting.textBoxIndex + 1}`) +
      `, original paragraph ${change.formatting.paragraphIndex + 1} (${change.formatting.properties.join(', ')}). Review this paragraph.`
    : change.scope === 'settings'
    ? settingWarning(change)
    : change.scope === 'noteSeparator'
    ? noteSeparatorWarning(change)
    : change.scope === 'buildingBlock'
    ? buildingBlockWarning(change)
    : change.scope === 'comment'
    ? commentWarning(change)
    : isWholeContainer(change)
    ? `Unrepresented change: ${change.kind} ${describeScope(change)} in section ${change.sectionIndex + 1} ` +
      `(sectionIndex ${change.sectionIndex}): the redline tracks its content, but the container itself takes no ` +
      `revision, so ${change.kind === 'added' ? 'Reject All' : 'Accept All'} leaves it empty. Review that part manually.`
    :
    `Unrepresented change: ${change.kind} ${describeScope(change)}` +
    // A style applies wherever it is referenced, not in one section.
    (change.scope === 'style' ? ' ' : ` in section ${change.sectionIndex + 1} (sectionIndex ${change.sectionIndex}) `) +
    'has no tracked-change markup in the redline; ' +
    (change.scope === 'drawing'
      ? 'the redline shows the revised shape, which Reject All keeps. Review that part manually.'
      : change.scope === 'numbering'
        ? 'the redline carries the revised list definition for it, which Reject All keeps. Review that part manually.'
      : change.scope === 'style'
        ? change.kind === 'removed'
          ? 'the redline defines it only if deleted text, earlier formatting or another such style needs it, and then ' +
            'Accept All keeps the definition. Review that part manually.'
          : 'the redline carries the revised styles for it, which Reject All keeps. Review that part manually.'
      : change.scope === 'table'
        ? `no revision can mark a table without rows, so the redline leaves it out and ` +
          `${change.kind === 'added' ? 'Accept All' : 'Reject All'} lacks it. It holds no text. Review that part manually.`
        : 'the output carries the revised state for it without a revision. Review that part manually.') +
    storyWordingWarning(change),
  );
}

/** One-line summary for appending to a success message. */
export function summarizeUnrepresentedChanges(
  changes: readonly UnrepresentedChange[] | undefined,
): string | undefined {
  if (!changes || changes.length === 0) return undefined;
  const noun = changes.length === 1 ? 'input difference is' : 'input differences are';
  return `WARNING: ${changes.length} ${noun} not represented by tracked changes in the redline; see unrepresented_changes and warnings.`;
}

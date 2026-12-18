export * from './document.js';
export * from './document_view.js';
export * from './structural_validation.js';
export * from './errors.js';
export * from './conformance.js';
export * from './list_labels.js';
export * from './layout.js';
export * from './matching.js';
export * from './namespaces.js';
export * from './numbering.js';
export * from './paragraph_numbering.js';
export * from './paragraph_list_numbering.js';
export * from './empty_numbered_paragraph.js';
export { canSafelyRemoveEmptyParagraph } from './paragraph_structure.js';
export * from './semantic_tags.js';
export * from './serialize_markdown.js';
export * from './serialize_html.js';
export * from './serialize_plaintext.js';
export * from './serialize_blocks.js';
export * from './styles.js';
export * from './symbol_run_content.js';
export * from './run_content_visible_text.js';
export * from './text.js';
export * from './body_fields.js';
export * from './paragraph-index.js';
export * from './xml.js';
export * from './code_unit_order.js';
export * from './bounded_spread.js';
export * from './dom-helpers.js';
export * from './zip.js';
export * from './merge_runs.js';
export * from './minimal_save.js';
export * from './simplify_redlines.js';
export * from './validate_document.js';
export * from './validate_ai_revisions.js';
export * from '../revisions/vocabulary.js';
export * from '../revisions/parts.js';
export * from './part-paths.js';
export * from './accept_changes.js';
export * from './reject_changes.js';
export * from './numbering_revisions.js';
export * from './style_revisions.js';
export * from './section_boundary_references.js';
export { retainLeadingParagraphFormatting, isEmptyParagraphFormattingRun } from './paragraph_merge_formatting.js';
export * from './accept_ai_edits.js';
export * from './extract_revisions.js';
export * from './comments.js';
export * from './footnotes.js';
export * from './note_conversion.js';
export * from './relationships.js';
export * from './opc-target.js';
export * from './sectPrAudit.js';
export * from './sections.js';
export * from './header_footer.js';
export * from './document_properties.js';
export * from './formatting_tags.js';
export * from './prevent_double_elevation.js';
export * from './tables.js';
export * from './table_rows.js';
export * from './table_columns.js';
export * from './table_cells.js';
export * from './content_fingerprint.js';
export * from './field_evaluation.js';
export * from './locator.js';
export { buildTableMetaMap, deriveTableContext, type TableMeta } from './table_context.js';
export {
  getW14ParaId,
  getParagraphBookmarkId,
  getParagraphBookmarkNames,
  findParagraphByBookmarkId,
  collectBookmarkReservation,
  cleanupInternalBookmarks,
  insertParagraphBookmarks,
  insertSingleParagraphBookmark,
} from './bookmarks.js';
export type { ParagraphBookmark } from './bookmarks.js';

export { resolveTableCellRevisions } from './table_cell_revisions.js';
export { resolveCustomXmlRangeRevisions } from './custom_xml_range_revisions.js';
export type { CustomXmlRangeResolution } from './custom_xml_range_revisions.js';

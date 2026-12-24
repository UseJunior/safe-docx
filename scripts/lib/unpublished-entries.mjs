/**
 * Entries of a published package's `exports` that are deliberately left out of
 * its tarball. Tests in this repository import them by name; for a caller who
 * installs the package the import fails (#1912). Three checks read this list:
 *   - check_package_subpath_imports.mjs lets only code that is not shipped import them;
 *   - generate-api-report.mjs names them without itemising them;
 *   - packages/docx-compare/scripts/check-packed-consumers.mjs asserts that
 *     they cannot be imported from the installed tarballs.
 */
export const UNPUBLISHED_ENTRIES = [
  { package: '@usejunior/docx-core', entry: './testing' },
  { package: '@usejunior/docx-compare', entry: './testing' },
];

export function isUnpublishedEntry(packageName, entry) {
  return UNPUBLISHED_ENTRIES.some((item) => item.package === packageName && item.entry === entry);
}

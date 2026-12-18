/**
 * Lists the documents the checks run over: the in-repo set (fixed roots) and
 * an external set described by a manifest.json. Deduplicated by SHA-256.
 */
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../..');

/** Repository-relative roots holding tracked Word documents. Keep in one place. */
export const IN_REPO_DOCUMENT_ROOTS: readonly string[] = [
  'tests/test_documents',
  'packages/docx-compare/src/testing/fixtures',
  'packages/docx-render-verifier/fixtures',
  'scripts/oracle/word/evidence',
];

/**
 * The ordinary vitest run covers only in-repo documents up to this size, so
 * the test file stays fast; the runner script covers every document.
 */
export const VITEST_DOCUMENT_MAX_BYTES = 25_000;

export const EXTERNAL_SET_ENV = 'SAFE_DOCX_TEST_DOCUMENTS_DIR';

const DOC_EXTENSIONS = ['.docx', '.dotx', '.docm', '.dotm', '.odt'];

export type DocumentFormat = 'docx' | 'dotx' | 'docm' | 'dotm' | 'odt' | 'flat-opc' | 'other';

export interface DocumentEntry {
  sha256: string;
  /** Repository- or set-relative path, for humans only (not stored in results). */
  label: string;
  absolutePath: string;
  format: DocumentFormat;
  origin: 'in-repo' | 'external';
}

export function sha256Hex(data: Uint8Array): string {
  return createHash('sha256').update(data).digest('hex');
}

function formatOf(path: string): DocumentFormat {
  const lower = path.toLowerCase();
  for (const ext of DOC_EXTENSIONS) if (lower.endsWith(ext)) return ext.slice(1) as DocumentFormat;
  return 'other';
}

function walkFiles(dir: string, out: string[]): void {
  for (const name of readdirSync(dir).sort()) {
    if (name.startsWith('~$')) continue; // Word lock files
    const full = join(dir, name);
    const st = statSync(full);
    if (st.isDirectory()) walkFiles(full, out);
    else if (st.isFile() && formatOf(name) !== 'other') out.push(full);
  }
}

export function listInRepoDocuments(repoRoot: string = REPO_ROOT): DocumentEntry[] {
  const entries: DocumentEntry[] = [];
  for (const root of IN_REPO_DOCUMENT_ROOTS) {
    const abs = join(repoRoot, root);
    if (!existsSync(abs)) continue;
    const files: string[] = [];
    walkFiles(abs, files);
    for (const file of files) {
      entries.push({
        sha256: sha256Hex(readFileSync(file)),
        label: relative(repoRoot, file).split(sep).join('/'),
        absolutePath: file,
        format: formatOf(file),
        origin: 'in-repo',
      });
    }
  }
  return entries;
}

export interface ManifestFileEntry {
  path: string;
  sha256: string;
  size: number;
  format?: string;
  container?: string;
  encrypted?: boolean;
}

/** The one place that knows where the manifest keeps its file entries. */
export function manifestFileEntries(manifest: unknown): ManifestFileEntry[] {
  const files = (manifest as { files?: unknown })?.files;
  if (!Array.isArray(files)) throw new Error('manifest.json has no "files" array');
  return files as ManifestFileEntry[];
}

/**
 * Lists the external set. Hashes come from the manifest; the fetch script has
 * already verified them, so they are not recomputed here.
 */
export function listExternalDocuments(setDir: string): DocumentEntry[] {
  const manifest = JSON.parse(readFileSync(join(setDir, 'manifest.json'), 'utf8'));
  return manifestFileEntries(manifest).map((file) => {
    const fmt = (file.format ?? formatOf(file.path)) as DocumentFormat;
    return {
      sha256: file.sha256,
      label: file.path,
      absolutePath: join(setDir, file.path),
      format: DOC_EXTENSIONS.includes(`.${fmt}`) || fmt === 'flat-opc' ? fmt : 'other',
      origin: 'external' as const,
    };
  });
}

/**
 * Deduplicate by SHA-256 and sort by SHA-256. When the same bytes appear more
 * than once (possibly under different formats), the winner is deterministic:
 * in-repo before external, then the lowest label by code-unit order.
 */
export function dedupeDocuments(entries: DocumentEntry[]): DocumentEntry[] {
  const better = (a: DocumentEntry, b: DocumentEntry): boolean => {
    if (a.origin !== b.origin) return a.origin === 'in-repo';
    return a.label < b.label;
  };
  const seen = new Map<string, DocumentEntry>();
  for (const entry of entries) {
    const current = seen.get(entry.sha256);
    if (!current || better(entry, current)) seen.set(entry.sha256, entry);
  }
  return [...seen.values()].sort((a, b) => (a.sha256 < b.sha256 ? -1 : a.sha256 > b.sha256 ? 1 : 0));
}

/** In-repo set, plus the external set when `SAFE_DOCX_TEST_DOCUMENTS_DIR` is set. */
export function listDocumentSet(env: NodeJS.ProcessEnv = process.env, opts: { inRepo?: boolean } = {}): DocumentEntry[] {
  const entries = opts.inRepo === false ? [] : listInRepoDocuments();
  const external = env[EXTERNAL_SET_ENV];
  if (external) entries.push(...listExternalDocuments(external));
  return dedupeDocuments(entries);
}

import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);
const npmEntry = process.env.npm_execpath;
const packages = new URL('packages/', root);
const workspaces = new Map();
for (const entry of readdirSync(packages, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;
  const manifestUrl = new URL(`${entry.name}/package.json`, packages);
  if (!existsSync(manifestUrl)) continue;
  const manifest = JSON.parse(readFileSync(manifestUrl, 'utf8'));
  workspaces.set(manifest.name, manifest);
}

const order = new Set();
const visiting = new Set();
function visit(name) {
  if (order.has(name) || !workspaces.has(name)) return;
  if (visiting.has(name)) throw new Error(`Workspace build dependency cycle at ${name}`);
  visiting.add(name);
  const { dependencies, optionalDependencies, peerDependencies } = workspaces.get(name);
  for (const dependency of Object.keys({ ...dependencies, ...optionalDependencies, ...peerDependencies })) {
    visit(dependency);
  }
  visiting.delete(name);
  order.add(name);
}

for (const name of workspaces.keys()) visit(name);
for (const name of order) {
  const { scripts } = workspaces.get(name);
  const script = scripts?.['build:workspace'] ? 'build:workspace' : 'build';
  if (!scripts?.[script]) continue;
  const args = ['run', script, '--workspace', name];
  const result = spawnSync(npmEntry ? process.execPath : 'npm', npmEntry ? [npmEntry, ...args] : args, {
    cwd: fileURLToPath(root),
    stdio: 'inherit',
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

#!/usr/bin/env node
/**
 * The python-docx arm's only tool: a minimal stdio MCP server exposing
 * `run_python`, which runs a Python 3 script in the clean room with the
 * throwaway venv's interpreter (python-docx and lxml installed).
 *
 *   node python-runner-mcp.mjs --room <dir> --python <venv>/bin/python
 *
 * Each script runs under macOS sandbox-exec with the network denied, writes
 * allowed only inside the room (and /dev), and reads of the user's home
 * directory denied, so the script cannot reach the repo, the network or
 * anything but the input document. The interpreter runs with -I -B
 * (isolated mode, no bytecode files), the script arrives on stdin, and the
 * working directory is the room.
 *
 * Written against the MCP stdio transport directly (newline-delimited
 * JSON-RPC) so it has no dependency beyond Node.
 */
import { spawnSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import path from 'node:path';

const argv = process.argv.slice(2);
const room = realpathSync(path.resolve(argv[argv.indexOf('--room') + 1]));
const python = argv[argv.indexOf('--python') + 1];
// The venv root (python is <venv>/bin/python); resolved so /tmp -> /private/tmp matches the profile.
const venvDir = realpathSync(path.resolve(path.dirname(python), '..'));
const pythonPrefix = pythonBasePrefix(python);
const TIMEOUT_MS = 120_000;
const MAX_OUTPUT = 20_000;

const sbString = (s) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

/** The interpreter's own install (sys.base_prefix), resolved, so the sandbox can let it load its stdlib. */
function pythonBasePrefix(pythonPath) {
  const out = spawnSync(pythonPath, ['-I', '-c', 'import sys; print(sys.base_prefix)'], { encoding: 'utf8' });
  if (out.status !== 0) throw new Error(`cannot run ${pythonPath}: ${out.stderr}`);
  return realpathSync(out.stdout.trim());
}

/** System locations an interpreter and its shared libraries are loaded from; none holds user data. */
export const SYSTEM_READ_ROOTS = ['/usr', '/bin', '/System', '/Library', '/private/etc', '/private/var/db/timezone', '/dev', '/opt/homebrew', '/usr/local'];

/**
 * Seatbelt profile, as an allowlist: no network; no writes outside the room;
 * file contents and directory listings readable only in the room, the venv,
 * the interpreter's own install and the system library roots above. File
 * metadata stays readable so the interpreter can resolve its own path. So a
 * script cannot read the repo, the corpus cache, other runs, the user's home
 * or any other mount, wherever they live.
 */
export function sandboxProfile(roomDir, venvDir, pythonPrefix) {
  const readable = [roomDir, venvDir, pythonPrefix, ...SYSTEM_READ_ROOTS].map((dir) => `(subpath ${sbString(dir)})`).join(' ');
  return [
    '(version 1)',
    '(allow default)',
    '(deny network*)',
    '(deny file-read-data)',
    `(allow file-read-data (literal "/") ${readable})`,
    `(deny file-write* (require-all (require-not (subpath ${sbString(roomDir)})) (require-not (subpath "/dev"))))`,
  ].join('\n');
}

const TOOL = {
  name: 'run_python',
  description: [
    'Run a Python 3 script in the working folder and return its exit code, stdout and stderr.',
    'python-docx (import docx) and lxml are installed; nothing else beyond the standard library.',
    'There is no network access. The working folder holds the input document; write output files there.',
    `Scripts time out after ${TIMEOUT_MS / 1000} seconds; output is truncated to ${MAX_OUTPUT} characters per stream.`,
  ].join(' '),
  inputSchema: {
    type: 'object',
    properties: { code: { type: 'string', description: 'The complete Python 3 source to run.' } },
    required: ['code'],
  },
};

function truncate(text) {
  return text.length > MAX_OUTPUT ? `${text.slice(0, MAX_OUTPUT)}\n…[truncated, ${text.length} chars]` : text;
}

function runPython(code) {
  const result = spawnSync('/usr/bin/sandbox-exec', ['-p', sandboxProfile(room, venvDir, pythonPrefix), python, '-I', '-B', '-'], {
    cwd: room,
    input: code,
    encoding: 'utf8',
    timeout: TIMEOUT_MS,
    maxBuffer: 16 * 1024 * 1024,
    env: { PATH: '/usr/bin:/bin', LANG: 'en_US.UTF-8', HOME: room, TMPDIR: room },
  });
  const timedOut = result.error?.code === 'ETIMEDOUT';
  const text = [
    `exit code: ${timedOut ? 'timeout' : result.status}`,
    `--- stdout ---\n${truncate(result.stdout ?? '')}`,
    `--- stderr ---\n${truncate(result.stderr ?? '')}`,
  ].join('\n');
  return { content: [{ type: 'text', text }], isError: timedOut || result.status !== 0 };
}

function reply(id, result) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, result })}\n`);
}
function replyError(id, code, message) {
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id, error: { code, message } })}\n`);
}

function handle(message) {
  const { id, method, params } = message;
  if (id === undefined) return; // notification
  if (method === 'initialize') {
    reply(id, {
      protocolVersion: params?.protocolVersion ?? '2025-06-18',
      capabilities: { tools: {} },
      serverInfo: { name: 'python', version: '1.0.0' },
    });
  } else if (method === 'tools/list') {
    reply(id, { tools: [TOOL] });
  } else if (method === 'tools/call') {
    if (params?.name !== TOOL.name) return replyError(id, -32602, `Unknown tool ${params?.name}`);
    const code = params?.arguments?.code;
    if (typeof code !== 'string') return reply(id, { content: [{ type: 'text', text: 'code must be a string' }], isError: true });
    reply(id, runPython(code));
  } else if (method === 'ping') {
    reply(id, {});
  } else {
    replyError(id, -32601, `Method not found: ${method}`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]).endsWith('python-runner-mcp.mjs')) {
  let buffer = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    buffer += chunk;
    let index;
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      if (!line.trim()) continue;
      try {
        handle(JSON.parse(line));
      } catch (error) {
        process.stderr.write(`python-runner: ${error}\n`);
      }
    }
  });
  process.stdin.on('end', () => process.exit(0));
}

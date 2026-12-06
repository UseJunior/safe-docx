#!/usr/bin/env node
/**
 * A stdio MCP proxy that sits between the model's harness (claude or codex)
 * and the arm's real MCP server. It forwards every JSON-RPC line unchanged,
 * except that it:
 *
 *   - logs each tools/call request and its response to a JSONL file outside
 *     the clean room, so tool-call counts and errors are measured the same way
 *     for every model and arm;
 *   - enforces the shared tool-call budget: once the budget is spent, further
 *     calls get an error result naming the budget instead of reaching the
 *     server;
 *   - starts the server with a scrubbed environment: PATH, LANG and only the
 *     variables passed with --env, so nothing from the user's shell (cloud
 *     credentials such as GOOGLE_SERVICE_ACCOUNT_KEY, tokens, config paths)
 *     reaches the server, whatever the model harness passes down.
 *
 *   node mcp-proxy.mjs --log <file.jsonl> --budget <n> [--env KEY=VALUE ...] -- <command> [args...]
 *
 * MCP's stdio transport is newline-delimited JSON (one message per line).
 */
import { spawn } from 'node:child_process';
import { appendFileSync } from 'node:fs';

const argv = process.argv.slice(2);
const sep = argv.indexOf('--');
if (sep < 0) {
  console.error('usage: mcp-proxy.mjs --log <file> --budget <n> -- <command> [args...]');
  process.exit(2);
}
const opts = argv.slice(0, sep);
const [command, ...args] = argv.slice(sep + 1);
const logFile = opts[opts.indexOf('--log') + 1];
const budget = Number(opts[opts.indexOf('--budget') + 1] ?? 30);

const childEnv = { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LANG: process.env.LANG ?? 'en_US.UTF-8' };
opts.forEach((opt, i) => {
  if (opt !== '--env') return;
  const pair = opts[i + 1] ?? '';
  const eq = pair.indexOf('=');
  if (eq > 0) childEnv[pair.slice(0, eq)] = pair.slice(eq + 1);
});

const child = spawn(command, args, { stdio: ['pipe', 'pipe', 'inherit'], env: childEnv });
const pending = new Map();
let calls = 0;

function log(entry) {
  appendFileSync(logFile, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`);
}

function lines(stream, onLine) {
  let buffer = '';
  stream.setEncoding('utf8');
  stream.on('data', (chunk) => {
    buffer += chunk;
    let index;
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      if (line.trim()) onLine(line);
    }
  });
}

function resultText(result) {
  const content = Array.isArray(result?.content) ? result.content : [];
  return content.filter((c) => c?.type === 'text').map((c) => c.text).join('\n');
}

lines(process.stdin, (line) => {
  let message;
  try {
    message = JSON.parse(line);
  } catch {
    child.stdin.write(`${line}\n`);
    return;
  }
  if (message.method === 'tools/call' && message.id !== undefined) {
    calls += 1;
    const name = message.params?.name;
    if (calls > budget) {
      const text = `Tool-call budget of ${budget} calls is exhausted; no more tool calls will run. Finish now.`;
      log({ kind: 'call', n: calls, name, args: message.params?.arguments, overBudget: true });
      process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: message.id, result: { content: [{ type: 'text', text }], isError: true } })}\n`);
      return;
    }
    pending.set(message.id, { name, started: Date.now(), n: calls });
    log({ kind: 'call', n: calls, name, args: message.params?.arguments });
  }
  child.stdin.write(`${line}\n`);
});

lines(child.stdout, (line) => {
  try {
    const message = JSON.parse(line);
    const call = message.id !== undefined ? pending.get(message.id) : undefined;
    if (call) {
      pending.delete(message.id);
      const text = message.error ? JSON.stringify(message.error) : resultText(message.result);
      log({
        kind: 'result',
        n: call.n,
        name: call.name,
        ms: Date.now() - call.started,
        isError: Boolean(message.error || message.result?.isError),
        text: text.length > 4000 ? `${text.slice(0, 4000)}…[${text.length} chars]` : text,
        chars: text.length,
      });
    }
  } catch {
    // Not JSON: forward as-is.
  }
  process.stdout.write(`${line}\n`);
});

process.stdin.on('end', () => child.stdin.end());
child.on('exit', (code) => process.exit(code ?? 0));
for (const signal of ['SIGTERM', 'SIGINT']) process.on(signal, () => child.kill(signal));

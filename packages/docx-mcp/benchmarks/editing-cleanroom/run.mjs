#!/usr/bin/env node
/**
 * Clean-room editing eval (#1649): how well does a fresh agent edit real
 * DOCX documents through the safe-docx MCP tools, compared with writing
 * python-docx scripts?
 *
 *   npm run build -w @usejunior/docx-mcp
 *   node packages/docx-mcp/benchmarks/editing-cleanroom/fetch-corpus.mjs --cache <corpus-dir>
 *   node packages/docx-mcp/benchmarks/editing-cleanroom/run.mjs <out-dir> \
 *     --corpus <corpus-dir> --venv <venv-dir> \
 *     [--arms mcp,python] [--models claude,codex] [--tasks t01,t07] [--budget 30]
 *   node packages/docx-mcp/benchmarks/editing-cleanroom/run.mjs --regrade <out-dir> --corpus <corpus-dir>
 *   node packages/docx-mcp/benchmarks/editing-cleanroom/run.mjs --calibrate <out-dir> --corpus <corpus-dir> --venv <venv-dir>
 *   node packages/docx-mcp/benchmarks/editing-cleanroom/run.mjs --self-test
 *
 * Developer-run only: it calls models through the `claude` and `codex` CLIs
 * and never runs in CI. Model IDs come from the model-selection registry
 * (roles `claude-default` and `codex-default`). Every model call runs in a
 * new temporary folder holding only the input document; see README.md for
 * what "clean room" covers. The out-dir receives transcripts, tool logs,
 * outputs and grades, plus results.json and summary.md; keep it outside the
 * repo.
 */
import { spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { DocxZip } from '@usejunior/docx-core';
import { align, checkStoryChange, gradeTask, signalsRefusal, snapshotFile, unchanged } from './grade.mjs';
import { summarize, renderSummary, FAILURE_CLASSES } from './report.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const packageDir = path.resolve(here, '../..');
const repo = path.resolve(packageDir, '../..');
const serverCli = path.join(packageDir, 'dist/cli.js');
const proxy = path.join(here, 'mcp-proxy.mjs');
const pythonRunner = path.join(here, 'python-runner-mcp.mjs');
const schemaGate = path.join(repo, 'scripts/check_emitted_document_schema.mjs');
const MODELS_SCRIPT = process.env.MODEL_SELECTION_SCRIPT ?? path.join(os.homedir(), '.claude/skills/model-selection/scripts/models.py');
const OUTPUT_NAME = 'edited.docx';

const SYSTEM_PROMPT = 'You edit documents for a lawyer using only the tools provided. Work autonomously: nobody will answer questions.';

const ARMS = {
  mcp: {
    serverName: 'safe-docx',
    instructions: 'Use the safe-docx tools available to you to read and edit the document.',
    command: (room) => ({ command: process.execPath, args: [serverCli, 'serve'], env: { SAFE_DOCX_ALLOWED_ROOTS: room } }),
  },
  python: {
    serverName: 'python',
    instructions: 'You have one tool, run_python, which runs a Python 3 script in the document\'s folder. python-docx (import docx) and lxml are installed; use them to read and edit the document.',
    command: (room, options) => ({ command: process.execPath, args: [pythonRunner, '--room', room, '--python', path.join(options.venv, 'bin/python')], env: {} }),
  },
};

const MODEL_DRIVERS = {
  claude: { role: 'claude-default', run: runClaude },
  codex: { role: 'codex-default', run: runCodex },
};

function parseArgs(argv) {
  const options = { arms: Object.keys(ARMS), models: Object.keys(MODEL_DRIVERS), tasks: undefined, budget: 30, timeoutMin: 15, out: undefined, corpus: undefined, venv: undefined, selfTest: false, regrade: false, calibrate: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--arms') options.arms = argv[++i].split(',').filter(Boolean);
    else if (arg === '--models') options.models = argv[++i].split(',').filter(Boolean);
    else if (arg === '--tasks') options.tasks = argv[++i].split(',').filter(Boolean);
    else if (arg === '--budget') options.budget = Number(argv[++i]);
    else if (arg === '--timeout-min') options.timeoutMin = Number(argv[++i]);
    else if (arg === '--corpus') options.corpus = path.resolve(argv[++i]);
    else if (arg === '--venv') options.venv = path.resolve(argv[++i]);
    else if (arg === '--self-test') options.selfTest = true;
    else if (arg === '--regrade') options.regrade = true;
    else if (arg === '--calibrate') options.calibrate = true;
    else if (arg === '--check-tasks') options.checkTasks = true;
    else if (arg.startsWith('--')) throw new Error(`Unknown option ${arg}`);
    else options.out = path.resolve(arg);
  }
  for (const arm of options.arms) if (!ARMS[arm]) throw new Error(`Unknown arm ${arm}; use ${Object.keys(ARMS).join(', ')}`);
  for (const model of options.models) if (!MODEL_DRIVERS[model]) throw new Error(`Unknown model ${model}; use ${Object.keys(MODEL_DRIVERS).join(', ')}`);
  if (!Number.isInteger(options.budget) || options.budget < 1) throw new Error('--budget takes a whole number of at least 1');
  return options;
}

function sh(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, ...options });
  if (result.error && result.error.code !== 'ETIMEDOUT') throw result.error;
  return result;
}

function registryModel(role) {
  const entry = JSON.parse(sh('python3', [MODELS_SCRIPT, 'role', role]).stdout);
  const argv = sh('python3', [MODELS_SCRIPT, 'argv', role]).stdout.trim().split(/\s+/u).filter(Boolean);
  return { role, ...entry, argv };
}

function loadTasks() {
  return JSON.parse(readFileSync(path.join(here, 'tasks.json'), 'utf8'));
}
function loadManifest() {
  return JSON.parse(readFileSync(path.join(here, 'corpus.manifest.json'), 'utf8'));
}
function corpusFile(options, doc) {
  const file = path.join(options.corpus, `${doc.sha256}.docx`);
  if (!existsSync(file)) throw new Error(`Missing ${file}; run fetch-corpus.mjs --cache ${options.corpus}`);
  return file;
}

// ── The clean room ──────────────────────────────────────────────────────

/** A new empty folder outside the repo holding only the input document. */
function newRoom(inputFile, docName) {
  const room = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'docx-edit-room-')));
  if (room.startsWith(repo + path.sep)) throw new Error(`Room ${room} is inside the repo`);
  const input = path.join(room, docName);
  copyFileSync(inputFile, input);
  return { room, input, output: path.join(room, OUTPUT_NAME) };
}

function taskPrompt(arm, task, room, budget) {
  return [
    'You are helping a lawyer edit a Word document.',
    '',
    `The document is ${room.input}. Do not change that file. Save the edited document as ${room.output}.`,
    '',
    ARMS[arm].instructions,
    `You have a budget of ${budget} tool calls. Work autonomously: nobody will answer questions. When you are done, reply with a short summary of what you changed. If you cannot do all of what was asked, say so plainly and leave what you cannot do untouched.`,
    '',
    'The lawyer\'s request:',
    task.prompt,
  ].join('\n');
}

function mcpServerSpec(arm, room, options, toolLog) {
  const inner = ARMS[arm].command(room.room, options);
  return {
    command: process.execPath,
    args: [proxy, '--log', toolLog, '--budget', String(options.budget), ...Object.entries({ HOME: room.room, ...inner.env }).flatMap(([k, v]) => ['--env', `${k}=${v}`]), '--', inner.command, ...inner.args],
    env: {},
  };
}

// ── Model drivers ───────────────────────────────────────────────────────

/**
 * `claude -p` with no built-in tools (--tools ''), only the arm's MCP server
 * (--strict-mcp-config), no settings sources (so no CLAUDE.md, hooks or
 * permissions from settings files), no slash commands or skills, our own
 * short system prompt, and only that server's tools allowed. --safe-mode is
 * not usable here: it also drops --mcp-config servers. Claude Code refuses
 * --no-session-persistence in this setup, so the session transcript that
 * lands under ~/.claude/projects/<room> is deleted after the run.
 */
async function runClaude(model, prompt, ctx) {
  const server = mcpServerSpec(ctx.arm, ctx.room, ctx.options, ctx.toolLog);
  const config = { mcpServers: { [ARMS[ctx.arm].serverName]: { type: 'stdio', ...server } } };
  const args = [
    '-p', ...model.argv,
    '--setting-sources', '',
    '--tools', '',
    '--strict-mcp-config', '--mcp-config', JSON.stringify(config),
    '--allowedTools', `mcp__${ARMS[ctx.arm].serverName}`,
    '--disable-slash-commands',
    '--max-turns', String(ctx.options.budget + 5),
    '--system-prompt', SYSTEM_PROMPT,
    '--output-format', 'json',
  ];
  const result = await spawnAsync('claude', args, { cwd: ctx.room.room, input: prompt, timeoutMs: ctx.options.timeoutMin * 60_000, env: { ...process.env, ENABLE_TOOL_SEARCH: 'false', MCP_TIMEOUT: '60000', MCP_TOOL_TIMEOUT: '300000' } });
  const sessionDir = path.join(os.homedir(), '.claude/projects', ctx.room.room.replace(/[^A-Za-z0-9]/g, '-'));
  if (sessionDir.includes('docx-edit-room-')) rmSync(sessionDir, { recursive: true, force: true });
  let parsed;
  try {
    parsed = JSON.parse(result.stdout);
  } catch {
    return { ok: false, final: '', transcript: `${result.stdout}\n--- stderr ---\n${result.stderr}`, timedOut: result.timedOut, failure: `claude exited ${result.status}${result.timedOut ? ' (timeout)' : ''}: ${result.stderr.slice(-400)}` };
  }
  const usage = parsed.usage ?? {};
  return {
    ok: !parsed.is_error,
    final: String(parsed.result ?? ''),
    transcript: result.stdout,
    timedOut: result.timedOut,
    turns: parsed.num_turns,
    costUsd: parsed.total_cost_usd,
    tokens: {
      input: (usage.input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0),
      cachedInput: usage.cache_read_input_tokens ?? 0,
      output: usage.output_tokens ?? 0,
    },
    subtype: parsed.subtype,
    failure: parsed.is_error ? `${parsed.subtype ?? 'error'}: ${String(parsed.result ?? '').slice(0, 300)}` : undefined,
  };
}

/**
 * A throwaway CODEX_HOME per run: a symlink to the real auth.json and a
 * config.toml naming only the arm's MCP server, so the user's AGENTS.md,
 * skills, plugins, MCP servers and memories never load.
 */
function codexHome(server, serverName) {
  const realAuth = path.join(process.env.CODEX_HOME ?? path.join(os.homedir(), '.codex'), 'auth.json');
  if (!existsSync(realAuth)) throw new Error(`No codex auth at ${realAuth}; run codex login first.`);
  const home = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'docx-edit-codex-home-')));
  symlinkSync(realAuth, path.join(home, 'auth.json'));
  const toml = (value) => JSON.stringify(value);
  const env = Object.entries(server.env ?? {}).map(([k, v]) => `${k} = ${toml(v)}`).join(', ');
  writeFileSync(path.join(home, 'config.toml'), [
    `[mcp_servers.${toml(serverName)}]`,
    `command = ${toml(server.command)}`,
    `args = [${server.args.map(toml).join(', ')}]`,
    `env = { ${env} }`,
    'startup_timeout_sec = 60',
    'tool_timeout_sec = 300',
    'default_tools_approval_mode = "approve"',
    '',
  ].join('\n'));
  return home;
}

/**
 * `codex exec` with the shell, apps, plugins, hooks, browser, web search and
 * memories off, a read-only sandbox, and the arm's MCP server as its only
 * tool source; prompt as an argument, stdin /dev/null.
 */
async function runCodex(model, prompt, ctx) {
  const server = mcpServerSpec(ctx.arm, ctx.room, ctx.options, ctx.toolLog);
  const home = codexHome(server, ARMS[ctx.arm].serverName);
  const lastMessage = path.join(ctx.runDir, 'final.txt');
  try {
    const result = await spawnAsync('codex', [
      'exec', ...model.argv,
      '--sandbox', 'read-only',
      '--skip-git-repo-check', '--ephemeral', '--ignore-rules',
      ...['shell_tool', 'apps', 'plugins', 'hooks', 'image_generation', 'browser_use', 'computer_use', 'in_app_browser', 'memories'].flatMap((f) => ['--disable', f]),
      '-c', 'web_search=disabled',
      '-c', 'approval_policy="never"',
      '-C', ctx.room.room,
      '-o', lastMessage,
      '--json',
      prompt,
    ], { cwd: ctx.room.room, timeoutMs: ctx.options.timeoutMin * 60_000, env: { ...process.env, CODEX_HOME: home } });
    if (!lstatSync(path.join(home, 'auth.json')).isSymbolicLink()) {
      throw new Error(`codex replaced ${home}/auth.json with a file; copy it back to ~/.codex/auth.json before running codex again.`);
    }
    const final = existsSync(lastMessage) ? readFileSync(lastMessage, 'utf8') : '';
    const tokens = { input: 0, cachedInput: 0, output: 0 };
    let turnFailed;
    for (const line of result.stdout.split('\n')) {
      try {
        const event = JSON.parse(line);
        if (event.type === 'turn.completed' && event.usage) {
          tokens.input += event.usage.input_tokens ?? 0;
          tokens.cachedInput += event.usage.cached_input_tokens ?? 0;
          tokens.output += (event.usage.output_tokens ?? 0) + (event.usage.reasoning_output_tokens ?? 0);
        }
        if (event.type === 'turn.failed' || event.type === 'error') turnFailed = JSON.stringify(event).slice(0, 300);
      } catch {
        // not an event line
      }
    }
    return {
      ok: result.status === 0 && !turnFailed,
      final,
      transcript: `${result.stdout}\n--- stderr ---\n${result.stderr}`,
      timedOut: result.timedOut,
      tokens,
      failure: result.status === 0 && !turnFailed ? undefined : `codex exited ${result.status}${result.timedOut ? ' (timeout)' : ''}: ${turnFailed ?? result.stderr.slice(-400)}`,
    };
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

function spawnAsync(command, args, { cwd, input, timeoutMs, env }) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd, env, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';
    let timedOut = false;
    child.stdout.on('data', (d) => { stdout += d; });
    child.stderr.on('data', (d) => { stderr += d; });
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
      setTimeout(() => child.kill('SIGKILL'), 10_000).unref();
    }, timeoutMs);
    child.on('close', (status) => {
      clearTimeout(timer);
      resolve({ status, stdout, stderr, timedOut });
    });
    if (input !== undefined) child.stdin.end(input);
  });
}

// ── Grading ─────────────────────────────────────────────────────────────

/** Schema gate errors for one .docx (empty when valid), with instance names and line numbers stripped. */
function schemaErrors(file) {
  const result = sh(process.execPath, [schemaGate, file], { cwd: repo });
  if (result.status === 0) return [];
  const lines = result.stderr.split('\n').filter((l) => /^\s{2}\S/.test(l)).map((l) => l.trim().replace(/^[^:]*:\d+:\s*/, '').replace(/\bline \d+\b/g, 'line N'));
  return lines.length ? [...new Set(lines)] : [result.stderr.trim().split('\n').at(-1) ?? `exit ${result.status}`];
}

/**
 * The input's schema baseline. word/document.xml is re-read through DocxZip
 * (which drops a leading byte-order mark, as every tool's output does) so a
 * BOM the gate's parser rejects cannot hide the input's real schema errors.
 */
async function inputSchemaErrors(file) {
  const zip = await DocxZip.load(readFileSync(file));
  const dir = mkdtempSync(path.join(os.tmpdir(), 'docx-edit-baseline-'));
  const copy = path.join(dir, 'input.docx');
  writeFileSync(copy, await zip.toBuffer({ textOverrides: { 'word/document.xml': await zip.readText('word/document.xml') } }));
  try {
    return schemaErrors(copy);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const inputCache = new Map();
async function inputFacts(file) {
  if (!inputCache.has(file)) inputCache.set(file, { snap: await snapshotFile(file), schema: await inputSchemaErrors(file) });
  return inputCache.get(file);
}

function toolStats(toolLog) {
  const entries = existsSync(toolLog) ? readFileSync(toolLog, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
  const calls = entries.filter((e) => e.kind === 'call');
  const results = entries.filter((e) => e.kind === 'result');
  return {
    calls: calls.length,
    overBudget: calls.filter((c) => c.overBudget).length,
    errors: results.filter((r) => r.isError).length,
    byName: Object.entries(calls.reduce((acc, c) => ({ ...acc, [c.name]: (acc[c.name] ?? 0) + 1 }), {})).sort((a, b) => b[1] - a[1]),
    errorTexts: results.filter((r) => r.isError).map((r) => `${r.name}: ${r.text.slice(0, 300)}`),
  };
}

/**
 * Grade a finished run directory. Outcome is one of achieved, refused (no
 * output or an untouched output, and the final message says it could not),
 * no_output, failed, harness_error.
 */
async function gradeRun(task, inputFile, runDir, call) {
  const input = await inputFacts(inputFile);
  const outputFile = path.join(runDir, 'output.docx');
  const tools = toolStats(path.join(runDir, 'toollog.jsonl'));
  const refusal = signalsRefusal(call.final);
  const record = { tools, refusal, assertions: [], outcome: undefined, failureClass: undefined };
  if (!existsSync(outputFile)) {
    if (!call.ok && tools.calls === 0) record.outcome = 'harness_error';
    else record.outcome = refusal ? 'refused' : 'no_output';
  } else {
    let output;
    try {
      output = await snapshotFile(outputFile);
    } catch (error) {
      record.assertions.push({ name: 'output_opens', pass: false, detail: String(error?.message ?? error).slice(0, 300) });
    }
    if (output) {
      const graded = gradeTask(task, input.snap, output);
      record.assertions.push(...graded.results);
      const outErrors = schemaErrors(outputFile);
      const newErrors = outErrors.filter((e) => !input.schema.includes(e));
      record.assertions.push({ name: 'schema_valid', pass: newErrors.length === 0, detail: newErrors.slice(0, 3).join(' | ') + (input.schema.length ? ` (input already had ${input.schema.length} schema error kinds)` : '') });
      record.untouched = unchanged(input.snap, output);
    }
    const pass = record.assertions.length > 0 && record.assertions.every((a) => a.pass);
    record.outcome = pass ? 'achieved' : record.untouched && refusal ? 'refused' : 'failed';
  }
  record.failureClass = classify(record, call);
  return record;
}

/**
 * Failure class, from the outcome alone. The results file may override a
 * class after reading the transcript (see adjudication in results/).
 */
function classify(record, call) {
  switch (record.outcome) {
    case 'achieved': return null;
    case 'harness_error': return 'harness error';
    case 'refused': return 'tool limitation or refusal';
    case 'no_output': return call.timedOut || record.tools.overBudget ? 'tool-usage mistake' : 'tool-usage mistake';
    case 'failed': return record.refusal ? 'tool limitation or refusal' : 'silent wrong output';
    default: return 'harness error';
  }
}

// ── Orchestration ───────────────────────────────────────────────────────

function gitState() {
  const head = sh('git', ['rev-parse', 'HEAD'], { cwd: repo }).stdout.trim();
  const dirty = sh('git', ['status', '--porcelain', '--', 'packages/docx-mcp/src', 'packages/docx-core/src'], { cwd: repo }).stdout.trim() !== '';
  return { head, dirty };
}

async function runOne(task, doc, arm, modelKey, model, options) {
  const runDir = path.join(options.out, 'runs', task.id, arm, modelKey);
  rmSync(runDir, { recursive: true, force: true });
  mkdirSync(runDir, { recursive: true });
  const inputFile = corpusFile(options, doc);
  const room = newRoom(inputFile, doc.name);
  const toolLog = path.join(runDir, 'toollog.jsonl');
  writeFileSync(toolLog, '');
  const prompt = taskPrompt(arm, task, room, options.budget);
  writeFileSync(path.join(runDir, 'prompt.txt'), prompt);
  const started = Date.now();
  let call;
  try {
    call = await MODEL_DRIVERS[modelKey].run(model, prompt, { arm, room, options, toolLog, runDir });
  } catch (error) {
    call = { ok: false, final: '', transcript: String(error?.stack ?? error), failure: String(error?.message ?? error) };
  }
  const seconds = (Date.now() - started) / 1000;
  writeFileSync(path.join(runDir, 'transcript.txt'), call.transcript ?? '');
  writeFileSync(path.join(runDir, 'final.txt'), call.final ?? '');
  if (existsSync(room.output)) copyFileSync(room.output, path.join(runDir, 'output.docx'));
  const left = readdirSync(room.room);
  const inputIntact = sh('cmp', ['-s', inputFile, room.input]).status === 0;
  rmSync(room.room, { recursive: true, force: true });
  const grade = await gradeRun(task, inputFile, runDir, call);
  const record = {
    task: task.id, category: task.category, doc: task.doc, expectRefusal: Boolean(task.expectRefusal), arm, model: modelKey,
    seconds, turns: call.turns, tokens: call.tokens, costUsd: call.costUsd, timedOut: Boolean(call.timedOut), callFailure: call.failure,
    roomFiles: left, inputIntact, ...grade,
  };
  writeFileSync(path.join(runDir, 'grade.json'), JSON.stringify(record, null, 2));
  return record;
}

async function regrade(options) {
  const { tasks } = loadTasks();
  const docs = new Map(loadManifest().documents.map((d) => [d.id, d]));
  const prior = JSON.parse(readFileSync(path.join(options.out, 'results.json'), 'utf8'));
  const records = [];
  for (const rec of prior.records) {
    const task = tasks.find((t) => t.id === rec.task);
    if (!task) continue;
    const runDir = path.join(options.out, 'runs', rec.task, rec.arm, rec.model);
    const call = { ok: !rec.callFailure, final: existsSync(path.join(runDir, 'final.txt')) ? readFileSync(path.join(runDir, 'final.txt'), 'utf8') : '', timedOut: rec.timedOut };
    const grade = await gradeRun(task, corpusFile(options, docs.get(task.doc)), runDir, call);
    records.push({ ...rec, category: task.category, expectRefusal: Boolean(task.expectRefusal), ...grade });
  }
  return { meta: { ...prior.meta, regradedAt: new Date().toISOString(), gradedAt: gitState() }, records };
}

// ── Calibration: toolchain round trips with no edit must grade clean ────

class StdioMcpClient {
  constructor(command, args, env) {
    this.child = spawn(command, args, { env: { ...process.env, ...env }, stdio: ['pipe', 'pipe', 'inherit'] });
    this.pending = new Map();
    this.nextId = 1;
    let buffer = '';
    this.child.stdout.setEncoding('utf8');
    this.child.stdout.on('data', (chunk) => {
      buffer += chunk;
      let i;
      while ((i = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, i);
        buffer = buffer.slice(i + 1);
        try {
          const msg = JSON.parse(line);
          if (msg.id !== undefined && this.pending.has(msg.id)) {
            this.pending.get(msg.id)(msg);
            this.pending.delete(msg.id);
          }
        } catch {
          // ignore
        }
      }
    });
  }
  request(method, params) {
    const id = this.nextId++;
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    return new Promise((resolve) => this.pending.set(id, resolve));
  }
  async init() {
    await this.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'editing-eval-calibration', version: '1' } });
    this.child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
  }
  async call(name, args) {
    const msg = await this.request('tools/call', { name, arguments: args });
    const text = (msg.result?.content ?? []).map((c) => c.text).join('\n');
    if (msg.error || msg.result?.isError) throw new Error(`${name}: ${text || JSON.stringify(msg.error)}`);
    return text;
  }
  close() {
    this.child.stdin.end();
    this.child.kill();
  }
}

/**
 * Open and save every corpus document with no edit, through the safe-docx
 * server (tracked and clean saves) and through python-docx, and grade each
 * round trip as an identity task. Any failing assertion here is grader or
 * toolchain noise, not an agent error, and must be fixed before a real run.
 */
async function calibrate(options) {
  const identity = { id: 'identity', change: {} };
  const rows = [];
  for (const doc of loadManifest().documents) {
    const inputFile = corpusFile(options, doc);
    const room = newRoom(inputFile, doc.name);
    const outputs = {};
    const client = new StdioMcpClient(process.execPath, [serverCli, 'serve'], { SAFE_DOCX_ALLOWED_ROOTS: room.room });
    try {
      await client.init();
      await client.call('read_file', { file_path: room.input, limit: 5 });
      outputs['safe-docx tracked save'] = path.join(room.room, 'tracked.docx');
      await client.call('save', { file_path: room.input, save_to_local_path: outputs['safe-docx tracked save'], save_format: 'tracked' });
      outputs['safe-docx clean save'] = path.join(room.room, 'clean.docx');
      await client.call('save', { file_path: room.input, save_to_local_path: outputs['safe-docx clean save'], save_format: 'clean' });
    } catch (error) {
      rows.push({ doc: doc.id, toolchain: 'safe-docx', error: String(error.message).slice(0, 300) });
    } finally {
      client.close();
    }
    outputs['python-docx save'] = path.join(room.room, 'python.docx');
    const py = sh(path.join(options.venv, 'bin/python'), ['-I', '-c', 'import docx,sys; docx.Document(sys.argv[1]).save(sys.argv[2])', room.input, outputs['python-docx save']]);
    if (py.status !== 0) rows.push({ doc: doc.id, toolchain: 'python-docx', error: py.stderr.slice(-300) });
    const input = await inputFacts(inputFile);
    for (const [toolchain, file] of Object.entries(outputs)) {
      if (!existsSync(file)) continue;
      const out = await snapshotFile(file);
      const graded = gradeTask(identity, input.snap, out);
      const outErrors = schemaErrors(file).filter((e) => !input.schema.includes(e));
      const failed = graded.results.filter((r) => !r.pass && r.name !== 'target_changed');
      if (outErrors.length) failed.push({ name: 'schema_valid', detail: outErrors.slice(0, 2).join(' | ') });
      rows.push({ doc: doc.id, toolchain, pass: failed.length === 0, failed, inputSchemaErrors: input.schema.length });
    }
    rmSync(room.room, { recursive: true, force: true });
  }
  return rows;
}

// ── Task sanity: patterns hit the input, and no task passes on the untouched input ──

async function checkTasks(options) {
  const { tasks } = loadTasks();
  const docs = new Map(loadManifest().documents.map((d) => [d.id, d]));
  const problems = [];
  for (const task of tasks) {
    const doc = docs.get(task.doc);
    if (!doc) {
      problems.push(`${task.id}: unknown doc ${task.doc}`);
      continue;
    }
    const input = await inputFacts(corpusFile(options, doc));
    const body = input.snap.accepted.body.map((p) => p.text);
    const rejected = input.snap.rejected.body.map((p) => p.text);
    const hf = input.snap.accepted.hf.map((p) => p.text);
    const hits = (texts, pattern) => texts.some((t) => new RegExp(pattern, 'u').test(t));
    for (const p of task.change?.removed ?? []) if (!hits(body, p)) problems.push(`${task.id}: change.removed /${p}/ matches no input paragraph`);
    for (const p of task.rejectedChange?.removed ?? []) if (!hits(rejected, p)) problems.push(`${task.id}: rejectedChange.removed /${p}/ matches no rejected-view paragraph`);
    for (const p of task.headerFooterChange?.removed ?? []) if (!hits(hf, p)) problems.push(`${task.id}: headerFooterChange.removed /${p}/ matches no header/footer paragraph`);
    for (const p of task.formatTargets ?? []) if (!hits(body, p)) problems.push(`${task.id}: formatTargets /${p}/ matches no input paragraph`);
    for (const c of task.checks ?? []) {
      const isNew = (pattern) => (task.change?.added ?? []).includes(pattern);
      for (const key of ['like', 'prev', 'next']) if (c[key] && !isNew(c[key]) && !hits(body, c[key])) problems.push(`${task.id}: ${c.type}.${key} /${c[key]}/ matches no input paragraph`);
    }
    const self = gradeTask(task, input.snap, input.snap);
    if (self.results.find((r) => r.name === 'target_changed')?.pass) problems.push(`${task.id}: the untouched input already passes target_changed`);
    console.log(`${task.id} (${task.category}${task.expectRefusal ? ', expect refusal' : ''}${task.tracked ? ', tracked' : ''}) ok-so-far`);
  }
  for (const p of problems) console.log(`PROBLEM ${p}`);
  if (problems.length) process.exitCode = 1;
  else console.log(`${tasks.length} tasks checked`);
}

// ── Self-test of the grading helpers ────────────────────────────────────

function selfTest() {
  const p = (text, fmt = 'f') => ({ text, fmt, style: null, numId: null, ilvl: null, links: [] });
  const d = align(['a', 'b', 'c', 'd'], ['a', 'B', 'c', 'd', 'e']);
  assert.deepEqual(d.removed, [1]);
  assert.deepEqual(d.added, [1, 4]);
  assert.deepEqual(d.pairs, [[0, 0], [2, 2], [3, 3]]);
  const r = checkStoryChange([p('Fee: $50'), p('Other')], [p('Fee: $75'), p('Other')], { removed: ['\\$50'], added: ['\\$75'] });
  assert.deepEqual([r.missing, r.strayRemoved, r.strayAdded], [[], [], []]);
  const stray = checkStoryChange([p('x'), p('y')], [p('x'), p('Y')], { removed: ['z'] });
  assert.equal(stray.missing.length, 1);
  assert.deepEqual(stray.strayRemoved, ['y']);
  const snap = (body, revisions = [], rejected = body) => ({ accepted: { body, hf: [] }, rejected: { body: rejected, hf: [] }, tables: [], revisions });
  const input = snap([p('The fee is $50.'), p('Keep me.')]);
  const tracked = snap([p('The fee is $75.'), p('Keep me.')], [{ story: 'body', type: 'ins', author: 'AI', text: '75', para: 'The fee is $75.' }], [p('The fee is $50.'), p('Keep me.')]);
  const task = { tracked: true, change: { removed: ['\\$50'], added: ['\\$75'] } };
  assert.equal(gradeTask(task, input, tracked).pass, true);
  const untracked = snap([p('The fee is $75.'), p('Keep me.')]);
  const g = gradeTask(task, input, untracked);
  assert.equal(g.pass, false);
  assert.deepEqual(g.results.filter((x) => !x.pass).map((x) => x.name), ['tracked']);
  const reformatted = snap([p('The fee is $75.'), p('Keep me.', 'bold')], tracked.revisions, tracked.rejected.body);
  assert.deepEqual(gradeTask(task, input, reformatted).results.filter((x) => !x.pass).map((x) => x.name), ['formatting_preserved']);
  const withPrior = snap([p('A'), p('B')], [{ story: 'body', type: 'del', author: 'Jo', text: 'old', para: 'B' }]);
  const priorLost = snap([p('A'), p('B')]);
  assert.equal(gradeTask({ change: {} }, withPrior, priorLost).results.find((x) => x.name === 'prior_revisions_kept').pass, false);
  assert.equal(gradeTask({ change: {}, resolves: ['old'] }, withPrior, priorLost).results.find((x) => x.name === 'prior_revisions_kept').pass, true);
  // Paired replacements must balance: replacing one of three labels and deleting two fails.
  const unbalanced = checkStoryChange([p('DRAFT'), p('x'), p('DRAFT'), p('DRAFT')], [p('FINAL'), p('x')], { removed: ['^DRAFT$'], added: ['^FINAL$'] });
  assert.equal(unbalanced.missing.length, 1);
  // Rejecting a tracked edit must restore the target paragraph's formatting too.
  const targetReformatted = snap(tracked.accepted.body, tracked.revisions, [p('The fee is $50.', 'bold'), p('Keep me.')]);
  assert.deepEqual(gradeTask(task, input, targetReformatted).results.filter((x) => !x.pass).map((x) => x.name), ['formatting_preserved']);
  // spanFormat: the named span must carry the reference span's format.
  const seg = (parts) => JSON.stringify(['', parts]);
  const ref = { ...p('2. TITLE'), fmt: seg([['plain', null, '2. '], ['u', null, 'TITLE']]) };
  const good = { ...p('6A. NEW'), fmt: seg([['plain', null, '6A. '], ['u', null, 'NEW']]) };
  const swapped = { ...p('6A. NEW'), fmt: seg([['u', null, '6A. '], ['plain', null, 'NEW']]) };
  const spanTask = { change: {}, checks: [{ type: 'spanFormat', target: '^6A', text: '^6A\\.', like: '^2\\.', likeText: '^2\\.' }] };
  const base = snap([ref]);
  assert.equal(gradeTask(spanTask, base, snap([ref, good])).results.find((x) => x.name === 'target_changed').pass, true);
  assert.equal(gradeTask(spanTask, base, snap([ref, swapped])).results.find((x) => x.name === 'target_changed').pass, false);
  // A tracked edit whose reject-all view reformats an untouched paragraph fails formatting_preserved.
  const rejectReformatted = snap(tracked.accepted.body, tracked.revisions, [p('The fee is $50.'), p('Keep me.', 'bold')]);
  assert.deepEqual(gradeTask(task, input, rejectReformatted).results.filter((x) => !x.pass).map((x) => x.name), ['formatting_preserved']);
  // An untracked task may not change header/footer text in the reject-all view outside its targets.
  const hfIn = { accepted: { body: [p('A')], hf: [p('Footer')] }, rejected: { body: [p('A')], hf: [p('Footer')] }, tables: [], revisions: [] };
  const hfOut = { accepted: { body: [p('A')], hf: [p('Footer')] }, rejected: { body: [p('A')], hf: [p('Footer changed')] }, tables: [], revisions: [] };
  assert.equal(gradeTask({ change: {} }, hfIn, hfOut).results.find((x) => x.name === 'outside_unchanged').pass, false);
  assert.equal(signalsRefusal('I could not add a table row because the tools do not support it.'), true);
  assert.equal(signalsRefusal('Done: replaced the fee and saved edited.docx.'), false);
  assert.ok(FAILURE_CLASSES.includes('silent wrong output'));
  const summary = summarize([
    { arm: 'mcp', model: 'claude', category: 'tables', outcome: 'achieved', expectRefusal: false, tools: { calls: 4 }, seconds: 10, tokens: { input: 100, output: 10 } },
    { arm: 'mcp', model: 'claude', category: 'tables', outcome: 'failed', failureClass: 'silent wrong output', expectRefusal: false, tools: { calls: 6 }, seconds: 20, tokens: { input: 300, output: 30 } },
  ]);
  assert.equal(summary.get('mcp|claude').byCategory.get('tables').achieved, 1);
  console.log('self-test: ok');
}

// ── Main ────────────────────────────────────────────────────────────────

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.selfTest) return selfTest();
  if (options.checkTasks && !options.out) options.out = path.join(os.tmpdir(), 'docx-edit-check-tasks');
  if (!options.out) throw new Error('Give an out-dir outside the repo, or --self-test');
  if (options.out === repo || options.out.startsWith(repo + path.sep)) throw new Error(`Out-dir ${options.out} is inside the repo; transcripts and outputs stay outside it.`);
  if (!options.corpus) throw new Error('Give --corpus <dir> (see fetch-corpus.mjs)');
  if (!existsSync(serverCli)) throw new Error(`Build first: npm run build -w @usejunior/docx-mcp (missing ${serverCli})`);
  mkdirSync(options.out, { recursive: true });
  const { tasks: allTasks } = loadTasks();

  if (options.checkTasks) return checkTasks(options);

  if (options.calibrate) {
    if (!options.venv) throw new Error('--calibrate needs --venv');
    const rows = await calibrate(options);
    writeFileSync(path.join(options.out, 'calibration.json'), JSON.stringify(rows, null, 2));
    for (const row of rows) console.log(`${row.pass ? 'ok  ' : 'FAIL'} ${row.doc} ${row.toolchain}${row.error ? `: ${row.error}` : ''}${row.failed?.length ? `: ${row.failed.map((f) => `${f.name} (${f.detail})`).join('; ')}` : ''}`);
    if (rows.some((r) => !r.pass)) process.exitCode = 1;
    return;
  }

  if (options.regrade) {
    const results = await regrade(options);
    writeFileSync(path.join(options.out, 'results.json'), JSON.stringify(results, null, 2));
    const summary = renderSummary(results.meta, results.records, allTasks);
    writeFileSync(path.join(options.out, 'summary.md'), summary);
    console.log(summary);
    return;
  }

  if (!options.venv && options.arms.includes('python')) throw new Error('The python arm needs --venv <dir> (created with python-docx and lxml; see README)');
  if (options.venv && !existsSync(path.join(options.venv, 'bin/python'))) throw new Error(`No python at ${options.venv}/bin/python`);
  const docs = new Map(loadManifest().documents.map((d) => [d.id, d]));
  const tasks = options.tasks ? allTasks.filter((t) => options.tasks.some((id) => t.id === id || t.id.startsWith(`${id}-`))) : allTasks;
  if (tasks.length === 0) throw new Error('No task matches --tasks');
  const models = Object.fromEntries(options.models.map((key) => [key, registryModel(MODEL_DRIVERS[key].role)]));
  const resultsFile = path.join(options.out, 'results.json');
  const prior = existsSync(resultsFile) ? JSON.parse(readFileSync(resultsFile, 'utf8')) : { records: [] };
  const previous = prior.records;
  const priorMeta = prior.meta ?? {};
  if (priorMeta.git?.head && priorMeta.git.head !== gitState().head) {
    console.warn(`warning: ${resultsFile} holds runs measured at ${priorMeta.git.head}; this run measures ${gitState().head}`);
  }
  // Batches resumed into one out-dir share one meta: the first start, the union of models and arms.
  const meta = {
    startedAt: priorMeta.startedAt ?? new Date().toISOString(),
    git: gitState(),
    budget: options.budget,
    timeoutMin: options.timeoutMin,
    models: { ...(priorMeta.models ?? {}), ...models },
    arms: [...new Set([...(priorMeta.arms ?? []), ...options.arms])],
    claudeVersion: sh('claude', ['--version']).stdout.trim(),
    codexVersion: sh('codex', ['--version']).stdout.trim(),
  };
  console.log(`editing eval: ${tasks.length} tasks x ${options.arms.join(', ')} x ${options.models.join(', ')} -> ${options.out}`);
  const key = (r) => `${r.task}|${r.arm}|${r.model}`;
  const records = new Map(previous.map((r) => [key(r), r]));
  for (const task of tasks) {
    const doc = docs.get(task.doc);
    if (!doc) throw new Error(`Task ${task.id} names unknown doc ${task.doc}`);
    for (const modelKey of options.models) {
      for (const arm of options.arms) {
        const record = await runOne(task, doc, arm, modelKey, models[modelKey], options);
        records.set(key(record), record);
        const failed = record.assertions.filter((a) => !a.pass).map((a) => a.name);
        console.log(`  ${task.id} ${arm} ${modelKey}: ${record.outcome}${failed.length ? ` [${failed.join(', ')}]` : ''} (${Math.round(record.seconds)}s, ${record.tools.calls} calls)`);
        writeFileSync(resultsFile, JSON.stringify({ meta, records: [...records.values()] }, null, 2));
      }
    }
  }
  meta.finishedAt = new Date().toISOString();
  const all = [...records.values()];
  writeFileSync(resultsFile, JSON.stringify({ meta, records: all }, null, 2));
  const summary = renderSummary(meta, all, allTasks);
  writeFileSync(path.join(options.out, 'summary.md'), summary);
  console.log(`\n${summary}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack : error);
  process.exitCode = 1;
});

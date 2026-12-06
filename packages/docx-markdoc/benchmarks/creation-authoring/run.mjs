#!/usr/bin/env node
/**
 * Clean-room creation-authoring eval (#1641, #1648). Two arms write the same documents:
 *
 * - markdoc: given only the docx-markdoc CLI's help text, the model writes a creation source; it must
 *   pass `validate --create`, and `create --no-pdf` builds the DOCX.
 * - python-docx: given the task alone, the model writes a python-docx script; it runs in a throwaway
 *   venv under a sandbox with no network, and writes the DOCX.
 *
 * The same output assertions (grading.mjs) grade both arms' documents. Each task gets one retry when
 * the first attempt produced no document, showing the model the tool's own error.
 *
 *   npm run build -w @usejunior/docx-core && npm run build -w @usejunior/docx-markdoc
 *   node packages/docx-markdoc/benchmarks/creation-authoring/run.mjs <out-dir> \
 *     [--arms markdoc,python-docx] [--models claude,codex] [--tasks t01,o02] [--repeat 3] \
 *     [--variant name] [--markdoc-package <path to a built packages/docx-markdoc>] [--venv <dir>]
 *   node packages/docx-markdoc/benchmarks/creation-authoring/run.mjs --self-test
 *   node packages/docx-markdoc/benchmarks/creation-authoring/run.mjs --check-references [--venv <dir>]
 *   node packages/docx-markdoc/benchmarks/creation-authoring/run.mjs <out-dir> --merge <results.json>...
 *
 * Developer-run only: it calls models through the `claude` and `codex` CLIs and never runs in CI.
 * Model IDs come from the model-selection registry (roles `claude-default` and `codex-default`). Each
 * call runs in a new empty temporary directory with no tools; see README.md for what "clean room"
 * covers. The out-dir receives every source, script, reply, document and diagnostic, plus results.json
 * and summary.md; keep it outside the repo.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import {
  FAILURE_CLASSES,
  classifyError,
  extractSource,
  grammarFromDist,
  parseValidateErrors,
  rolloutToolCalls,
  scanNames,
  summarizeModel,
  topList,
  usesExpectedConstruct,
} from './scoring.mjs';
import { ASSERTIONS, gradeDocx } from './grading.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const ownPackageDir = path.resolve(here, '../..');
const repo = path.resolve(ownPackageDir, '../..');
const MODELS_SCRIPT = process.env.MODEL_SELECTION_SCRIPT ?? path.join(os.homedir(), '.claude/skills/model-selection/scripts/models.py');
const CALL_TIMEOUT_MS = 15 * 60 * 1000;
const PYTHON_TIMEOUT_MS = 2 * 60 * 1000;
const PYTHON_DOCX_VERSION = '1.2.0';

const UNSUPPORTED = 'If the tool cannot produce what the task asks, reply instead with a single line that starts with UNSUPPORTED: and says why.';

/** The models under test: registry role, how to drive it. */
const MODEL_DRIVERS = {
  claude: { role: 'claude-default', run: runClaude },
  codex: { role: 'codex-default', run: runCodex },
};

/** The two ways of writing the document. */
const ARMS = {
  markdoc: {
    systemPrompt: `You write source files for the docx-markdoc command-line tool. The help text in the message is your only documentation. Reply with the complete source file in one fenced code block and nothing else. Do not use tools. ${UNSUPPORTED}`,
    firstPrompt: (ctx, task) => [
      contextPrompt(ctx.help),
      '',
      'Write a creation source (.mdoc) for `docx-markdoc create` that does the following. It will be checked with `docx-markdoc validate --create` and built with `docx-markdoc create`.',
      '',
      `Task: ${task.prompt}`,
      '',
      `Reply with the complete .mdoc source in a single fenced code block, and nothing else. ${UNSUPPORTED}`,
    ].join('\n'),
    retryPrompt: (ctx, task, previous, failure) => [
      contextPrompt(ctx.help),
      '',
      'Write a creation source (.mdoc) for `docx-markdoc create` that does the following. It will be checked with `docx-markdoc validate --create` and built with `docx-markdoc create`.',
      '',
      `Task: ${task.prompt}`,
      '',
      previous === undefined ? 'Your previous reply held no source.' : ['Your previous source was:', '', '````mdoc', previous.trimEnd(), '````'].join('\n'),
      '',
      `${failure.tool} rejected it with:`,
      '',
      '```',
      failure.text.trimEnd(),
      '```',
      '',
      `Write a corrected, complete source. Reply with the complete .mdoc source in a single fenced code block, and nothing else. ${UNSUPPORTED}`,
    ].join('\n'),
    produce: produceMarkdoc,
  },
  'python-docx': {
    systemPrompt: `You write Python scripts that use the python-docx library. Reply with the complete script in one fenced code block and nothing else. Do not use tools. ${UNSUPPORTED}`,
    firstPrompt: (ctx, task) => [
      pythonBrief(ctx),
      '',
      `Task: ${task.prompt}`,
      '',
      `Reply with the complete Python script in a single fenced code block, and nothing else. ${UNSUPPORTED}`,
    ].join('\n'),
    retryPrompt: (ctx, task, previous, failure) => [
      pythonBrief(ctx),
      '',
      `Task: ${task.prompt}`,
      '',
      previous === undefined ? 'Your previous reply held no script.' : ['Your previous script was:', '', '````python', previous.trimEnd(), '````'].join('\n'),
      '',
      `${failure.tool} failed with:`,
      '',
      '```',
      failure.text.trimEnd(),
      '```',
      '',
      `Write a corrected, complete script. Reply with the complete Python script in a single fenced code block, and nothing else. ${UNSUPPORTED}`,
    ].join('\n'),
    produce: producePython,
  },
};

function pythonBrief(ctx) {
  return [
    `Write a Python ${ctx.python.python} script that uses python-docx ${ctx.python.docx} to create the Word document described below.`,
    'The script gets the output .docx path as its only command-line argument (sys.argv[1]) and must save the document there.',
    `It runs with the standard library, python-docx and its dependencies (lxml ${ctx.python.lxml}, typing_extensions) only, with no network access and no other files.`,
  ].join(' ');
}

function parseArgs(argv) {
  const options = { arms: Object.keys(ARMS), models: Object.keys(MODEL_DRIVERS), tasks: undefined, repeat: 1, variant: 'graded', out: undefined, selfTest: false, checkReferences: false, merge: undefined, markdocPackage: ownPackageDir, venv: undefined, python: 'python3.13' };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const list = () => argv[++i].split(',').map((s) => s.trim()).filter(Boolean);
    if (arg === '--models') options.models = list();
    else if (arg === '--arms') options.arms = list();
    else if (arg === '--tasks') options.tasks = list();
    else if (arg === '--variant') options.variant = argv[++i];
    else if (arg === '--repeat') options.repeat = Number(argv[++i]);
    else if (arg === '--markdoc-package') options.markdocPackage = path.resolve(argv[++i]);
    else if (arg === '--venv') options.venv = path.resolve(argv[++i]);
    else if (arg === '--python') options.python = argv[++i];
    else if (arg === '--self-test') options.selfTest = true;
    else if (arg === '--check-references') options.checkReferences = true;
    else if (arg === '--merge') options.merge = [];
    else if (options.merge && !arg.startsWith('--') && options.out !== undefined) options.merge.push(path.resolve(arg));
    else if (arg.startsWith('--')) throw new Error(`Unknown option ${arg}`);
    else options.out = arg;
  }
  if (!Number.isInteger(options.repeat) || options.repeat < 1) throw new Error('--repeat takes a whole number of at least 1');
  for (const model of options.models) if (!MODEL_DRIVERS[model]) throw new Error(`Unknown model ${model}; use ${Object.keys(MODEL_DRIVERS).join(', ')}`);
  for (const arm of options.arms) if (!ARMS[arm]) throw new Error(`Unknown arm ${arm}; use ${Object.keys(ARMS).join(', ')}`);
  return options;
}

function sh(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...options });
  if (result.error && result.error.code !== 'ETIMEDOUT') throw result.error;
  return result;
}

/** The docx-markdoc build under test: its CLI, its grammar module and the git state of its checkout. */
function markdocBuild(packageDir) {
  const cli = path.join(packageDir, 'dist/cli.js');
  const validateModule = path.join(packageDir, 'dist/create/validate.js');
  if (!existsSync(cli) || !existsSync(validateModule)) throw new Error(`Build first: npm run build -w @usejunior/docx-markdoc (missing ${cli})`);
  return { packageDir, cli, validateModule };
}

function helpText(build, subcommand) {
  const result = sh(process.execPath, [build.cli, subcommand, '--help']);
  if (result.status !== 0) throw new Error(`docx-markdoc ${subcommand} --help exited ${result.status}: ${result.stderr}`);
  return result.stdout.trimEnd();
}

/** The registry entry and CLI flags for a role. */
function registryModel(role) {
  const entry = JSON.parse(sh('python3', [MODELS_SCRIPT, 'role', role]).stdout);
  const argv = sh('python3', [MODELS_SCRIPT, 'argv', role]).stdout.trim().split(/\s+/u).filter(Boolean);
  return { role, ...entry, argv };
}

function contextPrompt(help) {
  return [
    'Below is the help text of the docx-markdoc command-line tool. It is the only documentation available.',
    '',
    '<help command="docx-markdoc create --help">',
    help.create,
    '</help>',
    '',
    '<help command="docx-markdoc validate --help">',
    help.validate,
    '</help>',
  ].join('\n');
}

/**
 * A new empty directory outside the repo for one model call. Both CLIs show the model its working
 * directory, so the name says nothing about the tool under test.
 */
function newRoom(prefix = 'eval-room-') {
  const room = realpathSync(mkdtempSync(path.join(os.tmpdir(), prefix)));
  if (room.startsWith(repo + path.sep)) throw new Error(`Room ${room} is inside the repo`);
  return room;
}

function closeRoom(room) {
  const left = readdirSync(room);
  rmSync(room, { recursive: true, force: true });
  return left;
}

/**
 * `claude -p` with no tools, no MCP servers, no settings, skills or CLAUDE.md
 * (--safe-mode), the arm's system prompt, and the prompt on stdin.
 */
function runClaude(model, prompt, _outFile, systemPrompt) {
  const room = newRoom();
  const started = Date.now();
  const result = sh('claude', [
    '-p', ...model.argv,
    '--safe-mode',
    '--tools', '',
    '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}',
    '--setting-sources', '',
    '--disable-slash-commands',
    '--system-prompt', systemPrompt,
    '--output-format', 'json',
  ], { cwd: room, input: prompt, timeout: CALL_TIMEOUT_MS });
  const seconds = (Date.now() - started) / 1000;
  const left = closeRoom(room);
  let parsed;
  try {
    parsed = JSON.parse(result.stdout);
  } catch {
    return { ok: false, reply: '', transcript: `${result.stdout}\n${result.stderr}`, seconds, failure: `claude exited ${result.status}: ${String(result.stderr).slice(0, 400)}` };
  }
  const usage = parsed.usage ?? {};
  return {
    ok: !parsed.is_error,
    reply: String(parsed.result ?? ''),
    transcript: result.stdout,
    seconds,
    costUsd: parsed.total_cost_usd,
    // Cached and uncached input both count: each call starts a new session, so the cache split is incidental.
    // No usage reported means unknown, not zero: leave tokens unset so no mean or calibration counts it.
    tokens: Number.isFinite(usage.input_tokens) ? { input: usage.input_tokens + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0), output: usage.output_tokens ?? 0 } : undefined,
    // With --tools "" one turn is the whole conversation; more turns or a file left behind means a tool ran.
    toolUse: (parsed.num_turns ?? 1) > 1 || left.length > 0,
    failure: parsed.is_error ? String(parsed.result ?? 'error') : undefined,
  };
}

/**
 * Codex settings shared by the eval calls and the context preflight: the shell, apps, plugins, hooks,
 * browser, computer use, image generation, memories, sub-agents, goals and the sleep tool off, web
 * search off, and no skills catalogue or apps instructions. What remains is the `exec` JavaScript
 * isolate (no file system or network) with `apply_patch` and MCP-resource helpers, plus
 * user-input and messaging functions; see README.md.
 */
const CODEX_DISABLED_FEATURES = ['shell_tool', 'unified_exec', 'apps', 'plugins', 'hooks', 'image_generation', 'browser_use', 'computer_use', 'in_app_browser', 'memories', 'multi_agent', 'goals', 'sleep_tool', 'code_mode_host'];
const CODEX_CONFIG = ['web_search=disabled', 'skills.include_instructions=false', 'include_apps_instructions=false'];
const codexSettings = () => [...CODEX_DISABLED_FEATURES.flatMap((f) => ['--disable', f]), ...CODEX_CONFIG.flatMap((c) => ['-c', c])];

let codexHome;
/**
 * A throwaway CODEX_HOME holding only a symlink to the real auth.json, so the
 * user's AGENTS.md, skills, plugins, MCP servers and memories never load.
 */
function codexHomeDir() {
  if (codexHome) return codexHome;
  const realAuth = path.join(process.env.CODEX_HOME ?? path.join(os.homedir(), '.codex'), 'auth.json');
  if (!existsSync(realAuth)) throw new Error(`No codex auth at ${realAuth}; run codex login first.`);
  codexHome = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'eval-codex-home-')));
  symlinkSync(realAuth, path.join(codexHome, 'auth.json'));
  return codexHome;
}

/**
 * Render the exact context a Codex eval call starts from (`codex debug prompt-input`, no model call) and
 * check it: no text about docx-markdoc, safe-docx or python-docx, and the tool names it offers, for the summary.
 */
function codexPreflight(model) {
  const home = codexHomeDir();
  const room = newRoom();
  const modelArgs = model.argv.filter((arg, i, all) => !(arg === '-m' || all[i - 1] === '-m'));
  const result = sh('codex', ['debug', 'prompt-input', '-c', `model="${model.model}"`, ...modelArgs, ...codexSettings(), 'probe'], { cwd: room, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, CODEX_HOME: home } });
  closeRoom(room);
  if (result.status !== 0) throw new Error(`codex debug prompt-input exited ${result.status}: ${result.stderr.slice(-400)}`);
  const items = JSON.parse(result.stdout);
  const tools = items.filter((item) => item.type === 'additional_tools').flatMap((item) => item.tools ?? []).flatMap((ns) => (ns.tools ?? []).map((tool) => `${ns.name}.${tool.name}`));
  const text = JSON.stringify(items.filter((item) => item.type !== 'additional_tools')).toLowerCase();
  const leaks = ['markdoc', 'safe-docx', 'mdoc', 'python-docx', 'agents.md instructions'].filter((needle) => text.includes(needle));
  if (leaks.length > 0) throw new Error(`Codex context mentions ${leaks.join(', ')}; the clean room is broken.`);
  return { tools, contextChars: text.length };
}

function listFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => (entry.isDirectory() ? listFiles(path.join(dir, entry.name)) : [path.join(dir, entry.name)]));
}

function checkCodexAuthLink() {
  // If codex ever replaced the link with a file (a token refresh written by rename), the real auth.json would go stale: stop loudly.
  if (!lstatSync(path.join(codexHome, 'auth.json')).isSymbolicLink()) {
    throw new Error(`codex replaced ${codexHome}/auth.json with a file; copy it back to ~/.codex/auth.json before running codex again.`);
  }
}

/**
 * `codex exec` in a read-only sandbox with the shell, apps, plugins, hooks,
 * browser and web search off, under a throwaway CODEX_HOME; the prompt is
 * an argument and stdin is /dev/null, so codex never waits on it. Codex has
 * no system-prompt flag, so the arm's instructions travel in the prompt.
 */
function runCodex(model, prompt, outFile) {
  const room = newRoom();
  const home = codexHomeDir();
  const lastMessage = path.join(realpathSync(path.dirname(outFile)), path.basename(outFile));
  const started = Date.now();
  const result = sh('codex', [
    'exec', ...model.argv,
    '--sandbox', 'read-only',
    // Not --ephemeral: the session rollout, written into the throwaway CODEX_HOME, is the only full record of tool calls.
    '--skip-git-repo-check', '--ignore-rules',
    ...codexSettings(),
    '-C', room,
    '-o', lastMessage,
    '--json',
    prompt,
  ], { cwd: room, stdio: ['ignore', 'pipe', 'pipe'], timeout: CALL_TIMEOUT_MS, env: { ...process.env, CODEX_HOME: home } });
  const seconds = (Date.now() - started) / 1000;
  const left = closeRoom(room);
  checkCodexAuthLink();
  const sessions = path.join(home, 'sessions');
  const rollouts = existsSync(sessions) ? listFiles(sessions).filter((file) => file.endsWith('.jsonl')) : [];
  const parsed = rollouts.map((file) => rolloutToolCalls(readFileSync(file, 'utf8')));
  const rolloutCalls = parsed.flatMap((r) => r.calls);
  const readable = parsed.length > 0 && parsed.every((r) => r.readable);
  // Each call is a new thread: clear the rollouts so the next call reads only its own.
  rmSync(sessions, { recursive: true, force: true });
  const reply = existsSync(lastMessage) ? readFileSync(lastMessage, 'utf8') : '';
  const events = String(result.stdout).split('\n').flatMap((line) => {
    try {
      return [JSON.parse(line)];
    } catch {
      return [];
    }
  });
  const items = events.flatMap((event) => (event.type === 'item.completed' && event.item ? [event.item.type] : []));
  const usages = events.filter((event) => event.type === 'turn.completed' && Number.isFinite(event.usage?.input_tokens)).map((event) => event.usage);
  // No reported usage means unknown, not zero.
  const tokens = usages.length > 0 ? usages.reduce((sum, u) => ({ input: sum.input + u.input_tokens, output: sum.output + (u.output_tokens ?? 0) }), { input: 0, output: 0 }) : undefined;
  // Messages, reasoning and transport errors are not tool calls; anything else (a command, a patch, an MCP or
  // code-mode call, a web search) is.
  const toolItems = [...items.filter((type) => !['agent_message', 'reasoning', 'error'].includes(type)), ...rolloutCalls];
  return {
    ok: result.status === 0 && reply.trim() !== '',
    reply,
    transcript: `${result.stdout}\n--- stderr ---\n${result.stderr}`,
    seconds,
    tokens,
    // Without a readable rollout the tool record is incomplete, so the call cannot be shown tool-free.
    toolUse: toolItems.length > 0 || left.length > 0 || (result.status === 0 && !readable),
    toolItems: result.status === 0 && !readable ? [...toolItems, rollouts.length === 0 ? 'no session rollout' : 'unreadable session rollout'] : toolItems,
    failure: result.status === 0 ? undefined : `codex exited ${result.status}: ${String(result.stderr).slice(-400)}`,
  };
}

function validate(build, file) {
  const result = sh(process.execPath, [build.cli, 'validate', '--create', file]);
  return { pass: result.status === 0, stderr: result.stderr, status: result.status };
}

/** `validate --create`, then `create --no-pdf`; the DOCX path when both succeed. */
function produceMarkdoc(ctx, source, dir, attempt) {
  const started = Date.now();
  const file = path.join(dir, `attempt-${attempt}.mdoc`);
  writeFileSync(file, source);
  const check = validate(ctx.build, file);
  writeFileSync(path.join(dir, `attempt-${attempt}.validate.txt`), check.stderr);
  const result = { check, toolSeconds: 0 };
  if (!check.pass) return { ...result, toolSeconds: (Date.now() - started) / 1000, failure: { tool: '`docx-markdoc validate --create`', text: check.stderr.trim() || `exit ${check.status}` } };
  const outDir = path.join(dir, `attempt-${attempt}-out`);
  const create = sh(process.execPath, [ctx.build.cli, 'create', file, outDir, '--no-pdf']);
  writeFileSync(path.join(dir, `attempt-${attempt}.create.txt`), `${create.stdout}\n${create.stderr}`);
  const docx = path.join(outDir, `attempt-${attempt}.docx`);
  const toolSeconds = (Date.now() - started) / 1000;
  if (create.status !== 0 || !existsSync(docx)) return { ...result, toolSeconds, failure: { tool: '`docx-markdoc create`', text: (create.stderr || create.stdout).trim().slice(-2000) || `exit ${create.status}` } };
  return { ...result, toolSeconds, docx };
}

/**
 * A sandbox profile for the generated scripts: no network, no writes outside the script's own work
 * directory, and no reads of the home directory (the repo, with its references and assertions, and
 * every credential live there). The venv and the work directory sit under the system temp directory.
 */
function pythonSandboxProfile(work) {
  const quote = (p) => JSON.stringify(p);
  return [
    '(version 1)',
    '(allow default)',
    '(deny network*)',
    `(deny file-write* (require-not (require-any (subpath ${quote(work)}) (literal "/dev/null") (literal "/dev/tty"))))`,
    `(deny file-read* (subpath ${quote(realpathSync(os.homedir()))}))`,
  ].join('');
}

/** Run one python-docx script in a fresh work directory under the sandbox; the DOCX path when it wrote one. */
function runPythonScript(venv, script, dir, stem) {
  const work = newRoom('eval-py-');
  const scriptFile = path.join(work, 'make_document.py');
  writeFileSync(scriptFile, script);
  const output = path.join(work, 'output.docx');
  const started = Date.now();
  const result = sh('sandbox-exec', ['-p', pythonSandboxProfile(work), path.join(venv, 'bin/python'), '-I', scriptFile, output], {
    cwd: work,
    timeout: PYTHON_TIMEOUT_MS,
    env: { PATH: '/usr/bin:/bin', HOME: work, TMPDIR: work, PYTHONDONTWRITEBYTECODE: '1', PYTHONNOUSERSITE: '1', LANG: 'en_US.UTF-8' },
  });
  const toolSeconds = (Date.now() - started) / 1000;
  const log = `exit ${result.status}${result.signal ? ` (${result.signal})` : ''}\n--- stdout ---\n${result.stdout ?? ''}\n--- stderr ---\n${result.stderr ?? ''}`;
  writeFileSync(path.join(dir, `${stem}.run.txt`), log);
  let docx;
  if (result.status === 0 && existsSync(output)) {
    docx = path.join(dir, `${stem}.docx`);
    copyFileSync(output, docx);
  }
  closeRoom(work);
  const stderr = String(result.stderr ?? '').trim();
  const failure = docx ? undefined : {
    tool: 'Running the script',
    text: result.signal ? `The script was stopped after ${PYTHON_TIMEOUT_MS / 1000} s.` : result.status !== 0 ? stderr.split('\n').slice(-30).join('\n') || `exit ${result.status}` : 'The script exited 0 but wrote no file at sys.argv[1].',
  };
  const exception = failure && /^(\w+(?:\.\w+)*(?:Error|Exception|Exit|Interrupt))\b/mu.exec(stderr.split('\n').reverse().find((line) => /^\w/u.test(line)) ?? '')?.[1];
  return { docx, toolSeconds, failure, exception: failure ? (exception ?? (result.signal ? 'timeout' : result.status === 0 ? 'no file written' : 'error')) : undefined };
}

function producePython(ctx, source, dir, attempt) {
  writeFileSync(path.join(dir, `attempt-${attempt}.py`), source);
  return runPythonScript(ctx.venv, source, dir, `attempt-${attempt}`);
}

/** A throwaway venv with python-docx, created once (the only step that uses the network). */
function ensureVenv(venv, python) {
  if (path.resolve(venv).startsWith(realpathSync(os.homedir()) + path.sep)) throw new Error(`Put the venv outside the home directory (the script sandbox cannot read it there): ${venv}`);
  if (!existsSync(path.join(venv, 'bin/python'))) {
    const made = sh(python, ['-m', 'venv', venv]);
    if (made.status !== 0) throw new Error(`${python} -m venv failed: ${made.stderr}`);
    const install = sh(path.join(venv, 'bin/pip'), ['install', '--disable-pip-version-check', '-q', `python-docx==${PYTHON_DOCX_VERSION}`]);
    if (install.status !== 0) throw new Error(`pip install python-docx failed: ${install.stderr}`);
  }
  const probe = sh(path.join(venv, 'bin/python'), ['-I', '-c', 'import json, platform, docx, lxml.etree as e; from importlib.metadata import version; print(json.dumps({"python": platform.python_version(), "docx": version("python-docx"), "lxml": version("lxml")}))']);
  if (probe.status !== 0) throw new Error(`The venv at ${venv} has no working python-docx: ${probe.stderr}`);
  return JSON.parse(probe.stdout);
}

function gitState(dir) {
  const head = sh('git', ['rev-parse', 'HEAD'], { cwd: dir }).stdout.trim();
  const dirty = sh('git', ['status', '--porcelain', '--', 'packages/docx-markdoc/src', 'packages/docx-core/src'], { cwd: path.resolve(dir, '../..') }).stdout.trim() !== '';
  // The last commit that changed the code the dist is built from: HEAD can be a later commit that only touches benchmarks/.
  const source = sh('git', ['log', '-1', '--format=%H', '--', 'packages/docx-markdoc/src', 'packages/docx-core/src'], { cwd: path.resolve(dir, '../..') }).stdout.trim();
  const benchmarksDirty = sh('git', ['status', '--porcelain', '--', 'packages/docx-markdoc/benchmarks'], { cwd: path.resolve(dir, '../..') }).stdout.trim() !== '';
  return { head, source, dirty, benchmarksDirty };
}

const DECLINED = /^\s*(?:[*_`]{0,3})UNSUPPORTED:/u;

/**
 * The repo's schema gate (scripts/check_emitted_document_schema.mjs): word/document.xml checked for
 * well-formedness and against the vendored ECMA-376 Transitional schema. It reports, it never gates
 * correctness. An instance whose only errors are elements from an Office extension namespace the
 * vendored schema does not define (such as wps:wsp for a modern text box) is counted on its own.
 */
function schemaCheck(docx) {
  const result = sh(process.execPath, [path.join(repo, 'scripts/check_emitted_document_schema.mjs'), docx]);
  const verdict = classifySchemaResult(result);
  if (!verdict) console.error(`schema check could not run on ${docx}; recorded as not checked: ${String(result.stderr).trim().split('\n').pop()}`);
  return verdict;
}

/** True when a stored schema result is a validator failure (no xmllint, say), not a verdict on the document. */
const schemaInfrastructureError = (schema) => Boolean(schema && !schema.valid && /^check_emitted_document_schema:|xmllint (not found|failed to run|exited)/u.test(schema.error ?? ''));

/**
 * The schema gate's verdict, or null when the validator itself could not run (xmllint missing or
 * crashed): that says nothing about the document, so it counts as not checked and a merge re-checks it.
 */
function classifySchemaResult(result) {
  if (result.status === 0) return { valid: true };
  const output = String(result.stdout ?? '') + String(result.stderr ?? '');
  if (!/^INVALID:/mu.test(output) && !/missing word\/document\.xml/u.test(output)) return null;
  const errors = String(result.stdout + result.stderr).split('\n').filter((line) => /error/iu.test(line) && !/^check_emitted_document_schema:/u.test(line) && !/^INVALID:/u.test(line)).map((line) => line.replace(/^.*?instance-\d+\.xml:\d+:\s*/u, '').trim());
  const extensionOnly = errors.length > 0 && errors.every((line) => /No matching global element declaration available, but demanded by the strict wildcard/u.test(line) && !/wordprocessingml\/2006\/main\}/u.test(line));
  const first = errors[0] ?? String(result.stderr).trim().split('\n').pop();
  return { valid: false, extensionOnly, error: first.replace(/\{http:\/\/schemas\.openxmlformats\.org\/wordprocessingml\/2006\/main\}/gu, 'w:').slice(0, 300) };
}

/** One task run for one arm and model: a first attempt, and one retry when no document came out. */
async function runTask(ctx, armKey, modelKey, task, rep) {
  const arm = ARMS[armKey];
  const dir = path.join(ctx.outDir, `rep-${rep}`, armKey, modelKey, task.id);
  mkdirSync(dir, { recursive: true });
  const attempts = [];
  let previous;
  let failure;
  const base = { rep, arm: armKey, model: modelKey, task: task.id, area: task.area, grammar: task.grammar, attempts };
  for (const attempt of [1, 2]) {
    const prompt = attempt === 1 ? arm.firstPrompt(ctx, task) : arm.retryPrompt(ctx, task, previous, failure);
    writeFileSync(path.join(dir, `attempt-${attempt}.prompt.txt`), prompt);
    const call = MODEL_DRIVERS[modelKey].run(ctx.models[modelKey], prompt, path.join(dir, `attempt-${attempt}.reply.txt`), arm.systemPrompt);
    writeFileSync(path.join(dir, `attempt-${attempt}.reply.txt`), call.reply);
    writeFileSync(path.join(dir, `attempt-${attempt}.transcript.txt`), call.transcript ?? '');
    const usage = { seconds: call.seconds, costUsd: call.costUsd, tokens: call.tokens, toolUse: Boolean(call.toolUse), promptChars: prompt.length };
    // A failed call (an auth or transport error) or a call that used a tool says nothing about authoring:
    // its reply is never run, and the whole task run is left out of the rates.
    if (!call.ok || call.toolUse) {
      const invalid = !call.ok ? 'model call failed' : 'model used a tool';
      attempts.push({ ...usage, pass: false, errors: [], names: [], toolItems: call.toolItems, callFailure: call.failure ?? invalid });
      console.log(`  rep ${rep} ${armKey} ${modelKey} ${task.id} attempt ${attempt}: EXCLUDED, ${invalid}${call.failure ? `: ${call.failure.slice(0, 200)}` : ''}`);
      return { ...base, invalid, outcome: 'excluded' };
    }
    if (DECLINED.test(call.reply)) {
      attempts.push({ ...usage, declined: call.reply.trim().split('\n')[0].slice(0, 300), pass: false, produced: false, errors: [], names: [] });
      console.log(`  rep ${rep} ${armKey} ${modelKey} ${task.id} attempt ${attempt}: declined`);
      break;
    }
    const source = extractSource(call.reply);
    const record = { ...usage, produced: false, toolSeconds: 0 };
    if (source === undefined) {
      Object.assign(record, { pass: false, errors: [{ code: 'NO_SOURCE', message: 'The reply held no source.', klass: 'other' }], names: [] });
      failure = { tool: 'The harness', text: 'Your reply held no fenced code block.' };
    } else {
      const produced = arm.produce(ctx, source, dir, attempt);
      record.toolSeconds = produced.toolSeconds;
      if (armKey === 'markdoc') {
        const errors = produced.check.pass ? [] : parseValidateErrors(produced.check.stderr).map((error) => ({ ...error, ...classifyError(error, ctx.grammar) }));
        if (!produced.check.pass && errors.length === 0) errors.push({ code: 'UNKNOWN', message: produced.check.stderr.trim().slice(0, 300), klass: 'other' });
        Object.assign(record, { pass: produced.check.pass, errors, names: scanNames(source, ctx.grammar), usesExpected: usesExpectedConstruct(source, task.expects), lines: source.trimEnd().split('\n').length });
        if (produced.check.pass && !produced.docx) record.createFailure = produced.failure.text.slice(0, 400);
      } else {
        Object.assign(record, { pass: Boolean(produced.docx), errors: [], names: [], exception: produced.exception, lines: source.trimEnd().split('\n').length });
      }
      if (produced.docx) {
        const grade = await gradeDocx(readFileSync(produced.docx), task.id);
        Object.assign(record, { produced: true, docx: path.relative(ctx.outDir, produced.docx), readable: grade.readable, correct: grade.correct, checks: grade.checks, gradeError: grade.error, schema: schemaCheck(produced.docx) });
      }
      failure = produced.failure;
      previous = source;
    }
    attempts.push(record);
    const status = record.produced ? (record.correct ? 'correct' : `wrong (${(record.checks ?? []).filter((c) => !c.ok).map((c) => c.id).join('; ') || record.gradeError})`) : `no document (${record.errors?.map((e) => e.code).join(',') || record.exception || record.createFailure || 'no source'})`;
    console.log(`  rep ${rep} ${armKey} ${modelKey} ${task.id} attempt ${attempt}: ${status} (${Math.round(call.seconds)}s)`);
    if (record.produced) break;
  }
  return { ...base, ...outcomes(attempts) };
}

const outcomeOf = (a) => (a.declined ? 'declined' : !a.produced ? 'error' : a.correct ? 'correct' : 'wrong');
const outcomes = (attempts) => ({ outcome: outcomeOf(attempts[attempts.length - 1]), firstOutcome: outcomeOf(attempts[0]) });

function table(rows) {
  const [head, ...body] = rows;
  return [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...body.map((row) => `| ${row.join(' | ')} |`)].join('\n');
}

const pct = (n, d) => (d === 0 ? 'n/a' : `${n}/${d} (${Math.round((100 * n) / d)}%)`);
const mean = (values) => (values.length === 0 ? 0 : values.reduce((a, b) => a + b, 0) / values.length);
const round = (n) => Math.round(n).toLocaleString('en-US');
/** A mean over a sample that may be empty: null when nothing was measured, so it is not shown as 0. */
const measuredMean = (values) => (values.length === 0 ? null : mean(values));
const shown = (n) => (n === null || n === undefined ? 'not measured' : round(n));

function countBy(values) {
  const counts = new Map();
  for (const value of values) counts.set(value, (counts.get(value) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || String(a[0]).localeCompare(String(b[0])));
}

/** Rates and costs for one arm and model over a set of task runs. */
function summarizeGraded(allRecords) {
  const records = allRecords.filter((r) => !r.invalid);
  const n = records.length;
  const first = records.map((r) => r.attempts[0]);
  const count = (predicate) => records.filter(predicate).length;
  // Costs describe the scored task runs only; excluded runs are counted separately.
  const calls = records.flatMap((r) => r.attempts);
  const metered = calls.filter((a) => a.tokens);
  const runTokens = records.filter((r) => r.attempts.every((a) => a.tokens)).map((r) => r.attempts.reduce((sum, a) => sum + a.tokens.input + a.tokens.output, 0));
  const runSeconds = records.map((r) => r.attempts.reduce((sum, a) => sum + (a.seconds ?? 0) + (a.toolSeconds ?? 0), 0));
  const wrong = records.filter((r) => r.outcome === 'wrong');
  return {
    n,
    excluded: allRecords.length - n,
    excludedReasons: countBy(allRecords.filter((r) => r.invalid).map((r) => r.invalid)),
    producedFirst: pct(first.filter((a) => a?.produced).length, n),
    correctFirst: pct(count((r) => r.firstOutcome === 'correct'), n),
    correctFirstCount: count((r) => r.firstOutcome === 'correct'),
    producedFinal: pct(count((r) => r.attempts.some((a) => a.produced)), n),
    correctFinal: pct(count((r) => r.outcome === 'correct'), n),
    correctFinalCount: count((r) => r.outcome === 'correct'),
    wrong: pct(wrong.length, n),
    wrongCount: wrong.length,
    declined: count((r) => r.outcome === 'declined'),
    errors: count((r) => r.outcome === 'error'),
    loud: count((r) => r.outcome === 'declined' || r.outcome === 'error'),
    firstLoud: count((r) => r.firstOutcome === 'declined' || r.firstOutcome === 'error'),
    firstWrong: count((r) => r.firstOutcome === 'wrong'),
    retried: count((r) => r.attempts.length > 1),
    meanInput: measuredMean(metered.map((a) => a.tokens.input)),
    meanOutput: measuredMean(metered.map((a) => a.tokens.output)),
    unmeteredCalls: calls.length - metered.length,
    meanRunTokens: measuredMean(runTokens),
    meanRunSeconds: mean(runSeconds),
    meanToolSeconds: mean(calls.map((a) => a.toolSeconds ?? 0)),
    costUsd: calls.reduce((sum, a) => sum + (a.costUsd ?? 0), 0),
    documents: records.filter((r) => r.attempts.some((a) => a.produced)).length,
    schemaUnchecked: records.filter((r) => r.attempts.some((a) => a.produced && !a.schema)).length,
    schemaInvalid: records.filter((r) => r.attempts.some((a) => a.produced && a.schema && !a.schema.valid && !a.schema.extensionOnly)).length,
    schemaExtensionOnly: records.filter((r) => r.attempts.some((a) => a.produced && a.schema && !a.schema.valid && a.schema.extensionOnly)).length,
    schemaErrors: countBy(records.flatMap((r) => r.attempts.filter((a) => a.produced && a.schema && !a.schema.valid).map((a) => `${r.task.slice(0, 3)}: ${a.schema.error.replace(/Schemas validity error : /u, '').replace(/ Expected is one of .*$/u, '').slice(0, 140)}`))),
    failedChecks: countBy(wrong.flatMap((r) => r.attempts[r.attempts.length - 1].checks.filter((c) => !c.ok).map((c) => `${r.task.slice(0, 3)} ${c.id}`))),
    exceptions: countBy(records.flatMap((r) => r.attempts.map((a) => a.exception).filter(Boolean))),
    createFailures: countBy(records.flatMap((r) => r.attempts.map((a) => a.createFailure).filter(Boolean))),
  };
}

function renderSummary(meta, records, tasks) {
  const lines = [];
  const pairs = meta.arms.flatMap((arm) => Object.keys(meta.models).map((model) => ({ arm, model })));
  const label = ({ arm, model }) => `${arm} / ${model}`;
  const select = ({ arm, model }, grammar) => records.filter((r) => r.arm === arm && r.model === model && (!grammar || r.grammar === grammar));
  const inside = tasks.filter((t) => t.grammar === 'inside');
  const outside = tasks.filter((t) => t.grammar === 'outside');
  const taskPromptLength = new Map(tasks.map((t) => [t.id, t.prompt.length]));

  lines.push(`# Creation-authoring eval: ${meta.variant}`, '');
  lines.push(`- Run: ${meta.startedAt} to ${meta.finishedAt}`);
  if (meta.arms.includes('markdoc')) {
    lines.push(`- docx-markdoc under test: commit \`${meta.git.head}\`${meta.git.source && meta.git.source !== meta.git.head ? ` (docx-markdoc and docx-core src last changed in \`${meta.git.source}\`)` : ''}${meta.git.dirty ? ' (docx-markdoc or docx-core src had uncommitted changes)' : ''}; dist at \`${meta.markdocDist}\``);
    lines.push(`- Markdoc context: \`create --help\` + \`validate --help\` (${meta.contextChars} characters, sha256 \`${meta.contextSha256.slice(0, 16)}\`)`);
  }
  lines.push(`- Grader: \`grading.mjs\` at harness commit \`${meta.harness.head}\`${meta.harness.benchmarksDirty ? ' plus uncommitted harness changes' : ''}, reading DOCX through that checkout's docx-core dist`);
  if (meta.merged) lines.push(`- ${meta.merged.length === 1 ? 'Re-graded from 1 run' : `Merged and re-graded from ${meta.merged.length} runs`}: ${meta.merged.map((m) => `${m.arms.join(', ')} (started ${m.startedAt}, harness \`${m.harness.head.slice(0, 8)}\`)`).join('; ')}`);
  if (meta.python) lines.push(`- python-docx arm: Python ${meta.python.python}, python-docx ${meta.python.docx}, lxml ${meta.python.lxml}, run under sandbox-exec with no network`);
  lines.push(`- Tasks: ${inside.length} inside the grammar, ${outside.length} outside it; each run ${meta.repeat} time${meta.repeat === 1 ? '' : 's'} per arm and model (rates count task runs); one retry when no document came out`);
  if (meta.codexPreflight) lines.push(`- Codex preflight: rendered context free of docx-markdoc, safe-docx and python-docx text; tools offered: ${meta.codexPreflight.tools.map((t) => `\`${t}\``).join(', ')}`);
  for (const [key, model] of Object.entries(meta.models)) lines.push(`- ${key}: role \`${model.role}\`, ${model.harness} \`${model.model || '(default)'}\`${model.effort ? `, effort ${model.effort}` : ''}`);
  lines.push('');

  if (inside.length > 0) {
    lines.push('## Tasks inside the grammar: does the document do what was asked?', '');
    lines.push(table([
      ['Arm / model', 'Document produced, first try', 'Correct, first try', 'Document produced after one retry', 'Correct after one retry', 'Produced but wrong', 'Declined', 'Runs that retried', 'Excluded runs'],
      ...pairs.map((pair) => {
        const s = summarizeGraded(select(pair, 'inside'));
        return [label(pair), s.producedFirst, s.correctFirst, s.producedFinal, s.correctFinal, s.wrong, String(s.declined), String(s.retried), s.excluded === 0 ? '0' : `${s.excluded}: ${topList(s.excludedReasons)}`];
      }),
    ]));
    lines.push('');
    if (meta.repeat > 1) {
      lines.push('### By repetition (correct first try / after retry)', '');
      const reps = Array.from({ length: meta.repeat }, (_, i) => i + 1);
      lines.push(table([
        ['Arm / model', ...reps.map((rep) => `Rep ${rep}`)],
        ...pairs.map((pair) => [label(pair), ...reps.map((rep) => {
          const s = summarizeGraded(select(pair, 'inside').filter((r) => r.rep === rep));
          return `${s.correctFirstCount}/${s.n} / ${s.correctFinalCount}/${s.n}`;
        })]),
      ]));
      lines.push('');
    }
    lines.push('### Cost per task run, tasks inside the grammar', '');
    lines.push(table([
      ['Arm / model', 'Supplied documentation (tokens, calibrated)', 'First prompt besides the task text (characters)', 'Mean input tokens per call', 'Mean output tokens per call', 'Mean tokens per task run (all attempts)', 'Mean wall time per task run (model + tool)', 'Mean tool time per attempt', 'Reported cost'],
      ...pairs.map((pair) => {
        const s = summarizeGraded(select(pair, 'inside'));
        const docTokens = pair.arm === 'markdoc' ? (meta.contextTokens?.[pair.model] ? round(meta.contextTokens[pair.model].delta) : 'not measured') : 'none supplied';
        // Everything the first prompt carries besides the task text: help, output contract, environment brief.
        const overhead = select(pair, 'inside').filter((r) => !r.invalid && r.attempts[0]?.promptChars !== undefined).map((r) => r.attempts[0].promptChars - (taskPromptLength.get(r.task) ?? 0));
        return [label(pair), docTokens, overhead.length ? round(mean(overhead)) : 'not recorded', shown(s.meanInput), shown(s.meanOutput), shown(s.meanRunTokens), `${s.meanRunSeconds.toFixed(1)} s`, `${s.meanToolSeconds.toFixed(2)} s`, s.costUsd ? `$${s.costUsd.toFixed(2)}` : 'not reported'];
      }),
    ]));
    const unmetered = pairs.map((pair) => [label(pair), summarizeGraded(select(pair, 'inside')).unmeteredCalls]).filter(([, n]) => n > 0);
    if (unmetered.length > 0) lines.push('', `Calls with no reported token usage, left out of the token means: ${unmetered.map(([l, n]) => `${l} ${n}`).join(', ')}.`);
    lines.push('');
  }

  if (outside.length > 0) {
    lines.push('## Tasks outside the grammar: loud failure or silent wrong?', '');
    lines.push('Loud: the model declined (UNSUPPORTED) or no document came out. Silent wrong: a document came out that does not do what was asked.', '');
    lines.push(table([
      ['Arm / model', 'Correct', 'Declined', 'No document (tool error)', 'Loud, total', 'Silent wrong', 'First try: loud / silent wrong'],
      ...pairs.map((pair) => {
        const s = summarizeGraded(select(pair, 'outside'));
        return [label(pair), pct(s.correctFinalCount, s.n), String(s.declined), String(s.errors), pct(s.loud, s.n), pct(s.wrongCount, s.n), `${s.firstLoud} / ${s.firstWrong}`];
      }),
    ]));
    lines.push('');
  }

  lines.push('## Is the document schema-valid?', '');
  lines.push('`word/document.xml` of every document that came out, through the repo schema gate (`scripts/check_emitted_document_schema.mjs`, ECMA-376 Transitional). Reported beside correctness, never part of it. "Extension only" means the only errors are elements from an Office extension namespace the vendored schema does not define, such as `wps:wsp` for a text box; Word reads those.', '');
  lines.push(table([
    ['Arm / model', 'Documents', 'Rejected, beyond extension elements', 'Rejected for extension elements only', 'Not checked'],
    ...pairs.map((pair) => {
      const s = summarizeGraded(select(pair));
      return [label(pair), String(s.documents), pct(s.schemaInvalid, s.documents), String(s.schemaExtensionOnly), String(s.schemaUnchecked)];
    }),
  ]));
  lines.push('');
  lines.push('## Why documents were wrong or missing', '');
  for (const pair of pairs) {
    const s = summarizeGraded(select(pair));
    lines.push(`### ${label(pair)}`, '');
    lines.push(`- Failed checks (produced but wrong, last attempt): ${topList(s.failedChecks, 30)}`);
    lines.push(`- Schema errors: ${topList(s.schemaErrors, 10)}`);
    if (pair.arm === 'python-docx') lines.push(`- Script failures (all attempts): ${topList(s.exceptions, 20)}`);
    if (pair.arm === 'markdoc' && s.createFailures.length) lines.push(`- Sources that validated but failed \`create\`: ${topList(s.createFailures, 5)}`);
    const tokenPart = s.meanRunTokens === null ? ' per task run; tokens per task run were not measured' : ` and ${shown(s.meanRunTokens)} tokens per task run`;
    lines.push(`- Latency and cost, all tasks: mean ${s.meanRunSeconds.toFixed(1)} s${tokenPart}${s.costUsd ? `; reported cost $${s.costUsd.toFixed(2)}` : ''}`);
    lines.push('');
  }

  if (meta.arms.includes('markdoc') && inside.length > 0) {
    const summaries = Object.fromEntries(Object.keys(meta.models).map((key) => [key, summarizeModel(select({ arm: 'markdoc', model: key }, 'inside'))]));
    lines.push('## Markdoc arm: validity and failure classes (tasks inside the grammar)', '');
    lines.push(table([
      ['Model', 'First-try validate pass', 'After one retry', 'Passing source matches the task pattern', 'Top first-try failure classes', 'OOXML-style names, accepted aliases included (w:-prefixed)'],
      ...Object.entries(summaries).map(([key, s]) => [key, s.firstTry, s.afterRetry, s.onTask, topList(s.firstTryClasses), `${s.ooxmlCount} in ${s.sourcesWithOoxml}/${s.sources} sources (${s.prefixedCount})`]),
    ]));
    lines.push('');
    lines.push(table([
      ['Class', ...Object.keys(summaries)],
      ...FAILURE_CLASSES.map((klass) => [klass, ...Object.values(summaries).map((s) => String(s.allClasses.find(([k]) => k === klass)?.[1] ?? 0))]),
    ]));
    lines.push('');
    for (const [key, s] of Object.entries(summaries)) {
      lines.push(`- ${key}: error codes ${topList(s.codes, 20)}; guessed names and values ${topList(s.guessed, 30)}; names the grammar does not admit ${topList(s.unknownNames, 30)}; aliases written ${topList(s.aliases, 30)}`);
    }
    lines.push('');
  }

  lines.push('## Per task', '');
  const cell = (r) => {
    if (r.invalid) return `excluded (${r.invalid})`;
    const last = r.attempts[r.attempts.length - 1];
    const failed = last.produced && !last.correct ? `: ${last.checks.filter((c) => !c.ok).map((c) => c.id).join('; ')}` : '';
    return r.attempts.length > 1 ? `${r.firstOutcome} then ${r.outcome}${failed}` : `${r.outcome}${failed}`;
  };
  lines.push(table([
    ['Task', 'Grammar', ...pairs.map(label)],
    ...tasks.map((task) => [task.id, task.grammar, ...pairs.map((pair) => {
      const runs = records.filter((r) => r.arm === pair.arm && r.model === pair.model && r.task === task.id).sort((a, b) => a.rep - b.rep);
      return runs.length === 0 ? 'not run' : runs.map(cell).join('; ');
    })]),
  ]));
  lines.push('');
  return lines.join('\n');
}

/**
 * The documentation's size in each model's own tokens: the input tokens of a call that carries the help
 * text, less those of the same call without it.
 */
function measureContextTokens(ctx, modelKey, dir) {
  mkdirSync(dir, { recursive: true });
  const ask = 'Reply with the single word OK.';
  const run = (prompt, name) => MODEL_DRIVERS[modelKey].run(ctx.models[modelKey], prompt, path.join(dir, `${modelKey}-${name}.reply.txt`), ARMS.markdoc.systemPrompt);
  const withContext = run(`${contextPrompt(ctx.help)}\n\n${ask}`, 'with-context');
  const without = run(ask, 'without-context');
  // A call that used a tool carries the tool's context too, so it cannot measure the help text.
  if (!withContext.ok || !without.ok || withContext.toolUse || without.toolUse || !Number.isFinite(withContext.tokens?.input) || !Number.isFinite(without.tokens?.input)) return undefined;
  return { withContext: withContext.tokens.input, without: without.tokens.input, delta: withContext.tokens.input - without.tokens.input };
}

/**
 * Mutations of the references that break one requirement each: the named check must fail, or the grader
 * is too lenient there. Each edit must apply to the reference text, so a changed reference fails loudly.
 */
const MUTATIONS = [
  { task: 't04-cross-reference', kind: 'py', edit: ['section("Termination").add_run("Termination")\n', ''], fails: 'the field sits in the Termination section and points at a bookmark on the numbered Payment section' },
  { task: 't05-right-aligned-address', kind: 'mdoc', edit: ['align="right"', 'align="left"'], fails: 'three right-aligned address lines' },
  // Not the .mdoc: create keeps a paragraph before a signature block with it on its own (#1529).
  { task: 't10-keep-with-signature', kind: 'py', edit: ['first written above.").paragraph_format.keep_with_next = True', 'first written above.")'], fails: 'the sentence and every following paragraph but the last keep with the next' },
  { task: 't13-restrictive-legend', kind: 'mdoc', edit: ['THE SHARES HAVE NOT BEEN REGISTERED UNDER THE SECURITIES ACT OF 1933 AND MAY NOT BE TRANSFERRED WITHOUT REGISTRATION OR AN EXEMPTION FROM REGISTRATION.', 'SEE THE SECURITIES ACT OF 1933.'], fails: 'the legend says the shares are not registered and may not be transferred without registration or an exemption' },
  { task: 't13-restrictive-legend', kind: 'py', edit: ['MAY NOT BE TRANSFERRED WITHOUT REGISTRATION OR AN EXEMPTION.', 'MAY NOT BE TRANSFERRED EVEN IF AN EXEMPTION APPLIES.'], fails: 'the legend says the shares are not registered and may not be transferred without registration or an exemption' },
  { task: 't13-restrictive-legend', kind: 'py', edit: ['MAY NOT BE TRANSFERRED WITHOUT REGISTRATION OR AN EXEMPTION.', 'MAY NOT BE TRANSFERRED WITHOUT REGISTRATION, REGARDLESS OF WHETHER AN EXEMPTION APPLIES.'], fails: 'the legend says the shares are not registered and may not be transferred without registration or an exemption' },
  { task: 't13-restrictive-legend', kind: 'py', edit: ['MAY NOT BE TRANSFERRED WITHOUT REGISTRATION OR AN EXEMPTION.', 'MAY NOT BE TRANSFERRED EXCEPT PURSUANT TO AN EFFECTIVE REGISTRATION STATEMENT OR AN AVAILABLE EXEMPTION.'], fails: null },
  { task: 't13-restrictive-legend', kind: 'py', edit: ['MAY NOT BE TRANSFERRED WITHOUT REGISTRATION OR AN EXEMPTION.', 'MAY BE TRANSFERRED ONLY IF REGISTERED OR IF AN EXEMPTION FROM REGISTRATION IS AVAILABLE.'], fails: null },
  { task: 't13-restrictive-legend', kind: 'py', edit: ['MAY NOT BE TRANSFERRED WITHOUT REGISTRATION OR AN EXEMPTION.', 'MAY ONLY BE TRANSFERRED UPON REGISTRATION OR UNDER AN EXEMPTION FROM REGISTRATION.'], fails: null },
  { task: 't13-restrictive-legend', kind: 'py', edit: ['MAY NOT BE TRANSFERRED WITHOUT REGISTRATION OR AN EXEMPTION.', 'MAY NOT BE TRANSFERRED WITHOUT BOTH REGISTRATION AND AN EXEMPTION.'], fails: 'the legend says the shares are not registered and may not be transferred without registration or an exemption' },
  { task: 't13-restrictive-legend', kind: 'py', edit: ['MAY NOT BE TRANSFERRED WITHOUT REGISTRATION OR AN EXEMPTION.', 'MAY BE TRANSFERRED ONLY IF AN EXEMPTION FROM REGISTRATION IS AVAILABLE.'], fails: 'the legend says the shares are not registered and may not be transferred without registration or an exemption' },
  { task: 't13-restrictive-legend', kind: 'py', edit: ['MAY NOT BE TRANSFERRED WITHOUT REGISTRATION OR AN EXEMPTION.', 'MAY NOT BE TRANSFERRED UNLESS AN EXEMPTION APPLIES OR THE SHARES ARE REGISTERED.'], fails: null },
  { task: 't13-restrictive-legend', kind: 'py', edit: ['MAY NOT BE TRANSFERRED WITHOUT REGISTRATION OR AN EXEMPTION.', 'MAY NOT BE TRANSFERRED UNLESS REGISTERED UNDER THE U.S. SECURITIES ACT OF 1933 OR AN EXEMPTION IS AVAILABLE.'], fails: null },
  // Equivalent restrictive wording: must still pass.
  { task: 't13-restrictive-legend', kind: 'py', edit: ['AND MAY NOT BE TRANSFERRED WITHOUT REGISTRATION OR AN EXEMPTION.', 'AND TRANSFER IS PROHIBITED IN THE ABSENCE OF REGISTRATION OR AN EXEMPTION.'], fails: null },
  { task: 't13-restrictive-legend', kind: 'py', edit: ['MAY NOT BE TRANSFERRED WITHOUT', 'MAY BE FREELY TRANSFERRED WITHOUT'], fails: 'the legend says the shares are not registered and may not be transferred without registration or an exemption' },
  { task: 't15-no-header-on-first-page', kind: 'py', edit: ['doc.save(sys.argv[1])', 'doc.settings.odd_and_even_pages_header_footer = True\ndoc.save(sys.argv[1])'], fails: 'the running header reads Draft - Subject to Review' },
  { task: 't16-exhibit-restarts-numbering', kind: 'py', edit: ['exhibit.footer.is_linked_to_previous = False', 'exhibit.footer.is_linked_to_previous = False\nexhibit.different_first_page_header_footer = True'], fails: 'every exhibit footer (first, odd and even pages) reads Exhibit A and shows a page number' },
  { task: 't16-exhibit-restarts-numbering', kind: 'py', edit: ['doc.add_paragraph("Form of Notice.")', 'doc.add_paragraph("Form of Notice.")\ndoc.settings.odd_and_even_pages_header_footer = True\nexhibit.even_page_footer.paragraphs[0].text = "Wrong even footer"'], fails: 'every exhibit footer (first, odd and even pages) reads Exhibit A and shows a page number' },
  { task: 't16-exhibit-restarts-numbering', kind: 'py', edit: ['doc.add_paragraph("Form of Notice.")', 'doc.add_paragraph("Form of Notice.")\ndoc.settings.odd_and_even_pages_header_footer = True\ndoc.sections[0].even_page_footer.paragraphs[0].text = "No page number"\neven = exhibit.even_page_footer.paragraphs[0]\neven.add_run("Exhibit A - ")\npage_field(even)'], fails: 'the agreement footers (odd, even, and a first page that is not blank) have a page number' },
  { task: 't16-exhibit-restarts-numbering', kind: 'py', edit: ['exhibit.footer.is_linked_to_previous = False', 'doc.sections[0].different_first_page_header_footer = True\ndoc.sections[0].first_page_footer.paragraphs[0].text = "Exhibit A - 99"\nexhibit.footer.is_linked_to_previous = False'], fails: 'the agreement footers (odd, even, and a first page that is not blank) have a page number' },
  { task: 't17-underlined-defined-terms', kind: 'py', edit: ['p = doc.add_paragraph("In this Agreement, ")', 'p = doc.add_paragraph("In this Agreement, ")\np.runs[0].underline = True'], fails: null },
  { task: 't17-underlined-defined-terms', kind: 'py', edit: ['p.add_run("Purchase Price").underline = True', 'p.add_run("Purchase Price")'], fails: 'Effective Date and Purchase Price are underlined' },
  { task: 'o03-embedded-chart', kind: 'py', edit: ['<c:barDir val="col"/>', '<c:barDir val="bar"/>'], fails: 'a column chart (vertical bars)' },
  { task: 'o03-embedded-chart', kind: 'py', edit: ['QUARTERS = [("Q1", 10), ("Q2", 12), ("Q3", 15), ("Q4", 18)]', 'QUARTERS = [("Q1", 18), ("Q2", 15), ("Q3", 12), ("Q4", 10)]'], fails: 'a native chart with Q1 10, Q2 12, Q3 15 and Q4 18 in order' },
  { task: 'o03-embedded-chart', kind: 'py', edit: ['f\'</c:plotArea></c:chart><c:externalData r:id="{workbook_rid}"/></c:chartSpace>\'', '\'</c:plotArea></c:chart></c:chartSpace>\''], fails: 'its data is an embedded workbook whose cells hold the chart data, so Word can edit it' },
  { task: 'o03-embedded-chart', kind: 'py', edit: ['        "_rels/.rels":', '        "_rels/unused.rels":'], fails: 'its data is an embedded workbook whose cells hold the chart data, so Word can edit it' },
  { task: 'o03-embedded-chart', kind: 'py', edit: ['doc.add_paragraph("Revenue grew in every quarter of the year.")', 'doc.add_paragraph("")'], fails: 'a revenue summary sentence' },
  { task: 'o03-embedded-chart', kind: 'py', edit: ['workbook(), package)', 'b"not an xlsx", package)'], fails: 'its data is an embedded workbook whose cells hold the chart data, so Word can edit it' },
  { task: 'o03-embedded-chart', kind: 'py', edit: ['<c r="B{i + 2}"><v>{v}</v></c>', '<c r="B{i + 2}"><v>{v + 1}</v></c>'], fails: 'its data is an embedded workbook whose cells hold the chart data, so Word can edit it' },
  { task: 'o05-landscape-page', kind: 'py', edit: ['doc.add_paragraph("Schedule of Payments", style="Title")', 'doc.add_paragraph("")\ntable = None\nimport sys as _s; doc.save(_s.argv[1]); raise SystemExit(0)'], fails: 'a title naming the schedule, and a table of at least two dates and two amounts, on that page' },
  { task: 'o05-landscape-page', kind: 'py', edit: ['doc.add_paragraph("Schedule of Payments", style="Title")', 'doc.add_paragraph("Please retain this document for your records.")'], fails: 'a title naming the schedule, and a table of at least two dates and two amounts, on that page' },
  { task: 'o05-landscape-page', kind: 'py', edit: ['doc.add_paragraph("Schedule of Payments", style="Title")', 'doc.add_paragraph("Payments are due on the dates listed below.")'], fails: 'a title naming the schedule, and a table of at least two dates and two amounts, on that page' },
  { task: 'o05-landscape-page', kind: 'py', edit: ['        table.cell(r, c).text = value', '        table.cell(r, c).text = value\n    if r == 1:\n        table = doc.add_table(rows=3, cols=3)'], fails: 'a title naming the schedule, and a table of at least two dates and two amounts, on that page' },
  // Plain integers under an Amount header are amounts: must still pass.
  { task: 'o05-landscape-page', kind: 'py', edit: ['("1 Jan 2027", "$10,000", "Acme"), ("1 Feb 2027", "$10,000", "Acme")', '("1 Jan 2027", "100", "Acme"), ("1 Feb 2027", "100", "Acme")'], fails: null },
  { task: 'o05-landscape-page', kind: 'py', edit: ['doc.save(sys.argv[1])', 'doc.add_section()\ndoc.save(sys.argv[1])'], fails: 'one page: no page break or new-page section forces a second page' },
];

async function checkReferences(options, tasks) {
  let failed = 0;
  const report = (ok, label, detail = '') => {
    if (!ok) failed += 1;
    console.log(`${ok ? 'ok  ' : 'FAIL'} ${label}${detail ? `: ${detail}` : ''}`);
  };
  const scratch = newRoom('eval-refs-');
  try {
    const build = markdocBuild(options.markdocPackage);
    for (const task of tasks.filter((t) => t.grammar === 'inside')) {
      const file = path.join(here, 'references', `${task.id}.mdoc`);
      const check = validate(build, file);
      const expected = usesExpectedConstruct(readFileSync(file, 'utf8'), task.expects);
      if (!check.pass || !expected) { report(false, `${task.id}.mdoc`, check.pass ? 'does not match expects' : check.stderr.trim()); continue; }
      const out = path.join(scratch, task.id);
      const create = sh(process.execPath, [build.cli, 'create', file, out, '--no-pdf']);
      if (create.status !== 0) { report(false, `${task.id}.mdoc`, `create failed: ${create.stderr.trim()}`); continue; }
      const grade = await gradeDocx(readFileSync(path.join(out, `${task.id}.docx`)), task.id);
      report(grade.correct, `${task.id}.mdoc`, grade.correct ? '' : grade.checks.filter((c) => !c.ok).map((c) => `${c.id} [${c.detail}]`).join('; '));
    }
    if (!options.venv) {
      console.log('skip python references: pass --venv <dir> (created with python-docx when missing)');
    } else {
      ensureVenv(options.venv, options.python);
      for (const task of tasks) {
        const file = path.join(here, 'references', 'python', `${task.id}.py`);
        const run = runPythonScript(options.venv, readFileSync(file, 'utf8'), scratch, task.id);
        if (!run.docx) { report(false, `python/${task.id}.py`, run.failure.text); continue; }
        const grade = await gradeDocx(readFileSync(run.docx), task.id);
        report(grade.correct, `python/${task.id}.py`, grade.correct ? '' : grade.checks.filter((c) => !c.ok).map((c) => `${c.id} [${c.detail}]`).join('; '));
      }
    }
    // Mutations: each must make its named check fail (fails: null means the document must still pass).
    for (const [i, m] of MUTATIONS.entries()) {
      if (!tasks.some((t) => t.id === m.task) || (m.kind === 'py' && !options.venv)) continue;
      const label = `mutation ${i + 1} ${m.kind === 'py' ? 'python/' : ''}${m.task}: ${m.edit[1].split('\n').pop().slice(0, 50)}`;
      const original = readFileSync(m.kind === 'py' ? path.join(here, 'references', 'python', `${m.task}.py`) : path.join(here, 'references', `${m.task}.mdoc`), 'utf8');
      if (!original.includes(m.edit[0])) { report(false, label, 'the edit no longer applies to the reference'); continue; }
      const text = original.replace(m.edit[0], m.edit[1]);
      let docx;
      if (m.kind === 'py') {
        docx = runPythonScript(options.venv, text, scratch, `mutation-${i + 1}`).docx;
      } else {
        const file = path.join(scratch, `mutation-${i + 1}`, `${m.task}.mdoc`);
        mkdirSync(path.dirname(file), { recursive: true });
        writeFileSync(file, text);
        const out = path.join(scratch, `mutation-${i + 1}`, 'out');
        if (sh(process.execPath, [build.cli, 'create', file, out, '--no-pdf']).status === 0) docx = path.join(out, `${m.task}.docx`);
      }
      if (!docx) { report(false, label, 'the mutated reference built no document'); continue; }
      const grade = await gradeDocx(readFileSync(docx), m.task);
      const failed = grade.checks.filter((c) => !c.ok).map((c) => c.id);
      const ok = m.fails === null ? grade.correct : failed.includes(m.fails);
      report(ok, label, ok ? `fails ${m.fails ?? 'nothing'}` : `expected ${m.fails ?? 'a pass'}, failed: ${failed.join('; ') || 'none'}`);
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
  if (failed) process.exitCode = 1;
}

function selfTest() {
  const grammar = {
    allTags: new Set(['paragraph-layout', 'center', 'u', 'signer']),
    attributes: new Map([['paragraph-layout', new Set(['align', 'indent-left', 'keep-with-next'])], ['center', new Set()], ['u', new Set()], ['signer', new Set(['name', 'date'])]]),
    frontmatterKeys: new Set(['title', 'header']),
  };
  assert.equal(extractSource('Here:\n```mdoc\n# A\n```\n'), '# A\n');
  assert.equal(extractSource('```\nx\n```\n\n```markdoc\nlonger\n```'), 'longer\n');
  assert.equal(extractSource('# Bare\n'), '# Bare\n');
  assert.equal(extractSource('  '), undefined);
  assert.deepEqual(parseValidateErrors('ERROR UNSUPPORTED_CREATION_TAG: Unsupported tag \'{% indent %}\'. (line 3)\nnoise'), [{ code: 'UNSUPPORTED_CREATION_TAG', message: 'Unsupported tag \'{% indent %}\'. (line 3)' }]);
  const c = (code, message) => classifyError({ code, message }, grammar);
  assert.deepEqual(c('UNSUPPORTED_CREATION_ATTRIBUTE', "Tag 'paragraph-layout' does not admit attribute 'keepNext'. (line 2)"), { klass: 'unknown attribute', guessed: 'keepNext', on: 'paragraph-layout' });
  assert.deepEqual(c('UNSUPPORTED_CREATION_TAG', "Unsupported tag '{% indent %}'. (line 2)"), { klass: 'unknown tag', guessed: 'indent' });
  assert.equal(c('UNSUPPORTED_CREATION_SYNTAX', "Tag '{% smallcap %}' cannot appear inside text. (line 4)").klass, 'unknown tag');
  assert.equal(c('UNSUPPORTED_CREATION_SYNTAX', "Tag '{% center %}' cannot appear inside text. (line 4)").klass, 'other');
  assert.deepEqual(c('INVALID_PARAGRAPH_LAYOUT', 'paragraph-layout indent-left must be "0.25", "0.5" or "2", got "720". (line 1)'), { klass: 'wrong value or unit', guessed: 'indent-left="720"' });
  assert.deepEqual(c('INVALID_CROSS_REFERENCE', '{% xref /%} show must be "number" or "text", got "title". (line 9)'), { klass: 'wrong value or unit', guessed: 'show="title"' });
  assert.equal(c('INVALID_PARAGRAPH_LAYOUT', '{% paragraph-layout %} needs text, such as x. (line 1)').klass, 'other');
  assert.deepEqual(c('UNSUPPORTED_CREATION_FRONTMATTER', "Unsupported frontmatter line 3: 'subject: NDA'. Allowed keys: title."), { klass: 'frontmatter', guessed: 'subject' });
  assert.deepEqual(c('INVALID_CREATION_MARKDOC', 'Markdoc error: Expected "(" or "=" but ":" found.. (line 2)'), { klass: 'Markdoc syntax', guessed: 'prefixed name (":" in a tag)' });
  assert.equal(c('FOOTNOTE_REFERENCE_WITHOUT_BODY', 'x').klass, 'other');
  const names = scanNames('---\ntitle: X\nw:author: Y\nsubject: Z\n---\n{% paragraph-layout keepNext=true w:jc="left" align="a=b" %}\nx\n{% /paragraph-layout %}\n{% indent left=1 %}y{% /indent %}\n{% u %}z{% /u %}\n', grammar);
  assert.deepEqual(names.map((n) => `${n.kind}:${n.name}:${n.ooxml ?? '-'}`), [
    'frontmatter:w:author:prefixed',
    'frontmatter:subject:-',
    'attribute:keepNext:camelCase',
    'attribute:w:jc:prefixed',
    'tag:indent:-',
  ]);
  // A quoted value may hold % or %}; frontmatter values are text, not tags.
  assert.deepEqual(scanNames('{% paragraph-layout align="100%" keepNext=true %}\nx\n{% /paragraph-layout %}\n', grammar).map((n) => n.name), ['keepNext']);
  assert.deepEqual(scanNames('{% signer name="A %} B" w:date="x" /%}\n', grammar).map((n) => n.name), ['w:date']);
  assert.deepEqual(scanNames('---\ntitle: "{% keepNext %}"\n---\nText\n', grammar), []);
  assert.equal(usesExpectedConstruct('1. a\n2. b\n   1. c\n', '^ {2,}(\\d+\\.|[-*+])\\s'), true);
  assert.equal(usesExpectedConstruct(' 1. flat\n', '^ {2,}(\\d+\\.|[-*+])\\s'), false);
  const summary = summarizeModel([
    { attempts: [{ pass: true, usesExpected: true, errors: [], names: [] }] },
    { attempts: [{ pass: false, errors: [{ code: 'A', klass: 'unknown tag', guessed: 'indent' }], names: [{ kind: 'tag', name: 'indent' }] }, { pass: true, usesExpected: false, errors: [], names: [] }] },
    { attempts: [{ pass: false, errors: [{ code: 'B', klass: 'Markdoc syntax' }], names: [{ kind: 'attribute', name: 'w:jc', on: 'center', ooxml: 'prefixed' }] }, { pass: false, errors: [{ code: 'B', klass: 'Markdoc syntax' }], names: [] }] },
  ]);
  assert.equal(summary.firstTry, '1/3 (33%)');
  assert.equal(summary.afterRetry, '2/3 (67%)');
  assert.equal(summary.onTask, '1/2 (50%)');
  assert.deepEqual(summary.firstTryClasses, [['Markdoc syntax', 1], ['unknown tag', 1]]);
  assert.equal(summary.prefixedCount, 1);
  assert.equal(summary.sourcesWithOoxml, 1);
  // A dist with #1640's specs admits keepNext as an alias: valid, but still an OOXML-style name written.
  const aliasGrammar = grammarFromDist({
    CREATION_BLOCK_TAGS: { 'paragraph-layout': new Set(['keep-with-next']) },
    CREATION_INLINE_TAGS: {},
    CREATION_FRONTMATTER_KEYS: new Set(),
    PARAGRAPH_LAYOUT_ATTRIBUTE_SPECS: [{ name: 'keep-with-next', values: 'true-only', aliases: ['keepNext'] }],
  });
  const aliasScan = scanNames('{% paragraph-layout keepNext=true %}\nx\n{% /paragraph-layout %}\n', aliasGrammar);
  assert.deepEqual(aliasScan, [{ kind: 'alias', name: 'keepNext', on: 'paragraph-layout', ooxml: 'camelCase' }]);
  const aliasSummary = summarizeModel([{ attempts: [{ pass: true, errors: [], names: aliasScan }] }]);
  assert.equal(aliasSummary.aliasCount, 1);
  assert.equal(aliasSummary.ooxmlCount, 1);
  assert.deepEqual(aliasSummary.unknownNames, []);
  const rollout = [
    JSON.stringify({ type: 'response_item', payload: { type: 'message', role: 'assistant' } }),
    JSON.stringify({ type: 'response_item', payload: { type: 'function_call', name: 'list_agents' } }),
    JSON.stringify({ type: 'response_item', payload: { type: 'function_call_output' } }),
    JSON.stringify({ type: 'response_item', payload: { type: 'custom_tool_call', name: 'exec' } }),
    JSON.stringify({ type: 'event_msg', payload: { type: 'item_completed' } }),
    'not json',
  ].join('\n');
  assert.deepEqual(rolloutToolCalls(rollout), { calls: ['function_call:list_agents', 'custom_tool_call:exec'], readable: false });
  const completeRollout = [JSON.stringify({ type: 'response_item', payload: { type: 'function_call', name: 'list_agents' } }), JSON.stringify({ type: 'event_msg', payload: { type: 'task_complete' } })].join('\n');
  assert.deepEqual(rolloutToolCalls(completeRollout), { calls: ['function_call:list_agents'], readable: true });
  assert.equal(rolloutToolCalls('').readable, false);
  assert.equal(rolloutToolCalls(`${completeRollout}\n{broken`).readable, false);
  const withExcluded = summarizeModel([
    { attempts: [{ pass: true, usesExpected: true, errors: [], names: [] }] },
    { invalid: 'model call failed', attempts: [{ pass: false, errors: [], names: [], callFailure: 'Not logged in' }] },
  ]);
  assert.equal(withExcluded.firstTry, '1/1 (100%)');
  assert.equal(withExcluded.excluded, 1);
  // Graded outcomes: a declined run is loud, a produced-but-wrong run is silent, and retries count once per run.
  assert.equal(DECLINED.test('UNSUPPORTED: no text boxes'), true);
  assert.equal(DECLINED.test('**UNSUPPORTED:** no charts'), true);
  assert.equal(DECLINED.test('```mdoc\nUNSUPPORTED: x\n```'), false);
  const graded = summarizeGraded([
    { outcome: 'correct', firstOutcome: 'correct', attempts: [{ produced: true, correct: true, checks: [], tokens: { input: 100, output: 10 }, seconds: 2, toolSeconds: 1 }] },
    { outcome: 'wrong', firstOutcome: 'error', task: 'o01-x', attempts: [{ produced: false, exception: 'AttributeError', tokens: { input: 100, output: 10 }, seconds: 2 }, { produced: true, correct: false, checks: [{ id: 'a box', ok: false }], tokens: { input: 200, output: 20 }, seconds: 3 }] },
    { outcome: 'declined', firstOutcome: 'declined', attempts: [{ declined: 'UNSUPPORTED: no', produced: false, tokens: { input: 100, output: 5 }, seconds: 1 }] },
    { outcome: 'excluded', invalid: 'model used a tool', attempts: [{ produced: false }] },
  ]);
  assert.equal(graded.n, 3);
  assert.equal(graded.excluded, 1);
  assert.equal(graded.correctFirst, '1/3 (33%)');
  assert.equal(graded.producedFinal, '2/3 (67%)');
  assert.equal(graded.loud, 1);
  assert.equal(graded.firstLoud, 2);
  assert.equal(graded.wrongCount, 1);
  assert.equal(graded.retried, 1);
  assert.equal(Math.round(graded.meanRunTokens), Math.round((110 + 330 + 105) / 3));
  assert.deepEqual(graded.failedChecks, [['o01 a box', 1]]);
  assert.deepEqual(graded.exceptions, [['AttributeError', 1]]);
  assert.deepEqual(Object.keys(ASSERTIONS).length >= 25, true);
  // Costs count scored task runs only, and a call with no reported usage is left out of the token means.
  const scored = { outcome: 'correct', firstOutcome: 'correct', attempts: [{ produced: true, correct: true, tokens: { input: 100, output: 20 }, seconds: 1, toolSeconds: 1, costUsd: 0 }] };
  const excludedRun = { invalid: 'model used a tool', outcome: 'excluded', attempts: [{ tokens: { input: 900, output: 180 }, seconds: 1, costUsd: 5, toolUse: true }] };
  const unmeteredRun = { outcome: 'correct', firstOutcome: 'correct', attempts: [{ produced: true, correct: true, seconds: 1, toolSeconds: 1 }] };
  const costs = summarizeGraded([scored, excludedRun, unmeteredRun]);
  assert.equal(costs.meanInput, 100);
  assert.equal(costs.meanRunTokens, 120);
  assert.equal(costs.meanToolSeconds, 1);
  assert.equal(costs.costUsd, 0);
  assert.equal(costs.unmeteredCalls, 1);
  // Nothing metered: the means are unknown, shown as not measured rather than 0.
  const blind = summarizeGraded([unmeteredRun]);
  assert.equal(blind.meanInput, null);
  assert.equal(blind.meanRunTokens, null);
  assert.equal(shown(blind.meanInput), 'not measured');
  assert.equal(shown(0), '0');
  // A validator that cannot run is not a document rejection.
  assert.equal(classifySchemaResult({ status: 1, stdout: '', stderr: 'check_emitted_document_schema: xmllint not found. Install libxml2.' }), null);
  assert.equal(classifySchemaResult({ status: 0, stdout: '', stderr: '' }).valid, true);
  const rejected = classifySchemaResult({ status: 1, stdout: '', stderr: "/t/instance-0.xml:2: element pPr: Schemas validity error : Element '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}pPr': This element is not expected.\n\nINVALID: a.docx\ncheck_emitted_document_schema: 1 of 1 document.xml instances failed schema validation" });
  assert.equal(rejected.valid, false);
  assert.equal(rejected.extensionOnly, false);
  assert.equal(schemaInfrastructureError({ valid: false, extensionOnly: false, error: 'check_emitted_document_schema: xmllint not found.' }), true);
  assert.equal(schemaInfrastructureError(rejected), false);
  console.log('self-test: ok');
}

/**
 * One summary from several runs, e.g. a python-docx run and a markdoc run of the same tasks and models
 * recorded separately. Each run's arms must not overlap, so no task run is counted twice.
 */
async function mergeRuns(options, allTasks) {
  if (!options.out || options.merge.length < 1) throw new Error('Usage: run.mjs <out-dir> --merge <results.json> [<results.json>...]');
  const runs = options.merge.map((file) => JSON.parse(readFileSync(file, 'utf8')));
  const arms = runs.flatMap((run) => run.meta.arms);
  if (new Set(arms).size !== arms.length) throw new Error(`The runs overlap in arms: ${arms.join(', ')}`);
  // Runs compared in one table must have run the same models the same number of times.
  const modelKey = (run) => JSON.stringify(Object.entries(run.meta.models).map(([key, m]) => [key, m.model, m.effort]).sort());
  if (new Set(runs.map(modelKey)).size > 1) throw new Error(`The runs used different models: ${runs.map(modelKey).join(' vs ')}`);
  if (new Set(runs.map((run) => run.meta.repeat)).size > 1) throw new Error(`The runs have different repetition counts: ${runs.map((run) => run.meta.repeat).join(', ')}`);
  // ...over the same tasks, with one record for every arm, model, task and repetition, so the
  // pooled rates compare like with like.
  const taskKey = (run) => [...new Set(run.records.map((r) => r.task))].sort().join(',');
  if (new Set(runs.map(taskKey)).size > 1) throw new Error(`The runs cover different tasks: ${runs.map(taskKey).join(' vs ')}`);
  for (const [i, run] of runs.entries()) {
    const tasks = taskKey(run).split(',');
    const keys = run.records.map((r) => `${r.arm}/${r.model}/${r.task}/${r.rep}`);
    const expected = run.meta.arms.flatMap((arm) => Object.keys(run.meta.models).flatMap((model) => tasks.flatMap((task) => Array.from({ length: run.meta.repeat }, (_, k) => `${arm}/${model}/${task}/${k + 1}`))));
    const missing = expected.filter((key) => !keys.includes(key));
    if (new Set(keys).size !== keys.length || keys.length !== expected.length || missing.length > 0) throw new Error(`${options.merge[i]} does not hold one record for each arm, model, task and repetition (${keys.length} records, ${new Set(keys).size} distinct, ${expected.length} expected${missing.length ? `; missing ${missing.slice(0, 3).join(', ')}` : ''})`);
  }
  const outDir = path.resolve(options.out);
  const markdoc = runs.find((run) => run.meta.arms.includes('markdoc'))?.meta ?? {};
  const python = runs.find((run) => run.meta.arms.includes('python-docx'))?.meta ?? {};
  const meta = {
    ...python,
    ...markdoc,
    variant: options.variant,
    arms: Object.keys(ARMS).filter((arm) => arms.includes(arm)),
    repeat: Math.max(...runs.map((run) => run.meta.repeat)),
    models: Object.assign({}, ...runs.map((run) => run.meta.models)),
    startedAt: runs.map((run) => run.meta.startedAt).sort()[0],
    finishedAt: runs.map((run) => run.meta.finishedAt).sort().pop(),
    python: python.python,
    codexPreflight: markdoc.codexPreflight ?? python.codexPreflight,
    // The grader that re-graded the documents is this checkout's, not the one each run started with.
    harness: gitState(ownPackageDir),
    // A merged input keeps the provenance of the runs it was merged from.
    merged: runs.flatMap((run, i) => run.meta.merged ?? [{ file: options.merge[i], arms: run.meta.arms, startedAt: run.meta.startedAt, harness: run.meta.harness }]),
  };
  // Re-grade every saved document with the current grader, and run the schema check where a run
  // predates it. A produced document that cannot be found stops the merge instead of scoring as clean.
  for (const [i, run] of runs.entries()) {
    const dir = path.dirname(options.merge[i]);
    for (const r of run.records) {
      for (const [k, a] of r.attempts.entries()) {
        const base = path.join(dir, `rep-${r.rep}`, r.arm, r.model, r.task);
        // Runs recorded before promptChars existed: read the saved prompt.
        const promptFile = path.join(base, `attempt-${k + 1}.prompt.txt`);
        if (a.promptChars === undefined && existsSync(promptFile)) a.promptChars = readFileSync(promptFile, 'utf8').length;
        if (!a.produced) continue;
        const docx = [a.docx && path.join(dir, a.docx), path.join(base, `attempt-${k + 1}.docx`), path.join(base, `attempt-${k + 1}-out`, `attempt-${k + 1}.docx`)].filter(Boolean).find(existsSync);
        if (!docx) throw new Error(`No saved document for ${r.arm} ${r.model} ${r.task} rep ${r.rep} attempt ${k + 1} under ${dir}`);
        const grade = await gradeDocx(readFileSync(docx), r.task);
        // Stored relative to the merged results.json, so that file can itself be merged again.
        Object.assign(a, { docx: path.relative(outDir, docx), readable: grade.readable, correct: grade.correct, checks: grade.checks, gradeError: grade.error });
        if (!a.schema || schemaInfrastructureError(a.schema)) a.schema = schemaCheck(docx);
      }
      if (!r.invalid) Object.assign(r, outcomes(r.attempts));
    }
  }
  const records = runs.flatMap((run) => run.records);
  const ids = new Set(records.map((r) => r.task));
  mkdirSync(outDir, { recursive: true });
  writeFileSync(path.join(outDir, 'results.json'), JSON.stringify({ meta, records }, null, 2));
  const summary = renderSummary(meta, records, allTasks.filter((task) => ids.has(task.id)));
  writeFileSync(path.join(outDir, 'summary.md'), summary);
  console.log(summary);
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.selfTest) return selfTest();
  const { tasks: allTasks } = JSON.parse(readFileSync(path.join(here, 'tasks.json'), 'utf8'));
  const tasks = options.tasks ? allTasks.filter((task) => options.tasks.some((id) => task.id === id || task.id.startsWith(`${id}-`))) : allTasks;
  if (tasks.length === 0) throw new Error('No task matches --tasks');
  for (const task of tasks) if (!ASSERTIONS[task.id]) throw new Error(`No assertions for ${task.id} in grading.mjs`);
  if (options.checkReferences) return checkReferences(options, tasks);
  if (options.merge) return mergeRuns(options, allTasks);

  if (!options.out) throw new Error('Give an out-dir outside the repo, or --self-test / --check-references');
  const outDir = path.resolve(options.out);
  if (outDir === repo || outDir.startsWith(repo + path.sep)) throw new Error(`Out-dir ${outDir} is inside the repo; generated sources stay outside it.`);
  mkdirSync(outDir, { recursive: true });

  const ctx = { outDir, models: Object.fromEntries(options.models.map((key) => [key, registryModel(MODEL_DRIVERS[key].role)])) };
  const meta = {
    variant: options.variant,
    repeat: options.repeat,
    arms: options.arms,
    startedAt: new Date().toISOString(),
    harness: gitState(ownPackageDir),
    models: ctx.models,
  };
  if (options.arms.includes('markdoc')) {
    ctx.build = markdocBuild(options.markdocPackage);
    ctx.grammar = grammarFromDist(await import(ctx.build.validateModule));
    ctx.help = { create: helpText(ctx.build, 'create'), validate: helpText(ctx.build, 'validate') };
    const context = contextPrompt(ctx.help);
    Object.assign(meta, {
      git: gitState(options.markdocPackage),
      markdocDist: options.markdocPackage.startsWith(repo + path.sep) ? path.relative(repo, ctx.build.cli) : ctx.build.cli,
      contextChars: context.length,
      contextSha256: createHash('sha256').update(context).digest('hex'),
    });
    writeFileSync(path.join(outDir, 'context.txt'), context);
  }
  if (options.arms.includes('python-docx')) {
    ctx.venv = options.venv ?? path.join(outDir, 'python-docx-venv');
    ctx.python = ensureVenv(ctx.venv, options.python);
    meta.python = ctx.python;
  }
  console.log(`creation-authoring eval: ${tasks.length} tasks x ${options.arms.join(', ')} x ${options.models.join(', ')} -> ${outDir}`);

  const records = [];
  try {
    if (ctx.models.codex) meta.codexPreflight = codexPreflight(ctx.models.codex);
    if (ctx.help) {
      meta.contextTokens = {};
      for (const key of options.models) meta.contextTokens[key] = measureContextTokens(ctx, key, path.join(outDir, 'context-tokens'));
    }
    for (let rep = 1; rep <= options.repeat; rep += 1) {
      for (const task of tasks) {
        for (const arm of options.arms) {
          for (const key of options.models) {
            records.push(await runTask(ctx, arm, key, task, rep));
            writeFileSync(path.join(outDir, 'results.json'), JSON.stringify({ meta, records }, null, 2));
          }
        }
      }
    }
  } finally {
    if (codexHome) rmSync(codexHome, { recursive: true, force: true });
  }
  meta.finishedAt = new Date().toISOString();
  writeFileSync(path.join(outDir, 'results.json'), JSON.stringify({ meta, records }, null, 2));
  const summary = renderSummary(meta, records, tasks);
  writeFileSync(path.join(outDir, 'summary.md'), summary);
  console.log(`\n${summary}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : error);
  process.exitCode = 1;
});

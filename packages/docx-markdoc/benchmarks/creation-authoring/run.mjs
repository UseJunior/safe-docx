#!/usr/bin/env node
/**
 * Clean-room creation-authoring eval (#1641): how often does a model, given
 * only the docx-markdoc CLI's own help text, write a creation source that
 * passes `validate --create` on the first try, and after one retry?
 *
 *   npm run build -w @usejunior/docx-markdoc
 *   node packages/docx-markdoc/benchmarks/creation-authoring/run.mjs <out-dir> \
 *     [--models claude,codex] [--tasks t01,t07] [--repeat 3] [--variant baseline]
 *   node packages/docx-markdoc/benchmarks/creation-authoring/run.mjs --self-test
 *
 * Developer-run only: it calls models through the `claude` and `codex` CLIs
 * and never runs in CI. Model IDs come from the model-selection registry
 * (roles `claude-default` and `codex-default`). Each call runs in a new empty
 * temporary directory with no tools; see README.md for what "clean room"
 * covers. The out-dir receives every source, reply and diagnostic, plus
 * results.json and summary.md; keep it outside the repo.
 */
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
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

const here = path.dirname(fileURLToPath(import.meta.url));
const packageDir = path.resolve(here, '../..');
const repo = path.resolve(packageDir, '../..');
const cli = path.join(packageDir, 'dist/cli.js');
const validateModule = path.join(packageDir, 'dist/create/validate.js');
const MODELS_SCRIPT = process.env.MODEL_SELECTION_SCRIPT ?? path.join(os.homedir(), '.claude/skills/model-selection/scripts/models.py');
const CALL_TIMEOUT_MS = 15 * 60 * 1000;

const SYSTEM_PROMPT = 'You write source files for the docx-markdoc command-line tool. The help text in the message is your only documentation. Reply with the complete source file in one fenced code block and nothing else. Do not use tools.';

/** The models under test: registry role, how to drive it, and a short label for tables. */
const MODEL_DRIVERS = {
  claude: { role: 'claude-default', run: runClaude },
  codex: { role: 'codex-default', run: runCodex },
};

function parseArgs(argv) {
  const options = { models: Object.keys(MODEL_DRIVERS), tasks: undefined, repeat: 1, variant: 'baseline', out: undefined, selfTest: false, checkReferences: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--models') options.models = argv[++i].split(',').map((s) => s.trim()).filter(Boolean);
    else if (arg === '--tasks') options.tasks = argv[++i].split(',').map((s) => s.trim()).filter(Boolean);
    else if (arg === '--variant') options.variant = argv[++i];
    else if (arg === '--repeat') options.repeat = Number(argv[++i]);
    else if (arg === '--self-test') options.selfTest = true;
    else if (arg === '--check-references') options.checkReferences = true;
    else if (arg.startsWith('--')) throw new Error(`Unknown option ${arg}`);
    else options.out = arg;
  }
  if (!Number.isInteger(options.repeat) || options.repeat < 1) throw new Error('--repeat takes a whole number of at least 1');
  for (const model of options.models) if (!MODEL_DRIVERS[model]) throw new Error(`Unknown model ${model}; use ${Object.keys(MODEL_DRIVERS).join(', ')}`);
  return options;
}

function sh(command, args, options = {}) {
  const result = spawnSync(command, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...options });
  if (result.error) throw result.error;
  return result;
}

function helpText(subcommand) {
  const result = sh(process.execPath, [cli, subcommand, '--help']);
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

function firstPrompt(help, task) {
  return [
    contextPrompt(help),
    '',
    'Write a creation source (.mdoc) for `docx-markdoc create` that does the following. It will be checked with `docx-markdoc validate --create`.',
    '',
    `Task: ${task.prompt}`,
    '',
    'Reply with the complete .mdoc source in a single fenced code block, and nothing else.',
  ].join('\n');
}

function retryPrompt(help, task, previous, errorText) {
  return [
    contextPrompt(help),
    '',
    'Write a creation source (.mdoc) for `docx-markdoc create` that does the following. It will be checked with `docx-markdoc validate --create`.',
    '',
    `Task: ${task.prompt}`,
    '',
    previous === undefined ? 'Your previous reply held no source.' : ['Your previous source was:', '', '````mdoc', previous.trimEnd(), '````'].join('\n'),
    '',
    '`docx-markdoc validate --create` rejected it with:',
    '',
    '```',
    errorText.trimEnd(),
    '```',
    '',
    'Write a corrected, complete source. Reply with the complete .mdoc source in a single fenced code block, and nothing else.',
  ].join('\n');
}

/**
 * A new empty directory outside the repo for one model call. Both CLIs show the model its working
 * directory, so the name says nothing about the tool under test.
 */
function newRoom() {
  const room = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'eval-room-')));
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
 * (--safe-mode), our own system prompt, and the prompt on stdin.
 */
function runClaude(model, prompt) {
  const room = newRoom();
  const started = Date.now();
  const result = sh('claude', [
    '-p', ...model.argv,
    '--safe-mode',
    '--tools', '',
    '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}',
    '--setting-sources', '',
    '--disable-slash-commands',
    '--system-prompt', SYSTEM_PROMPT,
    '--output-format', 'json',
  ], { cwd: room, input: prompt, timeout: CALL_TIMEOUT_MS });
  const seconds = (Date.now() - started) / 1000;
  const left = closeRoom(room);
  let parsed;
  try {
    parsed = JSON.parse(result.stdout);
  } catch {
    return { ok: false, reply: '', transcript: `${result.stdout}\n${result.stderr}`, seconds, failure: `claude exited ${result.status}: ${result.stderr.slice(0, 400)}` };
  }
  return {
    ok: !parsed.is_error,
    reply: String(parsed.result ?? ''),
    transcript: result.stdout,
    seconds,
    costUsd: parsed.total_cost_usd,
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
 * check it: no text about docx-markdoc or safe-docx, and the tool names it offers, for the summary.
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
  const leaks = ['markdoc', 'safe-docx', 'mdoc', 'agents.md instructions'].filter((needle) => text.includes(needle));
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
 * an argument and stdin is /dev/null, so codex never waits on it.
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
  const items = result.stdout.split('\n').flatMap((line) => {
    try {
      const event = JSON.parse(line);
      return event.type === 'item.completed' && event.item ? [event.item.type] : [];
    } catch {
      return [];
    }
  });
  // Messages, reasoning and transport errors are not tool calls; anything else (a command, a patch, an MCP or
  // code-mode call, a web search) is.
  const toolItems = [...items.filter((type) => !['agent_message', 'reasoning', 'error'].includes(type)), ...rolloutCalls];
  return {
    ok: result.status === 0 && reply.trim() !== '',
    reply,
    transcript: `${result.stdout}\n--- stderr ---\n${result.stderr}`,
    seconds,
    // Without a readable rollout the tool record is incomplete, so the call cannot be shown tool-free.
    toolUse: toolItems.length > 0 || left.length > 0 || (result.status === 0 && !readable),
    toolItems: result.status === 0 && !readable ? [...toolItems, rollouts.length === 0 ? 'no session rollout' : 'unreadable session rollout'] : toolItems,
    failure: result.status === 0 ? undefined : `codex exited ${result.status}: ${result.stderr.slice(-400)}`,
  };
}

function validate(file) {
  const result = sh(process.execPath, [cli, 'validate', '--create', file]);
  return { pass: result.status === 0, stderr: result.stderr, status: result.status };
}

function gitState() {
  const head = sh('git', ['rev-parse', 'HEAD'], { cwd: repo }).stdout.trim();
  const dirty = sh('git', ['status', '--porcelain', '--', 'packages/docx-markdoc/src', 'packages/docx-core/src'], { cwd: repo }).stdout.trim() !== '';
  // The last commit that changed the code the dist is built from: HEAD can be a later commit that only touches benchmarks/.
  const source = sh('git', ['log', '-1', '--format=%H', '--', 'packages/docx-markdoc/src', 'packages/docx-core/src'], { cwd: repo }).stdout.trim();
  return { head, source, dirty };
}

function attemptRecord(source, check, grammar, task, call) {
  const errors = source === undefined
    ? [{ code: 'NO_SOURCE', message: 'The reply held no source.', klass: 'other' }]
    : parseValidateErrors(check.stderr).map((error) => ({ ...error, ...classifyError(error, grammar) }));
  if (source !== undefined && !check.pass && errors.length === 0) errors.push({ code: 'UNKNOWN', message: check.stderr.trim().slice(0, 300), klass: 'other' });
  return {
    pass: source !== undefined && check.pass,
    errors: source !== undefined && check.pass ? [] : errors,
    names: source === undefined ? [] : scanNames(source, grammar),
    usesExpected: usesExpectedConstruct(source, task.expects),
    lines: source === undefined ? 0 : source.trimEnd().split('\n').length,
    seconds: call.seconds,
    costUsd: call.costUsd,
    toolUse: Boolean(call.toolUse),
    callFailure: call.failure,
  };
}

function runTask(modelKey, model, task, help, grammar, outDir, rep) {
  const dir = path.join(outDir, `rep-${rep}`, modelKey, task.id);
  mkdirSync(dir, { recursive: true });
  const attempts = [];
  let previous;
  let errorText;
  for (const attempt of [1, 2]) {
    const prompt = attempt === 1 ? firstPrompt(help, task) : retryPrompt(help, task, previous, errorText);
    writeFileSync(path.join(dir, `attempt-${attempt}.prompt.txt`), prompt);
    const call = MODEL_DRIVERS[modelKey].run(model, prompt, path.join(dir, `attempt-${attempt}.reply.txt`));
    writeFileSync(path.join(dir, `attempt-${attempt}.reply.txt`), call.reply);
    writeFileSync(path.join(dir, `attempt-${attempt}.transcript.txt`), call.transcript ?? '');
    // A failed call (an auth or transport error) or a call that used a tool says nothing about authoring:
    // its reply is never validated, and the whole task run is left out of the rates.
    if (!call.ok || call.toolUse) {
      const invalid = !call.ok ? 'model call failed' : 'model used a tool';
      attempts.push({ pass: false, errors: [], names: [], seconds: call.seconds, costUsd: call.costUsd, toolUse: Boolean(call.toolUse), toolItems: call.toolItems, callFailure: call.failure ?? invalid });
      console.log(`  rep ${rep} ${modelKey} ${task.id} attempt ${attempt}: EXCLUDED, ${invalid}${call.failure ? `: ${call.failure.slice(0, 200)}` : ''}`);
      return { rep, model: modelKey, task: task.id, area: task.area, attempts, invalid };
    }
    const source = extractSource(call.reply);
    let check = { pass: false, stderr: '', status: undefined };
    if (source !== undefined) {
      const file = path.join(dir, `attempt-${attempt}.mdoc`);
      writeFileSync(file, source);
      check = validate(file);
      writeFileSync(path.join(dir, `attempt-${attempt}.validate.txt`), check.stderr);
    }
    const record = attemptRecord(source, check, grammar, task, call);
    attempts.push(record);
    const status = record.pass ? 'pass' : `fail ${record.errors.map((e) => e.code).join(',')}`;
    console.log(`  rep ${rep} ${modelKey} ${task.id} attempt ${attempt}: ${status} (${Math.round(call.seconds)}s${record.toolUse ? ', TOOL USE' : ''})`);
    if (record.pass) break;
    previous = source;
    errorText = source === undefined ? (call.failure ?? 'No source.') : (check.stderr.trim() || `exit ${check.status}`);
  }
  return { rep, model: modelKey, task: task.id, area: task.area, attempts };
}

function table(rows) {
  const [head, ...body] = rows;
  return [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...body.map((row) => `| ${row.join(' | ')} |`)].join('\n');
}

function renderSummary(meta, records, tasks) {
  const lines = [];
  lines.push(`# Creation-authoring eval: ${meta.variant}`, '');
  lines.push(`- Run: ${meta.startedAt} to ${meta.finishedAt}`);
  lines.push(`- Measured commit: \`${meta.git.head}\`${meta.git.source && meta.git.source !== meta.git.head ? ` (docx-markdoc and docx-core src last changed in \`${meta.git.source}\`)` : ''}${meta.git.dirty ? ' (docx-markdoc or docx-core src had uncommitted changes)' : ''}; dist at \`${path.relative(repo, cli)}\``);
  lines.push(`- Context: \`create --help\` + \`validate --help\` (${meta.contextChars} characters, sha256 \`${meta.contextSha256.slice(0, 16)}\`)`);
  lines.push(`- Tasks: ${tasks.length}, each run ${meta.repeat} time${meta.repeat === 1 ? '' : 's'} per model (rates count task runs); one retry after a failure`);
  if (meta.codexPreflight) lines.push(`- Codex preflight: rendered context free of docx-markdoc and safe-docx text; tools offered: ${meta.codexPreflight.tools.map((t) => `\`${t}\``).join(', ')}`);
  for (const [key, model] of Object.entries(meta.models)) lines.push(`- ${key}: role \`${model.role}\`, ${model.harness} \`${model.model || '(default)'}\`${model.effort ? `, effort ${model.effort}` : ''}`);
  lines.push('');
  const summaries = Object.fromEntries(Object.keys(meta.models).map((key) => [key, summarizeModel(records.filter((r) => r.model === key))]));
  lines.push('## Pass rates', '');
  lines.push(table([
    ['Model', 'First-try pass', 'After one retry', 'Passing source matches the task pattern', 'Top first-try failure classes', 'OOXML-style names, accepted aliases included (w:-prefixed)', 'Excluded runs (failed call or tool use)'],
    ...Object.entries(summaries).map(([key, s]) => [
      `${key} (\`${meta.models[key].model || meta.models[key].harness}\`)`,
      s.firstTry,
      s.afterRetry,
      s.onTask,
      topList(s.firstTryClasses),
      `${s.ooxmlCount} in ${s.sourcesWithOoxml}/${s.sources} sources (${s.prefixedCount})`,
      s.excluded === 0 ? '0' : `${s.excluded}: ${topList(s.excludedReasons)}`,
    ]),
  ]));
  lines.push('');
  if (meta.repeat > 1) {
    lines.push('### By repetition (first try / after retry)', '');
    const reps = Array.from({ length: meta.repeat }, (_, i) => i + 1);
    lines.push(table([
      ['Model', ...reps.map((rep) => `Rep ${rep}`)],
      ...Object.keys(summaries).map((key) => [key, ...reps.map((rep) => {
        const s = summarizeModel(records.filter((r) => r.model === key && r.rep === rep));
        return `${s.firstPass}/${s.tasks} / ${s.anyPass}/${s.tasks}`;
      })]),
    ]));
    lines.push('');
  }
  lines.push('## Failure classes, all attempts', '');
  lines.push(table([
    ['Class', ...Object.keys(summaries)],
    ...FAILURE_CLASSES.map((klass) => [klass, ...Object.values(summaries).map((s) => String(s.allClasses.find(([k]) => k === klass)?.[1] ?? 0))]),
  ]));
  lines.push('');
  for (const [key, s] of Object.entries(summaries)) {
    lines.push(`### ${key}`, '');
    lines.push(`- Error codes: ${topList(s.codes, 20)}`);
    lines.push(`- Guessed names and values (from the first error of each failed attempt): ${topList(s.guessed, 30)}`);
    lines.push(`- Names the grammar does not admit, anywhere in the sources: ${topList(s.unknownNames, 30)}`);
    lines.push(`- OOXML-style names (rejected or accepted as aliases): ${topList(s.ooxmlNames, 30)}`);
    lines.push(`- Admitted aliases written: ${topList(s.aliases, 30)}`);
    lines.push(`- Latency: ${s.calls} calls, ${s.totalSeconds} s total, ${s.meanSeconds} s mean${s.costUsd ? `; reported cost $${s.costUsd.toFixed(2)}` : ''}`);
    lines.push('');
  }
  lines.push('## Per task', '');
  const cell = (record) => {
    if (!record) return 'not run';
    if (record.invalid) return `excluded (${record.invalid})`;
    const [first, second] = record.attempts;
    if (first.pass) return 'pass';
    const firstCodes = first.errors.map((e) => e.code).join(', ');
    if (!second) return `fail (${firstCodes})`;
    return second.pass ? `retry pass (${firstCodes})` : `fail (${firstCodes}; then ${second.errors.map((e) => e.code).join(', ')})`;
  };
  lines.push(table([
    ['Task', 'Area', ...Object.keys(summaries)],
    ...tasks.map((task) => [task.id, task.area, ...Object.keys(summaries).map((key) => {
      const runs = records.filter((r) => r.model === key && r.task === task.id).sort((a, b) => a.rep - b.rep);
      return runs.length === 0 ? 'not run' : runs.map(cell).join('; ');
    })]),
  ]));
  lines.push('');
  return lines.join('\n');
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
  console.log('self-test: ok');
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.selfTest) return selfTest();
  if (!existsSync(cli) || !existsSync(validateModule)) throw new Error(`Build first: npm run build -w @usejunior/docx-markdoc (missing ${cli})`);
  const grammar = grammarFromDist(await import(validateModule));
  const { tasks: allTasks } = JSON.parse(readFileSync(path.join(here, 'tasks.json'), 'utf8'));
  const tasks = options.tasks ? allTasks.filter((task) => options.tasks.some((id) => task.id === id || task.id.startsWith(`${id}-`))) : allTasks;
  if (tasks.length === 0) throw new Error('No task matches --tasks');

  if (options.checkReferences) {
    let failed = 0;
    for (const task of tasks) {
      const file = path.join(here, 'references', `${task.id}.mdoc`);
      const check = validate(file);
      const expected = usesExpectedConstruct(readFileSync(file, 'utf8'), task.expects);
      if (!check.pass || !expected) failed += 1;
      console.log(`${check.pass && expected ? 'ok  ' : 'FAIL'} ${task.id}${check.pass ? '' : `: ${check.stderr.trim()}`}${expected ? '' : ' (does not match expects)'}`);
    }
    if (failed) process.exitCode = 1;
    return;
  }

  if (!options.out) throw new Error('Give an out-dir outside the repo, or --self-test / --check-references');
  const outDir = path.resolve(options.out);
  if (outDir === repo || outDir.startsWith(repo + path.sep)) throw new Error(`Out-dir ${outDir} is inside the repo; generated sources stay outside it.`);
  mkdirSync(outDir, { recursive: true });

  const help = { create: helpText('create'), validate: helpText('validate') };
  const context = contextPrompt(help);
  const models = Object.fromEntries(options.models.map((key) => [key, registryModel(MODEL_DRIVERS[key].role)]));
  const meta = {
    variant: options.variant,
    repeat: options.repeat,
    startedAt: new Date().toISOString(),
    git: gitState(),
    contextChars: context.length,
    contextSha256: createHash('sha256').update(context).digest('hex'),
    models,
  };
  writeFileSync(path.join(outDir, 'context.txt'), context);
  console.log(`creation-authoring eval: ${tasks.length} tasks x ${options.models.join(', ')} -> ${outDir}`);

  const records = [];
  try {
    if (models.codex) meta.codexPreflight = codexPreflight(models.codex);
    for (let rep = 1; rep <= options.repeat; rep += 1) {
      for (const task of tasks) {
        for (const key of options.models) {
          records.push(runTask(key, models[key], task, help, grammar, outDir, rep));
          writeFileSync(path.join(outDir, 'results.json'), JSON.stringify({ meta, records }, null, 2));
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
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});

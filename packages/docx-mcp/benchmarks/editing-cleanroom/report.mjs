/**
 * Summary tables for the clean-room editing eval (#1649): per arm and model,
 * per category, failure classes, the assertions that failed, and per task.
 */

export const FAILURE_CLASSES = ['tool-usage mistake', 'tool limitation or refusal', 'silent wrong output', 'harness error'];
const ASSERTIONS = ['output_opens', 'target_changed', 'tracked', 'outside_unchanged', 'formatting_preserved', 'prior_revisions_kept', 'schema_valid'];

const pct = (n, d) => (d === 0 ? '-' : `${n}/${d} (${Math.round((100 * n) / d)}%)`);
const median = (xs) => {
  if (xs.length === 0) return 0;
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

function effectiveClass(record) {
  return record.adjudication?.failureClass ?? record.failureClass ?? null;
}

/** Aggregate records per `${arm}|${model}`. */
export function summarize(records) {
  const out = new Map();
  for (const r of records) {
    const key = `${r.arm}|${r.model}`;
    if (!out.has(key)) out.set(key, { arm: r.arm, model: r.model, n: 0, achieved: 0, refused: 0, refusedExpected: 0, silent: 0, classes: new Map(), assertions: new Map(), byCategory: new Map(), calls: [], seconds: [], input: 0, cachedInput: 0, output: 0, cost: 0, toolErrors: 0 });
    const s = out.get(key);
    s.n += 1;
    if (r.outcome === 'achieved') s.achieved += 1;
    if (r.outcome === 'refused') {
      s.refused += 1;
      if (r.expectRefusal) s.refusedExpected += 1;
    }
    const klass = effectiveClass(r);
    if (klass) s.classes.set(klass, (s.classes.get(klass) ?? 0) + 1);
    if (klass === 'silent wrong output') s.silent += 1;
    for (const a of r.assertions ?? []) if (!a.pass) s.assertions.set(a.name, (s.assertions.get(a.name) ?? 0) + 1);
    if (!s.byCategory.has(r.category)) s.byCategory.set(r.category, { n: 0, achieved: 0, refused: 0, silent: 0 });
    const c = s.byCategory.get(r.category);
    c.n += 1;
    if (r.outcome === 'achieved') c.achieved += 1;
    if (r.outcome === 'refused') c.refused += 1;
    if (klass === 'silent wrong output') c.silent += 1;
    s.calls.push(r.tools?.calls ?? 0);
    s.seconds.push(r.seconds ?? 0);
    s.input += r.tokens?.input ?? 0;
    s.cachedInput += r.tokens?.cachedInput ?? 0;
    s.output += r.tokens?.output ?? 0;
    s.cost += r.costUsd ?? 0;
    s.toolErrors += r.tools?.errors ?? 0;
  }
  return out;
}

function table(rows) {
  const [head, ...body] = rows;
  return [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...body.map((row) => `| ${row.join(' | ')} |`)].join('\n');
}

const label = (s) => `${s.arm} / ${s.model}`;

function cell(record) {
  if (!record) return 'not run';
  if (record.outcome === 'achieved') return 'pass';
  if (record.outcome === 'refused') return 'refused';
  if (record.outcome === 'no_output') return 'no output';
  if (record.outcome === 'harness_error') return 'harness error';
  const failed = (record.assertions ?? []).filter((a) => !a.pass).map((a) => a.name.replace(/_.*/, ''));
  return `FAIL (${failed.join(', ')})`;
}

export function renderSummary(meta, records, tasks) {
  const stats = [...summarize(records).values()].sort((a, b) => label(a).localeCompare(label(b)));
  const categories = [...new Set(tasks.map((t) => t.category))];
  const lines = [];
  lines.push('# Clean-room editing eval: safe-docx MCP vs python-docx', '');
  lines.push(`- Run: ${meta.startedAt}${meta.finishedAt ? ` to ${meta.finishedAt}` : ''}`);
  lines.push(`- Measured commit: \`${meta.git?.head}\`${meta.git?.dirty ? ' (docx-mcp or docx-core src had uncommitted changes)' : ''}`);
  lines.push(`- Budget per run: ${meta.budget} tool calls, ${meta.timeoutMin} minutes, one attempt`);
  for (const [key, model] of Object.entries(meta.models ?? {})) lines.push(`- ${key}: role \`${model.role}\`, ${model.harness} \`${model.model}\`${model.effort ? `, effort ${model.effort}` : ''}`);
  if (meta.claudeVersion || meta.codexVersion) lines.push(`- CLIs: ${[meta.claudeVersion, meta.codexVersion].filter(Boolean).join('; ')}`);
  lines.push(`- Tasks: ${tasks.length} defined; records: ${records.length}`);
  lines.push('');

  lines.push('## Overall', '');
  lines.push(table([
    ['Arm / model', 'Runs', 'Achieved', 'Clean refusals (of them expected)', 'Silent wrong output', 'Median tool calls', 'Tool-call errors', 'Median wall time (s)', 'Tokens in (cached) / out', 'Reported cost'],
    ...stats.map((s) => [
      label(s), String(s.n), pct(s.achieved, s.n), `${s.refused} (${s.refusedExpected})`, String(s.silent), String(median(s.calls)), String(s.toolErrors), String(Math.round(median(s.seconds))),
      `${(s.input / 1e6).toFixed(2)}M (${(s.cachedInput / 1e6).toFixed(2)}M) / ${(s.output / 1e3).toFixed(0)}k`, s.cost ? `$${s.cost.toFixed(2)}` : '-',
    ]),
  ]));
  lines.push('');

  lines.push('## Achieved by category', '');
  lines.push(table([
    ['Category', ...stats.map(label)],
    ...categories.map((cat) => [cat, ...stats.map((s) => {
      const c = s.byCategory.get(cat);
      if (!c) return 'not run';
      return `${pct(c.achieved, c.n)}${c.refused ? `, ${c.refused} refused` : ''}${c.silent ? `, ${c.silent} silent` : ''}`;
    })]),
  ]));
  lines.push('');

  lines.push('## Failure classes', '');
  lines.push(table([
    ['Class', ...stats.map(label)],
    ...FAILURE_CLASSES.map((klass) => [klass, ...stats.map((s) => String(s.classes.get(klass) ?? 0))]),
  ]));
  lines.push('');

  lines.push('## Failed assertions (runs failing each)', '');
  lines.push(table([
    ['Assertion', ...stats.map(label)],
    ...ASSERTIONS.map((a) => [a, ...stats.map((s) => String(s.assertions.get(a) ?? 0))]),
  ]));
  lines.push('');

  lines.push('## Per task', '');
  const combos = stats.map((s) => [s.arm, s.model]);
  lines.push(table([
    ['Task', 'Category', ...stats.map(label)],
    ...tasks.map((t) => [`${t.id}${t.expectRefusal ? ' (unsupported)' : ''}`, t.category, ...combos.map(([arm, model]) => cell(records.find((r) => r.task === t.id && r.arm === arm && r.model === model)))]),
  ]));
  lines.push('');
  return lines.join('\n');
}

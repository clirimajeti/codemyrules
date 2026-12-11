import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { CONFIG_DIR, isMain, matchesPattern, readLoopConfig, splitOptions } from './core/lib.mjs';

export const AGENT_DOC_PATTERNS = ['**/CLAUDE.md', '**/AGENTS.md', '**/GEMINI.md', '.github/copilot-instructions.md', '.github/instructions/*.md', '.cursor/rules/**', '.cursorrules', '.windsurfrules'];

// Loaded into every session by the agent itself; files they import with `@path` are loaded too.
export const ALWAYS_LOADED = ['CLAUDE.md', 'AGENTS.md', 'GEMINI.md', '.github/copilot-instructions.md', '.cursorrules', '.windsurfrules'];

function imports(cwd, tracked) {
  const found = new Set();
  for (const root of ['CLAUDE.md', 'AGENTS.md', 'GEMINI.md']) {
    if (!tracked.has(root)) continue;
    let text = '';
    try { text = fs.readFileSync(path.join(cwd, root), 'utf8'); } catch { continue; }
    for (const m of text.matchAll(/(?:^|\s)@((?:\.\/)?[\w./-]+\.\w+)/g)) {
      const p = path.posix.normalize(m[1]);
      if (tracked.has(p)) found.add(p);
    }
  }
  return found;
}

// Markdown files an agent doc links to, like [backend](docs/backend.md): read only when the agent follows the link.
// Links in those files are followed too, so an index.md that links one file per topic brings in every topic file.
function linked(cwd, tracked, docs) {
  const found = new Set();
  const queue = [...docs];
  for (const doc of queue) {
    let text = '';
    try { text = fs.readFileSync(path.join(cwd, doc), 'utf8'); } catch { continue; }
    for (const m of text.matchAll(/\]\(<?([^)\s>#]+\.md)(?:#[^)\s>]*)?>?(?:\s+"[^"]*")?\)/g)) {
      if (/^[a-z][a-z0-9+.-]*:/i.test(m[1])) continue; // http:, mailto: and other URLs
      const p = path.posix.normalize(path.posix.join(path.posix.dirname(doc), decodeURIComponent(m[1])));
      if (tracked.has(p) && !found.has(p) && !docs.includes(p)) { found.add(p); queue.push(p); }
    }
  }
  return found;
}

export function docTokens(cwd) {
  const r = spawnSync('git', ['-c', 'core.quotepath=off', 'ls-files'], { cwd, encoding: 'utf8', maxBuffer: 1 << 28 });
  const tracked = new Set(r.status === 0 ? r.stdout.split('\n').filter(Boolean) : []);
  const imported = imports(cwd, tracked);
  const agentDocs = [...tracked].filter((p) => ALWAYS_LOADED.includes(p) || imported.has(p) || AGENT_DOC_PATTERNS.some((pat) => matchesPattern(p, pat)));
  const docs = new Set([...agentDocs, ...linked(cwd, tracked, agentDocs)]);
  const files = [];
  for (const p of [...docs].sort()) {
    const always = ALWAYS_LOADED.includes(p) || imported.has(p);
    try {
      files.push({ path: p, tokens: Math.ceil(fs.readFileSync(path.join(cwd, p), 'utf8').length / 4), loaded: always ? 'always' : 'on-demand' });
    } catch (e) {
      if (e.code !== 'ENOENT') throw e; // tracked but deleted in the working tree
    }
  }
  const sum = (kind) => files.filter((f) => f.loaded === kind).reduce((n, f) => n + f.tokens, 0);
  const always = sum('always'), onDemand = sum('on-demand');
  return { files, total: always + onDemand, always, onDemand };
}

const MODEL_FILE = 'docs/architecture.md';

// The architecture model (written by archmyrules): a JSON block between two marker comments.
// Found by marker, docs/architecture.md first, then any .md file git knows or would track (not ignored); outside git only that file is read.
export function architectureNumbers(cwd) {
  const r = spawnSync('git', ['-c', 'core.quotepath=off', 'ls-files', '--cached', '--others', '--exclude-standard', '*.md'], { cwd, encoding: 'utf8', maxBuffer: 1 << 28 });
  const tracked = r.status === 0 ? [...new Set(r.stdout.split('\n').filter(Boolean))] : [MODEL_FILE];
  let note;
  for (const file of [MODEL_FILE, ...tracked.filter((f) => f !== MODEL_FILE).sort()]) {
    let text = '';
    try { text = fs.readFileSync(path.join(cwd, file), 'utf8'); } catch { continue; }
    // a marker counts only alone on its line, so prose and code spans that mention it do not
    const lines = text.split('\n').map((l) => l.trim());
    const open = lines.indexOf('<!-- archmyrules:model -->');
    const close = lines.indexOf('<!-- /archmyrules:model -->', open + 1);
    if (open < 0 || close < 0) continue;
    try {
      const model = JSON.parse(lines.slice(open + 1, close).join('\n').match(/```json\s*([\s\S]*?)```/)[1]);
      if (model.archmyrules !== 1) throw new Error('not a model');
      const rules = model.sections.flatMap((sec) => sec.rules ?? []);
      return { architecture: { rules: rules.length, baselined: rules.reduce((n, x) => n + (x.violations ?? []).length, 0), status: model.status } };
    } catch {
      note ??= `${file}: the archmyrules model block is not valid, architecture numbers skipped`;
    }
  }
  if (note) return { note };
  return {};
}

const DAY = 24 * 3600 * 1000;

// every row of the failure log; a torn line is skipped
export function readLog(cwd) {
  let raw = '';
  try {
    raw = fs.readFileSync(path.join(cwd, CONFIG_DIR, 'failures.log'), 'utf8');
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  return raw.split('\n').filter(Boolean).flatMap((l) => { try { return [JSON.parse(l)]; } catch { return []; } });
}

const inWindow = (rows, from, to) => (from === undefined ? rows : rows.filter((r) => { const t = Date.parse(r.ts); return t >= from && t < to; }));
const tally = (rows, key) => rows.reduce((o, r) => ({ ...o, [key(r)]: (o[key(r)] ?? 0) + 1 }), {});

// lint findings only (the rows with a rule), all of them or those in [from, to)
export function logStats(cwd, from, to) {
  const stats = { total: 0, byRule: {}, byEvent: { edit: 0, turn: 0 }, files: {}, ruleEvents: {} };
  for (const row of inWindow(readLog(cwd), from, to).filter((r) => r.ruleId)) {
    stats.total++;
    stats.byRule[row.ruleId] = (stats.byRule[row.ruleId] ?? 0) + 1;
    if (row.event in stats.byEvent) stats.byEvent[row.event]++;
    if (row.file) (stats.files[row.ruleId] ??= []).push(row.file);
    const ev = (stats.ruleEvents[row.ruleId] ??= { edit: 0, turn: 0 });
    if (row.event in ev) ev[row.event]++;
  }
  return stats;
}

// the numbers of one window [from, to): findings by rule, turns sent back and how their retry ended, guard asks by kind
export function windowNumbers(rows, from, to) {
  const inside = inWindow(rows, from, to);
  const findings = inside.filter((r) => r.ruleId);
  return {
    rows: inside.length,
    findings: findings.length,
    byRule: tally(findings, (r) => r.ruleId),
    // one end-of-turn block logs all its findings with one timestamp
    sentBack: new Set(findings.filter((r) => r.event === 'turn').map((r) => r.ts)).size,
    fixed: inside.filter((r) => r.event === 'retry-pass').length,
    stillFailing: inside.filter((r) => r.event === 'retry-fail').length,
    asks: tally(inside.filter((r) => r.event === 'ask'), (r) => r.reason),
  };
}

const topRules = (byRule, n) => Object.entries(byRule).sort((x, y) => y[1] - x[1] || x[0].localeCompare(y[0])).slice(0, n);
const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const sum = (o) => Object.values(o).reduce((a, b) => a + b, 0);

// "never fired" looks at the last 30 days, or since the baseline when it is younger
function quietWindow(b, now) {
  const t = Date.parse(b.date);
  const from = Number.isNaN(t) ? now - 30 * DAY : Math.max(t, now - 30 * DAY);
  return { from, since: new Date(from).toISOString().slice(0, 10) };
}

const readBaseline = (dir) => {
  try { return JSON.parse(fs.readFileSync(path.join(dir, CONFIG_DIR, 'baseline.json'), 'utf8')); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
};

function baseline(dir, rulesFile) {
  const rules = rulesFile ? JSON.parse(fs.readFileSync(rulesFile, 'utf8')) : {};
  const out = path.join(dir, CONFIG_DIR, 'baseline.json');
  fs.mkdirSync(path.dirname(out), { recursive: true });
  const d = docTokens(dir);
  const { architecture, note } = architectureNumbers(dir);
  if (note) console.log(`note: ${note}`);
  fs.writeFileSync(out, JSON.stringify({ date: new Date().toISOString(), docTokens: d.total, alwaysTokens: d.always, onDemandTokens: d.onDemand, rules, ...(architecture && { architecture }) }, null, 2) + '\n');
  console.log(`baseline written: ${out}`);
}

// What to do next, from the failure log and the doc tokens; no line without numbers behind it.
// recent: the findings by rule in the window "never fired" looks at, and its start
export function advice(b, stats, now, recent = { byRule: stats.byRule, since: b.date.slice(0, 10) }) {
  const out = [];
  const since = b.date.slice(0, 10);
  for (const [id, n] of Object.entries(stats.byRule).sort((x, y) => y[1] - x[1])) {
    const ev = stats.ruleEvents[id] ?? { edit: 0, turn: 0 };
    if (n >= 3) {
      // the folder two levels deep where it fails most, where a folder CLAUDE.md loads only for that code
      const counts = {};
      for (const f of stats.files[id] ?? []) { const d = f.split('/').slice(0, -1).slice(0, 2).join('/'); if (d) counts[d] = (counts[d] ?? 0) + 1; }
      const [top, c] = Object.entries(counts).sort((x, y) => y[1] - x[1])[0] ?? [];
      const where = top && c * 2 >= n ? `, mostly in ${top}/` : '';
      const pointer = top && c * 2 >= n ? `${top}/CLAUDE.md` : 'the CLAUDE.md of the folder it applies to';
      out.push(`${id} failed ${n} times since ${since}${where}: the agent meets it only after writing the code; a one-line pointer in ${pointer} lets it write the right code first.`);
    }
    if (n >= 3 && ev.turn > 2 * ev.edit) {
      out.push(`${id} is caught mostly at the end of the turn (${ev.turn} of ${n}): a linter for it in the fast tier would tell the agent while it is still in the file.`);
    }
  }
  for (const id of Object.keys(b.rules ?? {})) {
    if (!recent.byRule[id]) out.push(`${id} has not failed since ${recent.since}: if an agent doc still states it, that line can likely go.`);
  }
  if (b.alwaysTokens !== undefined && now.always > b.alwaysTokens * 1.1) {
    out.push(`always-loaded agent docs grew by ${now.always - b.alwaysTokens} tokens since ${since}, which every session pays: check whether the new lines could be rules.`);
  }
  return out;
}

// 7d, 30d or a date (local midnight) as a start time, or null
export function parseSince(since, now) {
  const d = /^(\d+)d$/.exec(since);
  if (d) return now - Number(d[1]) * DAY;
  const t = /^\d{4}-\d{2}-\d{2}$/.test(since) ? new Date(`${since}T00:00:00`).getTime() : NaN;
  return Number.isNaN(t) ? null : t;
}

// args: [<project-dir>] [--since 7d|30d|<YYYY-MM-DD>]; returns the exit code
export function report(args) {
  const opts = splitOptions(args);
  const si = opts.indexOf('--since');
  const since = si >= 0 ? opts[si + 1] : '7d';
  const dir = opts.find((a, i) => !a.startsWith('--') && (si < 0 || i !== si + 1)) ?? '.';
  const now = Date.now();
  const from = parseSince(since ?? '', now);
  if (from === null || from >= now) { console.error('usage: codemyrules report [<project-dir>] [--since 7d|30d|<YYYY-MM-DD>]'); return 2; }
  const days = Math.max(1, Math.round((now - from) / DAY));
  const rows = readLog(dir);
  const cur = windowNumbers(rows, from, now);
  const prev = windowNumbers(rows, from - (now - from), from);
  console.log(`since ${new Date(from).toISOString().slice(0, 10)} (${days} days), compared with the ${days} days before`);
  if (!cur.rows && !prev.rows) console.log('nothing logged in either window');
  if (cur.findings || prev.findings) console.log(`findings: ${cur.findings} (before: ${prev.findings})`);
  for (const [id, n] of topRules(cur.byRule, 5)) console.log(`  ${id}: ${n} (before: ${prev.byRule[id] ?? 0})`);
  if (cur.sentBack) {
    const outcome = [cur.fixed && `${cur.fixed} fixed on the retry`, cur.stillFailing && `${cur.stillFailing} still failing after it`].filter(Boolean);
    console.log(`sent back ${cur.sentBack} turns${outcome.length ? `, ${outcome.join(', ')}` : ''}`);
  }
  const asks = sum(cur.asks);
  if (asks) console.log(`guard: ${asks} changes needed the user (${topRules(cur.asks, 9).map(([k, n]) => `${n} ${k}`).join(', ')})`);
  const b = readBaseline(dir);
  if (!b) { console.log(`no baseline: \`codemyrules measure baseline ${dir}\` adds doc tokens, rule counts and advice`); return 0; }
  sinceBaseline(dir, b, now);
  return 0;
}

// the numbers since the baseline, and the advice
function sinceBaseline(dir, b, nowMs) {
  const stats = logStats(dir);
  console.log(`baseline date: ${b.date}`);
  const now = docTokens(dir);
  if (b.alwaysTokens === undefined) console.log(`doc tokens: ${b.docTokens} -> ${now.total}`);
  else {
    console.log(`always-loaded doc tokens: ${b.alwaysTokens} -> ${now.always} (read in every session)`);
    console.log(`on-demand doc tokens: ${b.onDemandTokens} -> ${now.onDemand}`);
  }
  const ids = new Set([...Object.keys(b.rules ?? {}), ...Object.keys(stats.byRule)]);
  console.log(`rules: ${Object.keys(b.rules ?? {}).length} -> ${ids.size}`);
  for (const id of ids) console.log(`  ${id}: ${b.rules?.[id] ?? 0} open at baseline, ${stats.byRule[id] ?? 0} logged failures since`);
  const { architecture: arch, note } = architectureNumbers(dir);
  if (note) console.log(`note: ${note}`);
  const was = b.architecture;
  const change = (x, y) => (x === undefined || x === y ? `${y}` : `${x} -> ${y}`);
  if (arch) {
    console.log(`architecture rules: ${change(was?.rules, arch.rules)}, baselined violations: ${change(was?.baselined, arch.baselined)}, status: ${change(was?.status, arch.status)}`);
  } else if (was && !note) {
    console.log(`architecture: the baseline had ${was.rules} rules and ${was.baselined} baselined violations, no model found now`);
  }
  console.log(`failures logged: ${stats.total} (edit: ${stats.byEvent.edit}, turn: ${stats.byEvent.turn})`);
  const q = quietWindow(b, nowMs);
  const tips = advice(b, stats, now, { byRule: logStats(dir, q.from, nowMs + 1).byRule, since: q.since });
  if (tips.length) console.log(`advice:\n${tips.map((t) => `  - ${t}`).join('\n')}`);
}

// The line shown to the user at session start, at most once in 7 days and only after a week with something logged; null otherwise.
// It goes to the user only, never into the agent's context. Any error means no line: it must never disturb a session.
export function weeklyLine(cwd, now = Date.now()) {
  try {
    if (!readLoopConfig(cwd).weeklySummary) return null;
    const file = path.join(cwd, CONFIG_DIR, 'weekly.json');
    let last = 0;
    try { last = Date.parse(JSON.parse(fs.readFileSync(file, 'utf8')).shown) || 0; } catch { /* never shown */ }
    if (now - last < 7 * DAY) return null;
    const rows = readLog(cwd);
    const cur = windowNumbers(rows, now - 7 * DAY, now + 1);
    if (!cur.rows) return null;
    const prev = windowNumbers(rows, now - 14 * DAY, now - 7 * DAY);
    const parts = [`${count(cur.findings, 'finding')} (last week ${prev.findings})`];
    if (cur.sentBack) parts.push(`${cur.fixed} of ${count(cur.sentBack, 'sent-back turn')} fixed`);
    const [top] = topRules(cur.byRule, 1);
    if (top) parts.push(`top rule ${top[0]}`);
    const asks = sum(cur.asks);
    if (asks) parts.push(`guard stepped in ${asks === 1 ? 'once' : `${asks} times`}`);
    const b = readBaseline(cwd);
    if (b) {
      const q = quietWindow(b, now);
      const fired = windowNumbers(rows, q.from, now + 1).byRule;
      const quiet = Object.keys(b.rules ?? {}).filter((id) => !fired[id]).length;
      if (quiet) parts.push(`${count(quiet, 'rule')} never fired since ${q.since}`);
    }
    fs.writeFileSync(file, JSON.stringify({ shown: new Date(now).toISOString() }) + '\n');
    return `codemyrules this week: ${parts.join(', ')}. Details: codemyrules report`;
  } catch {
    return null;
  }
}

// args: the command-line arguments after the script name; returns the exit code
export function main(args) {
  const [cmd, dir, ...rest] = splitOptions(args);
  const i = rest.indexOf('--rules');
  if (cmd === 'baseline' && dir) baseline(dir, i >= 0 ? rest[i + 1] : undefined);
  else if (cmd === 'report') return report(args.slice(1)); // the same as `codemyrules report`
  else { console.error('usage: measure.mjs baseline <project-dir> [--rules <json>] | report [<project-dir>] [--since 7d|30d|<YYYY-MM-DD>]'); return 2; }
  return 0;
}

if (isMain(import.meta.url)) process.exitCode = main(process.argv.slice(2));

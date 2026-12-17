// codemyrules restore: list the undo records of the last 24 hours, and bring back the files a shell command changed.
// Without --apply it only shows what it would do. The user runs it, never the agent.
import fs from 'node:fs';
import path from 'node:path';
import { CONFIG_DIR, HARNESS_FILES, headCommit, matchesPattern, readLoopConfig, splitOptions } from './core/lib.mjs';
import { OBJECT_ID, applyRestore, findRecords, planRestore, readRestorable, short } from './core/undo.mjs';

const USAGE = 'usage: codemyrules restore <project-dir> [<id> [--discarded] [--file <path>]... [--force] [--apply]]';
const FLAGS = new Set(['--discarded', '--force', '--apply']);
// record paths and commands come from a file anyone can edit: no control characters (terminal escapes) reach the terminal
const clean = (s) => String(s ?? '').replace(/[\u0000-\u001f\u007f-\u009f]/g, '?');
const say = (line) => console.log(clean(line));

function parse(argv) {
  const args = splitOptions(argv);
  const out = { positional: [], files: [], flags: new Set() };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--file') {
      if (i + 1 >= args.length) return null;
      // project-relative, with forward slashes, as the record holds it
      out.files.push(path.posix.normalize(args[++i].replace(/\\/g, '/')).replace(/^\.\//, ''));
    } else if (FLAGS.has(a)) out.flags.add(a);
    else if (a.startsWith('--')) return null;
    else out.positional.push(a);
  }
  return out;
}

// A record is a file anyone can edit: a restore or a delete of a codemyrules setup file or a protected file is marked,
// so a forged record cannot quietly get the user to write them
function marker(cwd, file) {
  if (file.startsWith(`${CONFIG_DIR}/`) || HARNESS_FILES.includes(file)) return 'codemyrules setup';
  let protect = [];
  try { protect = readLoopConfig(cwd).protect; } catch { /* no readable loop.json: nothing is protected */ }
  return protect.some((p) => matchesPattern(file, p)) ? 'protected' : null;
}

const age = (time) => {
  const min = Math.max(0, Math.floor((Date.now() - Date.parse(time)) / 60000));
  if (Number.isNaN(min)) return '?';
  return min < 60 ? `${min} min` : `${Math.floor(min / 60)} h`;
};
function list(recs) {
  console.log('id      age     files  discarded  command');
  for (const r of recs) {
    // a snapshot of a command that was denied, interrupted, or whose after-hook did not run: what it changed is not known
    if (r.unfinished) { say(`${String(r.id).padEnd(8)}${age(r.time).padEnd(8)}${'unfinished'.padEnd(18)}${r.command ?? ''}`); continue; }
    const files = Object.values(r.files ?? {});
    say(`${String(r.id).padEnd(8)}${age(r.time).padEnd(8)}${String(files.length).padEnd(7)}${String(files.filter((e) => e?.discarded).length).padEnd(11)}${r.command ?? ''}`);
  }
}

export function main(argv) {
  const opts = parse(argv);
  if (!opts || !opts.positional.length || opts.positional.length > 2) { console.error(USAGE); return 2; }
  const [dir, prefix] = opts.positional;
  if (prefix === undefined && (opts.files.length || opts.flags.size)) { console.error(USAGE); return 2; }
  if (prefix !== undefined && prefix.length < 4) { console.error(`${USAGE}\nan id needs at least 4 characters`); return 2; }
  let cwd;
  // resolved as the hooks resolve it, so the records' project key matches
  try { cwd = fs.realpathSync.native(path.resolve(dir)); } catch { console.error(`codemyrules: no folder ${dir}`); return 2; }

  if (prefix === undefined) {
    const recs = readRestorable(cwd);
    if (!recs.length) console.log('no undo records in the last 24 hours');
    else list(recs);
    return 0;
  }
  const found = findRecords(cwd, prefix);
  if (!found.length) { say(`no undo record matches ${prefix}`); return 1; }
  if (found.length > 1) {
    say(`${found.length} undo records match ${prefix}; give more characters of the id:`);
    list(found);
    return 1;
  }
  const [rec] = found;
  const unknown = opts.files.filter((f) => !Object.hasOwn(rec.files ?? {}, f));
  for (const f of unknown) say(`not in undo record ${rec.id}: ${f}`);

  let plan;
  try {
    plan = planRestore(cwd, rec, { discarded: opts.flags.has('--discarded'), files: opts.files.length ? opts.files : null, force: opts.flags.has('--force') });
  } catch (e) { console.error(`codemyrules: ${e.message.split('\n')[0]}`); return 1; }
  for (const p of plan.filter((x) => x.action !== 'unchanged')) {
    const note = p.why ?? (p.action === 'skip' ? null : marker(cwd, p.file));
    say(`${p.action.padEnd(10)} ${p.file}${note ? `  (${note})` : ''}`);
  }
  const same = plan.filter((x) => x.action === 'unchanged').length;
  if (same) console.log(`${same} unchanged`);
  if (OBJECT_ID.test(rec.headBefore ?? '') && rec.headBefore !== rec.headAfter) {
    console.log(`HEAD was ${short(rec.headBefore)} before that command and is ${(headCommit(cwd) ?? 'none').slice(0, 7)} now. Restore brings back file content on top of the current HEAD. To move HEAD back first, see git reflog.`);
  }
  if (!opts.flags.has('--apply')) {
    console.log('Dry run. Run again with --apply to restore.');
    return unknown.length ? 1 : 0;
  }

  let done;
  try { done = applyRestore(cwd, rec, plan); } catch (e) { console.error(`codemyrules: nothing restored (${e.message.split('\n')[0]})`); return 1; }
  const skipped = plan.filter((x) => x.action === 'skip').length;
  console.log(`restored ${done.written.length}, deleted ${done.deleted.length}, skipped ${skipped}`);
  for (const f of done.failed) say(`failed    ${f.file}  (${f.why})`);
  if (done.undoId) console.log(`This restore is undo record ${done.undoId}: restore that one to undo it.`);
  return skipped || done.failed.length || unknown.length ? 1 : 0;
}

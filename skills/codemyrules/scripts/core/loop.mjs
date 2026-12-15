// Harness-neutral lint loop: lint a file after an edit, and lint everything edited at the end of a turn.
// Results are plain data; each harness adapter decides how to hand them to its agent and user.
import fs from 'node:fs';
import path from 'node:path';
import { isCode, isConfigChange, noteCodeEdits, stopBatch, takeBatchResult, testTurn } from './tests.mjs';
import { BUDGET_MS, FOOTER, TURN_TIMEOUT_SEC, changedLines, existedAt, formatFindings, headCommit, logFindings, logRows, onChangedLines, readLoopConfig, realPath, runLinters, turnBaseFile, turnFile, turnRetryFile } from './lib.mjs';

const firstLine = (e) => e.message.split('\n')[0];

// remember files for the end-of-turn check; throws when it cannot write.
// base: the commit HEAD was at before this change; the first record of a turn keeps it, so a commit
// later in the turn does not hide the turn's changes (they are compared with that commit, not the new HEAD)
export function recordEdited(cwd, sessionId, files, base = headCommit(cwd)) {
  if (!files.length) return;
  const tf = turnFile(cwd, sessionId);
  fs.mkdirSync(path.dirname(tf), { recursive: true });
  const bf = turnBaseFile(cwd, sessionId);
  if (base && !fs.existsSync(bf)) fs.writeFileSync(bf, base);
  fs.appendFileSync(tf, files.map((f) => `${f}\n`).join(''));
}
const turnBase = (cwd, sessionId) => { try { return fs.readFileSync(turnBaseFile(cwd, sessionId), 'utf8').trim() || 'HEAD'; } catch { return 'HEAD'; } };

// project-scope findings that belong to this turn: they name an edited file (equal, or the edited path ends with /<file>),
// or name no file and an edited file has the linter's extension; line ranges do not apply
function projectFindings({ extensions, findings }, edited) {
  const is = (e, name) => e === name || e.endsWith(`/${name}`);
  // a Python module a.b is a/b.py, or the package a/b/__init__.py
  const names = (file) => (file.endsWith('.py') ? [file, `${file.slice(0, -3)}/__init__.py`] : [file]);
  const mineFile = (f) => (f.file === '' ? edited.some((e) => extensions.includes(path.extname(e))) : edited.some((e) => names(f.file).some((n) => is(e, n))));
  return findings.filter((f) => f.severity === 'error' && mineFile(f));
}

// After an edit or a shell command: the failures of a finished background batch (once), then the code files counted for the next.
// Returns the failures' text for the agent, as context (never a block), or null.
export function batchStep(cwd, sessionId, files, info) {
  let text = null;
  try {
    text = takeBatchResult(cwd, sessionId);
    noteCodeEdits(cwd, sessionId, files);
  } catch (e) { info.push(`codemyrules: the background test run failed (${firstLine(e)})`); }
  return text;
}

// After an edit: fast linters on the file, errors on changed lines only.
// info: setup problems to show quietly; notes: linter failures; findings: errors that should go back to the agent;
// testContext: failures of a finished background test run, for the agent as context.
export function lintEdited(cwd, sessionId, filePath) {
  const result = { info: [], notes: [], findings: [], testContext: null };
  const rel = path.relative(cwd, realPath(path.resolve(cwd, filePath)));
  if (rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) return result;
  // record before anything below can return
  try { recordEdited(cwd, sessionId, [rel.split(path.sep).join('/')]); } catch (e) {
    result.info.push(`codemyrules: could not record the edited file (${firstLine(e)})`);
  }
  result.testContext = batchStep(cwd, sessionId, [rel.split(path.sep).join('/')], result.info);
  return lintFast(cwd, sessionId, [rel], result);
}

// fast linters on project-relative files, errors on lines changed this turn only; adds to result
export function lintFast(cwd, sessionId, files, result = { info: [], notes: [], findings: [] }) {
  if (!files.length) return result;
  let linters;
  try { linters = readLoopConfig(cwd).linters.filter((l) => l.tier === 'fast' && l.scope !== 'project'); } catch (e) {
    result.info.push(`codemyrules: loop.json could not be read (${firstLine(e)})`);
    return result;
  }
  if (!linters.length) return result;
  const { findings, notes } = runLinters(cwd, linters, files, BUDGET_MS.edit);
  result.notes.push(...notes);
  result.findings.push(...onChangedLines(findings, changedLines(cwd, files, turnBase(cwd, sessionId))));
  logFindings(cwd, result.findings, 'edit');
  return result;
}

// the shared budget of the end-of-turn test run when no tests entry sets budgetSec
const TEST_BUDGET_SEC = 90;
// the most the test run may take: the hook timeout less the lint budget and 20 s for git, re-runs and the harness
const TEST_BUDGET_MAX_SEC = TURN_TIMEOUT_SEC - BUDGET_MS.turn / 1000 - 20;

// End of turn: all linters on the files edited this turn, then the tests related to them (core/tests.mjs).
// action 'block': send the findings and failing tests back once; 'report': still failing after that retry, tell the user;
// 'pass': nothing to block (notes may still be set).
// text: what the agent gets on a block, the lint findings and then the failing tests; stillFailing(text) is the report to the user.
// sentBack: the harness says a stop hook sent this turn back (Claude Code's stop_hook_active). It counts as our retry only
// together with our own mark: another hook (a notes or test check) also sets it, and that is no reason to only report.
export function lintTurn(cwd, sessionId, sentBack) {
  // the turn's own run covers the batch's files
  try { stopBatch(cwd, sessionId); } catch { /* a batch left running only writes a result file */ }
  const tf = turnFile(cwd, sessionId);
  const mark = turnRetryFile(cwd, sessionId);
  const retried = !!sentBack && fs.existsSync(mark);
  // the turn ends unless we block, so its set of edited files, its base commit and the mark are done
  const done = (result) => {
    // the mark holds how many findings and failing tests were sent back
    if (result.action === 'block') fs.writeFileSync(mark, String(result.findings.length + result.testFailures.length));
    else {
      // the outcome of the retry, for the report's fix rate
      if (retried) logRows(cwd, [{ event: result.action === 'report' ? 'retry-fail' : 'retry-pass', count: Number(fs.readFileSync(mark, 'utf8')) || 0 }]);
      for (const f of [tf, mark, turnBaseFile(cwd, sessionId)]) fs.rmSync(f, { force: true });
    }
    return result;
  };
  const pass = (notes = []) => done({ action: 'pass', findings: [], testFailures: [], notes, text: '' });

  let edited = [];
  try { edited = [...new Set(fs.readFileSync(tf, 'utf8').split('\n').filter(Boolean))]; } catch { /* no edits this turn */ }
  if (!edited.length) return pass();
  const changed = changedLines(cwd, edited, turnBase(cwd, sessionId));
  const exists = (f) => fs.existsSync(path.join(cwd, f));
  // the linters get the changed files that exist; the tests also get the deleted ones (a deleted module has no related tests)
  const files = edited.filter((f) => changed?.has(f) && exists(f));
  // only deleted files that matter to the tests and were in the base commit: one created and deleted this turn changes nothing
  const gone = edited.filter((f) => !exists(f) && (isCode(f) || isConfigChange(f)));
  const deleted = changed ? existedAt(cwd, turnBase(cwd, sessionId), gone) : gone;
  if (!files.length && !deleted.length) return pass();
  let config;
  try { config = readLoopConfig(cwd); } catch (e) {
    return pass([`codemyrules: loop.json could not be read (${firstLine(e)})`]);
  }
  const { findings, notes, project = [] } = files.length ? runLinters(cwd, config.linters, files, BUDGET_MS.turn) : { findings: [], notes: [] };
  const mine = [...onChangedLines(findings, changed), ...project.flatMap((p) => projectFindings(p, files))];
  const asked = Math.max(...config.tests.map((e) => e.budgetSec ?? TEST_BUDGET_SEC), 0);
  if (asked > TEST_BUDGET_MAX_SEC && (files.some(isCode) || deleted.length || files.some(isConfigChange))) {
    notes.push(`codemyrules: the test budget was cut to ${TEST_BUDGET_MAX_SEC} s to fit the ${TURN_TIMEOUT_SEC} s hook timeout`);
  }
  let tests = { failures: [], notes: [], text: null };
  try { tests = testTurn(cwd, files, deleted, Math.min(asked, TEST_BUDGET_MAX_SEC) * 1000); } catch (e) {
    tests.notes.push(`codemyrules: the test run failed (${firstLine(e)})`);
  }
  notes.push(...tests.notes);
  if (!mine.length && !tests.failures.length) return pass(notes);
  const result = { findings: mine, testFailures: tests.failures, notes, text: [formatFindings(mine), tests.text].filter(Boolean).join('\n') };
  if (retried) return done({ action: 'report', ...result });
  logFindings(cwd, mine, 'turn');
  return done({ action: 'block', ...result });
}

// the user-facing text for what is left after the one retry; text: the text lintTurn sent back
export const stillFailing = (text) => `codemyrules: still failing after one retry:\n${text.replace(`\n${FOOTER}`, '')}`;

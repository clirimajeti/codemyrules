import { spawn } from 'node:child_process';
import fs from 'node:fs';

// stands in for vitest and jest: FAKE_RUNNER_SCENARIO is a JSON file { report, exit, sleepMs, output, childPidFile, ignoreTerm }
// childPidFile: start a long-lived child (a stand-in for a test worker) and write its pid there
const scenario = process.env.FAKE_RUNNER_SCENARIO ? JSON.parse(fs.readFileSync(process.env.FAKE_RUNNER_SCENARIO, 'utf8')) : {};
const args = process.argv.slice(2);
if (process.env.FAKE_RUNNER_LOG) fs.appendFileSync(process.env.FAKE_RUNNER_LOG, `${JSON.stringify(args)}\n`);
if (scenario.childPidFile) {
  const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' });
  fs.writeFileSync(scenario.childPidFile, String(child.pid));
  child.unref();
}
// ignoreTerm: a runner that does not stop on SIGTERM
if (scenario.ignoreTerm) process.on('SIGTERM', () => {});
if (scenario.sleepMs) await new Promise((r) => setTimeout(r, scenario.sleepMs));
const out = args.find((a) => a.startsWith('--outputFile='))?.slice('--outputFile='.length);
if (scenario.report && out) fs.writeFileSync(out, JSON.stringify(scenario.report));
if (scenario.output) process.stderr.write(`${scenario.output}\n`);
process.exit(scenario.exit ?? 0);

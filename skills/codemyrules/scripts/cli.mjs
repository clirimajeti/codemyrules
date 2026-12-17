#!/usr/bin/env node
// codemyrules: one command for the hooks a harness runs, and for installing and measuring the loop.
// Published to npm, so the hooks of every project run one current copy instead of copies in each project.
import fs from 'node:fs';
import { readHookInput } from './core/lib.mjs';

// the Claude Code adapter for each hook, the GitHub Copilot CLI adapter, which takes its event as the next argument, and the Gemini CLI adapter, which reads it from the payload
const HOOKS = { guard: './guard.mjs', shell: './shell-guard.mjs', edited: './lint-edited.mjs', turn: './lint-turn.mjs', start: './session-start.mjs', copilot: './copilot.mjs', gemini: './gemini.mjs', codex: './codex.mjs' };
const USAGE = `usage: codemyrules hook <${Object.keys(HOOKS).join('|')}>   run one hook, its input on stdin
       codemyrules install <project-dir> [--config <loop.json>] [--harness claude,pi,opencode,copilot,gemini,codex] [--apply]
       codemyrules uninstall <project-dir> [--apply]
       codemyrules status <project-dir>
       codemyrules restore <project-dir> [<id> [--discarded] [--file <path>]... [--force] [--apply]]
       codemyrules tests detect <project-dir> [--apply]   find the test runners; with --apply write them to loop.json and record today's failures
       codemyrules tests record <project-dir>   note the tests that fail now, so they are not reported again
       codemyrules report [<project-dir>] [--since 7d|30d|<YYYY-MM-DD>]
       codemyrules measure baseline <project-dir> [--rules <json>]
       codemyrules --version`;

const [cmd, ...args] = process.argv.slice(2);
if (cmd === '--version') {
  console.log(JSON.parse(fs.readFileSync(new URL('../../../package.json', import.meta.url), 'utf8')).version);
} else if (cmd === 'hook' && Object.hasOwn(HOOKS, args[0])) {
  process.exitCode = await (await import(HOOKS[args[0]])).main(await readHookInput(), args[1]);
} else if (cmd === 'install') {
  process.exitCode = (await import('./install.mjs')).main(args);
} else if (cmd === 'uninstall' || cmd === 'status') {
  process.exitCode = (await import('./install.mjs'))[cmd](args);
} else if (cmd === 'restore') {
  process.exitCode = (await import('./restore.mjs')).main(args);
} else if (cmd === 'tests') {
  process.exitCode = (await import('./tests-cmd.mjs')).main(args);
} else if (cmd === 'report') {
  process.exitCode = (await import('./measure.mjs')).report(args);
} else if (cmd === 'measure') {
  process.exitCode = (await import('./measure.mjs')).main(args);
} else {
  console.error(USAGE);
  process.exitCode = 2;
}

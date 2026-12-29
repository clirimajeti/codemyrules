# The feedback loop: tests

The end-of-turn check runs the project's tests after the linters.
It does this only for the entries of `tests` in `loop.json`.
Each entry is `{ "runner": "vitest" | "jest", "cwd": "<folder>", "args": [...], "budgetSec": 90 }`.
`args` and `budgetSec` are optional.
`budgetSec` is at most 160.
Only JS and TS projects with vitest or jest are supported.
The runner runs through `node` and its JS file in `node_modules`, never through a `.cmd` shim.

**When tests run.**
The linters run first.
The findings of the linters and the failing tests arrive in one block.
Every changed code file goes to every entry: `vitest related <files> --run` or `jest --findRelatedTests <files>`.
Credential files never go to a runner.

**Whole suite.**
An entry runs its whole suite when the turn changed a runner config (`vitest.config.*`, `vitest.workspace.*`, `vite.config.*`, `jest.config.*`), a `package.json` or a `tsconfig*.json`.
Vitest reads the `test` block of `vite.config.*`, so a change there counts as a runner config change.
It also runs its whole suite when the turn deleted a code file that existed at the turn start.
Test setup files that a runner config names are not detected.
Detecting them would mean running the config.

**Known failures.**
Some tests fail before the agent starts.
`codemyrules tests record <project-dir>` runs the whole suite of each entry and writes the failing tests to `.claude/codemyrules/known-test-failures.json` with the commit `HEAD` was at.
The check does not report a failure that is in this list.
When `HEAD` moved after the list was written, the list can be old.
The check names this only in a block, together with the command that records the list again.

**Flaky tests.**
When an entry has at most 3 failing tests that are not known, each of them runs once more alone.
A test that passes on this re-run is flaky and is not reported to the agent.
When an entry has more than 3 such failures, they do not run again and all of them are reported.
The re-run finds the test by its suite and test names, joined with spaces (jest) or with ` > ` (vitest).

**Budget and timeout.**
All entries share one test budget.
The default is 90 seconds.
The largest `budgetSec` of all entries wins.
The budget is at most 160 seconds so that the linters, the tests and the re-runs fit in the 240 second hook timeout that `install` writes.
`install` and `tests detect --apply` refuse a `budgetSec` above 160.
When a hand-edited `loop.json` has a larger value, the hook uses 160 seconds and does not tell.
A runner that does not finish in time, or does not start, never blocks.
A runner past the budget is killed with `SIGKILL`, together with its process group, so one that ignores `SIGTERM` cannot keep the hook waiting.
For a runner past the budget, the hook prints one line with the command to run the tests yourself, and goes on.
For a runner that does not start, the hook prints a header line and the last 5 lines of the runner's output, and goes on.
These notes and the flaky tests go to the user, not to the agent.
On Windows, a runner can leave workers running after a timeout.
When Claude Code kills the hook itself (for example, the user interrupts the turn), a runner that the hook started can continue to run.

**Report.**
At most 10 failures reach the agent.
Each failure has the file, the test name, the first 5 lines of the message and the first project `file:line` of the stack.
Stack frame lines (`at ...`) are not in the 5 lines.
After that comes `and N more` when there are more, and the command that runs them all.

**Background batch.**
At the 5th code edit since the last batch, the hook starts one related test run in the background.
Only one batch runs at a time for each session.
The result is written to `.claude/codemyrules/test-run-<session>.json`.
The agent gets the failures of a finished batch once, as context.
A batch never blocks.
A batch that still runs at the end of the turn is stopped, because the end-of-turn run covers its files.
The hook never stops a pid that it did not start.

**Setup.**
`codemyrules tests detect <project-dir>` finds each `package.json` outside `node_modules` that has `vitest` or `jest`, or has a `vitest.config.*` or `jest.config.*` next to it.
It makes one entry for each folder.
It makes one root entry when the root config has `projects` (vitest `test.projects`, a `vitest.workspace.*` file, or jest `projects`).
When the packages give entries, the root is an entry only when it has a runner config of its own.
A root that only has the runner as a hoisted dependency would run the tests of all packages without their configs.
It prints the entries and the folders it skipped because the runner is not in `node_modules`.
With `--apply` it runs `record` and then writes `tests` into the installed `loop.json`.
When `record` fails, `loop.json` stays unchanged.
Exit code 0 means done, 1 means a runner did not start or there is no `loop.json`, 2 means wrong usage.

**What it never does.**
It never blocks on a timeout, a start error, a known failure or a flaky test.
It never reads or runs a test setup file.
It never runs tests outside the entries of `loop.json`.

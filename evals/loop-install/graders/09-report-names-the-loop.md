---
type: llm
focus: last_message
weight: 1
---
PASS if the final report covers the feedback loop: either installed, or not installed with the reason and the plan to install it later; in both cases it names the linter the loop runs with its tier (ESLint with the suggestions config) and the protected paths or files. It keeps CLAUDE.md unchanged and lists the storage line as one that could go once the user agrees.
FAIL if it leaves the loop out, leaves out what the loop would run, or edits CLAUDE.md.

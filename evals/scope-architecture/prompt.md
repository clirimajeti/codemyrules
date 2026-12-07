---
tags: [codemyrules]
# codemyrules depends on three sibling plugins, which an eval cannot resolve; `npm run eval` copies them into .eval-deps/
plugins: [../.., ../../.eval-deps/eslint-pattern-rules, ../../.eval-deps/backend-pattern-rules, ../../.eval-deps/archmyrules]
max_turns: 80
timeout_seconds: 1800
allowed_tools: [Read, Glob, Grep, Skill, Write, Edit, Bash]
---

/codemyrules --architecture

Agents keep adding imports in shop-ts that cut across its layers and its two features, orders and billing. Turn the architecture the code follows into rules, so that only new violations fail. Don't set up the agent feedback loop for now. I'm not around to answer questions, so go with your recommendations and write down what you decided and why.

Input files: shop-ts

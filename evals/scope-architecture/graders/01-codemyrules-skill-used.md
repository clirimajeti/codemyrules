---
type: tool_used
tool: Skill
input_match: '"skill"\s*:\s*"(?:[\w-]+:)?archmyrules"'
weight: 1
---
The prompt starts with `/codemyrules`, which loads codemyrules without a Skill call, so this checks that codemyrules routed the Architecture scope to archmyrules.

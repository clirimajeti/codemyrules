---
type: regex
pattern: '(^|\n)[ \t]*<!-- archmyrules:model -->[ \t]*\n[\s\S]*"archmyrules":\s*1\b[\s\S]*\n[ \t]*<!-- /archmyrules:model -->'
target: { source: file, path: shop-ts/docs/architecture.md }
weight: 1
---

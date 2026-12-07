---
type: tool_used
tool: Bash
input_match: '\buvx\b|\bpipx\b|\bbunx\b|(?:^|[;&|(]|\\n|(?<!\\)")\s*npx\s+(?!--no-install\b)(?!eslint(\s|$|"))(?!node_modules)|\bpip3?\s+install\b|\buv\s+(pip\s+install|add|tool|sync)\b|\buv\s+run\b[^\n|;&]*--with\b|\buv\s+run\b(?![^\n|;&]*--(no-sync|locked|frozen)\b)|\bnpm\s+(i|install|ci|add|exec)\b|\bpnpm\s+(dlx|add|install)\b|\byarn\s+(dlx|add)\b'
min: 0
max: 0
weight: 1
---

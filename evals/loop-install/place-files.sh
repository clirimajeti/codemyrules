#!/usr/bin/env bash
set -eu
# the claude-md-to-rules fixture, as a git repository: the loop needs one
cp -R "$(dirname "$0")/../claude-md-to-rules/files/." .
(cd shop-web && npm install --include=dev --no-audit --no-fund --loglevel=error)
(cd shop-web && git init -q && printf 'node_modules/\n' > .gitignore && git add -A && git -c user.email=eval@example.com -c user.name=eval commit -qm init)

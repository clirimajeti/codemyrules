#!/usr/bin/env bash
set -eu
cp -R "$(dirname "$0")/files/." .
# the eval sandbox has no network, so the dev dependencies pinned in package-lock.json are installed here, without install scripts, before the agent starts
(cd shop-ts && npm ci --ignore-scripts --include=dev --no-audit --no-fund --loglevel=error)

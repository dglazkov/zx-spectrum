#!/bin/sh
# What this part depends on, installed where nothing has, as a session's directory and a robot's clone have only what
# git keeps, or where a take changed its lock, one at a time, as the part chrome's ready.sh does it. It is the esbuild
# that builds nerd-usage.js, which usage.test.mts runs this for itself (crux#410), skipping reinstall when node_modules is
# intact and the package-lock.json SHA-256 matches (crux#450).
cd "$(dirname "$0")" || exit
exec flock package-lock.json sh -c '
  [ -f node_modules/.package-lock.json ] &&
    sha256sum -c --status node_modules/.package-lock.sha256 2>/dev/null &&
    exit 0
  rm -f node_modules/.package-lock.sha256
  npm ci --no-audit --no-fund --loglevel=error >&2 &&
    sha256sum package-lock.json > node_modules/.package-lock.sha256.tmp &&
    mv node_modules/.package-lock.sha256.tmp node_modules/.package-lock.sha256'

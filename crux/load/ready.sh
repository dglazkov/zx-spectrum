#!/bin/sh
# What this part depends on, installed where nothing has, as a session's directory and a robot's clone have only what
# git keeps, or where a take moved its lock, one at a time, as the part chrome's ready.sh does it. It is the esbuild that
# builds nerd-load.js, which load.test.mts runs this for itself (crux#410).
cd "$(dirname "$0")" || exit
exec flock package-lock.json sh -c '
  [ node_modules/.package-lock.json -nt package-lock.json ] ||
    npm ci --no-audit --no-fund --loglevel=error'

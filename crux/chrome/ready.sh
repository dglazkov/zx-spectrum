#!/bin/sh
# What this part depends on, installed where nothing has, as a session's directory and a robot's clone have only what
# git keeps, or where a take changed its lock (crux#128, crux#450). One at a time, as the tests that run on the part
# start side by side, and `npm ci` takes node_modules from under any beside it: whoever comes second waits, and finds
# it done. A product's test runs it first, from wherever it stands, and then the tsx it installs, whose every package is
# of the part's lock, by its hash (crux#410): `sh crux/chrome/ready.sh && crux/chrome/node_modules/.bin/tsx tests/run.mjs page`.
# `npm ci` writes its "added N packages" line to stdout even at `--loglevel=error`, so stdout goes to stderr for callers
# that parse JSON from stdout (crux#414). Skip reinstall when node_modules is intact and the lockfile SHA-256 matches,
# so an mtime bump on identical bytes does not delete node_modules under running processes (crux#450).
cd "$(dirname "$0")" || exit
exec flock package-lock.json sh -c '
  [ -f node_modules/.package-lock.json ] &&
    sha256sum -c --status node_modules/.package-lock.sha256 2>/dev/null &&
    exit 0
  rm -f node_modules/.package-lock.sha256
  npm ci --no-audit --no-fund --loglevel=error >&2 &&
    sha256sum package-lock.json > node_modules/.package-lock.sha256.tmp &&
    mv node_modules/.package-lock.sha256.tmp node_modules/.package-lock.sha256'

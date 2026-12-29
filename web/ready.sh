#!/bin/sh
# The page's packages (web/node_modules), installed where nothing has, as a fresh clone has only what git keeps, or
# where package-lock.json changed, so that the tests run on the versions the image ships (nerd.toml's web layer runs
# this script on the same lock). nerd.toml's web-part runs it ahead of the tests that need them. As crux/chrome/ready.sh does it: one
# at a time, as `npm ci` takes node_modules from under any beside it, so whoever comes second waits and finds it done;
# and not again while the lock's SHA-256 is the one installed, whatever its mtime. npm's words go to stderr.
cd "$(dirname "$0")" || exit
exec flock package-lock.json sh -c '
  [ -f node_modules/.package-lock.json ] &&
    sha256sum -c --status node_modules/.package-lock.sha256 2>/dev/null &&
    exit 0
  rm -f node_modules/.package-lock.sha256
  npm ci --no-audit --no-fund --loglevel=error >&2 &&
    sha256sum package-lock.json > node_modules/.package-lock.sha256.tmp &&
    mv node_modules/.package-lock.sha256.tmp node_modules/.package-lock.sha256'

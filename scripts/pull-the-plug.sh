#!/usr/bin/env bash
# Pull-the-plug test: start the night, kill -9 the Night Lead at a random moment, restart it.
# Usage: scripts/pull-the-plug.sh KILL_AFTER_SECONDS -- <night.mjs args>
set -u
K=$1; shift; [ "$1" = "--" ] && shift
node --no-warnings "$(dirname "$0")/../src/night.mjs" "$@" & P=$!
sleep "$K"; echo "### PULLING THE PLUG: kill -9 $P at $(date -u +%FT%TZ)"; kill -9 $P; sleep 2
echo "### RESTART at $(date -u +%FT%TZ)"
exec node --no-warnings "$(dirname "$0")/../src/night.mjs" "$@"

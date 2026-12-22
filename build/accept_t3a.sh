#!/usr/bin/env bash
set -euo pipefail; cd "$(dirname "$0")/.."; TG=${TG:-$HOME/ns/terragoat}; . build/fixtures.sh
W=$(mktemp -d); mk $W/m
OUT=$(timeout 240 python3 -I verifier/sim.py selftest $W/m); echo "$OUT" | tail -3
echo "$OUT" | grep -q SIM_OK
sleep 1; ! pgrep -f "moto_server -p" >/dev/null || { echo "moto left running"; pgrep -af moto_server; exit 1; }
echo ACCEPT_T3A_OK

#!/usr/bin/env bash
# Stub night on TerraGoat with a pull-the-plug kill mid-Tirion. Uses test stand-ins only.
set -euo pipefail; cd "$(dirname "$0")/.."; TG=${TG:-$HOME/ns/terragoat}
node --check src/night.mjs && node --check src/steps.mjs && node --check src/ledger.mjs
W=$(mktemp -d); git clone -q "$TG" $W/repo; cd $W/repo
sed -i -E 's/type(\s*)=(\s*)"(string|list|map)"/type\1=\2\3/' terraform/aws/*.tf; git -c user.name=t -c user.email=t@t commit -qam normalise; cd - >/dev/null
node tests/fake_llm.mjs 8799 & L=$!
trap 'rc=$?; kill $L 2>/dev/null || true; if [ $rc != 0 ]; then echo "--- run1 tail"; tail -40 $W/run1.txt 2>/dev/null || true; echo "--- run2 tail"; tail -40 $W/run2.txt 2>/dev/null || true; fi' EXIT; sleep 1
export NO_PROXY=127.0.0.1 GEMINI_API_KEY=test NS_TRIAGE_BASE=http://127.0.0.1:8799 NS_TIRION=$PWD/tests/fake_tirion.sh FAKE_CHEAT=1 FAKE_SLEEP=20
ARGS="--repo $W/repo --module terraform/aws --work $W/night --checks CKV_AWS_18,CKV_AWS_16 --max-units 6"
node --no-warnings src/night.mjs $ARGS > $W/run1.txt 2>&1 & P=$!
for i in $(seq 1 120); do grep -q '"attempt":2' $W/night/run-log.jsonl 2>/dev/null && break; sleep 2; done
sleep 3; kill -9 $P 2>/dev/null || { echo "night.mjs died before the kill"; exit 1; }; sleep 2
node --no-warnings src/night.mjs $ARGS > $W/run2.txt 2>&1
grep -q '"kind":"recover"' $W/night/run-log.jsonl || { echo "no recover event"; exit 1; }
V=$(grep -c '"outcome":"VERIFIED"' $W/night/run-log.jsonl); [ "$V" -ge 2 ] || { echo "verified=$V"; exit 1; }
grep -q '"check":"CKV_AWS_16".*"outcome":"PROPOSE"' $W/night/run-log.jsonl || { echo "RDS not PROPOSE"; exit 1; }
D=$(git -C $W/repo log --format=%B --all | grep NightShift-Fingerprint | sort | uniq -d | wc -l); [ "$D" = 0 ] || { echo "duplicate commits"; exit 1; }
python3 -I scripts/verify_log.py $W/night/run-log.jsonl
echo ACCEPT_T7_OK

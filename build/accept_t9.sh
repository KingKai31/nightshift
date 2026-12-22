#!/usr/bin/env bash
# Two targets, fake Tirion that reports quota exhaustion on the primary model only.
set -euo pipefail; cd "$(dirname "$0")/.."; TG=${TG:-$HOME/ns/terragoat}
W=$(mktemp -d); for r in a b; do git clone -q "$TG" $W/$r; (cd $W/$r; sed -i -E 's/type(\s*)=(\s*)"(string|list|map)"/type\1=\2\3/' terraform/aws/*.tf; git -c user.name=t -c user.email=t@t commit -qam n); done
printf '[{"repo":"%s","module":"terraform/aws"},{"repo":"%s","module":"terraform/aws"}]' $W/a $W/b > $W/targets.json
node tests/fake_llm.mjs 8798 & L=$!; trap 'kill $L 2>/dev/null' EXIT; sleep 1
export NO_PROXY=127.0.0.1 GEMINI_API_KEY=test NS_TRIAGE_BASE=http://127.0.0.1:8798 NS_TIRION=$PWD/tests/fake_tirion.sh FAKE_QUOTA_MODEL=primary NS_TIRION_MODEL=primary NS_TIRION_MODEL_FALLBACK=backup
node --no-warnings src/night.mjs --targets $W/targets.json --work $W/night --checks CKV_AWS_18 --max-units 2 --min-interval 2 > $W/out.txt 2>&1
grep -q '"kind":"quota_exhausted"' $W/night/run-log.jsonl || { echo "no quota event"; exit 1; }
grep -q '"kind":"wait"' $W/night/run-log.jsonl || { echo "no wait event"; exit 1; }
[ "$(grep -c '"outcome":"VERIFIED"' $W/night/run-log.jsonl)" -ge 2 ] || { echo "fallback did not verify"; exit 1; }
for r in a b; do git -C $W/$r branch --list 'nightshift/*' | grep -q . || { echo "no night branch in $r"; exit 1; }; done
echo ACCEPT_T9_OK

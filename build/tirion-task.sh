#!/usr/bin/env bash
# Run one Tirion build task headless and commit its work with a receipt.
# Usage: build/tirion-task.sh T1   (needs NS_TIRION, provider env; run from repo root)
set -euo pipefail
T=$1; ROOT=$(git rev-parse --show-toplevel); cd "$ROOT"
SPEC=$(awk -v t="## $T " 'index($0,t)==1{p=1;print;next} /^## T[0-9]/{p=0} p' build/TIRION-TASKS.md)
[ -n "$SPEC" ] || { echo "no task $T"; exit 2; }
RULES=$(awk '/^Rules for every task/{print;exit}' build/TIRION-TASKS.md)
ACCEPT=$(echo "$SPEC" | sed -n 's/^Accept: `\(.*\)`.*/\1/p')
SID="build-$T-$(date -u +%Y%m%dT%H%M%S)"; mkdir -p build/receipts
for try in 1 2 3; do
  PROMPT="$RULES

$SPEC
$( [ $try -gt 1 ] && printf '\nThe acceptance command failed last time. Output tail:\n%s\nFix the code so it passes.' "$(tail -c 3000 build/receipts/$SID.accept.txt)" || true)"
  timeout -k 10 1260 "${NS_TIRION:-tirion}" ${NS_TIRION_PROVIDER:+--build-provider-profile $NS_TIRION_PROVIDER} ${NS_TIRION_MODEL:+--build-base-model $NS_TIRION_MODEL} \
    -C "$ROOT" --prompt "$PROMPT" --format result-json --result-file "build/receipts/$SID-$try.json" \
    --prompt-permission-mode fail-on-ask --shell-sandbox required --no-subagents --max-model-requests 60 --timeout 1200 \
    --deny-tool webfetch --deny-tool shell --deny-tool write_stdin --deny-tool 'cargo_*' --session-id "$SID-$try" || true
  if env -u GEMINI_API_KEY timeout -k 10 900 bash -c "$ACCEPT" > "build/receipts/$SID.accept.txt" 2>&1; then OK=1; break; else OK=0; fi
done
[ "$OK" = 1 ] || { echo "$T: acceptance still failing after 3 tries; see build/receipts/$SID.accept.txt"; exit 1; }
PATCH=$(git diff -- . ':!build/receipts' | sha256sum | cut -d' ' -f1)
git add -A && git commit -q -m "$T by Tirion ($(${NS_TIRION:-tirion} --version | head -1))

Tirion-Session: $SID-$try
Patch-SHA256: $PATCH
Accept: $ACCEPT"
echo "$T committed: $(git rev-parse --short HEAD)"

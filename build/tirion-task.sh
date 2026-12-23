#!/usr/bin/env bash
# Run one Tirion build task headless and commit its work with a receipt.
# Usage: build/tirion-task.sh T1   (needs NS_TIRION, provider env; run from repo root)
set -euo pipefail
T=$1; ROOT=$(git rev-parse --show-toplevel); cd "$ROOT"
SPEC=$(awk -v t="## $T " 'index($0,t)==1{p=1;print;next} /^## T[0-9]/{p=0} p' build/TIRION-TASKS.md)
[ -n "$SPEC" ] || { echo "no task $T"; exit 2; }
RULES=$(awk '/^Rules for every task/{print;exit}' build/TIRION-TASKS.md)
ACCEPT=$(echo "$SPEC" | sed -n 's/^Accept: `\(.*\)`.*/\1/p')
FILES=$(echo "$SPEC" | sed -n 's/^Files: //p' | tr ',' ' ')
SID="build-$T-$(date -u +%Y%m%dT%H%M%S)"; mkdir -p build/receipts
for try in $(seq 1 "${NS_TRIES:-3}"); do
  [ $try -gt 1 ] && sleep ${NS_TRY_PAUSE:-90}  # free-tier tokens-per-minute window
  PROMPT="$RULES

$SPEC
$( [ $try -gt 1 ] && printf '\nThe acceptance command failed last time. Output tail:\n%s\nFix the code so it passes.' "$(tail -c 3000 build/receipts/$SID.accept.txt)" || true)"
  timeout -k 10 1260 "${NS_TIRION:-tirion}" ${NS_TIRION_PROVIDER:+--build-provider-profile $NS_TIRION_PROVIDER} ${NS_TIRION_MODEL:+--build-base-model $NS_TIRION_MODEL} \
    -C "$ROOT" --prompt "$PROMPT" --format result-json --result-file "build/receipts/$SID-$try.json" \
    --prompt-permission-mode fail-on-ask --shell-sandbox required --no-subagents --max-model-requests 40 --timeout 1200 \
    --deny-tool webfetch --deny-tool shell --deny-tool write_stdin --deny-tool 'cargo_*' --session-id "$SID-$try" || true
  # scope guard: anything outside Files: is reverted and counts as a failed try
  OUT=$(git status --porcelain --untracked-files=all | awk '{print $2}' | grep -v '^build/receipts/' | while read -r p; do ok=0; for f in $FILES; do case "$p" in "$f"|"$f"*) ok=1;; esac; done; [ $ok = 1 ] || echo "$p"; done || true)
  if [ -n "$OUT" ]; then echo "$OUT" | while read -r p; do git checkout -q -- "$p" 2>/dev/null || rm -rf -- "$p"; done; echo "scope violation: $OUT" > "build/receipts/$SID.accept.txt"; OK=0; continue; fi
  if env -u GEMINI_API_KEY timeout -k 10 900 bash -c "$ACCEPT" > "build/receipts/$SID.accept.txt" 2>&1; then OK=1; break; else OK=0; fi
done
[ "$OK" = 1 ] || { echo "$T: acceptance still failing after 3 tries; see build/receipts/$SID.accept.txt"; exit 1; }
git add -A
PATCH=$(git diff --cached -- . ':!build/receipts' | sha256sum | cut -d' ' -f1)  # staged, so new files count (fixed 22 Dec: T1,T3a,T3b,T4,T5,T7a,T8 carry the empty-diff hash e3b0c442...)
git commit -q -m "$T by Tirion ($(${NS_TIRION:-tirion} --version | head -1))

Tirion-Session: $SID-$try
Patch-SHA256: $PATCH
Accept: $ACCEPT"
echo "$T committed: $(git rev-parse --short HEAD)"

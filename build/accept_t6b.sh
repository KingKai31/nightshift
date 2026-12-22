#!/usr/bin/env bash
# T6b: fixer passes provider/model flags and the safety rules to Tirion.
set -euo pipefail; cd "$(dirname "$0")/.."
W=$(mktemp -d); printf '#!/usr/bin/env bash\nprintf "%%s\\n" "$@" > %s/args.txt\nexit 0\n' "$W" > $W/stub.sh; chmod +x $W/stub.sh
NS_TIRION=$W/stub.sh NS_TIRION_PROVIDER=google NS_TIRION_MODEL=gemini-x node --input-type=module -e "
import { buildPrompt, runTirion } from './src/fixer.mjs';
const p = buildPrompt({ file: 's3.tf', check: 'CKV_AWS_18', resource: 'aws_s3_bucket.d' }, 'why', ['old failure']);
await runTirion({ worktree: '$W', prompt: p, sessionId: 's1', resultFile: '$W/r.json', timeoutSec: 5 });"
A=$W/args.txt
grep -qx -- --build-provider-profile $A && grep -qx google $A || { echo "no provider flag"; exit 1; }
grep -qx -- --build-base-model $A && grep -qx gemini-x $A || { echo "no model flag"; exit 1; }
P=$(cat $A)
for w in "skip" "count = 0" "lifecycle" "only" "ESCALATE" "old failure"; do echo "$P" | grep -qi -- "$w" || { echo "prompt lacks: $w"; exit 1; }; done
echo ACCEPT_T6B_OK

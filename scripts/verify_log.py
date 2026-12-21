#!/usr/bin/env python3
"""Check a NightShift hash-chained run log. Tamper-evident: shows no line was edited or removed
after it was written (given the published head hash); it does not prove the work was real."""
import hashlib, json, sys
prev, n = "0" * 64, 0
for i, line in enumerate(open(sys.argv[1])):
    rec = json.loads(line); h = rec.pop("hash")
    if rec["prev"] != prev or rec["seq"] != i:
        sys.exit(f"BROKEN at line {i+1}: prev/seq mismatch")
    calc = hashlib.sha256(json.dumps(rec, separators=(",", ":"), ensure_ascii=False).encode()).hexdigest()
    if calc != h:
        sys.exit(f"BROKEN at line {i+1}: hash mismatch")
    prev, n = h, n + 1
first = json.loads(open(sys.argv[1]).readline())
print(f"OK {n} records, head {prev}, first {first['at']}, last {rec['at']}")

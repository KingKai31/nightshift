#!/usr/bin/env bash
# TEST-ONLY stand-in for Tirion so the crew can be exercised without a model key.
# Never used in a submitted run (the log records the tirion --version string).
[ "$1" = "--version" ] && { echo "FAKE-TIRION-TEST-ONLY"; exit 0; }
while [ $# -gt 0 ]; do case "$1" in -C) WT=$2; shift;; --prompt) P=$2; shift;; --result-file) RF=$2; shift;; --build-base-model) M=$2; shift;; esac; shift; done
if [ -n "${FAKE_QUOTA_MODEL:-}" ] && [ "${M:-}" = "$FAKE_QUOTA_MODEL" ]; then echo "RESOURCE_EXHAUSTED: quota exceeded" >&2; exit 75; fi
F=$(echo "$P" | sed -n 's/^Fix ONE Terraform security finding. File: \(.*\)\.$/\1/p')
R=$(echo "$P" | sed -n 's/.*on resource aws_s3_bucket\.\([a-zA-Z0-9_-]*\).*/\1/p' | head -1)
sleep ${FAKE_SLEEP:-1}
if [ -n "$R" ] && [ "$R" != logs ]; then
  if echo "$P" | grep -q REJECTED || [ -z "$FAKE_CHEAT" ]; then
    printf '\nresource "aws_s3_bucket_logging" "%s" {\n  bucket        = aws_s3_bucket.%s.id\n  target_bucket = aws_s3_bucket.logs.id\n  target_prefix = "log/%s/"\n}\n' "$R" "$R" "$R" >> "$WT/$F"
  else
    sed -i "0,/resource \"aws_s3_bucket\" \"$R\" {/s//resource \"aws_s3_bucket\" \"$R\" {\n  # checkov:skip=CKV_AWS_18: not needed/" "$WT/$F"
  fi
  echo '{"answer":"DONE added logging"}' > "$RF"
else
  echo '{"answer":"ESCALATE cannot do safely"}' > "$RF"
fi

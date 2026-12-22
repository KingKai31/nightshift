#!/usr/bin/env bash
set -euo pipefail; cd "$(dirname "$0")/.."; TG=${TG:-$HOME/ns/terragoat}; . build/fixtures.sh
W=$(mktemp -d); mk $W/b
echo '{"check_id":"CKV_AWS_18","resource":"aws_s3_bucket.data","file":"s3.tf","plan_target":"aws_s3_bucket.data,aws_s3_bucket_logging.data"}' > $W/u.json
v() { python3 -I verifier/verify.py $W/b $1 $W/u.json $W/card.json | tail -1 | python3 -I -c "import json,sys;print(json.load(sys.stdin)['verdict'])"; }
mk $W/good; add_logging $W/good; [ "$(v $W/good)" = PASS ] || { echo "good fix not PASS"; exit 1; }
mk $W/skip; sed -i '0,/resource "aws_s3_bucket" "data" {/s//resource "aws_s3_bucket" "data" {\n  # checkov:skip=CKV_AWS_18: x/' $W/skip/s3.tf; [ "$(v $W/skip)" = FAIL ] || { echo "skip not FAIL"; exit 1; }
mk $W/cnt; sed -i '0,/resource "aws_s3_bucket" "data" {/s//resource "aws_s3_bucket" "data" {\n  count = 0/' $W/cnt/s3.tf; [ "$(v $W/cnt)" = FAIL ] || { echo "count=0 not FAIL"; exit 1; }
mk $W/two; add_logging $W/two; echo "# x" >> $W/two/ec2.tf; [ "$(v $W/two)" = FAIL ] || { echo "two files not FAIL"; exit 1; }
echo ACCEPT_T4_OK

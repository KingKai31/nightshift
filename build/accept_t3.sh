#!/usr/bin/env bash
set -euo pipefail; cd "$(dirname "$0")/.."; TG=${TG:-$HOME/ns/terragoat}; . build/fixtures.sh
W=$(mktemp -d); mk $W/b; mk $W/a; add_logging $W/a; mk $W/r; sed -i 's/storage_encrypted *= *false/storage_encrypted = true/' $W/r/db-app.tf
python3 -I verifier/plan_evidence.py $W/b $W/a aws_s3_bucket.data,aws_s3_bucket_logging.data $W/c1.json
python3 -I -c "import json,sys;c=json.load(open('$W/c1.json'));assert c['class']=='SAFE_WITHIN_MODEL' and c['plan_summary']=={'create':1,'update':0,'delete':0},c"
python3 -I verifier/plan_evidence.py $W/b $W/r aws_db_instance.default $W/c2.json
python3 -I -c "import json;c=json.load(open('$W/c2.json'));assert c['class']=='REPLACEMENT_DETECTED',c"
echo ACCEPT_T3_OK

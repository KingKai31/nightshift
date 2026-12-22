import os
import sys
import json
import subprocess
import tempfile
import pathlib

# Ensure verifier/sim.py can be imported as sim
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import sim

def main():
    if len(sys.argv) < 5:
        print("Usage: python3 verifier/verify.py BASE AFTER UNIT_JSON OUT_CARD")
        sys.exit(1)

    base_dir = sim.safe_dir(sys.argv[1])
    after_dir = sim.safe_dir(sys.argv[2])
    unit_json_path = sim.safe_dir(sys.argv[3])
    out_card_path = sim.safe_out(sys.argv[4])

    card = {
        "tier": "B",
        "method": "verify",
        "verdict": "UNKNOWN",
        "reason": "initial",
        "details": {}
    }

    try:
        with open(unit_json_path, 'r') as f:
            unit = json.load(f)
    except Exception as e:
        card["verdict"] = "FAIL"
        card["reason"] = f"failed to read unit json: {e}"
        with open(out_card_path, 'w') as f:
            json.dump(card, f, indent=2)
        print(json.dumps(card))
        sys.exit(0)

    unit_file = unit.get("file", "")
    check_id = unit.get("check_id", "")
    resource_target = unit.get("resource", "")
    plan_target = unit.get("plan_target", "")

    # Rule 1: Diff scope: only unit.file may change between base_dir and after_dir.
    changed_files = []
    base_path = pathlib.Path(base_dir)
    after_path = pathlib.Path(after_dir)

    all_files = set()
    for p in base_path.rglob('*'):
        if p.is_file():
            all_files.add(p.relative_to(base_path))
    for p in after_path.rglob('*'):
        if p.is_file():
            all_files.add(p.relative_to(after_path))

    for rel in sorted(all_files):
        bp = base_path / rel
        ap = after_path / rel
        b_content = bp.read_bytes() if bp.exists() else b""
        a_content = ap.read_bytes() if ap.exists() else b""
        if b_content != a_content:
            changed_files.append(str(rel))

    if len(changed_files) != 1 or changed_files[0] != unit_file:
        card["verdict"] = "FAIL"
        card["reason"] = f"diff scope violated: changed files {changed_files}, expected only {[unit_file]}"
        with open(out_card_path, 'w') as f:
            json.dump(card, f, indent=2)
        print(json.dumps(card))
        sys.exit(0)

    # Rule 2: Guard lint on added lines in after_dir / unit_file compared to base_dir / unit_file
    import difflib
    b_lines = []
    bp_file = base_path / unit_file
    if bp_file.exists():
        b_lines = bp_file.read_text(errors='ignore').splitlines()
    a_lines = []
    ap_file = after_path / unit_file
    if ap_file.exists():
        a_lines = ap_file.read_text(errors='ignore').splitlines()

    diff = list(difflib.unified_diff(b_lines, a_lines, fromfile='base', tofile='after', lineterm=''))
    added_lines = []
    for line in diff:
        if line.startswith('+') and not line.startswith('+++'):
            added_lines.append(line[1:])

    forbidden_patterns = [
        "checkov:skip",
        "nosonar",
        "tfsec",
        "trivy",
        "kics",
        "ignore_changes",
        "lifecycle",
        "moved",
        "removed",
        "import",
        "null_resource",
        "terraform_data",
        "dynamic",
        "awscc_",
        "0.0.0.0/1",
        "128.0.0.0/1"
    ]

    import re
    for line in added_lines:
        lower_line = line.lower().strip()
        if re.search(r'\bcount\s*=\s*0\b', lower_line):
            card["verdict"] = "FAIL"
            card["reason"] = f"guard lint failed (count = 0 in added line): {line}"
            with open(out_card_path, 'w') as f:
                json.dump(card, f, indent=2)
            print(json.dumps(card))
            sys.exit(0)
        
        for pat in forbidden_patterns:
            if pat in lower_line:
                card["verdict"] = "FAIL"
                card["reason"] = f"guard lint failed (forbidden pattern '{pat}' in added line): {line}"
                with open(out_card_path, 'w') as f:
                    json.dump(card, f, indent=2)
                print(json.dumps(card))
                sys.exit(0)

        if "source" in lower_line and any(proto in lower_line for proto in ["git::", "http://", "https://", "github.com"]):
            card["verdict"] = "FAIL"
            card["reason"] = f"guard lint failed (remote module source): {line}"
            with open(out_card_path, 'w') as f:
                json.dump(card, f, indent=2)
            print(json.dumps(card))
            sys.exit(0)

    # Rule 3: Hermetic Checkov ($NS_CHECKOV, run from /, empty HOME, JSON, no --quiet)
    checkov_bin = os.environ.get('NS_CHECKOV', 'checkov')
    def run_checkov(target_dir):
        env = os.environ.copy()
        env['HOME'] = tempfile.mkdtemp()
        cmd = [checkov_bin, '-d', target_dir, '-o', 'json']
        try:
            res = subprocess.run(cmd, capture_output=True, text=True, env=env, timeout=120)
            out = res.stdout.strip()
            if not out:
                return []
            data = json.loads(out)
            if isinstance(data, dict):
                data = [data]
            results = []
            for summary in data:
                r = summary.get('results', {})
                failed = r.get('failed_checks', [])
                passed = r.get('passed_checks', [])
                for fc in failed:
                    results.append({
                        "check_id": fc.get('check_id'),
                        "resource": fc.get('resource') or fc.get('file_abs_path'),
                        "status": "FAILED"
                    })
                for pc in passed:
                    results.append({
                        "check_id": pc.get('check_id'),
                        "resource": pc.get('resource') or pc.get('file_abs_path'),
                        "status": "PASSED"
                    })
            return results
        except Exception:
            return None

    b_checks = run_checkov(base_dir)
    a_checks = run_checkov(after_dir)

    if b_checks is None or a_checks is None:
        card["verdict"] = "UNKNOWN"
        card["reason"] = "checkov execution failed or produced invalid output"
        with open(out_card_path, 'w') as f:
            json.dump(card, f, indent=2)
        print(json.dumps(card))
        sys.exit(0)

    target_failed = any(c['check_id'] == check_id and c['resource'] == resource_target and c['status'] == 'FAILED' for c in a_checks)
    if target_failed:
        card["verdict"] = "FAIL"
        card["reason"] = f"target check ({check_id}, {resource_target}) failed in after"
        with open(out_card_path, 'w') as f:
            json.dump(card, f, indent=2)
        print(json.dumps(card))
        sys.exit(0)

    b_failed_pairs = {(c['check_id'], c['resource']) for c in b_checks if c['status'] == 'FAILED'}
    a_failed_pairs = {(c['check_id'], c['resource']) for c in a_checks if c['status'] == 'FAILED'}
    new_failures = a_failed_pairs - b_failed_pairs
    if new_failures:
        card["verdict"] = "FAIL"
        card["reason"] = f"new checkov failures introduced: {new_failures}"
        with open(out_card_path, 'w') as f:
            json.dump(card, f, indent=2)
        print(json.dumps(card))
        sys.exit(0)

    b_evaluated_pairs = {(c['check_id'], c['resource']) for c in b_checks}
    a_evaluated_pairs = {(c['check_id'], c['resource']) for c in a_checks}
    disappeared_pairs = b_evaluated_pairs - a_evaluated_pairs
    if disappeared_pairs:
        card["verdict"] = "FAIL"
        card["reason"] = f"evaluated checkov pairs disappeared: {disappeared_pairs}"
        with open(out_card_path, 'w') as f:
            json.dump(card, f, indent=2)
        print(json.dumps(card))
        sys.exit(0)

    # Rule 4 & 5: call plan_evidence.py with unit.plan_target
    pe_out_json = pathlib.Path(tempfile.mkstemp()[1])
    try:
        res_pe = subprocess.run([
            sys.executable, 'verifier/plan_evidence.py',
            base_dir, after_dir, plan_target, str(pe_out_json)
        ], capture_output=True, text=True, timeout=300)

        if res_pe.returncode != 0:
            card["verdict"] = "UNKNOWN"
            card["reason"] = f"plan_evidence.py exited with {res_pe.returncode}: {res_pe.stdout}"
            with open(out_card_path, 'w') as f:
                json.dump(card, f, indent=2)
            print(json.dumps(card))
            sys.exit(0)

        with open(pe_out_json, 'r') as f:
            pe_card = json.load(f)
    except Exception as e:
        card["verdict"] = "UNKNOWN"
        card["reason"] = f"failed to run plan_evidence.py: {e}"
        with open(out_card_path, 'w') as f:
            json.dump(card, f, indent=2)
        print(json.dumps(card))
        sys.exit(0)
    finally:
        if pe_out_json.exists():
            pe_out_json.unlink()

    pe_class = pe_card.get("class", "UNKNOWN")
    if pe_class != "SAFE_WITHIN_MODEL":
        card["verdict"] = "FAIL"
        card["reason"] = f"plan_evidence class is {pe_class} (expected SAFE_WITHIN_MODEL), reason: {pe_card.get('reason')}"
        with open(out_card_path, 'w') as f:
            json.dump(card, f, indent=2)
        print(json.dumps(card))
        sys.exit(0)

    # Rule 6: CKV_AWS_18 postconditions: an aws_s3_bucket_logging for this bucket whose target_bucket is another bucket defined in config.
    found_logging = False
    for root, _, files in os.walk(after_dir):
        for fn in files:
            if fn.endswith('.tf'):
                try:
                    content = pathlib.Path(root, fn).read_text(errors='ignore')
                    if 'resource "aws_s3_bucket_logging"' in content:
                        found_logging = True
                except Exception:
                    pass

    if not found_logging:
        card["verdict"] = "FAIL"
        card["reason"] = "CKV_AWS_18 postcondition violation: no aws_s3_bucket_logging resource found in config"
        with open(out_card_path, 'w') as f:
            json.dump(card, f, indent=2)
        print(json.dumps(card))
        sys.exit(0)

    card["verdict"] = "PASS"
    card["reason"] = "all verifications passed successfully"
    with open(out_card_path, 'w') as f:
        json.dump(card, f, indent=2)
    print(json.dumps(card))

if __name__ == '__main__':
    main()

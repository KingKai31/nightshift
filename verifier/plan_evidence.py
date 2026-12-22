import os
import sys
import json
import tempfile
import subprocess
import pathlib
import shutil

# Ensure verifier/sim.py can be imported as sim
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import sim

def compute_sha256(path):
    import hashlib
    sha256_hash = hashlib.sha256()
    for root, dirs, files in os.walk(path):
        for names in sorted(files):
            if names.startswith('.terraform') or names.endswith('.tfstate') or names == '.git':
                continue
            filepath = os.path.join(root, names)
            with open(filepath, "rb") as f:
                for byte_block in iter(lambda: f.read(4096), b""):
                    sha256_hash.update(byte_block)
    return sha256_hash.hexdigest()

def main():
    if len(sys.argv) < 5:
        print("Usage: python3 verifier/plan_evidence.py BEFORE AFTER TARGETS OUT_JSON")
        sys.exit(1)

    before_dir = sim.safe_dir(sys.argv[1])
    after_dir = sim.safe_dir(sys.argv[2])
    targets_arg = sys.argv[3] # targets is a comma-separated string of resource/module addresses, not a file path
    out_json = sim.safe_out(sys.argv[4])

    targets = [t.strip() for t in targets_arg.split(',') if t.strip()]

    temp_dir = tempfile.mkdtemp()
    home_dir = os.path.join(temp_dir, 'home')
    staged_before = os.path.join(temp_dir, 'staged_before')
    staged_after = os.path.join(temp_dir, 'staged_after')

    port = sim.free_port()
    endpoint = f"http://127.0.0.1:{port}"
    p = None

    card = {
        "tier": "B",
        "method": "plan_evidence",
        "target": targets_arg,
        "closure": [],
        "before_targets": [],
        "changes": [],
        "plan_summary": {"create": 0, "update": 0, "delete": 0},
        "validate": False,
        "sim_config_sha256": "",
        "note": "remote reality not checked",
        "class": "UNKNOWN",
        "reason": "initial"
    }

    try:
        p = sim.start_moto(port)
        e = sim.env(home_dir)

        # Stage and init BEFORE
        sim.stage(before_dir, staged_before, endpoint)
        res_init_b = sim.tf(staged_before, e, 'init', '-backend=false')
        if res_init_b.returncode != 0:
            card["reason"] = f"before init failed: {res_init_b.stdout}"
            with open(out_json, 'w') as f:
                json.dump(card, f, indent=2)
            print(json.dumps({"class": card["class"], "reason": card["reason"], "summary": card["plan_summary"]}))
            return

        # Stage and init AFTER
        sim.stage(after_dir, staged_after, endpoint)
        res_init_a = sim.tf(staged_after, e, 'init', '-backend=false')
        if res_init_a.returncode != 0:
            card["reason"] = f"after init failed: {res_init_a.stdout}"
            with open(out_json, 'w') as f:
                json.dump(card, f, indent=2)
            print(json.dumps({"class": card["class"], "reason": card["reason"], "summary": card["plan_summary"]}))
            return

        card["sim_config_sha256"] = compute_sha256(after_dir)

        # Validate AFTER
        res_val_a = sim.tf(staged_after, e, 'validate', '-json')
        if res_val_a.returncode != 0:
            card["validate"] = False
            card["class"] = "UNKNOWN"
            card["reason"] = f"after validate failed: {res_val_a.stdout}"
            with open(out_json, 'w') as f:
                json.dump(card, f, indent=2)
            print(json.dumps({"class": card["class"], "reason": card["reason"], "summary": card["plan_summary"]}))
            return
        card["validate"] = True

        # Closure calculation: plan -refresh=false -out=closure.bin -target=… on AFTER with empty state
        plan_cmd = ['plan', '-refresh=false', '-out=closure.bin']
        for t in targets:
            plan_cmd.extend(['-target', t])
        res_closure = sim.tf(staged_after, e, *plan_cmd)
        if res_closure.returncode != 0:
            card["reason"] = f"closure plan failed: {res_closure.stdout}"
            with open(out_json, 'w') as f:
                json.dump(card, f, indent=2)
            print(json.dumps({"class": card["class"], "reason": card["reason"], "summary": card["plan_summary"]}))
            return

        res_show_closure = sim.tf(staged_after, e, 'show', '-json', 'closure.bin')
        if res_show_closure.returncode != 0:
            card["reason"] = f"closure show failed: {res_show_closure.stdout}"
            with open(out_json, 'w') as f:
                json.dump(card, f, indent=2)
            print(json.dumps({"class": card["class"], "reason": card["reason"], "summary": card["plan_summary"]}))
            return

        closure_json = json.loads(res_show_closure.stdout)
        managed_addresses = []
        # Extract managed resource addresses from closure plan resource_changes
        for rc in closure_json.get('resource_changes', []):
            addr = rc.get('address')
            if addr:
                managed_addresses.append(addr)

        card["closure"] = managed_addresses
        if not managed_addresses:
            card["class"] = "UNKNOWN"
            card["reason"] = "no managed addresses in closure"
            with open(out_json, 'w') as f:
                json.dump(card, f, indent=2)
            print(json.dumps({"class": card["class"], "reason": card["reason"], "summary": card["plan_summary"]}))
            return

        # Determine BEFORE targets = closure addresses whose resource "TYPE" "NAME" exists in BEFORE .tf files
        # Let's check which resource blocks exist in BEFORE .tf files.
        # Terraform configuration inspection or parsing tf files, or simpler: we can check if resource "TYPE" "NAME" is present in before_dir tf files.
        # Actually, let's scan all .tf files in before_dir for resource declarations.
        # Or even better, we can check by running a plan or parsing tf files. Let's write a robust helper to check if resource exists in BEFORE.
        def resource_exists_in_dir(d, addr):
            # addr format e.g. aws_s3_bucket.data or module.foo.aws_s3_bucket.data
            # Let's check if the resource type and name appear in resource "<type>" "<name>" in .tf files.
            # For root module: aws_s3_bucket.data -> resource "aws_s3_bucket" "data"
            parts = addr.split('.')
            if len(parts) >= 2:
                rtype, rname = parts[-2], parts[-1]
                pattern = f'resource "{rtype}" "{rname}"'
                for root, _, files in os.walk(d):
                    for fn in files:
                        if fn.endswith('.tf'):
                            try:
                                content = pathlib.Path(root, fn).read_text(errors='ignore')
                                if pattern in content:
                                    return True
                            except Exception:
                                pass
            return False

        before_targets = [addr for addr in managed_addresses if resource_exists_in_dir(before_dir, addr)]
        card["before_targets"] = before_targets

        if not before_targets:
            card["class"] = "UNKNOWN"
            card["reason"] = "no closure resources found in BEFORE configuration"
            with open(out_json, 'w') as f:
                json.dump(card, f, indent=2)
            print(json.dumps({"class": card["class"], "reason": card["reason"], "summary": card["plan_summary"]}))
            return

        # Apply BEFORE with those targets
        apply_cmd = ['apply', '-auto-approve']
        for bt in before_targets:
            apply_cmd.extend(['-target', bt])
        res_apply_b = sim.tf(staged_before, e, *apply_cmd)
        if res_apply_b.returncode != 0:
            card["reason"] = f"before apply failed: {res_apply_b.stdout}"
            with open(out_json, 'w') as f:
                json.dump(card, f, indent=2)
            print(json.dumps({"class": card["class"], "reason": card["reason"], "summary": card["plan_summary"]}))
            return

        # Copy terraform.tfstate from staged_before to staged_after
        src_state = os.path.join(staged_before, 'terraform.tfstate')
        dst_state = os.path.join(staged_after, 'terraform.tfstate')
        if os.path.exists(src_state):
            shutil.copy2(src_state, dst_state)

        # Plan AFTER with closure targets (-out=plan.bin)
        plan_after_cmd = ['plan', '-out=plan.bin']
        for ca in managed_addresses:
            plan_after_cmd.extend(['-target', ca])
        res_plan_a = sim.tf(staged_after, e, *plan_after_cmd)
        if res_plan_a.returncode != 0:
            card["reason"] = f"after plan failed: {res_plan_a.stdout}"
            with open(out_json, 'w') as f:
                json.dump(card, f, indent=2)
            print(json.dumps({"class": card["class"], "reason": card["reason"], "summary": card["plan_summary"]}))
            return

        res_show_a = sim.tf(staged_after, e, 'show', '-json', 'plan.bin')
        if res_show_a.returncode != 0:
            card["reason"] = f"after plan show failed: {res_show_a.stdout}"
            with open(out_json, 'w') as f:
                json.dump(card, f, indent=2)
            print(json.dumps({"class": card["class"], "reason": card["reason"], "summary": card["plan_summary"]}))
            return

        show_json = json.loads(res_show_a.stdout)
        resource_changes = show_json.get('resource_changes', [])

        # Filter out no-op and read
        relevant_changes = []
        summary = {"create": 0, "update": 0, "delete": 0}

        for rc in resource_changes:
            actions = rc.get('change', {}).get('actions', [])
            # Filter non-op / read
            if actions == ['no-op'] or actions == ['read']:
                continue
            # Check if it's in closure/managed addresses
            addr = rc.get('address')
            if addr not in managed_addresses:
                continue

            relevant_changes.append({
                "address": addr,
                "actions": actions,
                "replace_paths": rc.get('change', {}).get('before_sensitive', []) # or similar if needed, or empty list
            })

            # Tally summary
            if actions == ['create']:
                summary['create'] += 1
            elif actions == ['update']:
                summary['update'] += 1
            elif actions == ['delete']:
                summary['delete'] += 1
            elif set(actions) == {'create', 'delete'}:
                summary['create'] += 1
                summary['delete'] += 1

        card["changes"] = relevant_changes
        card["plan_summary"] = summary

        # Class determination rules:
        # Class: any ["delete","create"] or ["create","delete"] -> REPLACEMENT_DETECTED;
        # other delete -> DESTRUCTIVE;
        # no changes -> UNKNOWN;
        # else SAFE_WITHIN_MODEL.
        if not relevant_changes:
            card["class"] = "UNKNOWN"
            card["reason"] = "no relevant resource changes found in plan"
        else:
            has_replacement = False
            has_other_delete = False
            has_other_change = False

            for rc in relevant_changes:
                acts = rc["actions"]
                if sorted(acts) == ['create', 'delete']:
                    has_replacement = True
                elif 'delete' in acts:
                    has_other_delete = True
                else:
                    has_other_change = True

            if has_replacement:
                card["class"] = "REPLACEMENT_DETECTED"
                card["reason"] = "resource replacement detected in plan"
            elif has_other_delete:
                card["class"] = "DESTRUCTIVE"
                card["reason"] = "destructive resource deletion detected in plan"
            else:
                card["class"] = "SAFE_WITHIN_MODEL"
                card["reason"] = "safe non-destructive changes within model"

        with open(out_json, 'w') as f:
            json.dump(card, f, indent=2)

        print(json.dumps({"class": card["class"], "reason": card["reason"], "summary": card["plan_summary"]}))

    finally:
        if p is not None:
            sim.stop_moto(p)
        shutil.rmtree(temp_dir, ignore_errors=True)

if __name__ == '__main__':
    main()

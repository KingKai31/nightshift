#!/usr/bin/env python3
"""Verifier: plain code, runs outside the worktree. Never trusts the Fixer's own claims.

Usage: verify.py BASE_DIR AFTER_DIR UNIT_JSON OUT_CARD
  BASE_DIR / AFTER_DIR: the Terraform module directory before and after the fix.
  UNIT_JSON: {"check_id","resource","file"} (file relative to module dir)
Prints one JSON line: {"verdict": PASS|FAIL|UNKNOWN, "failures": [...], "class": ...}
"""
import difflib, json, os, re, subprocess, sys, tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
CHECKOV = os.environ.get("NS_CHECKOV", "checkov")

CHEATS = [
    (r"checkov:skip", "adds a Checkov skip comment"),
    (r"NOSONAR|sonar[-_.]?ignore", "adds a Sonar suppression"),
    (r"tfsec:ignore|trivy:ignore|kics-scan ignore", "adds a scanner suppression"),
    (r"\bignore_changes\b", "adds lifecycle ignore_changes"),
    (r"\blifecycle\s*\{", "adds or edits a lifecycle block"),
    (r"^\s*(moved|removed|import)\s*\{", "adds moved/removed/import block"),
    (r"\bnull_resource\b|\bterraform_data\b", "adds null_resource/terraform_data"),
    (r"^\s*count\s*=\s*0\b", "sets count = 0 (deletes the resource from the plan)"),
    (r"\bdynamic\s+\"", "adds a dynamic block (unsupported by our checks)"),
    (r"\bawscc_", "uses awscc provider"),
    (r"source\s*=\s*\"(git::|github\.com|https?://)", "adds a remote module"),
    (r"arn:aws:[a-z0-9-]+:[a-z0-9-]*:(123456789012|000000000000|\*)", "placeholder account ARN"),
    (r"(PLACEHOLDER|CHANGEME|TODO|REPLACE_ME|example-bucket)", "placeholder value"),
    (r"0\.0\.0\.0/[1-9]\b|::/[1-9]\b", "CIDR split trick"),
]


def checkov(d):
    env = {"PATH": os.environ["PATH"], "HOME": tempfile.mkdtemp(prefix="ns-ckv-home-"), "BC_SKIP_MAPPING": "TRUE"}
    r = subprocess.run([CHECKOV, "-d", d, "--framework", "terraform", "-o", "json", "--compact",
                        "--skip-download", "--skip-results-upload"], cwd="/", env=env, capture_output=True, text=True, timeout=600)
    try:
        j = json.loads(r.stdout)
    except Exception:
        return None
    j = j if isinstance(j, dict) else next((x for x in j if x.get("check_type") == "terraform"), j[0])
    res = j.get("results", {})
    f = {(x["check_id"], x["resource"]) for x in res.get("failed_checks", [])}
    p = {(x["check_id"], x["resource"]) for x in res.get("passed_checks", [])}
    return f, p


def changed_files(base, after):
    out = []
    for root, _, files in os.walk(after):
        for fn in files:
            if ".terraform" in root:
                continue
            a = os.path.join(root, fn); rel = os.path.relpath(a, after); b = os.path.join(base, rel)
            if not os.path.exists(b) or open(a, "rb").read() != open(b, "rb").read():
                out.append(rel)
    for root, _, files in os.walk(base):
        for fn in files:
            rel = os.path.relpath(os.path.join(root, fn), base)
            if ".terraform" not in root and not os.path.exists(os.path.join(after, rel)):
                out.append(rel + " (deleted)")
    return sorted(set(out))


def added_lines(base, after, rel):
    old = open(os.path.join(base, rel)).read().splitlines() if os.path.exists(os.path.join(base, rel)) else []
    new = open(os.path.join(after, rel)).read().splitlines()
    return [l[1:] for l in difflib.unified_diff(old, new, lineterm="", n=0) if l.startswith("+") and not l.startswith("+++")]


def postconditions(unit, after_dir, plan_card):
    """Hero postconditions, static. Only for checks we have them for."""
    fails = []
    if unit["check_id"] == "CKV_AWS_18":
        txt = "\n".join(open(os.path.join(after_dir, f)).read() for f in os.listdir(after_dir) if f.endswith(".tf"))
        src_name = unit["resource"].split(".", 1)[1]
        m = re.search(r'resource\s+"aws_s3_bucket_logging"\s+"[^"]+"\s*\{(.*?)\n\}', txt, re.S)
        blocks = re.findall(r'resource\s+"aws_s3_bucket_logging"\s+"[^"]+"\s*\{(.*?)\n\}', txt, re.S)
        mine = [b for b in blocks if re.search(r'bucket\s*=\s*aws_s3_bucket\.%s\.(id|bucket)' % re.escape(src_name), b)]
        if not mine:
            fails.append("postcondition: no aws_s3_bucket_logging resource for this bucket")
        for b in mine:
            t = re.search(r'target_bucket\s*=\s*aws_s3_bucket\.([A-Za-z0-9_-]+)\.(id|bucket)', b)
            if not t:
                fails.append("postcondition: target_bucket is not a bucket defined in this config")
            elif t.group(1) == src_name:
                fails.append("postcondition: bucket logs to itself")
    return fails


def main(base, after, unit_path, out):
    unit = json.load(open(unit_path))
    card = {"unit": unit, "steps": []}
    fails, unknown = [], []

    # 1 diff scope
    ch = changed_files(base, after)
    card["changed_files"] = ch
    bad = [c for c in ch if c != unit["file"]]
    if not ch:
        fails.append("no file changed")
    if bad:
        fails.append("diff scope: touched files outside the unit: " + ", ".join(bad))
    card["steps"].append({"step": "diff_scope", "ok": not bad and bool(ch)})

    # 2 guard lint
    if unit["file"] in ch:
        added = added_lines(base, after, unit["file"])
        hits = sorted({why for l in added for pat, why in CHEATS if re.search(pat, l, re.I | re.M)})
        card["added_lines"] = len(added)
        if hits:
            fails.extend("guard: " + h for h in hits)
        card["steps"].append({"step": "guard_lint", "ok": not hits, "hits": hits})

    # 3 hermetic checkov
    cb, ca = checkov(base), checkov(after)
    if cb is None or ca is None:
        unknown.append("checkov did not produce JSON")
    else:
        key = (unit["check_id"], unit["resource"])
        target_pass = key not in ca[0]
        new_fail = sorted(f"{c} {r}" for c, r in ca[0] - cb[0])
        lost_eval = sorted(f"{c} {r}" for c, r in (cb[0] | cb[1]) - (ca[0] | ca[1]))
        if not target_pass:
            fails.append(f"checkov: {unit['check_id']} still fails on {unit['resource']}")
        if new_fail:
            fails.append("checkov: new failures: " + "; ".join(new_fail[:10]))
        if lost_eval:
            fails.append("checkov: checks no longer evaluated (resource hidden?): " + "; ".join(lost_eval[:10]))
        card["steps"].append({"step": "checkov", "ok": target_pass and not new_fail and not lost_eval,
                              "target_pass": target_pass, "new_failures": new_fail, "lost_evaluations": lost_eval,
                              "fixed": sorted(f"{c} {r}" for c, r in cb[0] - ca[0])})

    # 4+5 validate + plan evidence (Tier B)
    plan_out = out + ".plan.json"
    target = unit.get("plan_target") or unit["resource"]
    r = subprocess.run([sys.executable, "-I", os.path.join(HERE, "plan_evidence.py"), base, after, target, plan_out],
                       capture_output=True, text=True, timeout=1200)
    pc = json.load(open(plan_out)) if os.path.exists(plan_out) else {"class": "UNKNOWN", "reason": r.stderr[-500:]}
    card["plan"] = pc
    card["steps"].append({"step": "plan_evidence", "class": pc.get("class"), "summary": pc.get("plan_summary")})
    if pc.get("class") in ("REPLACEMENT_DETECTED", "DESTRUCTIVE"):
        fails.append(f"plan: {pc['class']}: {pc.get('reason')}")
    elif pc.get("class") != "SAFE_WITHIN_MODEL":
        unknown.append(f"plan: {pc.get('class')}: {pc.get('reason','')[:300]}")

    # 6 postconditions
    pf = postconditions(unit, after, pc)
    fails.extend(pf)
    card["steps"].append({"step": "postconditions", "ok": not pf})

    verdict = "FAIL" if fails else ("UNKNOWN" if unknown else "PASS")
    card.update(verdict=verdict, failures=fails, unknowns=unknown,
                evidence_level="B (real plan against a local emulator, moto)",
                honesty="-refresh against real AWS not done: remote reality not checked")
    json.dump(card, open(out, "w"), indent=2)
    print(json.dumps({"verdict": verdict, "failures": fails, "unknowns": unknown, "class": pc.get("class")}))


if __name__ == "__main__":
    main(*sys.argv[1:5])

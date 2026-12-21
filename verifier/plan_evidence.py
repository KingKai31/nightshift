#!/usr/bin/env python3
"""Tier B plan evidence: real Terraform plan against a local AWS emulator (moto).

Usage: plan_evidence.py BEFORE_DIR AFTER_DIR TARGET_ADDR OUT_JSON

The simulation config (provider endpoints, fake keys, provider mirror) lives here,
outside the target repo, and is copied into scratch dirs. The agent never sees it.
-refresh=false is NOT used: we apply BEFORE to moto, then plan AFTER against that state.
Remote reality (real AWS) is never checked; every card says so.
"""
import hashlib, json, os, shutil, socket, subprocess, sys, tempfile, time

HERE = os.path.dirname(os.path.abspath(__file__))
MIRROR = os.environ.get("NS_TF_MIRROR", os.path.expanduser("~/tfmirror"))
MOTO = os.environ.get("NS_MOTO", "moto_server")
DROP = {"providers.tf", "backend.tf", "versions.tf"}

SIM_TF = """
terraform {
  required_providers {
    aws = { source = "hashicorp/aws", version = "4.67.0" }
  }
}
provider "aws" {
  region                      = "us-east-1"
  access_key                  = "sim"
  secret_key                  = "sim"
  skip_credentials_validation = true
  skip_metadata_api_check     = true
  skip_requesting_account_id  = true
  s3_use_path_style           = true
  endpoints {
    s3 = "%(ep)s"
    ec2 = "%(ep)s"
    rds = "%(ep)s"
    kms = "%(ep)s"
    iam = "%(ep)s"
    sts = "%(ep)s"
    dynamodb = "%(ep)s"
    lambda = "%(ep)s"
    cloudwatchlogs = "%(ep)s"
    elb = "%(ep)s"
    ecr = "%(ep)s"
    eks = "%(ep)s"
  }
}
provider "aws" {
  alias                       = "plain_text_access_keys_provider"
  region                      = "us-west-1"
  access_key                  = "sim"
  secret_key                  = "sim"
  skip_credentials_validation = true
  skip_metadata_api_check     = true
  skip_requesting_account_id  = true
  s3_use_path_style           = true
  endpoints {
    s3 = "%(ep)s"
    ec2 = "%(ep)s"
    sts = "%(ep)s"
  }
}
"""

CLIRC = 'provider_installation {\n  filesystem_mirror {\n    path = "%s"\n  }\n  direct { exclude = ["*/*/*"] }\n}\n'


def free_port():
    s = socket.socket(); s.bind(("127.0.0.1", 0)); p = s.getsockname()[1]; s.close(); return p


def stage(src, dst, ep):
    shutil.copytree(src, dst, ignore=shutil.ignore_patterns(".terraform*", "*.tfstate*", ".git"))
    for f in os.listdir(dst):
        if f in DROP:
            os.remove(os.path.join(dst, f))
    with open(os.path.join(dst, "zz_nightshift_sim.tf"), "w") as fh:
        fh.write(SIM_TF % {"ep": ep})


def tf(cwd, env, *args, timeout=600):
    return subprocess.run(["terraform", *args], cwd=cwd, env=env, capture_output=True, text=True, timeout=timeout)


def exists_in(d, addr):
    import re
    parts = addr.split(".")
    if parts[0] == "module" or len(parts) < 2:
        return False
    rtype, name = parts[0], parts[1].split("[")[0]
    pat = re.compile(r'^resource\s+"%s"\s+"%s"' % (re.escape(rtype), re.escape(name)), re.M)
    return any(pat.search(open(os.path.join(d, f)).read()) for f in os.listdir(d) if f.endswith(".tf"))


def sha_dir(d):
    h = hashlib.sha256()
    for root, _, files in sorted(os.walk(d)):
        for f in sorted(files):
            if f.endswith(".tf"):
                p = os.path.join(root, f); h.update(p[len(d):].encode()); h.update(open(p, "rb").read())
    return h.hexdigest()


def main(before, after, target, out):
    card = {"tier": "B", "method": "real plan against a local emulator (moto)", "target": target,
            "note": "remote reality not checked: plan is against emulator state, not your AWS account",
            "sim_config_sha256": hashlib.sha256(SIM_TF.encode()).hexdigest(), "terraform": None}
    work = tempfile.mkdtemp(prefix="ns-plan-")
    port = free_port(); ep = f"http://127.0.0.1:{port}"
    rc = os.path.join(work, "tf.rc"); open(rc, "w").write(CLIRC % MIRROR)
    env = {"PATH": os.environ["PATH"], "HOME": work, "TF_CLI_CONFIG_FILE": rc, "CHECKPOINT_DISABLE": "1",
           "TF_IN_AUTOMATION": "1", "TF_INPUT": "0", "AWS_EC2_METADATA_DISABLED": "true",
           "NO_PROXY": "127.0.0.1,localhost", "no_proxy": "127.0.0.1,localhost",
           "HTTPS_PROXY": "http://127.0.0.1:9", "HTTP_PROXY": "http://127.0.0.1:9"}
    moto = subprocess.Popen([MOTO, "-p", str(port)], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        for _ in range(50):
            try:
                socket.create_connection(("127.0.0.1", port), 0.2).close(); break
            except OSError:
                time.sleep(0.2)
        b, a = os.path.join(work, "before"), os.path.join(work, "after")
        stage(before, b, ep); stage(after, a, ep)
        card["after_sha256"] = sha_dir(a)
        card["terraform"] = tf(b, env, "version", "-json").stdout and json.loads(tf(b, env, "version", "-json").stdout)
        for d in (b, a):
            r = tf(d, env, "init", "-backend=false", "-no-color")
            if r.returncode:
                return finish(card, out, "UNKNOWN", "init failed: " + r.stderr[-800:])
        # dependency closure of the target, taken from AFTER config on empty state
        targets = [t for t in target.split(",") if t]
        r = tf(a, env, "plan", "-no-color", "-refresh=false", "-out=closure.bin", *[f"-target={t}" for t in targets])
        if r.returncode:
            return finish(card, out, "UNKNOWN", "closure plan failed: " + (r.stderr or r.stdout)[-800:])
        cj = json.loads(tf(a, env, "show", "-json", "closure.bin").stdout)
        os.remove(os.path.join(a, "closure.bin"))
        closure = sorted({c["address"] for c in cj.get("resource_changes", []) if c.get("mode") == "managed"})
        existing = [x for x in closure if exists_in(b, x)]
        card["closure"] = closure; card["before_targets"] = existing
        if not existing:
            return finish(card, out, "UNKNOWN", "nothing from the closure exists in BEFORE config")
        r = tf(a, env, "validate", "-json", "-no-color")
        vj = json.loads(r.stdout or "{}")
        card["validate"] = {"valid": vj.get("valid"), "errors": vj.get("error_count"), "warnings": vj.get("warning_count")}
        if not vj.get("valid"):
            return finish(card, out, "UNKNOWN", "terraform validate failed on AFTER: " + json.dumps(vj.get("diagnostics", []))[:800])
        r = tf(b, env, "apply", "-auto-approve", "-no-color", *[f"-target={x}" for x in existing])
        if r.returncode:
            return finish(card, out, "UNKNOWN", "emulator could not build BEFORE state: " + (r.stderr or r.stdout)[-800:])
        shutil.copy(os.path.join(b, "terraform.tfstate"), os.path.join(a, "terraform.tfstate"))
        r = tf(a, env, "plan", "-no-color", "-out=plan.bin", *[f"-target={x}" for x in closure])
        if r.returncode:
            return finish(card, out, "UNKNOWN", "plan failed: " + (r.stderr or r.stdout)[-800:])
        pj = json.loads(tf(a, env, "show", "-json", "plan.bin").stdout)
        changes = []
        for rc_ in pj.get("resource_changes", []):
            acts = rc_["change"]["actions"]
            if acts == ["no-op"] or acts == ["read"]:
                continue
            changes.append({"address": rc_["address"], "actions": acts,
                            "replace_paths": rc_["change"].get("replace_paths")})
        card["changes"] = changes
        card["plan_summary"] = {k: sum(1 for c in changes if k in c["actions"]) for k in ("create", "update", "delete")}
        if any("delete" in c["actions"] for c in changes):
            cls = "REPLACEMENT_DETECTED" if any(c["actions"] in (["delete", "create"], ["create", "delete"]) for c in changes) else "DESTRUCTIVE"
            return finish(card, out, cls, "plan deletes or replaces a resource")
        if not changes:
            return finish(card, out, "UNKNOWN", "plan shows no change: fix had no effect in Terraform")
        return finish(card, out, "SAFE_WITHIN_MODEL", "no delete or replace in emulator plan")
    finally:
        moto.terminate()
        try:
            moto.wait(5)
        except Exception:
            moto.kill()
        shutil.rmtree(work, ignore_errors=True)


def finish(card, out, cls, reason):
    card["class"] = cls; card["reason"] = reason
    with open(out, "w") as fh:
        json.dump(card, fh, indent=2)
    print(json.dumps({"class": cls, "reason": reason[:300], "summary": card.get("plan_summary")}))
    return 0


if __name__ == "__main__":
    sys.exit(main(*sys.argv[1:5]))

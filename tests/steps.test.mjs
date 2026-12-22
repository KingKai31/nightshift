// Acceptance for T7b (written by Claude as spec). One unit through an Omega durable epoch with test stand-ins.
import test from "node:test";
import assert from "node:assert";
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
const TG = process.env.TG;
test("one unit: triage -> Tirion (stand-in) -> Verifier -> one commit, replay adds none", { skip: !TG, timeout: 900000 }, async () => {
  const { SqliteOmegaDurableTaskJournalStore, runOmegaDurableTaskEpoch } = await import("@future-agi/omega-core");
  const { openLedger } = await import("../src/ledger.mjs");
  const { unitSteps, STEP_IDS } = await import("../src/steps.mjs");
  const { ChainLog } = await import("../src/log.mjs");
  const W = fs.mkdtempSync(path.join(os.tmpdir(), "ns-steps-")), repo = path.join(W, "repo");
  execFileSync("git", ["clone", "-q", TG, repo]);
  execFileSync("bash", ["-c", `cd ${repo} && sed -i -E 's/type(\\s*)=(\\s*)"(string|list|map)"/type\\1=\\2\\3/' terraform/aws/*.tf && git -c user.name=t -c user.email=t@t commit -qam n`]);
  const base = execFileSync("git", ["-C", repo, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  const llm = spawn(process.execPath, ["tests/fake_llm.mjs", "8796"], { stdio: "ignore" });
  await new Promise((r) => setTimeout(r, 800));
  Object.assign(process.env, { NO_PROXY: "127.0.0.1", GEMINI_API_KEY: "test", NS_TRIAGE_BASE: "http://127.0.0.1:8796", NS_TIRION: path.resolve("tests/fake_tirion.sh"), FAKE_SLEEP: "1" });
  delete process.env.FAKE_CHEAT;
  try {
    const work = path.join(W, "night"); fs.mkdirSync(work);
    const ledger = openLedger(work), log = new ChainLog(path.join(work, "run-log.jsonl"));
    const unit = { fp: "abcdef0123456789", repo, module: "terraform/aws", check_id: "CKV_AWS_18", check_name: "S3 access logging", resource: "aws_s3_bucket.flowbucket", file: "ec2.tf", lines: "[271,288]" };
    ledger.addUnits([unit]);
    const ctx = { ledger, log, workDir: work, base, branch: "nightshift/test", verifyPy: path.resolve("verifier/verify.py") };
    const journal = await SqliteOmegaDurableTaskJournalStore.open(path.join(work, "j.sqlite"));
    const task = { taskId: "unit-" + unit.fp, epochId: "e1", journal };
    const r1 = await runOmegaDurableTaskEpoch({ ...task, steps: unitSteps(ctx, unit) });
    assert.strictEqual(r1.status, "succeeded", JSON.stringify(r1.steps.map((s) => [s.stepId, s.status, s.error])));
    assert.deepStrictEqual(r1.steps.map((s) => s.stepId), STEP_IDS);
    const count = () => execFileSync("git", ["-C", repo, "log", "--format=%B", "nightshift/test"], { encoding: "utf8" }).split("NightShift-Fingerprint: abcdef0123456789").length - 1;
    assert.strictEqual(count(), 1);
    await runOmegaDurableTaskEpoch({ ...task, epochId: "e2", steps: unitSteps(ctx, unit) });
    assert.strictEqual(count(), 1, "replay must not add a commit");
    const kinds = fs.readFileSync(path.join(work, "run-log.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l).kind);
    for (const k of ["triage", "handoff", "tirion_receipt", "verifier"]) assert.ok(kinds.includes(k), "missing log event " + k);
  } finally { llm.kill(); }
});

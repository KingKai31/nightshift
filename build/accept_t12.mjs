// Acceptance for T12: the Triage agent must really call the model through Omega's runAgent.
// Only a real call can return AUTOFIX (no key / errors give ESCALATE). Run: node --test build/accept_t12.mjs
import test from "node:test";
import assert from "node:assert";
import { spawn } from "node:child_process";
process.env.NO_PROXY = "127.0.0.1";
const srv = spawn(process.execPath, ["tests/fake_llm.mjs", "8797"], { stdio: "ignore" });
await new Promise((r) => setTimeout(r, 800));
const { runTriage } = await import("../src/triage.mjs");
const opts = { apiKey: "test", baseURL: "http://127.0.0.1:8797", model: "fake" };
test("S3 logging: model says AUTOFIX and policy keeps it", async () => {
  const r = await runTriage({ check: "CKV_AWS_18", resource: "aws_s3_bucket.data", file: "s3.tf", code: "resource {}" }, opts);
  assert.strictEqual(r.decision, "AUTOFIX", JSON.stringify(r));
});
test("RDS encryption: model says AUTOFIX, policy tightens to PROPOSE", async () => {
  const r = await runTriage({ check: "CKV_AWS_16", resource: "aws_db_instance.x", file: "db.tf", code: "resource {}" }, opts);
  assert.strictEqual(r.decision, "PROPOSE", JSON.stringify(r));
});
test.after(() => srv.kill());

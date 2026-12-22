// T7d acceptance (written by Claude, not Tirion). Needs TG = normalised TerraGoat clone. Never skips.
import test from "node:test";
import assert from "node:assert/strict";
import { scout } from "../src/ledger.mjs";

test("scout runs real checkov on TerraGoat", () => {
  const repo = process.env.TG;
  assert.ok(repo, "set TG to the TerraGoat clone");
  const units = scout({ repo, module: "terraform/aws", base: "x", checks: ["CKV_AWS_18"], checkov: process.env.NS_CHECKOV || "checkov" });
  assert.equal(units.length, 5);
  for (const u of units) {
    assert.match(u.fp, /^[0-9a-f]{16}$/);
    assert.equal(u.check_id, "CKV_AWS_18");
    assert.equal(u.repo, repo);
    assert.equal(u.module, "terraform/aws");
    assert.ok(!u.file.startsWith("/"));
    assert.match(u.resource, /^aws_s3_bucket\./);
    assert.equal(JSON.parse(u.lines).length, 2);
  }
  assert.equal(new Set(units.map((u) => u.fp)).size, 5);
  const again = scout({ repo, module: "terraform/aws", base: "x", checks: ["CKV_AWS_18"], checkov: process.env.NS_CHECKOV || "checkov" });
  assert.deepEqual(again.map((u) => u.fp).sort(), units.map((u) => u.fp).sort());
});

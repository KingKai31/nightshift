import test from "node:test";
import assert from "node:assert";
import { admit, ORDER } from "../src/policy.mjs";
const checks = ["CKV_AWS_18", "CKV_AWS_16", "CKV_AWS_3", "UNKNOWN_CHECK", "CKV_AWS_21"];
test("policy can only tighten, never loosen", () => {
  for (const c of checks) for (const p of [...ORDER, "garbage", undefined]) {
    const r = admit(c, p);
    assert.ok(ORDER.indexOf(r.final) >= ORDER.indexOf(r.table), `${c}/${p} looser than table`);
    if (ORDER.includes(p)) assert.ok(ORDER.indexOf(r.final) >= ORDER.indexOf(p), `${c}/${p} looser than agent`);
  }
});
test("unknown check escalates", () => assert.strictEqual(admit("CKV_NOPE", "AUTOFIX").final, "ESCALATE"));
test("RDS encryption never autofixed", () => assert.strictEqual(admit("CKV_AWS_16", "AUTOFIX").final, "PROPOSE"));

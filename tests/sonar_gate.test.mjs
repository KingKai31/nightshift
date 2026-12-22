// Acceptance for T18 (spec, no network): Sonar gate per candidate fix + Omega Gatekeeper agent.
import test from "node:test";
import assert from "node:assert";
import http from "node:http";
import { readSonar, sonarGatekeeper } from "../src/sonar.mjs";

const SHA = "a".repeat(40);
const fakeSonar = ({ gate = "OK", issues = [], sha = SHA, staleReads = 0, down = false } = {}) => {
  let reads = 0;
  return async (url) => {
    if (down) throw new Error("network down");
    const u = new URL(url), json = (o) => ({ ok: true, status: 200, json: async () => o });
    if (u.pathname.endsWith("/project_pull_requests/list")) {
      reads++;
      return json({ pullRequests: [{ key: "7", commit: { sha: reads <= staleReads ? "b".repeat(40) : sha } }] });
    }
    if (u.pathname.endsWith("/qualitygates/project_status")) return json({ projectStatus: { status: gate, conditions: [] } });
    if (u.pathname.endsWith("/issues/search")) return json({ total: issues.length, issues });
    throw new Error("unexpected url " + url);
  };
};
const issue = { rule: "terraform:S6258", component: "p:terraform/aws/s3.tf", line: 4, message: "Make sure logging is on" };
const base = { projectKey: "p", pr: "7", sha: SHA, waitSec: 2, pollSec: 0.01 };

// A model that first calls read_sonar, then answers with `decision`.
async function withModel(decision, fn, { broken = false } = {}) {
  const seen = [];
  const s = http.createServer((q, r) => {
    let b = ""; q.on("data", (d) => (b += d)); q.on("end", () => {
      if (broken) { r.writeHead(400, { "content-type": "application/json" }); return r.end('{"error":{"message":"bad"}}'); }
      const j = JSON.parse(b); seen.push(j);
      const hasTool = j.messages.some((m) => m.role === "tool");
      const message = hasTool ? { role: "assistant", content: JSON.stringify({ decision, reason: "agent reason" }) }
        : { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "read_sonar", arguments: "{}" } }] };
      if (message.tool_calls) message.tool_calls = message.tool_calls.map((t, index) => ({ index, ...t }));
      const chunk = (delta, finish_reason) => `data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", choices: [{ index: 0, delta, finish_reason }] })}\n\n`;
      r.writeHead(200, { "content-type": "text/event-stream" }); // Omega streams by default
      r.end(chunk(message, null) + chunk({}, hasTool ? "stop" : "tool_calls") + "data: [DONE]\n\n");
    });
  });
  await new Promise((ok) => s.listen(0, "127.0.0.1", ok));
  try { return await fn({ apiKey: "k", baseURL: `http://127.0.0.1:${s.address().port}`, model: "m" }, seen); } finally { s.closeAllConnections(); s.close(); }
}

test("readSonar waits until Sonar has analysed exactly this commit", async () => {
  const r = await readSonar({ ...base, fetch: fakeSonar({ staleReads: 3 }) });
  assert.deepStrictEqual([r.analysed, r.gate, r.sha], [true, "OK", SHA]);
});
test("stale analysis is never a pass", async () => {
  const r = await readSonar({ ...base, waitSec: 0.05, fetch: fakeSonar({ sha: "b".repeat(40) }) });
  assert.strictEqual(r.analysed, false); assert.strictEqual(r.gate, "NONE");
});
test("gate OK and agent MERGE -> PASS, and the agent really used its tool", async () => {
  await withModel("MERGE", async (llm, seen) => {
    const r = await sonarGatekeeper({ ...base, llm, fetch: fakeSonar() });
    assert.deepStrictEqual([r.status, r.agent.decision], ["PASS", "MERGE"], JSON.stringify(r));
    assert.ok(seen.some((j) => j.messages.some((m) => m.role === "tool")), "read_sonar was not called");
  });
});
test("agent can never override a red gate; issues become feedback for Tirion", async () => {
  await withModel("MERGE", async (llm) => {
    const r = await sonarGatekeeper({ ...base, llm, fetch: fakeSonar({ gate: "ERROR", issues: [issue] }) });
    assert.strictEqual(r.status, "FAIL");
    assert.match(r.failures.join("\n"), /S6258.*s3\.tf:4/);
  });
});
test("open issue on the PR fails even if the gate is OK", async () => {
  await withModel("MERGE", async (llm) => assert.strictEqual((await sonarGatekeeper({ ...base, llm, fetch: fakeSonar({ issues: [issue] }) })).status, "FAIL"));
});
test("agent may tighten: RETRY on a green gate -> FAIL with its reason", async () => {
  await withModel("RETRY", async (llm) => {
    const r = await sonarGatekeeper({ ...base, llm, fetch: fakeSonar() });
    assert.strictEqual(r.status, "FAIL", JSON.stringify(r)); assert.match(r.failures.join(), /agent reason/);
  });
});
test("no analysis or Sonar down -> UNKNOWN, never PASS", async () => {
  await withModel("MERGE", async (llm) => {
    assert.strictEqual((await sonarGatekeeper({ ...base, waitSec: 0.05, llm, fetch: fakeSonar({ sha: "b".repeat(40) }) })).status, "UNKNOWN");
    assert.strictEqual((await sonarGatekeeper({ ...base, waitSec: 0.05, llm, fetch: fakeSonar({ down: true }) })).status, "UNKNOWN");
  });
});
test("model down -> code decides alone from the gate, and says so", async () => {
  await withModel("MERGE", async (llm) => {
    const ok = await sonarGatekeeper({ ...base, llm, fetch: fakeSonar() });
    assert.strictEqual(ok.status, "PASS"); assert.strictEqual(ok.agent.decision, "NONE");
    assert.strictEqual((await sonarGatekeeper({ ...base, llm, fetch: fakeSonar({ gate: "ERROR" }) })).status, "FAIL");
  }, { broken: true });
});

// Triage: an Omega agent proposes a decision; the plain-code policy engine admits only equal-or-stricter.
import { runAgent, ChatCompletionsCompatibleProvider } from "@future-agi/omega-core";
import { admit, tableDecision } from "./policy.mjs";

const GEMINI_BASE = "https://generativelanguage.googleapis.com/v1beta/openai";

export function triageModel() {
  const key = process.env.NS_TRIAGE_KEY || process.env.GEMINI_API_KEY; // separate key so triage can use another free provider (e.g. Groq)
  if (!key) return null;
  const model = process.env.NS_TRIAGE_MODEL || "gemini-2.5-flash";
  return new ChatCompletionsCompatibleProvider({ id: `triage/${model}`, model, baseUrl: process.env.NS_TRIAGE_BASE || GEMINI_BASE, apiKey: key, totalTimeoutMs: 120_000 });
}

const INSTRUCTIONS = `You are the Triage agent of a night crew that fixes Terraform security findings.
For ONE finding, choose exactly one decision:
- AUTOFIX: safe to fix automatically tonight (in-place or a new standalone resource, no destroy, no new monthly bill, no owner decision). Reusing a resource that already exists in the module (e.g. sending S3 access logs to an existing log bucket) counts as AUTOFIX, not as a design choice. Do not ask questions the module already answers.
- PROPOSE: a fix exists but a human must decide (replacement, cost, migration, policy choice).
- ESCALATE: you are unsure or need information.
- REFUSE: the obvious fix is harmful.
Reply with ONLY a JSON object: {"decision": "...", "reason": "<one sentence>", "questions": ["..."]}.`;

function extractText(out) {
  if (!out) return "";
  if (typeof out === "string") return out;
  for (const k of ["output", "text", "finalOutput", "content", "answer"]) if (typeof out[k] === "string") return out[k];
  return JSON.stringify(out);
}

export async function triage(unit, snippet) {
  const model = triageModel();
  const t = tableDecision(unit.check_id);
  let proposed = "ESCALATE", reason = "triage agent unavailable (no model key)", questions = [], raw = null, agent = false;
  if (model) {
    try {
      const out = await runAgent(
        { name: "Triage", instructions: INSTRUCTIONS, model: model.id, tools: [] },
        `Finding: ${unit.check_id} (${unit.check_name || ""}) on ${unit.resource} in ${unit.file}.\nSonar rule: ${t.sonar || "unknown"}.\nResource block:\n${snippet.slice(0, 4000)}`,
        { providers: [model], maxTurns: 1 }
      );
      raw = extractText(out);
      const m = raw.match(/\{[\s\S]*\}/);
      const j = m ? JSON.parse(m[0]) : {};
      proposed = j.decision || "ESCALATE"; reason = j.reason || ""; questions = j.questions || []; agent = true;
    } catch (e) { reason = "triage agent error: " + String(e.message || e).slice(0, 300); }
  }
  const a = admit(unit.check_id, proposed);
  return { ...a, agentReason: reason, questions, agent, model: model?.id ?? null, raw: raw?.slice(0, 1500) ?? null };
}

// Reporter: numbers from the ledger (plain code). Prose summary is optional (Omega agent, later).
import fs from "node:fs";
import path from "node:path";
export function writeMorning({ db, W, BASE, BRANCH, log, versions }) {
  const units = db.prepare("SELECT * FROM units ORDER BY check_id, resource").all();
  const by = (s) => units.filter((u) => u.decision === s);
  const events = fs.readFileSync(path.join(W, "run-log.jsonl"), "utf8").trim().split("\n").map((l) => JSON.parse(l));
  const boots = events.filter((e) => e.kind === "boot").length;
  const recov = events.filter((e) => e.kind === "recover").length;
  const receipts = events.filter((e) => e.kind === "tirion_receipt");
  const tirionMs = receipts.reduce((a, e) => a + (e.data.ms || 0), 0);
  const verMs = 0;
  const first = events[0]?.at, last = events.at(-1)?.at;
  const card = (u) => { try { return JSON.parse(u.card || "{}"); } catch { return {}; } };
  const L = [];
  L.push(`# NightShift morning report`, ``, `- Night: ${first} → ${last} (UTC). Base ${BASE.slice(0, 12)}, branch \`${BRANCH}\`.`);
  L.push(`- Tools: ${versions.tirion}; ${versions.terraform}; Omega ${versions.omega}; Node ${versions.node}.`);
  L.push(`- Units attempted: ${units.filter((u) => u.decision).length} of ${units.length} found. Not reached: ${units.filter((u) => !u.decision).length}.`);
  L.push(`- VERIFIED (committed to night branch): **${by("VERIFIED").length}**. Rejected by Verifier after ${3} tries: ${by("REJECTED").length}. Tirion escalated: ${by("ESCALATED").length}.`);
  L.push(`- Proposed for a human (policy): ${by("PROPOSE").length}. Escalated by triage/policy: ${by("ESCALATE").length}. Refused: ${by("REFUSE").length}.`);
  L.push(`- Restarts survived: ${boots - 1}; units resumed from the Omega journal: ${recov}.`);
  L.push(`- Tirion calls: ${receipts.length}, total ${(tirionMs / 60000).toFixed(1)} min.`);
  L.push(`- Evidence level: Tier B = real Terraform plan against a local AWS emulator (moto). Remote reality not checked. Sonar status is tracked after merge, not claimed here.`, ``);
  L.push(`## Verified fixes`, ``, `| Check | Resource | Plan | Tries | Commit |`, `|---|---|---|---|---|`);
  for (const u of by("VERIFIED")) { const c = card(u); const w = c.attempts?.find((a) => a.verdict === "PASS"); L.push(`| ${u.check_id} | ${u.resource} | ${w?.class ?? "?"} | ${u.attempts} | ${u.commit_sha?.slice(0, 10)} |`); }
  L.push(``, `## Not shipped, with reasons`, ``);
  for (const u of units.filter((u) => u.decision && u.decision !== "VERIFIED")) {
    const c = card(u); const lastA = c.attempts?.at(-1);
    const why = u.decision === "REJECTED" ? (lastA?.failures || []).slice(0, 2).join("; ") : u.decision === "ESCALATED" ? lastA?.receipt?.answer?.slice(-200) : `${c.triage?.tableWhy ?? ""}${c.triage?.agentReason ? " | agent: " + c.triage.agentReason : ""}`;
    L.push(`- **${u.decision}** ${u.check_id} ${u.resource}: ${String(why || "").replace(/\n/g, " ").slice(0, 300)}`);
  }
  L.push(``, `Log: \`run-log.jsonl\` (hash-chained; check with \`scripts/verify_log.py\`). Head: ${log.prev}`);
  fs.writeFileSync(path.join(W, "MORNING.md"), L.join("\n") + "\n");
  log.write("morning_report", { verified: by("VERIFIED").length, attempted: units.filter((u) => u.decision).length });
}

// Policy engine: plain code. The Triage agent proposes; this admits only equal-or-stricter.
import fs from "node:fs";
const P = JSON.parse(fs.readFileSync(new URL("../policy/policy.json", import.meta.url)));
export const ORDER = P.order;
const rank = (d) => { const i = ORDER.indexOf(d); return i < 0 ? ORDER.indexOf("ESCALATE") : i; };
export function tableDecision(checkId) {
  const row = P.checks[checkId];
  return row ? { max: row.max, why: row.why, sonar: row.sonar ?? null } : { max: "ESCALATE", why: "check not in policy table", sonar: null };
}
// final = the stricter of the agent's proposal and the table's maximum. Never looser.
export function admit(checkId, proposed) {
  const t = tableDecision(checkId);
  const p = ORDER.includes(proposed) ? proposed : "ESCALATE";
  const final = rank(p) >= rank(t.max) ? p : t.max;
  return { final, table: t.max, proposed: p, tightened: final !== p, tableWhy: t.why };
}

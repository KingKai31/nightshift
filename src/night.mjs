#!/usr/bin/env node
// Night Lead: dispatch, boot recovery, fencing, budget. One Omega durable epoch per unit.
// Usage: node src/night.mjs --repo DIR --module terraform/aws --work DIR [--max-units N] [--hours H] [--checks CKV_AWS_18,...]
import { DatabaseSync } from "node:sqlite";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { SqliteOmegaDurableTaskJournalStore, runOmegaDurableTaskEpoch, planOmegaDurableTaskRecovery } from "@future-agi/omega-core";
import { ChainLog } from "./log.mjs";
import { triage } from "./triage.mjs";
import { tableDecision } from "./policy.mjs";
import { buildPrompt, runTirion, FIXER_MODE, sha256 } from "./fixer.mjs";
import { writeMorning } from "./reporter.mjs";

const argv = Object.fromEntries(process.argv.slice(2).reduce((a, x, i, all) => (x.startsWith("--") ? [...a, [x.slice(2), all[i + 1]?.startsWith("--") || all[i + 1] === undefined ? "1" : all[i + 1]]] : a), []));
const REPO = path.resolve(argv.repo), MODULE = argv.module || ".", W = path.resolve(argv.work || "./night");
const MAX_UNITS = Number(argv["max-units"] || 50), DEADLINE = Date.now() + Number(argv.hours || 6.5) * 3600_000;
const ONLY = argv.checks ? new Set(argv.checks.split(",")) : null;
const MAX_ATTEMPTS = 3;
const HERE = path.dirname(new URL(import.meta.url).pathname);
fs.mkdirSync(W, { recursive: true, mode: 0o700 });

const log = new ChainLog(path.join(W, "run-log.jsonl"));
const db = new DatabaseSync(path.join(W, "ledger.sqlite"));
db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;
CREATE TABLE IF NOT EXISTS run_lock(id INTEGER PRIMARY KEY CHECK(id=1), pid INT, generation INT DEFAULT 0, boot_at TEXT);
CREATE TABLE IF NOT EXISTS units(fp TEXT PRIMARY KEY, check_id TEXT, check_name TEXT, resource TEXT, file TEXT, lines TEXT,
  state TEXT DEFAULT 'NEW', decision TEXT, attempts INT DEFAULT 0, commit_sha TEXT, card TEXT, updated_at TEXT);
CREATE TABLE IF NOT EXISTS children(pid INT PRIMARY KEY, fp TEXT, generation INT, at TEXT);
CREATE TABLE IF NOT EXISTS meta(k TEXT PRIMARY KEY, v TEXT);`);
for (const f of fs.readdirSync(W)) if (/ledger|journal/.test(f)) fs.chmodSync(path.join(W, f), 0o600);
const journal = await SqliteOmegaDurableTaskJournalStore.open(path.join(W, "omega-journal.sqlite"));

const git = (cwd, ...a) => execFileSync("git", a, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  env: { ...process.env, GIT_AUTHOR_NAME: "nightshift-crew", GIT_AUTHOR_EMAIL: "nightshift@users.noreply.github.com", GIT_COMMITTER_NAME: "nightshift-crew", GIT_COMMITTER_EMAIL: "nightshift@users.noreply.github.com" } }).trim();
const gitRaw = (cwd, ...a) => execFileSync("git", a, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], maxBuffer: 1 << 26 });
const now = () => new Date().toISOString();
const meta = (k, v) => (v === undefined ? db.prepare("SELECT v FROM meta WHERE k=?").get(k)?.v : db.prepare("INSERT INTO meta(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v").run(k, String(v)));

// ---------- pacing + free-quota waits (a free model's daily cap must not end the night early) ----------
const MIN_INTERVAL_MS = Number(argv["min-interval"] || 0) * 60_000;   // min gap between units that call Tirion
const QUOTA_WAIT_MS = Number(process.env.NS_QUOTA_WAIT_MIN || 15) * 60_000;
const isQuota = (s) => /RESOURCE_EXHAUSTED|\b429\b|quota|rate.?limit|too many requests/i.test(s || "");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function idle(ms, why, fp) { // sleep in <=10 min slices, with a heartbeat so the log shows the crew is alive
  const until = Math.min(Date.now() + ms, DEADLINE);
  log.write(why, { fp, until: new Date(until).toISOString() });
  while (Date.now() < until) { await sleep(Math.min(600_000, until - Date.now())); if (Date.now() < until) log.write("heartbeat", { why, fp }); }
  return Date.now() < DEADLINE;
}

// ---------- boot: fencing + recovery ----------
const lock = db.prepare("SELECT * FROM run_lock WHERE id=1").get();
if (lock && lock.pid !== process.pid) { try { process.kill(lock.pid, 0); console.error("another Night Lead is alive:", lock.pid); process.exit(3); } catch {} }
db.prepare("INSERT INTO run_lock(id,pid,generation,boot_at) VALUES(1,?,1,?) ON CONFLICT(id) DO UPDATE SET pid=excluded.pid, generation=generation+1, boot_at=excluded.boot_at").run(process.pid, now());
const GEN = db.prepare("SELECT generation FROM run_lock WHERE id=1").get().generation;
const fenced = () => { const g = db.prepare("SELECT generation,pid FROM run_lock WHERE id=1").get(); if (g.generation !== GEN || g.pid !== process.pid) { log.write("fenced_out", { gen: GEN, now: g.generation }); process.exit(4); } };
let killedChildren = 0;
for (const c of db.prepare("SELECT * FROM children").all()) { try { process.kill(-c.pid, "SIGKILL"); killedChildren++; } catch {} }
db.exec("DELETE FROM children");
for (const f of ["index.lock", "HEAD.lock"]) fs.rmSync(path.join(REPO, ".git", f), { force: true });
git(REPO, "worktree", "prune");
const BASE = meta("base_sha") || git(REPO, "rev-parse", "HEAD"); meta("base_sha", BASE);
const NIGHT = meta("night_id") || now().slice(0, 16).replace(/[:T]/g, "-"); meta("night_id", NIGHT);
const BRANCH = `nightshift/night-${NIGHT}`;
const versions = { node: process.version, terraform: (spawnSync("terraform", ["version"], { encoding: "utf8" }).stdout || "").split("\n")[0],
  tirion: (spawnSync(process.env.NS_TIRION || "tirion", ["--version"], { encoding: "utf8" }).stdout || "").trim(), omega: "1.9.0" };
log.write("boot", { generation: GEN, killedChildren, repo: REPO, base: BASE, branch: BRANCH, module: MODULE, versions, fixerMode: FIXER_MODE });

// ---------- Scout ----------
function scout() {
  if (db.prepare("SELECT COUNT(*) n FROM units").get().n) return;
  const env = { PATH: process.env.PATH, HOME: fs.mkdtempSync("/tmp/ns-ckv-"), BC_SKIP_MAPPING: "TRUE" };
  const r = spawnSync(process.env.NS_CHECKOV || "checkov", ["-d", path.join(REPO, MODULE), "--framework", "terraform", "-o", "json", "--compact", "--quiet", "--skip-download"], { cwd: "/", env, encoding: "utf8", maxBuffer: 1 << 28 });
  let j = JSON.parse(r.stdout); j = Array.isArray(j) ? j.find((x) => x.check_type === "terraform") : j;
  const ins = db.prepare("INSERT OR IGNORE INTO units(fp,check_id,check_name,resource,file,lines,state,updated_at) VALUES(?,?,?,?,?,?,?,?)");
  let n = 0;
  for (const f of j.results.failed_checks) {
    if (ONLY && !ONLY.has(f.check_id)) continue;
    const file = f.file_path.replace(/^\//, "");
    const fp = sha256([f.check_id, f.resource, file, BASE].join("|")).slice(0, 16);
    ins.run(fp, f.check_id, f.check_name, f.resource, file, JSON.stringify(f.file_line_range), "NEW", now()); n++;
  }
  log.write("scout", { findings: j.results.failed_checks.length, units: n, filter: ONLY ? [...ONLY] : "all" });
}
scout();

// ---------- per-unit epoch ----------
const setUnit = (fp, fields) => { fenced(); const k = Object.keys(fields); db.prepare(`UPDATE units SET ${k.map((x) => x + "=?").join(",")}, updated_at=? WHERE fp=?`).run(...k.map((x) => fields[x]), now(), fp); };
let _mres; const moduleResources = () => _mres ??= fs.readdirSync(path.join(REPO, MODULE)).filter((f) => f.endsWith(".tf")).flatMap((f) => [...fs.readFileSync(path.join(REPO, MODULE, f), "utf8").matchAll(/^resource\s+"([^"]+)"\s+"([^"]+)"/gm)].map((m) => `${m[1]}.${m[2]}`)).join(", ");
const snippetOf = (u) => { const [a, b] = JSON.parse(u.lines); return fs.readFileSync(path.join(REPO, MODULE, u.file), "utf8").split("\n").slice(a - 1, b).join("\n"); };

function steps(u) {
  const wt = path.join(W, "wt", u.fp), unitDir = path.join(W, "units", u.fp);
  fs.mkdirSync(unitDir, { recursive: true });
  const t = tableDecision(u.check_id);
  const unit = { check_id: u.check_id, check_name: u.check_name, resource: u.resource, file: u.file, module: MODULE, sonar: t.sonar };
  const nb = path.join(W, "night-branch");
  const ensureNb = () => { if (!fs.existsSync(nb)) { git(REPO, "worktree", "prune"); git(REPO, "worktree", "add", "-q", "-B", BRANCH, nb, BASE); } };
  const resetWt = (start) => { fenced(); git(wt, "reset", "-q", "--hard", start); git(wt, "clean", "-qfdx"); };
  const attempt = (k) => ({ stepId: `attempt_${k}`, stepKind: "activity", handler: async ({ priorResults }) => {
    if (priorResults.triage.final !== "AUTOFIX") return { result: { skipped: "triage " + priorResults.triage.final } };
    const prev = [1, 2].filter((i) => i < k).map((i) => priorResults[`attempt_${i}`]);
    if (prev.some((p) => p?.verdict === "PASS" || p?.escalated || p?.skipped)) return { result: { skipped: "earlier attempt settled" } };
    if (Date.now() > DEADLINE) return { result: { skipped: "deadline" } };
    const feedback = prev.at(-1)?.failures || [];
    const start = priorResults.worktree.start;
    resetWt(start);
    const sessionId = `ns-${u.fp}-g${GEN}-a${k}`;
    const prompt = buildPrompt(unit, t.why, feedback);
    log.write("handoff", { from: k === 1 ? "Triage" : "Verifier", to: "Tirion", fp: u.fp, attempt: k, feedback });
    let res, diff;
    for (let r = 0; ; r++) {
      res = await runTirion({ worktree: wt, prompt, sessionId: r ? `${sessionId}-r${r}` : sessionId, resultFile: path.join(unitDir, `tirion-a${k}.json`), timeoutSec: Number(process.env.NS_TIRION_TIMEOUT || 600),
        onSpawn: (pid) => db.prepare("INSERT OR REPLACE INTO children(pid,fp,generation,at) VALUES(?,?,?,?)").run(pid, u.fp, GEN, now()) });
      db.exec("DELETE FROM children");
      fenced(); // a taken-over (old) Night Lead must not write after this point
      diff = gitRaw(wt, "diff", "--", ".");
      if (diff || res.exitCode === 0 || !isQuota(res.stderrTail + res.answer)) break;
      log.write("tirion_quota", { fp: u.fp, attempt: k, sessionId, exitCode: res.exitCode, stderrTail: res.stderrTail.slice(-200) });
      if (!(await idle(QUOTA_WAIT_MS, "quota_wait", u.fp))) return { result: { skipped: "deadline while waiting for free quota" } };
      resetWt(start);
    }
    const receipt = { sessionId, exitCode: res.exitCode, ms: res.ms, answer: res.answer.slice(-600), patchSha: sha256(diff), usage: res.result?.usage ?? res.result?.cost ?? null, stderrTail: res.stderrTail.slice(-400) };
    fs.writeFileSync(path.join(unitDir, `a${k}.diff`), diff);
    log.write("tirion_receipt", { fp: u.fp, attempt: k, ...receipt });
    if (/^\s*ESCALATE/m.test(res.answer) && !diff) return { result: { escalated: true, reason: res.answer.slice(-300), receipt } };
    if (res.exitCode !== 0 && !diff) return { result: { verdict: "FAIL", failures: [`Tirion exit ${res.exitCode}: ${res.stderrTail.slice(-300)}`], receipt } };
    // Verifier: plain code, outside the worktree
    const baseRoot = path.join(W, "base", start.slice(0, 12)), base = path.join(baseRoot, MODULE);
    if (!fs.existsSync(base)) { fs.mkdirSync(baseRoot, { recursive: true }); execFileSync("bash", ["-c", `git -C "${REPO}" archive ${start} "${MODULE}" | tar -x -C "${baseRoot}"`]); }
    fs.writeFileSync(path.join(unitDir, "unit.json"), JSON.stringify({ ...unit, plan_target: planTarget(u, wt, base) }));
    const v = spawnSync("python3", ["-I", path.join(HERE, "..", "verifier", "verify.py"), base, path.join(wt, MODULE), path.join(unitDir, "unit.json"), path.join(unitDir, `card-a${k}.json`)], { encoding: "utf8", env: process.env, timeout: 1800_000 });
    let vr; try { vr = JSON.parse(v.stdout.trim().split("\n").at(-1)); } catch { vr = { verdict: "UNKNOWN", failures: [], unknowns: ["verifier crashed: " + v.stderr.slice(-300)] }; }
    log.write("verifier", { fp: u.fp, attempt: k, ...vr, patchSha: receipt.patchSha });
    if (vr.verdict !== "PASS") log.write("handoff", { from: "Verifier", to: k < MAX_ATTEMPTS ? "Tirion" : "Reporter", fp: u.fp, attempt: k, reasons: [...vr.failures, ...(vr.unknowns || [])] });
    return { result: { ...vr, failures: [...vr.failures, ...(vr.unknowns || [])], receipt, diff } };
  } });
  return [
    { stepId: "triage", stepKind: "activity", handler: async () => {
      let r;
      for (let i = 0; ; i++) {
        r = await triage(unit, snippetOf(u) + "\n\nOther resources already defined in this module (reusable, e.g. an existing log bucket or KMS key; reusing one is not a design decision):\n" + moduleResources().slice(0, 1500));
        if (r.agent || !/triage agent error/.test(r.agentReason) || Date.now() > DEADLINE) break;
        log.write("triage_retry", { fp: u.fp, try: i + 1, reason: r.agentReason.slice(0, 200) });
        if (i >= 2 && !isQuota(r.agentReason)) break; // a real error: admit as ESCALATE
        if (!(await idle(isQuota(r.agentReason) ? (i < 3 ? 60_000 : QUOTA_WAIT_MS) : 30_000, "triage_wait", u.fp))) break;
      }
      log.write("triage", { fp: u.fp, check: u.check_id, resource: u.resource, ...r, raw: undefined });
      log.write("handoff", { from: "Triage", to: r.final === "AUTOFIX" ? "Tirion" : "Reporter", fp: u.fp, decision: r.final });
      return { result: r };
    } },
    { stepId: "worktree", stepKind: "activity", handler: () => {
      fenced(); ensureNb(); git(REPO, "worktree", "prune");
      const start = git(nb, "rev-parse", "HEAD"); // stack on tonight's verified fixes: verify what ships
      if (!git(REPO, "worktree", "list", "--porcelain").includes(`worktree ${wt}`)) { fs.rmSync(wt, { recursive: true, force: true }); git(REPO, "worktree", "add", "-q", "--detach", wt, start); }
      return { result: { wt, start } };
    } },
    attempt(1), attempt(2), attempt(3),
    { stepId: "commit", stepKind: "activity", handler: ({ priorResults }) => {
      const win = [1, 2, 3].map((i) => priorResults[`attempt_${i}`]).find((a) => a?.verdict === "PASS");
      if (!win) return { result: { committed: false } };
      // re-apply the verified diff onto the night branch; patch hash must equal the receipt's
      fenced(); ensureNb();
      const msg = `fix(${u.check_id}): ${u.resource}\n\nVerified by NightShift Verifier (Tier B plan: ${win.class}).\nTirion session: ${win.receipt.sessionId}\nPatch-SHA256: ${win.receipt.patchSha}\nNightShift-Fingerprint: ${u.fp}`;
      const already = git(nb, "log", "--format=%H %B", `${BASE}..HEAD`).includes(`NightShift-Fingerprint: ${u.fp}`);
      if (!already) {
        fs.writeFileSync(path.join(W, "units", u.fp, "win.diff"), win.diff);
        if (git(nb, "rev-parse", "HEAD") !== priorResults.worktree.start) throw new Error("night branch moved since verification: evidence stale");
        git(nb, "apply", path.join(W, "units", u.fp, "win.diff"));
        git(nb, "add", "-A"); git(nb, "commit", "-q", "-m", msg);
      }
      const sha = git(nb, "log", "-1", "--format=%H", `--grep=NightShift-Fingerprint: ${u.fp}`);
      return { result: { committed: true, sha, patchSha: win.receipt.patchSha } };
    } },
  ];
}

function planTarget(u, wt, base) {
  // plan the unit resource plus every resource the fix added (e.g. a new aws_s3_bucket_logging)
  const addrs = (dir) => new Set(fs.readdirSync(dir).filter((f) => f.endsWith(".tf")).flatMap((f) => [...fs.readFileSync(path.join(dir, f), "utf8").matchAll(/^resource\s+"([^"]+)"\s+"([^"]+)"/gm)].map((m) => `${m[1]}.${m[2]}`)));
  const before = addrs(base), after = addrs(path.join(wt, MODULE));
  return [u.resource, ...[...after].filter((a) => !before.has(a))].join(",");
}

const STEP_IDS = ["triage", "worktree", "attempt_1", "attempt_2", "attempt_3", "commit"];
const pending = db.prepare("SELECT * FROM units WHERE state NOT IN ('DONE') ORDER BY CASE check_id WHEN 'CKV_AWS_18' THEN 0 ELSE 1 END, fp LIMIT ?").all(MAX_UNITS);
log.write("dispatch", { pending: pending.length });
let lastTirionStart = 0, doneCount = 0, tirionCount = 0;
for (const u of pending) {
  if (Date.now() > DEADLINE) { log.write("deadline", { left: "NOT_REACHED" }); break; }
  const task = { taskId: `unit-${u.fp}`, epochId: `night-${NIGHT}`, journal };
  const plan = await planOmegaDurableTaskRecovery({ ...task, expectedStepIds: STEP_IDS, staleAfterMs: 0 });
  if (plan.decision !== "start") log.write("recover", { fp: u.fp, decision: plan.decision, done: plan.completedStepIds, takeover: plan.unsafeStartedStepIds });
  setUnit(u.fp, { state: "RUNNING" });
  const receipt = await runOmegaDurableTaskEpoch({ ...task, steps: steps(u), takeOverStepIds: plan.unsafeStartedStepIds, claimLeaseMs: 60 * 60_000 });
  const res = Object.fromEntries(receipt.steps.filter((s) => s.status === "succeeded").map((s) => [s.stepId, s.result]));
  const atts = [1, 2, 3].map((i) => res[`attempt_${i}`]).filter((a) => a && !a.skipped);
  const win = atts.find((a) => a.verdict === "PASS");
  const decision = res.triage?.final;
  const state = receipt.status !== "succeeded" ? "FAILED" : res.commit?.committed ? "VERIFIED" : decision !== "AUTOFIX" ? decision : atts.some((a) => a.escalated) ? "ESCALATED" : "REJECTED";
  setUnit(u.fp, { state: state === "FAILED" ? "FAILED" : "DONE", decision: state, attempts: atts.length, commit_sha: res.commit?.sha ?? null,
    card: JSON.stringify({ triage: res.triage, attempts: atts.map((a) => ({ verdict: a.verdict, failures: a.failures, class: a.class, receipt: a.receipt, escalated: a.escalated })), replayed: receipt.steps.filter((s) => s.replayed).map((s) => s.stepId) }) });
  log.write("unit_done", { fp: u.fp, check: u.check_id, resource: u.resource, outcome: state, attempts: atts.length, sha: res.commit?.sha ?? null, epochStatus: receipt.status });
  doneCount++; if (atts.length) tirionCount++;
  if (atts.length && MIN_INTERVAL_MS) { // spread Tirion work over the whole night (free daily cap + keep working until the deadline)
    const left = pending.length - doneCount, estTirion = Math.max(1, Math.round(left * tirionCount / doneCount));
    const gap = Math.max(MIN_INTERVAL_MS, left > 0 ? (DEADLINE - Date.now()) / (estTirion + 1) : 0);
    const wait = lastTirionStart + gap - Date.now();
    lastTirionStart = Date.now();
    if (wait > 0 && !(await idle(wait, "pace", u.fp))) { log.write("deadline", { left: "NOT_REACHED" }); break; }
  }
}

if (Date.now() < DEADLINE) { // queue empty early: stay up (heartbeats) until the deadline, so the night is one continuous unattended run
  log.write("standby", { reason: "all units handled before the deadline", until: new Date(DEADLINE).toISOString() });
  await idle(DEADLINE - Date.now(), "standby_wait", null);
}
writeMorning({ db, W, BASE, BRANCH, log, versions });
db.prepare("UPDATE run_lock SET pid=NULL WHERE id=1 AND generation=?").run(GEN);
log.write("night_complete", { generation: GEN });

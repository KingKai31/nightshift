# Tirion build tasks (main branch is written by Tirion, one task = one commit)

Rules for every task: Node 22 ESM (`.mjs`), Python 3 stdlib only for `verifier/`. No new npm deps beyond `@future-agi/omega-core@1.9.0`. Never put secrets in code. Each task may write ONLY the paths on its `Files:` line (enforced: other changes are reverted and the try fails). Never edit `build/` or `tests/fake_*`. Each task ends when its **Accept** command passes. The runner (`build/tirion-task.sh`) commits with the Tirion session id and patch SHA-256 in the message.

## T1 policy engine
Files: policy/ src/policy.mjs tests/policy.test.mjs
Write `policy/policy.json` and `src/policy.mjs`. Table maps Checkov check ids to the most permissive decision allowed (`AUTOFIX` < `PROPOSE` < `ESCALATE` < `REFUSE`), plus Sonar rule and reason. Rows: CKV_AWS_18 AUTOFIX (S6258, logging via new aws_s3_bucket_logging), CKV_AWS_21 AUTOFIX (S6252), CKV_AWS_19 AUTOFIX (S6245), CKV2_AWS_6 AUTOFIX (S6281), CKV2_AWS_61 AUTOFIX, CKV_AWS_16 PROPOSE (S6303, RDS encryption forces replacement), CKV_AWS_3 PROPOSE (S6275), CKV_AWS_144 PROPOSE, CKV_AWS_145 PROPOSE, CKV2_AWS_62 PROPOSE. Export `ORDER`, `tableDecision(checkId)` and `admit(checkId, proposed)` returning `{final, table, proposed, tightened, tableWhy}`; final is the stricter of proposal and table; unknown check or unknown decision → ESCALATE. Write `tests/policy.test.mjs` with node:test: exhaustive "only tightens" test, unknown check escalates, RDS never AUTOFIX.
Accept: `node --test tests/policy.test.mjs`

## T2 hash-chained log
Files: src/log.mjs scripts/verify_log.py tests/log.test.mjs
Write `src/log.mjs` exporting class `ChainLog(file)`: `write(kind, data)` appends one JSON line `{seq, at, pid, kind, data, prev, hash}`; hash = sha256 of JSON.stringify of the record without hash; resumes seq/prev from an existing file; fsync each line; file mode 600; redacts values of keys matching key|token|secret|password and strings that look like Google/OpenAI/GitHub/Sonar keys. Write `scripts/verify_log.py` that recomputes the chain (`json.dumps(rec, separators=(",",":"), ensure_ascii=False)`) and prints `OK n records, head <hash>` or exits non-zero at the first broken line. Add `tests/log.test.mjs` that writes 3 records, verifies with the script, then edits one byte and expects failure.
Accept: `node --test tests/log.test.mjs`

## T3a emulator harness
Files: verifier/sim.py
Write `verifier/sim.py` (stdlib only). Functions: `free_port()`; `start_moto(port)` → Popen of `$NS_MOTO -p PORT` with stdout/stderr to DEVNULL, then poll TCP connect to 127.0.0.1:PORT up to 15 s and raise RuntimeError if it never answers or the process exits; `stop_moto(p)` (terminate, wait 5 s, kill); `env(home)` → minimal env dict: PATH, HOME=home, TF_CLI_CONFIG_FILE (written by `write_cli_config(home)`: filesystem_mirror at `$NS_TF_MIRROR`, `direct { exclude = ["*/*/*"] }`), CHECKPOINT_DISABLE=1, TF_IN_AUTOMATION=1, TF_INPUT=0, NO_PROXY/no_proxy=127.0.0.1,localhost, HTTPS_PROXY/HTTP_PROXY=http://127.0.0.1:9; `stage(src, dst, endpoint)` copies a module dir (skip .terraform*, *.tfstate*, .git), deletes providers.tf/backend.tf/versions.tf, writes zz_nightshift_sim.tf: required_providers aws = hashicorp/aws 4.67.0; default provider and alias `plain_text_access_keys_provider` with fake keys, region us-east-1 / us-west-1, skip_credentials_validation, skip_metadata_api_check, skip_requesting_account_id, s3_use_path_style, and endpoints s3, ec2, rds, kms, iam, sts, dynamodb, lambda, cloudwatchlogs, elb, ecr, eks all = endpoint; `tf(cwd, env, *args, timeout=300)` → subprocess.run with capture and a hard timeout (TimeoutExpired → returncode 124). CLI: `sim.py selftest MODULE_DIR` stages into a temp dir, starts moto, runs init -backend=false and validate -json, stops moto in `finally`, prints `SIM_OK` if valid.
Accept: `bash build/accept_t3a.sh`

## T3b plan evidence
Files: verifier/plan_evidence.py
Read only this section and verifier/sim.py. It runs as a script with `python3 -I`, so import sim from its own folder: `sys.path.insert(0, os.path.dirname(os.path.abspath(__file__))); import sim` (never `from verifier.sim`). Write `verifier/plan_evidence.py BEFORE AFTER TARGETS OUT_JSON` using sim.py (always stop moto in `finally`; every terraform call has a timeout). TARGETS is comma-separated. Steps: start moto; stage BEFORE and AFTER; init both; validate AFTER (invalid → UNKNOWN); closure = managed addresses from `plan -refresh=false -out=closure.bin -target=…` on AFTER with empty state, read via `show -json`; BEFORE targets = closure addresses whose `resource "TYPE" "NAME"` exists in BEFORE .tf files; none → UNKNOWN; `apply -auto-approve` BEFORE with those targets; copy terraform.tfstate to AFTER; `plan -out=plan.bin` AFTER with closure targets; `show -json`. changes = resource_changes whose actions are not no-op/read. Class: any ["delete","create"] or ["create","delete"] → REPLACEMENT_DETECTED; other delete → DESTRUCTIVE; no changes → UNKNOWN; else SAFE_WITHIN_MODEL. Write card JSON {tier:"B", method, target, closure, before_targets, changes[{address,actions,replace_paths}], plan_summary{create,update,delete}, validate, sim_config_sha256, note:"remote reality not checked", class, reason}; print one JSON line {class, reason, summary}.
Accept: `bash build/accept_t3.sh`

## T4 verifier
Files: verifier/verify.py
Write `verifier/verify.py BASE AFTER UNIT_JSON OUT_CARD`: (1) diff scope: only `unit.file` may change; (2) guard lint on added lines: checkov:skip, NOSONAR, tfsec/trivy/kics ignores, ignore_changes, lifecycle, moved/removed/import, null_resource/terraform_data, count = 0, dynamic blocks, awscc_, remote module sources, placeholder account ARNs, placeholder words, 0.0.0.0/1-style CIDR splits; (3) hermetic Checkov (`$NS_CHECKOV`, run from `/`, empty HOME, JSON, no --quiet): target (check, resource) must not fail, no new failures, no (check, resource) pair that was evaluated before may disappear; (4+5) call plan_evidence.py with `unit.plan_target`; (6) CKV_AWS_18 postconditions: an aws_s3_bucket_logging for this bucket whose target_bucket is another bucket defined in config. Verdict FAIL if any failure, UNKNOWN if any unknown, else PASS. Print one JSON line.
Accept: `bash build/accept_t4.sh` (good fix PASS; skip-comment fix FAIL; count=0 fix FAIL; touching a second file FAIL)

## T5 Triage agent
Files: src/triage.mjs tests/triage.test.mjs
Write `src/triage.mjs`: an Omega agent via `runAgent` with `ChatCompletionsCompatibleProvider` (Gemini OpenAI-compatible base URL or `$NS_TRIAGE_BASE`, key from `$GEMINI_API_KEY`, model `$NS_TRIAGE_MODEL`). It returns JSON {decision, reason, questions}; the result passes through `admit()`. No key or any error → proposed ESCALATE with the reason recorded.
Accept: `node --test tests/triage.test.mjs` (uses tests/fake_llm.mjs; RDS proposal AUTOFIX is tightened to PROPOSE)

## T6 Tirion fixer step
Files: src/fixer.mjs tests/fixer.test.mjs
Write `src/fixer.mjs`: `buildPrompt(unit, tableWhy, feedback)` and `runTirion({worktree, prompt, sessionId, resultFile, onSpawn, timeoutSec})` spawning `$NS_TIRION` detached (own process group) with `--prompt --format result-json --result-file --prompt-permission-mode fail-on-ask --shell-sandbox required --no-subagents --max-model-requests --timeout --deny-tool webfetch --deny-tool shell --deny-tool write_stdin --deny-tool cargo_* --session-id`, optional provider/model flags from env, outer SIGKILL of the process group after timeout+30 s. Return exit code, ms, parsed result, answer, stderr tail.
Accept: `node --test tests/fixer.test.mjs` (uses tests/fake_tirion.sh)

## T7a ledger, fencing, boot, Scout
Files: src/ledger.mjs tests/ledger.test.mjs
Read only this section. Write `src/ledger.mjs` (node:sqlite `DatabaseSync`, WAL, synchronous=FULL, files chmod 600). Exports:
- `openLedger(workDir)` → object (every row it returns must be a plain object, `{ ...row }`, not node:sqlite's null-prototype row) `{ db, gen, fenced, meta, addUnits, pendingUnits, setUnit, addChild, clearChildren, children }`. Tables: run_lock(id=1, pid, generation, boot_at), units(fp PK, repo, module, check_id, check_name, resource, file, lines, state DEFAULT 'NEW', decision, attempts, commit_sha, card, updated_at), children(pid PK, fp, generation), meta(k PK, v). Opening bumps generation and stores this pid; if the stored pid is alive and not us, throw `Error("another Night Lead is alive")`. `fenced()` throws `Error("fenced out")` if the stored generation or pid is no longer ours. `meta(k)` gets, `meta(k, v)` sets. `pendingUnits(max)` returns units whose state is not DONE, CKV_AWS_18 first. `setUnit(fp, fields)` calls fenced() first.
- `bootCleanup(ledger, repoDirs)` → number of child process groups killed (`process.kill(-pid, "SIGKILL")`, ignore errors); then clears children, removes `.git/index.lock`, runs `git worktree prune` in each repo.
- `scout({ repo, module, base, checks, checkov })` → array of units: runs `checkov -d <repo>/<module> --framework terraform -o json --compact --quiet --skip-download` with cwd "/" and an empty temp HOME, keeps failed checks whose id is in `checks` (all if empty), unit = {fp: first 16 hex of sha256(check|resource|file|base|repo), repo, module, check_id, check_name, resource, file (no leading /), lines: JSON of file_line_range}.
Test (node:test): two openLedger calls on one dir give generation 1 then 2 and the first object's fenced() throws; addUnits is idempotent by fp; if `$TG` is set, scout on `$TG/terraform/aws` with checks ["CKV_AWS_18"] returns 5 units.
Accept: `node --test tests/ledger.test.mjs`

## T7b per-unit durable steps
Files: src/steps.mjs
Read only this section and tests/steps.test.mjs. Create no other files. Use exactly these imports and APIs (they already exist on main):
```js
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs"; import path from "node:path"; import crypto from "node:crypto";
import { runTriage } from "./triage.mjs";            // runTriage(unitInfo, {apiKey, baseURL, model}) -> {decision, reason, questions, admission:{tableWhy,...}}
import { buildPrompt, runTirion } from "./fixer.mjs"; // runTirion({worktree, prompt, sessionId, resultFile, onSpawn(child), timeoutSec}) -> {exitCode, ms, parsed, answer, stderrTail}
import { tableDecision } from "./policy.mjs";         // tableDecision(checkId) -> {max, why, sonar}
// ctx.log is a ChainLog: emit events ONLY as ctx.log.write(kind, data)
// ctx.ledger: addChild(pid, fp), clearChildren(), fenced()
// Omega step handler: async ({ priorResults }) => ({ result }); priorResults.<stepId> IS the previous step's result object (no .result inside).
const git = (cwd, ...a) => execFileSync("git", ["-C", cwd, ...a], { encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "nightshift-crew", GIT_AUTHOR_EMAIL: "nightshift@users.noreply.github.com", GIT_COMMITTER_NAME: "nightshift-crew", GIT_COMMITTER_EMAIL: "nightshift@users.noreply.github.com" } });
```
`unitSteps` MUST return an ARRAY in STEP_IDS order, each item `{ stepId: "triage", stepKind: "activity", handler: async ({ priorResults }) => ({ result: <plain JSON object> }) }`. Not an object keyed by id: omega-core then runs zero steps and still says succeeded.
Export `STEP_IDS = ["triage","worktree","attempt_1","attempt_2","attempt_3","commit"]` and `unitSteps(ctx, unit)`; ctx = { ledger, log, workDir, base, branch, verifyPy }; unit = { fp, repo, module, check_id, check_name, resource, file, lines } (file is relative to `unit.repo/unit.module`; lines is a JSON string "[a,b]").
- triage: code = lines a..b of `path.join(unit.repo, unit.module, unit.file)`; r = await runTriage({check: unit.check_id, resource: unit.resource, file: unit.file, code}, {apiKey: process.env.GEMINI_API_KEY, baseURL: process.env.NS_TRIAGE_BASE, model: process.env.NS_TRIAGE_MODEL}); ctx.log.write("triage", {fp, check, resource, decision: r.decision, reason: r.reason}); ctx.log.write("handoff", {from: "Triage", to: r.decision === "AUTOFIX" ? "Tirion" : "Reporter", fp}); result = r.
- worktree: nb = path.join(ctx.workDir, "night-branch"); if nb does not exist: `git(unit.repo, "worktree", "add", "-B", ctx.branch, nb, ctx.base)`. start = git(nb, "rev-parse", "HEAD").trim(). wt = path.join(ctx.workDir, "wt", unit.fp); if wt does not exist: `git(unit.repo, "worktree", "add", "--detach", wt, start)`. result {wt, start, nb}.
- attempt_k (k = 1..3, build with a helper): skip (result {skipped: true}) if priorResults.triage.decision !== "AUTOFIX", or an earlier attempt has verdict "PASS" or escalated. feedback = previous attempt's failures (array) or []. `git(wt,"reset","--hard",start)`; `git(wt,"clean","-fdx")`. sessionId = `ns-${fp}-g${ctx.ledger.gen}-a${k}`. prompt = buildPrompt({file: path.join(unit.module, unit.file), check: unit.check_id, resource: unit.resource}, tableDecision(unit.check_id).why, feedback). res = await runTirion({worktree: wt, prompt, sessionId, resultFile: path.join(ctx.workDir, `tirion-${fp}-a${k}.json`), onSpawn: (c) => ctx.ledger.addChild(c.pid, unit.fp), timeoutSec: Number(process.env.NS_TIRION_TIMEOUT || 600)}); ctx.ledger.clearChildren(); ctx.ledger.fenced(). diff = git(wt, "diff") (do not trim). patchSha = sha256 hex of diff. ctx.log.write("tirion_receipt", {fp, attempt: k, sessionId, exitCode: res.exitCode, ms: res.ms, patchSha}). If diff is empty and /^\s*ESCALATE/m matches res.answer → result {escalated: true, reason: res.answer}. If diff empty → result {verdict: "FAIL", failures: ["Tirion made no change"]}. Else: baseDir = path.join(ctx.workDir, "base", start.slice(0,12)); if missing: mkdir and run `bash -c "git -C <repo> archive <start> <module> | tar -x -C <baseDir>"`. Write unit json {check_id, resource, file, plan_target} where plan_target = unit.resource plus every `resource "T" "N"` address present in the after file but not in the base file, comma-joined. v = spawnSync("python3", ["-I", ctx.verifyPy, path.join(baseDir, unit.module), path.join(wt, unit.module), unitJson, cardJson], {encoding: "utf8", timeout: 1800000}); vr = JSON.parse(last non-empty stdout line) or {verdict: "UNKNOWN", failures: ["verifier crashed"]}. ctx.log.write("verifier", {fp, attempt: k, verdict: vr.verdict, failures: vr.failures, class: vr.class}). If not PASS: ctx.log.write("handoff", {from: "Verifier", to: k < 3 ? "Tirion" : "Reporter", fp}). result {verdict: vr.verdict, failures: [...(vr.failures||[]), ...(vr.unknowns||[])], class: vr.class, sessionId, patchSha, diff}.
- commit: win = first attempt result with verdict "PASS"; none → {committed: false}. If git(nb,"log","--format=%B").includes(`NightShift-Fingerprint: ${fp}`) → {committed: true, replay: true}. If git(nb,"rev-parse","HEAD").trim() !== start → throw Error("night branch moved: evidence stale"). Write win.diff to a file, `git(nb, "apply", file)`, `git(nb, "add", "-A")`, `git(nb, "commit", "-m", `fix(${check}): ${resource}\n\nTirion-Session: ${win.sessionId}\nPatch-SHA256: ${win.patchSha}\nNightShift-Fingerprint: ${fp}`)`. result {committed: true, sha}.
Accept: `node --test tests/steps.test.mjs`

## T7c Night Lead main loop
Files: src/night.mjs
Read only this section. Create no other files. src/steps.mjs and src/ledger.mjs already exist: import them, do not rewrite them. Exact APIs:
```js
import { parseArgs } from "node:util"; import { execFileSync } from "node:child_process"; import path from "node:path"; import fs from "node:fs";
import { SqliteOmegaDurableTaskJournalStore, planOmegaDurableTaskRecovery, runOmegaDurableTaskEpoch } from "@future-agi/omega-core";
import { ChainLog } from "./log.mjs";                    // new ChainLog(file).write(kind, data)  (no other method)
import { openLedger, bootCleanup, scout } from "./ledger.mjs"; // ledger: {gen, meta(k[,v]), addUnits(arr), pendingUnits(max), setUnit(fp, fields), fenced()}; bootCleanup(ledger, [repo]) -> killed count; scout({repo, module, base, checks:[...], checkov: process.env.NS_CHECKOV || "checkov"}) -> units
import { STEP_IDS, unitSteps } from "./steps.mjs";     // unitSteps(ctx, unit); ctx = {ledger, log, workDir, base, branch, verifyPy}
import { generateMorningMarkdown } from "./reporter.mjs"; // generateMorningMarkdown(runLogJsonlPath, outMdPath)
```
Flags: --repo --module --work --checks (comma list) --max-units (default 50) --hours (default 6.5). mkdir work. Set process.env.NS_WORK = path.resolve(work) (the verifier only accepts paths under NS_WORK or the temp dir). log = new ChainLog(work/run-log.jsonl). ledger = openLedger(work). killed = bootCleanup(ledger, [repo]). log.write("boot", {generation: ledger.gen, killedChildren: killed, node: process.version, tirion: first line of `$NS_TIRION --version` (catch → "unknown")}). base = ledger.meta("base") or `git -C repo rev-parse HEAD` (save it). night = ledger.meta("night") or new Date().toISOString().slice(0,16).replace(/[:T]/g,"-") (save). branch = "nightshift/night-" + night. If ledger.pendingUnits(1).length === 0 and ledger.meta("scouted") !== "1": units = scout({...}); ledger.addUnits(units); ledger.meta("scouted","1"); log.write("scout", {units: units.length}). journal = await SqliteOmegaDurableTaskJournalStore.open(path.join(work, "omega-journal.sqlite")). verifyPy = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../verifier/verify.py"). deadline = Date.now() + hours*3600000. For each unit of ledger.pendingUnits(maxUnits): if past deadline, log.write("deadline", {}) and stop. task = {taskId: "unit-"+unit.fp, epochId: "night-"+night, journal}. plan = await planOmegaDurableTaskRecovery({...task, expectedStepIds: STEP_IDS, staleAfterMs: 0}); if plan.decision !== "start": log.write("recover", {fp, decision: plan.decision, done: plan.completedStepIds, takeover: plan.unsafeStartedStepIds}). rec = await runOmegaDurableTaskEpoch({...task, steps: unitSteps(ctx, unit), takeOverStepIds: plan.unsafeStartedStepIds, claimLeaseMs: 3600000}). res = Object.fromEntries(rec.steps.filter(s => s.status === "succeeded").map(s => [s.stepId, s.result])). atts = attempt_1..3 results that are not skipped. outcome = rec.status !== "succeeded" ? "FAILED" : res.commit?.committed ? "VERIFIED" : res.triage?.decision !== "AUTOFIX" ? res.triage?.decision : atts.some(a => a.escalated) ? "ESCALATED" : "REJECTED". ledger.setUnit(unit.fp, {state: outcome === "FAILED" ? "FAILED" : "DONE", decision: outcome, attempts: atts.length, commit_sha: res.commit?.sha ?? null}). log.write("unit_done", {fp, check: unit.check_id, resource: unit.resource, outcome, attempts: atts.length, sha: res.commit?.sha ?? null}). After the loop: generateMorningMarkdown(path.join(work,"run-log.jsonl"), path.join(work,"MORNING.md")); log.write("night_complete", {generation: ledger.gen}).
Accept: `bash build/accept_t7.sh`

## T7d real scout (T7a shipped a stub that returns [])
Files: src/ledger.mjs
Replace ONLY the body of `export function scout({ repo, module, base, checks, checkov })`. Keep every other function as it is. No other files.
- dir = path `<repo>/<module>`; home = mkdtempSync(join(tmpdir(), "scout-")).
- r = spawnSync(checkov || "checkov", ["-d", dir, "--framework", "terraform", "-o", "json", "--compact", "--skip-download"], {cwd: "/", encoding: "utf8", maxBuffer: 1 << 28, env: {...process.env, HOME: home}}) (import spawnSync from node:child_process). Do not use execSync or a shell string.
- j = JSON.parse(r.stdout); reports = Array.isArray(j) ? j : [j]. For each report, each `results.failed_checks` item c with (checks.length === 0 or checks includes c.check_id): file = c.file_path without leading "/"; fp = sha256(`${c.check_id}|${c.resource}|${file}|${base}|${repo}`) hex, first 16 chars; push {fp, repo, module, check_id: c.check_id, check_name: c.check_name, resource: c.resource, file, lines: JSON.stringify(c.file_line_range)}.
- Remove the home dir in finally (rmSync recursive, force). Throw an Error with r.stderr tail if stdout is not JSON. Never return a mock.
Accept: `TG=$HOME/ns/targets/terragoat node --test tests/scout.test.mjs tests/ledger.test.mjs`

## T8 Reporter + Publisher
Files: src/reporter.mjs src/publisher.mjs tests/reporter.test.mjs
Write `src/reporter.mjs` (MORNING.md from the ledger: verified / rejected / escalated / proposed with reasons, restarts survived, Tirion time, evidence level, log head) and `src/publisher.mjs` (push night branch, open one draft PR via GitHub REST with `$GH_TOKEN`, search by head first so a replay never opens two).
Accept: `node --test tests/reporter.test.mjs`

## T9 long night: many repos, model fallback, pacing
Files: src/night.mjs src/steps.mjs src/ledger.mjs
Read only this section and src/night.mjs, src/steps.mjs, src/ledger.mjs. Extend them: (a) `--targets FILE`: JSON list of `{repo, module}`; process them in order inside one night (one ledger, units keyed by repo+module too). (b) Model fallback: if a Tirion attempt's stderr/result shows quota exhaustion (RESOURCE_EXHAUSTED, 429, exit 75), log `quota_exhausted` and retry the same attempt once with `$NS_TIRION_MODEL_FALLBACK`; if that also fails, mark the unit NOT_REACHED(quota) and continue. (c) `--min-interval SEC` (default 0): wait at least this long between Tirion calls so free-tier per-minute limits hold. (d) `--hours` stays the hard stop; units left are NOT_REACHED(time). All waits are logged (`wait`, with reason and seconds) so the report can split working vs waiting time.
Accept: `bash build/accept_t9.sh`

## T10 fix the Sonar issue in our own repo
Files: scripts/verify_log.py tests/log.test.mjs
SonarQube Cloud reports pythonsecurity:S8707 (HIGH, "Path Traversal via command-line argument") at scripts/verify_log.py line 8. Fix it without changing the tool's behaviour: resolve the argument with `os.path.realpath`, require it to be a regular file ending in `.jsonl` inside the current working directory or `$NS_LOG_ROOT` (if set), else exit 2 with a clear message. Keep the chain check exactly as it is. Update tests/log.test.mjs only as needed (e.g. set NS_LOG_ROOT to its temp dir) and add a case that a path outside the allowed roots exits 2.
Accept: `node --test tests/log.test.mjs`

## T10b close Sonar S8707 for real
Files: scripts/verify_log.py tests/log.test.mjs
Sonar still reports S8707 at scripts/verify_log.py: the argv path still flows into open(). Break the taint: after the existing realpath/root check, never open the argv string. Instead walk the allowed root with `os.scandir` (recursively if the file is in a subfolder) and open the `DirEntry.path` whose realpath equals the checked path; if none matches, exit 2. Behaviour and tests otherwise unchanged.
Accept: `node --test tests/log.test.mjs`

## T11 one safe path helper for the verifier (Sonar S8707/S8705)
Files: verifier/sim.py verifier/verify.py verifier/plan_evidence.py
Sonar flags every command-line path in verifier/verify.py and verifier/plan_evidence.py (S8707 path traversal, S8705). Add to verifier/sim.py `safe_dir(arg)` and `safe_out(arg)`: resolve with realpath; allowed roots are the system temp dir, `$NS_WORK_ROOT` and `$HOME/ns` (only those that exist); reject anything else with exit 2; return a path rebuilt from the allowed root (`os.path.join(root, os.path.relpath(real, root))`) after confirming with `os.scandir` that each component exists (for safe_out: that the parent exists). In verify.py and plan_evidence.py, pass every sys.argv path through these helpers once at the top and use only the returned values. Subprocess calls keep list form (no shell). Behaviour otherwise unchanged.
Accept: `bash build/accept_t3.sh && bash build/accept_t4.sh`

## T6b fixer: provider flags and safety rules
Files: src/fixer.mjs tests/fixer.test.mjs
Read only this section and src/fixer.mjs. Do not edit tests/fake_tirion.sh: the acceptance check uses its own stub that records argv. In `runTirion`, when `$NS_TIRION_PROVIDER` / `$NS_TIRION_MODEL` are set, add `--build-provider-profile <v>` / `--build-base-model <v>` before the other args; take `--max-model-requests` from `$NS_TIRION_MAX_REQ` (default 30). `buildPrompt(unit, tableWhy, feedback)` must state: edit only the unit's file; no skip/ignore/NOSONAR comments, no lifecycle blocks, no count = 0, no moved/import/removed blocks, no null_resource, no dynamic blocks, no placeholder values; do not delete or rename resources; prefer a new standalone AWS provider v4 resource and reuse existing resources (e.g. an existing log bucket); you have no shell; reply `DONE <change>` or, if it can't be done safely, change nothing and reply `ESCALATE <reason>`. If `feedback` is an array, list each item after "The independent Verifier REJECTED your previous attempt:".
Accept: `bash build/accept_t6b.sh`

## T12 Triage agent really calls the model through Omega
Files: src/triage.mjs tests/triage.test.mjs
Read only this section and src/triage.mjs. Omega's API is `runAgent(spec, input, { providers: [provider], maxTurns: 1 })` where `spec = { name: "Triage", instructions, model: provider.id, tools: [] }` and `provider = new ChatCompletionsCompatibleProvider({ id: "gemini/" + model, model, baseUrl, apiKey })` (note `baseUrl`, and `id` must equal spec.model). Default baseUrl `https://generativelanguage.googleapis.com/v1beta/openai`, default model from `$NS_TRIAGE_MODEL` or `gemini-3.5-flash-lite`. Accept `{ baseURL }` in options as an alias. Read the answer text from the result's `output` / `text` / `finalOutput` / `content` (first string found). Keep the return shape `{ decision, reason, questions, admission }`.
Accept: `node --test build/accept_t12.mjs`

## T13 (merged into T16; Claude fixed the two broken tests directly)

## T14 Sonar S8707 path traversal in the verifier (gate is red on these 25 issues)
Files: verifier/sim.py, verifier/verify.py, verifier/plan_evidence.py
Sonar's taint analysis does NOT accept realpath + commonpath/startswith checks, or the current safe_dir/safe_out (probe PR #1: `open(os.path.realpath(arg))` after a commonpath check was still flagged). It DOES accept the two patterns below (same probe, not flagged). Use only these:
```python
def trusted_roots():  # never from argv
    roots = [os.path.realpath(tempfile.gettempdir())]
    w = os.environ.get("NS_WORK")
    if w: roots.append(os.path.realpath(w))
    return roots

def pick(arg):
    """Return a path string built ONLY from os.scandir entries under a trusted root, equal to realpath(arg)."""
    real = os.path.realpath(arg)
    for root in trusted_roots():
        rel = os.path.relpath(real, root)
        if rel == "." : return root
        if rel.startswith(".."): continue
        cur = root
        for part in rel.split(os.sep):
            nxt = None
            for e in os.scandir(cur):
                if e.name == part:
                    nxt = e.path; break
            if nxt is None: break
            cur = nxt
        else:
            return cur
    print(f"path not under a trusted root: {arg}", file=sys.stderr); sys.exit(2)

def pick_out(arg):
    """Output file: parent via pick(), name via a regex match object (no suffix rule)."""
    m = re.fullmatch(r"[A-Za-z0-9_.-]{1,64}", os.path.basename(arg))  # any safe name: mkstemp() names have no .json
    if not m: print(f"bad output name: {arg}", file=sys.stderr); sys.exit(2)
    return os.path.join(pick(os.path.dirname(os.path.abspath(arg))), m.group(0))
```
- In sim.py: replace safe_dir and safe_out with exactly `trusted_roots`, `pick` and `pick_out` (import re). Remove the old helpers.
- In verify.py and plan_evidence.py: every sys.argv path goes through `sim.pick` (dirs and unit json) or `sim.pick_out` (output json) at the top of main. Use ONLY the returned values afterwards; never touch sys.argv[...] again. Every later path must be os.path.join / pathlib of those returned values or of tempfile.mkdtemp()/mkstemp() values.
- Do not change any verdict logic. Do not add NOSONAR or suppressions.
Accept: `bash build/accept_t3.sh && bash build/accept_t4.sh && python3 -I verifier/verify.py /etc /etc /etc/passwd /tmp/x.json; test $? = 2`

## T15 small correctness fixes (policy, log)
Files: src/policy.mjs, src/log.mjs, policy/policy.json
- policy.mjs: export a new `tableEntry(checkId)` returning `{decision, why, sonar}` (unknown id: `{decision: "ESCALATE", why: "not in policy table", sonar: null}`). Keep tableDecision returning the string. Fix the table names: CKV_AWS_144 is "S3 cross-region replication", CKV_AWS_145 is "S3 KMS default encryption" (not ALB). The names live in policy/policy.json (and the TABLE in policy.mjs if it has them): fix them there. Do not edit tests.
- log.mjs: add the missing `import path from "node:path"` (or `import { dirname } ...`) used by the fallback. Change nothing else.
Accept: `node --test tests/policy.test.mjs tests/log.test.mjs && node -e 'import("./src/policy.mjs").then(m=>{const e=m.tableEntry("CKV_AWS_18");if(typeof e.why!=="string"||!e.why)process.exit(1)})'`

## T16 verifier output and postcondition
Files: verifier/verify.py
- The final printed JSON line and the card must include `failures` (list of strings, every failure reason), `unknowns` (list) and `class` (plan_evidence class or null), besides verdict and reason.
- Run the CKV_AWS_18 postcondition only when check_id == "CKV_AWS_18", and require an aws_s3_bucket_logging whose `bucket` references THIS unit's bucket (the resource name after "aws_s3_bucket.").
- After the "target_failed" check: if no a_checks entry has check_id == check_id, resource == resource_target and status == "PASSED", verdict FAIL, reason "target check not evaluated as PASSED in after".
- Call plan_evidence.py by absolute path: os.path.join(os.path.dirname(os.path.abspath(__file__)), "plan_evidence.py").
Accept: `bash build/accept_t4.sh && cd / && python3 -I $OLDPWD/verifier/verify.py /etc /etc /etc/passwd /tmp/x.json; test $? = 2`

## T17 reporter reads the real log
Files: src/reporter.mjs
- Count outcomes from `kind == "unit_done"` events using `data.outcome` (VERIFIED, REJECTED, ESCALATED, PROPOSE, REFUSE, ESCALATE, FAILED). Restarts survived = number of `boot` events minus 1.
- MORNING.md lists: each VERIFIED unit (check, resource, commit sha, Tirion session from the matching tirion_receipt); each non-verified unit with its triage reason or last verifier failure; deadline/NOT_REACHED count; quota waits.
Accept: `node --test tests/reporter.test.mjs`
(Claude will update tests/reporter.test.mjs with a fixture log before this runs.)

## T15b ledger hardening
Files: src/ledger.mjs
- addChild calls fenced() first.
- Replace every execSync shell string (chmod, git worktree prune, etc.) with execFileSync(cmd, [args]) or fs.chmodSync. No shell strings built from paths.
Accept: `TG=$HOME/ns/targets/terragoat node --test tests/ledger.test.mjs tests/scout.test.mjs && ! grep -n 'execSync(' src/ledger.mjs`

## T18 SonarQube gate for every candidate fix + Gatekeeper agent (Omega)
Files: src/sonar.mjs
Read only this section and tests/sonar_gate.test.mjs. Create no other files. Exact APIs (verified on omega-core 1.9.0):
```js
import { runAgent, tool, ChatCompletionsCompatibleProvider } from "@future-agi/omega-core";
// tool({ name, description, parameters: <JSON schema object>, execute: async (args) => plainObject })
// new ChatCompletionsCompatibleProvider({ id, model, baseUrl, apiKey })   // note baseUrl
// out = await runAgent({ name, instructions, model: provider.id, tools: [t] }, input, { providers: [provider], maxTurns: 3 }); answer text = out.content
```
Export two functions.
1. `readSonar({ projectKey, pr, sha, waitSec = 300, pollSec = 15, fetch = globalThis.fetch })` -> `{ analysed, sha, gate, issues: [{ rule, file, line, message }], error }`. Base URL `https://sonarcloud.io/api`, no key (public project). Loop until waitSec is over:
   - GET `/project_pull_requests/list?project=KEY`. Find the item with `key === String(pr)`. Continue only if its `commit.sha === sha`; otherwise sleep pollSec and try again. An old analysis must never count.
   - GET `/qualitygates/project_status?projectKey=KEY&pullRequest=PR` -> gate = `projectStatus.status`.
   - GET `/issues/search?componentKeys=KEY&pullRequest=PR&resolved=false&ps=50` -> issues; file = component without the part before the first ":".
   - Network or HTTP errors: remember the message in `error` and keep trying. Time over: `{ analysed: false, sha, gate: "NONE", issues: [], error }`.
2. `sonarGatekeeper({ projectKey, pr, sha, waitSec, pollSec, fetch, llm: { apiKey, baseURL, model } })` -> `{ status, failures, sonar, agent: { decision, reason } }`.
   - s = readSonar. Not analysed -> status "UNKNOWN", failures say so, agent decision "NONE".
   - Omega agent "Gatekeeper" with one tool `read_sonar` (no arguments, returns gate and issues). It answers only JSON `{"decision":"MERGE"|"RETRY"|"REFUSE","reason":"..."}`. Any error or bad JSON -> decision "NONE", reason starts with "agent error:".
   - failures = every issue as `SonarQube RULE at FILE:LINE: MESSAGE`, plus `SonarQube quality gate is X` if gate is not "OK", plus `Gatekeeper RETRY: reason` (or REFUSE) if the agent says so.
   - status = "PASS" only if failures is empty, else "FAIL". The agent can only make it stricter; it can never turn a red gate green.
Accept: `NO_PROXY=127.0.0.1 node --test tests/sonar_gate.test.mjs`

## T18 hook for the loop (a later T7b follow-up, not part of T7b's first try; attempt_k, after the Verifier says PASS; only if $NS_SONAR_PROJECT and $NS_SONAR_PR are set)
- In wt: `git add -A`, commit the candidate, sha = HEAD, `git push --force origin HEAD:nightshift/candidate`. One standing draft PR `nightshift/candidate -> main` on the fork, opened once before the run. Each push re-triggers Sonar's PR analysis, so no GitHub token is needed at night.
- g = await sonarGatekeeper({projectKey, pr, sha, llm: triage model settings}). ctx.log.write("sonar_gate", {fp, attempt: k, sha, status: g.status, gate: g.sonar.gate, issues: g.sonar.issues, agent: g.agent}) and ctx.log.write("handoff", {from: "Gatekeeper", to: g.status === "PASS" ? "NightLead" : "Tirion", fp}).
- PASS -> the attempt is PASS. FAIL -> verdict FAIL with g.failures as feedback, so the next Tirion attempt gets Sonar's own words. UNKNOWN -> verdict UNKNOWN; never commit to the night branch.
- The attempt's diff must still be taken from `git diff <start>` after the candidate commit.
- Budget: 1 to 2 minutes and 2 triage-model requests per candidate. At ~30 units in 6.5 h there are about 13 minutes per unit, so this also fills the night with real work instead of waiting.

## T14a (split of T14, only if T14 fails) sim.py helpers
Files: verifier/sim.py
Add `trusted_roots`, `pick`, `pick_out` exactly as in the T14 code block (import re). Keep safe_dir/safe_out for now. Change nothing else.
Accept: `python3 -m py_compile verifier/sim.py && python3 -I -c "import sys;sys.path.insert(0,'verifier');import sim,tempfile,os;d=tempfile.mkdtemp();assert sim.pick(d)==os.path.realpath(d);print('ok')"`

## T14b verify.py uses pick
Files: verifier/verify.py
At the top of main() only: replace the 4 `sim.safe_dir(...)`/`sim.safe_out(...)` calls with `sim.pick(sys.argv[1])`, `sim.pick(sys.argv[2])`, `sim.pick(sys.argv[3])`, `sim.pick_out(sys.argv[4])`. Do not touch any other line. Do not add or remove try/except blocks.
Accept: `python3 -m py_compile verifier/verify.py && bash build/accept_t4.sh`

## T14c plan_evidence.py uses pick
Files: verifier/plan_evidence.py
At the top of main() only: replace the `sim.safe_dir(...)` calls with `sim.pick(...)` and `sim.safe_out(...)` with `sim.pick_out(...)`. Do not touch any other line. Do not add or remove try/except blocks.
Accept: `python3 -m py_compile verifier/plan_evidence.py && bash build/accept_t3.sh`

## T14a2 make pick/pick_out break Sonar's taint (T14a kept argv strings in the returned path)
Files: verifier/sim.py
Replace the bodies of `pick` and `pick_out` with EXACTLY the code in the T14 block above. Key points Sonar needs:
- In pick, the next path is `nxt = e.path` from `os.scandir(cur)` when `e.name == part`. Never `os.path.join(cur, part)`, never join `rel` or anything from argv. Return `cur` (built only from scandir entries) or the root.
- pick_out returns `os.path.join(pick(os.path.dirname(os.path.abspath(arg))), m.group(0))` where `m = re.fullmatch(r"[A-Za-z0-9_.-]{1,64}", os.path.basename(arg))`; exit 2 if m is None. Never return abs_path or arg.
Change nothing else in the file.
Accept: `python3 -m py_compile verifier/sim.py && python3 -I build/check_t14a2.py && bash build/accept_t3.sh && bash build/accept_t4.sh`


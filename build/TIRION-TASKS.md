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

## T3 plan evidence (Tier B)
Files: verifier/plan_evidence.py
Read only this task section; do not open other repo files (keeps tokens under the free-tier limit).
Write `verifier/plan_evidence.py BEFORE AFTER TARGETS OUT_JSON`. Copy both module dirs to a temp dir, drop providers.tf/backend.tf/versions.tf, add `zz_nightshift_sim.tf` pinning hashicorp/aws 4.67.0 with fake keys, skip_* flags, s3_use_path_style and every service endpoint pointed at a moto_server started on a free 127.0.0.1 port (also the `plain_text_access_keys_provider` alias). Use a CLI config with filesystem_mirror at `$NS_TF_MIRROR` and direct disabled; HTTPS_PROXY set to a dead port; NO_PROXY=127.0.0.1. Steps: init both; validate AFTER (fail → UNKNOWN); dependency closure = managed addresses from a `-refresh=false` targeted plan of AFTER on empty state; apply BEFORE targeting the closure addresses that exist in BEFORE; copy state to AFTER; targeted plan; `show -json`. Class: any delete+create → REPLACEMENT_DETECTED, other delete → DESTRUCTIVE, no change → UNKNOWN, else SAFE_WITHIN_MODEL. Write card JSON with closure, changes (address, actions, replace_paths), plan_summary, sim config sha256, and the note "remote reality not checked". Print one summary JSON line.
Accept: `bash build/accept_t3.sh` (TerraGoat S3 logging → SAFE_WITHIN_MODEL with 1 create; RDS storage_encrypted → REPLACEMENT_DETECTED)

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

## T7 Night Lead
Files: src/night.mjs
Write `src/night.mjs` as in the architecture §5/§9: run lock with generation fencing checked before every local write; boot kills stored child process groups, clears git locks, prunes worktrees; Scout = hermetic Checkov → units table (fingerprint = sha256 of check|resource|file|base); one `runOmegaDurableTaskEpoch` per unit with steps triage, worktree (detached at the night branch head), attempt_1..3 (Tirion then Verifier; rejection text fed back), commit (apply verified diff to night branch, refuse if branch moved, fingerprint trailer, idempotent); `planOmegaDurableTaskRecovery` + `takeOverStepIds` on resume; hash-chained log events boot/scout/triage/handoff/tirion_receipt/verifier/unit_done; deadline flag `--hours`.
Accept: `bash build/accept_t7.sh` (stub night on TerraGoat: ≥2 VERIFIED, RDS = PROPOSE, a pull-the-plug kill mid-Tirion resumes with 0 duplicate commits)

## T8 Reporter + Publisher
Files: src/reporter.mjs src/publisher.mjs tests/reporter.test.mjs
Write `src/reporter.mjs` (MORNING.md from the ledger: verified / rejected / escalated / proposed with reasons, restarts survived, Tirion time, evidence level, log head) and `src/publisher.mjs` (push night branch, open one draft PR via GitHub REST with `$GH_TOKEN`, search by head first so a replay never opens two).
Accept: `node --test tests/reporter.test.mjs`

## T9 long night: many repos, model fallback, pacing
Files: src/night.mjs
Extend `src/night.mjs`: (a) `--targets FILE`: JSON list of `{repo, module}`; process them in order inside one night (one ledger, units keyed by repo+module too). (b) Model fallback: if a Tirion attempt's stderr/result shows quota exhaustion (RESOURCE_EXHAUSTED, 429, exit 75), log `quota_exhausted` and retry the same attempt once with `$NS_TIRION_MODEL_FALLBACK`; if that also fails, mark the unit NOT_REACHED(quota) and continue. (c) `--min-interval SEC` (default 0): wait at least this long between Tirion calls so free-tier per-minute limits hold. (d) `--hours` stays the hard stop; units left are NOT_REACHED(time). All waits are logged (`wait`, with reason and seconds) so the report can split working vs waiting time.
Accept: `bash build/accept_t9.sh`

## T10 fix the Sonar issue in our own repo
Files: scripts/verify_log.py tests/log.test.mjs
SonarQube Cloud reports pythonsecurity:S8707 (HIGH, "Path Traversal via command-line argument") at scripts/verify_log.py line 8. Fix it without changing the tool's behaviour: resolve the argument with `os.path.realpath`, require it to be a regular file ending in `.jsonl` inside the current working directory or `$NS_LOG_ROOT` (if set), else exit 2 with a clear message. Keep the chain check exactly as it is. Update tests/log.test.mjs only as needed (e.g. set NS_LOG_ROOT to its temp dir) and add a case that a path outside the allowed roots exits 2.
Accept: `node --test tests/log.test.mjs`

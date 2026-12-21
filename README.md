# NightShift: a Terraform security night crew

Every night an Omega crew takes Terraform security findings, sends the safe ones to **Tirion** (Sonar's coding agent), checks each fix with a **real Terraform plan** and Checkov, and hands the team a branch of evidence-backed commits. If a fix isn't safe, the crew refuses it with a reason. Sonar status is tracked after merge.

Built for the NightShift hackathon (Sonar × Future AGI × WeMakeDevs, Dec 2026).

## The crew (all steps are Omega durable epochs)

| Role | Built as | Does |
|---|---|---|
| Night Lead | code over `runOmegaDurableTaskEpoch` | dispatch, boot recovery, fencing, deadline |
| Scout | code | hermetic Checkov scan, one unit per (check, resource) |
| Triage | **Omega agent** (`runAgent`, Gemini) + plain-code policy | agent proposes AUTOFIX / PROPOSE / ESCALATE / REFUSE; policy only lets it get stricter (`tests/policy.test.mjs`) |
| Fixer | **Tirion** headless, as an Omega step (`OMEGA_MANAGED_TIRION_CLI`) | one fix, up to 3 tries; the Verifier's rejection text goes back to Tirion |
| Verifier | plain code, outside the worktree | diff scope, cheat lint, hermetic Checkov, `terraform validate`, real plan against a local AWS emulator (moto), postconditions |
| Reporter | code | `MORNING.md` from the ledger |

Handoffs in the log: `Triage → Tirion → Verifier (reject text) → Tirion (retry) → Verifier PASS → commit`.

## Pull the plug

`scripts/pull-the-plug.sh 120 -- <night args>` starts the night, does `kill -9` after 120 s, and restarts. On boot the Night Lead bumps a fencing generation, kills the orphaned Tirion process group, prunes worktrees, and resumes each unit from the Omega journal (`planOmegaDurableTaskRecovery` + `takeOverStepIds`). Commits carry a fingerprint, so a replay never commits twice.

## Run

```sh
scripts/setup-wsl.sh && source ~/ns/env.sh && npm ci
export GEMINI_API_KEY=...            # Triage agent; Tirion uses its own provider profile
node --no-warnings src/night.mjs --repo <terraform repo clone> --module terraform/aws --work ./night-1 --hours 6.5
python3 scripts/verify_log.py night-1/run-log.jsonl
```

## Honesty box

- **Measured by us:** S3 logging fix on TerraGoat plans as 1 create / 0 change / 0 destroy; RDS `storage_encrypted` is caught as a replacement (moto plan, aws provider 4.67.0).
- **Evidence level:** Tier B, a real Terraform plan against a local emulator (moto). It is not your AWS account. Remote reality is not checked.
- **Tested with stand-ins:** `tests/fake_tirion.sh` and `tests/fake_llm.mjs` exist only to test the crew without a model key. The run log records the Tirion version string, so a stand-in run can't pass as a real one.
- **Not tested yet:** the pre-merge Sonar gate; Sonar issue closure after merge; repos other than TerraGoat.
- The log is hash-chained (`scripts/verify_log.py`). That shows nothing was edited after it was written. It does not prove the work was real: the commits and Tirion receipts are the evidence.

## License

MIT

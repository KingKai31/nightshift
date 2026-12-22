# NightShift

Terraform security night crew: Omega agents + Tirion + a Verifier that runs real Terraform plans.

- `build/TIRION-TASKS.md`: the spec. Every file under `src/`, `verifier/`, `policy/` on `main` is written by **Tirion**, one task per commit; each commit message carries the Tirion session id and patch SHA-256 (`build/receipts/`).
- `build/accept_*.sh`, `tests/fake_*`: acceptance checks and test stand-ins, written by Claude as the spec Tirion must pass. Not product code.
- Branch `crew-v0`: an earlier reference build written by Claude, kept for transparency. Not the submission.

Full README comes with the first night run.

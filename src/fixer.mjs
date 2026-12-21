// Fixer: Tirion headless, run as an Omega epoch step (mode OMEGA_MANAGED_TIRION_CLI).
// Omega owns lifecycle: the step journals the receipt; the child runs in its own process group so
// Night Lead can kill it on takeover.
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

export const FIXER_MODE = "OMEGA_MANAGED_TIRION_CLI";

export function buildPrompt(unit, tableWhy, feedback) {
  const lines = [
    `Fix ONE Terraform security finding. File: ${path.join(unit.module, unit.file)}.`,
    `Finding: Checkov ${unit.check_id} (${unit.check_name || ""}) on resource ${unit.resource}${unit.sonar ? `, Sonar rule ${unit.sonar}` : ""}.`,
    `Policy note: ${tableWhy}.`,
    `Rules: edit only ${path.join(unit.module, unit.file)}. Do not add skip/ignore/NOSONAR comments, lifecycle blocks, count = 0, moved/import/removed blocks, null_resource, dynamic blocks, placeholder ARNs or values. Do not delete or rename resources. Prefer adding a new standalone resource (AWS provider v4 style, e.g. aws_s3_bucket_logging, aws_s3_bucket_versioning) over editing the existing block. Reuse resources that already exist in this module (for example an existing log bucket or KMS key) instead of inventing new ones.`,
    `You have no shell: use only file read, search and edit tools. The independent Verifier runs Checkov and Terraform for you. When done, reply with one line: DONE <what you changed>. If it cannot be done safely, change nothing and reply: ESCALATE <reason>.`,
  ];
  if (feedback?.length) lines.push(`Your previous attempt was REJECTED by the independent Verifier for these reasons; fix them:\n- ${feedback.join("\n- ")}`);
  return lines.join("\n");
}

export function runTirion({ worktree, prompt, sessionId, resultFile, onSpawn, timeoutSec = 600 }) {
  const bin = process.env.NS_TIRION || "tirion";
  const args = [
    "-C", worktree, "--prompt", prompt, "--format", "result-json", "--result-file", resultFile,
    "--prompt-permission-mode", "fail-on-ask", "--shell-sandbox", process.env.NS_TIRION_SANDBOX || "required",
    "--no-subagents", "--max-model-requests", String(process.env.NS_TIRION_MAX_REQ || 30), "--timeout", String(timeoutSec),
    "--deny-tool", "webfetch", "--deny-tool", "shell", "--deny-tool", "write_stdin", "--deny-tool", "cargo_*",
    "--session-id", sessionId,
  ];
  if (process.env.NS_TIRION_PROVIDER) args.unshift("--build-provider-profile", process.env.NS_TIRION_PROVIDER);
  if (process.env.NS_TIRION_MODEL) args.unshift("--build-base-model", process.env.NS_TIRION_MODEL);
  const started = Date.now();
  return new Promise((resolve) => {
    const child = spawn(bin, args, { cwd: worktree, detached: true, stdio: ["ignore", "pipe", "pipe"], env: process.env });
    onSpawn?.(child.pid);
    let out = "", err = "";
    child.stdout.on("data", (d) => (out += d)); child.stderr.on("data", (d) => (err += d));
    const killer = setTimeout(() => { try { process.kill(-child.pid, "SIGKILL"); } catch {} }, (timeoutSec + 30) * 1000);
    child.on("close", (code) => {
      clearTimeout(killer);
      let result = null;
      try { result = JSON.parse(fs.readFileSync(resultFile, "utf8")); } catch { try { result = JSON.parse(out); } catch {} }
      const answer = String(result?.answer ?? result?.final_message ?? result?.result ?? out).slice(-2000);
      resolve({ exitCode: code, ms: Date.now() - started, result, answer, stderrTail: err.slice(-1500), args: args.filter((a) => a !== prompt) });
    });
  });
}

export const sha256 = (s) => crypto.createHash("sha256").update(s).digest("hex");

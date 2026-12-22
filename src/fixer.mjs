import { spawn } from 'node:child_process';
import fs from 'node:fs';

export function buildPrompt(unit, tableWhy, feedback) {
  let prompt = `Fix ONE Terraform security finding. File: ${unit.file}. Check: ${unit.check} on resource ${unit.resource}. Guidance: ${tableWhy}.

edit only the unit's file; no skip/ignore/NOSONAR comments, no lifecycle blocks, no count = 0, no moved/import/removed blocks, no null_resource, no dynamic blocks, no placeholder values; do not delete or rename resources; prefer a new standalone AWS provider v4 resource and reuse existing resources (e.g. an existing log bucket); you have no shell; reply DONE <change> or, if it can't be done safely, change nothing and reply ESCALATE <reason>.`;
  if (feedback) {
    if (Array.isArray(feedback)) {
      prompt += `\n\nThe independent Verifier REJECTED your previous attempt: ${feedback.join('\n')}`;
    } else {
      prompt += ` Previous attempt failed with feedback: ${feedback}`;
    }
  }
  return prompt;
}

export function runTirion({ worktree, prompt, sessionId, resultFile, onSpawn, timeoutSec = 300 }) {
  return new Promise((resolve) => {
    const tirionBin = process.env.NS_TIRION || 'tirion';
    const args = [];

    if (process.env.NS_TIRION_PROVIDER) {
      args.push('--build-provider-profile', process.env.NS_TIRION_PROVIDER);
    }
    if (process.env.NS_TIRION_MODEL) {
      args.push('--build-base-model', process.env.NS_TIRION_MODEL);
    }

    args.push(
      '--prompt', prompt,
      '--format', 'result-json',
      '--result-file', resultFile,
      '--prompt-permission-mode', 'fail-on-ask',
      '--shell-sandbox', 'required',
      '--no-subagents',
      '--max-model-requests', process.env.NS_TIRION_MAX_REQ || '30',
      '--timeout', String(timeoutSec),
      '--deny-tool', 'webfetch',
      '--deny-tool', 'shell',
      '--deny-tool', 'write_stdin',
      '--deny-tool', 'cargo_*',
      '--session-id', sessionId,
      '-C', worktree
    );

    const startTime = Date.now();
    const child = spawn(tirionBin, args, {
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe']
    });

    if (onSpawn) {
      onSpawn(child);
    }

    let stderrData = '';
    child.stderr.on('data', (d) => {
      stderrData += d.toString();
    });

    let killed = false;
    const timer = setTimeout(() => {
      killed = true;
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch (e) {
        try { child.kill('SIGKILL'); } catch (err) {}
      }
    }, (timeoutSec + 30) * 1000);

    child.on('close', (code) => {
      clearTimeout(timer);
      const ms = Date.now() - startTime;
      let parsed = null;
      let answer = '';

      try {
        if (fs.existsSync(resultFile)) {
          const content = fs.readFileSync(resultFile, 'utf8');
          parsed = JSON.parse(content);
          answer = parsed.answer || '';
        }
      } catch (e) {
        parsed = { error: e.message };
      }

      // get stderr tail (last 2000 chars)
      const stderrTail = stderrData.length > 2000 ? stderrData.slice(-2000) : stderrData;

      resolve({
        exitCode: killed ? -999 : code,
        ms,
        parsed,
        answer,
        stderrTail
      });
    });
  });
}

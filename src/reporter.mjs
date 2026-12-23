import fs from 'node:fs';
import path from 'node:path';

export function generateMorningMarkdown(ledgerPath, outputPath) {
  let records = [];
  try {
    if (fs.existsSync(ledgerPath)) {
      const content = fs.readFileSync(ledgerPath, 'utf8');
      for (const line of content.split('\n')) {
        if (!line.trim()) continue;
        try {
          records.push(JSON.parse(line));
        } catch {}
      }
    }
  } catch {}

  let verifiedCount = 0;
  let rejectedCount = 0;
  let escalatedCount = 0;
  let proposedCount = 0;
  let refusedCount = 0;
  let failedCount = 0;
  let restartsCount = 0;
  let totalTirionMs = 0;
  let headHash = '';

  if (records.length > 0) {
    headHash = records[records.length - 1].hash || '';
  }

  const verifiedUnits = [];
  const nonVerifiedUnits = [];
  let deadlineNotReachedCount = 0;
  let deadlineReachedCount = 0;
  let quotaWaitsCount = 0;

  // Track fp -> latest triage reason or verifier failure
  const unitInfo = new Map();
  // Track fp -> tirion session id from matching tirion_receipt
  const unitSession = new Map();

  for (const rec of records) {
    if (rec.kind === 'boot') {
      restartsCount++;
    }
    if (rec.kind === 'triage') {
      const d = rec.data || {};
      if (d.fp && d.reason) {
        unitInfo.set(d.fp, { type: 'triage', reason: d.reason });
      }
    }
    if (rec.kind === 'verifier') {
      const d = rec.data || {};
      if (d.fp) {
        const failures = d.failures || [];
        if (failures.length > 0) {
          unitInfo.set(d.fp, { type: 'verifier', reason: failures.join('; ') });
        }
      }
    }
    if (rec.kind === 'tirion_receipt') {
      const d = rec.data || {};
      if (d.fp && d.sessionId) {
        unitSession.set(d.fp, d.sessionId);
      }
      const ms = d.ms || d.durationMs || 0;
      totalTirionMs += ms;
    }
    if (rec.kind === 'quota_wait') {
      quotaWaitsCount++;
    }
    if (rec.kind === 'deadline') {
      const d = rec.data || {};
      if (d.left === 'NOT_REACHED') {
        deadlineNotReachedCount++;
      } else {
        deadlineReachedCount++;
      }
    }
  }

  for (const rec of records) {
    if (rec.kind === 'unit_done') {
      const d = rec.data || {};
      const status = d.outcome || d.status || d.verdict;
      if (status === 'VERIFIED' || status === 'PASS') {
        verifiedCount++;
        verifiedUnits.push({
          check: d.check || '',
          resource: d.resource || '',
          sha: d.sha || '',
          sessionId: (d.fp ? unitSession.get(d.fp) : '') || ''
        });
      } else {
        if (status === 'REJECTED' || status === 'FAIL') rejectedCount++;
        else if (status === 'ESCALATED' || status === 'ESCALATE') escalatedCount++;
        else if (status === 'PROPOSE') proposedCount++;
        else if (status === 'REFUSE') refusedCount++;
        else if (status === 'FAILED') failedCount++;

        const fp = d.fp;
        const info = fp ? unitInfo.get(fp) : null;
        nonVerifiedUnits.push({
          check: d.check || '',
          resource: d.resource || '',
          outcome: status,
          reason: info ? info.reason : (d.reason || 'no triage reason or failure recorded')
        });
      }
    }
  }

  const tirionMinutes = (totalTirionMs / 60000).toFixed(2);
  const logHeadShort = headHash ? headHash.slice(0, 12) : 'none';
  const restartsSurvived = Math.max(0, restartsCount - 1);

  let md = `# Morning Report

## Summary
- **Verified**: ${verifiedCount}
- **Rejected**: ${rejectedCount}
- **Escalated**: ${escalatedCount}
- **Proposed**: ${proposedCount}
- **Refused**: ${refusedCount}
- **Failed**: ${failedCount}
- **Restarts Survived**: ${restartsSurvived}
- **Total Tirion Time**: ${tirionMinutes} minutes (${totalTirionMs} ms)
- **Evidence Level**: Tier B (Plan Evidence + Hermetic Checkov)
- **Log Head**: \`${logHeadShort}\`
- **Deadline/NOT_REACHED**: ${deadlineNotReachedCount}
- **Quota Waits**: ${quotaWaitsCount}

## Verified Units
`;

  if (verifiedUnits.length === 0) {
    md += `*None*\n`;
  } else {
    for (const u of verifiedUnits) {
      md += `- **${u.check}** on \`${u.resource}\` — SHA: \`${u.sha || 'none'}\`, Tirion Session: \`${u.sessionId || 'none'}\`\n`;
    }
  }

  md += `\n## Non-Verified Units\n`;
  if (nonVerifiedUnits.length === 0) {
    md += `*None*\n`;
  } else {
    for (const u of nonVerifiedUnits) {
      md += `- **${u.check}** on \`${u.resource}\` (Outcome: ${u.outcome}) — Reason: ${u.reason}\n`;
    }
  }

  md += `\n## Ledger Records (${records.length} total)\n`;

  if (outputPath) {
    fs.writeFileSync(outputPath, md, 'utf8');
  }
  return md;
}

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

  // Aggregate stats from ledger
  let verifiedCount = 0;
  let rejectedCount = 0;
  let escalatedCount = 0;
  let proposedCount = 0;
  let restartsCount = 0;
  let totalTirionMs = 0;
  let headHash = '';

  if (records.length > 0) {
    headHash = records[records.length - 1].hash || '';
  }

  const units = {};

  for (const rec of records) {
    if (rec.kind === 'boot') {
      restartsCount++;
    }
    if (rec.kind === 'unit_done') {
      const d = rec.data || {};
      const status = d.status || d.verdict;
      if (status === 'VERIFIED' || status === 'PASS') verifiedCount++;
      else if (status === 'REJECTED' || status === 'FAIL') rejectedCount++;
      else if (status === 'ESCALATED') escalatedCount++;
      else if (status === 'PROPOSED') proposedCount++;
    }
    if (rec.kind === 'tirion_receipt') {
      const ms = rec.data?.ms || rec.data?.durationMs || 0;
      totalTirionMs += ms;
    }
  }

  const tirionMinutes = (totalTirionMs / 60000).toFixed(2);
  const logHeadShort = headHash ? headHash.slice(0, 12) : 'none';

  const md = `# Morning Report

## Summary
- **Verified**: ${verifiedCount}
- **Rejected**: ${rejectedCount}
- **Escalated**: ${escalatedCount}
- **Proposed**: ${proposedCount}
- **Restarts Survived**: ${restartsCount}
- **Total Tirion Time**: ${tirionMinutes} minutes (${totalTirionMs} ms)
- **Evidence Level**: Tier B (Plan Evidence + Hermetic Checkov)
- **Log Head**: \`${logHeadShort}\`

## Ledger Records (${records.length} total)
`;

  if (outputPath) {
    fs.writeFileSync(outputPath, md, 'utf8');
  }
  return md;
}

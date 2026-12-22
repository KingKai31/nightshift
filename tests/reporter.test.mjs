// Reporter acceptance (fixture rewritten by Claude for T17: the real log shape written by night.mjs).
import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { generateMorningMarkdown } from '../src/reporter.mjs';
import { publishDraftPR } from '../src/publisher.mjs';

test('reporter generates MORNING.md from the real run-log shape', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reporter-'));
  const logPath = path.join(tmpDir, 'run-log.jsonl');
  const outPath = path.join(tmpDir, 'MORNING.md');
  const at = new Date().toISOString();
  const recs = [
    ['boot', { generation: 1 }],
    ['triage', { fp: 'f1', check: 'CKV_AWS_18', resource: 'aws_s3_bucket.data', decision: 'AUTOFIX', reason: 'add logging' }],
    ['tirion_receipt', { fp: 'f1', attempt: 1, sessionId: 'ns-f1-g1-a1', ms: 120000 }],
    ['verifier', { fp: 'f1', attempt: 1, verdict: 'PASS', failures: [], class: 'SAFE_WITHIN_MODEL' }],
    ['unit_done', { fp: 'f1', check: 'CKV_AWS_18', resource: 'aws_s3_bucket.data', outcome: 'VERIFIED', attempts: 1, sha: 'deadbeefcafe' }],
    ['boot', { generation: 2 }],
    ['triage', { fp: 'f2', check: 'CKV_AWS_16', resource: 'aws_db_instance.default', decision: 'PROPOSE', reason: 'storage_encrypted forces replacement' }],
    ['unit_done', { fp: 'f2', check: 'CKV_AWS_16', resource: 'aws_db_instance.default', outcome: 'PROPOSE', attempts: 0, sha: null }],
    ['quota_wait', { fp: 'f3', until: at }],
    ['unit_done', { fp: 'f3', check: 'CKV_AWS_18', resource: 'aws_s3_bucket.logs', outcome: 'REJECTED', attempts: 3, sha: null }],
    ['deadline', { left: 'NOT_REACHED' }],
  ];
  fs.writeFileSync(logPath, recs.map(([kind, data], i) => JSON.stringify({ seq: i + 1, at, pid: 1, kind, data, prev: null, hash: 'h' + i })).join('\n') + '\n');
  const md = generateMorningMarkdown(logPath, outPath);
  assert.ok(fs.existsSync(outPath));
  assert.match(md, /Verified\D{0,6}1\b/i, 'verified count 1');
  assert.match(md, /Restarts? survived\D{0,6}1\b/i, 'restarts = boots - 1 = 1');
  assert.ok(md.includes('aws_s3_bucket.data') && md.includes('deadbeefcafe') && md.includes('ns-f1-g1-a1'), 'verified unit with sha and Tirion session');
  assert.ok(md.includes('storage_encrypted forces replacement'), 'refusal / proposal reason listed');
  assert.ok(md.includes('aws_s3_bucket.logs'), 'rejected unit listed');
  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('publisher requires token', async () => {
  const saved = { GH_TOKEN: process.env.GH_TOKEN, GITHUB_TOKEN: process.env.GITHUB_TOKEN };
  delete process.env.GH_TOKEN; delete process.env.GITHUB_TOKEN;
  try {
    await assert.rejects(async () => {
      await publishDraftPR({ owner: 'test', repo: 'test', branch: 'night', token: '' });
    }, /No GitHub token provided/);
  } finally {
    for (const [k, v] of Object.entries(saved)) if (v !== undefined) process.env[k] = v;
  }
});

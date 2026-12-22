import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { generateMorningMarkdown } from '../src/reporter.mjs';
import { publishDraftPR } from '../src/publisher.mjs';

test('reporter generates MORNING.md from ledger', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reporter-'));
  const ledgerPath = path.join(tmpDir, 'chain.log');
  const outPath = path.join(tmpDir, 'MORNING.md');

  // Write mock ledger records
  const records = [
    { seq: 1, at: new Date().toISOString(), pid: 123, kind: 'boot', data: {}, prev: null, hash: 'abc111' },
    { seq: 2, at: new Date().toISOString(), pid: 123, kind: 'tirion_receipt', data: { ms: 120000 }, prev: 'abc111', hash: 'abc222' },
    { seq: 3, at: new Date().toISOString(), pid: 123, kind: 'unit_done', data: { status: 'VERIFIED' }, prev: 'abc222', hash: 'abc333' }
  ];

  fs.writeFileSync(ledgerPath, records.map(r => JSON.stringify(r)).join('\n') + '\n', 'utf8');

  const md = generateMorningMarkdown(ledgerPath, outPath);
  assert.ok(md.includes('Verified**: 1'));
  assert.ok(md.includes('Restarts Survived**: 1'));
  assert.ok(md.includes('2.00 minutes'));
  assert.ok(md.includes('abc333'));
  assert.strictEqual(fs.existsSync(outPath), true);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('publisher requires token', async () => {
  await assert.rejects(async () => {
    await publishDraftPR({ owner: 'test', repo: 'test', branch: 'night', token: '' });
  }, /No GitHub token provided/);
});

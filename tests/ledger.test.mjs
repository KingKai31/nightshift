import test from 'node:test';
import assert from 'node:assert';
import { openLedger } from '../src/ledger.mjs';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'path';

test('openLedger creates ledger and fences old processes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ledger-test-'));
  try {
    const l1 = openLedger(dir);
    assert.strictEqual(l1.gen, 1);
    
    // Simulate process conflict
    assert.throws(() => openLedger(dir), /another Night Lead is alive/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('addUnits is idempotent', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ledger-test-'));
  try {
    const l = openLedger(dir);
    const units = [{
      fp: '1234567890abcdef',
      repo: 'r',
      module: 'm',
      check_id: 'C1',
      check_name: 'N1',
      resource: 'res',
      file: 'f',
      lines: { start: 1, end: 2 }
    }];
    l.addUnits(units);
    l.addUnits(units);
    const pending = l.pendingUnits(10);
    assert.strictEqual(pending.length, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

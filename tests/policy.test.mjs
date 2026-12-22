import test from 'node:test';
import assert from 'node:assert';
import { ORDER, tableDecision, admit } from '../src/policy.mjs';

test('ORDER and tableDecision', () => {
  assert.ok(Array.isArray(ORDER));
  assert.strictEqual(tableDecision('CKV_AWS_18'), 'AUTOFIX');
  assert.strictEqual(tableDecision('CKV_AWS_16'), 'PROPOSE');
  assert.strictEqual(tableDecision('ESCALATE'), 'ESCALATE');
  assert.strictEqual(tableDecision('UNKNOWN_CHECK'), 'ESCALATE');
});

test('admit function - strictness and unknown', () => {
  const res1 = admit('CKV_AWS_16', 'AUTOFIX');
  assert.strictEqual(res1.final, 'PROPOSE');
  assert.strictEqual(res1.tightened, true);

  const res2 = admit('CKV_UNKNOWN_999', 'AUTOFIX');
  assert.strictEqual(res2.final, 'ESCALATE');

  const res3 = admit('CKV_AWS_18', 'UNKNOWN_DECISION');
  assert.strictEqual(res3.final, 'ESCALATE');
});

test('only tightens test (exhaustive over standard checks)', () => {
  const checks = [
    'CKV_AWS_18', 'CKV_AWS_21', 'CKV_AWS_19', 'CKV2_AWS_6', 'CKV2_AWS_61',
    'CKV_AWS_16', 'CKV_AWS_3', 'CKV_AWS_144', 'CKV_AWS_145', 'CKV2_AWS_62'
  ];
  const decisions = ['AUTOFIX', 'PROPOSE', 'ESCALATE', 'REFUSE'];

  for (const check of checks) {
    for (const dec of decisions) {
      const res = admit(check, dec);
      assert.ok(res.final);
      assert.ok(ORDER.includes(res.final));
      const tableDec = tableDecision(check);
      const tableIdx = ORDER.indexOf(tableDec);
      const finalIdx = ORDER.indexOf(res.final);
      const propIdx = ORDER.indexOf(dec);
      const expectedIdx = Math.max(tableIdx, propIdx);
      assert.strictEqual(finalIdx, expectedIdx);
    }
  }
});

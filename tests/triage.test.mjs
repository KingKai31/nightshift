import test from 'node:test';
import assert from 'node:assert';
import { runTriage } from '../src/triage.mjs';

test('triage agent handles missing key and basic calls', async () => {
  const res = await runTriage({ check: 'CKV_AWS_16', resource: 'aws_db_instance.x', file: 'main.tf' }, { apiKey: '' });
  assert.strictEqual(res.decision, 'ESCALATE');
  assert.ok(res.reason);
});



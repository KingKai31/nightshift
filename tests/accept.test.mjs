import test from 'node:test';
import assert from 'node:assert';
import { spawnSync } from 'node:child_process';

test('Accept command: node --test tests/policy.test.mjs', () => {
  const result = spawnSync(process.execPath, ['--test', 'tests/policy.test.mjs'], { encoding: 'utf8' });
  console.log(result.stdout);
  console.error(result.stderr);
  assert.strictEqual(result.status, 0, 'Tests must pass successfully');
});

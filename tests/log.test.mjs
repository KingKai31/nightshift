import test from 'node:test';
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { ChainLog } from '../src/log.mjs';

test('ChainLog basic write, verify script, and tamper detection', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'chainlog-'));
  const logFile = path.join(tmpDir, 'test.jsonl');

  const logger = new ChainLog(logFile);
  logger.write('info', { message: 'hello world', token: 'secret-token-123' });
  logger.write('action', { user: 'alice', openai_key: 'sk-proj-abcdef1234567890' });
  logger.write('metric', { count: 42 });

  // Check file mode 600
  const stats = fs.statSync(logFile);
  const mode = stats.mode & 0o777;
  assert.strictEqual(mode, 0o600);

  // Verify via python script using node child_process exec
  const { execSync } = await import('node:child_process');
  const pythonScript = path.resolve('scripts/verify_log.py');
  
  fs.chmodSync(pythonScript, 0o755);
  const out = execSync(`python3 ${pythonScript} ${logFile}`, { env: { ...process.env, NS_LOG_ROOT: tmpDir } }).toString();
  assert.match(out, /OK 3 records, head/);

  // Tamper with one byte in the file
  const content = fs.readFileSync(logFile, 'utf8');
  // Replace a character or corrupt it
  const corrupted = content.replace('hello world', 'hacked world');
  fs.writeFileSync(logFile, corrupted, 'utf8');

  // Expect python verification to fail
  let failed = false;
  try {
    execSync(`python3 ${pythonScript} ${logFile}`, { env: { ...process.env, NS_LOG_ROOT: tmpDir }, stdio: 'pipe' });
  } catch (err) {
    failed = true;
  }
  assert.strictEqual(failed, true);

  // Test path outside allowed roots exits 2
  let outsideFailed = false;
  let exitCode = 0;
  const outsideFile = path.join(os.tmpdir(), 'outside.jsonl');
  fs.writeFileSync(outsideFile, '{"seq":1}\n');
  try {
    execSync(`python3 ${pythonScript} ${outsideFile}`, { env: { ...process.env, NS_LOG_ROOT: tmpDir }, stdio: 'pipe' });
  } catch (err) {
    outsideFailed = true;
    exitCode = err.status;
  }
  assert.strictEqual(outsideFailed, true);
  assert.strictEqual(exitCode, 2);

  // Cleanup
  fs.rmSync(tmpDir, { recursive: true, force: true });
  try { fs.unlinkSync(outsideFile); } catch {}
});

import test from 'node:test';
import assert from 'node:assert';
import { buildPrompt, runTirion } from '../src/fixer.mjs';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

test('buildPrompt constructs prompt correctly', () => {
  const unit = {
    check: 'CKV_AWS_18',
    file: 'terraform/aws/s3.tf',
    resource: 'aws_s3_bucket.bucket1',
    code: 'resource "aws_s3_bucket" "bucket1" {}'
  };
  const prompt = buildPrompt(unit, 'logging via new aws_s3_bucket_logging', 'some feedback');
  assert.ok(prompt.includes('CKV_AWS_18'));
  assert.ok(prompt.includes('terraform/aws/s3.tf'));
  assert.ok(prompt.includes('aws_s3_bucket.bucket1'));
  assert.ok(prompt.includes('logging via new aws_s3_bucket_logging'));
  assert.ok(prompt.includes('some feedback'));
});

test('buildPrompt handles feedback array', () => {
  const unit = {
    check: 'CKV_AWS_18',
    file: 'terraform/aws/s3.tf',
    resource: 'aws_s3_bucket.bucket1'
  };
  const feedback = ['bad approach', 'try again'];
  const prompt = buildPrompt(unit, 'do it', feedback);
  assert.ok(prompt.includes('The independent Verifier REJECTED your previous attempt:'));
  assert.ok(prompt.includes('bad approach'));
  assert.ok(prompt.includes('try again'));
});

  test('runTirion passes flags', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tirion-test-flags-'));
    const worktree = path.join(tmpDir, 'repo');
    fs.mkdirSync(worktree, { recursive: true });
    
    const resultFile = path.join(tmpDir, 'result.json');
    const fakeTirionPath = path.resolve('tests/fake_tirion.sh');
    const oldNsTirion = process.env.NS_TIRION;
    process.env.NS_TIRION = fakeTirionPath;
    process.env.NS_TIRION_PROVIDER = 'aws';
    process.env.NS_TIRION_MODEL = 'v4';
    process.env.NS_TIRION_MAX_REQ = '5';

    try {
      const res = await runTirion({
        worktree,
        prompt: 'test',
        sessionId: 'test-session',
        resultFile,
        timeoutSec: 10
      });
      assert.strictEqual(res.exitCode, 0);
    } finally {
      if (oldNsTirion !== undefined) {
        process.env.NS_TIRION = oldNsTirion;
      } else {
        delete process.env.NS_TIRION;
      }
      delete process.env.NS_TIRION_PROVIDER;
      delete process.env.NS_TIRION_MODEL;
      delete process.env.NS_TIRION_MAX_REQ;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('runTirion spawns fake tirion and returns result', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tirion-test-'));
    const worktree = path.join(tmpDir, 'repo');
    fs.mkdirSync(worktree, { recursive: true });
    fs.writeFileSync(path.join(worktree, 's3.tf'), 'resource "aws_s3_bucket" "bucket1" {}\n');
  
    const resultFile = path.join(tmpDir, 'result.json');
    const fakeTirionPath = path.resolve('tests/fake_tirion.sh');
  
    // Set process.env.NS_TIRION to fake tirion script
    const oldNsTirion = process.env.NS_TIRION;
    process.env.NS_TIRION = fakeTirionPath;
  
    try {
      const res = await runTirion({
        worktree,
        prompt: 'Fix ONE Terraform security finding. File: s3.tf.\nCheck CKV_AWS_18 on resource aws_s3_bucket.bucket1 now.',
        sessionId: 'test-session-123',
        resultFile,
        timeoutSec: 10
      });
  
      assert.strictEqual(res.exitCode, 0);
      assert.deepStrictEqual(res.parsed, { answer: 'DONE added logging' });
      assert.strictEqual(res.answer, 'DONE added logging');
    } finally {
      if (oldNsTirion !== undefined) {
        process.env.NS_TIRION = oldNsTirion;
      } else {
        delete process.env.NS_TIRION;
      }
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
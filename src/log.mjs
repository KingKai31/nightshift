import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

export class ChainLog {
  constructor(filePath) {
    this.filePath = filePath;
    this.seq = 0;
    this.prev = null;
    this._initFile();
  }

  _initFile() {
    // Ensure parent directory exists or file can be created with mode 600
    try {
      if (fs.existsSync(this.filePath)) {
        // Ensure existing file is 600
        try {
          fs.chmodSync(this.filePath, 0o600);
        } catch {}

        const content = fs.readFileSync(this.filePath, 'utf8');
        const lines = content.split('\n');
        for (const line of lines) {
          if (!line.trim()) continue;
          try {
            const rec = JSON.parse(line);
            if (typeof rec.seq === 'number' && rec.seq > this.seq) {
              this.seq = rec.seq;
            }
            if (rec.hash) {
              this.prev = rec.hash;
            }
          } catch {}
        }
      } else {
        // Create empty file with mode 600
        const fd = fs.openSync(this.filePath, 'w', 0o600);
        fs.closeSync(fd);
      }
    } catch (err) {
      // Fallback if directory creation needed
      const dir = path.dirname(this.filePath);
      fs.mkdirSync(dir, { recursive: true });
      if (!fs.existsSync(this.filePath)) {
        const fd = fs.openSync(this.filePath, 'w', 0o600);
        fs.closeSync(fd);
      } else {
        try {
          fs.chmodSync(this.filePath, 0o600);
        } catch {}
      }
    }
  }

  _redact(data) {
    if (data === null || typeof data !== 'object') {
      if (typeof data === 'string') {
        return this._redactString(data);
      }
      return data;
    }

    if (Array.isArray(data)) {
      return data.map(item => this._redact(item));
    }

    const redacted = {};
    const keyRegex = /key|token|secret|password/i;

    for (const [k, v] of Object.entries(data)) {
      if (keyRegex.test(k)) {
        redacted[k] = '[REDACTED]';
      } else {
        redacted[k] = this._redact(v);
      }
    }
    return redacted;
  }

  _redactString(str) {
    // Redact strings that look like Google/OpenAI/GitHub/Sonar keys or tokens
    // Patterns:
    // OpenAI: sk-[a-zA-Z0-9_-]{20,}
    // GitHub: ghp_[a-zA-Z0-9]{36}, github_pat_[a-zA-Z0-9_]{20,}
    // Google: AIza[0-9A-Za-z-_]{35}
    // Sonar: squ_[a-f0-9]{40} or similar tokens
    const openaiRegex = /\bsk-[a-zA-Z0-9_-]{20,}\b/g;
    const githubRegex = /\b(ghp_[a-zA-Z0-9]{36}|github_pat_[a-zA-Z0-9_]{20,})\b/g;
    const googleRegex = /\bAIza[0-9A-Za-z-_]{35}\b/g;
    const genericKeyRegex = /\b(squ_|sqp_)[a-zA-Z0-9_-]{20,}\b/g;

    let res = str
      .replace(openaiRegex, '[REDACTED]')
      .replace(githubRegex, '[REDACTED]')
      .replace(googleRegex, '[REDACTED]')
      .replace(genericKeyRegex, '[REDACTED]');

    return res;
  }

  write(kind, data) {
    this.seq += 1;
    const at = new Date().toISOString();
    const pid = process.pid;
    const sanitizedData = this._redact(data);

    const record = {
      seq: this.seq,
      at,
      pid,
      kind,
      data: sanitizedData,
      prev: this.prev
    };

    // Calculate hash of record without hash
    const canonical = JSON.stringify(record);
    const hash = crypto.createHash('sha256').update(canonical).digest('hex');

    const finalRecord = {
      ...record,
      hash
    };

    const line = JSON.stringify(finalRecord) + '\n';

    // Append to file, fsync, ensure mode 600
    let fd;
    try {
      fd = fs.openSync(this.filePath, 'a', 0o600);
      fs.writeSync(fd, line);
      fs.fsyncSync(fd);
    } finally {
      if (fd !== undefined) {
        fs.closeSync(fd);
      }
    }

    this.prev = hash;
    return finalRecord;
  }
}

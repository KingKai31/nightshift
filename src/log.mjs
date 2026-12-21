// Hash-chained JSONL run log. Each line carries prev hash; verify_log.py checks the chain.
import fs from "node:fs";
import crypto from "node:crypto";
export class ChainLog {
  constructor(file) {
    this.file = file;
    this.prev = "0".repeat(64);
    this.seq = 0;
    if (fs.existsSync(file)) {
      const lines = fs.readFileSync(file, "utf8").trim().split("\n").filter(Boolean);
      if (lines.length) { const last = JSON.parse(lines.at(-1)); this.prev = last.hash; this.seq = last.seq + 1; }
    }
  }
  write(kind, data = {}) {
    const body = { seq: this.seq, at: new Date().toISOString(), pid: process.pid, kind, data: redact(data), prev: this.prev };
    const hash = crypto.createHash("sha256").update(JSON.stringify(body)).digest("hex");
    const line = JSON.stringify({ ...body, hash });
    const fd = fs.openSync(this.file, "a", 0o600); fs.writeSync(fd, line + "\n"); fs.fsyncSync(fd); fs.closeSync(fd);
    this.prev = hash; this.seq++;
    console.log(`[${body.at}] ${kind} ${JSON.stringify(body.data).slice(0, 240)}`);
    return hash;
  }
}
const SECRET = /(AIza[0-9A-Za-z_-]{20,}|sk-[A-Za-z0-9_-]{20,}|gh[pousr]_[A-Za-z0-9]{20,}|squ_[A-Za-z0-9]{20,}|sqp_[A-Za-z0-9]{20,})/g;
export function redact(v) {
  if (typeof v === "string") return v.replace(SECRET, "[REDACTED]");
  if (Array.isArray(v)) return v.map(redact);
  if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, /key|token|secret|password/i.test(k) && typeof x === "string" ? "[REDACTED]" : redact(x)]));
  return v;
}

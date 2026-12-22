import { DatabaseSync } from 'node:sqlite';
import { randomBytes, createHash } from 'node:crypto';
import { mkdirSync, writeFileSync, existsSync, rmSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { execSync, spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';

export function openLedger(workDir) {
  const dbPath = join(workDir, 'ledger.db');
  const pid = process.pid;
  
  // Ensure the files are 600
  // Note: DatabaseSync in node:sqlite doesn't have an option to set file mode,
  // but we can set it via chmod if it's a file.
  if (existsSync(dbPath)) {
    try {
      execSync(`chmod 600 ${dbPath}`);
    } catch(e) {}
  }
  const db = new DatabaseSync(dbPath);
  db.exec(`PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL;`);
  
  db.exec(`
    CREATE TABLE IF NOT EXISTS run_lock (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      pid INTEGER,
      generation INTEGER,
      boot_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS units (
      fp TEXT PRIMARY KEY,
      repo TEXT,
      module TEXT,
      check_id TEXT,
      check_name TEXT,
      resource TEXT,
      file TEXT,
      lines TEXT,
      state TEXT DEFAULT 'NEW',
      decision TEXT,
      attempts INTEGER,
      commit_sha TEXT,
      card TEXT,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS children (
      pid INTEGER PRIMARY KEY,
      fp TEXT,
      generation INTEGER
    );
    CREATE TABLE IF NOT EXISTS meta (
      k TEXT PRIMARY KEY,
      v TEXT
    );
  `);

  // Handle run_lock logic
  const row = db.prepare('SELECT * FROM run_lock WHERE id = 1').get();
  let generation = 1;
  if (row) {
    // Check if another process is alive
    try {
      process.kill(row.pid, 0);
      throw new Error("another Night Lead is alive");
    } catch (e) {
      if (e.code !== 'ESRCH') throw e;
    }
    generation = (row.generation || 0) + 1;
    db.prepare('UPDATE run_lock SET pid = ?, generation = ? WHERE id = 1').run(pid, generation);
  } else {
    db.prepare('INSERT INTO run_lock (id, pid, generation) VALUES (1, ?, 1)').run(pid);
  }

  const fenced = () => {
    const row = db.prepare('SELECT pid, generation FROM run_lock WHERE id = 1').get();
    if (row.pid !== pid || row.generation !== generation) {
      throw new Error("fenced out");
    }
  };

  return {
    db,
    gen: generation,
    fenced,
    meta: (k, v) => {
      if (v === undefined) {
        const res = db.prepare('SELECT v FROM meta WHERE k = ?').get(k);
        return res ? res.v : undefined;
      }
      db.prepare('INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)').run(k, v);
    },
    addUnits: (units) => {
      const stmt = db.prepare(`
        INSERT OR IGNORE INTO units (fp, repo, module, check_id, check_name, resource, file, lines)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const u of units) {
        stmt.run(u.fp, u.repo, u.module, u.check_id, u.check_name, u.resource, u.file, JSON.stringify(u.lines));
      }
    },
    pendingUnits: (max) => {
      // Need to handle CKV_AWS_18 first
      return db.prepare(`
        SELECT * FROM units WHERE state != 'DONE'
        ORDER BY (check_id = 'CKV_AWS_18') DESC
        LIMIT ?
      `).all(max).map(r => ({...r}));
    },
    setUnit: (fp, fields) => {
      fenced();
      const keys = Object.keys(fields);
      if (keys.length === 0) return;
      const setClause = keys.map(k => `${k} = ?`).join(', ');
      db.prepare(`UPDATE units SET ${setClause} WHERE fp = ?`).run(...Object.values(fields), fp);
    },
    addChild: (childPid, fp) => {
      db.prepare('INSERT INTO children (pid, fp, generation) VALUES (?, ?, ?)').run(childPid, fp, generation);
    },
    clearChildren: () => {
      db.prepare('DELETE FROM children').run();
    },
    children: () => db.prepare('SELECT * FROM children').all().map(r => ({...r}))
  };
}

export function bootCleanup(ledger, repoDirs) {
  const children = ledger.children();
  let count = 0;
  for (const child of children) {
    try {
      process.kill(-child.pid, 'SIGKILL');
      count++;
    } catch (e) {}
  }
  ledger.clearChildren();
  for (const repo of repoDirs) {
    try {
      rmSync(join(repo, '.git/index.lock'));
    } catch (e) {}
    try {
      execSync(`git -C ${repo} worktree prune`);
    } catch (e) {}
  }
  return count;
}

export function scout({ repo, module, base, checks, checkov }) {
  const dir = join(repo, module);
  const home = mkdtempSync(join(tmpdir(), "scout-"));
  try {
    const r = spawnSync(checkov || "checkov", ["-d", dir, "--framework", "terraform", "-o", "json", "--compact", "--skip-download"], { cwd: "/", encoding: "utf8", maxBuffer: 1 << 28, env: { ...process.env, HOME: home } });
    if (r.status !== 0 && r.status !== 1) {
      throw new Error(`checkov failed: ${r.stderr}`);
    }
    let j;
    try {
      j = JSON.parse(r.stdout);
    } catch (e) {
      throw new Error(`checkov output not JSON: ${r.stderr}`);
    }
    const reports = Array.isArray(j) ? j : [j];
    const results = [];
    for (const report of reports) {
      if (report.results && report.results.failed_checks) {
        for (const c of report.results.failed_checks) {
          if (checks.length === 0 || checks.includes(c.check_id)) {
            const file = c.file_path.startsWith("/") ? c.file_path.slice(1) : c.file_path;
            const fp = createHash('sha256').update(`${c.check_id}|${c.resource}|${file}|${base}|${repo}`).digest('hex').slice(0, 16);
            results.push({
              fp,
              repo,
              module,
              check_id: c.check_id,
              check_name: c.check_name,
              resource: c.resource,
              file,
              lines: JSON.stringify(c.file_line_range)
            });
          }
        }
      }
    }
    return results;
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

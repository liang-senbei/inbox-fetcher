// Team account registry — a SQLite record of every account we've verified or
// used, so anyone can look up "which accounts did the team use, with full
// details" straight off the server. Backs the batch-check (/api/check) and the
// mail fetch (/api/mail): every login attempt is logged here.
//
// Storage: Node's built-in `node:sqlite` (NO extra dependency — the project's
// stance is "only imapflow + mailparser"). Requires Node 22 run with
// `--experimental-sqlite`.
//
// SECURITY: the DB holds real credentials in plaintext BY DESIGN (team-internal
// tool, guarded by the API token). The file lives in a git-ignored `data/` dir
// and MUST NEVER be committed — this is a PUBLIC repo. See .gitignore.
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
// Default <repo>/data/accounts.db; override with ACCOUNTS_DB_PATH.
const DB_PATH = process.env.ACCOUNTS_DB_PATH || path.join(HERE, '..', 'data', 'accounts.db');

let db = null;

export function getDb() {
  if (db) return db;
  fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
  db = new DatabaseSync(DB_PATH);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec(`
    CREATE TABLE IF NOT EXISTS accounts (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      email           TEXT NOT NULL,
      email_type      TEXT NOT NULL,
      provider        TEXT,
      secret          TEXT,            -- password / app password (plaintext)
      refresh_token   TEXT,            -- microsoft oauth
      client_id       TEXT,            -- microsoft oauth
      card            TEXT,            -- original "email----secret[----rt----cid]" line
      host            TEXT,
      status          TEXT,            -- 'alive' | 'dead'
      inbox_count     INTEGER,         -- INBOX message count at last successful login
      last_error      TEXT,
      source          TEXT,            -- 'check' | 'fetch'
      note            TEXT,
      first_seen_at   TEXT NOT NULL,
      last_checked_at TEXT NOT NULL,
      check_count     INTEGER NOT NULL DEFAULT 0,
      alive_count     INTEGER NOT NULL DEFAULT 0,
      UNIQUE(email, email_type)
    );
    CREATE INDEX IF NOT EXISTS idx_accounts_status ON accounts(status);
    CREATE INDEX IF NOT EXISTS idx_accounts_type   ON accounts(email_type);
    CREATE INDEX IF NOT EXISTS idx_accounts_email  ON accounts(email);

    CREATE TABLE IF NOT EXISTS check_log (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      account_id  INTEGER,
      email       TEXT,
      email_type  TEXT,
      ok          INTEGER,             -- 0 | 1
      inbox       INTEGER,
      error       TEXT,
      source      TEXT,
      checked_at  TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_log_account ON check_log(account_id);
    CREATE INDEX IF NOT EXISTS idx_log_email   ON check_log(email);
  `);
  return db;
}

// Record one login attempt against an account. `rec`:
//   { email, email_type, provider?, secret?, refresh_token?, client_id?,
//     card?, host?, ok:boolean, inbox?:number|null, error?, source? }
// Upserts the accounts row (keeps first_seen_at, bumps counters) and appends a
// check_log entry. NEVER throws — a DB hiccup must not break the mail path.
export function recordCheck(rec, nowISO) {
  try {
    const d = getDb();
    const now = nowISO || new Date().toISOString();
    const status = rec.ok ? 'alive' : 'dead';
    const inbox = rec.inbox ?? null;
    const aliveInc = rec.ok ? 1 : 0;

    d.prepare(`
      INSERT INTO accounts
        (email, email_type, provider, secret, refresh_token, client_id, card, host,
         status, inbox_count, last_error, source, first_seen_at, last_checked_at,
         check_count, alive_count)
      VALUES (?,?,?,?,?,?,?,?, ?,?,?,?, ?,?, 1, ?)
      ON CONFLICT(email, email_type) DO UPDATE SET
        provider        = COALESCE(excluded.provider, accounts.provider),
        secret          = COALESCE(NULLIF(excluded.secret,''), accounts.secret),
        refresh_token   = COALESCE(NULLIF(excluded.refresh_token,''), accounts.refresh_token),
        client_id       = COALESCE(NULLIF(excluded.client_id,''), accounts.client_id),
        card            = COALESCE(NULLIF(excluded.card,''), accounts.card),
        host            = COALESCE(excluded.host, accounts.host),
        status          = excluded.status,
        inbox_count     = excluded.inbox_count,
        last_error      = excluded.last_error,
        source          = excluded.source,
        last_checked_at = excluded.last_checked_at,
        check_count     = accounts.check_count + 1,
        alive_count     = accounts.alive_count + ?
    `).run(
      rec.email || '', rec.email_type || '', rec.provider || null,
      rec.secret || '', rec.refresh_token || '', rec.client_id || '',
      rec.card || '', rec.host || null,
      status, inbox, rec.error || null, rec.source || 'check',
      now, now, aliveInc,
      aliveInc,
    );

    const row = d.prepare('SELECT id FROM accounts WHERE email=? AND email_type=?')
      .get(rec.email || '', rec.email_type || '');
    d.prepare(`
      INSERT INTO check_log (account_id, email, email_type, ok, inbox, error, source, checked_at)
      VALUES (?,?,?,?,?,?,?,?)
    `).run(
      row ? row.id : null, rec.email || '', rec.email_type || '',
      rec.ok ? 1 : 0, inbox, rec.error || null, rec.source || 'check', now,
    );
    return true;
  } catch (e) {
    console.error('recordCheck failed:', e.message);
    return false;
  }
}

// Record a batch, stamping them all with one timestamp.
export function recordChecks(records, nowISO) {
  const now = nowISO || new Date().toISOString();
  let n = 0;
  for (const r of records) if (recordCheck(r, now)) n++;
  return n;
}

// Query accounts with optional filters:
//   { type?, status?, q?, limit?, offset? }
export function queryAccounts(opts = {}) {
  const d = getDb();
  const where = [];
  const args = [];
  if (opts.type && opts.type !== 'all') { where.push('email_type = ?'); args.push(opts.type); }
  if (opts.status && opts.status !== 'all') { where.push('status = ?'); args.push(opts.status); }
  if (opts.q) { where.push('(email LIKE ? OR card LIKE ?)'); args.push(`%${opts.q}%`, `%${opts.q}%`); }
  const clause = where.length ? 'WHERE ' + where.join(' AND ') : '';

  const total = d.prepare(`SELECT COUNT(*) c FROM accounts ${clause}`).get(...args).c;
  const limit = Math.min(Math.max(Number(opts.limit) || 200, 1), 1000);
  const offset = Math.max(Number(opts.offset) || 0, 0);
  const accounts = d.prepare(
    `SELECT * FROM accounts ${clause} ORDER BY last_checked_at DESC LIMIT ? OFFSET ?`,
  ).all(...args, limit, offset);
  return { total, limit, offset, accounts };
}

// Recent check history for one account (by email + type).
export function accountHistory(email, type, limit = 50) {
  const d = getDb();
  return d.prepare(
    `SELECT * FROM check_log WHERE email=? AND (?='' OR email_type=?)
     ORDER BY checked_at DESC LIMIT ?`,
  ).all(email, type || '', type || '', Math.min(Number(limit) || 50, 500));
}

// Aggregate counts for the dashboard header.
export function accountStats() {
  const d = getDb();
  const total = d.prepare('SELECT COUNT(*) c FROM accounts').get().c;
  const alive = d.prepare("SELECT COUNT(*) c FROM accounts WHERE status='alive'").get().c;
  const byType = d.prepare(
    'SELECT email_type, COUNT(*) c, SUM(status=\'alive\') alive FROM accounts GROUP BY email_type',
  ).all();
  return { total, alive, dead: total - alive, byType };
}

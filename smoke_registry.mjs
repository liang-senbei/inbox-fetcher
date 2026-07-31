// Offline smoke test for the account registry: DB read/write + upsert semantics
// + HTTP routing/auth. No real mailboxes, no network, no systemd — starts the
// server in-process on an ephemeral port and closes it. Run with:
//   ACCOUNTS_DB_PATH=/tmp/if-smoke.db INBOX_FETCHER_TOKEN=tok \
//     node --experimental-sqlite smoke_registry.mjs
import assert from 'node:assert';
import { recordChecks, recordCheck, queryAccounts, accountStats } from './src/db.js';
import { createServer } from './src/server.js';

const now = new Date().toISOString();

// ── DB layer ────────────────────────────────────────────────────────────────
recordChecks([
  { email: 'alive@gmail.com', email_type: 'gmail', provider: 'gmail', secret: 'app pass here',
    card: 'alive@gmail.com----app pass here', host: 'imap.gmail.com', ok: true, inbox: 5, source: 'check' },
  { email: 'dead@gmail.com', email_type: 'gmail', provider: 'gmail', secret: 'bad',
    card: 'dead@gmail.com----bad', host: 'imap.gmail.com', ok: false, inbox: null,
    error: 'Invalid credentials', source: 'check' },
], now);

// Re-check the alive one with a bare record (no secret) → upsert must bump the
// counter, refresh inbox_count, and PRESERVE the existing secret/card.
recordCheck({ email: 'alive@gmail.com', email_type: 'gmail', ok: true, inbox: 6, source: 'check' }, now);

const stats = accountStats();
assert.equal(stats.total, 2, 'total accounts = 2');
assert.equal(stats.alive, 1, 'alive = 1');
assert.equal(stats.dead, 1, 'dead = 1');

const all = queryAccounts({});
const aliveRow = all.accounts.find((a) => a.email === 'alive@gmail.com');
assert.equal(aliveRow.check_count, 2, 'upsert bumped check_count → 2');
assert.equal(aliveRow.alive_count, 2, 'alive_count → 2');
assert.equal(aliveRow.inbox_count, 6, 'inbox_count refreshed → 6');
assert.equal(aliveRow.secret, 'app pass here', 'secret preserved across bare re-check');
assert.equal(aliveRow.card, 'alive@gmail.com----app pass here', 'card preserved across bare re-check');

assert.equal(queryAccounts({ status: 'dead' }).total, 1, 'filter status=dead → 1');
assert.equal(queryAccounts({ type: 'gmail' }).total, 2, 'filter type=gmail → 2');
assert.equal(queryAccounts({ type: 'ms_imap' }).total, 0, 'filter type=ms_imap → 0');
assert.equal(queryAccounts({ q: 'alive' }).total, 1, 'search q=alive → 1');
console.log('DB layer OK →', JSON.stringify(stats));

// ── HTTP layer (in-process, ephemeral port) ─────────────────────────────────
const server = createServer();
await new Promise((r) => server.listen(0, r));
const base = `http://127.0.0.1:${server.address().port}`;
const TOKEN = process.env.INBOX_FETCHER_TOKEN || '';

async function check(path, opts, wantStatus, label) {
  const r = await fetch(base + path, opts);
  assert.equal(r.status, wantStatus, `${label} → ${wantStatus} (got ${r.status})`);
  return r;
}

await check('/health', {}, 200, 'GET /health');
const page = await check('/accounts', {}, 200, 'GET /accounts (page)');
assert.ok((await page.text()).includes('账号登记'), '/accounts shell renders');
await check('/api/accounts', {}, 401, 'GET /api/accounts without token');
const authed = await check('/api/accounts', { headers: { Authorization: 'Bearer ' + TOKEN } }, 200, 'GET /api/accounts with token');
const j = await authed.json();
assert.equal(j.ok, true, 'api ok');
assert.equal(j.total, 2, 'api total = 2');
assert.ok(j.accounts.some((a) => a.email === 'alive@gmail.com'), 'api returns the alive account');
console.log('HTTP layer OK → /api/accounts total =', j.total);

await new Promise((r) => server.close(r));
console.log('\nSMOKE PASSED ✅');

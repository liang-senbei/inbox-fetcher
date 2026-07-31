// Live end-to-end check: real Gmail creds from .env → /api/check → registry DB →
// /api/accounts. Proves the whole chain on real data. Passwords are never
// printed. Writes to the default <repo>/data/accounts.db (git-ignored).
import { loadEnv } from './src/env.js';
import { createServer } from './src/server.js';

loadEnv();
const user = process.env.GMAIL_USER;
const pw = process.env.GMAIL_APP_PASSWORD;
const TOKEN = process.env.INBOX_FETCHER_TOKEN || 'localtok';
if (!user || !pw) { console.log('no gmail creds in .env — skipping live check'); process.exit(0); }

const server = createServer();
await new Promise((r) => server.listen(0, r));
const base = `http://127.0.0.1:${server.address().port}`;
const auth = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + TOKEN };

console.log('→ verifying', user, 'against imap.gmail.com …');
let r = await fetch(base + '/api/check', {
  method: 'POST', headers: auth,
  body: JSON.stringify({ email_type: 'gmail', text: `${user} ${pw}` }),
});
const chk = await r.json();
console.log('check result:', JSON.stringify({ ok: chk.ok, alive: chk.alive, dead: chk.dead, results: (chk.results || []).map((x) => ({ email: x.email, ok: x.ok, inbox: x.inbox, error: x.error })) }));

r = await fetch(base + '/api/accounts', { headers: { Authorization: 'Bearer ' + TOKEN } });
const j = await r.json();
console.log('\nregistry stats:', JSON.stringify(j.stats));
console.log('registry rows:');
for (const a of j.accounts) {
  console.log(`  - ${a.email}  [${a.email_type}]  ${a.status}  inbox=${a.inbox_count}  checks=${a.check_count}  card="${a.card}"`);
}

await new Promise((r) => server.close(r));
console.log('\nLIVE VERIFY DONE ✅  (data persisted to data/accounts.db, git-ignored)');

#!/usr/bin/env node
// Connectivity smoke test — one provider at a time. Proves we can auth, list
// folders, and pull a few real messages. Uses credentials from .env (git-ignored);
// this script contains NO secrets and is safe to commit.
//
// Usage:
//   node smoke.mjs <mailcom|microsoft|gmail> [folder] [n]
//   node smoke.mjs gmail                 # newest 3 from INBOX
//   node smoke.mjs gmail "[Gmail]/All Mail" 5
//   npm run smoke -- gmail
//
// Exit 0 = connected + fetched; non-zero = failure (printed).
import { loadEnv } from './src/env.js';
import { loadAccounts } from './src/config.js';
import { ImapProvider } from './src/imap-provider.js';

async function main() {
  const [, , name, folderArg, nArg] = process.argv;
  if (!name) {
    console.error('Usage: node smoke.mjs <mailcom|microsoft|gmail> [folder] [n]');
    process.exit(2);
  }
  const folder = folderArg || 'INBOX';
  const n = parseInt(nArg, 10) || 3;

  loadEnv();
  const account = loadAccounts().find((a) => a.name === name.toLowerCase());
  if (!account) {
    console.error(`✖ No configured account for "${name}". Fill its vars in .env (see .env.example).`);
    process.exit(1);
  }

  const provider = new ImapProvider(account);
  console.log(`▶ ${account.label} — connecting…`);
  try {
    await provider.connect();
    console.log('  ✓ connected + authenticated');

    const folders = await provider.listFolders();
    console.log(`  ✓ ${folders.length} folders (${folders.slice(0, 8).map((f) => f.path).join(', ')}${folders.length > 8 ? ', …' : ''})`);

    console.log(`  fetching newest ${n} from "${folder}"…`);
    let i = 0;
    for await (const m of provider.messages(folder, { limit: n })) {
      i++;
      const date = m.date ? m.date.slice(0, 16).replace('T', ' ') : '????';
      console.log(`    ${i}. ${date}  ${(m.from || '?').slice(0, 40)}  |  ${(m.subject || '(no subject)').slice(0, 60)}`);
    }
    console.log(`  ✓ fetched ${i} message(s) — SMOKE OK`);
    process.exitCode = 0;
  } catch (e) {
    console.error(`  ✖ ${e.message}`);
    process.exitCode = 1;
  } finally {
    await provider.disconnect();
  }
}

main();

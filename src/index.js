#!/usr/bin/env node
// inbox-fetcher CLI — unified reader for mail.com / Microsoft / Google mailboxes.
//
// Streams every message from the configured accounts and prints one-line
// summaries (or JSONL with --json / --out). Credentials come from .env; nothing
// is written back into the repo.
//
// Status lines go to stderr, message output goes to stdout, so
//   npm start -- --json > mail.jsonl
// produces a clean JSONL file.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { stdin as input, stdout as output } from 'node:process';
import { loadEnv } from './env.js';
import { loadAccounts } from './config.js';
import { ImapProvider } from './imap-provider.js';
import { stripContent } from './normalize.js';
import { parseSince } from './util.js';
import { accountFromFields } from './account.js';

const HELP = `inbox-fetcher — fetch all mail from mail.com / Microsoft / Gmail over IMAP

Usage:
  npm start -- [options]
  node src/index.js [options]

Options:
  --provider <name>          mailcom | microsoft | gmail | all  (default: prompt, else all)
  --folder <path>            fetch a single folder (default: every folder)
  --since <spec>             only messages since an ISO date or relative 7d / 24h / 30m
  --limit <n>                cap messages per folder (handy for testing)
  --list-folders             list folders for the selected account(s) and exit
  --json                     print each message as one JSON line (JSONL) to stdout
  --out <file>               append full messages as JSONL to <file>
  --save-attachments <dir>   write attachment bytes under <dir>/<provider>/
  --no-dedupe                keep cross-folder duplicates (default: de-dupe by Message-ID)
  --help                     show this help

Direct fetch (no .env, no server — credentials on the command line):
  node src/index.js fetch --type <gmail|ms_imap|mail_com> --email <addr> --secret <password> \\
        [--folder INBOX|all] [--limit 20] [--since 7d] [--json]
  # Microsoft OAuth: --type ms_imap --email <addr> --refresh-token <t> --client-id <id> [--client-secret <s>]

The .env mode (above) reads fixed accounts; the fetch subcommand takes them per invocation.
Credentials for .env mode are read from .env (copy .env.example). See README.md.`;

function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (key.startsWith('no-')) {
        out[key.slice(3)] = false;
      } else if (next !== undefined && !next.startsWith('--')) {
        out[key] = next;
        i++;
      } else {
        out[key] = true;
      }
    } else {
      out._.push(a);
    }
  }
  return out;
}

function fmtMsg(m) {
  const date = m.date ? m.date.replace('T', ' ').slice(0, 16) : '????-??-?? ??:??';
  const from = (m.from || '(unknown sender)').slice(0, 38).padEnd(38);
  const subj = (m.subject || '(no subject)').slice(0, 64);
  const att = m.attachments.length ? `  [+${m.attachments.length} att]` : '';
  return `${date}  ${from}  ${subj}${att}`;
}

function saveAttachments(dir, m) {
  if (!m.attachments.length) return;
  const pdir = path.join(dir, m.provider);
  fs.mkdirSync(pdir, { recursive: true });
  m.attachments.forEach((a, i) => {
    if (!a.content) return;
    const safe = (a.filename || `att-${i}`).replace(/[^\w.\-]+/g, '_');
    fs.writeFileSync(path.join(pdir, `${m.uid ?? 'na'}-${safe}`), a.content);
  });
}

async function selectAccounts(accounts, args) {
  const want = args.provider && args.provider !== true ? String(args.provider).toLowerCase() : null;
  if (want && want !== 'all') {
    const sel = accounts.filter((a) => a.name === want);
    if (!sel.length) {
      const have = accounts.map((a) => a.name).join(', ') || '(none configured)';
      throw new Error(`No configured account for provider "${want}". Configured: ${have}`);
    }
    return sel;
  }
  if (want === 'all' || !input.isTTY || accounts.length <= 1) return accounts;

  const rl = readline.createInterface({ input, output });
  try {
    console.error('Configured accounts:');
    accounts.forEach((a, i) => console.error(`  [${i + 1}] ${a.label}`));
    console.error('  [a] all');
    const ans = (await rl.question('Select account(s) [a]: ')).trim().toLowerCase();
    if (!ans || ans === 'a' || ans === 'all') return accounts;
    const idxs = ans
      .split(/[,\s]+/)
      .map((s) => parseInt(s, 10) - 1)
      .filter((i) => i >= 0 && i < accounts.length);
    return idxs.length ? idxs.map((i) => accounts[i]) : accounts;
  } finally {
    rl.close();
  }
}

function authHint(account) {
  if (account.authMethod === 'oauth')
    return '    ↳ OAuth failed — check client id/secret, refresh-token validity, and the IMAP scope.';
  if (account.name === 'microsoft')
    return '    ↳ Microsoft usually disables basic-auth IMAP now; fill MS_OAUTH_* for the OAuth2 path.';
  if (account.name === 'gmail')
    return '    ↳ Gmail needs a 16-char App Password (2FA enabled), not the account password.';
  return '    ↳ Check the username / password in .env.';
}

async function processAccount(account, ctx) {
  const provider = new ImapProvider(account);
  console.error(`\n▶ ${account.label} — connecting…`);
  try {
    await provider.connect();
  } catch (e) {
    console.error(`  ✖ ${e.message}`);
    console.error(authHint(account));
    return 0;
  }

  try {
    const folders = await provider.listFolders();
    if (ctx.listFolders) {
      console.error(`\n${account.label} — ${folders.length} folders:`);
      for (const f of folders) console.error(`  ${f.path}${f.specialUse ? '   ' + f.specialUse : ''}`);
      return 0;
    }

    const folderList = ctx.folder ? [ctx.folder] : folders.map((f) => f.path);
    console.error(
      `  ${folders.length} folders — fetching ${ctx.since ? 'since ' + ctx.since.toISOString() : 'ALL'}` +
        `${ctx.limit ? `, ≤${ctx.limit}/folder` : ''}…`,
    );

    const seen = new Set();
    let count = 0;
    for (const fp of folderList) {
      try {
        for await (const m of provider.messages(fp, { since: ctx.since, limit: ctx.limit })) {
          if (ctx.dedupe && m.messageId) {
            if (seen.has(m.messageId)) continue;
            seen.add(m.messageId);
          }
          count++;
          if (ctx.saveDir) saveAttachments(ctx.saveDir, m);
          if (ctx.json) console.log(JSON.stringify(stripContent(m)));
          else console.log(`  ${account.name}/${fp}  ${fmtMsg(m)}`);
          if (ctx.outStream) ctx.outStream.write(JSON.stringify(stripContent(m)) + '\n');
        }
      } catch (e) {
        console.error(`    ✖ folder ${fp}: ${e.message}`);
      }
    }
    console.error(`  ✓ ${account.label}: ${count} message(s)`);
    return count;
  } finally {
    await provider.disconnect();
  }
}

async function run() {
  const args = parseArgs(process.argv);
  if (args.help) {
    console.log(HELP);
    return;
  }

  // Direct-fetch mode: `fetch` subcommand or an explicit --email — no .env, no server.
  if (args._[0] === 'fetch' || (args.email && (args.type || args['email-type']))) {
    return directFetch(args);
  }

  loadEnv();
  const accounts = loadAccounts();
  if (!accounts.length) {
    console.error('No mailbox configured. Copy .env.example → .env and fill in at least one provider.');
    process.exitCode = 1;
    return;
  }

  const ctx = {
    since: parseSince(args.since),
    limit: args.limit && args.limit !== true ? parseInt(args.limit, 10) : 0,
    dedupe: args.dedupe !== false,
    json: !!args.json,
    folder: args.folder && args.folder !== true ? String(args.folder) : null,
    listFolders: !!args['list-folders'],
    saveDir: args['save-attachments'] && args['save-attachments'] !== true ? String(args['save-attachments']) : null,
    outStream: null,
  };
  if (args.out && args.out !== true) {
    ctx.outStream = fs.createWriteStream(path.resolve(String(args.out)), { flags: 'a' });
  }

  const selected = await selectAccounts(accounts, args);
  let grand = 0;
  for (const account of selected) grand += await processAccount(account, ctx);

  if (ctx.outStream) await new Promise((r) => ctx.outStream.end(r));
  if (!ctx.listFolders) console.error(`\n═ total: ${grand} message(s) ═`);
}

// Direct fetch: build an account from CLI flags (no .env), stream and print.
async function directFetch(args) {
  let account;
  try {
    account = accountFromFields({
      type: args.type || args['email-type'],
      email: args.email,
      password: args.password || args['app-password'] || args.secret,
      refreshToken: args['refresh-token'],
      clientId: args['client-id'],
      clientSecret: args['client-secret'],
      tenant: args.tenant,
      host: args.host,
      port: args.port,
    });
  } catch (e) {
    console.error(`✖ ${e.message}`);
    process.exitCode = 2;
    return;
  }

  const since = parseSince(args.since);
  const limit = args.limit && args.limit !== true ? parseInt(args.limit, 10) : 20;
  const folderArg = args.folder && args.folder !== true ? String(args.folder) : 'INBOX';
  const all = folderArg === 'all' || folderArg === '*';
  const json = !!args.json;

  const provider = new ImapProvider(account);
  console.error(`▶ ${account.label} — connecting…`);
  try {
    await provider.connect();
  } catch (e) {
    console.error(`  ✖ ${e.message}`);
    process.exitCode = 1;
    return;
  }
  try {
    const folders = all ? (await provider.listFolders()).map((f) => f.path) : [folderArg];
    const seen = new Set();
    let count = 0;
    for (const fp of folders) {
      try {
        for await (const m of provider.messages(fp, { since, limit })) {
          if (all && m.messageId) {
            if (seen.has(m.messageId)) continue;
            seen.add(m.messageId);
          }
          count++;
          if (json) console.log(JSON.stringify(stripContent(m)));
          else console.log(`  ${account.name}/${fp}  ${fmtMsg(m)}`);
        }
      } catch (e) {
        console.error(`  ✖ folder ${fp}: ${e.message}`);
      }
    }
    console.error(`  ✓ ${count} message(s)`);
  } finally {
    await provider.disconnect();
  }
}

run().catch((e) => {
  console.error('FATAL:', e.message);
  process.exitCode = 1;
});

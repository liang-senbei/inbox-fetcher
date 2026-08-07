#!/usr/bin/env node
// inbox-fetcher HTTP service — read any mail.com / Microsoft / Gmail mailbox by
// passing credentials per request, unified JSON out. Modeled on ms.lqqq.cc.
// Zero dependencies beyond the IMAP core (Node built-in http).
//
// Endpoints:
//   GET  /                                  minimal web form
//   GET  /health                            { ok: true }
//   GET  /api/types                         required fields per email_type
//   GET  /api/<email>----<secret>?email_type=<type>&folder=&limit=&since=
//                                           drop-in (ms.lqqq.cc-compatible) reader
//   GET  /api/mail?email_type=&email=&password=&refresh_token=&client_id=&…
//   POST /api/mail   { email_type, email, password | app_password |
//                      refresh_token + client_id [+ client_secret], folder, limit, since }
//        (POST keeps secrets out of the URL / logs — preferred for OAuth tokens)
//
// Query/body knobs: folder (default INBOX; "all" = every folder),
//   limit (default 20 newest per folder; 0/"all" = no cap),
//   since (ISO date or 7d/24h/30m), with_attachments (1 = include base64 bytes).
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { loadEnv } from './env.js';
import { num, parseSince } from './util.js';
import { accountFromCard, accountFromQuery, accountFromFields, typesInfo } from './account.js';
import { ImapProvider } from './imap-provider.js';
import { stripContent } from './normalize.js';
import { recordChecks, recordCheck } from './db.js';

// Last-resort guards: one flaky IMAP/proxy socket must never take down the
// whole service. Log and keep serving.
process.on('unhandledRejection', (e) => console.error('unhandledRejection:', (e && (e.stack || e.message)) || e));
process.on('uncaughtException', (e) => console.error('uncaughtException:', (e && (e.stack || e.message)) || e));

const DEFAULT_LIMIT = 20;
const REQUEST_TIMEOUT_MS = 45000;
const MAX_BODY_BYTES = 1 << 20; // 1 MiB

// Optional bearer-token gate. When INBOX_FETCHER_TOKEN is set (required for a
// public deploy), the mail-reading endpoints demand it via `Authorization:
// Bearer <t>`, an `x-api-token` header, or `?token=`. Unset → gate disabled
// (fine for localhost). /health and /api/types stay open.
const AUTH_TOKEN = process.env.INBOX_FETCHER_TOKEN || '';
function tokenOk(req, query) {
  if (!AUTH_TOKEN) return true;
  const provided =
    (req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim() ||
    (req.headers['x-api-token'] || '').trim() ||
    (query.token || '');
  if (!provided) return false;
  const a = Buffer.from(String(provided));
  const b = Buffer.from(AUTH_TOKEN);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// ── serialization ─────────────────────────────────────────────────────────
function serialize(m, withAttachments) {
  if (!withAttachments) return stripContent(m);
  return {
    ...m,
    attachments: m.attachments.map((a) => ({
      filename: a.filename,
      contentType: a.contentType,
      size: a.size,
      contentId: a.contentId,
      content_base64: a.content ? a.content.toString('base64') : null,
    })),
  };
}

function withTimeout(promise, ms, label) {
  let t;
  const timeout = new Promise((_, reject) => {
    t = setTimeout(() => {
      const e = new Error(`${label} timed out after ${ms}ms`);
      e.timeout = true;
      reject(e);
    }, ms);
  });
  return Promise.race([Promise.resolve(promise).finally(() => clearTimeout(t)), timeout]);
}

// ── mail fetch ────────────────────────────────────────────────────────────
async function fetchMail(account, { folder, limit, since, withAttachments }) {
  const provider = new ImapProvider(account);
  await provider.connect();
  try {
    const messages = [];
    const all = folder === 'all' || folder === '*' || folder === '[ALL]';
    const inboxSpam = folder === 'INBOX+SPAM' || folder === 'inbox+spam';
    const opts = { limit: limit || 0, since };
    let iter;
    if (all) {
      iter = provider.streamAll('*', opts);
    } else if (inboxSpam) {
      // INBOX + the account's Junk/Spam folder. Verification / test mail often
      // lands in Spam, so this is the friendly default for that use case.
      const junk = await provider.junkFolderPath();
      iter = provider.streamFolders(junk ? ['INBOX', junk] : ['INBOX'], opts);
    } else {
      iter = provider.messages(folder, opts);
    }
    // Across multiple folders, Gmail (and others) show one message under several
    // labels — de-dupe by Message-ID so callers don't see repeats.
    const seen = (all || inboxSpam) ? new Set() : null;
    for await (const m of iter) {
      if (seen && m.messageId) {
        if (seen.has(m.messageId)) continue;
        seen.add(m.messageId);
      }
      messages.push(serialize(m, withAttachments));
      // For a single folder with a cap, messages() already stops; the extra
      // guard protects the multi-folder ("all" / "inbox+spam") case from runaway.
      if (!all && !inboxSpam && limit && messages.length >= limit) break;
    }
    // Newest first: IMAP returns oldest→newest by sequence, so sort by date
    // descending (tie-break on UID) before returning.
    messages.sort((a, b) => {
      const da = a.date ? Date.parse(a.date) || 0 : 0;
      const db = b.date ? Date.parse(b.date) || 0 : 0;
      return db - da || (b.uid || 0) - (a.uid || 0);
    });
    return messages;
  } finally {
    await provider.disconnect();
  }
}

// ── batch credential check ────────────────────────────────────────────────
// Verify whether each email + password can actually log in (does NOT read mail).
const CHECK_GUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function splitLine(line) {
  let p = String(line).split('----').map((s) => s.trim()).filter(Boolean);
  if (p.length < 2) p = String(line).split(/[\t,]+|\s+/).map((s) => s.trim()).filter(Boolean);
  return p;
}

// Parse ONE input line into an account, per type:
//   gmail / mail_com : email <sep> password   (app-password spaces are stripped)
//   ms_imap          : email----password----refresh_token----client_id  (or basic email----password)
function accountFromLine(type, line) {
  const parts = splitLine(line);
  const email = parts[0] || '';
  const rest = parts.slice(1);
  if (type === 'ms_imap') {
    const f = { type, email };
    if (rest.length >= 3) {
      f.password = rest[0]; f.refreshToken = rest[1]; f.clientId = rest[2];
    } else if (rest.length === 2) {
      if (CHECK_GUID.test(rest[1])) { f.refreshToken = rest[0]; f.clientId = rest[1]; }
      else if (CHECK_GUID.test(rest[0])) { f.clientId = rest[0]; f.refreshToken = rest[1]; }
      else f.password = rest[0];
    } else {
      f.password = rest[0] || '';
    }
    return accountFromFields(f);
  }
  return accountFromFields({ type, email, password: rest.join(' ') });
}

// Normalize the request into a list of input lines (text lines, or structured
// accounts[] flattened into email----secret[----rt----cid]).
function checkLines(src) {
  if (Array.isArray(src.accounts)) {
    return src.accounts
      .map((a) => [a.email, a.password || a.app_password || a.secret, a.refresh_token, a.client_id].filter(Boolean).join('----'))
      .filter((l) => l.includes('@'));
  }
  return String(src.text || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l && l.includes('@'));
}

async function checkAccount(type, line) {
  let account;
  let email = (splitLine(line)[0] || '').trim();
  try {
    account = accountFromLine(type, line);
    email = account.user;
  } catch (e) {
    return { email, ok: false, error: e.message };
  }
  const provider = new ImapProvider(account);
  const timeout = new Promise((_, rej) =>
    setTimeout(() => rej(Object.assign(new Error('timeout'), { timeout: true })), 15000),
  );
  try {
    await Promise.race([provider.connect(), timeout]);
    let inbox = null;
    try {
      const st = await provider.client.status('INBOX', { messages: true });
      inbox = st.messages;
    } catch {
      /* logged in but couldn't read INBOX status — still alive */
    }
    return { email, ok: true, inbox };
  } catch (e) {
    return { email, ok: false, error: (e.message || String(e)).replace(/^IMAP (login|connect) failed for [^:]*?: /, '') };
  } finally {
    try {
      await provider.disconnect();
    } catch {
      /* ignore */
    }
  }
}

async function checkMany(lines, type, concurrency = 10) {
  const out = new Array(lines.length);
  let i = 0;
  const run = async () => {
    while (i < lines.length) {
      const j = i++;
      out[j] = await checkAccount(type, lines[j]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, lines.length) }, run));
  return out;
}

// Build a registry record from one batch-check line + its result. Best-effort
// parse of the credentials so the DB keeps full detail (secret / oauth / card).
function recordFromLine(type, line, r) {
  let provider = null, host = null, secret = '', refreshToken = '', clientId = '';
  let email = (r && r.email) || '';
  try {
    const acc = accountFromLine(type, line);
    email = acc.user || email;
    provider = acc.name || null;
    host = acc.host || null;
    if (acc.authMethod === 'oauth') {
      refreshToken = (acc.oauth && acc.oauth.refreshToken) || '';
      clientId = (acc.oauth && acc.oauth.clientId) || '';
      secret = acc.pass || '';
    } else {
      secret = acc.pass || '';
    }
  } catch {
    /* unparseable line — keep the raw card + whatever email we have */
  }
  return {
    email, email_type: type, provider, secret,
    refresh_token: refreshToken, client_id: clientId,
    card: String(line).trim(), host,
    ok: !!(r && r.ok), inbox: (r && r.inbox) ?? null, error: (r && r.error) || null,
    source: 'check',
  };
}

// Map a live account descriptor (from /api/mail) into a registry record.
const PROVIDER_TO_TYPE = { gmail: 'gmail', microsoft: 'ms_imap', mailcom: 'mail_com' };
function recordFromAccount(account, inbox) {
  const oauth = account.oauth || {};
  return {
    email: account.user,
    email_type: PROVIDER_TO_TYPE[account.name] || account.name,
    provider: account.name,
    secret: account.pass || '',
    refresh_token: oauth.refreshToken || '',
    client_id: oauth.clientId || '',
    card: '',
    host: account.host || null,
    ok: true, inbox: inbox ?? null, error: null, source: 'fetch',
  };
}

async function handleCheck(req, res, query) {
  let merged;
  try {
    const body = req.method === 'POST' ? await readJsonBody(req) : {};
    merged = { ...query, ...body };
  } catch (e) {
    return sendError(res, e);
  }
  const type = merged.email_type || merged.type || 'gmail';
  const lines = checkLines(merged);
  if (!lines.length)
    return sendJson(res, 400, { ok: false, error: 'no accounts — send {"text":"email pw\\n..."} or {"accounts":[{email,password,...}]}' });
  if (lines.length > 200) return sendJson(res, 400, { ok: false, error: 'too many accounts (max 200 per request)' });

  const results = await withTimeout(checkMany(lines, type), 150000, 'check');
  // Persist every verified account (alive + dead) into the team registry.
  try {
    recordChecks(results.map((r, i) => recordFromLine(type, lines[i], r)));
  } catch (e) {
    console.error('DB record (check) failed:', e.message);
  }
  const alive = results.filter((r) => r.ok).length;
  return sendJson(res, 200, { ok: true, provider: type, total: results.length, alive, dead: results.length - alive, results });
}

// ── request → params / account ────────────────────────────────────────────
function readParams(source) {
  const limitRaw = source.limit;
  let limit = DEFAULT_LIMIT;
  if (limitRaw === '0' || limitRaw === 0 || String(limitRaw).toLowerCase() === 'all') limit = 0;
  else if (limitRaw !== undefined) limit = num(limitRaw, DEFAULT_LIMIT);
  const wa = source.with_attachments ?? source.withAttachments;
  return {
    folder: source.folder ? String(source.folder) : 'INBOX',
    limit,
    since: parseSince(source.since),
    withAttachments: wa === '1' || wa === 'true' || wa === true,
  };
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => {
      data += c;
      if (data.length > MAX_BODY_BYTES) {
        req.destroy();
        const e = new Error('request body too large');
        e.badRequest = true;
        reject(e);
      }
    });
    req.on('end', () => {
      if (!data) return resolve({});
      try {
        resolve(JSON.parse(data));
      } catch {
        const e = new Error('invalid JSON body');
        e.badRequest = true;
        reject(e);
      }
    });
    req.on('error', reject);
  });
}

// ── responses ─────────────────────────────────────────────────────────────
function sendJson(res, status, obj) {
  const body = JSON.stringify(obj, null, 2);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(body);
}

function sendError(res, e) {
  if (e.badRequest) return sendJson(res, 400, { ok: false, error: e.message, fields: e.fields || typesInfo() });
  if (e.notFound) return sendJson(res, 404, { ok: false, error: e.message });
  if (e.fatal) return sendJson(res, 401, { ok: false, error: e.message, hint: 'Check credentials / account status for this email_type.' });
  if (e.timeout) return sendJson(res, 504, { ok: false, error: e.message });
  return sendJson(res, 502, { ok: false, error: e.message });
}

async function resolveAccount(req, rawPath, query) {
  if (rawPath === '/api/mail') {
    const body = req.method === 'POST' ? await readJsonBody(req) : {};
    return { account: accountFromQuery({ ...query, ...body }), extra: body };
  }
  // Drop-in: everything after /api/ is the "<email>----<secret>" card. Decode
  // the blob here (not the whole path) so secrets may be percent-encoded.
  const blob = decodeURIComponent(rawPath.slice('/api/'.length));
  const type = query.email_type || query.type;
  if (!type) {
    const e = new Error('missing email_type query param');
    e.badRequest = true;
    throw e;
  }
  return { account: accountFromCard(type, blob), extra: {} };
}

// Delete one message by UID (credentials per request, like /api/mail).
async function handleDelete(req, res, query) {
  let account, body;
  try {
    body = req.method === 'POST' ? await readJsonBody(req) : {};
    account = accountFromQuery({ ...query, ...body });
  } catch (e) {
    return sendError(res, e);
  }
  const folder = body.folder || query.folder || 'INBOX';
  const uid = Number(body.uid ?? query.uid);
  if (!uid || !Number.isFinite(uid))
    return sendJson(res, 400, { ok: false, error: 'missing or invalid uid' });
  const provider = new ImapProvider(account);
  try {
    await provider.connect();
    const r = await withTimeout(provider.deleteMessage(folder, uid), REQUEST_TIMEOUT_MS, 'delete');
    return sendJson(res, 200, { ok: true, uid, folder, ...r });
  } catch (e) {
    return sendError(res, e);
  } finally {
    await provider.disconnect();
  }
}

// ── router ────────────────────────────────────────────────────────────────
async function handle(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const rawPath = url.pathname; // percent-encoded; do NOT decode before routing
  const query = Object.fromEntries(url.searchParams.entries());

  if (rawPath === '/' && req.method === 'GET') return sendHtml(res, INDEX_HTML);
  if (rawPath === '/health') return sendJson(res, 200, { ok: true, service: 'inbox-fetcher' });
  if (rawPath === '/api/types' || rawPath === '/api/fields')
    return sendJson(res, 200, { ok: true, types: typesInfo() });
  if (rawPath === '/api/check') {
    if (!tokenOk(req, query)) return sendJson(res, 401, { ok: false, error: 'unauthorized — missing or invalid API token' });
    return handleCheck(req, res, query);
  }
  if (rawPath === '/api/delete') {
    if (!tokenOk(req, query)) return sendJson(res, 401, { ok: false, error: 'unauthorized — missing or invalid API token' });
    return handleDelete(req, res, query);
  }
  if (rawPath === '/favicon.ico') {
    res.writeHead(204);
    return res.end();
  }
  if (!rawPath.startsWith('/api/')) return sendError(res, Object.assign(new Error(`not found: ${rawPath}`), { notFound: true }));

  // Open by default; only enforced when INBOX_FETCHER_TOKEN is configured.
  if (!tokenOk(req, query)) return sendJson(res, 401, { ok: false, error: 'unauthorized — missing or invalid API token' });

  let account, extra;
  try {
    ({ account, extra } = await resolveAccount(req, rawPath, query));
  } catch (e) {
    return sendError(res, e);
  }

  try {
    const params = readParams({ ...query, ...extra });
    const messages = await withTimeout(fetchMail(account, params), REQUEST_TIMEOUT_MS, 'fetch');
    // A successful fetch proves the account works — log it into the registry.
    try {
      recordCheck(recordFromAccount(account, messages.length), null);
    } catch (e) {
      console.error('DB record (fetch) failed:', e.message);
    }
    return sendJson(res, 200, {
      ok: true,
      provider: account.name,
      email: account.user,
      folder: params.folder,
      count: messages.length,
      messages,
    });
  } catch (e) {
    return sendError(res, e);
  }
}

function sendHtml(res, html) {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(html);
}

export function createServer() {
  return http.createServer((req, res) => {
    handle(req, res).catch((e) => {
      try {
        sendError(res, e);
      } catch {
        /* response already sent */
      }
    });
  });
}

export function startServer(port = num(process.env.PORT, 8787)) {
  const server = createServer();
  server.on('error', (e) => {
    if (e.code === 'EADDRINUSE') {
      console.error(`inbox-fetcher: port ${port} is already in use — set a free port, e.g. PORT=8788 npm run serve`);
    } else {
      console.error('inbox-fetcher: server error:', e.message);
    }
    process.exit(1);
  });
  server.listen(port, () => {
    console.error(`inbox-fetcher listening on http://localhost:${port}`);
    console.error(`  web form:      http://localhost:${port}/`);
    console.error(`  fields/types:  http://localhost:${port}/api/types`);
  });
  return server;
}

// ── web form (served from src/index.html; self-contained, theme-aware) ──────
const INDEX_HTML = fs.readFileSync(new URL('./index.html', import.meta.url), 'utf8');

// Run when invoked directly (npm run serve / node src/server.js).
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  loadEnv();
  startServer();
}

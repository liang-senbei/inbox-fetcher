#!/usr/bin/env node
// Offline unit test for per-request credential parsing (src/account.js).
// No network, no secrets — all inputs are fabricated. Run: node test/account.test.mjs
import assert from 'node:assert/strict';
import { accountFromCard, accountFromQuery, resolveType, typesInfo } from '../src/account.js';

function main() {
  // ── type resolution / aliases ──
  assert.equal(resolveType('gmail'), 'gmail');
  assert.equal(resolveType('google'), 'gmail');
  assert.equal(resolveType('outlook'), 'ms_imap');
  assert.equal(resolveType('MS'), 'ms_imap');
  assert.equal(resolveType('mailcom'), 'mail_com');
  assert.equal(resolveType('nope'), null);

  // ── Gmail card: email----app_password, spaces stripped ──
  const g = accountFromCard('gmail', 'foo@gmail.com----abcd efgh ijkl mnop');
  assert.equal(g.name, 'gmail');
  assert.equal(g.host, 'imap.gmail.com');
  assert.equal(g.port, 993);
  assert.equal(g.authMethod, 'password');
  assert.equal(g.user, 'foo@gmail.com');
  assert.equal(g.pass, 'abcdefghijklmnop', 'app-password spaces stripped');

  // ── mail.com card: email----password ──
  const mc = accountFromCard('mail_com', 'bar@mail.com----s3cret');
  assert.equal(mc.name, 'mailcom');
  assert.equal(mc.host, 'imap.mail.com');
  assert.equal(mc.authMethod, 'password');
  assert.equal(mc.pass, 's3cret');

  // ── Microsoft OAuth card: email----password----refresh_token----client_id ──
  const clientId = 'a1b2c3d4-e5f6-7a8b-9c0d-1e2f3a4b5c6d';
  const ms = accountFromCard('ms_imap', `x@outlook.com----pw123----0.ARefreshToken----${clientId}`);
  assert.equal(ms.name, 'microsoft');
  assert.equal(ms.host, 'outlook.office365.com');
  assert.equal(ms.authMethod, 'oauth', 'MS with refresh_token+client_id → OAuth');
  assert.equal(ms.oauth.provider, 'microsoft');
  assert.equal(ms.oauth.refreshToken, '0.ARefreshToken');
  assert.equal(ms.oauth.clientId, clientId);
  assert.equal(ms.oauth.tenant, 'common');

  // ── Microsoft basic card: email----password (still supported) ──
  const msb = accountFromCard('ms_imap', 'y@hotmail.com----apppw');
  assert.equal(msb.authMethod, 'password', 'MS single secret → basic');
  assert.equal(msb.pass, 'apppw');

  // ── Microsoft 2-field OAuth (no password): email----refresh_token----client_id ──
  const ms2 = accountFromCard('outlook', `z@live.com----0.AR_tok----${clientId}`);
  assert.equal(ms2.authMethod, 'oauth');
  assert.equal(ms2.oauth.refreshToken, '0.AR_tok');
  assert.equal(ms2.oauth.clientId, clientId);

  // ── clean JSON API: query fields → OAuth ──
  const q = accountFromQuery({
    email_type: 'gmail',
    email: 'q@gmail.com',
    client_id: clientId,
    client_secret: 'sek',
    refresh_token: '1//rtoken',
  });
  assert.equal(q.authMethod, 'oauth');
  assert.equal(q.oauth.provider, 'google', 'gmail OAuth → google provider tag');
  assert.equal(q.oauth.clientSecret, 'sek');

  // ── validation errors carry the required-fields spec ──
  assert.throws(() => accountFromCard('gmail', 'nopass@gmail.com'), (e) => !!(e.badRequest && e.fields.gmail));
  assert.throws(() => accountFromQuery({ type: 'bogus', email: 'a@b.c' }), (e) => e.badRequest);
  assert.throws(() => accountFromQuery({ type: 'gmail', email: 'not-an-email' }), (e) => /email/.test(e.message));

  // ── types spec is complete ──
  const info = typesInfo();
  for (const t of ['gmail', 'ms_imap', 'mail_com']) {
    assert.ok(info[t].required.length >= 2, `${t} lists required fields`);
    assert.ok(info[t].host && info[t].port, `${t} has host/port`);
  }

  console.log('✓ account.test.mjs — all assertions passed');
}

try {
  main();
} catch (e) {
  console.error('✖ TEST FAILED:', e.message);
  process.exit(1);
}

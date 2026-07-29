#!/usr/bin/env node
// Offline unit test for the normalization layer — no network, no credentials.
// Feeds a hand-built RFC822 message (plain + HTML + one attachment) through
// normalizeMessage and asserts the unified shape. Run: node test/normalize.test.mjs
import assert from 'node:assert/strict';
import { normalizeMessage, stripContent } from '../src/normalize.js';

const RAW = [
  'From: Alice Example <alice@example.com>',
  'To: Bob <bob@inbox.test>, carol@inbox.test',
  'Cc: dave@inbox.test',
  'Subject: Hello =?UTF-8?B?8J+Riw==?=', // "Hello 👋"
  'Date: Tue, 28 Jul 2026 10:15:00 +0000',
  'Message-ID: <unit-test-1@example.com>',
  'MIME-Version: 1.0',
  'Content-Type: multipart/mixed; boundary="B"',
  '',
  '--B',
  'Content-Type: multipart/alternative; boundary="A"',
  '',
  '--A',
  'Content-Type: text/plain; charset=utf-8',
  '',
  'Plain body line.',
  '--A',
  'Content-Type: text/html; charset=utf-8',
  '',
  '<p>HTML body line.</p>',
  '--A--',
  '--B',
  'Content-Type: text/plain; name="note.txt"',
  'Content-Disposition: attachment; filename="note.txt"',
  'Content-Transfer-Encoding: base64',
  '',
  Buffer.from('attachment bytes').toString('base64'),
  '--B--',
  '',
].join('\r\n');

async function main() {
  const m = await normalizeMessage(RAW, { provider: 'gmail', folder: 'INBOX', uid: 42 });

  assert.equal(m.provider, 'gmail');
  assert.equal(m.folder, 'INBOX');
  assert.equal(m.uid, 42);
  assert.equal(m.messageId, '<unit-test-1@example.com>');
  assert.equal(m.subject, 'Hello 👋', 'MIME-encoded subject decoded');
  assert.equal(m.date, '2026-07-28T10:15:00.000Z', 'date is ISO-8601');
  assert.match(m.from, /alice@example\.com/);
  assert.match(m.to, /bob@inbox\.test/);
  assert.match(m.to, /carol@inbox\.test/);
  assert.match(m.cc, /dave@inbox\.test/);
  assert.match(m.text, /Plain body line\./);
  assert.match(m.html, /HTML body line\./);

  // structured address lists
  assert.equal(m.addresses.from[0].address, 'alice@example.com');
  assert.equal(m.addresses.to.length, 2);

  // attachment metadata + bytes
  assert.equal(m.attachments.length, 1);
  const att = m.attachments[0];
  assert.equal(att.filename, 'note.txt');
  assert.equal(att.contentType, 'text/plain');
  assert.ok(Buffer.isBuffer(att.content) && att.content.toString() === 'attachment bytes');
  assert.ok(att.size > 0);

  // stripContent drops raw bytes but keeps metadata, and stays JSON-serializable small
  const stripped = stripContent(m);
  assert.equal(stripped.attachments[0].content, undefined);
  assert.equal(stripped.attachments[0].filename, 'note.txt');
  const json = JSON.stringify(stripped);
  assert.ok(!json.includes('attachment bytes'), 'no raw bytes leak into JSON');

  // empty-html case → '' not false
  const noHtml = await normalizeMessage(
    ['From: x@y.z', 'Subject: t', '', 'body'].join('\r\n'),
    {},
  );
  assert.equal(noHtml.html, '');
  assert.equal(noHtml.attachments.length, 0);

  console.log('✓ normalize.test.mjs — all assertions passed');
}

main().catch((e) => {
  console.error('✖ TEST FAILED:', e.message);
  process.exit(1);
});

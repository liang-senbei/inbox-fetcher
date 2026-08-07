// Generic IMAP transport shared by all providers (mail.com / Microsoft / Gmail
// are all plain IMAP; only host/port/auth differ). Wraps imapflow and exposes
// the provider interface from handover §2:
//   connect() / listFolders() / fetchAll(folder) / fetchSince(date)
// plus streaming generators (messages / streamAll) so large mailboxes are never
// loaded into memory all at once.
import { ImapFlow } from 'imapflow';
import { accessTokenFor } from './oauth.js';
import { normalizeMessage } from './normalize.js';

// Auth errors are terminal — retrying the same credentials will not help.
// (Lesson carried over from sibling mail-apppassword-imap.)
const AUTH_FATAL =
  /AUTHENTICATIONFAILED|Invalid credentials|Application-specific|AUTHENTICATE failed|LOGIN failed|invalid_grant|invalid_client/i;

// Build the imapflow `auth` object, minting an OAuth access token when needed.
async function resolveAuth(account) {
  if (account.authMethod === 'oauth') {
    const accessToken = await accessTokenFor(account.oauth);
    return { user: account.user, accessToken };
  }
  return { user: account.user, pass: account.pass };
}

export class ImapProvider {
  constructor(account) {
    this.account = account;
    this.name = account.name;
    this.label = account.label;
    this.client = null;
  }

  async connect() {
    let auth;
    try {
      auth = await resolveAuth(this.account);
    } catch (e) {
      // OAuth token minting failed — a credential problem, not transient.
      const err = new Error(`OAuth token error for ${this.label}: ${e.message}`);
      err.fatal = true;
      err.cause = e;
      throw err;
    }
    const client = new ImapFlow({
      proxy: process.env.IMAP_PROXY || undefined,
      host: this.account.host,
      port: this.account.port,
      secure: this.account.secure !== false,
      auth,
      logger: false,
      // Some providers present intermediate / hostname-mismatched certs; the
      // sibling project found this necessary for reliable connects.
      tls: { rejectUnauthorized: false },
    });
    // Transient TLS/socket errors (common via SOCKS proxy, e.g. 'bad record mac')
    // arrive as an 'error' event; an unhandled one crashes the whole process.
    client.on('error', (err) => {
      console.error('imap client error ignored: ' + (err && (err.code || err.message) || err));
      try { client.close(); } catch { /* already closed */ }
    });
    try {
      await client.connect();
    } catch (e) {
      try {
        client.close(); // release the socket so a failed connect doesn't leak a handle
      } catch {
        /* nothing to close */
      }
      // imapflow reports an auth rejection with message "Command failed" but
      // sets authenticationFailed / serverResponseCode / responseText — the
      // real signal lives there, not in .message.
      const detail = e.responseText || e.message || String(e);
      const err = new Error(`IMAP login failed for ${this.label}: ${detail}`);
      err.fatal = !!(
        e.authenticationFailed ||
        e.serverResponseCode === 'AUTHENTICATIONFAILED' ||
        AUTH_FATAL.test(detail)
      );
      err.cause = e;
      throw err;
    }
    this.client = client;
    return this;
  }

  // List selectable folders (skips \Noselect containers).
  async listFolders() {
    this._assertConnected();
    const list = await this.client.list();
    return list
      .filter((f) => !(f.flags && f.flags.has('\\Noselect')))
      .map((f) => ({
        path: f.path,
        name: f.name,
        specialUse: f.specialUse || '',
        subscribed: !!f.subscribed,
      }));
  }

  // Stream normalized messages from ONE folder, one at a time.
  //   opts: { since?: Date, limit?: number }  (limit = newest N in the folder)
  async *messages(folderPath, opts = {}) {
    this._assertConnected();
    const { since = null, limit = 0 } = opts;
    const lock = await this.client.getMailboxLock(folderPath);
    try {
      const total = (this.client.mailbox && this.client.mailbox.exists) || 0;
      if (!total) return;

      // Decide which messages to pull.
      let range;
      let useUid = false;
      if (since) {
        // A one-shot SEARCH is fine here — the Gmail SEARCH throttling the
        // sibling hit came from heavy repeated polling, not single fetches.
        let uids = await this.client.search({ since }, { uid: true });
        if (!uids || !uids.length) return;
        if (limit && uids.length > limit) uids = uids.slice(-limit); // newest N
        range = uids; // number[] of UIDs
        useUid = true;
      } else if (limit && limit < total) {
        range = `${total - limit + 1}:${total}`; // newest N by sequence number
      } else {
        range = '1:*';
      }

      let yielded = 0;
      for await (const msg of this.client.fetch(
        range,
        { uid: true, envelope: true, source: true },
        { uid: useUid },
      )) {
        if (!msg || !msg.source) continue;
        const normalized = await normalizeMessage(msg.source, {
          provider: this.name,
          folder: folderPath,
          uid: msg.uid,
          date: msg.envelope && msg.envelope.date,
        });
        yield normalized;
        if (limit && ++yielded >= limit) break;
      }
    } finally {
      lock.release();
    }
  }

  // Stream every message across a folder (or all selectable folders when
  // folderPath is omitted / '*' / '[ALL]').
  async *streamAll(folderPath, opts = {}) {
    for (const fp of await this._resolveFolders(folderPath)) {
      yield* this.messages(fp, opts);
    }
  }

  // Array-returning forms matching the handover interface. Prefer the streaming
  // generators above for large mailboxes.
  async fetchAll(folderPath, opts = {}) {
    const out = [];
    for await (const m of this.streamAll(folderPath, opts)) out.push(m);
    return out;
  }

  async fetchSince(date, folderPath, opts = {}) {
    const since = date instanceof Date ? date : new Date(date);
    return this.fetchAll(folderPath, { ...opts, since });
  }

  async disconnect() {
    if (this.client) {
      try {
        await this.client.logout();
      } catch {
        /* already gone */
      }
      this.client = null;
    }
  }

  // Path of the account's Junk/Spam folder (SPECIAL-USE \Junk), or null.
  async junkFolderPath() {
    const list = await this.listFolders();
    const j = list.find((f) => f.specialUse === '\\Junk');
    return j ? j.path : null;
  }

  // Stream messages from an explicit list of folders (caller de-dupes).
  async *streamFolders(paths, opts = {}) {
    for (const fp of paths) yield* this.messages(fp, opts);
  }

  async _resolveFolders(folderPath) {
    if (!folderPath || folderPath === '*' || folderPath === '[ALL]') {
      return (await this.listFolders()).map((f) => f.path);
    }
    return [folderPath];
  }

  // Path of the account's Trash folder (SPECIAL-USE \Trash), or null.
  async _trashPath() {
    const list = await this.listFolders();
    const t = list.find((f) => f.specialUse === '\\Trash');
    return t ? t.path : null;
  }

  // Delete one message by UID. Prefer MOVING it to Trash (recoverable, and the
  // only real "delete" on Gmail); fall back to a hard \Deleted+expunge when the
  // account has no Trash folder.
  async deleteMessage(folderPath, uid) {
    this._assertConnected();
    const trash = await this._trashPath();
    const lock = await this.client.getMailboxLock(folderPath || 'INBOX');
    try {
      if (trash && trash !== folderPath) {
        await this.client.messageMove(uid, trash, { uid: true });
        return { moved: trash };
      }
      await this.client.messageDelete(uid, { uid: true });
      return { expunged: true };
    } finally {
      lock.release();
    }
  }

  _assertConnected() {
    if (!this.client) throw new Error(`${this.name}: not connected — call connect() first`);
  }
}

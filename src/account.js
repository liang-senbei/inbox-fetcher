// Per-request credential handling for the mail-reader service. Unlike config.js
// (which reads fixed accounts from .env for the CLI), this builds an account
// descriptor from credentials supplied *per request* — either as a card string
//   <email>----<secret>[----<refresh_token>----<client_id>]
// (the ms.lqqq.cc drop-in format) or as explicit fields (the clean JSON API).
//
// The descriptor shape is exactly what ImapProvider consumes:
//   { name, label, host, port, secure, user, authMethod:'password'|'oauth',
//     pass? , oauth?:{ provider, clientId, clientSecret?, refreshToken, tenant } }
import { clean, cleanPass, num } from './util.js';

// email_type spec — also the source of truth for "what fields does each type
// need" (served at GET /api/types and documented in the README).
export const TYPES = {
  gmail: {
    provider: 'gmail',
    aliases: ['gmail', 'gmail_imap', 'google', 'googlemail'],
    label: 'Google Gmail',
    host: 'imap.gmail.com',
    port: 993,
    auth: 'basic (LOGIN with app password)',
    required: ['email', 'app_password'],
    card: 'email----app_password',
    note: 'app_password = 16-char app password (2FA must be on). Spaces are stripped. Only "alive" accounts log in; banned/challenged accounts return Invalid credentials. OAuth is also accepted via explicit fields (client_id + client_secret + refresh_token).',
  },
  ms_imap: {
    provider: 'microsoft',
    aliases: ['ms_imap', 'microsoft', 'ms', 'outlook', 'hotmail', 'live'],
    label: 'Microsoft Outlook / Hotmail / Live',
    host: 'outlook.office365.com',
    port: 993,
    auth: 'OAuth2/XOAUTH2 (commercial) or basic (personal app password)',
    required: ['email', 'password OR (password + refresh_token + client_id)'],
    card: 'email----password[----refresh_token----client_id]',
    note: 'Most tenants disabled IMAP basic auth in late 2022. Commercial cards use OAuth2: email----password----refresh_token----client_id (client_id is often a fixed public value). Personal app-password cards use basic auth.',
  },
  mail_com: {
    provider: 'mailcom',
    aliases: ['mail_com', 'mailcom', 'mail'],
    label: 'mail.com (and alias domains)',
    host: 'imap.mail.com',
    port: 993,
    auth: 'basic',
    required: ['email', 'password'],
    card: 'email----password',
    note: 'IMAP basic auth with the account or an app password.',
  },
};

// A GUID-shaped value (Microsoft client_id looks like this).
const GUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function resolveType(input) {
  const key = clean(input).toLowerCase();
  if (!key) return null;
  if (TYPES[key]) return key;
  for (const [k, spec] of Object.entries(TYPES)) {
    if (spec.aliases.includes(key)) return k;
  }
  return null;
}

export function typesInfo() {
  return Object.fromEntries(
    Object.entries(TYPES).map(([k, s]) => [
      k,
      { provider: s.provider, label: s.label, host: s.host, port: s.port, auth: s.auth, required: s.required, card: s.card, note: s.note },
    ]),
  );
}

// Build an account descriptor from normalized fields. `fields`:
//   { type, email, password?, appPassword?, refreshToken?, clientId?,
//     clientSecret?, tenant?, host?, port? }
export function accountFromFields(fields) {
  const typeKey = resolveType(fields.type);
  if (!typeKey) throw badReq(`unknown email_type "${fields.type}"`, fields.type);
  const spec = TYPES[typeKey];

  const email = clean(fields.email);
  if (!email || !email.includes('@')) throw badReq('missing or invalid email', typeKey);

  const host = clean(fields.host) || spec.host;
  const port = num(fields.port, spec.port);
  const base = { name: spec.provider, host, port, secure: true, user: email };

  const refreshToken = clean(fields.refreshToken);
  const clientId = clean(fields.clientId);
  // OAuth path — whenever a refresh token + client id are present.
  if (refreshToken && clientId) {
    return {
      ...base,
      label: `${spec.label} (${email}) [oauth]`,
      authMethod: 'oauth',
      oauth: {
        provider: spec.provider === 'gmail' ? 'google' : 'microsoft',
        clientId,
        clientSecret: clean(fields.clientSecret),
        refreshToken,
        tenant: clean(fields.tenant) || 'common',
      },
    };
  }

  // Basic path — password / app password.
  const pass = cleanPass(fields.appPassword || fields.password);
  if (!pass) throw badReq(`missing credential for ${typeKey} (need ${spec.required.join(' + ')})`, typeKey);
  return { ...base, label: `${spec.label} (${email})`, authMethod: 'password', pass };
}

// Parse the ms.lqqq.cc-style card string into fields, then build the account.
//   gmail   / mail_com : email----secret
//   ms_imap           : email----password[----refresh_token----client_id]
//                       (also tolerates email----refresh_token----client_id)
export function accountFromCard(typeInput, cardString) {
  const typeKey = resolveType(typeInput);
  if (!typeKey) throw badReq(`unknown email_type "${typeInput}"`, typeInput);

  const parts = String(cardString).split('----').map((s) => s.trim());
  const email = parts.shift() || '';
  const rest = parts.filter((p) => p.length); // remaining secret fields

  const fields = { type: typeKey, email };

  if (typeKey === 'ms_imap') {
    // Locate an OAuth pair by shape, regardless of exact ordering.
    const guidIdx = rest.findIndex((p) => GUID_RE.test(p));
    if (rest.length >= 3) {
      // email----password----refresh_token----client_id (canonical)
      fields.password = rest[0];
      fields.refreshToken = rest[1];
      fields.clientId = rest[2];
    } else if (rest.length === 2) {
      // email----refresh_token----client_id (no password)
      if (guidIdx === 1) {
        fields.refreshToken = rest[0];
        fields.clientId = rest[1];
      } else if (guidIdx === 0) {
        fields.clientId = rest[0];
        fields.refreshToken = rest[1];
      } else {
        // ambiguous 2-field, no GUID → treat as password + refresh_token is invalid;
        // fall back to basic with the first field as password.
        fields.password = rest[0];
      }
    } else {
      fields.password = rest[0] || '';
    }
  } else {
    // gmail / mail_com — single secret = (app) password.
    fields.password = rest[0] || '';
    if (typeKey === 'gmail') fields.appPassword = rest[0] || '';
  }

  return accountFromFields(fields);
}

// Build directly from a URL query object (the clean JSON API).
export function accountFromQuery(q) {
  return accountFromFields({
    type: q.email_type || q.type,
    email: q.email,
    password: q.password || q.pass,
    appPassword: q.app_password || q.apppassword,
    refreshToken: q.refresh_token || q.refreshtoken,
    clientId: q.client_id || q.clientid,
    clientSecret: q.client_secret || q.clientsecret,
    tenant: q.tenant,
    host: q.host,
    port: q.port,
  });
}

function badReq(message, type) {
  const err = new Error(message);
  err.badRequest = true;
  const key = resolveType(type);
  err.fields = key ? { [key]: typesInfo()[key] } : typesInfo();
  return err;
}

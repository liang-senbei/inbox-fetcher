// Google Gmail via imap.gmail.com. Two auth paths:
//   A) 16-char app password (requires 2FA on the account)
//   B) OAuth2 / XOAUTH2 (refresh-token grant)
// App password wins when present; otherwise fall back to OAuth if configured.
//
// Gmail quirk: every message is shown under multiple labels, and each label is
// its own IMAP folder. '[Gmail]/All Mail' holds each message exactly once
// (except Spam/Trash). Fetching all folders therefore yields duplicates — the
// CLI de-dupes by Message-ID to compensate.
import { clean, cleanPass, isPlaceholder, num } from '../util.js';

export const gmail = {
  name: 'gmail',
  defaults: { host: 'imap.gmail.com', port: 993, secure: true },
  allMail: '[Gmail]/All Mail',

  fromEnv(env) {
    const user = clean(env.GMAIL_USER);
    if (!user || isPlaceholder(env.GMAIL_USER)) return null;

    const base = {
      name: this.name,
      host: clean(env.GMAIL_IMAP_HOST) || this.defaults.host,
      port: num(env.GMAIL_IMAP_PORT, this.defaults.port),
      secure: true,
      user,
    };

    if (env.GMAIL_APP_PASSWORD && !isPlaceholder(env.GMAIL_APP_PASSWORD)) {
      return { ...base, label: `Gmail (${user})`, authMethod: 'password', pass: cleanPass(env.GMAIL_APP_PASSWORD) };
    }
    if (env.GMAIL_OAUTH_CLIENT_ID && env.GMAIL_OAUTH_REFRESH_TOKEN) {
      return {
        ...base,
        label: `Gmail (${user}) [oauth]`,
        authMethod: 'oauth',
        oauth: {
          provider: 'google',
          clientId: clean(env.GMAIL_OAUTH_CLIENT_ID),
          clientSecret: clean(env.GMAIL_OAUTH_CLIENT_SECRET),
          refreshToken: clean(env.GMAIL_OAUTH_REFRESH_TOKEN),
        },
      };
    }
    return null;
  },
};

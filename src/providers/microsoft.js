// Microsoft — Outlook / Hotmail / Live via outlook.office365.com. Two auth paths:
//   A) app password (works while the tenant still allows basic-auth IMAP)
//   B) OAuth2 / XOAUTH2 (required once basic auth is disabled — most tenants now)
// Password wins when present; otherwise fall back to OAuth if fully configured.
import { clean, cleanPass, isPlaceholder, num } from '../util.js';

export const microsoft = {
  name: 'microsoft',
  defaults: { host: 'outlook.office365.com', port: 993, secure: true },

  fromEnv(env) {
    const user = clean(env.MS_USER);
    if (!user || isPlaceholder(env.MS_USER)) return null;

    const base = {
      name: this.name,
      host: clean(env.MS_IMAP_HOST) || this.defaults.host,
      port: num(env.MS_IMAP_PORT, this.defaults.port),
      secure: true,
      user,
    };

    if (env.MS_PASS && !isPlaceholder(env.MS_PASS)) {
      return { ...base, label: `Microsoft (${user})`, authMethod: 'password', pass: cleanPass(env.MS_PASS) };
    }
    if (env.MS_OAUTH_CLIENT_ID && env.MS_OAUTH_REFRESH_TOKEN) {
      return {
        ...base,
        label: `Microsoft (${user}) [oauth]`,
        authMethod: 'oauth',
        oauth: {
          provider: 'microsoft',
          tenant: clean(env.MS_OAUTH_TENANT) || 'common',
          clientId: clean(env.MS_OAUTH_CLIENT_ID),
          clientSecret: clean(env.MS_OAUTH_CLIENT_SECRET),
          refreshToken: clean(env.MS_OAUTH_REFRESH_TOKEN),
        },
      };
    }
    return null; // user set but no usable credential
  },
};

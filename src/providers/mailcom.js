// mail.com — IMAP with an account or app password. No OAuth path (mail.com has
// no public OAuth for IMAP); basic auth over TLS is the supported route.
import { clean, cleanPass, isPlaceholder, num } from '../util.js';

export const mailcom = {
  name: 'mailcom',
  defaults: { host: 'imap.mail.com', port: 993, secure: true },

  // Build an account descriptor from env, or null if not configured.
  fromEnv(env) {
    const user = clean(env.MAILCOM_USER);
    if (!user || isPlaceholder(env.MAILCOM_USER)) return null;
    if (!env.MAILCOM_PASS || isPlaceholder(env.MAILCOM_PASS)) return null;
    return {
      name: this.name,
      label: `mail.com (${user})`,
      host: clean(env.MAILCOM_IMAP_HOST) || this.defaults.host,
      port: num(env.MAILCOM_IMAP_PORT, this.defaults.port),
      secure: true,
      user,
      authMethod: 'password',
      pass: cleanPass(env.MAILCOM_PASS),
    };
  },
};

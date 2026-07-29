// Provider registry. Each provider knows how to read its own .env vars and
// produce a normalized account descriptor; the shared ImapProvider transport
// (src/imap-provider.js) does the actual IMAP work for all of them.
import { mailcom } from './mailcom.js';
import { microsoft } from './microsoft.js';
import { gmail } from './gmail.js';

export const PROVIDERS = { mailcom, microsoft, gmail };
export const PROVIDER_LIST = [mailcom, microsoft, gmail];

// Build the list of usable mailbox accounts from the environment. An account is
// included only when its provider module finds enough real (non-placeholder)
// credentials in .env.
import { loadEnv } from './env.js';
import { PROVIDER_LIST } from './providers/index.js';

export function loadAccounts(env = loadEnv()) {
  const accounts = [];
  for (const provider of PROVIDER_LIST) {
    const account = provider.fromEnv(env);
    if (account) accounts.push(account);
  }
  return accounts;
}

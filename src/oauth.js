// XOAUTH2 access-token minting for providers whose IMAP requires OAuth2
// (Microsoft tenants with basic auth disabled, and Gmail OAuth). Uses Node's
// built-in fetch (Node 18+). Client secrets / refresh tokens come from .env;
// nothing is persisted here. Returns a short-lived access token that imapflow
// turns into the XOAUTH2 SASL string.

async function postForm(url, form) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(form).toString(),
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* non-JSON error body */
  }
  if (!res.ok || !json || !json.access_token) {
    const detail = (json && (json.error_description || json.error)) || text || res.statusText;
    throw new Error(`OAuth token request failed (${res.status}): ${detail}`);
  }
  return json.access_token;
}

// Google — refresh_token grant against the Google OAuth token endpoint.
export function googleAccessToken({ clientId, clientSecret, refreshToken }) {
  return postForm('https://oauth2.googleapis.com/token', {
    client_id: clientId,
    client_secret: clientSecret,
    refresh_token: refreshToken,
    grant_type: 'refresh_token',
  });
}

// Microsoft — refresh_token grant with the Outlook IMAP scope. `client_secret`
// is only sent for confidential clients (public/native apps omit it).
export function microsoftAccessToken({ clientId, clientSecret, refreshToken, tenant = 'common' }) {
  const form = {
    client_id: clientId,
    grant_type: 'refresh_token',
    refresh_token: refreshToken,
    scope: 'https://outlook.office365.com/IMAP.AccessAsUser.All offline_access',
  };
  if (clientSecret) form.client_secret = clientSecret;
  const base = `https://login.microsoftonline.com/${encodeURIComponent(tenant || 'common')}/oauth2/v2.0/token`;
  return postForm(base, form);
}

// Dispatch by provider tag stored on the account's oauth descriptor.
export function accessTokenFor(oauth) {
  if (oauth.provider === 'google') return googleAccessToken(oauth);
  if (oauth.provider === 'microsoft') return microsoftAccessToken(oauth);
  throw new Error(`Unknown OAuth provider: ${oauth.provider}`);
}

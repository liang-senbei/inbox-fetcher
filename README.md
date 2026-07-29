# inbox-fetcher

Directly fetch and read **all** mail from your **mail.com**, **Microsoft** (Outlook / Hotmail / Live) and **Google** (Gmail) mailboxes — one small, unified tool.

Point it at an account, and it pulls every message across all folders and hands them back in one consistent shape, so you never have to log into three different webmails again.

## What it does

- Connects to each provider over **IMAP** (with **OAuth2 / XOAUTH2** where the provider no longer allows a plain password) and reads **every** message — inbox and all other folders.
- Normalizes each message into one consistent object — `from`, `to`, `subject`, `date`, `text`, `html`, `attachments` — regardless of which provider it came from.
- Streams / paginates large mailboxes instead of loading everything into memory at once.

## Supported providers

| Provider | IMAP host | Port | Auth |
| --- | --- | --- | --- |
| **mail.com** | `imap.mail.com` | 993 (SSL) | account or app password |
| **Microsoft** — Outlook / Hotmail / Live | `outlook.office365.com` | 993 (SSL) | app password, or **OAuth2** if the tenant has disabled basic auth |
| **Google** — Gmail | `imap.gmail.com` | 993 (SSL) | 16-char **app password** (needs 2FA on), or **OAuth2** |

> **Auth reality check:** Google and (increasingly) Microsoft have turned off "less secure app" / basic-auth IMAP. Gmail still accepts **app passwords** when 2FA is enabled; some Microsoft tenants require **OAuth2 (XOAUTH2)**. `inbox-fetcher` supports both paths per provider.

## Status

🚧 **Early scaffolding — under active development.** The interface below is the target, not yet the shipped behavior.

## Quick start

```bash
npm install
cp .env.example .env      # then fill in your mailbox credentials
npm start
```

## Configuration

All credentials live in a local `.env` (copied from [`.env.example`](.env.example)). **`.env` is git-ignored and must never be committed** — see [`.gitignore`](.gitignore).

## License

MIT — see [LICENSE](LICENSE).

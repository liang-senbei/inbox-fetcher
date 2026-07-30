# inbox-fetcher

**English** · [中文](README.zh.md)

Read **all** mail from **mail.com**, **Microsoft** (Outlook / Hotmail / Live) and
**Google** (Gmail) mailboxes over IMAP — pass credentials **per request**, get every
message back in one consistent shape. Modeled on services like `ms.lqqq.cc`, with a
Gmail reader added.

Three ways to use it:

- **Desktop app** (Windows / macOS / Linux) — download from
  [Releases](https://github.com/liang-senbei/inbox-fetcher/releases); a small
  native window over the hosted reader.
- **HTTP service** (`npm run serve`) — hand it an account's credentials in a
  request, it returns the mail as JSON. No server-side config.
- **CLI** (`npm start`) — reads fixed accounts from a local `.env` and prints / exports.

**Live:** the hosted service runs at **https://inbox.omggrow.com**.
**Integrate** (HTTP API / CLI / library) → see [docs/API.md](docs/API.md).

## What it does

- Connects over **IMAP** (with **OAuth2 / XOAUTH2** where the provider no longer
  allows a plain password) and reads messages from the inbox or every folder.
- Normalizes each message to one object — `from`, `to`, `subject`, `date`, `text`,
  `html`, `attachments` — regardless of provider.
- Streams large mailboxes message-by-message instead of loading everything at once.

## Supported types & required fields

Each `email_type` needs a specific set of fields to read a mailbox:

| `email_type` | Required fields | Card format (drop-in URL) | IMAP host |
| --- | --- | --- | --- |
| `gmail` | `email` + `app_password` (16-char, 2FA on; spaces stripped) | `email----app_password` | `imap.gmail.com:993` |
| `ms_imap` | `email` + `password` (basic) **or** `email` + `password` + `refresh_token` + `client_id` (OAuth2) | `email----password[----refresh_token----client_id]` | `outlook.office365.com:993` |
| `mail_com` | `email` + `password` | `email----password` | `imap.mail.com:993` |

> **Auth reality check:** Google requires an **app password** (2FA on) or OAuth2 —
> plain passwords are rejected. Microsoft disabled basic-auth IMAP on most tenants in
> late 2022; commercial account "cards" use **OAuth2** (`refresh_token` + `client_id`),
> while personal accounts can still use an app password. mail.com accepts basic auth.
> The live field list is always available at `GET /api/types`.

## Status

🟢 **Working — verified against live IMAP endpoints.** All three providers, both auth
paths (password + OAuth2/XOAUTH2), normalization, streaming, the HTTP service and the
CLI are built and tested. The request → parse → IMAP/OAuth → response pipeline is
confirmed end-to-end against the real `imap.gmail.com`, `imap.mail.com` and Microsoft
OAuth endpoints (auth-rejection path). A *successful* fetch needs a real live account —
run a smoke test with your own credentials to confirm data flow.

## Desktop app

A thin, hardened Electron client (`desktop/`) that opens the hosted reader in a
native window — mail fetching still runs on the server, so it works on any
network. Grab an installer from
[Releases](https://github.com/liang-senbei/inbox-fetcher/releases): Windows
`…-Setup.exe` / portable `.exe`, macOS `.dmg`, Linux `.AppImage` / `.deb`.

Build locally (or let CI do all three — tag `vX.Y.Z` triggers
`.github/workflows/desktop-release.yml`):

```bash
cd desktop
npm install
npm run dist:linux     # or dist:win / dist:mac (dmg needs macOS)
```

## HTTP service

```bash
npm install
npm run serve            # listens on http://localhost:8787 (override with PORT)
```

Endpoints:

| Method & path | Purpose |
| --- | --- |
| `GET /` | minimal web form |
| `GET /health` | liveness check |
| `GET /api/types` | required fields per `email_type` (JSON) |
| `GET /api/<email>----<secret>?email_type=<type>` | **drop-in** (ms.lqqq.cc-compatible) reader |
| `GET` or `POST /api/mail` | clean JSON API (POST body keeps secrets out of the URL) |

Query / body knobs: `folder` (default `INBOX`; `all` = every folder), `limit` (default
20 newest per folder; `0`/`all` = no cap), `since` (ISO date or `7d`/`24h`/`30m`),
`with_attachments=1` (include base64 bytes).

```bash
# Gmail — drop-in card URL (newest 20 from INBOX)
curl "http://localhost:8787/api/you@gmail.com----abcdefghijklmnop?email_type=gmail"

# Gmail — clean JSON API (POST; preferred for OAuth tokens / secrets)
curl -X POST http://localhost:8787/api/mail -H 'Content-Type: application/json' \
  -d '{"email_type":"gmail","email":"you@gmail.com","app_password":"abcd efgh ijkl mnop","folder":"all","limit":50}'

# Microsoft — OAuth2 (email + password + refresh_token + client_id)
curl -X POST http://localhost:8787/api/mail -H 'Content-Type: application/json' \
  -d '{"email_type":"ms_imap","email":"you@outlook.com","password":"…","refresh_token":"…","client_id":"…"}'

# mail.com
curl "http://localhost:8787/api/you@mail.com----yourpassword?email_type=mail_com"

# what fields does each type need?
curl http://localhost:8787/api/types
```

**Success** → `200`:

```json
{ "ok": true, "provider": "gmail", "email": "you@gmail.com", "folder": "INBOX", "count": 12,
  "messages": [
    { "provider": "gmail", "folder": "INBOX", "uid": 42, "messageId": "<…>",
      "from": "Alice <alice@example.com>", "to": "bob@…", "cc": "",
      "subject": "…", "date": "2026-07-28T10:15:00.000Z", "text": "…", "html": "…",
      "attachments": [ { "filename": "note.txt", "contentType": "text/plain", "size": 16 } ] } ] }
```

**Errors** → `400` bad request (body includes the required-fields spec), `401` auth
failure, `404` not found, `502` connect error, `504` timeout:

```json
{ "ok": false, "error": "IMAP login failed for Google Gmail (you@gmail.com): Invalid credentials (Failure)", "hint": "Check credentials / account status for this email_type." }
```

## CLI (alternative, `.env`-based)

```bash
cp .env.example .env      # fill in credentials for one or more providers
npm start                 # fetch all configured accounts, all folders
npm start -- --provider gmail --since 7d
npm start -- --list-folders
npm start -- --json --out mail.jsonl
npm run smoke -- gmail    # single-provider connectivity smoke test (uses .env)
```

| Option | Meaning |
| --- | --- |
| `--provider <name>` | `mailcom` \| `microsoft` \| `gmail` \| `all` |
| `--folder <path>` | fetch a single folder (default: every folder) |
| `--since <spec>` | messages since an ISO date or `7d` / `24h` / `30m` |
| `--limit <n>` | cap messages per folder |
| `--list-folders` | list folders and exit |
| `--json` / `--out <file>` | JSONL to stdout / append to file |
| `--save-attachments <dir>` | write attachment bytes under `<dir>/<provider>/` |
| `--no-dedupe` | keep cross-folder duplicates (default: de-dupe by Message-ID) |

## Testing

```bash
npm test                 # offline: normalization + credential-parsing unit tests
```

## Configuration & safety

The HTTP service takes credentials per request and needs no config (only `PORT`). The
CLI reads a local `.env` (copied from [`.env.example`](.env.example)). **`.env` is
git-ignored and must never be committed** — see [`.gitignore`](.gitignore). No fetched
mail or credentials are ever written into the repo.

## License

MIT — see [LICENSE](LICENSE).

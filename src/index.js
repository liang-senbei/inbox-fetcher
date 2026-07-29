// inbox-fetcher — unified reader for mail.com / Microsoft / Google mailboxes.
//
// This is a scaffold entry point. The provider implementations live under
// src/providers/ (mailcom, microsoft, gmail) and each should expose the same
// interface: connect() / listFolders() / fetchAll(folder) / fetchSince(date),
// returning messages normalized to { from, to, subject, date, text, html, attachments }.
//
// TODO (see handover.md §2): wire up credentials from .env, pick an IMAP client
// (imapflow recommended), implement the three providers, and expose a CLI here.

console.log('inbox-fetcher: scaffold only — implementation pending. See handover.md.');

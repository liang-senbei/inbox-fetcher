// Small shared helpers. No secrets, no I/O.

export function num(v, d) {
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? n : d;
}

export function clean(v) {
  return v == null ? '' : String(v).trim();
}

// App / account passwords are frequently displayed with spaces
// ("abcd efgh ijkl mnop"). IMAP wants them contiguous — strip all whitespace.
// (Lesson from sibling mail-apppassword-imap.)
export function cleanPass(v) {
  return clean(v).replace(/\s+/g, '');
}

// True when a value is empty or still holds an .env.example placeholder
// (you@…, your-…). Keeps half-filled templates from registering as real accounts.
export function isPlaceholder(v) {
  const s = clean(v).toLowerCase();
  if (!s) return true;
  return s.startsWith('you@') || s.startsWith('your-') || s.startsWith('your@');
}

// Parse a "since" spec: an ISO date, or a relative 7d / 24h / 30m. Returns a
// Date or null (empty). Throws on an unparseable value. Shared by CLI + server.
export function parseSince(spec) {
  if (spec == null || spec === '' || spec === true) return null;
  const rel = String(spec).trim().match(/^(\d+)\s*([dhm])$/i);
  if (rel) {
    const n = parseInt(rel[1], 10);
    const unit = rel[2].toLowerCase();
    const ms = unit === 'd' ? 86400000 : unit === 'h' ? 3600000 : 60000;
    return new Date(Date.now() - n * ms);
  }
  const d = new Date(spec);
  if (isNaN(d.getTime())) throw new Error(`cannot parse since "${spec}" (use ISO date or 7d / 24h / 30m)`);
  return d;
}

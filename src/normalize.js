// Normalize a raw RFC822 message into one consistent shape across all three
// providers, using mailparser. Output:
//   { provider, folder, uid, messageId,
//     from, to, cc,            // human-readable header strings
//     subject, date,           // date is an ISO-8601 string (or null)
//     text, html,              // html is '' when the message has no HTML part
//     attachments: [ { filename, contentType, size, contentId, content } ],
//     addresses: { from, to, cc } }  // structured [{ name, address }] lists
//
// `attachments[].content` holds the raw bytes (Buffer) for optional saving;
// JSON exporters must strip it (see stripContent) so serialized output stays small.
import { simpleParser } from 'mailparser';

const addrText = (a) => (a && a.text ? a.text : '');
const addrList = (a) =>
  a && Array.isArray(a.value)
    ? a.value.map((v) => ({ name: v.name || '', address: v.address || '' }))
    : [];

export async function normalizeMessage(raw, meta = {}) {
  const parsed = await simpleParser(raw);
  let date = null;
  if (parsed.date instanceof Date && !isNaN(parsed.date.getTime())) date = parsed.date.toISOString();
  else if (meta.date) {
    const d = new Date(meta.date);
    if (!isNaN(d.getTime())) date = d.toISOString();
  }

  return {
    provider: meta.provider || '',
    folder: meta.folder || '',
    uid: meta.uid ?? null,
    messageId: parsed.messageId || '',
    from: addrText(parsed.from),
    to: addrText(parsed.to),
    cc: addrText(parsed.cc),
    subject: parsed.subject || '',
    date,
    text: parsed.text || '',
    html: parsed.html || '', // mailparser returns false when absent
    attachments: (parsed.attachments || []).map((a) => ({
      filename: a.filename || '',
      contentType: a.contentType || '',
      size: a.size || (a.content ? a.content.length : 0),
      contentId: a.contentId || '',
      content: a.content || null,
    })),
    addresses: {
      from: addrList(parsed.from),
      to: addrList(parsed.to),
      cc: addrList(parsed.cc),
    },
  };
}

// Return a copy safe for JSON.stringify — drops raw attachment bytes.
export function stripContent(message) {
  return {
    ...message,
    attachments: message.attachments.map(({ content, ...rest }) => rest),
  };
}

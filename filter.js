// Heuristics to detect bulk/marketing mail and automated/notification mail.
// Each rule degrades gracefully: if the signal it needs isn't present in the
// input record, the rule simply doesn't fire.

const NOREPLY_LOCAL = /^(no[-_.]?reply|do[-_.]?not[-_.]?reply|notifications?|alerts?|updates?|news(letter)?|mailer[-_.]?daemon|postmaster|bounces?|automated)$/i;

export const DEFAULT_OPTIONS = {
  marketing: false,    // List-Unsubscribe, Precedence: bulk/list, body unsubscribe link
  notifications: false, // Auto-Submitted, noreply-style sender
  subjectPatterns: [], // case-insensitive substrings to match against subject
  keepFromEmails: [],  // case-insensitive substrings; if non-empty, drop anything whose From doesn't match
};

export function shouldSkip(record, opts = DEFAULT_OPTIONS) {
  const subjectPatterns = opts.subjectPatterns || [];
  const keepFromEmails = opts.keepFromEmails || [];
  if (!opts.marketing && !opts.notifications && subjectPatterns.length === 0 && keepFromEmails.length === 0) return null;

  if (keepFromEmails.length && !fromMatchesAny(record.from, keepFromEmails)) {
    return 'keep-from:no-match';
  }

  if (subjectPatterns.length && record.subject) {
    const subj = record.subject.toLowerCase();
    for (const p of subjectPatterns) {
      if (subj.includes(p)) return `subject:${p}`;
    }
  }

  const headers = headerMap(record);

  if (opts.marketing) {
    if (headers.has('list-unsubscribe')) return 'marketing:list-unsubscribe';
    const prec = headers.get('precedence');
    if (prec && /\b(bulk|list|junk)\b/i.test(prec)) return 'marketing:precedence';
    if (record.body && hasUnsubscribeLink(record.body)) return 'marketing:body-unsubscribe';
  }

  if (opts.notifications) {
    const auto = headers.get('auto-submitted');
    if (auto && !/^\s*no\s*$/i.test(auto)) return 'notification:auto-submitted';
    if (isNoreplySender(record.from)) return 'notification:noreply-sender';
  }

  return null;
}

// Build a lowercase-keyed map of header name → value.
// Accepts either mailparser's `headerLines` array or our stored `headers` array
// (from full-mode JSON output, same shape: [{key, line}]).
function headerMap(record) {
  const m = new Map();
  const lines = record.headerLines || record.headers;
  if (!Array.isArray(lines)) return m;
  for (const h of lines) {
    if (!h || !h.key || !h.line) continue;
    const key = String(h.key).toLowerCase();
    if (m.has(key)) continue; // first occurrence wins
    const colon = h.line.indexOf(':');
    const value = colon >= 0 ? h.line.slice(colon + 1).trim() : '';
    m.set(key, value);
  }
  return m;
}

function isNoreplySender(from) {
  if (!from) return false;
  for (const e of extractEmails(from)) {
    const local = e.split('@')[0];
    if (NOREPLY_LOCAL.test(local)) return true;
  }
  return false;
}

function fromMatchesAny(from, patterns) {
  const emails = extractEmails(from);
  if (!emails.length) return false;
  for (const e of emails) {
    for (const p of patterns) {
      if (e.includes(p)) return true;
    }
  }
  return false;
}

function extractEmails(from) {
  if (!from) return [];
  const text = typeof from === 'string' ? from : (from.text || '');
  return (text.match(/[\w.+%-]+@[\w.-]+\.\w+/g) || []).map((e) => e.toLowerCase());
}

function hasUnsubscribeLink(body) {
  // Look for the word "unsubscribe" near a URL — common marketing footer pattern.
  // Plain "unsubscribe" without a link triggers too many false positives in
  // legitimate threads where someone is discussing unsubscribing.
  const lower = body.toLowerCase();
  let idx = 0;
  while ((idx = lower.indexOf('unsubscribe', idx)) !== -1) {
    const window = body.slice(Math.max(0, idx - 200), Math.min(body.length, idx + 200));
    if (/https?:\/\/\S+/i.test(window)) return true;
    idx += 'unsubscribe'.length;
  }
  return false;
}

export function parseFilterFlags(query) {
  const splitList = (raw) => (raw || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  return {
    marketing: query.skipMarketing === 'true',
    notifications: query.skipNotifications === 'true',
    subjectPatterns: splitList(query.skipSubjects),
    keepFromEmails: splitList(query.keepFrom),
  };
}

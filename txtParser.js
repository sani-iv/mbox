import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';

const END_MARKER = '--- END MESSAGE ---';
const KEY_LINE = /^([a-zA-Z][\w-]*): (.*)$/;

// Streams a text-format export (produced by formatAsText in convert.js) and
// yields one record object per message. Reverses the emitted shape:
//   key: value
//   key: value
//   <blank>
//   body lines...
//   <blank>
//   --- END MESSAGE ---
//   <blank>
export async function* streamTextRecords(filePath) {
  const fileStream = createReadStream(filePath, {
    encoding: 'utf8',
    highWaterMark: 1 << 20,
  });
  const rl = createInterface({ input: fileStream, crlfDelay: Infinity });

  let phase = 'headers';       // 'headers' | 'body'
  let record = emptyRecord();
  let bodyLines = [];
  let sawAnyHeader = false;

  for await (const line of rl) {
    if (line === END_MARKER) {
      finalize(record, bodyLines);
      if (sawAnyHeader || bodyLines.length) {
        yield { record, bytesRead: fileStream.bytesRead };
      }
      record = emptyRecord();
      bodyLines = [];
      sawAnyHeader = false;
      phase = 'headers';
      continue;
    }

    if (phase === 'headers') {
      if (line === '') {
        phase = 'body';
        continue;
      }
      const m = line.match(KEY_LINE);
      if (m) {
        sawAnyHeader = true;
        applyHeader(record, m[1], m[2]);
      }
      // Lines that don't match a key:value pattern in the header zone are
      // ignored — they're either the file's preamble or a stray blank.
    } else {
      bodyLines.push(line);
    }
  }

  // Handle trailing record without an END marker.
  finalize(record, bodyLines);
  if (sawAnyHeader || bodyLines.length) {
    yield { record, bytesRead: fileStream.bytesRead };
  }
}

function emptyRecord() {
  return {
    from: null, to: null, cc: null, bcc: null, replyTo: null,
    subject: null, date: null,
    messageId: null, inReplyTo: null, references: null, priority: null,
    body: null,
  };
}

function applyHeader(record, key, value) {
  const k = key.toLowerCase();
  if (k === 'attachments') {
    record.attachments = parseAttachmentSummary(value);
    return;
  }
  // Map textual keys back to the camelCase fields we emit.
  const map = {
    from: 'from', to: 'to', cc: 'cc', bcc: 'bcc',
    replyto: 'replyTo', subject: 'subject', date: 'date',
    messageid: 'messageId', inreplyto: 'inReplyTo',
    references: 'references', priority: 'priority',
  };
  const field = map[k];
  if (field) record[field] = value;
}

// "2 (file.pdf, image.png)" → [{ savedAs: 'file.pdf' }, { savedAs: 'image.png' }]
function parseAttachmentSummary(value) {
  const open = value.indexOf('(');
  const close = value.lastIndexOf(')');
  if (open < 0 || close <= open) return [];
  return value.slice(open + 1, close)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
    .map((name) => ({ savedAs: name }));
}

function finalize(record, bodyLines) {
  if (bodyLines.length) {
    // The formatter adds a trailing blank line before "--- END MESSAGE ---";
    // strip it so we don't reintroduce it on re-export.
    while (bodyLines.length && bodyLines[bodyLines.length - 1] === '') bodyLines.pop();
    record.body = bodyLines.join('\n');
  }
}

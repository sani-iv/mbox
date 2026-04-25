import { existsSync, statSync, createWriteStream, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, parse as parsePath } from 'node:path';
import { simpleParser } from 'mailparser';
import { streamMessages } from './parser.js';

export function defaultAttachmentsDir(outputPath) {
  const { dir, name } = parsePath(outputPath);
  return join(dir, `${name}-attachments`);
}

export async function convertMbox({
  input,
  output,
  format = 'jsonl',
  full = false,
  attachmentsDir = null,
  signal,
  onStart = () => {},
  onProgress = () => {},
} = {}) {
  if (!input) throw new Error('input path required');
  if (!output) throw new Error('output path required');
  if (!existsSync(input)) throw new Error(`input not found: ${input}`);

  const totalSize = statSync(input).size;
  const useJson = format === 'jsonl' || format === 'json';
  const saveAttachments = !!attachmentsDir;

  mkdirSync(dirname(output), { recursive: true });
  if (saveAttachments) mkdirSync(attachmentsDir, { recursive: true });

  const writeStream = createWriteStream(output);
  const writeChunk = (chunk) => new Promise((resolve, reject) => {
    if (writeStream.write(chunk)) return resolve();
    writeStream.once('drain', resolve);
    writeStream.once('error', reject);
  });

  let count = 0;
  let errors = 0;
  let cancelled = false;
  let lastTick = 0;

  onStart({ totalSize });

  try {
    for await (const { raw, bytesRead } of streamMessages(input)) {
      if (signal?.aborted) { cancelled = true; break; }

      let record;
      try {
        const parsed = await simpleParser(raw, { skipHtmlToText: false });
        const idx = count + 1;
        const savedAttachments = saveAttachments
          ? writeAttachments(parsed.attachments || [], attachmentsDir, idx, output)
          : null;
        record = full
          ? buildFullRecord(parsed, savedAttachments)
          : buildMinimalRecord(parsed, savedAttachments);
      } catch (err) {
        errors++;
        record = { error: `parse failed: ${err.message}` };
      }

      const chunk = useJson
        ? JSON.stringify(record) + '\n'
        : formatAsText(record);

      await writeChunk(chunk);
      count++;

      const now = Date.now();
      if (now - lastTick > 250) {
        onProgress({ count, errors, bytesRead, totalSize });
        lastTick = now;
      }
    }
  } finally {
    await new Promise((resolve, reject) => {
      writeStream.end((err) => (err ? reject(err) : resolve()));
    });
  }

  onProgress({ count, errors, bytesRead: totalSize, totalSize });
  return { count, errors, cancelled };
}

function writeAttachments(attachments, attachmentsDir, msgIndex, outputPath) {
  if (!attachments.length) return [];
  const msgDir = join(attachmentsDir, String(msgIndex));
  mkdirSync(msgDir, { recursive: true });

  const outDir = dirname(outputPath);
  const seen = new Map();
  const saved = [];

  for (let i = 0; i < attachments.length; i++) {
    const a = attachments[i];
    if (!a.content) continue;
    const base = sanitizeFilename(a.filename || `attachment-${i + 1}`);
    let name = base;
    if (seen.has(base)) {
      const n = seen.get(base) + 1;
      seen.set(base, n);
      const dot = base.lastIndexOf('.');
      name = dot > 0 ? `${base.slice(0, dot)}(${n})${base.slice(dot)}` : `${base}(${n})`;
    } else {
      seen.set(base, 1);
    }
    const fullPath = join(msgDir, name);
    writeFileSync(fullPath, a.content);
    saved.push({
      filename: a.filename || null,
      contentType: a.contentType || null,
      size: a.size ?? a.content.length,
      savedAs: relativeFrom(outDir, fullPath),
    });
  }
  return saved;
}

function relativeFrom(from, to) {
  // Simple relative path that doesn't escape `from`; falls back to absolute.
  if (to.startsWith(from + '/') || to.startsWith(from + '\\')) {
    return to.slice(from.length + 1);
  }
  return to;
}

function sanitizeFilename(name) {
  return String(name)
    .replace(/[\/\\:*?"<>|\x00-\x1f]/g, '_')
    .replace(/^\.+/, '_')
    .slice(0, 200) || 'attachment';
}

function addrText(a) {
  if (!a) return null;
  if (Array.isArray(a)) return a.map((x) => x.text).filter(Boolean).join(', ') || null;
  return a.text || null;
}

function buildMinimalRecord(p, savedAttachments) {
  const r = {
    from: addrText(p.from),
    to: addrText(p.to),
    subject: p.subject || null,
    date: p.date ? p.date.toISOString() : null,
    body: p.text || null,
  };
  if (savedAttachments?.length) r.attachments = savedAttachments;
  return r;
}

function buildFullRecord(p, savedAttachments) {
  const baseAttachments = (p.attachments || []).map((a) => ({
    filename: a.filename || null,
    contentType: a.contentType || null,
    size: a.size ?? null,
    contentId: a.contentId || null,
  }));
  const attachments = savedAttachments
    ? baseAttachments.map((b, i) => ({ ...b, savedAs: savedAttachments[i]?.savedAs || null }))
    : baseAttachments;

  return {
    from: addrText(p.from),
    to: addrText(p.to),
    cc: addrText(p.cc),
    bcc: addrText(p.bcc),
    replyTo: addrText(p.replyTo),
    subject: p.subject || null,
    date: p.date ? p.date.toISOString() : null,
    messageId: p.messageId || null,
    inReplyTo: p.inReplyTo || null,
    references: p.references || null,
    priority: p.priority || null,
    headers: (p.headerLines || []).map((h) => ({ key: h.key, line: h.line })),
    body: p.text || null,
    html: p.html || null,
    attachments,
  };
}

function formatAsText(record) {
  const lines = [];
  for (const [key, value] of Object.entries(record)) {
    if (key === 'body' || key === 'html' || key === 'headers' || key === 'attachments') continue;
    if (value === null || value === undefined) continue;
    lines.push(`${key}: ${typeof value === 'string' ? value : JSON.stringify(value)}`);
  }
  if (record.attachments?.length) {
    const list = record.attachments
      .map((a) => a.savedAs || a.filename || '?')
      .join(', ');
    lines.push(`attachments: ${record.attachments.length} (${list})`);
  }
  if (record.body) {
    lines.push('');
    lines.push(record.body);
  }
  lines.push('');
  lines.push('--- END MESSAGE ---');
  lines.push('');
  return lines.join('\n');
}

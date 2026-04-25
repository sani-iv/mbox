#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { resolve } from 'node:path';
import { convertMbox, defaultAttachmentsDir } from './convert.js';

const HELP = `mbox-converter — stream-convert an mbox file to JSON Lines or plain text.

Usage:
  node cli.js --input <path> --output <path> [options]

Options:
  -i, --input <path>          Input mbox file (required)
  -o, --output <path>         Output file path (required)
  -f, --format <fmt>          'jsonl' or 'text' (default: jsonl)
      --full                  Include all available metadata
      --attachments           Save attachments to <output-stem>-attachments/
                              next to the output file.
      --attachments-dir <dir> Save attachments to a custom directory
                              (implies --attachments).
  -q, --quiet                 Suppress progress output
  -h, --help                  Show this help

Examples:
  node cli.js -i archive.mbox -o archive.jsonl
  node cli.js -i archive.mbox -o archive.txt -f text --full
  node cli.js -i archive.mbox -o archive.jsonl --full --attachments
  node cli.js -i archive.mbox -o archive.jsonl --attachments-dir /data/atts
`;

const { values } = parseArgs({
  options: {
    input: { type: 'string', short: 'i' },
    output: { type: 'string', short: 'o' },
    format: { type: 'string', short: 'f', default: 'jsonl' },
    full: { type: 'boolean', default: false },
    attachments: { type: 'boolean', default: false },
    'attachments-dir': { type: 'string' },
    quiet: { type: 'boolean', short: 'q', default: false },
    help: { type: 'boolean', short: 'h', default: false },
  },
  allowPositionals: false,
});

if (values.help || (!values.input && !values.output)) {
  process.stdout.write(HELP);
  process.exit(values.help ? 0 : 1);
}

if (!values.input) die('missing --input');
if (!values.output) die('missing --output');
if (values.format !== 'jsonl' && values.format !== 'text') {
  die(`invalid --format: ${values.format} (expected 'jsonl' or 'text')`);
}

const input = resolve(values.input);
const output = resolve(values.output);

let attachmentsDir = null;
if (values['attachments-dir']) {
  attachmentsDir = resolve(values['attachments-dir']);
} else if (values.attachments) {
  attachmentsDir = defaultAttachmentsDir(output);
}

const controller = new AbortController();
process.on('SIGINT', () => {
  if (!values.quiet) process.stderr.write('\nCancelling…\n');
  controller.abort();
});

const t0 = Date.now();
let lastLen = 0;

function render(line) {
  if (values.quiet) return;
  const padded = line.padEnd(lastLen, ' ');
  process.stderr.write(`\r${padded}`);
  lastLen = line.length;
}

function newline() {
  if (values.quiet) return;
  process.stderr.write('\n');
  lastLen = 0;
}

try {
  const result = await convertMbox({
    input,
    output,
    format: values.format,
    full: values.full,
    attachmentsDir,
    signal: controller.signal,
    onStart: ({ totalSize }) => {
      if (values.quiet) return;
      process.stderr.write(`Converting ${input}\n`);
      process.stderr.write(`  -> ${output}\n`);
      if (attachmentsDir) process.stderr.write(`  attachments -> ${attachmentsDir}\n`);
      process.stderr.write(`  size: ${formatBytes(totalSize)}, format: ${values.format}${values.full ? ', full' : ''}\n`);
    },
    onProgress: ({ count, errors, bytesRead, totalSize }) => {
      const pct = totalSize ? ((bytesRead / totalSize) * 100).toFixed(1) : '?';
      const elapsed = (Date.now() - t0) / 1000;
      const rate = elapsed > 0 ? bytesRead / elapsed : 0;
      const eta = totalSize > bytesRead ? (totalSize - bytesRead) / Math.max(rate, 1) : 0;
      render(
        `${count.toLocaleString()} msgs • ${pct}% • ${formatBytes(bytesRead)}/${formatBytes(totalSize)} • ${formatBytes(rate)}/s • ETA ${formatTime(eta)}` +
        (errors ? ` • ${errors} errors` : '')
      );
    },
  });

  newline();
  if (!values.quiet) {
    const elapsed = ((Date.now() - t0) / 1000).toFixed(1);
    process.stderr.write(
      (result.cancelled ? 'Cancelled. ' : 'Done. ') +
      `${result.count.toLocaleString()} messages` +
      (result.errors ? ` (${result.errors} parse errors)` : '') +
      ` in ${elapsed}s\n`
    );
  }
  process.exit(result.cancelled ? 130 : 0);
} catch (err) {
  newline();
  process.stderr.write(`Error: ${err.message}\n`);
  process.exit(1);
}

function die(msg) {
  process.stderr.write(`mbox-converter: ${msg}\n\n${HELP}`);
  process.exit(1);
}

function formatBytes(n) {
  if (!n || !isFinite(n)) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${n.toFixed(i ? 2 : 0)} ${u[i]}`;
}

function formatTime(s) {
  if (!s || !isFinite(s) || s <= 0) return '—';
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = Math.floor(s % 60);
  if (h) return `${h}h ${m}m`;
  if (m) return `${m}m ${sec}s`;
  return `${sec}s`;
}

import { createReadStream, existsSync, statSync, mkdirSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { dirname, extname } from 'node:path';
import { streamTextRecords } from './txtParser.js';
import { shouldSkip } from './filter.js';
import { safeWriteStream } from './streamUtils.js';
import { formatAsText } from './convert.js';

// Convert one of our text-format exports into JSON Lines (or a JSON array
// when format='json'). Lossy: the text format only carries the visible
// key:value fields + body + attachment filenames, so the resulting JSON
// won't include `html`, raw header lines, or full attachment metadata.
export async function convertTextToJson({
  input,
  output,
  format = 'jsonl',
  signal,
  onStart = () => {},
  onProgress = () => {},
} = {}) {
  validatePaths(input, output);
  const totalSize = statSync(input).size;
  mkdirSync(dirname(output), { recursive: true });

  const { writeChunk, end } = safeWriteStream(output);
  const asArray = format === 'json';
  let count = 0;
  let cancelled = false;
  let lastTick = 0;

  onStart({ totalSize });

  try {
    if (asArray) await writeChunk('[\n');
    for await (const { record, bytesRead } of streamTextRecords(input)) {
      if (signal?.aborted) { cancelled = true; break; }
      const json = JSON.stringify(record);
      await writeChunk(asArray && count > 0 ? ',\n' + json : (asArray ? json : json + '\n'));
      count++;

      const now = Date.now();
      if (now - lastTick > 250) {
        onProgress({ count, bytesRead, totalSize });
        lastTick = now;
      }
    }
    if (asArray) await writeChunk('\n]\n');
  } finally {
    await end();
  }

  onProgress({ count, bytesRead: totalSize, totalSize });
  return { count, cancelled };
}

// Apply the filter to an already-converted file. Auto-detects input format
// by extension and writes the same format out, so a .txt stays .txt and a
// .jsonl stays .jsonl. Reports `kept` and `skipped` counts.
export async function filterFile({
  input,
  output,
  filter,
  signal,
  onStart = () => {},
  onProgress = () => {},
} = {}) {
  validatePaths(input, output);
  const hasAnyRule = filter && (
    filter.marketing ||
    filter.notifications ||
    filter.subjectPatterns?.length > 0 ||
    filter.keepFromEmails?.length > 0
  );
  if (!hasAnyRule) {
    throw new Error('at least one filter rule must be enabled');
  }

  const totalSize = statSync(input).size;
  mkdirSync(dirname(output), { recursive: true });
  const inputFormat = detectFormat(input);

  const { writeChunk, end } = safeWriteStream(output);
  let kept = 0;
  let skipped = 0;
  let cancelled = false;
  let lastTick = 0;

  onStart({ totalSize, inputFormat });

  const tick = (bytesRead) => {
    const now = Date.now();
    if (now - lastTick > 250) {
      onProgress({ kept, skipped, bytesRead, totalSize });
      lastTick = now;
    }
  };

  try {
    if (inputFormat === 'text') {
      for await (const { record, bytesRead } of streamTextRecords(input)) {
        if (signal?.aborted) { cancelled = true; break; }
        if (shouldSkip(record, filter)) { skipped++; tick(bytesRead); continue; }
        await writeChunk(formatAsText(record));
        kept++;
        tick(bytesRead);
      }
    } else {
      for await (const { record, raw, bytesRead } of streamJsonRecords(input)) {
        if (signal?.aborted) { cancelled = true; break; }
        if (shouldSkip(record, filter)) { skipped++; tick(bytesRead); continue; }
        // Re-emit the original line so we don't reformat numeric/string detail.
        await writeChunk(raw + '\n');
        kept++;
        tick(bytesRead);
      }
    }
  } finally {
    await end();
  }

  onProgress({ kept, skipped, bytesRead: totalSize, totalSize });
  return { kept, skipped, cancelled, inputFormat };
}

function validatePaths(input, output) {
  if (!input) throw new Error('input path required');
  if (!output) throw new Error('output path required');
  if (!existsSync(input)) throw new Error(`input not found: ${input}`);
  if (!statSync(input).isFile()) throw new Error(`input is not a file: ${input}`);
  if (existsSync(output) && statSync(output).isDirectory()) {
    throw new Error(`output path is a directory, expected a file: ${output}`);
  }
}

export function detectFormat(path) {
  const ext = extname(path).toLowerCase();
  if (ext === '.txt') return 'text';
  if (ext === '.jsonl' || ext === '.ndjson') return 'jsonl';
  if (ext === '.json') return 'json';
  throw new Error(`unsupported input extension "${ext}" — expected .txt, .jsonl, or .json`);
}

async function* streamJsonRecords(filePath) {
  const fileStream = createReadStream(filePath, { encoding: 'utf8', highWaterMark: 1 << 20 });
  const rl = createInterface({ input: fileStream, crlfDelay: Infinity });

  for await (const line of rl) {
    const trimmed = line.trim();
    // Tolerate JSON-array wrapping (`[`, `]`, trailing `,`) so files saved
    // via the text-to-json "json" mode also round-trip through the filter.
    if (!trimmed || trimmed === '[' || trimmed === ']') continue;
    const cleaned = trimmed.endsWith(',') ? trimmed.slice(0, -1) : trimmed;
    let record;
    try {
      record = JSON.parse(cleaned);
    } catch {
      continue; // skip malformed lines rather than abort the whole filter
    }
    yield { record, raw: cleaned, bytesRead: fileStream.bytesRead };
  }
}


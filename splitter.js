import { createReadStream, existsSync, statSync, mkdirSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { dirname, extname, basename, join } from 'node:path';
import { safeWriteStream } from './streamUtils.js';
import { detectFormat } from './pipeline.js';

const TXT_END_MARKER = '--- END MESSAGE ---';

// Split a converted output file into ~chunkBytes-sized pieces, respecting
// record boundaries (newline for jsonl, end-marker for text, array element
// for json). Output files are named "<base>.NNN<ext>" where the base is
// derived from the `output` argument.
export async function splitFile({
  input,
  output,
  chunkBytes,
  signal,
  onStart = () => {},
  onProgress = () => {},
} = {}) {
  if (!input) throw new Error('input path required');
  if (!output) throw new Error('output path prefix required');
  if (!existsSync(input)) throw new Error(`input not found: ${input}`);
  if (!statSync(input).isFile()) throw new Error(`input is not a file: ${input}`);
  if (!chunkBytes || chunkBytes < 1024) throw new Error('chunk size must be at least 1 KB');

  const totalSize = statSync(input).size;
  const format = detectFormat(input);

  const outExt = extname(output) || extname(input);
  const outDir = dirname(output);
  const outBase = basename(output, outExt);
  if (!outBase) throw new Error('output path must include a filename');
  mkdirSync(outDir, { recursive: true });
  const chunkPath = (n) => join(outDir, `${outBase}.${String(n).padStart(3, '0')}${outExt}`);

  let chunkIndex = 1;
  let currentStream = null;
  let currentBytes = 0;
  let recordsInChunk = 0;
  let totalRecords = 0;
  const chunkPaths = [];
  let lastTick = 0;
  let cancelled = false;

  onStart({ totalSize, format, chunkBytes });

  const openChunk = () => {
    const path = chunkPath(chunkIndex);
    chunkPaths.push(path);
    currentStream = safeWriteStream(path);
    currentBytes = 0;
    recordsInChunk = 0;
  };

  const closeChunk = async () => {
    if (!currentStream) return;
    if (format === 'json' && recordsInChunk > 0) {
      await currentStream.writeChunk('\n]\n');
    }
    await currentStream.end();
    currentStream = null;
    chunkIndex++;
  };

  const recordStream = format === 'text' ? streamRawTextRecords(input)
    : format === 'json' ? streamRawJsonArrayRecords(input)
    : streamRawJsonlRecords(input);

  try {
    for await (const { raw, bytesRead } of recordStream) {
      if (signal?.aborted) { cancelled = true; break; }

      const recordBytes = Buffer.byteLength(raw, 'utf8');
      const overhead = format === 'json' ? 3 : 0; // ',\n' or '[\n' separator

      // Rotate when adding this record would push the current chunk over the
      // threshold, but only if the chunk already has at least one record —
      // a single record larger than the limit still gets its own chunk.
      if (currentStream && recordsInChunk > 0 && currentBytes + recordBytes + overhead > chunkBytes) {
        await closeChunk();
      }
      if (!currentStream) openChunk();

      const toWrite = format === 'json'
        ? (recordsInChunk === 0 ? `[\n${raw}` : `,\n${raw}`)
        : raw;
      await currentStream.writeChunk(toWrite);
      currentBytes += Buffer.byteLength(toWrite, 'utf8');
      recordsInChunk++;
      totalRecords++;

      const now = Date.now();
      if (now - lastTick > 250) {
        onProgress({
          bytesRead,
          totalSize,
          chunks: chunkPaths.length,
          currentChunkBytes: currentBytes,
          totalRecords,
        });
        lastTick = now;
      }
    }
  } finally {
    if (currentStream) await closeChunk();
  }

  onProgress({
    bytesRead: totalSize,
    totalSize,
    chunks: chunkPaths.length,
    currentChunkBytes: 0,
    totalRecords,
  });
  return { chunks: chunkPaths.length, records: totalRecords, files: chunkPaths, cancelled };
}

async function* streamRawTextRecords(filePath) {
  const fileStream = createReadStream(filePath, { encoding: 'utf8', highWaterMark: 1 << 20 });
  const rl = createInterface({ input: fileStream, crlfDelay: Infinity });
  let buffer = [];
  for await (const line of rl) {
    buffer.push(line);
    if (line === TXT_END_MARKER) {
      yield { raw: buffer.join('\n') + '\n', bytesRead: fileStream.bytesRead };
      buffer = [];
    }
  }
  // Trailing record without an end marker — rare, but emit it so we don't
  // silently drop content from a truncated file.
  if (buffer.length && buffer.some((l) => l.trim())) {
    yield { raw: buffer.join('\n') + '\n', bytesRead: fileStream.bytesRead };
  }
}

async function* streamRawJsonlRecords(filePath) {
  const fileStream = createReadStream(filePath, { encoding: 'utf8', highWaterMark: 1 << 20 });
  const rl = createInterface({ input: fileStream, crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line.trim()) continue;
    yield { raw: line + '\n', bytesRead: fileStream.bytesRead };
  }
}

async function* streamRawJsonArrayRecords(filePath) {
  const fileStream = createReadStream(filePath, { encoding: 'utf8', highWaterMark: 1 << 20 });
  const rl = createInterface({ input: fileStream, crlfDelay: Infinity });
  for await (const line of rl) {
    const trimmed = line.trim();
    if (!trimmed || trimmed === '[' || trimmed === ']') continue;
    const cleaned = trimmed.endsWith(',') ? trimmed.slice(0, -1) : trimmed;
    yield { raw: cleaned, bytesRead: fileStream.bytesRead };
  }
}

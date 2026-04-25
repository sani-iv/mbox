import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';

const FROM_LINE = /^From /;

// Streams an mbox file and yields one raw RFC822 message buffer at a time.
// Reads as latin1 so every byte round-trips losslessly; mailparser handles MIME charsets.
export async function* streamMessages(filePath) {
  const fileStream = createReadStream(filePath, {
    encoding: 'latin1',
    highWaterMark: 1 << 20,
  });

  const rl = createInterface({ input: fileStream, crlfDelay: Infinity });

  let buffer = [];
  let started = false;

  for await (const line of rl) {
    if (FROM_LINE.test(line)) {
      if (started && buffer.length > 0) {
        yield {
          raw: Buffer.from(buffer.join('\n'), 'latin1'),
          bytesRead: fileStream.bytesRead,
        };
      }
      buffer = [];
      started = true;
      continue;
    }
    if (started) buffer.push(line);
  }

  if (started && buffer.length > 0) {
    yield {
      raw: Buffer.from(buffer.join('\n'), 'latin1'),
      bytesRead: fileStream.bytesRead,
    };
  }
}

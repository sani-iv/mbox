import { createWriteStream } from 'node:fs';

// createWriteStream emits 'error' asynchronously (e.g. EISDIR if the path is a
// directory). Without a persistent listener that emit becomes "unhandled" and
// crashes the process. This helper attaches one and surfaces the captured
// error through writeChunk()/end().
export function safeWriteStream(path) {
  const stream = createWriteStream(path);
  let streamError = null;
  const handlers = new Set();
  stream.on('error', (err) => {
    streamError = err;
    for (const h of handlers) h(err);
  });
  const onceError = (handler) => {
    handlers.add(handler);
    return () => handlers.delete(handler);
  };

  const writeChunk = (chunk) => new Promise((resolve, reject) => {
    if (streamError) return reject(streamError);
    const off = onceError((err) => { cleanup(); reject(err); });
    const onDrain = () => { cleanup(); resolve(); };
    const cleanup = () => {
      off();
      stream.off('drain', onDrain);
    };
    if (stream.write(chunk)) {
      cleanup();
      resolve();
      return;
    }
    stream.once('drain', onDrain);
  });

  const end = () => new Promise((resolve, reject) => {
    if (streamError) return reject(streamError);
    const off = onceError((err) => reject(err));
    stream.end((err) => {
      off();
      if (err) reject(err);
      else resolve();
    });
  });

  return { writeChunk, end };
}

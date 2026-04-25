import Fastify from 'fastify';
import fastifyStatic from '@fastify/static';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { existsSync, statSync } from 'node:fs';
import { convertMbox, defaultAttachmentsDir } from './convert.js';
import { convertTextToJson, filterFile } from './pipeline.js';
import { splitFile } from './splitter.js';
import { parseFilterFlags } from './filter.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

const fastify = Fastify({ logger: false });

await fastify.register(fastifyStatic, {
  root: join(__dirname, 'public'),
});

fastify.get('/api/info', async (request, reply) => {
  const { path: p } = request.query;
  if (!p) return reply.code(400).send({ error: 'path required' });
  if (!existsSync(p)) return reply.code(404).send({ error: 'file not found' });
  const stats = statSync(p);
  if (!stats.isFile()) return reply.code(400).send({ error: 'not a file' });
  return { size: stats.size };
});

function startSse(reply) {
  reply.raw.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  return (event, data) => {
    reply.raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };
}

fastify.get('/api/convert', async (request, reply) => {
  const { input, output, format = 'jsonl', full = 'false', attachments = 'false' } = request.query;
  const filter = parseFilterFlags(request.query);

  const send = startSse(reply);
  const controller = new AbortController();
  request.raw.on('close', () => controller.abort());

  try {
    const attachmentsDir = attachments === 'true' && output
      ? defaultAttachmentsDir(output)
      : null;

    const result = await convertMbox({
      input,
      output,
      format,
      full: full === 'true',
      attachmentsDir,
      filter,
      signal: controller.signal,
      onStart: (d) => send('start', { ...d, attachmentsDir }),
      onProgress: (d) => send('progress', d),
    });

    send('done', result);
  } catch (err) {
    send('error', { message: err.message });
  } finally {
    reply.raw.end();
  }
});

fastify.get('/api/txt-to-json', async (request, reply) => {
  const { input, output, format = 'jsonl' } = request.query;

  const send = startSse(reply);
  const controller = new AbortController();
  request.raw.on('close', () => controller.abort());

  try {
    const result = await convertTextToJson({
      input,
      output,
      format,
      signal: controller.signal,
      onStart: (d) => send('start', d),
      onProgress: (d) => send('progress', d),
    });
    send('done', result);
  } catch (err) {
    send('error', { message: err.message });
  } finally {
    reply.raw.end();
  }
});

fastify.get('/api/filter', async (request, reply) => {
  const { input, output } = request.query;
  const filter = parseFilterFlags(request.query);

  const send = startSse(reply);
  const controller = new AbortController();
  request.raw.on('close', () => controller.abort());

  try {
    const result = await filterFile({
      input,
      output,
      filter,
      signal: controller.signal,
      onStart: (d) => send('start', d),
      onProgress: (d) => send('progress', d),
    });
    send('done', result);
  } catch (err) {
    send('error', { message: err.message });
  } finally {
    reply.raw.end();
  }
});

fastify.get('/api/split', async (request, reply) => {
  const { input, output, chunkMB } = request.query;
  const mb = Number(chunkMB);
  const chunkBytes = Number.isFinite(mb) && mb > 0 ? Math.floor(mb * 1024 * 1024) : 0;

  const send = startSse(reply);
  const controller = new AbortController();
  request.raw.on('close', () => controller.abort());

  try {
    const result = await splitFile({
      input,
      output,
      chunkBytes,
      signal: controller.signal,
      onStart: (d) => send('start', d),
      onProgress: (d) => send('progress', d),
    });
    send('done', result);
  } catch (err) {
    send('error', { message: err.message });
  } finally {
    reply.raw.end();
  }
});

const port = Number(process.env.PORT) || 3000;
const host = '127.0.0.1';

try {
  await fastify.listen({ port, host });
  console.log(`mbox-converter running at http://${host}:${port}`);
} catch (err) {
  console.error(err);
  process.exit(1);
}

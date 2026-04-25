# mbox-converter

Stream-convert large mbox files (tens of GB) to **JSON Lines** or **plain text**, with optional attachment extraction. Runs locally as either a small web app or a CLI.

- Constant memory — bounded by the largest single message, not the file size.
- Works on 30–40 GB archives without buffering them in memory.
- One file in, one file out (NDJSON or text). Attachments go to a sidecar folder if enabled.
- Live progress (count, throughput, ETA) and a working cancel button.

## Requirements

- Node.js 20 or later (uses `node:util` `parseArgs` and modern stream APIs)

## Install

```bash
npm install
```

## Web app

Start the server, then open the page:

```bash
npm start
# -> mbox-converter running at http://127.0.0.1:3000
```

Paste an absolute path to your input mbox, an absolute path for the output file, pick a format, and hit **Convert**. The browser does **not** upload the file — the server reads it directly from disk, which is the only way this works at 30–40 GB.

Options in the UI:

- **Format** — `JSON Lines (.jsonl)` or `Plain text (.txt)`.
- **Extract all available metadata** — switches from the minimal record (`from`, `to`, `subject`, `date`, `body`) to the full record (adds `cc`, `bcc`, `replyTo`, `messageId`, `inReplyTo`, `references`, `priority`, raw `headers`, `html`, attachment metadata).
- **Save attachments to a sidecar folder** — writes each message's attachments to `<output-stem>-attachments/<message-index>/` next to the output file. Each output record gains an `attachments` field with relative `savedAs` paths.

The server listens on `127.0.0.1:3000` only. Override the port with `PORT=4000 npm start`.

## CLI

```bash
node cli.js -i archive.mbox -o archive.jsonl
node cli.js -i archive.mbox -o archive.txt -f text --full
node cli.js -i archive.mbox -o archive.jsonl --full --attachments
node cli.js -i archive.mbox -o archive.jsonl --attachments-dir /data/atts
```

Flags:

| Flag | Description |
| --- | --- |
| `-i, --input <path>` | Input mbox file (required) |
| `-o, --output <path>` | Output file path (required) |
| `-f, --format <fmt>` | `jsonl` (default) or `text` |
| `--full` | Include all available metadata |
| `--attachments` | Save attachments to `<output-stem>-attachments/` |
| `--attachments-dir <dir>` | Custom attachments directory (implies `--attachments`) |
| `-q, --quiet` | Suppress progress output |
| `-h, --help` | Show help |

Press `Ctrl+C` to cancel; the writer flushes cleanly and exits with code `130`.

## Output formats

### Minimal JSONL (default)

```json
{"from":"alice@example.com","to":"bob@example.com","subject":"Hello","date":"2023-04-10T12:00:00.000Z","body":"Hi Bob,\n..."}
```

When attachments are saved, an extra `attachments` array appears with `filename`, `contentType`, `size`, and `savedAs` (relative to the output file's directory).

### Full JSONL (`--full`)

Adds `cc`, `bcc`, `replyTo`, `messageId`, `inReplyTo`, `references`, `priority`, `headers` (raw `[{key, line}, ...]`), `html`, and richer `attachments` metadata. The attachment **bytes** are only written when `--attachments` is also set; otherwise only metadata is included.

### Plain text

One block per message: header lines, a blank line, the body, then a `--- END MESSAGE ---` separator.

## How it works

`parser.js` reads the mbox as `latin1` so every byte round-trips losslessly. It uses Node's `readline` over a 1 MiB read stream, finds the canonical `From ` line separators, and yields one raw RFC-822 message buffer at a time. Each message is parsed by [mailparser](https://nodemailer.com/extras/mailparser/), which handles MIME, multipart bodies, transfer encodings, and header charsets. The parsed record is serialized and written through a backpressure-aware stream.

The web UI talks to the server over Server-Sent Events for live progress; cancellation works by closing the `EventSource`, which the server detects via `request.raw.on('close')` and forwards through an `AbortSignal` into the conversion loop.

## Layout

```
.
├── cli.js              # CLI entry point
├── convert.js          # Shared conversion core
├── parser.js           # Streaming mbox reader
├── server.js           # Fastify HTTP + SSE server
├── public/
│   └── index.html      # Single-page UI
├── package.json
└── README.md
```

## License

MIT

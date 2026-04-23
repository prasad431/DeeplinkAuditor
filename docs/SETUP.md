# Setup

## Requirements

- Node.js 20 or newer
- local access to a browser-rendering dependency for `Hybrid` mode and binary exports
- permission to bind a local port, by default `127.0.0.1:3000`

## Tech stack reference

For the full stack summary, see:
- [Tech Stack](/Users/vssprasadm/Documents/ResearchProjects/DeeplinkAuditor/docs/TECH-STACK.md)

## Installation and local setup

### Base setup

1. Install `Node.js 20+`
2. Open this repository in a terminal
3. Run the app:

```bash
node server.js
```

This is enough for fetch-based tracing and the core UI.

### Hybrid tracing and export setup

For `Hybrid` mode, browser-observed continuation, `PDF`, `PNG Flow`, and `JPEG Flow`, make sure one of these is available:

- `puppeteer`
- `puppeteer-core` plus a local browser executable

If you use `puppeteer-core`, set a browser path if needed:

```bash
export PUPPETEER_EXECUTABLE_PATH="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
```

## Start the app

```bash
node server.js
```

By default the server runs on:
- `HOST=127.0.0.1`
- `PORT=3000`

You can override the port:

```bash
PORT=3202 node server.js
```

## First-run checklist

After startup:

1. Open [http://127.0.0.1:3000](http://127.0.0.1:3000)
2. Confirm the header no longer says `Backend unavailable`
3. Open [http://127.0.0.1:3000/api/health](http://127.0.0.1:3000/api/health)
4. If needed, verify `browserObserver.available` is `true` for Hybrid mode

## What the app serves

- `/` for the main tracing UI
- `/api/*` for the trace and export API
- `/fixtures` for deterministic local validation scenarios

## Local storage

Recent trace runs are stored in:
- [data/traces.json](/Users/vssprasadm/Documents/ResearchProjects/DeeplinkAuditor/data/traces.json)

The server creates that file automatically when needed.

## Bulk import setup notes

The file import workflow runs in the browser and does not require a separate backend service.

Supported import sources:
- `TXT`
- `CSV`
- `TSV`
- `HTML` or email-template markup
- `EML`
- `MSG`
- `JSON`
- `XML`
- `XLSX`
- best-effort `XLS`

For recommended file layouts, request descriptor examples, and review/selection behavior, see:
- [Bulk Upload Guide](/Users/vssprasadm/Documents/ResearchProjects/DeeplinkAuditor/docs/BULK-UPLOAD.md)

## Recommended verification

After startup:

```bash
curl -s http://127.0.0.1:3000/api/health
```

Then run:

```bash
npm run check
npm test
```

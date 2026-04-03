# Setup

## Requirements

- Node.js 20 or newer
- local access to a browser-rendering dependency for `Hybrid` mode and binary exports
- permission to bind a local port, by default `127.0.0.1:3000`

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

## What the app serves

- `/` for the main tracing UI
- `/api/*` for the trace and export API
- `/fixtures` for deterministic local validation scenarios

## Local storage

Recent trace runs are stored in:
- [data/traces.json](/Users/vssprasadm/Documents/ResearchProjects/DeeplinkAuditor/data/traces.json)

The server creates that file automatically when needed.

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

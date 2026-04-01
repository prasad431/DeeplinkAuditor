# Setup Guide

## Prerequisites

- macOS, Linux, or Windows with a modern Node.js runtime
- A browser environment for the UI
- Optional: Chrome or Chromium for Hybrid mode and binary exports

## Local install

This project can run in two levels:

1. Fetch-only mode
   You only need Node.js.
2. Hybrid mode
   You need Node.js plus a browser renderer.

From the project root:

```bash
npm install
```

If you want Hybrid mode, PDF exports, PNG Flow exports, or JPEG Flow exports and they are not already available on your machine, install Puppeteer:

```bash
npm install puppeteer
```

If you prefer `puppeteer-core`, make sure Chrome or Chromium is installed and set `PUPPETEER_EXECUTABLE_PATH` if needed.

## Start the app

```bash
npm start
```

Then open:

[http://127.0.0.1:3000](http://127.0.0.1:3000)

## Health check

You can verify capabilities with:

```bash
curl -s http://127.0.0.1:3000/api/health
```

Look for:

- `traceModes`
- `browserObserver.available`
- `exportFormats`

If `browserObserver.available` is `false`, the app still works in Fetch only mode, but browser-observed continuation and binary exports will be limited.

## Stored data

The app stores recent traces locally in:

- `data/traces.json`

That file is intentionally ignored by git. The repo only keeps:

- `data/.gitkeep`

## Custom semantic rules

If your organization uses proprietary redirect bridges or launch patterns:

1. Copy `semantic-rules.local.example.json`
2. Save it as `semantic-rules.local.json`
3. Add your match rules

Example:

```json
{
  "rules": [
    {
      "id": "partner-launch-bridge",
      "match": {
        "hostIncludesAny": ["partner.example.com"],
        "pathIncludesAny": ["/bridge", "/launcher"],
        "queryKeysAny": ["payload", "target", "redirect_url"]
      },
      "signals": ["Custom partner launch bridge"],
      "artifacts": ["Matched {ruleId} on {host}{path}"]
    }
  ]
}
```

## Validation

Run these before shipping changes:

```bash
npm run check
npm test
```

## Troubleshooting

If the UI looks stale after changes:

- hard refresh the browser
- restart `node server.js`

If exports fail:

- check `/api/health`
- confirm binary formats are marked available
- install `puppeteer` if needed

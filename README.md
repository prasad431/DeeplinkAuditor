# Deep Link Auditor

This project now includes a real tracing backend plus a single-page UI.

## What it does

- Fetches real `http` and `https` URLs from a local Node backend
- Records each server-side hop by handling redirects manually
- Inspects HTML responses for `meta refresh`, static JavaScript navigation, app schemes, and intent fallbacks
- In `Hybrid` mode, launches a local browser observer to catch post-load navigation after a `200` or `201` document response
- Captures request headers, response headers, query parameters, cookies, and response payload previews
- Uses generic deep-link pattern heuristics and browser-observed continuation instead of relying on vendor-specific URL logic
- Keeps those heuristics in a dedicated rules module so future navigation styles can be extended without rewriting the tracer
- Supports optional custom rules in `semantic-rules.local.json` for redirect conventions that are unique to your environment
- Stores recent trace runs locally and feeds them back into the UI automatically
- Supports both `Simple` and `Technical` views in one page

## Run it

1. Start the local server:

```bash
node server.js
```

2. Open [http://127.0.0.1:3000](http://127.0.0.1:3000)

3. Paste one URL per line, choose a device profile, pick a trace engine, and run a live trace.

Each line is treated as a separate input URL. The backend discovers the redirect chain and any
client-side navigation clues on its own. `Hybrid` mode is recommended because it combines the
HTTP tracer with a real browser observer for post-load navigation.

## Custom conventions

If your organization has proprietary redirect or navigation patterns, copy
`semantic-rules.local.example.json` to `semantic-rules.local.json` and add match rules there.
The tracer loads that file automatically, so you can teach it new conventions without changing the
tracer code.

## API

- `GET /api/health`
- `GET /api/traces`
- `POST /api/trace` with `{ "urls": ["https://example.com"], "deviceProfile": "ios", "traceMode": "hybrid" }`
- `DELETE /api/traces`

## Validation

```bash
npm run check
npm test
```

## Important limitation

This backend now traces network hops and can also watch a local browser continue navigating after
the first successful document response. That is much stronger than status-code-only tracing, but it
still cannot prove that a native mobile app truly opened on a real device. For confirmed on-device
handoff success, you would still need mobile instrumentation or a browser/device automation layer.

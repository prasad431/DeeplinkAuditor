# Deep Link Auditor

Deep Link Auditor is a local deep-link tracing workspace for redirect analysis, browser continuation, export generation, and verification checks.

It combines:
- a Node.js tracing backend
- a browser observer for post-load continuation
- a single-page enterprise UI for technical and non-technical users
- deterministic fixture routes for local validation

## Core capabilities

- traces `301`, `302`, `303`, `307`, and `308`
- keeps tracing after `200 OK` and `201 Created` when the browser continues navigating
- captures browser-side continuation such as history changes, form submits, link clicks, and app-handoff attempts
- records request headers, response headers, query parameters, cookies, and response payload previews
- imports deep links from `TXT`, `CSV`, `TSV`, `HTML/email templates`, `EML`, `MSG`, `JSON`, `XML`, `XLSX`, and best-effort `XLS`
- decodes multipart email exports, including quoted-printable and base64 `.eml` bodies, before link extraction
- supports best-effort native Outlook `.msg` extraction and flags encrypted spreadsheets for conversion instead of failing silently
- lets users review extracted links and run single or multi-select trace batches
- detects common deep-link patterns, redirect wrappers, app-store/play-store outcomes, and verification files
- exports traces as `HTML`, `PDF`, `Document`, `PNG Flow`, and `JPEG Flow`
- provides a regulated-product enterprise UI theme for investigation work

## Tech stack

- `Node.js` for the local HTTP server, trace engine, export flow, and test runner
- native `fetch`, `AbortSignal`, and `Response` APIs for HTTP tracing
- `Puppeteer` or `puppeteer-core` for Hybrid browser observation and binary exports
- vanilla `HTML`, `CSS`, and `JavaScript` for the single-page UI
- browser file APIs like `TextDecoder`, `Blob`, and `DecompressionStream` for bulk import parsing
- local JSON storage in [data/traces.json](/Users/vssprasadm/Documents/ResearchProjects/DeeplinkAuditor/data/traces.json)

## Run locally

```bash
node server.js
```

Open:
- [http://127.0.0.1:3000](http://127.0.0.1:3000)
- [http://127.0.0.1:3000/fixtures](http://127.0.0.1:3000/fixtures)

## Validation

```bash
npm run check
npm test
```

## Documentation

- [Setup](/Users/vssprasadm/Documents/ResearchProjects/DeeplinkAuditor/docs/SETUP.md)
- [Tech Stack](/Users/vssprasadm/Documents/ResearchProjects/DeeplinkAuditor/docs/TECH-STACK.md)
- [Usage](/Users/vssprasadm/Documents/ResearchProjects/DeeplinkAuditor/docs/USAGE.md)
- [Bulk Upload](/Users/vssprasadm/Documents/ResearchProjects/DeeplinkAuditor/docs/BULK-UPLOAD.md)
- [Architecture](/Users/vssprasadm/Documents/ResearchProjects/DeeplinkAuditor/docs/ARCHITECTURE.md)
- [API](/Users/vssprasadm/Documents/ResearchProjects/DeeplinkAuditor/docs/API.md)
- [Enterprise UI](/Users/vssprasadm/Documents/ResearchProjects/DeeplinkAuditor/docs/UI.md)
- [Validation Guide](/Users/vssprasadm/Documents/ResearchProjects/DeeplinkAuditor/docs/VALIDATION.md)

## Important limitation

The tracer can prove web-observable navigation and browser-side continuation, but it still cannot prove that a native mobile app actually opened on a physical device. For confirmed device-level app opens, you still need mobile instrumentation or device automation.

Highly proprietary or heavily obfuscated redirect logic can still be observed only on a best-effort basis. Service-worker-driven, worker-only, or deeply obfuscated client-side flows may produce strong evidence and signals without always yielding a complete deterministic hop reconstruction.

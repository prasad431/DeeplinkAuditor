# Tech Stack

## Runtime and backend

- `Node.js 20+`
  Used for the local server, trace execution, export generation, fixture lab, and tests.
- built-in Node modules
  The project uses `http`, `fs/promises`, `path`, `crypto`, and `perf_hooks` instead of a framework server.
- native web APIs in Node
  The tracer relies on `fetch`, `Response`, and `AbortSignal.timeout`.

## Browser observation

- `puppeteer` or `puppeteer-core`
  Used for Hybrid tracing, browser-observed continuation, and binary export rendering.

If you use `puppeteer-core`, the app needs a browser executable. It will look for:
- `PUPPETEER_EXECUTABLE_PATH`
- Chrome / Chromium / Edge in common system locations

## Frontend

- plain `HTML`
- plain `CSS`
- plain `JavaScript`

There is no frontend framework or build step. The UI is served directly from:
- [index.html](/Users/vssprasadm/Documents/ResearchProjects/DeeplinkAuditor/index.html)
- [app.js](/Users/vssprasadm/Documents/ResearchProjects/DeeplinkAuditor/app.js)
- [styles.css](/Users/vssprasadm/Documents/ResearchProjects/DeeplinkAuditor/styles.css)
- [bulk-import.js](/Users/vssprasadm/Documents/ResearchProjects/DeeplinkAuditor/bulk-import.js)

## Bulk import parsing

The file import workflow uses browser-side parsing with:
- `TextDecoder` for text and best-effort legacy spreadsheet decoding
- `Blob` and `DecompressionStream` for `XLSX` zip entry inspection
- regex-based extraction for URLs, request descriptors, and email-template links after optional multipart email decoding

Supported intake formats:
- `TXT`
- `CSV`
- `TSV`
- `HTML`
- `EML`
  Supports multipart email bodies with quoted-printable and base64 decoding before link extraction.
- `MSG`
  Uses best-effort binary text extraction for native Outlook message files.
- `JSON`
- `XML`
- `XLSX`
- best-effort `XLS`

## Storage

- local JSON file storage at [data/traces.json](/Users/vssprasadm/Documents/ResearchProjects/DeeplinkAuditor/data/traces.json)

This keeps recent trace runs on the local machine without requiring an external database.

## Testing

- built-in Node test runner via `node --test`
- syntax validation via `node --check`

Test files:
- [tests/tracer.test.js](/Users/vssprasadm/Documents/ResearchProjects/DeeplinkAuditor/tests/tracer.test.js)
- [tests/fixtures.test.js](/Users/vssprasadm/Documents/ResearchProjects/DeeplinkAuditor/tests/fixtures.test.js)
- [tests/exporter.test.js](/Users/vssprasadm/Documents/ResearchProjects/DeeplinkAuditor/tests/exporter.test.js)
- [tests/bulk-import.test.js](/Users/vssprasadm/Documents/ResearchProjects/DeeplinkAuditor/tests/bulk-import.test.js)

# API Reference

## Base URL

Local server:

- [http://127.0.0.1:3000](http://127.0.0.1:3000)

## `GET /api/health`

Returns server and capability information.

Example:

```bash
curl -s http://127.0.0.1:3000/api/health
```

Response includes:

- `deviceProfiles`
- `traceModes`
- `browserObserver`
- `exportFormats`

## `GET /api/traces`

Returns locally stored traces.

Example:

```bash
curl -s http://127.0.0.1:3000/api/traces
```

## `DELETE /api/traces`

Clears the local trace store.

Example:

```bash
curl -X DELETE http://127.0.0.1:3000/api/traces
```

## `GET /api/fixtures`

Returns the local deterministic validation scenarios exposed by the built-in fixture lab.

Example:

```bash
curl -s http://127.0.0.1:3000/api/fixtures
```

## `POST /api/trace`

Runs one or more traces.

Request body:

```json
{
  "urls": [
    "https://example.com/deeplink",
    "https://example.com/redirect"
  ],
  "deviceProfile": "ios",
  "traceMode": "hybrid"
}
```

Example:

```bash
curl -s http://127.0.0.1:3000/api/trace \
  -H "Content-Type: application/json" \
  -d '{
    "urls": [
      "https://example.com/deeplink"
    ],
    "deviceProfile": "ios",
    "traceMode": "hybrid"
  }'
```

Rules:

- `urls` can be an array or a newline-delimited string
- maximum 25 URLs per request
- supported `deviceProfile` values:
  - `ios`
  - `android`
  - `desktop`
- supported `traceMode` values:
  - `hybrid`
  - `fetch`

## `POST /api/export`

Exports one stored trace.

Request body:

```json
{
  "traceId": "trace-123",
  "format": "html"
}
```

Example:

```bash
curl -X POST http://127.0.0.1:3000/api/export \
  -H "Content-Type: application/json" \
  -d '{
    "traceId": "trace-123",
    "format": "pdf"
  }' \
  --output deep-link-trace.pdf
```

Supported formats:

- `html`
- `pdf`
- `doc`
- `png`
- `jpeg`

Notes:

- `document` and `word` normalize to `doc`
- `jpg` normalizes to `jpeg`
- `pdf`, `png`, and `jpeg` require browser renderer support

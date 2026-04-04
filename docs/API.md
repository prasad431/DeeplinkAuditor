# API

## Health

### `GET /api/health`

Returns:
- server status
- device profiles
- trace modes
- browser observer capability
- export formats
- bulk import capability summary

Example:

```bash
curl -s http://127.0.0.1:3000/api/health
```

## Trace storage

### `GET /api/traces`

Returns the locally stored trace sessions.

### `DELETE /api/traces`

Clears stored trace sessions.

## Trace execution

### `POST /api/trace`

Request body:

```json
{
  "urls": [
    "https://example.com/open?target=account",
    "POST https://example.com/start || channel=email&campaign=spring"
  ],
  "deviceProfile": "ios",
  "traceMode": "hybrid",
  "enableVerificationChecks": true,
  "verificationExpectations": {
    "appleAppIds": ["ABCDE12345.com.example.iosapp"],
    "androidPackages": ["com.example.androidapp"]
  }
}
```

Notes:
- `urls` accepts plain URLs, request descriptor strings, or line-split input from the UI
- maximum batch size is `100`
- supported `deviceProfile` values come from `/api/health`
- supported `traceMode` values are `hybrid` and `fetch`
- browser-side bulk upload review produces these same `urls` values before they are posted to `/api/trace`

If you need the accepted bulk-upload source formats and examples, see:
- [Bulk Upload Guide](/Users/vssprasadm/Documents/ResearchProjects/DeeplinkAuditor/docs/BULK-UPLOAD.md)

Example:

```bash
curl -s http://127.0.0.1:3000/api/trace \
  -H 'Content-Type: application/json' \
  -d '{
    "urls":["https://example.com/open?target=account"],
    "deviceProfile":"ios",
    "traceMode":"hybrid"
  }'
```

## Export

### `POST /api/export`

Request body:

```json
{
  "traceId": "trace-session-id",
  "format": "html"
}
```

Supported `format` values:
- `html`
- `pdf`
- `doc`
- `png`
- `jpeg`

Aliases:
- `document` -> `doc`
- `word` -> `doc`
- `jpg` -> `jpeg`

The export response is returned as a download attachment.

## Fixtures

### `GET /api/fixtures`

Returns the deterministic local validation scenarios and expected outcomes used by the fixture lab.

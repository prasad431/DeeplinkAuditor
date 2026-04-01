# Examples And Demo Scenarios

## Example 1: A starting URL returns `200`, but the journey is not over

Input:

```text
https://mobile-app.example.com/mobile/app/manage-income/index.html?utm_source=email
```

What to look for:

- Summary
- Immediate next destination
- Timeline
- Browser behavior

Expected interpretation:

- the first `200 OK` page may only be a deep-link landing page
- browser continuation may move the user to a different endpoint after load

## Example 2: Click-tracking URL

Input:

```text
https://links.example.com/click?id=abc123
```

What to look for:

- redirect chain
- query parameter propagation
- cookie updates
- latest observed destination

## Example 3: Intent fallback

Input:

```text
https://links.example.com/deeplink?target=intent
```

What to look for:

- intent URL target
- browser fallback extraction
- app handoff clues

## Example 4: Store link

Input:

```text
https://play.google.com/store/apps/details?id=com.example.app
```

or

```text
https://apps.apple.com/us/app/example-app/id123456789
```

What to look for:

- whether the destination stayed on the web
- whether a later app or store handoff was attempted

## Example curl demo

Run a trace:

```bash
curl -s http://127.0.0.1:3000/api/trace \
  -H "Content-Type: application/json" \
  -d '{
    "urls": [
      "https://example.com/start"
    ],
    "deviceProfile": "ios",
    "traceMode": "hybrid"
  }'
```

Export the latest stored trace after you get its `traceId`:

```bash
curl -X POST http://127.0.0.1:3000/api/export \
  -H "Content-Type: application/json" \
  -d '{
    "traceId": "trace-123",
    "format": "html"
  }' \
  --output trace-report.html
```

## Demo checklist for a new user

1. Paste one URL
2. Run it in `Hybrid`
3. Open `Summary`
4. Confirm the immediate next destination
5. Open `Timeline`
6. Confirm the hop path
7. Open `Browser behavior`
8. Review post-load continuation
9. Open `Headers and cookies`
10. Review query parameters and cookie updates

## What to explain during a demo

- a hop is a visited destination, not every captured event
- a `200` does not always mean the journey is over
- browser continuation can matter as much as HTTP redirects
- cookie updates are evidence, not hops
- exports can provide both business-friendly and technical views

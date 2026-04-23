# Validation Guide

Use this guide when you want to validate the current branch locally before testing against live URLs.

Related docs:
- [Setup](/Users/vssprasadm/Documents/ResearchProjects/DeeplinkAuditor/docs/SETUP.md)
- [Usage](/Users/vssprasadm/Documents/ResearchProjects/DeeplinkAuditor/docs/USAGE.md)
- [Architecture](/Users/vssprasadm/Documents/ResearchProjects/DeeplinkAuditor/docs/ARCHITECTURE.md)
- [API](/Users/vssprasadm/Documents/ResearchProjects/DeeplinkAuditor/docs/API.md)
- [Enterprise UI](/Users/vssprasadm/Documents/ResearchProjects/DeeplinkAuditor/docs/UI.md)

All scenarios below assume the local server is running with verification checks enabled, which is
the default for `/api/trace`. For the fixture pack only, the tracer also allows localhost
verification probes over `http://127.0.0.1:3000` so you can validate the Apple/Android well-known
file logic without standing up local TLS.

## Start the app

```bash
npm start
```

Open:

- [http://127.0.0.1:3000](http://127.0.0.1:3000)
- [http://127.0.0.1:3000/fixtures](http://127.0.0.1:3000/fixtures)

The `/fixtures` page gives you deterministic local starting URLs plus the expected hop path for each scenario.

## Local deterministic validation pack

Use these scenarios first because they do not depend on a third-party service changing behavior.

### Bulk import validation

Use the sample bulk-import files in:
- [/Users/vssprasadm/Documents/ResearchProjects/DeeplinkAuditor/fixtures/import](/Users/vssprasadm/Documents/ResearchProjects/DeeplinkAuditor/fixtures/import)

Recommended validation set:
- [sample-links.txt](/Users/vssprasadm/Documents/ResearchProjects/DeeplinkAuditor/fixtures/import/sample-links.txt)
- [sample-email.eml](/Users/vssprasadm/Documents/ResearchProjects/DeeplinkAuditor/fixtures/import/sample-email.eml)
- [sample-outlook.msg](/Users/vssprasadm/Documents/ResearchProjects/DeeplinkAuditor/fixtures/import/sample-outlook.msg)
- [protected-workbook.xlsx](/Users/vssprasadm/Documents/ResearchProjects/DeeplinkAuditor/fixtures/import/protected-workbook.xlsx)

What to verify:
- `sample-links.txt`
  3 extracted requests appear, including one `POST` descriptor.
- `sample-email.eml`
  decoded links appear without quoted-printable fragments like `=3D`.
- `sample-outlook.msg`
  1 extracted URL appears from best-effort Outlook parsing.
- `protected-workbook.xlsx`
  a visible file-level issue tells the user to convert the workbook before import.

This validation confirms:
- single-file and multi-file import still work
- `.eml` and `.msg` extraction paths are active
- encrypted spreadsheet failures are visible and actionable instead of silent

### 1. POST-started redirect chain

Starting request descriptor:

```text
POST http://127.0.0.1:3000/fixtures/start/post-preserve || entry=alpha&step=one
```

Use:

- `Fetch only`

Expected hop path:

1. `/fixtures/start/post-preserve`
2. `/fixtures/post-preserve/intermediate?from=307`
3. `/fixtures/final/post-complete?source=303`

What to verify:

- the trace accepts a POST-started input in the main composer
- `Initial method` is `POST`
- the 307 follow-up preserves the original payload
- the 303 follow-up becomes a `GET`

### 2. 200 page continues after load

Starting URL:

```text
http://127.0.0.1:3000/fixtures/start/landing-200
```

Use:

- `Hybrid`

Expected hop path:

1. `/fixtures/start/landing-200`
2. `/fixtures/secure/manage-income`
3. `/fixtures/sso-redirect/app-entry-point?...`
4. `/fixtures/web-auth/signin/authenticate?appId=WBA`

What to verify:

- the first `200` is not treated as the final destination
- `Immediate next destination` is `/fixtures/secure/manage-income`
- browser cookie activity includes `deeplinkcampaign`
- the cookie write is shown as evidence, not as an extra hop

### 3. 201 response continues after load

Starting URL:

```text
http://127.0.0.1:3000/fixtures/start/created-201
```

Use:

- `Hybrid`

Expected hop path:

1. `/fixtures/start/created-201`
2. `/fixtures/created-next?from=created`

What to verify:

- the trace captures a `201 Created document response`
- the browser continues after the `201`
- hop count is `2`

### 4. Redirect gateway with query params and cookies

Starting URL:

```text
http://127.0.0.1:3000/fixtures/start/click-redirect?campaign=spring
```

Use:

- `Fetch only` or `Hybrid`

Expected hop path:

1. `/fixtures/start/click-redirect?campaign=spring`
2. `/fixtures/landing/app-route?campaign=spring`
3. `/fixtures/final/account?campaign=spring`

What to verify:

- the `campaign` query parameter is preserved
- `redirect_session` appears as a server-set cookie
- `account_state` appears later in the flow
- the meta refresh is visible as supporting evidence

### 5. HTTP Refresh header continuation

Starting URL:

```text
http://127.0.0.1:3000/fixtures/start/refresh-header
```

Use:

- `Fetch only`

Expected hop path:

1. `/fixtures/start/refresh-header`
2. `/fixtures/refresh-target?from=header`

What to verify:

- the trace records `HTTP refresh header`
- the refresh target is the next hop even though the first response is `200`
- the Refresh target also appears in supporting evidence

### 6. Intent fallback

Starting URL:

```text
http://127.0.0.1:3000/fixtures/start/intent
```

Use:

- `Fetch only`

Expected hop path:

1. `/fixtures/start/intent`
2. `/fixtures/store-fallback?source=intent`

What to verify:

- signals mention an intent URL target
- the browser fallback URL is extracted
- the fallback URL becomes the next hop

### 7. 307 and 308 redirect coverage

Starting URLs:

```text
http://127.0.0.1:3000/fixtures/start/redirect-307
http://127.0.0.1:3000/fixtures/start/redirect-308
```

Use:

- `Fetch only`

Expected behavior:

- the tracer follows both redirect types
- the redirecting source endpoint is still counted as a hop

### 8. Form submission after load

Starting URL:

```text
http://127.0.0.1:3000/fixtures/start/form-submit
```

Use:

- `Hybrid`

Expected hop path:

1. `/fixtures/start/form-submit`
2. `/fixtures/form-result?step=submitted&channel=form`

What to verify:

- Browser behavior includes `Browser Form Submission`
- the submitted URL becomes the next hop

### 9. Window open navigation

Starting URL:

```text
http://127.0.0.1:3000/fixtures/start/window-open
```

Use:

- `Hybrid`

Expected hop path:

1. `/fixtures/start/window-open`
2. `/fixtures/window-target?from=open`

What to verify:

- Browser behavior includes `Browser Window Open`
- the opened target becomes the next hop

### 10. Iframe bridge drives top-window continuation

Starting URL:

```text
http://127.0.0.1:3000/fixtures/start/iframe-bridge
```

Use:

- `Hybrid`

Expected hop path:

1. `/fixtures/start/iframe-bridge`
2. `/fixtures/iframe-complete?from=iframe`

What to verify:

- Browser behavior shows iframe navigation evidence
- the iframe route does not create its own extra hop
- the final top-window page becomes the next hop

### 11. postMessage bridge continuation

Starting URL:

```text
http://127.0.0.1:3000/fixtures/start/postmessage-bridge
```

Use:

- `Hybrid`

Expected hop path:

1. `/fixtures/start/postmessage-bridge`
2. `/fixtures/postmessage-final?from=message`

What to verify:

- Browser behavior shows `Browser Message Bridge`
- the message event does not create its own extra hop
- the top-window destination becomes the next hop

### 12. Service-worker-assisted continuation clue

Starting URL:

```text
http://127.0.0.1:3000/fixtures/start/service-worker-bridge
```

Use:

- `Hybrid`

Expected hop path:

1. `/fixtures/start/service-worker-bridge`
2. `/fixtures/service-worker-final?from=sw`

What to verify:

- Browser behavior shows `Browser Service Worker`
- if the service worker finishes in time, the follow-up destination appears as the next hop
- even if timing varies, the service-worker activity still appears as supporting evidence

### 13. Play Store handoff

Starting URL:

```text
http://127.0.0.1:3000/fixtures/start/play-store-handoff
```

Use:

- `Fetch only`

Expected hop path:

1. `/fixtures/start/play-store-handoff`
2. `market://details?id=com.example.app`

What to verify:

- verdict is `Store destination detected`
- final hop type is `play-store-target`

### 14. App Store handoff

Starting URL:

```text
http://127.0.0.1:3000/fixtures/start/app-store-handoff
```

Use:

- `Fetch only`

Expected hop path:

1. `/fixtures/start/app-store-handoff`
2. `itms-apps://apps.apple.com/us/app/example-app/id123456789`

What to verify:

- verdict is `Store destination detected`
- final hop type is `app-store-target`

### 15. Universal-link verification files

Starting URL:

```text
http://127.0.0.1:3000/fixtures/start/verification-checks
```

Use:

- `Fetch only`

What to verify:

- the technical panel shows Apple universal-link verification
- the technical panel shows Android app-link verification
- these checks appear as supporting evidence, not as hops
- if you fill `Expected Apple app IDs` or `Expected Android packages` before tracing, the
  verification panel should call out exact identifier matches

### 16. Provider wrapper host semantics

Provider-branded hosts such as:

- Branch
- AppsFlyer OneLink
- Firebase Dynamic Links
- Adjust
- Kochava-style smart links

cannot be reproduced faithfully on `127.0.0.1`, because the semantic detection depends partly on the real host pattern.

Use:

```bash
npm test
```

What to verify:

- semantic-provider tests pass
- the project recognizes provider hosts and store destinations before you try the same style in the live UI

## Programmatic validation

List the local validation scenarios:

```bash
curl -s http://127.0.0.1:3000/api/fixtures
```

Run the automated regression suite:

```bash
npm run check
npm test
```

## Live conditional redirect matrix

After the local fixture pack passes, use your real deep-link URLs with this matrix so you can spot
behavior that only appears under production conditions.

### Recommended dimensions

- Device context: `iOS Safari`, `Android Chrome`, `Desktop Chrome`
- Trace engine: `Hybrid`, then `Fetch only` for comparison
- Session state: clean cookies, existing cookies, logged-in cookies if available
- Entry shape: direct deep link, click-tracking wrapper, store handoff, branded app-route landing
- Campaign state: with and without tracking parameters
- Auth state: signed out, partially authenticated, fully authenticated
- Browser conditions: default, popup-blocking sensitive paths, consent-required paths

### What to compare each time

- immediate next destination vs latest observed destination
- hop count vs browser evidence count
- server-set cookies vs browser-written cookies
- query parameters preserved, dropped, or transformed
- whether the result changes by device, cookie state, or auth state

## Live validation after local checks

After the local pack looks correct, run the same UI against your live URLs in `Hybrid` mode.

Recommended live validation categories:

- direct mobile landing pages that return `200`
- temporary or permanent `307/308` redirects
- click-tracking links that issue `302`
- redirect bridges that include nested `resumeUrl`, `target`, or `next` parameters
- pages that use form submission or `window.open` after load
- store destinations
- provider-wrapped links such as Branch, AppsFlyer OneLink, Firebase Dynamic Links, or Adjust-style wrappers

## Suggested review checklist

For each trace, confirm:

1. the hop count matches visited destinations only
2. the immediate next destination is correct
3. redirecting source endpoints are included as hops
4. cookie updates appear as evidence, not hops
5. query parameters are captured in the right hop
6. the verdict matches the actual journey outcome

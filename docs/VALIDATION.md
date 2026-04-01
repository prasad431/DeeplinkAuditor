# Validation Guide

Use this guide when you want to validate the current branch locally before testing against live URLs.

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

### 1. 200 page continues after load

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

### 2. 201 response continues after load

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

### 3. Redirect gateway with query params and cookies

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

### 4. Intent fallback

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

### 5. 307 and 308 redirect coverage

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

### 6. Form submission after load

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

### 7. Window open navigation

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

### 8. Play Store handoff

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

### 9. App Store handoff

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

### 10. Provider wrapper host semantics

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

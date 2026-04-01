# Usage Guide

## Standard workflow

1. Open the app at [http://127.0.0.1:3000](http://127.0.0.1:3000)
2. Optional before live testing: open [http://127.0.0.1:3000/fixtures](http://127.0.0.1:3000/fixtures) for deterministic local validation URLs
3. Paste one starting URL per line
4. Choose a device profile
5. Choose a trace engine
6. Run the trace
7. Open a session card
8. Review Summary, Timeline, Browser behavior, and Headers and cookies

## Input rules

- Each line is treated as its own independent starting URL
- Do not paste prebuilt hop lists unless you intentionally want each line treated as a separate session
- Deep links, click-tracking URLs, tiny URLs, redirect bridges, app-route landing pages, and store links are all valid inputs

## Device profiles

- `iOS Safari`
- `Android Chrome`
- `Desktop Chrome`

These primarily affect the request profile and browser observer context.

## Trace engines

### Hybrid

Recommended when you need the full journey.

Hybrid combines:

- fetch tracing
- static response inspection
- browser-observed continuation after successful loads

Use this when a `200 OK` or `201 Created` page may still keep navigating.

### Fetch only

Use this when you only want:

- server-side redirects
- static HTML clues
- headers, cookies, and query data from fetch tracing

## What counts as a hop

This project uses a strict hop definition:

- A hop is a visited destination or endpoint in the journey
- The starting URL is hop 1
- A redirecting source endpoint is a hop because it actually answered and triggered the next step
- A loaded document URL is a hop
- A committed client-side destination is a hop
- An app or custom-scheme destination can be a hop

These are not hops:

- cookie writes
- cookie deletions
- headers by themselves
- query parameters by themselves
- duplicate observations for the same destination
- technical evidence that did not move the journey to a new destination

## How to read the UI

### Summary

Use this to understand:

- likely user outcome
- immediate next destination
- latest observed destination
- journey coverage

### Timeline

Use this to read the visited path in order.

The timeline is destination-centered. It should answer:

- where the journey started
- which endpoint actually redirected next
- where the browser finally landed or handed off

### Browser behavior

Use this when the page kept moving after a successful load.

This section is where you will find:

- post-load browser continuation
- committed browser URL
- client-side cookie activity
- supporting browser observations that are not top-level hops

### Headers and cookies

Use this to inspect:

- request profile defaults
- session cookie jar
- observed cookie updates
- URL detail breakdowns

## Interpreting common outcomes

### First page returned `200`, but journey still continued

This usually means the first successful page was a landing page or redirect bridge. Check:

- Timeline
- Browser behavior

### Browser committed one URL, but later browser activity mentioned another URL

Treat those as different signals:

- `Committed browser URL` is the last visible top-level committed page
- `Latest observed destination` may reflect later browser-side document activity

### Cookie activity is visible but not shown as a hop

That is expected.

Cookie updates are supporting evidence, not destination changes.

## Exports

The UI can export:

- `HTML`
- `PDF`
- `Document`
- `PNG Flow`
- `JPEG Flow`

Document-style exports include the full technical appendix.

Flow-style exports focus on the journey structure and important metadata.

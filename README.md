# Deep Link Auditor

Deep Link Auditor is a local tracing workbench for mobile deep links, click-tracking URLs, redirect bridges, app-launch landing pages, and browser continuation after `200` or `201` responses.

It combines:

- a fetch-based tracer for server-side redirects and static page clues
- an optional browser observer for post-load navigation and client-side cookie activity
- a single-page UI for both beginner and technical audiences
- export support for HTML, PDF, Document, PNG Flow, and JPEG Flow

## What this project is for

Use this project when you need to answer questions like:

- Where did this deep link actually go?
- Did the journey stop at the first `200 OK`, or did the browser keep moving?
- Which endpoint really triggered the next redirect?
- Which query parameters, headers, and cookie changes were involved?
- Did the page attempt an app handoff, store handoff, or browser fallback?

## Core capabilities

- Manual redirect tracing for `301`, `302`, `303`, `307`, and `308`
- Static inspection of HTML for `meta refresh`, JavaScript navigation, app targets, and intent fallbacks
- Optional browser-observed continuation after successful document loads
- Generic semantic rules for deep-link style URLs, redirect bridges, and wrapped destinations
- Local trace storage in `data/traces.json`
- Focused exports plus full technical appendix exports

## Quick start

1. Install a modern Node.js runtime with built-in `fetch`.
2. Optional but recommended for Hybrid mode: install `puppeteer`.
3. Start the local server:

```bash
npm start
```

4. Open [http://127.0.0.1:3000](http://127.0.0.1:3000)
5. Paste one starting URL per line.
6. Choose a device profile and trace engine.
7. Run the trace and inspect the results.

For deterministic local validation, open:

- [http://127.0.0.1:3000/fixtures](http://127.0.0.1:3000/fixtures)

## Documentation

- [Setup guide](/Users/vssprasadm/Documents/ResearchProjects/DeeplinkAuditor/docs/SETUP.md)
- [Usage guide](/Users/vssprasadm/Documents/ResearchProjects/DeeplinkAuditor/docs/USAGE.md)
- [Validation guide](/Users/vssprasadm/Documents/ResearchProjects/DeeplinkAuditor/docs/VALIDATION.md)
- [Architecture and technologies](/Users/vssprasadm/Documents/ResearchProjects/DeeplinkAuditor/docs/ARCHITECTURE.md)
- [API reference](/Users/vssprasadm/Documents/ResearchProjects/DeeplinkAuditor/docs/API.md)
- [Examples and demos](/Users/vssprasadm/Documents/ResearchProjects/DeeplinkAuditor/docs/EXAMPLES.md)

## Validation

```bash
npm run check
npm test
```

## Important limitation

This project can prove:

- what the HTTP layer returned
- what the browser loaded
- what the browser attempted after load
- what cookie and query changes were observed

It cannot prove that a native app truly opened on a physical device. App handoff is reported as an observed attempt unless you add real device instrumentation outside this project.

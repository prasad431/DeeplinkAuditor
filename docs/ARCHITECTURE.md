# Architecture

## Overview

The project has four main layers:

1. request handling and storage
2. trace execution
3. browser observation and export rendering
4. enterprise UI presentation and bulk import review

## Runtime stack

- `Node.js` runtime
- native Node HTTP server
- native `fetch`-based tracing
- optional `Puppeteer` / `puppeteer-core` browser automation
- framework-free frontend with plain `HTML`, `CSS`, and `JavaScript`
- local JSON file persistence

## Main modules

### HTTP server

- [server.js](/Users/vssprasadm/Documents/ResearchProjects/DeeplinkAuditor/server.js)

Responsibilities:
- serves static UI files
- exposes trace, export, health, and fixture endpoints
- stores recent traces in [data/traces.json](/Users/vssprasadm/Documents/ResearchProjects/DeeplinkAuditor/data/traces.json)

### Trace engine

- [tracer.js](/Users/vssprasadm/Documents/ResearchProjects/DeeplinkAuditor/tracer.js)

Responsibilities:
- follows HTTP redirects manually
- inspects successful responses for continuation clues
- normalizes hop and journey events
- runs verification checks
- builds the trace result model consumed by the UI

### Browser observer

- [browser-observer.js](/Users/vssprasadm/Documents/ResearchProjects/DeeplinkAuditor/browser-observer.js)

Responsibilities:
- watches client-side continuation after the first document response
- records browser navigation evidence
- records cookie-write activity
- detects app-handoff attempts and related browser-only signals

### Semantic rules

- [semantic-rules.js](/Users/vssprasadm/Documents/ResearchProjects/DeeplinkAuditor/semantic-rules.js)
- [semantic-rules.local.example.json](/Users/vssprasadm/Documents/ResearchProjects/DeeplinkAuditor/semantic-rules.local.example.json)

Responsibilities:
- classify redirect/deep-link styles generically
- support local extensions without editing the tracer core

### Export engine

- [exporter.js](/Users/vssprasadm/Documents/ResearchProjects/DeeplinkAuditor/exporter.js)

Responsibilities:
- builds export models
- renders full report exports
- renders hierarchy-style image exports

### Fixture lab

- [fixtures.js](/Users/vssprasadm/Documents/ResearchProjects/DeeplinkAuditor/fixtures.js)

Responsibilities:
- deterministic local redirect scenarios
- validation routes for redirect, browser, store, and verification behavior

### Enterprise UI

- [index.html](/Users/vssprasadm/Documents/ResearchProjects/DeeplinkAuditor/index.html)
- [bulk-import.js](/Users/vssprasadm/Documents/ResearchProjects/DeeplinkAuditor/bulk-import.js)
- [app.js](/Users/vssprasadm/Documents/ResearchProjects/DeeplinkAuditor/app.js)
- [styles.css](/Users/vssprasadm/Documents/ResearchProjects/DeeplinkAuditor/styles.css)

Responsibilities:
- command deck and trace composer
- file parsing and extracted-link review for bulk upload workflows
- session rail and results overview
- detail canvas for summary, timeline, browser, and technical evidence
- export controls
- enterprise theme, contrast, and layout behavior

## Data flow

1. The UI accepts manual request descriptors or imported files and builds a reviewed request list.
2. The UI submits URLs or request descriptors to `/api/trace`.
3. The server calls the tracer.
4. The tracer performs fetch-based tracing and optionally browser observation.
5. The result is normalized and stored.
6. The UI reloads sessions from `/api/traces`.
7. Exports are generated on demand through `/api/export`.

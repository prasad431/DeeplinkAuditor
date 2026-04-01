# Architecture And Technologies

## Technology stack

- Node.js backend
- Native `http` server in `server.js`
- Native `fetch` for manual HTTP tracing
- Puppeteer or Puppeteer Core for browser observation
- Plain HTML, CSS, and JavaScript single-page UI
- JSON file storage for saved traces

## Main modules

### [server.js](/Users/vssprasadm/Documents/ResearchProjects/DeeplinkAuditor/server.js)

Responsibilities:

- serves the SPA
- exposes the API
- reads and writes stored traces
- handles export downloads

### [tracer.js](/Users/vssprasadm/Documents/ResearchProjects/DeeplinkAuditor/tracer.js)

Responsibilities:

- fetch-based trace execution
- manual redirect handling
- HTML inspection for meta refresh and JavaScript navigation
- cookie jar management
- trace aggregation and verdict generation
- hybrid merge with browser observation

### [browser-observer.js](/Users/vssprasadm/Documents/ResearchProjects/DeeplinkAuditor/browser-observer.js)

Responsibilities:

- launches the browser observer
- instruments browser-side navigation activity
- records top-level document requests and responses
- captures browser cookie writes and deletes
- reports browser-observed continuation after load

### [semantic-rules.js](/Users/vssprasadm/Documents/ResearchProjects/DeeplinkAuditor/semantic-rules.js)

Responsibilities:

- generic pattern detection for deep-link style URLs
- wrapped destination detection
- custom local rule loading

### [exporter.js](/Users/vssprasadm/Documents/ResearchProjects/DeeplinkAuditor/exporter.js)

Responsibilities:

- HTML, PDF, Document, PNG, and JPEG exports
- focused redirect/query/cookie summaries
- full technical appendix exports

### [app.js](/Users/vssprasadm/Documents/ResearchProjects/DeeplinkAuditor/app.js)

Responsibilities:

- SPA state management
- session list rendering
- destination-based hop timeline rendering
- export actions
- simple and technical viewing modes

## Data flow

1. User submits one or more starting URLs
2. `server.js` validates the request
3. `tracer.js` runs the fetch trace
4. Optional: `browser-observer.js` runs browser observation
5. `tracer.js` merges the results
6. The trace is stored in `data/traces.json`
7. The SPA renders the stored result
8. Optional: `exporter.js` produces a downloadable report

## Key design decisions

### Each input line is independent

The system never assumes that pasted lines are part of the same chain. Each line becomes its own trace session.

### Hops are destination-based

The UI is designed so hops represent visited endpoints or destinations, not every raw event captured during tracing.

### Browser evidence stays separate from hops

Cookie writes, browser-side notes, and duplicate same-URL observations are preserved, but they stay in supporting panels rather than inflating the hop path.

### Semantic rules are extensible

The project does not rely only on vendor-specific examples. New conventions can be taught with custom rules instead of rewriting the tracer core.

## Persistence

Stored traces live in:

- `data/traces.json`

This is intentionally local-first so analysts can rerun and compare traces quickly during debugging.

## Current limitation

The project can detect browser-observed app launch attempts and non-HTTP targets, but it cannot confirm that a native app actually opened on a real mobile device.

# Enterprise UI

## Purpose

The UI is designed as a regulated-product investigation workspace for teams working in banking, financial services, e-commerce, and government-style environments.

It prioritizes:
- clear action hierarchy
- readable evidence surfaces
- strong contrast
- restrained visual language
- support for both technical and non-technical users

## Layout model

### Header

The header is the command shell for:
- backend readiness
- run action
- load and clear actions
- quick workspace state

### Command center

The command center is the top control area for:
- URLs to trace
- bulk file import and extracted-link review
- execution settings
- filters
- verification expectations

### Session rail

The left side shows:
- high-level result metrics
- session queue
- selected session state

This area is intentionally compact so users can move between sessions quickly.

### Detail canvas

The right side is the investigation surface for:
- summary
- timeline
- headers and cookies
- browser behavior
- signals and notes
- raw JSON

## Theme direction

The enterprise theme uses:
- a restrained navy header and rail
- neutral light work surfaces
- compact navigation tabs
- low-saturation accents
- readable monospace URL/value areas

The goal is a professional operational tool, not a marketing-style dashboard.

## Text and contrast rules

The current theme deliberately separates:
- dark-shell text
- light-surface text
- evidence-value text
- status and badge text

This prevents the common problem where labels, pills, or nested evidence rows become too close to the background.

## UI files

- [index.html](/Users/vssprasadm/Documents/ResearchProjects/DeeplinkAuditor/index.html) for structure
- [app.js](/Users/vssprasadm/Documents/ResearchProjects/DeeplinkAuditor/app.js) for rendering and interaction
- [styles.css](/Users/vssprasadm/Documents/ResearchProjects/DeeplinkAuditor/styles.css) for enterprise theme and layout

## Key UI behaviors

- all user entry actions remain visible in the upper workspace
- imported files are reviewed before they become trace inputs
- loaded sessions stay separated from detail inspection
- hop timeline shows destinations, not all evidence events
- technical evidence stays expandable instead of overwhelming the primary flow
- exports remain available from the selected trace context

## Recommended future polish

- icon system for summary metrics and tabs
- denser evidence-table presentation for technical mode
- print/export-specific visual tuning for report layouts

# Usage

## Main workflow

1. Paste one starting request per line in the top composer.
2. Or import one or more files, review the extracted links, and keep only the items you want to test.
3. Choose the device profile.
4. Choose the trace engine.
5. Run the trace.
6. Review the loaded session in `Summary`, `Timeline`, `Headers and cookies`, `Browser behavior`, `Signals and notes`, or `Raw JSON`.

## Accepted input formats

The composer accepts:

- plain URLs
- one URL per line
- imported links from `TXT`, `CSV`, `TSV`, `HTML/email templates`, `EML`, `MSG`, `JSON`, `XML`, `XLSX`, and best-effort `XLS`
- `.eml` imports decode multipart email bodies, quoted-printable wrapping, and base64 parts before URL extraction
- `.msg` imports use best-effort binary extraction and may work best after exporting to `.eml`, `HTML`, or `TXT`
- POST request descriptors such as:

```text
POST https://example.com/open || target=account&channel=email
```

- single-line JSON request descriptors if your workflow needs structured input

## Bulk import workflow

1. Click `Import files`.
2. Choose one or many source files.
3. Review the extracted link list.
4. Use single or multiple checkbox selection.
5. Either `Add selected to input` or `Run selected`.

Imported review is best for email templates, spreadsheet exports, and large redirect inventories where users should confirm exactly which links will be traced.

For full bulk-upload input examples and file-format guidance, see:
- [Bulk Upload Guide](/Users/vssprasadm/Documents/ResearchProjects/DeeplinkAuditor/docs/BULK-UPLOAD.md)

## Trace modes

### Hybrid

Use `Hybrid` when:
- a `200` or `201` page may continue navigating after load
- you want browser-observed continuation
- you want cookie-write evidence from client-side script
- you need binary exports like `PDF`, `PNG Flow`, or `JPEG Flow`

### Fetch only

Use `Fetch only` when:
- you only need HTTP/server-side tracing
- you want static response inspection without a browser observer

## What counts as a hop

A hop is a visited destination in the journey.

Included as hops:
- the starting destination
- redirecting source endpoints
- loaded document destinations
- committed client-side route destinations
- terminal non-HTTP app/store/custom-scheme destinations

Not counted as hops:
- cookie writes
- request/response header evidence
- query parameter evidence
- duplicate observations on the same destination
- browser bookkeeping events that do not change destination

## UI views

### Summary

Use this first for:
- outcome
- destination coverage
- latest observed destination
- fetch final destination

### Timeline

Use this to inspect:
- destination-by-destination journey order
- hop status
- redirect source and destination relationship

### Headers and cookies

Use this for:
- request headers
- response headers
- query parameters
- cookie updates
- verification results

### Browser behavior

Use this when:
- the page keeps navigating after load
- you need browser observer evidence
- you need cookie-write or client-side continuation evidence

## Export behavior

- `HTML`, `PDF`, and `Document` include the full appendix
- `PNG Flow` and `JPEG Flow` emphasize the functional journey hierarchy

## Best practice

Start with the fixture lab before moving to live URLs:
- [Validation Guide](/Users/vssprasadm/Documents/ResearchProjects/DeeplinkAuditor/docs/VALIDATION.md)

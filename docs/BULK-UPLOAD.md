# Bulk Upload

## What bulk upload does

Bulk upload lets you import one or many files, extract candidate deep links from them, review the extracted requests, and then trace only the items you select.

The workflow is:

1. Click `Import files` in the main UI.
2. Choose one or many source files.
3. Review the extracted candidate list.
4. Keep all, select one, or select many.
5. Click `Add selected to input` or `Run selected`.

Bulk upload is best for:
- marketing email exports
- campaign spreadsheets
- redirect inventories
- QA link packs
- copied message archives

## Supported source files

- `TXT`
- `CSV`
- `TSV`
- `HTML`
- `EML`
- `MSG`
- `JSON`
- `XML`
- `XLSX`
- best-effort `XLS`

## What the importer looks for

The importer extracts:
- plain URLs such as `https://example.com/open?target=account`
- request descriptor lines such as `POST https://example.com/open || channel=email&campaign=spring`
- single-line JSON request descriptors with a `url` field
- links embedded inside HTML or email markup
- links inside multipart `.eml` files after quoted-printable or base64 decoding
- URLs found inside spreadsheet XML content and relationship targets

The importer then:
- deduplicates repeated requests
- keeps source file context
- lets the reviewer decide which links should actually be traced

## Recommended input formats

### TXT

Best when each line is already a traceable request.

```text
https://click.example.com/open?target=account
https://mobile.example.com/app/start?campaign=spring
POST https://api.example.com/deeplink || channel=email&lead=123
```

### CSV or TSV

Best when URLs live in a known export column, but the importer can still scan the whole file for links.

```csv
name,url,notes
Account CTA,https://click.example.com/open?target=account,Primary email CTA
Mobile CTA,https://mobile.example.com/app/start?campaign=spring,Mobile fallback
```

### HTML

Best for exported email templates or landing-page markup.

```html
<a href="https://click.example.com/open?target=account&amp;campaign=spring">Open account</a>
<p>Fallback: https://m.example.com/account?channel=email</p>
```

### EML

Best for real email exports from Gmail, Outlook, or forwarded message archives.

Supported behavior:
- multipart email bodies
- quoted-printable text
- base64 text bodies
- plain-text and HTML email parts

Example source patterns the importer can decode:

```text
<https://click.example.com/open?target=3Daccount&campaign=3Dspring>
```

```html
<a href=3D"https://m.example.com/account?channel=3Demail&amp;view=3Dfull">Review</a>
```

### MSG

Best for native Outlook exports when `.eml` is not available.

Supported behavior:
- best-effort binary text extraction
- URL scanning across embedded text blocks
- request review after extraction

Recommended practice:
- if Outlook can export as `.eml`, prefer `.eml`
- if links are not found reliably in `.msg`, save the message as `.html` or copy the visible URLs into `.txt`

### JSON

Best when a system already exports request objects.

Supported shape:

```json
{"method":"POST","url":"https://example.com/open","body":"channel=email&campaign=spring"}
```

### XML

Best when link data is exported from another system as attributes or node text.

```xml
<links>
  <link target="https://example.com/open?target=account" />
</links>
```

### XLSX

Best for campaign inventories, QA sheets, and analyst workbooks.

The importer scans workbook XML and relationship files for URLs. Direct hyperlink cells and visible URL text are the most reliable sources.

If an `XLSX` file is encrypted or password-protected, the importer will flag it for conversion instead of silently failing. Save it as an unprotected `XLSX`, `CSV`, or `TSV` first.

### XLS

Legacy `XLS` is supported on a best-effort basis by text scanning. If possible, save as `XLSX` first for better extraction quality.

## How selection works

After import, the review panel shows:
- each unique extracted request
- file/source context
- extraction hints
- single checkbox selection per candidate

Available actions:
- `Select all`
- `Clear selection`
- `Add selected to input`
- `Run selected`

This means users can:
- test only one link from a large email
- test a handpicked subset from many files
- review everything before any trace runs

## What is sent to the tracer

Only reviewed and selected requests are sent to `/api/trace`.

The importer itself runs in the browser. It does not upload raw source files to the backend just to parse them.

## Local validation files

You can test the bulk-upload flow with the sample files in:
- [/Users/vssprasadm/Documents/ResearchProjects/DeeplinkAuditor/fixtures/import](/Users/vssprasadm/Documents/ResearchProjects/DeeplinkAuditor/fixtures/import)

Included samples:
- [sample-links.txt](/Users/vssprasadm/Documents/ResearchProjects/DeeplinkAuditor/fixtures/import/sample-links.txt)
- [sample-email.eml](/Users/vssprasadm/Documents/ResearchProjects/DeeplinkAuditor/fixtures/import/sample-email.eml)
- [sample-outlook.msg](/Users/vssprasadm/Documents/ResearchProjects/DeeplinkAuditor/fixtures/import/sample-outlook.msg)
- [protected-workbook.xlsx](/Users/vssprasadm/Documents/ResearchProjects/DeeplinkAuditor/fixtures/import/protected-workbook.xlsx)

Expected results:
- `sample-links.txt`
  Shows 3 extracted requests, including one `POST` descriptor.
- `sample-email.eml`
  Shows clean decoded URLs without quoted-printable fragments like `=3D`.
- `sample-outlook.msg`
  Shows 1 extracted URL:
  `https://links.example.com/outlook?campaign=msg`
- `protected-workbook.xlsx`
  Does not silently fail. The review panel should show a file-level issue telling you to save it as an unprotected `XLSX`, `CSV`, or `TSV` first.

Recommended UI test flow:

1. Start the app.
2. Open the main UI.
3. Click `Import files`.
4. Select one or many files from `/fixtures/import`.
5. Confirm the review panel appears.
6. Confirm the extracted candidates and file-level issues match the expected results above.
7. Use `Run selected` or `Add selected to input` to continue testing.

## Best practices

- Keep one intended request per row or line where possible.
- Prefer `XLSX` over legacy `XLS`.
- Prefer real `.eml` exports over copying rendered email text manually.
- If you need method and body preserved, use request descriptor lines.
- Review extracted links before tracing, especially for large campaign exports.

## Known limits

- password-protected spreadsheets are not supported
- binary attachments inside `.eml` files are ignored
- native Outlook `.msg` files are supported on a best-effort basis, but `.eml` is more reliable
- image-only content cannot be parsed for links
- encrypted or password-protected spreadsheets must be converted before import
- heavily obfuscated or encrypted payloads can be extracted as URLs but may still require tracing to understand the real target

<!-- ✦ OrigamiPop: imagined by a human, built by AI. -->
# Changelog

## 0.1.3 (2026-12-15)

- If a later item stops the node, the error now lists the reads this run already paid for (in the description and
  in `context.chargedReadIds`). Fetch them with **Get Read** instead of running the node again on the same files.
  Plain errors are wrapped so they get the same note.
- Templates: a read that was charged but didn't finish (still running at Max Wait, or a charged upload with no
  answer) no longer goes quietly to "Skipped". The run stops and names every such read ID.
- Templates use the default Max Wait (300 seconds) again.
- Wording: results are kept for "up to" 1 hour.

## 0.1.2 (2026-12-15)

- With "On Error: Continue (using error output)", failed items now go to the Error output (before, they went to
  the regular output). For this, a failed item's JSON holds only `error`, `message` and `details`:
  - `description` is now `message`.
  - The ID of a charged read whose wait failed is now `details.id` (was `id`).
  - `error` is unchanged.
  - Breaking for workflows on "Continue" that read `description` or `id` from a failed item.

## 0.1.1 (2026-12-12)

- Output, Format and Table are marked required (they always have a default; n8n's package scanner asked for it).
- Get Read refuses a CSV table name outside the five known tables instead of passing it to the API.

## 0.1.0 (2026-12-12)

First release.

- Credential **OrigamiPop API**: API key (Bearer), tested with `GET /v1/account`.
- Node **OrigamiPop Rent Roll**, usable as an AI Agent tool:
  - Document > Read: upload a PDF, CSV, XLSX or XLSM file (up to 10 MB), wait for the read, return a simplified
    summary or the raw read. Tenant names off by default.
  - Document > Get Read: the read as JSON, an XLSX file or a CSV file (one table).
  - Document > Cross-Check: compare a rent roll read with a T-12 read (free).
  - Account > Get: reads left and plan.
- Example workflows in `examples/`.
- Uploads: the timeout scales with file size; an upload with no answer warns that the read may have been charged;
  no retry after "too many failed uploads" and one retry on "busy". Oversized files are refused before loading.
- Polling after a paid upload: rides out up to 5 network errors, 5xx or 429 answers in a row, stays inside Max
  Wait, and any error it gives up on names the read ID (and returns it as `id` with Continue On Fail) so the result
  can be fetched with Get Read instead of reading the file again.
- The Output option shows only where it applies (Read, and Get Read as JSON).
- Release: the publish job stops if the tag doesn't match the package.json version.

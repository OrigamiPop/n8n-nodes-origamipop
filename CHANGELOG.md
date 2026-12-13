<!-- ✦ OrigamiPop: imagined by a human, built by AI. -->
# Changelog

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

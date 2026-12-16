<!-- ✦ OrigamiPop: imagined by a human, built by AI. -->
# @origamipop/n8n-nodes-origamipop

✦ OrigamiPop: imagined by a human, built by AI.

An [n8n](https://n8n.io/) community node for the [OrigamiPop Rent Roll & T-12 API](https://origamipop.app/api/).

Send it a rent roll or a T-12 operating statement as a PDF, CSV or Excel file. It gives back every unit (rent,
status, lease dates, square feet) and every T-12 line (12 months, section, total) as JSON, an Excel workbook or a
CSV file. It also checks the document's own totals, and it can cross-check a rent roll against a T-12 for the same
property.

- [Install](#install)
- [Credentials](#credentials)
- [Operations](#operations)
- [Example workflows](#example-workflows)
- [Pricing](#pricing)
- [Privacy](#privacy)
- [Support](#support)

## Install

**Self-hosted n8n:** go to **Settings > Community Nodes > Install**, enter `@origamipop/n8n-nodes-origamipop` and install.
See n8n's [community nodes guide](https://docs.n8n.io/integrations/community-nodes/installation/).

**n8n Cloud:** the node will show up in the node list once n8n has verified it.

Tested with n8n 2.50.9 (December 2026).

## Credentials

The node uses an API key. Get one with 5 free reads. No sign-up, no email, no card:

```bash
curl -X POST https://api.origamipop.app/v1/keys/free
```

The reply holds `api_key` (it starts with `op_live_`). It is shown once, so keep it.

In n8n, open **Credentials > Add credential > OrigamiPop API** and paste the key. n8n tests it by asking the API how
many reads the key has left. The key is sent as `Authorization: Bearer <key>`. The node never logs it.

## Operations

| Resource | Operation | What it does | Cost |
| --- | --- | --- | --- |
| Document | Read | Uploads a file (PDF, CSV, XLSX or XLSM, up to 10 MB) and waits for the result. | 1 read |
| Document | Get Read | Gets a read by ID as JSON, an Excel workbook or one table as CSV. | Free |
| Document | Cross-Check | Compares a rent roll read with a T-12 read for the same property. | Free |
| Account | Get | Reads left on your key, and your plan. | Free |

### Read

- **Input Binary Field:** the binary field that holds the file (default `data`).
- **Output:** *Simplified* (read ID, status, kind, unit count and occupancy, T-12 totals, whether all checks
  passed, flagged rows) or *Raw* (the full read: every unit, every T-12 line, summary and checks).
- **Include Tenant Names:** off by default. Meant for commercial rent rolls. On residential ones it returns
  personal names, so leave it off.
- **Max Wait (Seconds):** default 300, up to 900. Most files take 15 to 90 seconds. If a read is still running when
  the time is up, the node returns the read ID and status. Fetch it later with **Get Read** (results are kept for
  up to 1 hour).
- A failed read stops the workflow with the API's message, unless the node's **On Error** setting says to continue.
  Reads that fail before the AI runs are refunded. When the node continues, the failed item holds `error` (what went
  wrong), `message` (more detail, when there is any) and, if a read was already charged but the wait failed,
  `details.id`: fetch that one with **Get Read** instead of reading the file again. With **Continue (using error
  output)** these items go to the node's Error output.
- If one item stops the node, the error lists the reads already charged earlier in that run. Fetch those with
  **Get Read** instead of running the node again. Leave n8n's **Retry On Fail** off for Read: a retry uploads every
  item again, and each upload is a new paid read.

### Get Read

- **Format:** *JSON*, *XLSX File* (Rent Roll, T-12, Unit Mix and Summary tabs) or *CSV File* (pick the table: rent
  roll, unit mix, T-12 or summary). Files go to the binary field you name (default `data`).

### Cross-Check

- Give the rent roll read ID and the T-12 read ID. If one file holds both, use the same ID twice.
- Checks in-place rent x 12 against the T-12's rental income, rent roll vacancy against the T-12's vacancy, and
  market rent x 12 against gross potential rent. Each result is `pass`, `warn` or `not_checked`. A rent roll is one
  day and a T-12 is a year, so a gap can be normal.

The node runs items one at a time. The API allows 60 requests a minute and 2 reads at once per key. When it answers
"too many requests" or "busy", the node waits as told and tries again (up to 3 times; an upload is retried once
on "busy", and never after "too many failed uploads").

If an upload gets no answer at all (a timeout or a dropped connection), the read may still have started and been
charged. Check **Account > Get** before you run the file again.

### Use as an AI Agent tool

The node can be used as a tool by n8n's AI Agent. The binary upload in **Read** needs a file from an earlier node,
so agents mostly use Get Read, Cross-Check and Account. Keep in mind:

- **Cost:** each **Read** an agent makes uses 1 read, and an agent can call a tool many times in one run. Give the
  agent a key with only the reads you are willing to spend, or leave **Read** to normal workflow nodes.
- **Privacy:** what the node returns goes to the agent's AI model. Leave **Include Tenant Names** off: on residential
  rent rolls it returns personal names.

## Example workflows

Both are in [`examples/`](examples/). In n8n, open a new workflow, then **... > Import from File**.

### 1. Rent roll from email to Google Sheets

[`examples/gmail-rent-roll-to-google-sheets.json`](examples/gmail-rent-roll-to-google-sheets.json)

1. **Gmail Trigger** watches for new mail with the Gmail label `rent-rolls` and an attachment, and downloads it
   (binary field `attachment_0`). Create the label and apply it yourself (by hand or with a Gmail filter on senders
   you trust). Every matching email uses 1 read, so don't widen the search to mail anyone can send you.
2. **OrigamiPop Rent Roll > Read** reads `attachment_0`, output *Raw*.
3. **Split Out** turns `result.rent_roll.units` into one item per unit.
4. **Google Sheets > Append** adds each unit as a row.

Set your Gmail, OrigamiPop and Google Sheets credentials and pick your sheet before you turn it on.

### 2. Cross-check a rent roll and a T-12

[`examples/rent-roll-t12-cross-check.json`](examples/rent-roll-t12-cross-check.json)

1. **Read/Write Files from Disk** loads the rent roll.
2. **OrigamiPop Rent Roll > Read** reads it.
3. **OrigamiPop Rent Roll > Get Read** gets it as an Excel workbook (binary field `data`), and **Read/Write Files
   from Disk** saves it.
4. **Read/Write Files from Disk** loads the T-12, and **Read** reads it.
5. **OrigamiPop Rent Roll > Cross-Check** compares the two reads by ID
   (`{{ $('Read rent roll').item.json.id }}` and `{{ $json.id }}`).

Change the file paths to your own. n8n only reads and writes files in the folder set by
`N8N_RESTRICT_FILE_ACCESS_TO`. This uses 2 reads.

We ran this workflow headless in n8n 2.50.9 on 2026-12-12 with a 30-unit CSV rent roll and a CSV T-12. It returned
30 units at 83% occupancy, a 16 KB workbook, and cross-checks of warn (in-place rent 13.4% above T-12 rental
income), pass (vacancy within 5 points) and warn (market rent 26.4% above gross potential rent).

## Pricing

Each document read costs 1 read. Get Read, Cross-Check and Account are free.

- 5 free reads per key, no sign-up.
- 25 reads for $25, or 100 for $100. Prepaid reads never expire.
- $79 a month for 300 reads.

See [origamipop.app/api](https://origamipop.app/api/).

## Privacy

- Files are read by the OrigamiPop API and Anthropic's Claude. Files are not stored.
- Results are kept for up to 1 hour, then deleted.
- Tenant names are not extracted unless you turn on **Include Tenant Names**.
- Only the key that started a read can see it.

## Support

Email [hello@origamipop.app](mailto:hello@origamipop.app). API reference:
[api.origamipop.app/docs](https://api.origamipop.app/docs).

## Develop

```bash
npm install
npm run lint
npm run build
npm test
```

Releases are published to npm with provenance by the GitHub Action in `.github/workflows/publish.yml` when a version
tag (for example `0.1.0`) is pushed.

## License

[MIT](LICENSE)

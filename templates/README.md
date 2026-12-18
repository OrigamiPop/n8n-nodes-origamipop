<!-- ✦ OrigamiPop: imagined by a human, built by AI. -->
# n8n workflow templates

✦ OrigamiPop: imagined by a human, built by AI.

Three templates for the n8n template library, each using this node:

| File | What it does |
|---|---|
| `drive-rent-roll-to-google-sheets.json` | New file in a Drive folder -> read the rent roll -> one Google Sheets row per unit |
| `email-t12-to-airtable.json` | Labelled Gmail, many attachments -> read each T-12 (Error output for failed reads) -> a Documents row (totals, NOI, status) + one Lines record per account line; non-T-12s and failures logged and sent in one digest email |
| `rent-roll-t12-cross-check-alert.json` | n8n Form (rent roll + T-12) -> two reads -> cross-check -> email alert on any warning, result on the form |

`img/` holds a canvas screenshot of each (n8n asks for one when a template uses a community node).

## Change a template

Edit `build.mjs`, never the JSON, then `node templates/build.mjs`. Ids are fixed, so a rebuild only changes what
you changed.

## Test (from `n8n-e2e`, not in this repo)

1. `node tpl/validate.cjs ../n8n-nodes-origamipop/templates/*.json`: node types, versions and n8n's own
   parameter check. Must print PASS.
2. `node tpl/variants.mjs`: test copies. Only the cloud trigger/download and the final write (Sheets, Airtable,
   Gmail send) are swapped. Every node in between is unchanged.
3. Live runs (1, 1 and 2 reads on the owner test key), each through `agent_secrets.py run --env
   ORIGAMIPOP_KEY=origamipop/api/test_key -- node ...`:
   `tpl/run-tpl.mjs tpl/test-drive.json opTplDrive00001`, `tpl/run-tpl.mjs tpl/test-mail.json opTplMail00001` (replays saved live reads) and `tpl/test-mail-err.json opTplMail00002` (real read node, Error output),
   `tpl/run-form.mjs` (starts n8n, submits the real form over HTTP). Read results with `node dump-exec.cjs`.
4. Images: `node tpl/shots.cjs <empty temp folder> <this folder>/img` **from PowerShell** (n8n unpacks the
   community package with `tar`; Git Bash's GNU tar breaks on `C:` paths).

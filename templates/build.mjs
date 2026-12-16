// ✦ OrigamiPop: imagined by a human, built by AI.
// Builds the three n8n workflow templates (JSON) in this folder. Run: node templates/build.mjs
import { writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const OP = '@origamipop/n8n-nodes-origamipop.origamiPopRentRoll';
const UTM = 'utm_source=n8n&utm_medium=listing&utm_campaign=202612-n8n-templates';
const API_PAGE = `https://origamipop.app/api/?${UTM}`;
const NODE_PKG = 'https://www.npmjs.com/package/@origamipop/n8n-nodes-origamipop';
const TESTED = 'Tested with @origamipop/n8n-nodes-origamipop 0.1.1 on n8n 2.50.9.';
const CRED = { origamiPopApi: { id: '', name: 'OrigamiPop API' } };

// Fixed ids so a rebuild gives the same JSON (reviewers diff it).
let seq = 0;
// Stable UUID (v4 layout) from a seed, so a rebuild gives the same ids.
const uuid = (seed) => {
	const h = createHash('sha256').update('origamipop-templates:' + seed).digest('hex');
	return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${'89ab'[parseInt(h[16], 16) % 4]}${h.slice(17, 20)}-${h.slice(20, 32)}`;
};
const id = (wf) => uuid(`${wf}:node:${++seq}`);

function node(wf, name, type, typeVersion, position, parameters, extra = {}) {
	return { parameters, id: id(wf), name, type, typeVersion, position, ...extra };
}
function sticky(wf, name, content, position, width, height, color) {
	const p = { content, height, width };
	if (color !== undefined) p.color = color;
	return node(wf, name, 'n8n-nodes-base.stickyNote', 1, position, p);
}
function link(conns, from, to, output = 0, input = 0) {
	conns[from] ??= { main: [] };
	while (conns[from].main.length <= output) conns[from].main.push([]);
	conns[from].main[output].push({ node: to, type: 'main', index: input });
}
function assign(name, value, type = 'string') {
	return { id: randomUUIDStable(name), name, value, type };
}
// Stable ids for Set assignments (derived from the name, not random).
function randomUUIDStable(s) {
	return uuid('assign:' + s);
}
function setNode(wf, name, position, assignments, includeOtherFields = false) {
	const p = { assignments: { assignments } };
	if (includeOtherFields) p.includeOtherFields = true;
	p.options = {};
	return node(wf, name, 'n8n-nodes-base.set', 3.4, position, p);
}
function ifNode(wf, name, position, leftValue, operator) {
	return node(wf, name, 'n8n-nodes-base.if', 2.2, position, {
		conditions: {
			options: { caseSensitive: true, leftValue: '', typeValidation: 'loose', version: 2 },
			conditions: [{ id: randomUUIDStable(name), leftValue, rightValue: '', operator }],
			combinator: 'and',
		},
		looseTypeValidation: true,
		options: {},
	});
}
function readNode(wf, name, position, binaryPropertyName = 'data') {
	return node(
		wf,
		name,
		OP,
		1,
		position,
		{ resource: 'document', operation: 'read', binaryPropertyName, output: 'raw', options: {} },
		{ credentials: CRED, onError: 'continueRegularOutput' },
	);
}
// A read that was charged but didn't finish (still running at Max Wait, a poll that gave up, or an upload with no
// answer) must not fall into "Skipped" unseen. Stop the run and name every such read (visible in Executions and any
// error workflow), so the user fetches them with Get Read instead of uploading again.
const CHARGED_NOT_DONE =
	"={{ $json.timed_out === true || typeof $json.details?.id === 'string' || /may have started and been charged/.test($json.message ?? '') }}";
function timedOutNodes(wf, ifPos, stopPos) {
	return [
		ifNode(wf, 'Charged, not finished?', ifPos, CHARGED_NOT_DONE, { type: 'boolean', operation: 'true', singleValue: true }),
		node(wf, 'Reads to fetch', 'n8n-nodes-base.stopAndError', 1, stopPos, {
			errorMessage:
				"=These reads were charged but didn't finish here: {{ $input.all().map(i => i.json.id ?? i.json.details?.id ?? 'no ID (check Account > Get)').join(', ') }}. Fetch each with the OrigamiPop node's Get Read operation within 1 hour of the upload. Don't upload these files again.",
		}),
	];
}
function workflow(name, nodes, connections) {
	return {
		name,
		nodes,
		connections,
		pinData: {},
		settings: { executionOrder: 'v1' },
		meta: { templateCredsSetupCompleted: false },
		tags: [],
	};
}
const save = (file, wf) => writeFileSync(path.join(here, file), JSON.stringify(wf, null, 2) + '\n');

const installNote = `**Needs the community node** [@origamipop/n8n-nodes-origamipop](${NODE_PKG}). Self-hosted: Settings > Community nodes > Install > \`@origamipop/n8n-nodes-origamipop\`.`;
const keyNote = `Create an **OrigamiPop API** credential with your key. No key yet? [Get a free key](${API_PAGE}) (5 free reads, no sign-up). After that it's $1 a document.`;

// ---------------------------------------------------------------- 1. Drive PDF -> rent roll -> Google Sheet
{
	const W = 'a1d1e001';
	const nodes = [];
	const c = {};
	nodes.push(
		sticky(
			W,
			'Overview',
			`## Rent roll PDFs from Google Drive into a Google Sheet

### How it works
1. Watches one Google Drive folder for new files.
2. Downloads each new rent roll (PDF, scan, Excel or CSV).
3. The OrigamiPop node reads it: one row per unit with unit type, beds, baths, square feet, market rent, current rent, lease dates and status. Rows the reader isn't sure of are marked.
4. Appends one sheet row per unit, with the property, the source file and a "needs review" column.

Files that aren't rent rolls (a T-12 on its own, for example) and failed reads go to the "Skipped" branch (the reason is in its \`error\` or \`message\` field). Any file the API reads uses a read, so keep the folder for rent rolls. A read that was charged but didn't finish (still running after 5 minutes, for example) stops the run and names its read ID: fetch it with **Get Read** within 1 hour of the upload instead of uploading the file again.

### Setup
1. ${installNote}
2. ${keyNote}
3. Connect Google Drive and Google Sheets credentials.
4. In **Drive trigger**, pick the folder to watch.
5. In **Settings**, paste the URL of your Google Sheet and the tab name. An empty tab gets a header row on the first run.

### Customization
For commercial rent rolls, turn on **Include Tenant Names** in the read node's options (off by default) and add a Tenant column in **Sheet columns** set to \`{{ $json.tenant_name }}\`. Remove any columns you don't need.

${TESTED}`,
			[-560, -260],
			520,
			720,
		),
		sticky(W, 'Note: watch', '## 1. Watch the folder\nNew file in the folder, then download it.', [0, -100], 500, 300, 7),
		sticky(
			W,
			'Note: read',
			'## 2. Read the rent roll\nOne read per file (5 free, then $1 each). Takes about 20-90 s; scans take longer.',
			[540, -100],
			460,
			300,
			7,
		),
		sticky(
			W,
			'Note: write',
			'## 3. One row per unit\nSplit the units, pick the columns, append to the sheet.',
			[1040, -100],
			700,
			300,
			7,
		),
	);
	nodes.push(
		node(W, 'Drive trigger', 'n8n-nodes-base.googleDriveTrigger', 1, [40, 0], {
			pollTimes: { item: [{ mode: 'everyMinute' }] },
			triggerOn: 'specificFolder',
			folderToWatch: { __rl: true, value: '', mode: 'list' },
			event: 'fileCreated',
			options: {},
		}),
		setNode(
			W,
			'Settings',
			[200, 0],
			[
				assign('sheet_url', 'https://docs.google.com/spreadsheets/d/YOUR_SHEET_ID/edit'),
				assign('sheet_tab', 'Rent roll'),
			],
			true,
		),
		node(W, 'Download file', 'n8n-nodes-base.googleDrive', 3, [360, 0], {
			operation: 'download',
			fileId: { __rl: true, value: "={{ $('Drive trigger').item.json.id }}", mode: 'id' },
			options: {},
		}),
		readNode(W, 'Read rent roll', [600, 0]),
		ifNode(W, 'Has units?', [840, -20], '={{ $json.result?.rent_roll?.units?.length ?? 0 }}', {
			type: 'number',
			operation: 'gt',
		}),
	);
	// The If needs a right value for "gt".
	nodes.at(-1).parameters.conditions.conditions[0].rightValue = 0;
	nodes.push(
		node(W, 'Split units', 'n8n-nodes-base.splitOut', 1, [1080, -40], {
			fieldToSplitOut: 'result.rent_roll.units',
			options: {},
		}),
		setNode(W, 'Sheet columns', [1280, -40], [
			assign('Property', "={{ $('Read rent roll').item.json.result.property.name }}"),
			assign('As of', "={{ $('Read rent roll').item.json.result.property.as_of_date }}"),
			assign('Unit', '={{ $json.unit }}'),
			assign('Unit type', '={{ $json.unit_type }}'),
			assign('Beds', '={{ $json.beds }}', 'number'),
			assign('Baths', '={{ $json.baths }}', 'number'),
			assign('Sq ft', '={{ $json.sqft }}', 'number'),
			assign('Market rent', '={{ $json.market_rent }}', 'number'),
			assign('Current rent', '={{ $json.current_rent }}', 'number'),
			assign('Other charges', '={{ $json.other_charges }}', 'number'),
			assign('Lease start', '={{ $json.lease_start }}'),
			assign('Lease end', '={{ $json.lease_end }}'),
			assign('Status', '={{ $json.status }}'),
			assign('Needs review', "={{ $json.unsure || $json.flags.length > 0 ? 'yes: ' + ($json.flags.join(', ') || 'unsure') : '' }}"),
			assign('Source file', "={{ $('Drive trigger').item.json.name }}"),
			assign('Read ID', "={{ $('Read rent roll').item.json.id }}"),
		]),
		node(W, 'Append to sheet', 'n8n-nodes-base.googleSheets', 4.7, [1500, -40], {
			operation: 'append',
			documentId: { __rl: true, value: "={{ $('Settings').first().json.sheet_url }}", mode: 'url' },
			sheetName: { __rl: true, value: "={{ $('Settings').first().json.sheet_tab }}", mode: 'name' },
			columns: { mappingMode: 'autoMapInputData', value: {}, matchingColumns: [], schema: [] },
			options: {},
		}),
		node(W, 'Skipped', 'n8n-nodes-base.noOp', 1, [1300, 260], {}),
		...timedOutNodes(W, [1080, 140], [1300, 100]),
	);
	link(c, 'Drive trigger', 'Settings');
	link(c, 'Settings', 'Download file');
	link(c, 'Download file', 'Read rent roll');
	link(c, 'Read rent roll', 'Has units?', 0);
	link(c, 'Has units?', 'Split units', 0);
	link(c, 'Has units?', 'Charged, not finished?', 1);
	link(c, 'Charged, not finished?', 'Reads to fetch', 0);
	link(c, 'Charged, not finished?', 'Skipped', 1);
	link(c, 'Split units', 'Sheet columns');
	link(c, 'Sheet columns', 'Append to sheet');
	save('drive-rent-roll-to-google-sheets.json', workflow('Read rent roll PDFs from Google Drive into Google Sheets with OrigamiPop', nodes, c));
}

// ---------------------------------------------------------------- 2. Email attachment -> T-12 -> Airtable
{
	const W = 'b2e2e002';
	seq = 0;
	const nodes = [];
	const c = {};
	nodes.push(
		sticky(
			W,
			'Overview',
			`## T-12 operating statements from email into Airtable

### How it works
1. Checks Gmail every minute for new mail with a label you choose (for example \`t12\`).
2. Splits the attachments into one item each and keeps PDFs, Excel and CSV files.
3. The OrigamiPop node reads each one. A T-12 comes back as one row per account line: label, section, a standard category (rental income, payroll, utilities, real estate taxes...), the 12 monthly amounts and the total.
4. Creates one Airtable record per line, with the property, the period and a "needs review" flag.

Attachments that aren't T-12s and failed reads go to the "Skipped" branch (the reason is in its \`error\` or \`message\` field). Any file the API reads uses a read, so label only deal mail. A read that was charged but didn't finish (still running after 5 minutes, for example) stops the run and names its read ID: fetch it with **Get Read** within 1 hour of the upload instead of uploading the file again.

### Setup
1. ${installNote}
2. ${keyNote}
3. Connect Gmail and Airtable credentials.
4. In Gmail, make a filter that labels deal mail with your label, and put that label in **Gmail trigger** > Search. In **Settings**, set your Airtable base ID and table ID (both are in the table's URL: \`app...\` and \`tbl...\`).
5. In the table, create these fields: Property, Period, Line, Section, Category, Total (number), Monthly (long text), Needs review, Source file, Read ID.

### Customization
Group by Category in Airtable for a quick expense breakdown, or link records to a Deals table.

${TESTED}`,
			[-620, -260],
			560,
			800,
		),
		sticky(W, 'Note: mail', '## 1. New labelled mail\nOne item per attachment; other file types are dropped.', [0, -100], 640, 300, 7),
		sticky(
			W,
			'Note: read',
			'## 2. Read the T-12\nOne read per file (5 free, then $1 each). Takes about 20-90 s; scans take longer.',
			[680, -100],
			460,
			300,
			7,
		),
		sticky(W, 'Note: write', '## 3. One record per line\nSplit the lines, pick the fields, create records.', [1180, -100], 700, 300, 7),
	);
	nodes.push(
		node(W, 'Gmail trigger', 'n8n-nodes-base.gmailTrigger', 1.3, [40, 0], {
			pollTimes: { item: [{ mode: 'everyMinute' }] },
			simple: false,
			filters: { q: 'label:t12 has:attachment' },
			options: { downloadAttachments: true },
		}),
		setNode(
			W,
			'Settings',
			[200, 0],
			[assign('airtable_base_id', 'appYOUR_BASE_ID'), assign('airtable_table_id', 'tblYOUR_TABLE_ID')],
			true,
		),
		node(W, 'One item per attachment', 'n8n-nodes-base.code', 2, [420, 0], {
			jsCode: `// Gmail puts every attachment on one item (attachment_0, attachment_1, ...).
// Make one item per PDF, Excel or CSV attachment, in the "data" field the OrigamiPop node reads.
const keep = /\\.(pdf|xlsx|xlsm|csv)$/i;
const out = [];
for (const item of $input.all()) {
  for (const [key, file] of Object.entries(item.binary ?? {})) {
    if (!keep.test(file.fileName ?? '')) continue;
    out.push({
      json: { subject: item.json.subject ?? '', from: item.json.from?.text ?? '', file_name: file.fileName },
      binary: { data: file },
    });
  }
}
return out;`,
		}),
		readNode(W, 'Read T-12', [740, 0]),
		ifNode(W, 'Is a T-12?', [980, -20], '={{ $json.result?.t12?.lines?.length ?? 0 }}', { type: 'number', operation: 'gt' }),
	);
	nodes.at(-1).parameters.conditions.conditions[0].rightValue = 0;
	nodes.push(
		node(W, 'Split lines', 'n8n-nodes-base.splitOut', 1, [1220, -40], { fieldToSplitOut: 'result.t12.lines', options: {} }),
		setNode(W, 'Record fields', [1420, -40], [
			assign('Property', "={{ $('Read T-12').item.json.result.property.name ?? $('One item per attachment').item.json.subject }}"),
			assign('Period', "={{ ($('Read T-12').item.json.result.t12.months ?? []).length ? ($('Read T-12').item.json.result.t12.months[0] ?? '?') + ' to ' + ($('Read T-12').item.json.result.t12.months.at(-1) ?? '?') : '' }}"),
			assign('Line', '={{ $json.label }}'),
			assign('Section', '={{ $json.section }}'),
			assign('Category', '={{ $json.category }}'),
			assign('Total', '={{ $json.total }}', 'number'),
			assign('Monthly', "={{ ($json.monthly ?? []).map((v, i) => ($('Read T-12').item.json.result.t12.months[i] ?? 'Month ' + (i + 1)) + ': ' + v).join('\\n') }}"),
			assign('Needs review', "={{ $json.unsure || $json.flags.length > 0 ? 'yes: ' + ($json.flags.join(', ') || 'unsure') : '' }}"),
			assign('Source file', "={{ $('One item per attachment').item.json.file_name }}"),
			assign('Read ID', "={{ $('Read T-12').item.json.id }}"),
		]),
		node(W, 'Create Airtable records', 'n8n-nodes-base.airtable', 2.1, [1640, -40], {
			operation: 'create',
			base: { __rl: true, value: "={{ $('Settings').first().json.airtable_base_id }}", mode: 'id' },
			table: { __rl: true, value: "={{ $('Settings').first().json.airtable_table_id }}", mode: 'id' },
			columns: { mappingMode: 'autoMapInputData', value: {}, matchingColumns: [], schema: [] },
			options: { typecast: true },
		}),
		node(W, 'Skipped', 'n8n-nodes-base.noOp', 1, [1440, 260], {}),
		...timedOutNodes(W, [1220, 140], [1440, 100]),
	);
	link(c, 'Gmail trigger', 'Settings');
	link(c, 'Settings', 'One item per attachment');
	link(c, 'One item per attachment', 'Read T-12');
	link(c, 'Read T-12', 'Is a T-12?', 0);
	link(c, 'Is a T-12?', 'Split lines', 0);
	link(c, 'Is a T-12?', 'Charged, not finished?', 1);
	link(c, 'Charged, not finished?', 'Reads to fetch', 0);
	link(c, 'Charged, not finished?', 'Skipped', 1);
	link(c, 'Split lines', 'Record fields');
	link(c, 'Record fields', 'Create Airtable records');
	save('email-t12-to-airtable.json', workflow('Read T-12 attachments from Gmail into Airtable with OrigamiPop', nodes, c));
}

// ---------------------------------------------------------------- 3. Rent roll + T-12 cross-check alert
{
	const W = 'c3c3c003';
	seq = 0;
	const nodes = [];
	const c = {};
	nodes.push(
		sticky(
			W,
			'Overview',
			`## Cross-check a rent roll against its T-12 and get an alert

### How it works
1. A form takes a deal's rent roll and T-12 (PDF, scan, Excel or CSV).
2. The OrigamiPop node reads both files, then cross-checks them:
   - in-place rent x 12 vs T-12 rental income
   - rent roll vacancy vs T-12 vacancy
   - market rent vs T-12 gross potential rent
   Each check passes, warns (outside the tolerance) or can't be checked.
3. If any check warns, you get an email with each check and its numbers.
4. The form shows the same result to whoever uploaded the files.

### Setup
1. ${installNote}
2. ${keyNote} Each run uses 2 reads.
3. Connect a Gmail credential (or swap the email node for Slack or Outlook).
4. In **Settings**, set the address that gets the alerts.
5. In **Upload form**, create a Basic Auth credential (a username and password you share with your team). Anyone who can submit the form spends your reads, so keep it on.
6. Publish (activate) the workflow and share the form's production URL.

### Customization
Change the tolerances in your own follow-up logic: every check returns both figures and the difference. Feed the read IDs to the node's **Get Read** operation for the full Excel output (results are kept for up to 1 hour).

${TESTED}`,
			[-600, -280],
			540,
			740,
		),
		sticky(W, 'Note: read', '## 1. Read both files\nTwo reads (5 free, then $1 each).', [0, -120], 740, 480, 7),
		sticky(W, 'Note: check', '## 2. Cross-check\nCompares the two reads; no extra charge. A failed read goes to the error page.', [780, -120], 640, 480, 7),
		sticky(W, 'Note: alert', '## 3. Alert and answer\nEmail only when a check warns; the form always shows the result.', [1460, -120], 460, 520, 7),
	);
	const tbl = `={{ '<table border="1" cellpadding="6" style="border-collapse:collapse"><tr><th>Check</th><th>Result</th><th>Detail</th></tr>' + $json.cross_checks.map(c => '<tr><td>' + c.name + '</td><td>' + c.result + '</td><td>' + c.detail + '</td></tr>').join('') + '</table>' }}`;
	nodes.push(
		node(
			W,
			'Upload form',
			'n8n-nodes-base.formTrigger',
			2.3,
			[40, 0],
			{
				formTitle: 'Rent roll vs T-12 check',
				formDescription: 'Upload a rent roll and the T-12 for the same property. Takes 1 to 3 minutes.',
				formFields: {
					values: [
						{ fieldLabel: 'Deal name', placeholder: 'e.g. Maple Court Apartments', requiredField: true },
						{ fieldLabel: 'Rent roll', fieldType: 'file', multipleFiles: false, acceptFileTypes: '.pdf,.xlsx,.xlsm,.csv', requiredField: true },
						{ fieldLabel: 'T-12', fieldType: 'file', multipleFiles: false, acceptFileTypes: '.pdf,.xlsx,.xlsm,.csv', requiredField: true },
					],
				},
				authentication: 'basicAuth',
				responseMode: 'lastNode',
				options: {},
			},
			{ webhookId: uuid('webhook:f0f0'), credentials: { httpBasicAuth: { id: '', name: 'Form login' } } },
		),
		setNode(W, 'Settings', [220, 0], [assign('alert_email', 'you@example.com')], true),
		readNode(W, 'Read rent roll', [420, -100], 'Rent_roll'),
		readNode(W, 'Read T-12', [420, 180], 'T_12'),
		node(W, 'Wait for both', 'n8n-nodes-base.merge', 3.2, [640, 40], {
			mode: 'chooseBranch',
			useDataOfInput: 1,
		}),
		node(W, 'Cross-check', OP, 1, [860, 40], {
			resource: 'document',
			operation: 'crossCheck',
			rentRollReadId: "={{ $('Read rent roll').first().json.id }}",
			t12ReadId: "={{ $('Read T-12').first().json.id }}",
		}, { credentials: CRED, onError: 'continueRegularOutput' }),
		ifNode(W, 'Checked?', [1060, 20], '={{ $json.cross_checks }}', { type: 'array', operation: 'exists', singleValue: true }),
		setNode(W, 'Summary', [1260, 0], [
			assign('deal', "={{ $('Upload form').item.json['Deal name'] }}"),
			assign('deal_html', "={{ String($('Upload form').item.json['Deal name']).replace(/[&<>\"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '\"': '&quot;', \"'\": '&#39;' })[ch]) }}"),
			assign('verdict', "={{ $json.all_within_tolerance === true ? 'All checks pass' : $json.all_within_tolerance === false ? 'Check these numbers' : 'Nothing could be checked' }}"),
			assign('table_html', tbl),
			assign('no_warning', '={{ $json.all_within_tolerance !== false }}', 'boolean'),
		]),
		ifNode(W, 'Any warning?', [1480, -20], '={{ $json.no_warning }}', { type: 'boolean', operation: 'false', singleValue: true }),
		node(W, 'Email alert', 'n8n-nodes-base.gmail', 2.1, [1700, -40], {
			sendTo: "={{ $('Settings').first().json.alert_email }}",
			subject: "={{ $json.deal }}: rent roll and T-12 don't agree",
			message: "={{ '<p>' + $json.deal_html + ': ' + $json.verdict + '.</p>' + $json.table_html }}",
			options: { appendAttribution: false },
		}, { webhookId: uuid('webhook:e0e0'), onError: 'continueRegularOutput' }),
		node(W, 'Show result', 'n8n-nodes-base.form', 1, [1700, 200], {
			operation: 'completion',
			completionTitle: '={{ $json.verdict }}',
			completionMessage: "={{ $json.table_html }}",
			options: {},
		}, { webhookId: uuid('webhook:d0d0') }),
		node(W, 'Read failed', 'n8n-nodes-base.form', 1, [1240, 220], {
			operation: 'completion',
			completionTitle: "Couldn't check these files",
			completionMessage:
				"={{ ($('Read rent roll').first().json.error ?? $('Read T-12').first().json.error ?? $json.error ?? 'The cross-check could not run.') + ' Read IDs (charged reads are kept for 1 hour; fetch them with Get Read instead of uploading again): rent roll ' + ($('Read rent roll').first().json.id ?? $('Read rent roll').first().json.details?.id ?? 'none') + ', T-12 ' + ($('Read T-12').first().json.id ?? $('Read T-12').first().json.details?.id ?? 'none') + '.' }}",
			options: {},
		}, { webhookId: uuid('webhook:c0c0') }),
	);
	link(c, 'Upload form', 'Settings');
	link(c, 'Settings', 'Read rent roll');
	link(c, 'Settings', 'Read T-12');
	link(c, 'Read rent roll', 'Wait for both', 0);
	link(c, 'Read T-12', 'Wait for both', 0, 1);
	link(c, 'Wait for both', 'Cross-check');
	link(c, 'Cross-check', 'Checked?');
	link(c, 'Checked?', 'Summary', 0);
	link(c, 'Checked?', 'Read failed', 1);
	link(c, 'Summary', 'Any warning?');
	link(c, 'Summary', 'Show result');
	link(c, 'Any warning?', 'Email alert', 0);
	save('rent-roll-t12-cross-check-alert.json', workflow('Cross-check a rent roll against its T-12 and email an alert with OrigamiPop', nodes, c));
}
console.log('built 3 templates');

// ✦ OrigamiPop: imagined by a human, built by AI.
// OrigamiPop Rent Roll: read rent rolls and T-12s (PDF, CSV, Excel) into clean rows with the OrigamiPop API.
//
// Programmatic style, not declarative: reading a document is several dependent calls (a hand-built multipart
// upload, then polling until the read is done) and the file downloads need binary output.

import type {
	IBinaryData,
	IDataObject,
	IExecuteFunctions,
	INodeExecutionData,
	INodePropertyOptions,
	INodeType,
	INodeTypeDescription,
	JsonObject,
} from 'n8n-workflow';
import { NodeApiError, NodeConnectionTypes, NodeOperationError, sleep } from 'n8n-workflow';

import { apiErrorInfo, apiRequest, isTransportError, simplifyRead } from './GenericFunctions';
import { MAX_FILE_BYTES, buildMultipartBody, uploadFileName } from './multipart';

const POLL_INTERVAL_MS = 4000;
/** Longest single poll request, and how many poll failures in a row we ride out before giving up. */
const POLL_TIMEOUT_MS = 30_000;
const MAX_POLL_FAILURES = 5;
const READ_ID_PATTERN = /^rd_[0-9A-Za-z]{22}$/;

/** Upload speed the API accepts at the least (about 1 Mbit/s), in bytes a second. */
const MIN_UPLOAD_BYTES_PER_SECOND = 125_000;

const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

const OUTPUT_OPTIONS: INodePropertyOptions[] = [
	{
		name: 'Simplified',
		value: 'simplified',
		description: 'Counts, totals and checks in about a dozen fields',
	},
	{
		name: 'Raw',
		value: 'raw',
		description: 'The full read: every unit, every T-12 line, summary and checks',
	},
];

/** Error context: the error carries the context object n8n shows and keeps. */
type WithContext = { context: IDataObject; description?: string | null };

/**
 * A paid read exists on the server but the node can't finish waiting for it. Puts the read ID in the error so the
 * user fetches it with Get Read instead of uploading (and paying) again.
 */
function withReadId(error: unknown, id: string, itemIndex: number): unknown {
	if (!(error instanceof NodeApiError || error instanceof NodeOperationError)) return error;
	const e = error as unknown as WithContext;
	e.context.readId = id;
	e.context.itemIndex ??= itemIndex;
	const before = e.description ? ` (${e.description})` : '';
	e.description = `Read ${id} was charged and is kept on the server for up to 1 hour. Use Get Read with this ID instead of running Read again.${before}`;
	return error;
}

function fileTooBig(this: IExecuteFunctions, bytes: number, itemIndex: number): NodeOperationError {
	return new NodeOperationError(
		this.getNode(),
		`The file is ${(bytes / 1024 / 1024).toFixed(1)} MB. The OrigamiPop API reads files up to 10 MB.`,
		{ itemIndex, description: 'Split the document or save a smaller PDF, then try again.' },
	);
}

/** The file's size from its metadata, without loading it, or undefined when n8n does not say. */
async function binarySize(this: IExecuteFunctions, binary: IBinaryData): Promise<number | undefined> {
	if (typeof binary.bytes === 'number' && Number.isFinite(binary.bytes)) return binary.bytes;
	if (binary.id) {
		try {
			const meta = await this.helpers.getBinaryMetadata(binary.id);
			if (Number.isFinite(meta.fileSize)) return meta.fileSize;
		} catch {
			return undefined;
		}
		return undefined;
	}
	// In-memory binary: the data is base64, so its decoded size is known without decoding it.
	if (typeof binary.data === 'string' && binary.data !== '') return Buffer.byteLength(binary.data, 'base64');
	return undefined;
}

function readIdOrThrow(
	this: IExecuteFunctions,
	value: unknown,
	label: string,
	itemIndex: number,
): string {
	const id = String(value ?? '').trim();
	if (!READ_ID_PATTERN.test(id)) {
		throw new NodeOperationError(
			this.getNode(),
			`${label} must look like rd_ followed by 22 letters or digits`,
			{ itemIndex, description: `Got: "${id.slice(0, 40)}"` },
		);
	}
	return id;
}

export class OrigamiPopRentRoll implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'OrigamiPop Rent Roll',
		name: 'origamiPopRentRoll',
		icon: { light: 'file:../../icons/origamipop.svg', dark: 'file:../../icons/origamipop.svg' },
		group: ['transform'],
		version: [1],
		subtitle: '={{$parameter["operation"] + ": " + $parameter["resource"]}}',
		description:
			'Read rent rolls and T-12 operating statements (PDF, CSV, Excel) into clean rows, and cross-check them',
		defaults: {
			name: 'OrigamiPop Rent Roll',
		},
		usableAsTool: true,
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		credentials: [
			{
				name: 'origamiPopApi',
				required: true,
			},
		],
		properties: [
			{
				displayName: 'Resource',
				name: 'resource',
				type: 'options',
				noDataExpression: true,
				options: [
					{ name: 'Document', value: 'document' },
					{ name: 'Account', value: 'account' },
				],
				default: 'document',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['document'] } },
				options: [
					{
						name: 'Read',
						value: 'read',
						description: 'Read a rent roll or T-12 file and wait for the result (uses 1 read)',
						action: 'Read a document',
					},
					{
						name: 'Get Read',
						value: 'get',
						description: 'Get a read by ID as JSON, an Excel file or a CSV file (free)',
						action: 'Get a read',
					},
					{
						name: 'Cross-Check',
						value: 'crossCheck',
						description: 'Compare a rent roll read with a T-12 read (free)',
						action: 'Cross check a rent roll and a T-12',
					},
				],
				default: 'read',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['account'] } },
				options: [
					{
						name: 'Get',
						value: 'get',
						description: 'Get the reads left on your key and your plan',
						action: 'Get account',
					},
				],
				default: 'get',
			},

			// Document > Read
			{
				displayName: 'Input Binary Field',
				name: 'binaryPropertyName',
				type: 'string',
				default: 'data',
				required: true,
				displayOptions: { show: { resource: ['document'], operation: ['read'] } },
				hint: 'The name of the input binary field that holds the file',
				description: 'PDF, CSV, XLSX or XLSM, up to 10 MB',
			},
			{
				displayName: 'Output',
				name: 'output',
				type: 'options',
				default: 'simplified',
				required: true,
				displayOptions: { show: { resource: ['document'], operation: ['read'] } },
				options: OUTPUT_OPTIONS,
				description: 'How much of the read to return',
			},
			{
				displayName: 'Options',
				name: 'options',
				type: 'collection',
				placeholder: 'Add option',
				default: {},
				displayOptions: { show: { resource: ['document'], operation: ['read'] } },
				options: [
					{
						displayName: 'Include Tenant Names',
						name: 'includeTenantNames',
						type: 'boolean',
						default: false,
						description:
							'Whether to return tenant names (off by default; least data). Commercial rent rolls only. On residential ones it returns personal names, which then go to any AI Agent using this node.',
					},
					{
						displayName: 'Max Wait (Seconds)',
						name: 'maxWait',
						type: 'number',
						typeOptions: { minValue: 10, maxValue: 900 },
						default: 300,
						description:
							'How long to wait for the read to finish. If it is still running, the node returns the read ID and status so you can get it later (results are kept for up to 1 hour).',
					},
				],
			},

			// Document > Get Read
			{
				displayName: 'Read ID',
				name: 'readId',
				type: 'string',
				default: '',
				required: true,
				placeholder: 'rd_3hT9cVqZr0aB1xYw2LmN4p',
				displayOptions: { show: { resource: ['document'], operation: ['get'] } },
				description: 'The ID from a Read operation. Results are kept for up to 1 hour.',
			},
			{
				displayName: 'Format',
				name: 'format',
				type: 'options',
				default: 'json',
				required: true,
				displayOptions: { show: { resource: ['document'], operation: ['get'] } },
				options: [
					{ name: 'JSON', value: 'json', description: 'The read as JSON' },
					{
						name: 'XLSX File',
						value: 'xlsx',
						description: 'An Excel workbook with Rent Roll, T-12, Unit Mix and Summary tabs',
					},
					{ name: 'CSV File', value: 'csv', description: 'One table as a CSV file' },
				],
			},
			{
				displayName: 'Output',
				name: 'output',
				type: 'options',
				default: 'simplified',
				required: true,
				displayOptions: { show: { resource: ['document'], operation: ['get'], format: ['json'] } },
				options: OUTPUT_OPTIONS,
				description: 'How much of the read to return',
			},
			{
				displayName: 'Table',
				name: 'table',
				type: 'options',
				default: 'auto',
				required: true,
				displayOptions: { show: { resource: ['document'], operation: ['get'], format: ['csv'] } },
				options: [
					{
						name: 'Default',
						value: 'auto',
						description: 'The rent roll if the read has one, else the T-12, else the unit mix',
					},
					{ name: 'Rent Roll', value: 'rent_roll' },
					{ name: 'Summary', value: 'summary' },
					{ name: 'T-12', value: 't12' },
					{ name: 'Unit Mix', value: 'unit_mix' },
				],
			},
			{
				displayName: 'Put Output File in Field',
				name: 'outputBinaryPropertyName',
				type: 'string',
				default: 'data',
				required: true,
				displayOptions: {
					show: { resource: ['document'], operation: ['get'], format: ['xlsx', 'csv'] },
				},
				hint: 'The name of the output binary field to put the file in',
			},

			// Document > Cross-Check
			{
				displayName: 'Rent Roll Read ID',
				name: 'rentRollReadId',
				type: 'string',
				default: '',
				required: true,
				placeholder: 'rd_...',
				displayOptions: { show: { resource: ['document'], operation: ['crossCheck'] } },
				description: 'The read that has the rent roll',
			},
			{
				displayName: 'T-12 Read ID',
				name: 't12ReadId',
				type: 'string',
				default: '',
				required: true,
				placeholder: 'rd_...',
				displayOptions: { show: { resource: ['document'], operation: ['crossCheck'] } },
				description: 'The read that has the T-12',
				hint: 'If one file holds both the rent roll and the T-12, use the same read ID twice',
			},
		],
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const returnData: INodeExecutionData[] = [];
		// Paid reads that finished (or timed out) earlier in this run. If a later item stops the node, n8n drops this
		// run's output, so the error has to name them: otherwise a re-run (or Retry On Fail) pays for them again.
		const charged: string[] = [];

		// Items run one at a time: the API allows 2 reads at once per key, so this stays well inside it.
		for (let i = 0; i < items.length; i++) {
			try {
				const resource = this.getNodeParameter('resource', i) as string;
				const operation = this.getNodeParameter('operation', i) as string;

				if (resource === 'account' && operation === 'get') {
					const res = await apiRequest.call(this, 'GET', '/v1/account', i);
					const account = res.body as IDataObject;
					const monthly = account.monthly as IDataObject | null;
					const readsLeft =
						Number(account.free_reads_left ?? 0) +
						Number(account.prepaid_credits ?? 0) +
						(monthly && monthly.active !== false ? Number(monthly.left ?? 0) : 0);
					returnData.push({ json: { reads_left: readsLeft, ...account }, pairedItem: { item: i } });
					continue;
				}

				if (resource !== 'document') {
					throw new NodeOperationError(this.getNode(), `Unknown resource: ${resource}`, {
						itemIndex: i,
					});
				}

				if (operation === 'read') {
					const out = await readDocument.call(this, i);
					returnData.push(out);
					if (typeof out.json.id === 'string') charged.push(out.json.id);
				} else if (operation === 'get') {
					returnData.push(await getRead.call(this, i));
				} else if (operation === 'crossCheck') {
					const rentRoll = readIdOrThrow.call(
						this,
						this.getNodeParameter('rentRollReadId', i),
						'Rent Roll Read ID',
						i,
					);
					const t12 = readIdOrThrow.call(
						this,
						this.getNodeParameter('t12ReadId', i),
						'T-12 Read ID',
						i,
					);
					const res = await apiRequest.call(this, 'GET', '/v1/crosscheck', i, {
						qs: { rent_roll: rentRoll, t12 },
					});
					returnData.push({ json: res.body as IDataObject, pairedItem: { item: i } });
				} else {
					throw new NodeOperationError(this.getNode(), `Unknown operation: ${operation}`, {
						itemIndex: i,
					});
				}
			} catch (error) {
				const context = (error as { context?: IDataObject }).context;
				if (this.continueOnFail()) {
					const description = (error as { description?: string }).description;
					const readId = context?.readId;
					// Only the keys error / message / details: n8n's Error output ("On Error: Continue (using error
					// output)") routes an item by its JSON only when it holds nothing else. (An item-level `error` would
					// route too, but n8n then cuts the JSON down to `error` and the read ID would be lost.)
					returnData.push({
						json: {
							error: (error as Error).message,
							...(description ? { message: description } : {}),
							...(typeof readId === 'string' ? { details: { id: readId } } : {}),
						},
						pairedItem: { item: i },
					});
					continue;
				}
				// Both error constructors hand back an existing error of their own type unchanged, so set the item here.
				if (context && context.itemIndex === undefined) context.itemIndex = i;
				// Wrap a plain Error first, so it keeps its own description and gets the same note and context.
				const typed =
					error instanceof NodeApiError || error instanceof NodeOperationError
						? error
						: new NodeOperationError(this.getNode(), error as Error, { itemIndex: i });
				if (charged.length) {
					const note = `Reads already charged earlier in this run: ${charged.join(', ')}. They are kept on the server for up to 1 hour: fetch them with Get Read instead of running this node again on the same files.`;
					const e = typed as unknown as WithContext;
					e.description = e.description ? `${e.description} ${note}` : note;
					e.context.chargedReadIds = [...charged];
				}
				if (typed !== error) throw typed;
				if (error instanceof NodeApiError)
					throw new NodeApiError(this.getNode(), error as unknown as JsonObject, { itemIndex: i });
				throw new NodeOperationError(this.getNode(), error as Error, { itemIndex: i });
			}
		}

		return [returnData];
	}
}

async function readDocument(this: IExecuteFunctions, i: number): Promise<INodeExecutionData> {
	const binaryPropertyName = this.getNodeParameter('binaryPropertyName', i) as string;
	const outputMode = this.getNodeParameter('output', i) as string;
	const options = this.getNodeParameter('options', i, {}) as {
		includeTenantNames?: boolean;
		maxWait?: number;
	};
	const requestedWait = Number(options.maxWait ?? 300);
	const maxWait = Number.isFinite(requestedWait)
		? Math.min(900, Math.max(10, Math.round(requestedWait)))
		: 300;

	const binary = this.helpers.assertBinaryData(i, binaryPropertyName);
	// Refuse an oversized file before loading it into memory.
	const knownSize = await binarySize.call(this, binary);
	if (knownSize !== undefined && knownSize > MAX_FILE_BYTES) throw fileTooBig.call(this, knownSize, i);
	const data = await this.helpers.getBinaryDataBuffer(i, binaryPropertyName);
	if (data.length === 0) {
		throw new NodeOperationError(this.getNode(), 'The file is empty', { itemIndex: i });
	}
	if (data.length > MAX_FILE_BYTES) throw fileTooBig.call(this, data.length, i);
	const { fileName, extension } = uploadFileName(
		binary.fileName,
		binary.fileExtension,
		binary.mimeType,
	);
	if (!extension) {
		throw new NodeOperationError(this.getNode(), 'The file must be a PDF, CSV, XLSX or XLSM file', {
			itemIndex: i,
			description: `Got "${fileName}" (${binary.mimeType ?? 'unknown type'}). Old .xls files: save as .xlsx first.`,
		});
	}

	const fields: Record<string, string> = {
		filename_ext: extension,
		include_tenant_names: options.includeTenantNames ? 'true' : 'false',
	};
	const multipart = buildMultipartBody(fields, {
		fieldName: 'file',
		fileName,
		data,
		contentType: binary.mimeType,
	});

	const started = Date.now();
	const firstWait = Math.min(60, maxWait);
	// Time to send the body at the slowest speed the API accepts, plus the server's wait, plus 30 s spare.
	const uploadSeconds = Math.ceil(multipart.body.length / MIN_UPLOAD_BYTES_PER_SECOND);
	let created;
	try {
		created = await apiRequest.call(this, 'POST', '/v1/reads', i, {
			qs: { wait: String(firstWait) },
			body: multipart.body,
			headers: {
				'content-type': multipart.contentType,
				'content-length': String(multipart.body.length),
			},
			timeoutMs: (firstWait + 30 + uploadSeconds) * 1000,
			max503Retries: 1,
		});
	} catch (error) {
		// No answer (timeout or dropped connection), or a gateway that gave up waiting: the API may have taken the
		// file and charged a read. Any other error is the API's own answer and is passed on as it is.
		const status = apiErrorInfo(error)?.statusCode;
		if (isTransportError(error) || status === 502 || status === 504) {
			// Edit the error in place: both error constructors hand back an existing error of their type unchanged,
			// ignoring a new message or description.
			const e = error as Error & WithContext;
			const detail = e.description;
			e.message = 'No answer from the OrigamiPop API while uploading the file';
			e.description = `The read may have started and been charged. Check Account > Get before you run this again, so the file is not read twice.${detail ? ` (${detail})` : ''}`;
		}
		if (error instanceof NodeApiError)
			throw new NodeApiError(this.getNode(), error as unknown as JsonObject, { itemIndex: i });
		throw new NodeOperationError(this.getNode(), error as Error, { itemIndex: i });
	}

	let read = created.body as IDataObject;
	const id = String(read.id ?? '');
	if (!READ_ID_PATTERN.test(id)) {
		throw new NodeOperationError(this.getNode(), 'The OrigamiPop API answered without a valid read ID', {
			itemIndex: i,
			description: `Got: "${id.slice(0, 40)}"`,
		});
	}
	const deadline = started + maxWait * 1000;

	// The read is paid for from here on. Polling handles its own retries so it can stay inside Max Wait, and any
	// error it gives up on names the read ID.
	let failures = 0;
	while ((read.status === 'queued' || read.status === 'running') && Date.now() < deadline) {
		await sleep(Math.min(POLL_INTERVAL_MS, Math.max(0, deadline - Date.now())));
		const remaining = deadline - Date.now();
		if (remaining <= 0) break;
		try {
			const res = await apiRequest.call(this, 'GET', `/v1/reads/${encodeURIComponent(id)}`, i, {
				retry: false,
				timeoutMs: Math.min(POLL_TIMEOUT_MS, Math.max(5_000, remaining)),
			});
			read = res.body as IDataObject;
			failures = 0;
		} catch (error) {
			const info = apiErrorInfo(error);
			const transient =
				isTransportError(error) ||
				(info !== undefined &&
					(info.statusCode >= 500 ||
						(info.statusCode === 429 && info.code !== 'too_many_failures')));
			failures++;
			if (!transient || failures > MAX_POLL_FAILURES) throw withReadId(error, id, i);
			const waitMs =
				info?.retryAfter !== undefined && info.retryAfter > 0
					? Math.min(info.retryAfter, 60) * 1000
					: Math.min(POLL_INTERVAL_MS * failures, 30_000);
			await sleep(Math.min(waitMs, Math.max(0, deadline - Date.now())));
		}
	}

	if (read.status === 'failed') {
		const err = (read.error ?? {}) as IDataObject;
		const failMessage =
			typeof err.message === 'string' && err.message ? err.message : 'The read failed';
		throw new NodeApiError(
			this.getNode(),
			{
				code: String(err.code ?? 'read_failed'),
				message: failMessage,
				id,
			},
			{
				message: failMessage,
				description: `Read ${id} failed with code ${String(err.code ?? 'read_failed')}. ${
					read.refunded ? 'The read was refunded.' : ''
				}`.trim(),
				itemIndex: i,
			},
		);
	}

	if (read.status !== 'done') {
		return {
			json: {
				id,
				status: read.status as string,
				timed_out: true,
				message: `Still reading after ${maxWait} seconds, or the API stopped answering. Use the Get Read operation with this ID within the hour.`,
			},
			pairedItem: { item: i },
		};
	}

	return {
		json: outputMode === 'raw' ? read : simplifyRead(read),
		pairedItem: { item: i },
	};
}

const CSV_TABLES = ['auto', 'rent_roll', 'summary', 't12', 'unit_mix'];

async function getRead(this: IExecuteFunctions, i: number): Promise<INodeExecutionData> {
	const id = readIdOrThrow.call(this, this.getNodeParameter('readId', i), 'Read ID', i);
	const format = this.getNodeParameter('format', i) as string;

	if (format === 'json') {
		const outputMode = this.getNodeParameter('output', i) as string;
		const res = await apiRequest.call(this, 'GET', `/v1/reads/${id}`, i);
		const read = res.body as IDataObject;
		const done = read.status === 'done';
		return {
			json: outputMode === 'raw' || !done ? read : simplifyRead(read),
			pairedItem: { item: i },
		};
	}

	const outputField = this.getNodeParameter('outputBinaryPropertyName', i) as string;
	const qs: IDataObject = { format };
	let fileName = `origamipop-${id}.xlsx`;
	let mimeType = XLSX_MIME;
	if (format === 'csv') {
		const table = this.getNodeParameter('table', i) as string;
		if (!CSV_TABLES.includes(table)) {
			throw new NodeOperationError(this.getNode(), `Unknown table: ${table}`, { itemIndex: i });
		}
		if (table !== 'auto') qs.table = table;
		fileName = `origamipop-${id}${table !== 'auto' ? `-${table}` : ''}.csv`;
		mimeType = 'text/csv';
	} else if (format !== 'xlsx') {
		throw new NodeOperationError(this.getNode(), `Unknown format: ${format}`, { itemIndex: i });
	}

	const res = await apiRequest.call(this, 'GET', `/v1/reads/${id}`, i, { qs, binary: true });
	const buffer = Buffer.isBuffer(res.body) ? res.body : Buffer.from(res.body as ArrayBuffer);
	const binaryData = await this.helpers.prepareBinaryData(buffer, fileName, mimeType);
	return {
		json: {
			id,
			format,
			...(qs.table ? { table: qs.table } : {}),
			file_name: fileName,
			bytes: buffer.length,
		},
		binary: { [outputField]: binaryData },
		pairedItem: { item: i },
	};
}

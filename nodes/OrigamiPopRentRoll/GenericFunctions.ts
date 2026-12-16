// ✦ OrigamiPop: imagined by a human, built by AI.
// HTTP helpers for the OrigamiPop API: one request function, error mapping and the read summary.

import type {
	IDataObject,
	IExecuteFunctions,
	IHttpRequestMethods,
	IHttpRequestOptions,
	JsonObject,
} from 'n8n-workflow';
import { NodeApiError, NodeOperationError, sleep } from 'n8n-workflow';

export const API_BASE_URL = 'https://api.origamipop.app';
export const CREDENTIAL_NAME = 'origamiPopApi';
/** Keep in step with package.json "version" (test/multipart.test.mjs checks it). */
export const PACKAGE_VERSION = '0.1.3';
export const USER_AGENT = `n8n-nodes-origamipop/${PACKAGE_VERSION}`;

/** Retries for 429 and 503 answers, and the longest single wait we honour. */
const MAX_RETRIES = 3;
const MAX_RETRY_WAIT_SECONDS = 60;

export interface ApiResponse {
	statusCode: number;
	headers: Record<string, unknown>;
	body: unknown;
}

export interface ApiRequestOptions {
	qs?: IDataObject;
	body?: Buffer | IDataObject;
	headers?: Record<string, string>;
	/** Return the body as a Buffer (CSV and XLSX downloads). */
	binary?: boolean;
	timeoutMs?: number;
	/** Retry 429/503 answers after their retry_after (default true). */
	retry?: boolean;
	/** Most retries for a 503 answer (default MAX_RETRIES). Uploads use 1: a late 503 counts as a failure. */
	max503Retries?: number;
}

interface ApiErrorBody {
	error?: { code?: string; message?: string; status?: string; retry_after?: number };
}

/** What we know about an error the API answered with (status, code, retry_after). */
export interface ApiErrorInfo {
	statusCode: number;
	code: string;
	retryAfter?: number;
}

// n8n-core wraps every error from httpRequestWithAuthentication in a NodeApiError, so the error type can't tell an
// API answer from a dropped connection. These two registries can.
const apiErrorInfos = new WeakMap<object, ApiErrorInfo>();
const transportErrors = new WeakSet<object>();

/** Status, code and retry_after when the error is an answer from the API, else undefined. */
export function apiErrorInfo(error: unknown): ApiErrorInfo | undefined {
	return error && typeof error === 'object' ? apiErrorInfos.get(error) : undefined;
}

/** Whether the error means no answer came back (timeout, dropped or refused connection). */
export function isTransportError(error: unknown): boolean {
	return !!error && typeof error === 'object' && transportErrors.has(error);
}

function toText(body: unknown): string {
	if (Buffer.isBuffer(body)) return body.toString('utf8');
	if (body instanceof ArrayBuffer) return Buffer.from(body).toString('utf8');
	if (typeof body === 'string') return body;
	return '';
}

/** The API's {error:{code,message}} from any body type, or undefined. */
export function parseApiError(body: unknown): ApiErrorBody['error'] | undefined {
	let parsed: unknown = body;
	if (Buffer.isBuffer(body) || body instanceof ArrayBuffer || typeof body === 'string') {
		try {
			parsed = JSON.parse(toText(body));
		} catch {
			return undefined;
		}
	}
	if (parsed && typeof parsed === 'object' && 'error' in parsed) {
		const err = (parsed as ApiErrorBody).error;
		if (err && typeof err === 'object') return err;
	}
	return undefined;
}

function retryAfterSeconds(response: ApiResponse): number {
	const fromBody = parseApiError(response.body)?.retry_after;
	const header = response.headers['retry-after'];
	const fromHeader =
		typeof header === 'string' || typeof header === 'number' ? Number(header) : NaN;
	const value = Number.isFinite(fromBody) ? Number(fromBody) : fromHeader;
	if (!Number.isFinite(value) || value < 1) return 5;
	return Math.min(value, MAX_RETRY_WAIT_SECONDS);
}

/** Turns a non-2xx answer into a NodeApiError that carries the API's code and message. */
export function apiError(
	this: IExecuteFunctions,
	response: ApiResponse,
	itemIndex: number,
): NodeApiError {
	const err = parseApiError(response.body);
	const code = err?.code ?? 'http_error';
	const message =
		typeof err?.message === 'string' && err.message
			? err.message
			: `The OrigamiPop API answered HTTP ${response.statusCode}`;
	const errorBody: JsonObject = {
		code,
		message,
		...(err?.retry_after !== undefined ? { retry_after: err.retry_after } : {}),
	};
	const error = new NodeApiError(this.getNode(), errorBody, {
		message,
		description: `Error code: ${code}. Docs: https://api.origamipop.app/docs`,
		httpCode: String(response.statusCode),
		itemIndex,
	});
	const retryAfter = Number(err?.retry_after);
	apiErrorInfos.set(error, {
		statusCode: response.statusCode,
		code,
		...(Number.isFinite(retryAfter) ? { retryAfter } : {}),
	});
	return error;
}

/** A request that got no answer: tagged so callers can tell it from an API error. */
function transportError(
	this: IExecuteFunctions,
	cause: unknown,
	itemIndex: number,
): NodeOperationError {
	const detail = cause instanceof Error ? cause.message : String(cause);
	const error = new NodeOperationError(this.getNode(), 'No answer from the OrigamiPop API', {
		itemIndex,
		description: detail,
	});
	transportErrors.add(error);
	return error;
}

/**
 * One call to the API with the OrigamiPop credential. Answers with the status, headers and body; throws a
 * NodeApiError on any non-2xx answer (after retrying 429 and 503 up to 3 times), and a NodeOperationError that
 * isTransportError() recognises when no answer came back.
 */
export async function apiRequest(
	this: IExecuteFunctions,
	method: IHttpRequestMethods,
	path: string,
	itemIndex: number,
	options: ApiRequestOptions = {},
): Promise<ApiResponse> {
	const request: IHttpRequestOptions = {
		method,
		url: `${API_BASE_URL}${path}`,
		headers: { 'user-agent': USER_AGENT, accept: 'application/json', ...(options.headers ?? {}) },
		returnFullResponse: true,
		ignoreHttpStatusErrors: true,
		timeout: options.timeoutMs ?? 120_000,
	};
	if (options.qs) request.qs = options.qs;
	if (options.body !== undefined) request.body = options.body;
	if (options.binary) {
		request.encoding = 'arraybuffer';
		request.json = false;
		request.headers = { ...request.headers, accept: '*/*' };
	} else if (!Buffer.isBuffer(options.body)) {
		request.json = true;
	}

	for (let attempt = 0; ; attempt++) {
		let raw: { statusCode: number; headers?: Record<string, unknown>; body: unknown };
		try {
			raw = (await this.helpers.httpRequestWithAuthentication.call(
				this,
				CREDENTIAL_NAME,
				request,
			)) as typeof raw;
		} catch (error) {
			// HTTP error statuses don't throw (ignoreHttpStatusErrors), so this is a timeout or a dropped connection.
			throw transportError.call(this, error, itemIndex);
		}
		const response: ApiResponse = {
			statusCode: raw.statusCode,
			headers: raw.headers ?? {},
			body: raw.body,
		};
		if (response.statusCode >= 200 && response.statusCode < 300) {
			if (!options.binary && typeof response.body === 'string' && response.body !== '') {
				try {
					response.body = JSON.parse(response.body);
				} catch {
					// Not JSON; keep the text.
				}
			}
			return response;
		}
		const errorCode = parseApiError(response.body)?.code;
		// too_many_failures lasts up to an hour, longer than any wait here, so retrying only adds failures.
		const retryable =
			(response.statusCode === 429 && errorCode !== 'too_many_failures') ||
			(response.statusCode === 503 && attempt < (options.max503Retries ?? MAX_RETRIES));
		if (retryable && options.retry !== false && attempt < MAX_RETRIES) {
			await sleep(retryAfterSeconds(response) * 1000);
			continue;
		}
		throw apiError.call(this, response, itemIndex);
	}
}

type Obj = Record<string, unknown>;

function asObj(value: unknown): Obj | null {
	return value && typeof value === 'object' && !Array.isArray(value) ? (value as Obj) : null;
}

function countFlags(rows: unknown): number {
	if (!Array.isArray(rows)) return 0;
	let count = 0;
	for (const row of rows) {
		const flags = asObj(row)?.flags;
		if (Array.isArray(flags) && flags.length > 0) count++;
	}
	return count;
}

/** The short form of a read: what most workflows need, in about a dozen fields. */
export function simplifyRead(read: IDataObject): IDataObject {
	const result = asObj(read.result);
	const summary = asObj(read.summary);
	const verification = asObj(read.verification);
	const rentRoll = asObj(result?.rent_roll);
	const t12 = asObj(result?.t12);
	const unitMix = asObj(result?.unit_mix);
	const property = asObj(result?.property);

	const kinds: string[] = [];
	if (rentRoll) kinds.push('rent_roll');
	if (unitMix) kinds.push('unit_mix');
	if (t12) kinds.push('t12');

	const rr = asObj(summary?.rentRoll);
	const t = asObj(summary?.t12);
	const checks = Array.isArray(verification?.checks) ? (verification?.checks as unknown[]) : [];
	const failedChecks = checks.filter((c) => asObj(c)?.result === 'fail').length;
	const crossChecks = Array.isArray(verification?.cross_checks)
		? (verification?.cross_checks as unknown[])
		: undefined;

	const simple: IDataObject = {
		id: read.id as string,
		status: read.status as string,
		kind: kinds.length ? kinds.join('+') : null,
		property_name: (property?.name as string | null) ?? null,
		as_of_date: (property?.as_of_date as string | null) ?? null,
		rent_roll: rr
			? {
					units: rr.units as number,
					occupied: rr.occupied as number,
					occupancy: rr.occupancy as number,
					monthly_in_place_rent: rr.monthlyInPlaceRent as number,
					annual_in_place_rent: rr.annualInPlaceRent as number,
					avg_market_rent: (rr.avgMarketRent as number | null) ?? null,
				}
			: null,
		t12: t
			? {
					months: Array.isArray(t.months) ? (t.months as string[]).length : 0,
					first_month: Array.isArray(t.months) ? ((t.months as string[])[0] ?? null) : null,
					last_month: Array.isArray(t.months)
						? ((t.months as string[])[(t.months as string[]).length - 1] ?? null)
						: null,
					total_income: t.totalIncome as number,
					total_expenses: t.totalExpenses as number,
					noi: t.noi as number,
					expense_ratio: (t.expenseRatio as number | null) ?? null,
				}
			: null,
		all_checks_passed: (verification?.all_checks_passed as boolean | undefined) ?? null,
		failed_checks: failedChecks,
		flagged_rows:
			countFlags(rentRoll?.units) + countFlags(t12?.lines) + countFlags(unitMix?.unit_types),
		warnings: Array.isArray(result?.warnings) ? (result?.warnings as string[]) : [],
		expires_at: (read.expires_at as string | null) ?? null,
	};
	if (crossChecks) {
		simple.cross_checks = crossChecks.map((c) => {
			const o = asObj(c) ?? {};
			return { name: o.name, result: o.result, detail: o.detail } as IDataObject;
		});
	}
	return simple;
}

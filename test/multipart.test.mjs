// ✦ OrigamiPop: imagined by a human, built by AI.
// Offline tests for the hand-built multipart body and file-name sanitizing. Run after the build: npm test.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const mp = require('../dist/nodes/OrigamiPopRentRoll/multipart.js');
const gf = require('../dist/nodes/OrigamiPopRentRoll/GenericFunctions.js');

test('sanitizeFileName drops quotes, CR/LF, paths and non-ASCII', () => {
	assert.equal(mp.sanitizeFileName('rent "roll".pdf'), 'rent _roll_.pdf');
	assert.equal(mp.sanitizeFileName('a\r\nContent-Type: evil.csv'), 'a__Content-Type_ evil.csv');
	assert.equal(mp.sanitizeFileName('C:\\Users\\x\\Desktop\\t12.xlsx'), 't12.xlsx');
	assert.equal(mp.sanitizeFileName('../../etc/passwd'), 'passwd');
	assert.equal(mp.sanitizeFileName('Mietübersicht.csv'), 'Miet_bersicht.csv');
	assert.equal(mp.sanitizeFileName(''), 'document');
	assert.equal(mp.sanitizeFileName(undefined), 'document');
	assert.equal(mp.sanitizeFileName('...'), 'document');
	const long = mp.sanitizeFileName('x'.repeat(300) + '.pdf');
	assert.equal(long.length, 120);
	assert.ok(long.endsWith('.pdf'));
	for (const bad of ['"', '\r', '\n', '\\', '/', ';']) {
		assert.ok(!mp.sanitizeFileName(`a${bad}b.pdf`).includes(bad), `still has ${JSON.stringify(bad)}`);
	}
});

test('uploadFileName adds the extension from the binary when the name lacks one', () => {
	assert.deepEqual(mp.uploadFileName('rentroll', 'csv', 'text/csv'), {
		fileName: 'rentroll.csv',
		extension: 'csv',
	});
	assert.deepEqual(mp.uploadFileName('scan', undefined, 'application/pdf'), {
		fileName: 'scan.pdf',
		extension: 'pdf',
	});
	assert.deepEqual(mp.uploadFileName('book.XLSX', undefined, undefined), {
		fileName: 'book.XLSX',
		extension: 'xlsx',
	});
	assert.equal(mp.uploadFileName('old.xls', 'xls', 'application/vnd.ms-excel').extension, '');
});

test('buildMultipartBody makes a well-formed body', () => {
	const data = Buffer.from('Unit,Rent\n101,1200\n');
	const { body, contentType, boundary } = mp.buildMultipartBody(
		{ filename_ext: 'csv', include_tenant_names: 'false' },
		{ fieldName: 'file', fileName: 'my "rent"\r\nroll.csv', data },
		() => 'BOUNDARY123',
	);
	assert.equal(boundary, 'BOUNDARY123');
	assert.equal(contentType, 'multipart/form-data; boundary=BOUNDARY123');
	const text = body.toString('utf8');
	const expected =
		'--BOUNDARY123\r\nContent-Disposition: form-data; name="filename_ext"\r\n\r\ncsv\r\n' +
		'--BOUNDARY123\r\nContent-Disposition: form-data; name="include_tenant_names"\r\n\r\nfalse\r\n' +
		'--BOUNDARY123\r\nContent-Disposition: form-data; name="file"; filename="my _rent___roll.csv"\r\n' +
		'Content-Type: text/csv\r\n\r\n' +
		'Unit,Rent\n101,1200\n' +
		'\r\n--BOUNDARY123--\r\n';
	assert.equal(text, expected);
});

test('buildMultipartBody keeps binary bytes intact and picks a fresh boundary on collision', () => {
	const data = Buffer.from([0x25, 0x50, 0x44, 0x46, 0x00, 0xff, 0x0d, 0x0a, 0x80]);
	const withCollision = Buffer.concat([data, Buffer.from('FIRST')]);
	const boundaries = ['FIRST', 'SECOND'];
	const { body, boundary } = mp.buildMultipartBody(
		{},
		{ fieldName: 'file', fileName: 'x.pdf', data: withCollision },
		() => boundaries.shift(),
	);
	assert.equal(boundary, 'SECOND');
	const start = body.indexOf('\r\n\r\n') + 4;
	const end = body.lastIndexOf(Buffer.from('\r\n--SECOND--\r\n'));
	assert.deepEqual(body.subarray(start, end), withCollision);
	assert.ok(body.toString('latin1').includes('Content-Type: application/pdf'));
});

test('buildMultipartBody uses a random boundary by default', () => {
	const a = mp.buildMultipartBody({}, { fieldName: 'file', fileName: 'a.csv', data: Buffer.from('x') });
	const b = mp.buildMultipartBody({}, { fieldName: 'file', fileName: 'a.csv', data: Buffer.from('x') });
	assert.match(a.boundary, /^----OrigamiPopBoundary[0-9a-f]{32}$/);
	assert.notEqual(a.boundary, b.boundary);
});

test('buildMultipartBody refuses unsafe field names and values', () => {
	const file = { fieldName: 'file', fileName: 'a.csv', data: Buffer.from('x') };
	assert.throws(() => mp.buildMultipartBody({ 'bad"name': 'x' }, file));
	assert.throws(() => mp.buildMultipartBody({ ok: 'line\r\nbreak' }, file));
	assert.throws(() => mp.buildMultipartBody({}, { ...file, fieldName: 'fi le' }));
});

test('parseApiError reads the error from JSON, text and buffers', () => {
	const body = { error: { code: 'no_credits', message: 'No reads left on this key.' } };
	assert.deepEqual(gf.parseApiError(body), body.error);
	assert.deepEqual(gf.parseApiError(JSON.stringify(body)), body.error);
	assert.deepEqual(gf.parseApiError(Buffer.from(JSON.stringify(body))), body.error);
	assert.equal(gf.parseApiError('<html>'), undefined);
});

test('simplifyRead counts flagged rows and failed checks', () => {
	const read = {
		id: 'rd_aaaaaaaaaaaaaaaaaaaaaa',
		status: 'done',
		expires_at: '2026-12-12T20:00:00.000Z',
		result: {
			property: { name: 'Maple Court', as_of_date: '2026-11-30' },
			rent_roll: { units: [{ flags: [] }, { flags: ['unsure'] }], reported_totals: {} },
			unit_mix: null,
			t12: null,
			warnings: [],
		},
		summary: {
			rentRoll: {
				units: 2,
				occupied: 1,
				occupancy: 0.5,
				monthlyInPlaceRent: 1200,
				annualInPlaceRent: 14400,
				avgMarketRent: 1250,
			},
			t12: null,
		},
		verification: {
			all_checks_passed: false,
			checks: [{ result: 'pass' }, { result: 'fail' }],
		},
	};
	const s = gf.simplifyRead(read);
	assert.equal(s.kind, 'rent_roll');
	assert.equal(s.flagged_rows, 1);
	assert.equal(s.failed_checks, 1);
	assert.equal(s.all_checks_passed, false);
	assert.equal(s.rent_roll.units, 2);
	assert.equal(s.t12, null);
	assert.ok(Object.keys(s).length <= 15);
});

test('sanitizeFileName caps the length when the tail after the last dot is long', () => {
	const name = mp.sanitizeFileName('a.' + 'b'.repeat(200));
	assert.equal(name.length, 120);
	assert.ok(mp.sanitizeFileName('x'.repeat(300) + '.xlsm').endsWith('.xlsm'));
});

test('User-Agent version matches package.json', () => {
	const pkg = require('../package.json');
	assert.equal(gf.PACKAGE_VERSION, pkg.version);
	assert.equal(gf.USER_AGENT, `n8n-nodes-origamipop/${pkg.version}`);
});

function fakeContext(responses) {
	const calls = [];
	return {
		calls,
		getNode: () => ({ name: 'OrigamiPop', type: 'origamiPopRentRoll', typeVersion: 1, parameters: {} }),
		helpers: {
			httpRequestWithAuthentication: async (_cred, req) => {
				calls.push(req);
				return responses[Math.min(calls.length - 1, responses.length - 1)];
			},
		},
	};
}

test('apiRequest does not retry 429 too_many_failures', async () => {
	const ctx = fakeContext([
		{
			statusCode: 429,
			headers: {},
			body: { error: { code: 'too_many_failures', message: 'Too many failed uploads', retry_after: 1 } },
		},
	]);
	await assert.rejects(gf.apiRequest.call(ctx, 'POST', '/v1/reads', 0, { body: Buffer.from('x') }), /Too many/);
	assert.equal(ctx.calls.length, 1);
});

test('apiRequest retries a 503 on upload only once', async () => {
	const busy = { statusCode: 503, headers: {}, body: { error: { code: 'busy', message: 'Busy', retry_after: 1 } } };
	const ctx = fakeContext([busy]);
	await assert.rejects(
		gf.apiRequest.call(ctx, 'POST', '/v1/reads', 0, { body: Buffer.from('x'), max503Retries: 1 }),
		/Busy/,
	);
	assert.equal(ctx.calls.length, 2);
});

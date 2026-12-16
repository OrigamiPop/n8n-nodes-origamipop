// ✦ OrigamiPop: imagined by a human, built by AI.
// Offline test: when a later item stops the node, the error names the reads already charged in that run
// (review 2026-12-15, INPUT-1). Run after the build: npm test.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { OrigamiPopRentRoll } = require('../dist/nodes/OrigamiPopRentRoll/OrigamiPopRentRoll.node.js');

const READ_ID = 'rd_' + 'A'.repeat(22);

function context({ continueOnFail = false } = {}) {
	const params = { resource: 'document', operation: 'read', binaryPropertyName: 'data', output: 'raw', options: {} };
	const posts = [];
	return {
		posts,
		getInputData: () => [{ json: {} }, { json: {} }],
		getNodeParameter: (name, _i, fallback) => params[name] ?? fallback,
		getNode: () => ({ id: '1', name: 'OrigamiPop', type: 'origamiPopRentRoll', typeVersion: 1, position: [0, 0], parameters: {} }),
		continueOnFail: () => continueOnFail,
		helpers: {
			// Item 0 is a real file; item 1 is empty, so it fails before any upload.
			assertBinaryData: (i) => ({ fileName: 'rent-roll.pdf', fileExtension: 'pdf', mimeType: 'application/pdf', bytes: i === 0 ? 9 : 0 }),
			getBinaryDataBuffer: async (i) => (i === 0 ? Buffer.from('%PDF-1.4\n') : Buffer.alloc(0)),
			httpRequestWithAuthentication: async (_cred, req) => {
				posts.push(`${req.method} ${req.url}`);
				return { statusCode: 201, headers: {}, body: { id: READ_ID, status: 'done', result: {} } };
			},
		},
	};
}

test('a later failure names the reads already charged in this run', async () => {
	const ctx = context();
	await assert.rejects(
		() => new OrigamiPopRentRoll().execute.call(ctx),
		(error) => {
			assert.match(error.message, /empty/);
			assert.match(String(error.description), new RegExp(`already charged earlier in this run: ${READ_ID}`));
			assert.match(String(error.description), /Get Read/);
			assert.deepEqual(error.context.chargedReadIds, [READ_ID]);
			return true;
		},
	);
	assert.equal(ctx.posts.length, 1, 'only item 0 was uploaded');
});

test('a failure on the first item adds no charged-reads note', async () => {
	const ctx = context();
	ctx.getInputData = () => [{ json: {} }];
	ctx.helpers.getBinaryDataBuffer = async () => Buffer.alloc(0);
	await assert.rejects(
		() => new OrigamiPopRentRoll().execute.call(ctx),
		(error) => {
			assert.doesNotMatch(String(error.description ?? ''), /already charged/);
			return true;
		},
	);
});

test('with Continue On Fail the finished read is kept and the failure becomes an item', async () => {
	const ctx = context({ continueOnFail: true });
	const [out] = await new OrigamiPopRentRoll().execute.call(ctx);
	assert.equal(out.length, 2);
	assert.equal(out[0].json.id, READ_ID);
	assert.match(out[1].json.error, /empty/);
});

test('a plain error on a later item is wrapped and still names the charged reads', async () => {
	const ctx = context();
	ctx.helpers.getBinaryDataBuffer = async (i) => {
		if (i === 1) throw new Error('disk read failed');
		return Buffer.from('%PDF-1.4\n');
	};
	await assert.rejects(
		() => new OrigamiPopRentRoll().execute.call(ctx),
		(error) => {
			assert.equal(error.constructor.name, 'NodeOperationError');
			assert.match(error.message, /disk read failed/);
			assert.match(String(error.description), new RegExp(`already charged earlier in this run: ${READ_ID}`));
			assert.deepEqual(error.context.chargedReadIds, [READ_ID]);
			return true;
		},
	);
});

test('an API error on a later item keeps its type and names the charged reads', async () => {
	const ctx = context();
	ctx.helpers.assertBinaryData = () => ({ fileName: 'rent-roll.pdf', fileExtension: 'pdf', mimeType: 'application/pdf', bytes: 9 });
	ctx.helpers.getBinaryDataBuffer = async () => Buffer.from('%PDF-1.4\n');
	let n = 0;
	ctx.helpers.httpRequestWithAuthentication = async () => {
		n += 1;
		if (n === 1) return { statusCode: 201, headers: {}, body: { id: READ_ID, status: 'done', result: {} } };
		return { statusCode: 402, headers: {}, body: { error: 'out_of_reads', message: 'No reads left.' } };
	};
	await assert.rejects(
		() => new OrigamiPopRentRoll().execute.call(ctx),
		(error) => {
			assert.equal(error.constructor.name, 'NodeApiError');
			assert.match(String(error.description), new RegExp(`already charged earlier in this run: ${READ_ID}`));
			assert.deepEqual(error.context.chargedReadIds, [READ_ID]);
			return true;
		},
	);
});

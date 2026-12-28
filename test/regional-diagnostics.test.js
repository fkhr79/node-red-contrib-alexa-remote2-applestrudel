const assert = require('node:assert/strict');
const { test } = require('node:test');
const { EventEmitter } = require('node:events');
const https = require('node:https');
const { account, mount, mockHttp } = require('./helpers/flow');

function regional(t, owner) {
	const node = mount(t, 'init', owner, { option: 'regionalDiagnostics' });
	return async () => {
		const before = node.sent.length;
		await node.input({ payload: 'start', topic: 'private-input', extra: 'private-input' });
		assert.deepEqual(node.errors, []);
		assert.equal(node.sent.length, before + 1);
		const output = node.sent.at(-1);
		assert.deepEqual(Object.keys(output), ['payload']);
		assert.doesNotMatch(JSON.stringify([output, node.statuses]), /private-/);
		return output.payload;
	};
}

// Keep Node's real ClientRequest and v9's response handling, but never open a socket.
function transport(t) {
	const requests = [];
	t.mock.method(https.globalAgent, 'addRequest', request => requests.push(request));
	return (index, statusCode, body) => {
		const request = requests[index];
		assert.ok(request, `missing request ${index}`);
		const response = Object.assign(new EventEmitter(), { headers: {}, statusCode });
		request.emit('response', response);
		response.emit('data', Buffer.from(JSON.stringify(body)));
		response.emit('end');
		return request.host;
	};
}

function connectedAccount() {
	const owner = account();
	delete owner.alexa.httpsGet;
	owner.alexa.lastAuthCheck = Date.now();
	owner.alexa.baseUrl = 'alexa.amazon.ca';
	return Object.assign(owner, {
		alexaServiceHost: 'pitangui.amazon.com', amazonPage: 'amazon.com', acceptLanguage: 'en-US',
	});
}

test('regional: keep the original request trace when observing a device query', t => {
	const { alexa } = connectedAccount();
	const send = t.mock.method(require('alexa-remote2').prototype, 'httpsGetCall', () => {});
	const trace = {};
	alexa.httpsGetCall('/api/devices-v2/device', () => {}, {}, trace);
	assert.equal(send.mock.callCount(), 1);
	assert.equal(send.mock.calls[0].arguments[3], trace);
});

test('regional: read without signing in or forwarding arbitrary settings, even with Events off', async t => {
	const owner = Object.assign(account(), {
		alexaServiceHost: 'private-device.amazon.com', amazonPage: 'amazon.com/private-name',
		pushDispatchHost: 'private-host', acceptLanguage: 'private-locale', usePushConnection: false,
	});
	owner.setState('UNINITIALISED');
	const read = regional(t, owner);
	assert.deepEqual(await read(), {
		configured: { serviceHost: 'other', amazonPage: 'other', language: 'other', pushHost: 'other' },
		detected: { amazonPage: null, websiteApiHost: null, serviceHost: null, pushHost: null },
		verification: { deviceQuery: 'unseen', pushConnection: 'disabled', pushEvents: 'disabled', volumeEvents: null },
	});
	assert.deepEqual(owner.requests, []);
});

test('regional: distinguish settings, sign-in page, assigned endpoint and actual device response', async t => {
	const respond = transport(t);
	const owner = connectedAccount();
	const client = owner.alexa;
	client.cookieData = { amazonPage: 'amazon.ca', account: 'private-name' };
	const assigned = new Promise((resolve, reject) => client.getEndpoints((err, value) => err ? reject(err) : resolve(value)));
	respond(0, 200, { websiteApiUrl: 'https://alexa.amazon.ca', unrelated: 'private-url' });
	assert.equal((await assigned).websiteApiUrl, 'https://alexa.amazon.ca');
	client.baseUrl = 'layla.amazon.de';
	const query = client.initDevicesExt();
	client.baseUrl = 'alexa.amazon.fr';
	const read = regional(t, owner);
	const during = await read();
	assert.equal(during.verification.deviceQuery, 'pending');
	assert.equal(during.detected.serviceHost, null);
	assert.equal(respond(1, 200, { devices: [{ serialNumber: 'private-device' }] }), 'layla.amazon.de');
	await query;
	assert.deepEqual(await read(), {
		configured: { serviceHost: 'pitangui.amazon.com', amazonPage: 'amazon.com', language: 'en-US', pushHost: null },
		detected: { amazonPage: 'amazon.ca', websiteApiHost: 'alexa.amazon.ca', serviceHost: 'layla.amazon.de', pushHost: null },
		verification: { deviceQuery: 'passed', pushConnection: 'unseen', pushEvents: 'unseen', volumeEvents: null },
	});
	assert.equal(during.verification.deviceQuery, 'pending');
	assert.equal(https.globalAgent.addRequest.mock.callCount(), 2);
});

test('regional: a failed HTTP status or invalid list is not a pass, even if v9 accepts JSON', async t => {
	const respond = transport(t);
	const owner = connectedAccount();
	const read = regional(t, owner);
	for (const [index, code, body] of [[0, 200, { devices: [] }], [1, 403, { devices: [] }], [2, 200, { error: 'private-error' }]]) {
		const query = owner.alexa.getDevicesPromise();
		respond(index, code, body);
		assert.deepEqual(await query, body);
		const result = await read();
		assert.equal(result.verification.deviceQuery, index ? 'failed' : 'passed');
		assert.equal(result.detected.serviceHost, index ? null : 'alexa.amazon.ca');
		assert.equal(result.detected.amazonPage, null);
	}
});

test('regional: invalid entries do not count as a usable device list', async t => {
	const respond = transport(t);
	const owner = connectedAccount();
	const read = regional(t, owner);
	const malformed = [null, {}, { serialNumber: 123 }, { serialNumber: '' }];
	for (const [index, device] of malformed.entries()) {
		const query = owner.alexa.getDevicesPromise();
		respond(index, 200, { devices: [device] });
		assert.deepEqual(await query, { devices: [device] });
		const result = await read();
		assert.equal(result.verification.deviceQuery, 'failed');
		assert.equal(result.detected.serviceHost, null);
	}
});

test('regional: only the retry that actually answered counts, with no second diagnostic request', async t => {
	const respond = transport(t);
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const owner = connectedAccount();
	const query = owner.alexa.getDevicesPromise();
	respond(0, 503, {});
	owner.alexa.baseUrl = 'alexa.amazon.co.jp';
	t.mock.timers.tick(1000);
	respond(1, 200, { devices: [] });
	await query;
	const result = await regional(t, owner)();
	assert.equal(result.detected.serviceHost, 'alexa.amazon.co.jp');
	assert.equal(result.verification.deviceQuery, 'passed');
	assert.equal(https.globalAgent.addRequest.mock.callCount(), 2);
});

test('regional: ignore stale replies across queries, accounts and reset', async t => {
	const respond = transport(t);
	const a = connectedAccount(), b = connectedAccount();
	const readA = regional(t, a), readB = regional(t, b);
	const earlier = a.alexa.getDevicesPromise();
	const parallel = b.alexa.getDevicesPromise();
	a.alexa.baseUrl = 'private-host.amazon.de';
	const newer = a.alexa.getDevicesPromise();
	respond(2, 200, { devices: [] });
	respond(0, 200, { devices: [] });
	await Promise.all([earlier, newer]);
	assert.equal((await readA()).detected.serviceHost, 'other');
	assert.equal((await readB()).verification.deviceQuery, 'pending');
	b.alexa.resetExt();
	respond(1, 200, { devices: [] });
	await parallel;
	assert.equal((await readB()).verification.deviceQuery, 'unseen');
});

test('regional: without transport evidence never infer the server from the configured URL', async t => {
	const owner = connectedAccount();
	mockHttp(t, owner, { statusCode: 200, text: '{"devices":[]}' });
	await owner.alexa.getDevicesPromise();
	const result = await regional(t, owner)();
	assert.equal(result.detected.serviceHost, null);
	assert.equal(result.verification.deviceQuery, 'unseen');
});

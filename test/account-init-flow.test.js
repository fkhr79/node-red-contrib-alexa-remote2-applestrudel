const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const https = require('node:https');
const { test } = require('node:test');
const { setImmediate } = require('node:timers/promises');
const Remote = require('../lib/alexa-remote-ext');
const tools = require('../lib/common');
const registerAccount = require('../nodes/alexa-remote-account');
const { mockHttp, mount } = require('./helpers/flow');

const DAY = 24 * 60 * 60 * 1000;

function fixture(t, options = {}, register = registerAccount) {
	const events = new EventEmitter();
	const context = { global: new Map() };
	const starts = [], pending = [], errors = [];
	t.mock.timers.enable({ apis: ['Date', 'setTimeout'], now: Date.UTC(2025, 0, 1) });
	t.mock.method(tools, 'portAvailable', async () => {});

	// The account creates a new client on every start. Simulate sign-in and
	// unrelated services, but keep initExt, updateExt and the device request.
	const empty = async () => [];
	t.mock.method(Remote.prototype, 'init', function (config, done) {
		starts.push(config.cookie?.generation);
		this._options = config;
		this.baseUrl = 'example.invalid';
		this.cookieData = { loginCookie: true, generation: starts.length };
		this.checkAuthentication = callback => callback(true);
		Object.assign(this, {
			getAccountPromise: empty, getCustomerId: async () => 'owner',
			getNotificationsPromise: async () => ({ notifications: [] }),
			getBluetoothPromise: async () => ({ bluetoothStates: [] }),
			getAutomationRoutinesPromise: empty, getMusicProvidersPromise: empty,
			initSmarthomeSimplifiedExt: empty, initSmarthomeColorsExt: empty,
			getSkillsExt: empty, getListsV2Promise: empty,
		});
		done(null);
	});
	t.mock.method(https, 'request', ({ path }, respond) => {
		const request = new EventEmitter();
		request.end = () => pending.push({ path, request, respond });
		return request;
	});

	let Account;
	register({
		nodes: {
			registerType(name, ctor) {
				assert.equal(name, 'alexa-remote-account');
				Account = ctor;
			},
			createNode(node) {
				node.context = () => context;
				node.on = (event, fn) => events.on(event, fn.bind(node));
				node.error = message => errors.push(message);
				node.log = node.debug = node.warn = node.status = () => {};
			},
		},
		auth: { needsPermission() {} }, httpAdmin: { get() {} },
	});
	const owner = new Account({ authMethod: 'proxy', amazonPage: 'example.invalid', usePushConnection: 'on', ...options });
	const init = option => mount(t, 'init', owner, { option });
	function close() {
		events.emit('close');
		events.removeAllListeners();
	}
	t.after(() => {
		close();
		assert.equal(pending.length, 0, 'unhandled request');
		assert.deepEqual(errors, [], 'unexpected account error');
	});

	function deviceRequest() {
		assert.equal(pending.length, 1, 'expected a single device request');
		const call = pending.shift();
		assert.match(call.path, /^\/api\/devices-v2\/device\?/);
		return call;
	}
	async function devices(accountName = 'Office', { respond } = deviceRequest()) {
		const response = Object.assign(new EventEmitter(), { statusCode: 200, headers: {} });
		respond(response);
		response.emit('data', Buffer.from(JSON.stringify({ devices: [{ serialNumber: 'A', accountName }] })));
		response.emit('end');
		await setImmediate();
	}
	async function timeout(expectedState = 'ERROR', { request } = deviceRequest()) {
		request.emit('timeout');
		await setImmediate();
		assert.equal(owner.state.code, expectedState, 'timeout must be handled before the socket closes');
		request.emit('error', new Error('late socket error'));
		request.emit('close');
		await setImmediate();
	}
	return { owner, starts, init, close, errors, devices, deviceRequest, timeout };
}

function cachedEcho(t, owner) {
	return mount(t, 'echo', owner, {
		config: { option: 'get', value: { device: 'A', what: 'device', cached: true } },
	});
}

test('proxy sign-in shows an English success page while the account is still starting', async t => {
	const { owner, init, devices } = fixture(t, { name: 'Private account', acceptLanguage: 'de-DE' });
	await init('fresh').input({});
	const page = owner.alexa._options.proxyCloseWindowHTML;
	assert.equal(owner.state.code, 'INIT_PROXY');
	await devices();
	assert.match(page, /<html lang="en">/);
	assert.match(page, /Sign-in successful/);
	assert.match(page, /You can now close this tab/);
	assert.match(page, /Node-RED.*wait for .*ready/);
	assert.doesNotMatch(page, /Private account|<script\b|<form\b/i);
});

test('an unreadable success page does not prevent account registration or sign-in', async t => {
	const fs = require('node:fs');
	const page = require.resolve('../lib/cookie-success.html');
	const read = fs.readFileSync;
	t.mock.method(fs, 'readFileSync', (file, ...args) => {
		if (file === page) throw new Error('unreadable');
		return read(file, ...args);
	});
	const warnings = [];
	const { owner, init, devices } = fixture(t, {}, RED => registerAccount({
		...RED, log: { warn: message => warnings.push(message) },
	}));
	await init('fresh').input({});
	await devices();
	assert.equal(owner.state.code, 'READY');
	assert.equal(warnings.length, 1);
	assert.equal(owner.alexa._options.proxyCloseWindowHTML, undefined);
});

test('Initialise accepts a saved result, Fresh ignores it, and both wait for devices', async t => {
	const { owner, starts, init, devices } = fixture(t);
	for (const [option, generation] of [['initialise', 1], ['fresh', 2]]) {
		const node = init(option);
		await node.input({ topic: option, payload: { loginCookie: true, generation: 9 } });
		assert.equal(owner.state.code, 'INIT_PROXY');
		assert.deepEqual(node.sent, []);
		await devices();
		assert.deepEqual(node.errors, []);
		assert.equal(owner.state.code, 'READY');
		assert.deepEqual(node.sent, [{ topic: option, payload: { loginCookie: true, generation } }]);
	}
	assert.deepEqual(starts, [9, undefined]);
});

for (const [option, action] of [['update', 'updating'], ['refresh', 'refreshing']]) {
	test(`${option} before initialisation fails without starting a session`, async t => {
		const { owner, starts, init } = fixture(t);
		const node = init(option);
		await node.input({});
		assert.deepEqual(node.sent, []);
		assert.deepEqual(node.errors, [`account must be initialised before ${action}`]);
		assert.equal(node.statuses.at(-1).fill, 'red');
		assert.deepEqual(starts, []);
		assert.equal(owner.state.code, 'UNINITIALISED');
	});
}

test('HTTP debug keeps status codes but not request paths, data or response bodies', async t => {
	const { owner, init, devices } = fixture(t);
	await init('initialise').input({});
	await devices();
	const debug = [];
	owner.debug = line => debug.push(line);
	const list = mount(t, 'list', owner, {
		config: { option: 'removeItem', value: { list: 'private-list', item: 'private-item', version: 1 } },
	});
	const routine = mount(t, 'routine', owner, {
		routineNode: { type: 'pushNotification', payload: { text: 'private notification' } },
	});
	mockHttp(t, { alexa: owner.alexa, requests: [] },
		{ statusCode: 409, text: '{"message":"private conflict"}' },
		{ statusCode: 400, text: 'private error page' },
		{ statusCode: 200, text: '{"result":"private success"}' },
		{ statusCode: 204 });
	await list.input({});
	await routine.input({});
	await routine.input({});
	await routine.input({});
	assert.deepEqual(list.errors, ['Alexa List → Remove Item: Request failed (HTTP 409)']);
	assert.deepEqual(routine.errors, ['Alexa Routine → Push Notification: no JSON']);
	assert.deepEqual(routine.sent.map(m => m.payload), [{ result: 'private success' }, { success: true }]);
	assert.doesNotMatch(debug.join('\n'), /private|example\.invalid|\/api\/|Sending Request with/);
	assert.deepEqual(debug.filter(line => line.startsWith('Alexa-Remote: HTTP ')),
		['Alexa-Remote: HTTP 409', 'Alexa-Remote: HTTP 204']);
});

test('Update changes the cached Echo result without restarting the account', async t => {
	const { owner, starts, init, devices } = fixture(t);
	const echo = cachedEcho(t, owner);
	await init('initialise').input({});
	await devices('Office');
	await echo.input({});
	const update = init('update');
	await update.input({ topic: 'reload' });
	assert.equal(owner.state.code, 'UPDATE');
	assert.deepEqual(update.sent, []);
	await devices('Study');
	await echo.input({});
	assert.equal(owner.state.code, 'READY');
	assert.deepEqual(update.sent, [{ topic: 'reload', payload: undefined }]);
	assert.deepEqual(update.errors, []);
	assert.deepEqual(echo.sent.map(msg => msg.payload.accountName), ['Office', 'Study']);
	assert.deepEqual(echo.errors, []);
	assert.equal(starts.length, 1);
});

test('an Update timeout reaches the flow once and a new Initialise restores device queries', async t => {
	const { owner, starts, errors, init, devices, timeout } = fixture(t, { refreshInterval: 1 });
	const start = init('initialise');
	const update = init('update');
	const echo = cachedEcho(t, owner);
	await start.input({});
	await devices('Old');
	await update.input({});
	await timeout();
	// The previous refresh deadline must not produce another error or start a request.
	t.mock.timers.tick(DAY);
	await setImmediate();
	assert.deepEqual(errors, []);
	assert.equal(starts.length, 1);
	assert.deepEqual(update.errors, ['Account update failed.']);
	assert.deepEqual(update.sent, []);
	assert.equal(update.statuses.at(-1).fill, 'red');
	await echo.input({});
	assert.deepEqual(echo.errors.splice(0), ['account not initialised']);
	assert.deepEqual(echo.sent, []);
	await start.input({});
	await devices('New');
	await echo.input({});
	assert.deepEqual(start.errors, []);
	assert.deepEqual(echo.errors, []);
	assert.deepEqual(echo.sent, [{ payload: { serialNumber: 'A', accountName: 'New' } }]);
	t.mock.timers.tick(DAY);
	await setImmediate();
	await devices('Refreshed');
	assert.deepEqual(starts, [undefined, undefined, 2]);
	assert.equal(owner.state.code, 'READY');
});

test('an automatic refresh due during Update waits for success without losing its deadline', async t => {
	const { owner, init, starts, errors, devices } = fixture(t, { refreshInterval: 1 });
	await init('initialise').input({});
	await devices();
	t.mock.timers.tick(DAY - 1);
	const update = init('update');
	await update.input({});
	t.mock.timers.tick(1);
	await setImmediate();
	assert.deepEqual(errors, []);
	assert.equal(starts.length, 1);
	await devices('Updated');
	assert.equal(update.sent.length, 1);
	t.mock.timers.tick(1);
	await setImmediate();
	await devices('Refreshed');
	assert.deepEqual(starts, [undefined, 1]);
	assert.equal(owner.state.code, 'READY');
});

test('Refresh switches event delivery to the new client exactly once; Reset stops it', async t => {
	const { owner, starts, init, devices } = fixture(t);
	const event = mount(t, 'event', owner, { event: 'ws-volume-change' });
	await init('initialise').input({});
	await devices();
	const old = owner.alexa;
	old.emit('ws-volume-change', { volume: 1 });
	const refresh = init('refresh');
	await refresh.input({});
	await devices();
	assert.deepEqual(starts, [undefined, 1]);
	assert.deepEqual(refresh.sent, [{ payload: { loginCookie: true, generation: 2 } }]);
	const current = owner.alexa;
	old.emit('ws-volume-change', { volume: 2 });
	current.emit('ws-volume-change', { volume: 3 });
	const reset = init('reset');
	await reset.input({ topic: 'stop' });
	assert.equal(owner.state.code, 'UNINITIALISED');
	assert.deepEqual(reset.sent, [{ topic: 'stop', payload: undefined }]);
	current.emit('ws-volume-change', { volume: 4 });
	assert.deepEqual(event.sent, [{ payload: { volume: 1 } }, { payload: { volume: 3 } }]);
});

function mockPushStreams(t, ping = callback => { callback(null); return true; }) {
	const streams = [];
	t.mock.method(require('node:http2'), 'connect', (url, connected) => {
		const stream = Object.assign(new EventEmitter(), { destroy() {} });
		streams.push(stream);
		queueMicrotask(connected);
		return Object.assign(new EventEmitter(), {
			request(headers) {
				stream.session = this;
				stream.sentHeaders = { ':authority': headers[':authority'] };
				return stream;
			},
			destroy() {}, ping,
		});
	});
	return streams;
}

test('regional: only a command parsed on the accepted stream proves delivery, not a ping or a late event', async t => {
	const { owner, init, devices } = fixture(t, { amazonPage: 'amazon.ca' });
	const regional = init('regionalDiagnostics');
	const read = async () => {
		await regional.input({ payload: 'private-input' });
		assert.doesNotMatch(JSON.stringify(regional.sent), /private-|PUSH_VOLUME_CHANGE/);
		return regional.sent.at(-1).payload;
	};
	const diagnostic = init('pushDiagnostics');
	await diagnostic.input({ payload: 'start' });
	await init('initialise').input({});
	await devices();
	const streams = mockPushStreams(t);
	const client = owner.alexa;
	client.updateApiBearerToken = callback => callback(null);
	client.initPushConnection();
	await setImmediate();
	const first = streams[0];
	assert.equal((await read()).detected.pushHost, null);
	first.emit('response', { ':status': 200 });
	first.emit('data', Buffer.from('------boundary\r\n'));
	const initial = await read();
	assert.equal(initial.detected.pushHost, 'avs-alexa-13-na.amazon.com');
	assert.equal(initial.verification.pushConnection, 'passed');
	assert.equal(initial.verification.pushEvents, 'unseen');
	await diagnostic.input({ payload: 'report' });
	assert.equal(diagnostic.sent.at(-1).payload.initialPing, 'ack');
	first.emit('close');
	assert.equal((await read()).detected.pushHost, null);
	client._options.pushDispatchHost = 'bob-dispatch-prod-fe.amazon.com';
	t.mock.timers.tick(1000);
	// An old session can still report an error before the new stream exists.
	const forwarded = [];
	client.on('ws-error', error => forwarded.push(error));
	first.session.emit('error', new Error('private-error'));
	await setImmediate();
	const second = streams[1];
	second.emit('response', { ':status': 200 });
	const resourceMetadata = JSON.stringify({ command: 'PUSH_VOLUME_CHANGE', payload: JSON.stringify({
		dopplerId: { deviceSerialNumber: 'private-device' }, volumeSetting: 15,
	}) });
	const frame = Buffer.from(JSON.stringify({ directive: { payload: { renderingUpdates: [{ resourceMetadata }] } } }));
	first.emit('data', frame);
	first.emit('error', new Error('private-error'));
	await diagnostic.input({ payload: 'stop' });
	const resumed = diagnostic.sent.at(-1).payload;
	assert.equal(resumed.status, 'stopped');
	assert.equal(resumed.previousAttempts.length, 1);
	assert.equal(resumed.httpStatus, 200);
	assert.equal(resumed.pushErrors, 0);
	assert.equal(forwarded.length, 2, 'diagnostics do not swallow application errors');
	client.alexahttp2Push.emit('command', 'PUSH_LIST_ITEM_CHANGE', {});
	second.emit('data', frame.subarray(0, 20));
	const partial = await read();
	assert.equal(partial.detected.pushHost, 'bob-dispatch-prod-fe.amazon.com');
	assert.equal(partial.verification.pushEvents, 'unseen');
	assert.equal(partial.verification.volumeEvents, 0);
	second.emit('data', frame.subarray(20));
	second.emit('data', frame);
	const delivered = await read();
	assert.equal(delivered.verification.pushEvents, 'passed');
	assert.equal(delivered.verification.volumeEvents, 2);
	assert.equal(initial.verification.volumeEvents, 0);
	assert.equal(streams.length, 2);
	client.initPushConnection();
	await setImmediate();
	assert.equal((await read()).verification.pushEvents, 'unseen');
	assert.equal(second.listenerCount('data'), 1, 'only the library parser remains');
	streams[2].emit('response', { ':status': 200 });
	await init('reset').input({});
	assert.equal(streams[2].listenerCount('data'), 1);
	assert.equal((await read()).verification.pushConnection, 'unseen');
});

test('regional: rejected streams and missing or custom authorities never expose a guessed push host', async t => {
	const { owner, init, devices } = fixture(t, { pushDispatchHost: 'private-host' });
	const regional = init('regionalDiagnostics');
	const read = async () => {
		await regional.input({});
		return regional.sent.at(-1).payload;
	};
	await init('initialise').input({});
	await devices();
	const streams = mockPushStreams(t);
	owner.alexa.updateApiBearerToken = callback => callback(null);
	for (const status of [403, 503, 200, 200]) {
		owner.alexa.initPushConnection();
		await setImmediate();
		const stream = streams.at(-1);
		if (streams.length === 4) delete stream.sentHeaders;
		stream.emit('response', { ':status': status });
		const result = await read();
		assert.equal(result.verification.pushConnection, status === 200 ? 'passed' : 'failed');
		assert.equal(result.detected.pushHost, streams.length === 3 ? 'other' : null);
		assert.equal(result.verification.pushEvents, 'unseen');
		assert.doesNotMatch(JSON.stringify(result), /private-/);
	}
	streams.at(-1).emit('end');
	assert.equal((await read()).verification.pushConnection, 'disconnected');
});

test('push attempts do not credit a retry for a late ping, command or error from the old stream', async t => {
	const { owner, init, devices } = fixture(t);
	await init('initialise').input({});
	await devices();
	const logs = [];
	owner.log = line => logs.push(line);
	let reply;
	const streams = mockPushStreams(t, callback => { reply = callback; return true; });
	const client = owner.alexa;
	client.updateApiBearerToken = callback => callback(null);
	client.initPushConnection();
	await setImmediate();
	const push = client.alexahttp2Push;
	const first = streams[0];
	first.emit('data', Buffer.from('------boundary\r\n'));
	first.emit('close');
	t.mock.timers.tick(1000);
	await setImmediate();
	assert.equal(client.alexahttp2Push, push);
	assert.equal(push.stream, streams[1]);
	assert.equal(push.isConnected(), false);
	const before = logs.slice();
	assert.match(before.at(-1), /\/2: retry$/);

	// The old ping must not establish the new connection on the shared emitter.
	const signals = [];
	for (const event of ['ws-connect', 'command', 'ws-error', 'ws-disconnect']) {
		client.on(event, () => signals.push(event));
	}
	reply(null);
	const resourceMetadata = JSON.stringify({ command: 'PUSH_LIST_ITEM_CHANGE', payload: '{}' });
	first.emit('data', Buffer.from(JSON.stringify({ directive: { payload: { renderingUpdates: [{ resourceMetadata }] } } })));
	first.emit('error', new Error('private-error'));
	first.emit('close');
	assert.deepEqual(signals, ['command', 'ws-error']);
	assert.equal(push.isConnected(), false);
	assert.equal(push.stream, streams[1]);
	assert.deepEqual(logs, before);
});

test('push attempts follow a pre-ready retry and replacement without extending diagnostics', async t => {
	const { owner, init, devices, close } = fixture(t);
	const logs = [];
	owner.log = line => logs.push(line);
	const diag = init('pushDiagnostics');
	async function read(payload) {
		await diag.input({ payload });
		return diag.sent.at(-1).payload;
	}
	const streams = mockPushStreams(t);
	await read('start');
	await init('initialise').input({});
	const client = owner.alexa;
	client._options.logger('Alexa-Cookie: Register capabilities');
	client._options.logger('Alexa-Cookie: Response (204)');
	assert.equal((await read()).connectionAttempt, null);
	client.updateApiBearerToken = callback => callback(null);
	client.initPushConnection();
	await setImmediate();
	// The forced refresh on a 403 is not another connection attempt.
	streams[0].emit('response', { ':status': 403 });
	const rejected = await read();
	assert.equal(rejected.status, 'disconnected');
	assert.equal(rejected.registrationAttempts, 1);
	assert.equal(rejected.registrationResult, 'http-ok');
	assert.equal(rejected.httpStatus, 403);
	assert.match(rejected.connectionAttempt, /^[a-f0-9-]+\/1$/);
	const run = rejected.connectionAttempt.split('/')[0];
	t.mock.timers.tick(1000);
	await setImmediate();
	streams[1].emit('data', Buffer.from('------boundary\r\n'));
	assert.equal(owner.state.code, 'INIT_PROXY');
	assert.equal(logs.filter(line => line.startsWith('Push attempt ')).at(-1), `Push attempt ${run}/2: retry`);
	await devices();
	const retry = await read();
	assert.equal(retry.connectionAttempt, `${run}/2`);
	assert.equal(retry.dataChunks, 1);
	assert.equal(retry.previousAttempts[0].httpStatus, 403);
	assert.equal(retry.previousAttempts[0].connectionAttempt, rejected.connectionAttempt);
	t.mock.timers.tick(10 * 60 * 1000 - 1001);
	assert.equal((await read()).status, 'running');
	t.mock.timers.tick(1);
	const expired = await read();
	assert.equal(expired.status, 'expired');
	const command = () => client.alexahttp2Push.emit('command', 'PUSH_LIST_ITEM_CHANGE', { itemId: 'private-item' });
	command();
	command();
	streams[1].emit('close');
	t.mock.timers.tick(10000);
	await setImmediate();
	assert.equal(logs.at(-1), `Push attempt ${run}/3: retry`);
	assert.deepEqual(await read(), expired);

	assert.equal((await read('start')).connectionAttempt, `${run}/3`);
	client.initPushConnection(); // supersedes the active attempt without a disconnect event
	await setImmediate();
	streams[2].emit('close');
	command();
	const replaced = await read();
	assert.equal(replaced.status, 'running');
	assert.equal(replaced.connectionAttempt, `${run}/4`);
	assert.equal(replaced.rawEvents, 1);
	assert.equal(replaced.previousAttempts[0].connectionAttempt, `${run}/3`);
	assert.equal(replaced.previousAttempts[0].rawEvents, 0);
	assert.equal((await read('start')).connectionAttempt, `${run}/4`);
	close();
	assert.deepEqual(logs.filter(line => line.startsWith('Push attempt ')), [
		`Push attempt ${run}/1: initial`, `Push attempt ${run}/2: retry`,
		`Push attempt ${run}/3: retry`, `Push attempt ${run}/4: replacement`,
	]);
});

test('push attempts cover failure before a stream exists even with diagnostics off', async t => {
	const { owner, init, devices } = fixture(t);
	const regional = init('regionalDiagnostics');
	const logs = [];
	owner.log = line => logs.push(line);
	const failures = [];
	t.mock.method(require('node:http2'), 'connect', () => { throw new Error('private-error'); });
	for (const option of ['initialise', 'refresh']) {
		await init(option).input({});
		await devices();
		owner.alexa.on('ws-error', error => failures.push(error.message));
		owner.alexa.updateApiBearerToken = callback => callback(null);
		owner.alexa.initPushConnection();
		await regional.input({});
		assert.equal(regional.sent.at(-1).payload.verification.pushConnection, 'failed');
		assert.doesNotMatch(JSON.stringify(regional.sent), /private-error/);
	}
	assert.deepEqual(failures, ['private-error', 'private-error']);
	const attempts = logs.filter(line => line.startsWith('Push attempt '));
	assert.match(attempts[0], /^Push attempt [a-f0-9-]+\/1: initial$/);
	const run = attempts[0].split('/')[0];
	assert.deepEqual(attempts, [`${run}/1: initial`, `${run}/2: replacement`]);
	assert.doesNotMatch(logs.join('\n'), /private-error|example\.invalid/);
});

test('regional: a failed token request followed by a synchronous HTTP/2 failure is still a failed connection', async t => {
	const { owner, init, devices } = fixture(t);
	const regional = init('regionalDiagnostics');
	await init('initialise').input({});
	await devices();
	const connect = t.mock.method(require('node:http2'), 'connect', () => { throw new Error('private-setup'); });
	const client = owner.alexa;
	client.updateApiBearerToken = callback => callback(new Error('private-error'));
	client.initPushConnection();
	assert.equal(connect.mock.callCount(), 0);
	client.updateApiBearerToken = callback => callback(null);
	t.mock.timers.tick(1000);
	assert.equal(connect.mock.callCount(), 1);
	await regional.input({});
	const result = regional.sent[0].payload;
	assert.equal(result.verification.pushConnection, 'failed');
	assert.equal(result.detected.pushHost, null);
	assert.doesNotMatch(JSON.stringify(result), /private-/);
});

test('push attempts count each failed start, not a pending retry cancelled by reset', async t => {
	const { owner, init, devices, close } = fixture(t);
	await init('initialise').input({});
	await devices();
	const logs = [];
	owner.log = line => logs.push(line);
	const client = owner.alexa;
	const retries = [];
	client.on('ws-disconnect', retry => retries.push(retry));
	client.updateApiBearerToken = callback => callback(new Error('private-error'));
	client.initPushConnection();
	assert.match(logs[0], /^Push attempt [a-f0-9-]+\/1: initial$/);
	const run = logs[0].split('/')[0];
	assert.deepEqual(logs, [`${run}/1: initial`]);
	t.mock.timers.tick(1000);
	close();
	t.mock.timers.tick(10000);
	assert.deepEqual(retries, [true, true]);
	assert.deepEqual(logs, [`${run}/1: initial`, `${run}/2: retry`]);
});

test('DND events reach each active flow once across Update, push reinitialisation, Refresh and close', async t => {
	const { owner, starts, init, devices } = fixture(t);
	const start = init('initialise'), update = init('update'), refresh = init('refresh');
	const stateListeners = owner.emitter.listenerCount('state');
	const events = ['ws-dnd-state-change', 'ws-unknown-command', 'command'];
	const listenerCounts = client => events.map(event => client.listenerCount(event));
	const nodes = events.map(event => mount(t, 'event', owner, { event }));
	const [dnd, unknown, raw] = nodes;

	function connect() {
		// Use the real push dispatcher but stop before it opens a connection.
		owner.alexa.updateApiBearerToken = () => {};
		owner.alexa.initPushConnection();
		return owner.alexa.alexahttp2Push;
	}

	function change(push, deviceSerialNumber, enabled, recipients = nodes) {
		const command = 'PUSH_DND_STATE_CHANGE';
		const dopplerId = { deviceSerialNumber, deviceType: 'Echo' };
		const payload = { destinationUserId: 'user', dopplerId, enabled };
		push.emit('command', command, structuredClone(payload));
		// Drain each output so a missing or duplicate message fails at this step.
		function check(node, value) {
			assert.deepEqual(node.sent.splice(0), recipients.includes(node) ? [{ payload: value }] : []);
		}
		check(dnd, { destinationUserId: 'user', ...dopplerId, enabled });
		check(unknown, command);
		check(raw, { command, payload });
	}

	await start.input({});
	await devices();
	assert.equal(owner.state.code, 'READY');
	const original = owner.alexa;
	const first = connect();
	assert.deepEqual(listenerCounts(original), [2, 1, 1]);
	change(first, 'A', true);
	await update.input({});
	assert.equal(owner.state.code, 'UPDATE');
	change(first, 'A', false);
	await devices();
	assert.equal(owner.state.code, 'READY');
	assert.equal(owner.alexa, original);
	change(first, 'A', true);

	const next = connect();
	assert.notEqual(next, first);
	assert.equal(first.listenerCount('command'), 0);
	change(first, 'A', false, []);
	change(next, 'B', false);

	await refresh.input({});
	await devices();
	assert.equal(owner.state.code, 'READY');
	assert.equal(starts.length, 2);
	assert.notEqual(owner.alexa, original);
	assert.deepEqual(listenerCounts(original), [0, 0, 0]);
	assert.equal(next.listenerCount('command'), 0);
	change(next, 'B', true, []);
	const current = connect();
	assert.deepEqual(listenerCounts(owner.alexa), [2, 1, 1]);
	change(current, 'B', true);

	dnd.close();
	assert.deepEqual(listenerCounts(owner.alexa), [1, 1, 1]);
	change(current, 'B', false, [unknown, raw]);
	unknown.close();
	raw.close();
	owner.setState('READY');
	change(current, 'A', false, []);
	assert.equal(owner.emitter.listenerCount('state'), stateListeners);
	// Only the compatibility listener forwarding DND to Unknown Command remains.
	assert.deepEqual(listenerCounts(owner.alexa), [1, 0, 0]);
	assert.deepEqual([start, update, refresh, ...nodes].flatMap(node => node.errors), []);
});

test('a device request timeout during Auto Init is reported once and manual start recovers', async t => {
	const { owner, errors, init, devices, timeout } = fixture(t, { autoInit: 'on' });
	const node = init('initialise');
	await setImmediate();
	await timeout();
	assert.deepEqual(errors.splice(0), ['Account initialisation failed.']);
	assert.equal(node.statuses.at(-1).fill, 'red');
	await node.input({ topic: 'retry' });
	await devices();
	assert.equal(owner.state.code, 'READY');
	assert.deepEqual(node.sent, [{ topic: 'retry', payload: { loginCookie: true, generation: 2 } }]);
	assert.deepEqual(node.errors, []);
});

test('Reset while loading devices prevents the late response from restoring READY', async t => {
	const { owner, init, devices } = fixture(t);
	const node = init('initialise');
	await node.input({});
	const discarded = owner.alexa;
	let lookups = 0;
	discarded.getCustomerId = async () => { lookups++; };
	await init('reset').input({});
	await devices('Old');
	assert.equal(lookups, 0, 'a discarded client started a follow-up request');
	assert.equal(owner.state.code, 'UNINITIALISED');
	assert.deepEqual(node.sent, []);
	assert.deepEqual(node.errors, ['Initialisation was aborted!']);
	await node.input({});
	await devices('New');
	assert.equal(owner.state.code, 'READY');
	assert.equal(node.sent.length, 1);
	assert.match(owner.ui.devices, /New/);
	assert.doesNotMatch(owner.ui.devices, /Old/);
});

test('a late Initialise response stays silent while the new session reads its cookie file', async t => {
	// The account captures readFile at module load. Isolate that binding to this fixture.
	const fs = require('node:fs');
	const path = require.resolve('../nodes/alexa-remote-account');
	const cached = require.cache[path];
	const readFile = fs.readFile;
	let register, finishRead;
	try {
		fs.readFile = (file, encoding, done) => { finishRead = done; };
		delete require.cache[path];
		register = require(path);
	} finally {
		require.cache[path] = cached;
		fs.readFile = readFile;
	}

	const { owner, init, devices, deviceRequest } = fixture(t, { cookieFile: 'mock-cookie.json' }, register);
	t.mock.method(owner, 'persistCookieData', () => {});
	const start = init('initialise');
	await start.input({ payload: { loginCookie: true } });
	const pending = deviceRequest();
	await init('reset').input({});
	await start.input({ topic: 'new' });
	assert.equal(typeof finishRead, 'function');
	assert.equal(owner.state.code, 'UNINITIALISED');
	await devices('Old', pending);
	assert.deepEqual(start.errors, []);
	assert.deepEqual(start.sent, []);
	assert.equal(owner.initing, true);

	finishRead(null, JSON.stringify({ loginCookie: true }));
	await setImmediate();
	await devices('New');
	assert.equal(owner.state.code, 'READY');
	assert.deepEqual(start.errors, []);
	assert.deepEqual(start.sent, [{ topic: 'new', payload: { loginCookie: true, generation: 2 } }]);
});

for (const option of ['update', 'refresh']) {
	for (const outcome of ['success', 'timeout']) {
		test(`Reset during ${option} ignores a late ${outcome}`, async t => {
			const { owner, init, devices, timeout } = fixture(t);
			await init('initialise').input({});
			await devices();
			const operation = init(option);
			await operation.input({});
			await init('reset').input({});
			if (outcome === 'success') await devices('Old');
			else await timeout('UNINITIALISED');
			assert.equal(owner.state.code, 'UNINITIALISED');
			assert.deepEqual(operation.sent, []);
			assert.equal(owner.ui.devices, '[]');
		});
	}
}

for (const option of ['initialise', 'refresh', 'update']) {
	test(`a new session can start before the old ${option} finishes`, async t => {
		const { owner, init, devices, deviceRequest } = fixture(t);
		if (option !== 'initialise') {
			await init('initialise').input({});
			await devices();
		}
		const old = init(option);
		await old.input({});
		const discarded = owner.alexa;
		const pending = deviceRequest();
		await init('reset').input({});
		const listeners = [1, 2].map(() => mount(t, 'event', owner, { event: 'ws-volume-change' }));
		const current = init('initialise');
		await current.input({});
		assert.deepEqual(current.sent, []);
		await devices('New');
		const states = [];
		owner.emitter.on('state', code => states.push(code));
		await devices('Old', pending);
		assert.equal(discarded.listenerCount('ws-notification-change'), 0);
		assert.equal(owner.alexa.listenerCount('ws-notification-change'), 1);
		discarded.emit('ws-volume-change', { volume: 1 });
		owner.alexa.emit('ws-volume-change', { volume: 2 });
		for (const listener of listeners) assert.deepEqual(listener.sent, [{ payload: { volume: 2 } }]);
		assert.deepEqual(states, []);
		assert.deepEqual(old.sent, []);
		assert.deepEqual(old.errors, []);
		assert.equal(current.sent.length, 1);
		assert.equal(owner.state.code, 'READY');
		assert.match(owner.ui.devices, /New/);
	});
}

test('Reset during the proxy port check cancels startup before sign-in', async t => {
	const { owner, starts, init } = fixture(t);
	let release;
	tools.portAvailable.mock.mockImplementationOnce(() => new Promise(resolve => { release = resolve; }));
	const start = init('initialise');
	await start.input({});
	await init('reset').input({});
	release();
	await setImmediate();
	assert.deepEqual(starts, []);
	assert.deepEqual(start.sent, []);
	assert.equal(owner.state.code, 'UNINITIALISED');
});

test('closing an account while Auto Init is pending does not report a late error', async t => {
	const { owner, close, errors, devices } = fixture(t, { autoInit: 'on' });
	await setImmediate();
	close();
	await devices();
	assert.equal(owner.state.code, 'UNINITIALISED');
	assert.deepEqual(errors, []);
});

test('a closed Init node does not send the pending result to the flow', async t => {
	const { owner, init, devices } = fixture(t);
	const start = init('initialise');
	await start.input({});
	start.close();
	await devices();
	assert.equal(owner.state.code, 'READY');
	assert.deepEqual(start.sent, []);
});

test('late editor results cannot change the new session or its warnings', async t => {
	const { owner, init, devices } = fixture(t);
	const start = init('initialise');
	await start.input({});
	let release;
	const pending = new Promise(resolve => { release = resolve; });
	owner.alexa.getSkillsExt = async () => {
		await pending;
		return [{ id: 'old', name: 'Old' }];
	};
	owner.alexa.getListsV2Promise = async () => {
		await pending;
		throw new Error('offline');
	};
	await devices('Old');
	assert.deepEqual(start.sent, []);
	await init('reset').input({});
	await start.input({});
	await devices('New');
	release();
	await setImmediate();
	assert.equal(owner.ui.skills, '[]');
	assert.equal(owner.ui.errors, '{}');
	assert.equal(owner.alexa.listenerCount('change-device'), 1);
	assert.equal(start.sent.length, 1);
	assert.deepEqual(start.errors, []);
});

test('Reset during the final account lookup prevents a late notification subscription', async t => {
	const { owner, init, devices } = fixture(t);
	const start = init('initialise');
	await start.input({});
	const discarded = owner.alexa;
	let finish;
	discarded.getCustomerId = () => new Promise(resolve => { finish = resolve; });
	await devices();
	await init('reset').input({});
	finish('old');
	await setImmediate();
	assert.equal(discarded.listenerCount('ws-notification-change'), 0);
	assert.deepEqual(start.sent, []);
});

test('Reset during sign-in prevents the old client from starting an authentication check', async t => {
	const { init } = fixture(t);
	let complete, checks = 0;
	Remote.prototype.init.mock.mockImplementationOnce(function (config, done) {
		complete = done;
		this.checkAuthentication = callback => { checks++; callback(false); };
	});
	const start = init('initialise');
	await start.input({});
	await init('reset').input({});
	complete(null);
	await setImmediate();
	assert.equal(checks, 0);
	assert.deepEqual(start.sent, []);
});

test('an old Update cannot report errors or warnings to a replacement session', async t => {
	const { owner, init, devices, deviceRequest, timeout } = fixture(t);
	const start = init('initialise');
	await start.input({});
	await devices();
	let fail;
	owner.alexa.getAutomationRoutinesPromise = () => new Promise((resolve, reject) => { fail = reject; });
	const update = init('update');
	await update.input({});
	const pending = deviceRequest();
	await init('reset').input({});
	await start.input({});
	await devices('New');
	const warnings = [];
	owner.warn = message => warnings.push(message);
	fail(new Error('offline'));
	await timeout('READY', pending);
	assert.deepEqual(warnings, []);
	assert.deepEqual(update.errors, []);
	assert.deepEqual(update.sent, []);
	assert.equal(owner.state.code, 'READY');
});

test('the refresh timer stops after failure, restarts on Initialise and is cancelled on close', async t => {
	const { owner, starts, errors, init, devices, timeout, close } = fixture(t, { refreshInterval: 1 });
	const node = init('initialise');
	await node.input({});
	await devices();
	const interval = init('interval');
	await interval.input({});
	const { start, interval: delay, end } = interval.sent[0].payload;
	assert.deepEqual([start, delay, end], [Date.now(), DAY, Date.now() + DAY]);
	t.mock.timers.tick(DAY - 1);
	await setImmediate();
	assert.equal(starts.length, 1);
	t.mock.timers.tick(1);
	await setImmediate();
	await timeout();
	assert.deepEqual(errors.splice(0), ['Account refresh failed.']);
	t.mock.timers.tick(DAY);
	await setImmediate();
	assert.equal(starts.length, 2);
	await node.input({});
	await devices();
	assert.equal(owner.state.code, 'READY');
	t.mock.timers.tick(DAY);
	await setImmediate();
	await devices();
	assert.deepEqual(starts, [undefined, 1, undefined, 3]);
	close();
	t.mock.timers.tick(DAY);
	await setImmediate();
	assert.equal(owner.state.code, 'UNINITIALISED');
	assert.equal(starts.length, 4);
});

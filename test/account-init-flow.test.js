const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const https = require('node:https');
const { test } = require('node:test');
const { setImmediate } = require('node:timers/promises');
const Remote = require('../lib/alexa-remote-ext');
const tools = require('../lib/common');
const registerAccount = require('../nodes/alexa-remote-account');
const { mount } = require('./helpers/flow');

const DAY = 24 * 60 * 60 * 1000;

function fixture(t, options = {}) {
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
	registerAccount({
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
	async function devices(accountName = 'Office') {
		const { respond } = deviceRequest();
		const response = Object.assign(new EventEmitter(), { statusCode: 200, headers: {} });
		respond(response);
		response.emit('data', Buffer.from(JSON.stringify({ devices: [{ serialNumber: 'A', accountName }] })));
		response.emit('end');
		await setImmediate();
	}
	async function timeout() {
		const { request } = deviceRequest();
		request.emit('timeout');
		await setImmediate();
		assert.equal(owner.state.code, 'ERROR', 'timeout must be handled before the socket closes');
		request.emit('error', new Error('late socket error'));
		request.emit('close');
		await setImmediate();
	}
	return { owner, starts, init, close, errors, devices, timeout };
}

function cachedEcho(t, owner) {
	return mount(t, 'echo', owner, {
		config: { option: 'get', value: { device: 'A', what: 'device', cached: true } },
	});
}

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
	const { owner, init, devices, timeout } = fixture(t);
	const start = init('initialise');
	const update = init('update');
	const echo = cachedEcho(t, owner);
	await start.input({});
	await devices('Old');
	await update.input({});
	await timeout();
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
	await init('reset').input({});
	await devices('Old');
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

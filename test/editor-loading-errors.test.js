const assert = require('assert').strict;
const fs = require('fs');
const path = require('path');
const { test } = require('node:test');
const vm = require('vm');
const EventEmitter = require('events');
const registerAccount = require('../nodes/alexa-remote-account');

const response = JSON.stringify({
	message: '<strong>TEST-MARKER</strong>', details: 'x'.repeat(2048),
	cookie: 'TEST-COOKIE', token: 'TEST-TOKEN', account: 'TEST-ACCOUNT',
});
const fail = async () => { throw new Error(response); };
const empty = async () => [];

// Register the actual handlers, but never start a connection or use account data.
function fixture(comms) {
	let Account;
	const routes = {};
	const warnings = [];
	registerAccount({
		comms,
		nodes: {
			registerType(name, ctor) { Account = ctor; },
			createNode(node) {
				node.context = () => ({ global: { get() {}, set() {} } });
				node.log = node.debug = node.status = node.on = () => {};
				node.warn = error => warnings.push(String(error));
			},
			getNode: id => id === 'example' ? account : undefined,
		},
		auth: { needsPermission() {} },
		httpAdmin: { get(url, permission, handler) { routes[url] = handler; } },
	});
	const account = new Account({ authMethod: 'cookie' });
	account.credentials = { cookie: {} };
	account.resetAlexa = () => {}; // Keep the simulated client across initialisation and refresh.
	account.state.code = 'READY';
	const alexa = Object.assign(account.alexa, {
		logWarn: account.warnCb, initAccountExt: empty, initExt: empty,
		getDevicesPromise: async () => ({ devices: [] }),
		initSmarthomeSimplifiedExt: empty, initSmarthomeColorsExt: empty,
		getCustomerId: empty, getSkillsExt: empty, getListsV2Promise: empty,
		getBluetoothPromise: async () => ({ bluetoothStates: [] }),
		getNotificationsPromise: async () => ({ notifications: [] }),
		getAutomationRoutinesPromise: fail, getMusicProvidersPromise: empty,
		getSoundsExt: fail,
	});
	function request(source, query = {}) {
		return new Promise(resolve => {
			const handler = routes[`/alexa-remote-${source}.json`];
			let status, type;
			handler({ query: { account: 'example', ...query } }, {
				writeHead(code, headers) { status = code; type = headers['Content-Type']; },
				end(body) { resolve({ status, type, body }); },
			});
		});
	}
	const get = async (source, refresh = '0') => (await request(source, { refresh })).body;
	const errors = async () => JSON.parse(await get('error-messages'));
	return { account, alexa, request, get, errors, warnings };
}

test('editor routes return plain text when the account is unavailable', async () => {
	const { account, request } = fixture();
	account.state.code = 'UNINITIALISED';
	for (const [source, label] of [['devices', 'Devices'], ['sounds', 'Sounds']]) {
		assert.deepEqual(await request(source, { account: 'missing' }), {
			status: 400, type: 'text/plain', body: `Could not load ${label}: Account not deployed!`,
		});
		assert.deepEqual(await request(source), {
			status: 400, type: 'text/plain', body: `Could not load ${label}: Account not initialised!`,
		});
	}
});

test('editor routes distinguish missing data from a cached JSON response', async () => {
	const { account, request } = fixture();
	delete account.ui.devices;
	assert.deepEqual(await request('devices'), {
		status: 500, type: 'text/plain', body: 'Could not load Devices: Account is missing "devices" property!',
	});
	account.ui.devices = '[]';
	assert.deepEqual(await request('devices'), { status: 200, type: 'application/json', body: '[]' });
});

test('the sounds route returns a plain error or JSON choices for the requested device', async () => {
	const { alexa, request } = fixture();
	const query = { device: 'speaker' };
	assert.deepEqual(await request('sounds', query), {
		status: 400, type: 'text/plain', body: 'Could not load sounds.',
	});
	const sound = { displayName: 'Chime' };
	alexa.getSoundsExt = async device => device === query.device ? [sound] : [];
	assert.deepEqual(await request('sounds', query), {
		status: 200, type: 'application/json', body: JSON.stringify([[JSON.stringify(sound), 'Chime']]),
	});
});

test('a cached rebuild preserves the routine warning; a successful retry removes it', async () => {
	const { account, alexa, get, errors } = fixture();
	await account.updateAlexa();
	assert.ok((await errors()).routines);
	alexa.getAutomationRoutinesPromise = async () => [{ automationId: 'example' }];
	await account.builders.routines(false);
	assert.ok((await errors()).routines);
	assert.equal(JSON.parse(await get('routines', '1'))[0][0], 'example');
	assert.ok(!(await errors()).routines);
});

test('retrying one of two failed sources leaves the other warning intact', async () => {
	const { account, alexa, get, errors } = fixture();
	alexa.getMusicProvidersPromise = fail;
	await account.updateAlexa();
	const before = await errors();
	assert.ok(before.routines && before.musicProviders);
	await get('routines', '1');
	assert.ok((await errors()).routines);
	alexa.getAutomationRoutinesPromise = empty;
	await get('routines', '1');
	assert.deepEqual(await errors(), { musicProviders: before.musicProviders });
	alexa.getMusicProvidersPromise = empty;
	await get('musicProviders', '1');
	assert.deepEqual(await errors(), {});
});

test('notifications and both parts of a smart home refresh recover independently', async () => {
	const { account, alexa, get, errors } = fixture();
	alexa.getAutomationRoutinesPromise = empty;
	alexa.initSmarthomeSimplifiedExt = alexa.initSmarthomeColorsExt = alexa.getNotificationsPromise = fail;
	await account.updateAlexa();
	const before = await errors();
	assert.ok(before.smarthome && before.colors && before.notifications);
	alexa.initSmarthomeSimplifiedExt = empty;
	await get('smarthome', '1');
	assert.deepEqual(await errors(), { colors: before.colors, notifications: before.notifications });
	alexa.initSmarthomeColorsExt = empty;
	alexa.getNotificationsPromise = async () => ({ notifications: [] });
	await Promise.all([get('smarthome', '1'), get('notifications', '1')]);
	assert.deepEqual(await errors(), {});
});

test('renaming and deleting cached devices do not clear a failed device load', async () => {
	const { account, alexa, get, errors } = fixture();
	await account.initAlexa(); // Attach the actual change-device listener.
	const device = { serialNumber: 'example', accountName: 'Original', deviceFamily: 'ECHO' };
	alexa.getDevicesPromise = async () => ({ devices: [device] });
	assert.match(await get('devices', '1'), /Original/);
	alexa.getDevicesPromise = fail;
	await get('devices', '1');
	const before = await errors();
	assert.ok(before.devices);

	alexa.findAsync = async () => device;
	alexa.renameDevicePromise = async () => ({ serialNumber: 'example', accountName: 'Changed' });
	alexa.deleteDevicePromise = empty;
	await alexa.renameDeviceExt('example', 'Changed');
	assert.match(await get('devices'), /Changed/);
	assert.deepEqual(await errors(), before);
	await alexa.deleteDeviceExt('example');
	assert.deepEqual(JSON.parse(await get('devices')), []);
	assert.deepEqual(await errors(), before);

	alexa.getDevicesPromise = async () => ({ devices: [] });
	await get('devices', '1');
	assert.deepEqual(await errors(), {});
});

test('a response without a device list is not a recovery; a valid full update is', async () => {
	const { account, alexa, get, errors } = fixture();
	alexa.getAutomationRoutinesPromise = empty;
	alexa.getDevicesPromise = fail;
	await get('devices', '1');
	assert.ok((await errors()).devices);
	alexa.getDevicesPromise = async () => ({ message: response });
	await get('devices', '1');
	assert.ok((await errors()).devices);
	alexa.getDevicesPromise = async () => ({ devices: [] });
	await account.updateAlexa();
	assert.deepEqual(await errors(), {});
});

function checkText(text) {
	assert.ok(text.length > 0 && text.length < 160);
	assert.doesNotMatch(text, /[<>]|TEST-|cookie|token|details/i);
}

// Observe both the live status event and the state read when a node is added later.
function observeErrors(account, editor) {
	const statuses = [];
	let Node;
	require(`../nodes/alexa-remote-${editor}`)({ nodes: {
		registerType(name, ctor) { Node = ctor; },
		getNode: () => account,
		createNode(node) {
			node.on = () => {};
			node.status = status => { if (status.fill === 'red') statuses.push(status.text); };
		},
	} });
	new Node({ account: 'example' });
	return statuses;
}

for (const action of ['initAlexa', 'refreshAlexa', 'updateAlexa']) {
	test(`${action} keeps raw load failures out of Routine and Other status`, async () => {
		const { account, alexa } = fixture();
		const editors = ['routine', 'other'];
		const live = editors.map(editor => observeErrors(account, editor));
		alexa.initExt = alexa.getDevicesPromise = fail;
		const failure = await account[action]().catch(error => error);
		assert.ok(failure instanceof Error);
		assert.equal(account.state.code, 'ERROR');
		for (const statuses of live) {
			assert.ok(statuses.length);
			statuses.forEach(checkText);
		}
		checkText(failure.message);
		for (const editor of editors) assert.deepEqual(observeErrors(account, editor), [failure.message]);
	});
}

test('a proxy startup failure does not expose its raw message in the node status', async t => {
	const { account } = fixture();
	account.authMethod = 'proxy';
	t.mock.method(require('../lib/common'), 'portAvailable', fail);
	const statuses = observeErrors(account, 'routine');
	await assert.rejects(account.initAlexa());
	assert.equal(statuses.length, 1);
	checkText(statuses[0]);
});

test('remote errors, UI builder failures and sounds do not forward response bodies', async () => {
	const { account, alexa, get, errors, warnings } = fixture();
	alexa.getSkillsExt = fail;
	await account.updateAlexa();
	const messages = await errors();
	assert.ok(messages.routines && messages.skills);
	checkText(JSON.stringify(messages));
	checkText(await get('sounds'));
	warnings.forEach(checkText);
});

test('an open editor refreshes its warnings without exposing data or accepting stale responses', async () => {
	const bus = new EventEmitter();
	const comms = {
		subscribe: (topic, fn) => bus.on(topic, fn),
		unsubscribe: (topic, fn) => bus.off(topic, fn),
		publish(topic, signal, retain) {
			assert.equal(signal, true);
			assert.equal(retain, false);
			bus.emit(topic);
		},
	};
	const { account, alexa, get, errors } = fixture(comms);
	await account.updateAlexa();
	const html = fs.readFileSync(path.join(__dirname, '../nodes/alexa-remote-account.html'), 'utf8');
	const script = html.split('<script type="text/javascript">')[1].split('</script>')[0];
	const pending = [];
	let def, close;
	vm.runInNewContext(script, {
		RED: { comms, nodes: { registerType(name, type) { def = type; } } },
		$: { get: () => ({ done(fn) { pending.push(fn); return this; }, fail() {} }) },
	});
	const loader = Object.assign(new EventEmitter(), { account: 'example', success: true });
	const info = { one(event, fn) { assert.equal(event, 'remove'); close = fn; } };
	let displayed;
	def.watchLoadErrors(loader, info, () => { displayed = loader.messages; });
	loader.emit('change');
	const before = await errors();
	pending.shift()(before);
	assert.ok(displayed.routines);
	loader.emit('change');
	alexa.getAutomationRoutinesPromise = empty;
	await get('routines', '1');
	assert.equal(pending.length, 2);
	pending.pop()(await errors());
	pending.shift()(before);
	assert.deepEqual(displayed, {});
	close();
	assert.equal(bus.eventNames().length, 0);
});

// Exercise the real inline editor callbacks without starting Node-RED.
for (const [editor, source] of [['routine', 'routines'], ['other', 'notifications']]) {
	const html = fs.readFileSync(path.join(__dirname, `../nodes/alexa-remote-${editor}.html`), 'utf8');
	const section = (start, end) => html.slice(html.indexOf(start), html.indexOf(end, html.indexOf(start)));
	test(`${editor} renders only a short text warning and clears it on recovery`, () => {
		const loader = { success: true, messages: { [source]: response } };
		const info = {
			text(value) { this.content = value; return this; },
			toggle(visible) { this.visible = visible; return this; },
			arTips(action, value) { assert.notEqual(typeof value, 'string', 'HTML rendering path'); },
		};
		const update = vm.runInNewContext('(' + section('function updateInfo()', "loader.on('change', updateInfo)") + ')', {
			info, loader, select: { arSelect: () => 'changeNotification' },
		});
		update();
		checkText(info.content);
		assert.ok(info.visible && info.content.includes(source));
		loader.messages = {};
		update();
		assert.equal(info.content, '');
		assert.equal(info.visible, false);
	});

	test(`${editor} ignores raw transport errors`, () => {
		const notices = [];
		const request = { done() { return this; }, fail(fn) { fn({ responseText: response }); } };
		const $ = () => ({ val: () => 'example' });
		$.get = $.when = () => request;
		const loader = new EventEmitter();
		vm.runInNewContext(section('loader.update = function', editor === 'other' ? 'const data = template(this.config' : "$('#dialog-form').css"), {
			loader, $, RED: { notify: text => notices.push(text) },
		});
		loader.load();
		if (editor === 'other') loader.loadSounds('example');
		assert.equal(notices.length, editor === 'other' ? 2 : 1);
		notices.forEach(checkText);
	});
}

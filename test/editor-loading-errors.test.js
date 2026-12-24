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
test('Echo keeps the saved Bluetooth gadget when the device list is unavailable', () => {
	const html = fs.readFileSync(path.join(__dirname, '../nodes/alexa-remote-echo.html'), 'utf8');
	const template = html.slice(html.indexOf('function template('), html.indexOf('function inDocument('));
	const group = html.slice(html.indexOf('bluetooth: function(data)'), html.indexOf('rename: function(data)'));
	const row = () => ({ appendTo() {} });
	const { bluetooth } = vm.runInNewContext(`${template}\n({${group}})`, {
		loader: { success: false, devices: [], bluetoothDevicesById: {}, listen() {} },
		arFormRow: row, editorTip: row,
		arTypedInputOrSelect(data = { type: 'str', value: '' }) {
			return {
				on() {},
				arTypedInputOrSelect(method) {
					if (method === 'value') return data.value;
					if (method === 'data') return data;
				},
			};
		},
	});
	for (const gadget of [{ type: 'str', value: '02:00:00:00:00:02' }, { type: 'msg', value: 'payload.address' }]) {
		const saved = { action: { type: 'str', value: 'unpair' }, device: { type: 'str', value: 'A' }, gadget };
		const save = bluetooth(saved);
		assert.deepEqual(structuredClone(save()), saved);
	}
});

test('Echo redraws Bluetooth fields without changing the context type or value', () => {
	const html = fs.readFileSync(path.join(__dirname, '../nodes/alexa-remote-echo.html'), 'utf8');
	const widget = html.slice(html.indexOf("$.widget('alexaRemote.arTypedInput',"), html.indexOf("$.widget('alexaRemote.arBaseOrSelect',"));
	let field;
	vm.runInNewContext(widget, { $: { widget(name, definition) { field = definition; } } });
	for (const type of ['flow', 'global']) {
		field.input = { typedInput(method, value) {
			if (method === 'type' || method === 'value') {
				assert.equal(value, undefined, `redrawing ${type} must not set ${method}`);
				return method === 'type' ? type : 'speaker';
			}
		} };
		field.refresh();
	}
});

// Run the Echo widgets and groups with the DOM and Node-RED input stubbed.
function echoEditor(saved, option = 'bluetooth') {
	const html = fs.readFileSync(path.join(__dirname, '../nodes/alexa-remote-echo.html'), 'utf8');
	const section = (start, end) => html.slice(html.indexOf(start), html.indexOf(end, html.indexOf(start)));
	const loader = Object.assign(new EventEmitter(), {
		success: false, devices: [], bluetoothDevicesById: {},
		listen(event, field, fn) { this.on(event, fn); },
	});
	const editor = {
		load(devices, bluetoothDevicesById) {
			Object.assign(loader, { success: true, devices, bluetoothDevicesById });
			loader.emit('change');
		},
	};
	class Element extends EventEmitter {
		css() { return this; }
		attr() { return this; }
		addClass() { return this; }
		html() { return this; }
		get() { return this; }
		is() { return this.visible; }
		show() { this.visible = true; }
		hide() { this.visible = false; }
		click(fn) { this.on('click', fn); }
		trigger(event, data) { this.emit(event, { stopPropagation() {} }, data); }
		empty() { this.options = []; }
		append(item) { if (typeof item === 'string') this.options.push({ value: '' }); return this; }
		appendTo(select) { select.options.push(this); }
		get selectedIndex() { return this.options.findIndex(o => o.value === this.value); }
		arSelect(method) { assert.equal(method, 'value'); return this.val(); }
		val(value) {
			if (!arguments.length) return this.options && this.selectedIndex <= 0 ? null : this.value;
			this.value = value;
			return this;
		}
		arTypedInput(method, value) {
			if (typeof method !== 'string') return this;
			if (arguments.length === 1) return this[method];
			this[method] = value;
			// The type can change before the selected value reaches the input.
			if (method === 'type') this.trigger('change');
		}
		arTypedInputOrSelect(method, ...args) {
			if (typeof method === 'string') return this.widget[method](...args) ?? this;
			const { arBaseOrSelect: base, arTypedInputOrSelect: typed } = $.alexaRemote;
			this.widget = { ...base, ...typed, element: this, options: method,
				_on(target, handlers) { target.on('change', handlers.change.bind(this)); },
			};
			for (const key of ['selectActive', 'choose']) {
				this.widget[key] = function (...args) {
					this._super = base[key].bind(this);
					return typed[key].apply(this, args);
				};
			}
			this.widget._create();
			return this;
		}
	}
	const $ = () => new Element();
	$.alexaRemote = {};
	$.widget = (name, base, definition = base) => { $.alexaRemote[name.split('.')[1]] = definition; };
	const row = { appendTo() {} };
	const groups = vm.runInNewContext([
		section('function template(', 'function inDocument('),
		section("$.widget('alexaRemote.arBaseOrSelect',", "$.widget('alexaRemote.arInputList',"),
		section('function arTypedInputOrSelect(', 'function arInputGroups('),
		'({',
		section('get: function (data)', 'command: function(data)'),
		section('bluetooth: function(data)', 'rename: function(data)'),
		'})',
	].join('\n'), {
		$, loader,
		arSelect(value) { return new Element().val(value); },
		arFormRow(field, label) { editor[label.toLowerCase()] = field.widget || field; return row; },
		editorTip(field, key) {
			const render = () => { editor.tip = key(); };
			field.on('change', render);
			render();
			return row;
		},
	});
	const getData = groups[option](saved);
	editor.save = () => structuredClone(getData());
	return editor;
}

const address = '02:00:00:00:00:02';
const echoes = [['A', 'Kitchen'], ['B', 'Bedroom']];
const gadgets = { A: [[address, 'Speaker']], B: [['02:00:00:00:00:03', 'Headphones']] };

test('Echo Get preserves a dynamic device when What changes and only defaults literal targets', () => {
	for (const type of ['msg', 'flow', 'global', 'env', 'jsonata']) {
		const editor = echoEditor({ what: 'playerInfo', device: { type: 'str', value: 'A' } }, 'get');
		editor.load(echoes);
		const device = { type, value: '' };
		editor.device.data(device);
		editor.what.val('device').trigger('change');
		assert.deepEqual(editor.save(), { what: 'device', device });
		assert.equal(editor.device.selectActive(), false);
		editor.device.data({ type, value: 'A' });
		editor.device.button.trigger('click');
		editor.what.val('preferences').trigger('change');
		assert.equal(editor.device.selectActive(), false);
		assert.deepEqual(editor.save().device, { type, value: 'A' });
		editor.device.button.trigger('click');
		editor.device.select.val('ALEXA_ALL_DSN').trigger('change');
		assert.deepEqual(editor.save().device, { type: 'str', value: 'ALEXA_ALL_DSN' });
	}
	const fresh = echoEditor({ what: 'device' }, 'get');
	fresh.load(echoes);
	assert.deepEqual(fresh.save().device, { type: 'str', value: 'ALEXA_ALL_DSN' });
});

test('Echo Bluetooth lists only replace a dynamic input on explicit selection', () => {
	for (const type of ['msg', 'flow', 'global', 'env', 'jsonata']) {
		const saved = { device: { type, value: 'A' }, gadget: { type, value: address }, action: { type, value: 'pair' } };
		const editor = echoEditor(saved);
		editor.load(echoes, gadgets);
		for (const name of ['device', 'gadget', 'action']) {
			const field = editor[name];
			assert.equal(field.selectActive(), false);
			field.button.trigger('click');
			assert.equal(field.selectActive(), true);
			assert.deepEqual(editor.save()[name], saved[name]);
			assert.equal(field.selectIndex(), -1, `${type} is not a literal ${name}`);
			field.select.trigger('change'); // No selectable value at the placeholder.
			assert.deepEqual(editor.save()[name], saved[name]);
			field.button.trigger('click');
			assert.deepEqual(editor.save()[name], saved[name]);
			assert.equal(editor.tip, 'bluetooth_dynamic');
			field.button.trigger('click');
			field.select.val(saved[name].value).trigger('change');
			assert.equal(field.select.val(), saved[name].value);
			assert.deepEqual(editor.save()[name], { type: 'str', value: saved[name].value });
		}
		assert.equal(editor.tip, 'bluetooth_pair');
	}
});

test('Echo Bluetooth reopens the action list at the manually entered action', () => {
	const editor = echoEditor();
	const { action } = editor;
	assert.equal(action.select.val(), 'pair');
	action.button.trigger('click');
	action.input.arTypedInput('value', 'unpair');
	action.input.trigger('change');
	action.button.trigger('click');
	assert.equal(action.select.val(), 'unpair');
	assert.equal(editor.tip, 'bluetooth_unpair');
	assert.deepEqual(editor.save().action, { type: 'str', value: 'unpair' });
});

test('Echo defaults a new Bluetooth gadget but preserves an empty Disconnect address', () => {
	const fresh = echoEditor();
	fresh.load(echoes, gadgets);
	assert.deepEqual(fresh.save().gadget, { type: 'str', value: address });
	assert.equal(fresh.gadget.select.val(), address);

	const saved = {
		device: { type: 'str', value: 'A' }, action: { type: 'str', value: 'disconnect' }, gadget: { type: 'str', value: '' },
	};
	const editor = echoEditor(saved);
	editor.load(echoes, gadgets);
	assert.deepEqual(editor.save(), saved);
	assert.equal(editor.gadget.selectActive(), false);
	editor.device.select.val('B').trigger('change');
	assert.deepEqual(editor.save().gadget, saved.gadget);
});

test('Echo keeps an unmatched Bluetooth address visible across device changes and reloads', () => {
	const gadget = { type: 'str', value: address };
	const editor = echoEditor({ device: { type: 'str', value: 'A' }, gadget });
	editor.load(echoes, gadgets);
	assert.equal(editor.gadget.selectActive(), true);
	editor.device.select.val('B').trigger('change');
	assert.equal(editor.gadget.selectActive(), false);
	assert.deepEqual(editor.save().gadget, gadget);
	editor.device.select.val('A').trigger('change');
	assert.equal(editor.gadget.select.val(), address);
	for (const options of [{}, { A: [] }, undefined]) {
		editor.load(echoes, options);
		assert.equal(editor.gadget.selectActive(), false);
		assert.deepEqual(editor.save().gadget, gadget);
	}
	editor.load([], {});
	assert.equal(editor.device.selectActive(), false);
	assert.deepEqual(editor.save().device, { type: 'str', value: 'A' });
	editor.load(echoes, gadgets);
	assert.equal(editor.gadget.selectActive(), true);
	assert.equal(editor.gadget.select.val(), address);
});

test('Echo does not default the gadget from a dynamic device key matching a serial number', () => {
	const editor = echoEditor({ device: { type: 'msg', value: 'A' } });
	editor.load(echoes, gadgets);
	assert.deepEqual(editor.save().gadget, { type: 'str', value: '' });
	editor.device.button.trigger('click');
	editor.device.select.val('B').trigger('change');
	assert.equal(editor.save().gadget.value, gadgets.B[0][0]);
});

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

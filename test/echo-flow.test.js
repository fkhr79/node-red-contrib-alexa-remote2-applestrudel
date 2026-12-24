const assert = require('node:assert/strict');
const { test } = require('node:test');
const { account, mockHttp, mount, checkReadResponses } = require('./helpers/flow');

function echo(t, owner, option, value) {
	owner.alexa.deviceByIdExt.set('A', { serialNumber: 'A', accountName: 'Office', deviceType: 'Echo' });
	return mount(t, 'echo', owner, { config: { option, value: { device: 'A', ...value } } });
}

for (const [what, key] of [
	['device', 'devices'], ['notifications', 'notifications'], ['preferences', 'devicePreferences'],
	['doNotDisturb', 'doNotDisturbDeviceStatusList'], ['wakeWord', 'wakeWords'], ['bluetooth', 'bluetoothStates'],
]) {
	test(`Echo ${what} rejects missing results but accepts an empty list for all devices`, async t => {
		const owner = account();
		const node = echo(t, owner, 'get', { what, device: 'ALEXA_ALL_DSN', cached: false });
		await checkReadResponses(t, owner, node, key, []);
	});

	test(`Echo ${what} checks the response before selecting the requested device`, async t => {
		const owner = account();
		const node = echo(t, owner, 'get', { what, cached: false });
		const item = what === 'device' ? { serialNumber: 'A' } : { deviceSerialNumber: 'A' };
		await checkReadResponses(t, owner, node, key, [item], what === 'notifications' ? [item] : item);
	});
}

test('Echo player info requires an object, not a missing field or list', async t => {
	const owner = account();
	const node = echo(t, owner, 'get', { what: 'playerInfo' });
	await checkReadResponses(t, owner, node, 'playerInfo', { state: 'PAUSED' });
});

test('Echo reports an invalid notification entry with the original input', async t => {
	const owner = account({ notifications: [null] });
	const node = echo(t, owner, 'get', { what: 'notifications' });
	const msg = { payload: 'original' };
	await node.input(msg);
	assert.deepEqual(node.sent, []);
	assert.deepEqual(node.errors, ['Alexa Echo → Notifications: unexpected response layout']);
	assert.equal(node.errorInputs[0], msg);
});

test('overlapping Echo requests keep their own action, input and HTTP status', async t => {
	const owner = account();
	const node = echo(t, owner, 'get', { what: { type: 'msg', value: 'action' } });
	const callbacks = [];
	owner.alexa.httpsGet = (url, callback) => callbacks.push(callback);
	const player = { action: 'playerInfo', topic: 'first', payload: false };
	const media = { action: 'media', topic: 'second' };
	const pending = [node.input(player), node.input(media)];
	callbacks[1](Object.assign(new Error('no body'), { statusCode: 502 }));
	callbacks[0](new Error('no body'));
	await Promise.all(pending);
	assert.deepEqual(node.errors, ['Alexa Echo → Media: no body (HTTP 502)', 'Alexa Echo → Player Info: no body']);
	assert.deepEqual(node.errorInputs, [media, player]);
	assert.deepEqual(node.sent, []);
	assert.equal(node.statuses.at(-1).fill, 'red');
});

for (const [action, label] of [['pair', 'Bluetooth Pair'], ['unpair', 'Bluetooth Unpair'], ['disconnect', 'Bluetooth Disconnect'], ['delete', 'Delete']]) {
	test(`Echo ${label} distinguishes an empty failure from an empty success`, async t => {
		const owner = account();
		const node = echo(t, owner, action === 'delete' ? 'delete' : 'bluetooth', { action, gadget: 'speaker' });
		mockHttp(t, owner, { statusCode: 404 }, { statusCode: 204 });
		await node.input({});
		assert.deepEqual(node.sent, []);
		assert.equal(owner.alexa.deviceByIdExt.has('A'), true);
		await node.input({});
		assert.deepEqual(node.errors, [`Alexa Echo → ${label}: no body`]);
		assert.deepEqual(node.sent, [{ payload: { success: true } }]);
		assert.equal(owner.alexa.deviceByIdExt.has('A'), action !== 'delete');
	});
}

test('notifications are filtered by device, including a successful empty result', async t => {
	const other = { deviceSerialNumber: 'B', id: 1 };
	const first = { deviceSerialNumber: 'A', id: 2 };
	const second = { deviceSerialNumber: 'A', id: 3 };
	const owner = account({ notifications: [other, first, second] }, { notifications: [other] });
	const node = echo(t, owner, 'get', { what: 'notifications' });
	await node.input({ topic: 'first' });
	await node.input({ topic: 'second' });
	assert.deepEqual(node.sent, [
		{ topic: 'first', payload: [first, second] },
		{ topic: 'second', payload: [] },
	]);
	assert.deepEqual(node.errors, []);
});

test('cached and fresh queries return the right version of the selected device', async t => {
	const owner = account({ devices: [{ serialNumber: 'B' }, { serialNumber: 'A', accountName: 'New office' }] });
	const cached = echo(t, owner, 'get', { what: 'device', cached: true });
	const fresh = echo(t, owner, 'get', { what: 'device', cached: false });
	await cached.input({});
	assert.deepEqual(owner.requests, []);
	assert.deepEqual(cached.sent, [{ payload: { serialNumber: 'A', accountName: 'Office', deviceType: 'Echo' } }]);
	await fresh.input({});
	assert.equal(owner.requests.length, 1);
	assert.deepEqual(fresh.sent, [{ payload: { serialNumber: 'A', accountName: 'New office' } }]);
	assert.deepEqual([...cached.errors, ...fresh.errors], []);
});

test('an uncached device query cannot fall back to another device or stale data', async t => {
	const owner = account({ devices: [{ serialNumber: 'B' }] });
	const node = echo(t, owner, 'get', { what: 'device', cached: false });
	await node.input({});
	assert.deepEqual(node.errors, ['no response for device: "Office" (A)']);
	assert.deepEqual(node.sent, []);
	assert.equal(node.statuses.at(-1).fill, 'red');
});

test('unknown devices are rejected without sending a request', async t => {
	const owner = account();
	const node = echo(t, owner, 'get', { what: 'device', device: 'missing' });
	await node.input({});
	assert.deepEqual(node.errors, ['device not found: "missing"']);
	assert.deepEqual(node.sent, []);
	assert.deepEqual(owner.requests, []);
});

for (const [option, label, value] of [['doNotDisturb', 'Do Not Disturb', { enabled: false }], ['alarmVolume', 'Alarm Volume', { volume: 10 }]]) {
	test(`Echo distinguishes reading and setting ${label} on failure`, async t => {
		const owner = account();
		const read = echo(t, owner, 'get', { what: option });
		const write = echo(t, owner, option, value);
		mockHttp(t, owner, { statusCode: 404 }, { statusCode: 404 });
		await read.input({});
		await write.input({});
		assert.deepEqual(read.errors, [`Alexa Echo → Get ${label}: no body`]);
		assert.deepEqual(write.errors, [`Alexa Echo → Set ${label}: no body`]);
	});
}

test('an unexpected alarm volume response does not expose the body', async t => {
	const owner = account();
	const node = echo(t, owner, 'get', { what: 'alarmVolume' });
	mockHttp(t, owner, { statusCode: 400, text: '{"message":"private detail"}' });
	const msg = { topic: 'volume' };
	await node.input(msg);
	assert.deepEqual(node.errors, ['Alexa Echo → Get Alarm Volume: unexpected response layout']);
	assert.equal(node.errorInputs[0], msg);
	assert.deepEqual(node.sent, []);
});

test('DND lookup preserves false for the selected device', async t => {
	const owner = account({ doNotDisturbDeviceStatusList: [
		{ deviceSerialNumber: 'B', enabled: true },
		{ deviceSerialNumber: 'A', enabled: false },
	] });
	const node = echo(t, owner, 'get', { what: 'doNotDisturb' });
	await node.input({});
	assert.deepEqual(node.sent, [{ payload: { deviceSerialNumber: 'A', enabled: false } }]);
	assert.deepEqual(node.errors, []);
});

for (const enabled of [true, false]) {
	test(`DND command passes enabled=${enabled} to the correct device`, async t => {
		const owner = account({ applied: true });
		const node = echo(t, owner, 'doNotDisturb', { enabled });
		await node.input({ topic: 'quiet' });
		assert.equal(owner.requests.length, 1);
		assert.equal(owner.requests[0].method, 'PUT');
		assert.deepEqual(owner.requests[0].body, { deviceSerialNumber: 'A', deviceType: 'Echo', enabled });
		assert.deepEqual(node.sent, [{ topic: 'quiet', payload: { applied: true } }]);
	});
}

test('a rejected DND change reports the error without a success message', async t => {
	const owner = account(new Error('DND unavailable'));
	const node = echo(t, owner, 'doNotDisturb', { enabled: false });
	await node.input({});
	assert.equal(owner.requests.length, 1);
	assert.deepEqual(node.errors, ['DND unavailable']);
	assert.deepEqual(node.sent, []);
	assert.equal(node.statuses.at(-1).fill, 'red');
});

test('an unsupported music command fails once and a following jump still works', async t => {
	const owner = account({ applied: true });
	const node = echo(t, owner, 'command', { what: { type: 'msg', value: 'action' }, value: 'track' });
	const invalid = { action: 'stop' };
	await node.input(invalid);
	assert.equal(node.errors.length, 1);
	assert.match(node.errors[0].message, /unsupported music command/i);
	assert.equal(node.errorInputs[0], invalid);
	assert.equal(node.statuses.at(-1).fill, 'red');
	assert.deepEqual(owner.requests, []);
	assert.deepEqual(node.sent, []);

	await node.input({ action: 'jump' });
	assert.equal(owner.requests.length, 1);
	assert.equal(owner.requests[0].body.mediaId, 'track');
	assert.deepEqual(node.sent, [{ action: 'jump', payload: { applied: true } }]);
	assert.equal(node.errors.length, 1);
});

test('a failed volume command sends nothing and the next input can set volume to zero', async t => {
	const owner = account(new Error('offline'), { applied: true });
	const node = echo(t, owner, 'command', { what: 'volume', value: { type: 'msg', value: 'payload' } });
	await node.input({ topic: 'failed', payload: 30 });
	assert.deepEqual(node.sent, []);
	assert.deepEqual(node.errors, ['offline']);
	assert.equal(node.statuses.at(-1).fill, 'red');
	await node.input({ topic: 'retry', payload: 0 });
	assert.deepEqual(owner.requests.map(r => r.body.volumeLevel), [30, 0]);
	assert.deepEqual(node.sent, [{ topic: 'retry', payload: { applied: true } }]);
	assert.deepEqual(node.errors, ['offline']);
	assert.deepEqual(node.statuses.slice(-2).map(s => s.fill), ['grey', 'green']);
});

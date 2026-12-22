const assert = require('node:assert/strict');
const { test } = require('node:test');
const { account, mount } = require('./helpers/flow');

function echo(t, owner, option, value) {
	owner.alexa.deviceByIdExt.set('A', { serialNumber: 'A', accountName: 'Office', deviceType: 'Echo' });
	return mount(t, 'echo', owner, { config: { option, value: { device: 'A', ...value } } });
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

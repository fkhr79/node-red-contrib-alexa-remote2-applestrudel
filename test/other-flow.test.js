const assert = require('node:assert/strict');
const { test } = require('node:test');
const { account, mockHttp, mount, checkReadResponses } = require('./helpers/flow');

function other(t, owner, option, value) {
	return mount(t, 'other', owner, { config: { option, value } });
}

for (const [what, key] of [['conversations', 'conversations'], ['notifications', 'notifications'], ['cards', 'cards'], ['list', 'values']]) {
	test(`Other ${what} rejects missing results but accepts an empty list`, async t => {
		const owner = account();
		const node = other(t, owner, 'get', { what, count: 5, list: 'TASK' });
		await checkReadResponses(t, owner, node, key, []);
	});
}

test('a failed notification load sends nothing and the next input returns all devices in one message', async t => {
	const owner = account(new Error('notifications unavailable'), { notifications: [
		{ id: 'N1', deviceSerialNumber: 'A' }, { id: 'N2', deviceSerialNumber: 'B' },
	] });
	const node = other(t, owner, 'get', { what: 'notifications' });
	await node.input({ topic: 'failed' });
	assert.equal(owner.requests.length, 1);
	assert.deepEqual(node.sent, []);
	assert.deepEqual(node.errors, ['notifications unavailable']);
	assert.equal(node.statuses.at(-1).fill, 'red');

	await node.input({ topic: 'retry' });
	assert.equal(owner.requests.length, 2);
	assert.deepEqual(node.sent, [{ topic: 'retry', payload: [
		{ id: 'N1', deviceSerialNumber: 'A' }, { id: 'N2', deviceSerialNumber: 'B' },
	] }]);
	assert.deepEqual(node.errors, ['notifications unavailable']);
	assert.deepEqual(node.statuses.slice(-2).map(s => s.fill), ['grey', 'green']);
});

test('card queries use each input count and return an empty array when there are no cards', async t => {
	const owner = account({ cards: [{ id: 'C1' }, { id: 'C2' }] }, { cards: [] });
	const node = other(t, owner, 'get', { what: 'cards', count: { type: 'msg', value: 'payload' } });
	await node.input({ topic: 'first', payload: 2 });
	await node.input({ topic: 'next', payload: 1 });
	const limits = owner.requests.map(r => new URL(r.url, 'https://example.invalid').searchParams.get('limit'));
	assert.deepEqual(limits, ['2', '1']);
	assert.deepEqual(node.sent, [
		{ topic: 'first', payload: [{ id: 'C1' }, { id: 'C2' }] },
		{ topic: 'next', payload: [] },
	]);
	assert.deepEqual(node.errors, []);
	assert.equal(node.statuses.at(-1).text, 'success');
});

test('a string card count is rejected before sending a request', async t => {
	const owner = account();
	const node = other(t, owner, 'get', { what: 'cards', count: { type: 'msg', value: 'payload' } });
	await node.input({ payload: '2' });
	assert.deepEqual(owner.requests, []);
	assert.deepEqual(node.sent, []);
	assert.equal(node.errors.length, 1);
	assert.match(node.errors[0], /invalid input.*count/);
	assert.equal(node.statuses.at(-1).fill, 'red');
});

test('a failed notification deletion keeps the notification until a successful retry', async t => {
	const owner = account();
	const cache = owner.alexa.notificationByIdExt;
	cache.set('N1', { id: 'notice', notificationIndex: 'N1', version: 1 });
	const node = other(t, owner, 'removeNotification', { notification: 'N1' });
	mockHttp(t, owner, { statusCode: 404 }, { statusCode: 204 });
	await node.input({});
	assert.equal(cache.has('N1'), true);
	assert.deepEqual(node.sent, []);
	await node.input({});
	assert.equal(cache.has('N1'), false);
	assert.deepEqual(node.errors, ['Alexa Other → Remove Notification: no body']);
	assert.deepEqual(node.sent, [{ payload: { success: true } }]);
});

test('adding a timer targets the requested device and returns the created notification', async t => {
	const owner = account({ notificationIndex: 'T1', type: 'Timer', timerLabel: 'Tea' });
	owner.alexa.deviceByIdExt.set('B', { serialNumber: 'B', deviceType: 'Echo' });
	// The extension passes a leading noCheck flag to the transport.
	const request = owner.alexa.httpsGet;
	owner.alexa.httpsGet = (noCheck, url, callback, options) => request(url, callback, options);
	const node = other(t, owner, 'addNotification', {
		type: 'Timer', label: 'Tea', status: 'on', sound: { id: 'bell' },
		device: { type: 'msg', value: 'device' }, time: { type: 'msg', value: 'payload' },
	});
	await node.input({ topic: 'start', device: 'B', payload: 30 });
	assert.equal(owner.requests.length, 1);
	const { url, method, body } = owner.requests[0];
	assert.equal(method, 'PUT');
	assert.equal(url, '/api/notifications/createReminder');
	assert.equal(body.deviceSerialNumber, 'B');
	assert.equal(body.type, 'Timer');
	assert.equal(body.timerLabel, 'Tea');
	assert.equal(body.remainingTime, 30000);
	assert.equal(body.status, 'ON');
	assert.deepEqual(node.sent, [{ topic: 'start', device: 'B', payload: { notificationIndex: 'T1', type: 'Timer', timerLabel: 'Tea' } }]);
	assert.deepEqual(node.errors, []);
});

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { account, mockHttp, mount } = require('./helpers/flow');

function list(t, owner, option, value) {
	return mount(t, 'list', owner, { config: { option, value } });
}

test('getLists sends the lists rather than the response envelope', async t => {
	const owner = account({ listInfoList: [{ listId: 'L1' }, { listId: 'L2' }] });
	const node = list(t, owner, 'getLists');
	await node.input({ topic: 'shopping' });
	assert.deepEqual(node.sent, [{ topic: 'shopping', payload: [{ listId: 'L1' }, { listId: 'L2' }] }]);
	assert.deepEqual(node.errors, []);
});

test('getList keeps the flow-facing ID, name and a zero count', async t => {
	const owner = account({ listInfo: { listId: 'L1', listName: 'Shopping', totalActiveItemsCount: '{"count":0}' } });
	const node = list(t, owner, 'getList', { list: 'L1' });
	await node.input({ topic: 'details' });
	assert.equal(node.sent.length, 1);
	assert.equal(node.sent[0].topic, 'details');
	const { id, name, totalActiveItemsCount } = node.sent[0].payload;
	assert.deepEqual({ id, name, totalActiveItemsCount }, { id: 'L1', name: 'Shopping', totalActiveItemsCount: 0 });
	assert.deepEqual(node.errors, []);
});

test('a list request before READY is rejected, not replayed later', async t => {
	const owner = account({ listInfoList: [] });
	owner.setState('UNINITIALISED');
	const node = list(t, owner, 'getLists');
	await node.input({ topic: 'early' });
	assert.deepEqual(node.errors, ['account not initialised']);
	assert.deepEqual(owner.requests, []);
	assert.equal(node.statuses.at(-1).fill, 'red');
	owner.setState('READY');
	await node.input({ topic: 'ready' });
	assert.equal(owner.requests.length, 1);
	assert.deepEqual(node.sent, [{ topic: 'ready', payload: [] }]);
	assert.deepEqual(node.errors, ['account not initialised']);
});

test('an empty list still produces a message and keeps the original topic', async t => {
	const owner = account({ itemInfoList: [] });
	const node = list(t, owner, 'getListItems', { list: { type: 'msg', value: 'payload' } });
	await node.input({ topic: 'items', payload: 'L1' });
	assert.match(owner.requests[0].url, /\/lists\/L1\/items\//);
	assert.deepEqual(node.sent, [{ topic: 'items', payload: [] }]);
	assert.deepEqual(node.errors, []);
	assert.deepEqual(node.statuses.slice(-2).map(s => s.text), ['sending', 'success']);
});

test('addItem sends the requested text and returns the created item', async t => {
	const owner = account({ itemInfoList: [{ itemId: 'I1' }] });
	const node = list(t, owner, 'addItem', { list: 'L1', text: 'Milk' });
	await node.input({});
	assert.equal(owner.requests[0].method, 'POST');
	assert.equal(owner.requests[0].body.items[0].itemName, 'Milk');
	assert.deepEqual(node.sent, [{ payload: [{ itemId: 'I1' }] }]);
});

test('editItem can explicitly reopen a completed item and returns its new version', async t => {
	const owner = account({ itemInfoList: [{ itemId: 'I1', version: 8 }] });
	const node = list(t, owner, 'editItem', { list: 'L1', item: 'I1', text: 'Milk', version: 7, completed: false });
	await node.input({});
	assert.equal(owner.requests.length, 1);
	const { url, method, body } = owner.requests[0];
	assert.equal(method, 'PUT');
	assert.match(url, /\/lists\/L1\/items\/I1\?version=7$/);
	const changes = Object.fromEntries(body.itemAttributesToUpdate.map(entry => [entry.type, entry.value]));
	assert.deepEqual(changes, { itemName: 'Milk', itemStatus: 'ACTIVE' });
	assert.deepEqual(node.sent, [{ payload: [{ itemId: 'I1', version: 8 }] }]);
});

test('a string version is rejected before editing a list item', async t => {
	const owner = account();
	const node = list(t, owner, 'editItem', { list: 'L1', item: 'I1', text: 'Milk', version: '7' });
	await node.input({});
	assert.deepEqual(owner.requests, []);
	assert.deepEqual(node.sent, []);
	assert.equal(node.errors.length, 1);
	assert.match(node.errors[0], /number 'version'/);
	assert.equal(node.statuses.at(-1).fill, 'red');
});

test('removeItem includes the real HTTP status once without exposing the response body', async t => {
	const owner = account();
	const node = list(t, owner, 'removeItem', { list: 'L1', item: 'I1', version: 7 });
	mockHttp(t, owner, { statusCode: 409, text: '{"message":"private detail"}' });
	await node.input({});
	assert.deepEqual(node.errors, ['Alexa List → Remove Item: Request failed (HTTP 409)']);
	assert.deepEqual(node.sent, []);
	assert.match(node.statuses.at(-1).text, /HTTP 409/);
});

test('removeItem reports a version conflict without sending a success message', async t => {
	const owner = account(new Error('version conflict'));
	const node = list(t, owner, 'removeItem', { list: 'L1', item: 'I1', version: 7 });
	await node.input({});
	assert.equal(owner.requests.length, 1);
	assert.equal(owner.requests[0].method, 'DELETE');
	assert.match(owner.requests[0].url, /\/lists\/L1\/items\/I1\?version=7$/);
	assert.deepEqual(node.errors, ['version conflict']);
	assert.deepEqual(node.sent, []);
	assert.equal(node.statuses.at(-1).fill, 'red');
});

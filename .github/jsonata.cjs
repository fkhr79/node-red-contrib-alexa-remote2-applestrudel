// Use the Node-RED installation for this test run, not a JSONata substitute.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { util } = require('@node-red/util');
const { account, mount } = require('../test/helpers/flow');

const expr = value => ({ type: 'jsonata', value });

test('Echo Custom reports one evaluation error and accepts the next message', async t => {
	const owner = account();
	owner.alexa.deviceByIdExt.set('A', { serialNumber: 'A' });
	const config = expr('payload ? {"option":"get", "value":{"what":"device", "cached":true, "device":payload}} : $error("missing device")');
	const node = mount(t, 'echo', owner, { config }, util);
	const msg = { payload: false, topic: 'device', _msgid: 'request-1', error: { source: { id: 'echo', count: 2 } } };
	const original = structuredClone(msg);
	await node.input(msg);
	assert.equal(node.errorInputs[0], msg);
	assert.deepEqual(msg, original);
	assert.equal(node.errors.length, 1);
	assert.equal(node.errors[0].message, 'missing device');
	assert.equal(node.errors[0].code, 'D3137');
	assert.equal(node.statuses.at(-1).fill, 'red');
	assert.deepEqual(node.sent, []);
	await node.input({ payload: 'A' });
	assert.deepEqual(node.sent, [{ payload: { serialNumber: 'A' } }]);
	assert.equal(node.statuses.at(-1).fill, 'green');
	assert.equal(node.errors.length, 1);
});

test('Echo Custom rejects an unknown operation instead of staying in sending', async t => {
	const owner = account();
	const node = mount(t, 'echo', owner, { config: expr('payload') }, util);
	await node.input({ payload: { option: 'unknown' } });
	assert.equal(node.errors.length, 1);
	assert.equal(node.statuses.at(-1).fill, 'red');
	assert.deepEqual(node.sent, []);
	assert.deepEqual(owner.requests, []);
});

test('Echo still handles a cached msg lookup synchronously without JSONata', async t => {
	const owner = account();
	owner.alexa.deviceByIdExt.set('A', { serialNumber: 'A' });
	const config = { option: 'get', value: { what: 'device', cached: true, device: { type: 'msg', value: 'payload' } } };
	const node = mount(t, 'echo', owner, { config }, util);
	const input = node.input({ payload: 'A' });
	assert.equal(node.sent.length, 1);
	await input;
	assert.deepEqual(node.sent, [{ payload: { serialNumber: 'A' } }]);
});

test('An evaluated command cannot outlive the account or the node', async t => {
	for (const close of [false, true]) {
		const owner = account();
		const node = mount(t, 'list', owner, { config: expr('payload') }, util);
		const input = node.input({ payload: { option: 'getLists' } });
		const replacement = account();
		if (close) node.close();
		else owner.alexa = replacement.alexa;
		await input;
		assert.deepEqual([...owner.requests, ...replacement.requests], []);
		assert.deepEqual(node.sent, []);
	}
});

test('Speak resolves expressions in text and device arrays before building the sequence', async t => {
	const owner = account();
	owner.alexa.deviceByIdExt.set('A', { serialNumber: 'A', deviceType: 'Echo', clusterMembers: [] });
	t.mock.method(require('../lib/common'), 'nodeGetLogCb', () => () => {}, { times: 1 });
	const send = t.mock.method(owner.alexa, 'sendSequenceNodeExt', async () => true);
	const routineNode = { type: 'speak', payload: {
		type: 'regular', devices: [expr('topic')], text: expr('"Hello " & payload'),
	} };
	const node = mount(t, 'routine', owner, { routineNode }, util);
	await node.input({ topic: 'A', payload: 'world' });
	assert.deepEqual(node.errors, []);
	assert.equal(send.mock.callCount(), 1);
	const { operationPayload } = send.mock.calls[0].arguments[0];
	assert.equal(operationPayload.deviceSerialNumber, 'A');
	assert.equal(operationPayload.textToSpeak, 'Hello world');
	assert.equal(node.sent.length, 1);
});

test('List combines msg, num and JSONata values, including false and zero', async t => {
	const owner = account();
	const update = t.mock.method(owner.alexa, 'updateListItemPromise', async () => true);
	const config = { option: 'editItem', value: {
		list: { type: 'msg', value: 'topic' }, item: 'I', version: { type: 'num', value: '0' },
		text: expr('$uppercase(payload)'), completed: expr('payload = "done"'),
	} };
	const node = mount(t, 'list', owner, { config }, util);
	await node.input({ topic: 'L', payload: 'milk' });
	assert.deepEqual(node.errors, []);
	assert.deepEqual(update.mock.calls.map(c => c.arguments), [['L', 'I', { value: 'MILK', version: 0, completed: false }]]);
});

test('Other uses numeric results and validates an empty sequence as a missing count', async t => {
	const owner = account();
	const cards = t.mock.method(owner.alexa, 'getCardsPromise', async () => ({ cards: [] }));
	const config = { option: 'get', value: { what: 'cards', count: expr('payload.count') } };
	const node = mount(t, 'other', owner, { config }, util);
	await node.input({ payload: {} });
	assert.equal(cards.mock.callCount(), 0);
	assert.match(node.errors[0], /invalid input/);
	await node.input({ payload: { count: 0 } });
	assert.deepEqual(cards.mock.calls.map(c => c.arguments), [[0, '%t']]);
	assert.equal(node.errors.length, 1);
	assert.equal(node.sent.length, 1);
});

test('Smarthome resolves value and scale, sending no partial batch on syntax errors', async t => {
	const owner = account();
	for (const entityId of ['A', 'B']) owner.alexa.smarthomeSimplifiedByEntityIdExt.set(entityId, { entityId });
	const execute = t.mock.method(owner.alexa, 'executeSmarthomeDeviceActionExt', async requests => ({
		controlResponses: requests.map(({ entityId }) => ({ entityId })), errors: [],
	}));
	const actions = scale => ({ option: 'action', value: [
		{ entity: 'A', action: 'setBrightness', value: expr('payload * 2') },
		{ entity: 'B', action: 'setTargetTemperature', value: expr('payload'), scale: expr(scale) },
	] });
	const bad = mount(t, 'smarthome', owner, { config: actions('(') }, util);
	const msg = { payload: 20, topic: 'temperature', _msgid: 'request-2' };
	await bad.input(msg);
	assert.equal(bad.errorInputs[0], msg);
	assert.equal(bad.errors.length, 1);
	assert.equal(bad.errors[0].code, 'S0203');
	assert.equal(bad.statuses.at(-1).fill, 'red');
	assert.deepEqual(bad.sent, []);
	assert.equal(execute.mock.callCount(), 0);
	const node = mount(t, 'smarthome', owner, { config: actions('topic'), outputs: 2 }, util);
	await node.input({ payload: 20, topic: 'fahrenheit' });
	assert.deepEqual(node.errors, []);
	assert.equal(execute.mock.callCount(), 1);
	assert.deepEqual(execute.mock.calls[0].arguments[0].map(r => r.parameters), [
		{ action: 'setBrightness', brightness: 40 },
		{ action: 'setTargetTemperature', 'targetTemperature.value': 20, 'targetTemperature.scale': 'FAHRENHEIT' },
	]);
});

for (const what of ['device', 'group']) {
	test(`Smarthome forget ${what} requires a resolved ID`, async t => {
		const owner = account();
		const method = what === 'device' ? 'deleteSmarthomeDeviceExt' : 'deleteSmarthomeGroupExt';
		const remove = t.mock.method(owner.alexa, method, async () => true);
		const config = { option: 'forget', value: { what, entity: expr('payload.id') } };
		const node = mount(t, 'smarthome', owner, { config }, util);
		await node.input({ payload: {} });
		assert.equal(remove.mock.callCount(), 0);
		assert.equal(node.errors.length, 1);
		await node.input({ payload: { id: 'A' } });
		assert.deepEqual(remove.mock.calls.map(c => c.arguments), [['A']]);
		assert.equal(node.sent.length, 1);
	});
}

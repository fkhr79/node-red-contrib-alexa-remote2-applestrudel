const assert = require('node:assert/strict');
const { test } = require('node:test');
const common = require('../lib/common');
const { account, mockHttp, mount } = require('./helpers/flow');

function smarthome(t, owner, option, value = [], outputs = 1) {
	// httpsGetPromise passes an extra leading noCheck flag to the transport.
	const transport = owner.alexa.httpsGet;
	owner.alexa.httpsGet = (...args) => {
		if (typeof args[0] === 'boolean') args.shift();
		return transport(...args);
	};
	// Supply the missing Node-RED utility at registration, keeping the real output router.
	const { assignNode } = common;
	t.mock.method(common, 'assignNode', (RED, ...args) => {
		RED.util.cloneMessage ??= structuredClone;
		return assignNode(RED, ...args);
	}, { times: 1 });
	return mount(t, 'smarthome', owner, { config: { option, value }, outputs });
}

function appliances(...responses) {
	const owner = account(...responses);
	const devices = owner.alexa.smarthomeSimplifiedByEntityIdExt;
	devices.set('E1', { entityId: 'E1', applianceId: 'A1', type: 'APPLIANCE', name: 'Desk lamp' });
	devices.set('E2', { entityId: 'E2', applianceId: 'A2', type: 'APPLIANCE', name: 'Heater' });
	return owner;
}

for (const [what, label] of [['device', 'Device'], ['group', 'Group'], ['allDevices', 'All Devices']]) {
	test(`Forget ${label} reports an empty failure and accepts an empty success`, async t => {
		const owner = appliances();
		owner.alexa.smarthomeSimplifiedByEntityIdExt.set('G1', { type: 'GROUP', groupId: 'group.office' });
		const node = smarthome(t, owner, 'forget', { what, entity: { type: 'msg', value: 'payload' } });
		mockHttp(t, owner, { statusCode: 404 }, { statusCode: 204 });
		const payload = what === 'group' ? 'G1' : 'E1';
		await node.input({ payload });
		assert.deepEqual(node.sent, []);
		await node.input({ payload });
		assert.deepEqual(node.errors, [`Alexa Smarthome → Forget ${label}: no body`]);
		assert.deepEqual(node.sent, [{ payload: { success: true } }]);
	});
}

for (const [option, label] of [['query', 'Query'], ['action', 'Action']]) {
	test(`Smarthome ${label} reports a failed request without the server message`, async t => {
		const owner = appliances({ message: 'private detail' });
		const node = smarthome(t, owner, option, [{ entity: 'E1', action: 'turnOn' }]);
		const msg = { topic: 'light', payload: false };
		await node.input(msg);
		assert.deepEqual(node.errors, [`Alexa Smarthome → ${label}: Request failed`]);
		assert.equal(node.errorInputs[0], msg);
		assert.deepEqual(node.sent, []);
	});
}

function state(entityId, properties) {
	return {
		entity: { entityId, entityType: 'APPLIANCE' },
		capabilityStates: Object.entries(properties).map(([name, value]) => JSON.stringify({ name, value })),
	};
}

function readings(messages) {
	return messages.map(({ id, topic, payload }) => ({ id, topic, payload }));
}

test('smarthome queries share one read per appliance and route reversed replies in query order', async t => {
	const owner = appliances({ deviceStates: [
		state('A2', { powerState: 'ON', temperature: 21 }),
		state('A1', { powerState: 'OFF', brightness: 0 }),
	], errors: [] });
	const node = smarthome(t, owner, 'query', [
		{ entity: 'desk lamp', property: 'brightness' },
		{ entity: 'E2' },
		{ entity: 'A1', property: 'powerState' },
	], 3);
	await node.input({ topic: 'poll', requestId: 'first' });
	assert.deepEqual(owner.requests, [{ url: '/api/phoenix/state', method: 'POST', body: { stateRequests: [
		{ entityType: 'APPLIANCE', entityId: 'A1' },
		{ entityType: 'APPLIANCE', entityId: 'A2' },
	] } }]);
	assert.deepEqual(node.errors, []);
	assert.equal(node.sent.length, 1);
	assert.deepEqual(readings(node.sent[0]), [
		{ id: 'A1', topic: 'Desk lamp', payload: 0 },
		{ id: 'A2', topic: 'Heater', payload: { powerState: 'ON', temperature: 21 } },
		{ id: 'A1', topic: 'Desk lamp', payload: 'OFF' },
	]);
	assert.deepEqual(node.sent[0].map(msg => msg.requestId), ['first', 'first', 'first']);
	assert.deepEqual(node.statuses.slice(-2).map(s => s.text), ['sending', '3/3 successful']);
});

test('a failed query reports its device error and keeps successful readings on the shared output', async t => {
	const owner = appliances({
		deviceStates: [state('A1', { powerState: 'ON' })],
		errors: [{ entity: { entityId: 'A2', entityType: 'APPLIANCE' }, code: 'ENDPOINT_UNREACHABLE' }],
	});
	const node = smarthome(t, owner, 'query');
	await node.input({ topic: 'poll', payload: [{ entity: 'Heater' }, { entity: 'E1', property: 'powerState' }] });
	assert.deepEqual(node.errors, ['ENDPOINT_UNREACHABLE']);
	assert.equal(node.sent.length, 1);
	assert.equal(node.sent[0].length, 1);
	assert.equal(node.sent[0][0].topic, 'poll');
	assert.deepEqual(readings(node.sent[0][0].payload), [{ id: 'A1', topic: 'Desk lamp', payload: 'ON' }]);
	assert.equal(node.statuses.at(-1).fill, 'yellow');
	assert.equal(node.statuses.at(-1).text, '1/2 successful');
});

for (const [failed, working] of [[1, 2], [2, 1]]) {
	function successfulMessage(node) {
		assert.deepEqual(node.errors, ['OFFLINE']);
		assert.equal(node.sent.length, 1);
		const outputs = node.sent[0];
		assert.equal(outputs.length, 2);
		assert.equal(outputs[failed - 1], null);
		assert.equal(node.statuses.at(-1).fill, 'yellow');
		assert.equal(node.statuses.at(-1).text, '1/2 successful');
		return outputs[working - 1];
	}

	test(`smarthome query keeps the reading on output ${working} when device ${failed} fails`, async t => {
		const owner = appliances({
			deviceStates: [state(`A${working}`, { powerState: 'ON' })],
			errors: [{ entity: { entityId: `A${failed}`, entityType: 'APPLIANCE' }, code: 'OFFLINE' }],
		});
		const node = smarthome(t, owner, 'query', [
			{ entity: 'E1', property: 'powerState' }, { entity: 'E2', property: 'powerState' },
		], 2);
		await node.input({ requestId: 'poll' });
		const msg = successfulMessage(node);
		assert.equal(msg.id, `A${working}`);
		assert.equal(msg.payload, 'ON');
		assert.equal(msg.requestId, 'poll');
	});

	test(`smarthome action keeps the confirmation on output ${working} when device ${failed} fails`, async t => {
		const owner = appliances({
			controlResponses: [{ entityId: `E${working}`, code: 'SUCCESS' }],
			errors: [{ entity: { entityId: `E${failed}`, entityType: 'APPLIANCE' }, message: 'OFFLINE' }],
		});
		const node = smarthome(t, owner, 'action', [
			{ entity: 'E1', action: 'turnOn' }, { entity: 'E2', action: 'turnOff' },
		], 2);
		await node.input({ requestId: 'control' });
		assert.deepEqual(successfulMessage(node), { requestId: 'control', entityId: `E${working}`, code: 'SUCCESS' });
	});
}

test('with three queries and two outputs only the overflow is grouped on the last output', async t => {
	const owner = appliances({
		deviceStates: [state('A1', { brightness: 0, powerState: 'OFF' })],
		errors: [{ entity: { entityId: 'A2', entityType: 'APPLIANCE' }, code: 'OFFLINE' }],
	});
	const node = smarthome(t, owner, 'query', [
		{ entity: 'E1', property: 'brightness' }, { entity: 'E2' }, { entity: 'E1', property: 'powerState' },
	], 2);
	await node.input({ topic: 'poll' });
	assert.deepEqual(node.errors, ['OFFLINE']);
	assert.equal(node.sent.length, 1);
	assert.equal(node.sent[0].length, 2);
	const [first, rest] = node.sent[0];
	assert.deepEqual(readings([first]), [{ id: 'A1', topic: 'Desk lamp', payload: 0 }]);
	assert.equal(rest.topic, 'poll');
	assert.deepEqual(readings(rest.payload), [{ id: 'A1', topic: 'Desk lamp', payload: 'OFF' }]);
	assert.equal(node.statuses.at(-1).text, '2/3 successful');
});

test('smarthome actions use entity IDs, convert message values and route reversed confirmations', async t => {
	const owner = appliances({ controlResponses: [
		{ entityId: 'E2', code: 'SUCCESS' },
		{ entityId: 'E1', code: 'SUCCESS' },
	], errors: [] });
	const node = smarthome(t, owner, 'action', [
		{ entity: 'A1', action: 'setBrightness', value: { type: 'msg', value: 'level' } },
		{ entity: 'Heater', action: 'setTargetTemperature', value: { type: 'msg', value: 'payload' },
			scale: { type: 'msg', value: 'unit' } },
	], 2);
	const input = { topic: 'evening', level: '35', payload: '70.5', unit: 'fahrenheit' };
	await node.input({ ...input });
	assert.deepEqual(node.errors, []);
	assert.equal(owner.requests.length, 1);
	const { url, method, body } = owner.requests[0];
	assert.equal(url, '/api/phoenix/state');
	assert.equal(method, 'PUT');
	assert.deepEqual(body.controlRequests.map(({ entityId, parameters }) => ({ entityId, parameters })), [
		{ entityId: 'E1', parameters: { action: 'setBrightness', brightness: 35 } },
		{ entityId: 'E2', parameters: {
			action: 'setTargetTemperature', 'targetTemperature.value': 70.5, 'targetTemperature.scale': 'FAHRENHEIT',
		} },
	]);
	assert.deepEqual(node.sent, [[
		{ ...input, entityId: 'E1', code: 'SUCCESS' },
		{ ...input, entityId: 'E2', code: 'SUCCESS' },
	]]);
	assert.equal(node.statuses.at(-1).text, '2/2 successful');
});

test('an unknown target prevents the entire smarthome action batch from running', async t => {
	const owner = appliances();
	const node = smarthome(t, owner, 'action');
	await node.input({ payload: [{ entity: 'E1', action: 'turnOn' }, { entity: 'missing', action: 'turnOff' }] });
	assert.deepEqual(owner.requests, []);
	assert.deepEqual(node.sent, []);
	assert.deepEqual(node.errors, ['smarthome entity not found: "missing"']);
	assert.equal(node.statuses.at(-1).fill, 'red');
});

test('a failed smarthome command sends nothing and can be retried after the rate limit', async t => {
	t.mock.timers.enable({ apis: ['Date'] });
	const owner = appliances(new Error('control unavailable'), { controlResponses: [{ entityId: 'E1' }], errors: [] });
	const node = smarthome(t, owner, 'action');
	const payload = [{ entity: 'E1', action: 'turnOff' }];
	await node.input({ topic: 'failed', payload });
	assert.deepEqual(node.sent, []);
	assert.deepEqual(node.errors.splice(0), ['control unavailable']);
	assert.equal(node.statuses.at(-1).fill, 'red');
	await node.input({ topic: 'too early', payload });
	assert.equal(owner.requests.length, 1);
	assert.deepEqual(node.sent, []);
	assert.equal(node.errors.length, 1);
	assert.match(node.errors.shift(), /try again in 5 minutes/i);
	t.mock.timers.tick(6 * 60 * 1000);
	await node.input({ topic: 'retry', payload });
	assert.equal(owner.requests.length, 2);
	assert.deepEqual(node.sent, [[{ topic: 'retry', payload, entityId: 'E1' }]]);
	assert.deepEqual(node.errors, []);
	assert.deepEqual(node.statuses.slice(-2).map(s => s.fill), ['grey', 'green']);
});

test('the same group query works after a failed smarthome inventory load is retried', async t => {
	const groups = { applianceGroups: [{ groupId: 'group.office', name: 'Office', applianceIds: ['A1', 'A2'] }] };
	const items = [
		{ legacyAppliance: { entityId: 'E1', applianceId: 'A1', friendlyName: 'Desk', applianceTypes: ['LIGHT'] } },
		{ legacyAppliance: { entityId: 'E2', applianceId: 'A2', friendlyName: 'Wall', applianceTypes: ['LIGHT'] } },
	];
	const owner = account(
		groups, [], new Error('inventory unavailable'),
		groups, [], { data: { endpoints: { items } } },
		{ deviceStates: [state('A2', { brightness: 80 }), state('A1', { brightness: 20 })], errors: [] },
	);
	const node = smarthome(t, owner, 'query', [{ entity: 'Office', property: 'brightness' }]);
	await owner.alexa.loadSmarthomeExt();
	await node.input({ requestId: 'failed' });
	assert.deepEqual(node.errors, ['smarthome entity not found: "Office"']);
	assert.equal(node.statuses.at(-1).fill, 'red');
	assert.deepEqual(node.sent, []);
	assert.equal(owner.requests.length, 3);
	await owner.alexa.loadSmarthomeExt();
	await node.input({ requestId: 'retry' });
	assert.deepEqual(owner.requests.at(-1).body.stateRequests, [{ entityType: 'GROUP', entityId: 'office' }]);
	assert.deepEqual(node.errors, ['smarthome entity not found: "Office"']);
	assert.equal(node.sent.length, 1);
	assert.equal(node.sent[0].length, 1);
	const group = node.sent[0][0];
	assert.equal(group.requestId, 'retry');
	assert.equal(group.topic, 'Office');
	assert.equal(group.type, 'GROUP');
	assert.deepEqual(readings(group.payload), [
		{ id: 'A1', topic: 'Desk', payload: 20 },
		{ id: 'A2', topic: 'Wall', payload: 80 },
	]);
	assert.equal(node.statuses.at(-1).fill, 'green');
});

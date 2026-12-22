const assert = require('node:assert/strict');
const { test } = require('node:test');
const { account, mount } = require('./helpers/flow');

function routine(t, owner, routineNode) {
	owner.locale = 'en-GB';
	owner.alexa.ownerCustomerId = 'customer';
	owner.alexa.deviceByIdExt.set('A', { serialNumber: 'A', deviceType: 'Echo', clusterMembers: [] });
	owner.alexa.deviceByIdExt.set('B', { serialNumber: 'B', deviceType: 'Dot', clusterMembers: [] });

	// Preview passes an extra noCheck flag to the transport; media queries do not.
	const request = owner.alexa.httpsGet;
	owner.alexa.httpsGet = (...args) => {
		if (typeof args[0] === 'boolean') args.shift();
		return request(...args);
	};
	// The flow helper has no Node-RED log sink. Stub only this node's logger.
	t.mock.method(require('../lib/common'), 'nodeGetLogCb', () => () => {}, { times: 1 });
	return mount(t, 'routine', owner, { routineNode });
}

function speakAtVolume(t, owner, devices = ['A', 'B']) {
	return routine(t, owner, {
		type: 'speakAtVolume',
		payload: { type: 'regular', devices, mode: 'add', volume: 10, text: { type: 'msg', value: 'payload' } },
	});
}

function checkMediaQueries(requests) {
	assert.deepEqual(requests.map(({ url }) => {
		const { pathname, searchParams } = new URL(url, 'https://example.invalid');
		return [pathname, searchParams.get('deviceSerialNumber'), searchParams.get('deviceType')];
	}), [['/api/media/state', 'A', 'Echo'], ['/api/media/state', 'B', 'Dot']]);
}

function checkSpeech(requests, text, raised, original) {
	assert.equal(requests.length, 3);
	checkMediaQueries(requests.slice(0, 2));
	const { url, method, body } = requests[2];
	assert.equal(method, 'POST');
	assert.equal(url, '/api/behaviors/preview');
	const { startNode } = JSON.parse(body.sequenceJson);
	assert.equal(startNode['@type'], 'com.amazon.alexa.behaviors.model.SerialNode');
	assert.equal(startNode.nodesToExecute.length, 3);
	const [raise, speak, restore] = startNode.nodesToExecute;
	function checkStep(step, type, first, second) {
		assert.equal(step['@type'], 'com.amazon.alexa.behaviors.model.ParallelNode');
		assert.deepEqual(step.nodesToExecute.map(n => n.type), [type, type]);
		assert.deepEqual(step.nodesToExecute.map(n => n.operationPayload), [
			{ deviceSerialNumber: 'A', deviceType: 'Echo', locale: 'en-GB', customerId: 'customer', ...first },
			{ deviceSerialNumber: 'B', deviceType: 'Dot', locale: 'en-GB', customerId: 'customer', ...second },
		]);
	}
	checkStep(raise, 'Alexa.DeviceControls.Volume', { value: raised[0] }, { value: raised[1] });
	checkStep(speak, 'Alexa.Speak', { textToSpeak: text }, { textToSpeak: text });
	checkStep(restore, 'Alexa.DeviceControls.Volume', { value: original[0] }, { value: original[1] });
}

test('Speak At Volume caps each increase at 100 and restores both devices after speaking', async t => {
	const owner = account({ volume: 0 }, { volume: 95 }, { accepted: true });
	const node = speakAtVolume(t, owner);
	await node.input({ topic: 'door', payload: 'Someone is here' });
	checkSpeech(owner.requests, 'Someone is here', [10, 100], [0, 95]);
	assert.deepEqual(node.sent, [{ topic: 'door', payload: { accepted: true } }]);
	assert.deepEqual(node.errors, []);
	assert.deepEqual(node.statuses.slice(-2).map(s => s.text), ['sending', 'success']);
});

test('an unknown second target prevents a partial routine on the first device', async t => {
	const owner = account();
	const node = speakAtVolume(t, owner, ['A', 'missing']);
	await node.input({ payload: 'Dinner is ready' });
	assert.deepEqual(owner.requests, []);
	assert.deepEqual(node.sent, []);
	assert.deepEqual(node.errors, ['could not find device: "missing"']);
	assert.equal(node.statuses.at(-1).fill, 'red');
});

test('a saved routine recovers after a failed load and resolves the device anew for each input', async t => {
	const template = {
		deviceType: 'ALEXA_CURRENT_DEVICE_TYPE', deviceSerialNumber: 'ALEXA_CURRENT_DSN', locale: 'ALEXA_CURRENT_LOCALE',
	};
	const saved = { automationId: 'R1', sequence: { startNode: { type: 'Alexa.Weather.Play', operationPayload: template } } };
	const owner = account(new Error('load failed'), [saved], { accepted: 'first' }, { accepted: 'second' });
	const node = routine(t, owner, { type: 'routine', payload: { routine: 'R1', device: { type: 'msg', value: 'device' } } });
	const load = () => owner.alexa.loadOptionalExt('routines', owner.alexa.initRoutinesExt);
	await load();
	await node.input({ device: 'A' });
	assert.deepEqual(node.errors, ['could not find routine: "R1"']);
	assert.deepEqual(node.sent, []);
	assert.equal(owner.requests.length, 1);
	assert.equal(node.statuses.at(-1).fill, 'red');
	await load();
	await node.input({ device: 'A' });
	await node.input({ device: 'B' });
	assert.deepEqual(owner.requests.slice(2).map(r => JSON.parse(r.body.sequenceJson).startNode.operationPayload), [
		{ deviceType: 'Echo', deviceSerialNumber: 'A', locale: 'en-GB' },
		{ deviceType: 'Dot', deviceSerialNumber: 'B', locale: 'en-GB' },
	]);
	assert.deepEqual(node.sent, [
		{ device: 'A', payload: { accepted: 'first' } }, { device: 'B', payload: { accepted: 'second' } },
	]);
	assert.equal(node.errors.length, 1);
	assert.equal(node.statuses.at(-1).fill, 'green');
});

test('after a failed volume lookup the next input reloads both devices and speaks only the new text', async t => {
	const owner = account({ volume: 15 }, new Error('media unavailable'), { volume: 40 }, { volume: 20 }, { accepted: true });
	const node = speakAtVolume(t, owner);
	await node.input({ topic: 'failed', payload: 'Old message' });
	checkMediaQueries(owner.requests);
	assert.deepEqual(node.sent, []);
	assert.deepEqual(node.errors, ['media unavailable']);
	assert.equal(node.statuses.at(-1).fill, 'red');

	await node.input({ topic: 'retry', payload: 'New message' });
	checkSpeech(owner.requests.slice(2), 'New message', [50, 30], [40, 20]);
	assert.deepEqual(node.sent, [{ topic: 'retry', payload: { accepted: true } }]);
	assert.deepEqual(node.errors, ['media unavailable']);
	assert.deepEqual(node.statuses.slice(-2).map(s => s.fill), ['grey', 'green']);
});

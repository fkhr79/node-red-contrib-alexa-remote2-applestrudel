const assert = require('node:assert/strict');
const { test } = require('node:test');
const { setImmediate } = require('node:timers/promises');
const { account, mockHttp, mount } = require('./helpers/flow');

function routine(t, owner, routineNode, options = {}) {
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
	return mount(t, 'routine', owner, { routineNode, ...options });
}

for (const reply of [{ statusCode: 404 }, { statusCode: 502, text: '<html>Bad Gateway</html>' }, { statusCode: 204 }]) {
	test(`Wait reports the preview result exactly once for HTTP ${reply.statusCode}`, async t => {
		const owner = account();
		const node = routine(t, owner, { type: 'wait', payload: { time: 1 } });
		mockHttp(t, owner, reply);
		const msg = { topic: 'wait' };
		await node.input(msg);
		assert.equal(owner.requests.length, 1);
		const { method, url, body } = owner.requests[0];
		assert.equal(method, 'POST');
		assert.equal(url, '/api/behaviors/preview');
		assert.equal(JSON.parse(body.sequenceJson).startNode.operationPayload.waitTimeInSeconds, 1);
		if (reply.statusCode === 204) {
			assert.deepEqual(node.sent, [{ topic: 'wait', payload: { success: true } }]);
			assert.deepEqual(node.errors, []);
			assert.equal(node.statuses.at(-1).fill, 'green');
		} else {
			assert.deepEqual(node.sent, []);
			assert.deepEqual(node.errors, ['Alexa Routine → Wait: no body']);
			assert.equal(node.errorInputs[0], msg);
			assert.equal(node.statuses.at(-1).fill, 'red');
		}
	});
}

for (const reply of [{ statusCode: 503 }, { statusCode: 429, text: '{"message":"Too many requests"}' }]) {
	test(`an existing Routine retries HTTP ${reply.statusCode} once before reporting success`, async t => {
		t.mock.timers.enable({ apis: ['setTimeout'] });
		const owner = account();
		const node = routine(t, owner, { type: 'wait', payload: { time: 1 } });
		mockHttp(t, owner, reply, { statusCode: 204 });
		await node.input({});
		assert.equal(owner.requests.length, 1);
		assert.deepEqual(node.sent, []);
		assert.deepEqual(node.errors, []);
		t.mock.timers.runAll();
		await setImmediate();
		assert.equal(owner.requests.length, 2);
		assert.deepEqual(owner.requests[1], owner.requests[0]);
		assert.deepEqual(node.sent, [{ payload: { success: true } }]);
		assert.deepEqual(node.errors, []);
	});
}

for (const [type, text, display] of [
	['announcement', 'Temperature < 18 °C or > 23 °C', 'Temperature < 18 °C or > 23 °C'],
	['announcement', 'Level<18, A<B', 'Level<18, A<B'],
	['announcement', 'A<B, C>D', 'A<B, C>D'],
	['announcement', 'A<B und <b>weiter</b>', 'A<B und weiter'],
	['announcement', 'Door <b>open</b>', 'Door open'],
	['announcement', 'Room <la<break/>bel>', 'Room < label>'],
	['ssml', '<speak>Door <emphasis>open</emphasis><break time="1s"/></speak>', 'Door open'],
	['ssml', '<speak><sub alias="A > B">result</sub></speak>', 'result'],
	['ssml', '<speak>Door <break time="1s"', 'Door '],
	['ssml', '<speak>Door <broken<break/>tail></speak>', 'Door '],
]) {
	test(`${type} builds display text separately from speech: ${text}`, async t => {
		const owner = account();
		const node = routine(t, owner, { type: 'speak', payload: { type, device: 'A', text } });
		mockHttp(t, owner, { statusCode: 204 });
		await node.input({});
		assert.deepEqual(node.errors, []);
		const [content] = JSON.parse(owner.requests[0].body.sequenceJson).startNode.operationPayload.content;
		assert.equal(content.display.body, display);
		assert.deepEqual(content.speak, { type: type === 'ssml' ? 'ssml' : 'text', value: text });
	});
}

const wait = { type: 'wait', payload: { time: 1 } };
const speech = { type: 'speakAtVolume', payload: { type: 'regular', device: 'A', volume: 20, text: 'Door open' } };
const music = { type: 'music', payload: { device: 'A', provider: 'RADIO', search: 'Morning' } };

for (const [step, path, statusCode, text] of [
	[wait, '/api/behaviors/preview', 503, '{"success":true}'],
	[wait, '/api/behaviors/preview', 429, 'Too many requests'],
	[wait, '/api/behaviors/preview', 400, '{"message":"private detail"}'],
	[wait, '/api/behaviors/preview', 403, '{"message":"Rate exceeded"}'],
	[wait, '/api/behaviors/preview', 200, '{"__type":"ThrottlingException"}'],
	[speech, '/api/media/state', 429, '{"message":"Rate exceeded"}'],
	[speech, '/api/media/state', 200, '{"message":"Too many requests"}'],
	[{ type: 'volume', payload: { mode: 'add', device: 'A', value: 5 } }, '/api/media/state', 503],
	[music, '/api/behaviors/operation/validate', 503],
	[music, '/api/behaviors/operation/validate', 200, '{"message":"Rate exceeded"}'],
]) {
	const failure = statusCode === 200 ? 'a rate limit in HTTP 200' : `HTTP ${statusCode}`;
	test(`${step.type} with retries disabled stops at ${failure} without a delayed request`, async t => {
		t.mock.timers.enable({ apis: ['setTimeout'] });
		const owner = account();
		const node = routine(t, owner, step, { disableRetries: true });
		const refresh = t.mock.method(owner.alexa, 'refreshAlexaCookies', async () => {});
		mockHttp(t, owner, { statusCode, text }, { statusCode: 204 });
		const msg = { topic: 'door', payload: 'open' };
		await node.input(msg);
		assert.equal(refresh.mock.callCount(), 0);
		assert.equal(node.errorInputs[0], msg);
		assert.equal(node.statuses.at(-1).fill, 'red');
		t.mock.timers.runAll();
		await setImmediate();
		assert.deepEqual(owner.requests.map(r => r.url.split('?')[0]), [path]);
		assert.equal(node.errors.length, 1);
		const suffix = statusCode === 200 ? '' : ` (HTTP ${statusCode})`;
		assert.ok(node.errors[0].endsWith(`: Request failed${suffix}`));
		assert.deepEqual(node.sent, []);
	});
}

test('with retries disabled, successful volume and music checks still produce a single preview', async t => {
	const owner = account();
	const sequence = { type: 'node', payload: { type: 'serial', children: [speech, music] } };
	const node = routine(t, owner, sequence, { disableRetries: true });
	mockHttp(t, owner,
		{ statusCode: 200, text: '{"volume":42,"title":"Too many requests"}' },
		{ statusCode: 200, text: '{"result":"VALID","operationPayload":"validated"}' },
		{ statusCode: 204 });
	await node.input({});
	const [media, validate, preview] = owner.requests;
	assert.equal(owner.requests.length, 3);
	assert.equal(media.method, 'GET');
	assert.match(media.url, /^\/api\/media\/state\?deviceSerialNumber=A&deviceType=Echo&screenWidth=1392&_=\d+$/);
	assert.equal(validate.url, '/api/behaviors/operation/validate');
	assert.equal(preview.url, '/api/behaviors/preview');
	const [announcement, play] = JSON.parse(preview.body.sequenceJson).startNode.nodesToExecute;
	assert.equal(announcement.nodesToExecute[1].operationPayload.textToSpeak, 'Door open');
	assert.equal(play.operationPayload, 'validated');
	assert.deepEqual(node.sent, [{ payload: { success: true } }]);
	assert.deepEqual(node.errors, []);
});

test('only the Routine allowing retries repeats its request on a shared account', async t => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const owner = account();
	const alert = routine(t, owner, wait, { disableRetries: true });
	const other = routine(t, owner, { type: 'wait', payload: { time: 2 } }, { disableRetries: false });
	const limited = { statusCode: 429, text: '{"message":"Too many requests"}' };
	mockHttp(t, owner, limited, limited, { statusCode: 204 });
	await Promise.all([alert.input({}), other.input({})]);
	assert.deepEqual(alert.errors, ['Alexa Routine → Wait: Request failed (HTTP 429)']);
	assert.equal(owner.requests.length, 2);
	assert.deepEqual(other.sent, []);
	t.mock.timers.runAll();
	await setImmediate();
	assert.deepEqual(owner.requests.map(r => JSON.parse(r.body.sequenceJson).startNode.operationPayload.waitTimeInSeconds), [1, 2, 2]);
	assert.deepEqual(alert.sent, []);
	assert.deepEqual(other.sent, [{ payload: { success: true } }]);
	assert.deepEqual(other.errors, []);
});

function expireAuthCheck(t, owner) {
	// mockHttp normally starts with a fresh check. Exercise v9's 30-minute boundary instead.
	owner.alexa.lastAuthCheck = Date.now() - 30 * 60 * 1000;
	owner.alexa.cookie = 'test';
	owner.alexa.csrf = 'test';
	t.mock.method(owner.alexa, 'init', (options, callback) => callback(new Error('unexpected sign-in')));
	return t.mock.method(owner.alexa, 'refreshAlexaCookies', async () => {});
}

for (const reply of [
	{ statusCode: 503 },
	{ statusCode: 429, text: 'Too many requests' },
	{ statusCode: 200, text: '{"message":"Rate exceeded"}' },
]) {
	test(`a failed sign-in check (HTTP ${reply.statusCode}) cannot delay or release an alert with retries disabled`, async t => {
		t.mock.timers.enable({ apis: ['setTimeout'] });
		const owner = account();
		const node = routine(t, owner, speech, { disableRetries: true });
		mockHttp(t, owner, reply, { statusCode: 200, text: '{}' }, { statusCode: 200, text: '{"volume":10}' }, { statusCode: 204 });
		const refresh = expireAuthCheck(t, owner);
		const previous = owner.alexa.lastAuthCheck;
		const msg = { topic: 'door' };
		await node.input(msg);
		t.mock.timers.runAll();
		await setImmediate();
		assert.deepEqual(owner.requests.map(r => r.url), ['/api/customer-status']);
		assert.equal(owner.alexa.lastAuthCheck, previous);
		assert.equal(refresh.mock.callCount(), 0);
		assert.equal(node.errorInputs[0], msg);
		assert.equal(node.statuses.at(-1).fill, 'red');
		assert.equal(node.errors.length, 1);
		assert.deepEqual(node.sent, []);
	});
}

test('a missing session must be renewed before the sign-in check can proceed', async t => {
	const owner = account();
	const node = routine(t, owner, wait, { disableRetries: true });
	mockHttp(t, owner, { statusCode: 200, text: '{}' }, { statusCode: 204 });
	const refresh = expireAuthCheck(t, owner);
	owner.alexa.csrf = null;
	refresh.mock.mockImplementation(async () => { throw new Error('Request failed'); });
	await node.input({});
	assert.equal(refresh.mock.callCount(), 1);
	assert.deepEqual(owner.requests, []);
	assert.deepEqual(node.sent, []);
	assert.deepEqual(node.errors, ['Alexa Routine → Wait: Request failed']);
});

test('a rate limit after renewal still blocks the pending Routine', async t => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const owner = account();
	const node = routine(t, owner, wait, { disableRetries: true });
	mockHttp(t, owner, { statusCode: 401 }, { statusCode: 429, text: 'Rate exceeded' }, { statusCode: 204 });
	const refresh = expireAuthCheck(t, owner);
	await node.input({});
	t.mock.timers.runAll();
	await setImmediate();
	assert.equal(refresh.mock.callCount(), 1);
	assert.deepEqual(owner.requests.map(r => r.url), ['/api/customer-status', '/api/customer-status']);
	assert.deepEqual(node.errors, ['Alexa Routine → Wait: Request failed (HTTP 429)']);
	assert.deepEqual(node.sent, []);
});

test('a default Routine can still retry its own sign-in check alongside an opted-out Routine', async t => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const owner = account();
	const alert = routine(t, owner, wait, { disableRetries: true });
	const other = routine(t, owner, { type: 'wait', payload: { time: 2 } });
	mockHttp(t, owner, { statusCode: 503 }, { statusCode: 503 }, { statusCode: 200, text: '{}' }, { statusCode: 204 });
	expireAuthCheck(t, owner);
	await Promise.all([alert.input({}), other.input({})]);
	assert.deepEqual(alert.errors, ['Alexa Routine → Wait: Request failed (HTTP 503)']);
	assert.deepEqual(other.errors, []);
	assert.deepEqual(other.sent, []);
	t.mock.timers.runAll();
	await setImmediate();
	assert.deepEqual(owner.requests.map(r => r.url), [
		'/api/customer-status', '/api/customer-status', '/api/customer-status', '/api/behaviors/preview'
	]);
	assert.equal(JSON.parse(owner.requests.at(-1).body.sequenceJson).startNode.operationPayload.waitTimeInSeconds, 2);
	assert.deepEqual(other.sent, [{ payload: { success: true } }]);
	assert.deepEqual(alert.sent, []);
});

test('a 401 during the sign-in check renews the session and checks it before sending once', async t => {
	const owner = account();
	const node = routine(t, owner, wait, { disableRetries: true });
	mockHttp(t, owner, { statusCode: 401 }, { statusCode: 200, text: '{}' }, { statusCode: 204 }, { statusCode: 204 });
	const refresh = expireAuthCheck(t, owner);
	await node.input({ topic: 'first' });
	await node.input({ topic: 'second' });
	assert.equal(refresh.mock.callCount(), 1);
	assert.deepEqual(owner.requests.map(r => r.url), [
		'/api/customer-status', '/api/customer-status', '/api/behaviors/preview', '/api/behaviors/preview'
	]);
	assert.deepEqual(node.sent.map(msg => msg.topic), ['first', 'second']);
	assert.deepEqual(node.errors, []);
});

test('disabling retries preserves sign-in renewal and still stops at the next 503', async t => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const owner = account();
	const node = routine(t, owner, wait, { disableRetries: true });
	const refresh = t.mock.method(owner.alexa, 'refreshAlexaCookies', async () => {});
	mockHttp(t, owner, { statusCode: 401 }, { statusCode: 503 }, { statusCode: 204 });
	await node.input({});
	assert.equal(refresh.mock.callCount(), 1);
	assert.deepEqual(node.errors, ['Alexa Routine → Wait: Request failed (HTTP 503)']);
	// The failed alert must not be sent again, even after a newer input succeeds.
	await node.input({ topic: 'new' });
	t.mock.timers.runAll();
	await setImmediate();
	assert.equal(owner.requests.length, 3);
	assert.deepEqual(node.sent, [{ topic: 'new', payload: { success: true } }]);
});

test('a socket error followed by close reaches Catch once without connection details', async t => {
	const owner = account();
	const node = routine(t, owner, { type: 'wait', payload: { time: 1 } });
	mockHttp(t, owner, Object.assign(new Error('private connection details'), { code: 'ECONNRESET' }));
	const msg = { payload: false, topic: 'wait' };
	await node.input(msg);
	assert.deepEqual(node.errors, ['Alexa Routine → Wait: ECONNRESET']);
	assert.equal(node.errorInputs[0], msg);
	assert.equal(node.statuses.at(-1).fill, 'red');
	assert.deepEqual(node.sent, []);
});

test('an exhausted rate-limit retry reports one error without the response text', async t => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const owner = account();
	const node = routine(t, owner, { type: 'wait', payload: { time: 1 } });
	const reply = { statusCode: 429, text: '{"message":"Too many requests: private detail"}' };
	mockHttp(t, owner, reply, reply);
	const msg = { topic: 'wait', payload: 0 };
	await node.input(msg);
	assert.deepEqual(node.errors, []);
	t.mock.timers.runAll();
	await setImmediate();
	assert.equal(owner.requests.length, 2);
	assert.deepEqual(node.errors, ['Alexa Routine → Wait: Request failed']);
	assert.equal(node.errorInputs[0], msg);
	assert.equal(node.statuses.at(-1).fill, 'red');
	assert.deepEqual(node.sent, []);
});

test('Custom keeps single device fields intact for Catch, including nested steps', async t => {
	const owner = account();
	const node = routine(t, owner, { type: 'custom', payload: { type: 'msg', value: 'payload' } });
	const children = [
		{ type: 'speak', payload: { devices: 'A', type: 'regular', text: 'Hello' } },
		{ type: 'speakAtVolume', payload: { device: 'B', type: 'regular', text: 'Hello', volume: 15 } },
		{ type: 'volume', payload: { devices: 'A', value: 10 } },
	];
	const msg = { topic: 'custom', payload: { type: 'node', payload: { type: 'serial', children } } };
	const original = structuredClone(msg);
	mockHttp(t, owner, { statusCode: 200, text: '{"volume":20}' }, { statusCode: 404 });
	await node.input(msg);
	assert.equal(owner.requests.at(-1).url, '/api/behaviors/preview');
	assert.deepEqual(node.errors, ['Alexa Routine → Custom: no body']);
	assert.equal(node.errorInputs[0], msg);
	assert.deepEqual(msg, original);
	assert.deepEqual(node.sent, []);
});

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

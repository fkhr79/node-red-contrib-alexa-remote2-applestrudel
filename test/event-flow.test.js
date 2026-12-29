const assert = require('node:assert/strict');
const { test } = require('node:test');
const { EventEmitter } = require('node:events');
const { readFileSync } = require('node:fs');
const { account, mount } = require('./helpers/flow');

// Only mock the two-second status timers in tests that subscribe to events.
function mockTimers(t) {
	t.mock.timers.enable({ apis: ['setTimeout'] });
}

function listen(t, owner, event = 'ws-volume-change') {
	return mount(t, 'event', owner, { event });
}

function resetAccount(owner) {
	owner.alexa.resetExt();
	owner.alexa = account().alexa;
	owner.setState('UNINITIALISED');
}

for (const stop of ['reset', 'close']) {
	for (const phase of ['startup', 'event']) {
		test(`${stop} cancels the pending listening status after ${phase}`, t => {
			mockTimers(t);
			const owner = account();
			const node = listen(t, owner);
			const old = owner.alexa;
			if (phase === 'event') {
				t.mock.timers.tick(2000);
				assert.equal(node.statuses.at(-1).text, 'listening');
				old.emit('ws-volume-change', { volume: 1 });
				assert.equal(node.statuses.at(-1).text, 'event fired!');
			}
			if (stop === 'reset') resetAccount(owner);
			else node.close();
			const count = node.statuses.length;
			old.emit('ws-volume-change', { volume: 2 });
			t.mock.timers.tick(2000);
			assert.equal(node.statuses.length, count);
			assert.equal(node.sent.length, phase === 'event' ? 1 : 0);
		});
	}
}

test('closing during READY dispatch cannot restart a subscription', t => {
	mockTimers(t);
	const owner = account();
	const node = listen(t, owner);
	owner.emitter.prependOnceListener('state', node.close);
	owner.setState('READY');
	owner.alexa.emit('ws-volume-change', { volume: 1 });
	t.mock.timers.tick(2000);
	assert.deepEqual(node.sent, []);
	assert.equal(node.statuses.some(s => s.text === 'listening'), false);
});

test('reset during dispatch drops the old event and restarts each subscriber once', t => {
	mockTimers(t);
	const owner = account();
	const nodes = [listen(t, owner), listen(t, owner)];
	const old = owner.alexa;
	// EventEmitter has already selected both listeners when the reset happens.
	old.prependOnceListener('ws-volume-change', () => {
		resetAccount(owner);
		owner.setState('READY');
	});
	old.emit('ws-volume-change', { volume: 1 });
	t.mock.timers.tick(1000);
	owner.alexa.emit('ws-volume-change', { volume: 2 });
	t.mock.timers.tick(1000);
	for (const node of nodes) {
		assert.deepEqual(node.sent, [{ payload: { volume: 2 } }]);
		assert.equal(node.statuses.at(-1).text, 'event fired!');
	}
	t.mock.timers.tick(1000);
	for (const node of nodes) {
		assert.equal(node.statuses.filter(s => s.text === 'listening').length, 1);
	}
});

test('missing accounts and accounts without push do not subscribe', t => {
	const missing = listen(t, null);
	assert.equal(missing.statuses.at(-1).fill, 'red');
	const owner = account();
	owner.usePushConnection = false;
	const disabled = listen(t, owner);
	assert.equal(disabled.statuses.at(-1).fill, 'red');
	owner.setState('READY');
	owner.alexa.emit('ws-volume-change', { volume: 15 });
	assert.deepEqual(disabled.sent, []);
});

test('setup events survive the browser prompt but never a close, error or a second READY', t => {
	mockTimers(t);
	const owner = account();
	owner.setState('INIT_PROXY');
	const node = listen(t, owner);
	const closed = listen(t, owner);
	owner.alexa.emit('ws-volume-change', { volume: 1 });
	owner.setState('WAIT_PROXY');
	owner.alexa.emit('ws-volume-change', { volume: 2 });
	closed.close();
	assert.deepEqual(node.sent, []);
	owner.setState('READY');
	owner.setState('READY');
	assert.deepEqual(node.sent.map(msg => msg.payload.volume), [1, 2]);
	assert.deepEqual(closed.sent, []);
	resetAccount(owner);
	owner.setState('INIT_COOKIE');
	owner.alexa.emit('ws-volume-change', { volume: 3 });
	owner.setState('ERROR');
	owner.setState('READY');
	owner.alexa.emit('ws-volume-change', { volume: 4 });
	assert.deepEqual(node.sent.map(msg => msg.payload.volume), [1, 2, 4]);
});

test('internal sign-in notifications are never buffered as push events', t => {
	mockTimers(t);
	const owner = account();
	owner.setState('INIT_PROXY');
	const node = listen(t, owner, 'cookie');
	owner.alexa.emit('cookie', 'not-a-push-event');
	owner.setState('READY');
	assert.deepEqual(node.sent, []);
});

test('setup traffic is bounded and overflow is reported once without message contents', t => {
	mockTimers(t);
	const owner = account();
	owner.setState('INIT_PASSWORD');
	const node = listen(t, owner, 'command');
	for (let i = 0; i < 66; i++) owner.alexa.emit('command', { i, data: 'private-test-data' });
	assert.equal(node.sent.length, 0);
	assert.equal(node.errors.length, 1);
	assert.doesNotMatch(JSON.stringify(node.errors), /private-test-data/);
	owner.setState('READY');
	assert.deepEqual(node.sent.map(msg => msg.payload.i), Array.from({ length: 64 }, (_, i) => i + 2));
});

test('an early Connect belongs to its stream, not to the next connection', t => {
	mockTimers(t);
	const owner = account();
	owner.setState('INIT_PROXY');
	const node = listen(t, owner, 'ws-connect');
	owner.alexa.alexahttp2Push = { stream: {} };
	owner.alexa.emit('ws-connect');
	owner.alexa.alexahttp2Push.stream = {};
	owner.setState('READY');
	assert.deepEqual(node.sent, []);
	owner.alexa.emit('ws-connect');
	assert.deepEqual(node.sent, [{ payload: undefined }]);
});

test('volume changes start at READY and continue exactly once through UPDATE', t => {
	mockTimers(t);
	const owner = account();
	owner.setState('UNINITIALISED');
	const node = listen(t, owner);
	owner.alexa.emit('ws-volume-change', { volume: 1 });
	assert.deepEqual(node.sent, []);
	owner.setState('READY');
	owner.alexa.emit('ws-volume-change', { volume: 2 });
	owner.setState('UPDATE');
	owner.alexa.emit('ws-volume-change', { volume: 3 });
	owner.setState('READY');
	owner.setState('READY');
	owner.alexa.emit('ws-volume-change', { volume: 0 });
	assert.deepEqual(node.sent, [2, 3, 0].map(volume => ({ payload: { volume } })));
});

test('closing one listener neither silences its sibling nor resubscribes on READY', t => {
	mockTimers(t);
	const owner = account();
	const first = listen(t, owner);
	const second = listen(t, owner);
	owner.alexa.emit('ws-volume-change', { volume: 1 });
	owner.alexa.prependOnceListener('ws-volume-change', first.close);
	owner.alexa.emit('ws-volume-change', { volume: 2 });
	owner.setState('READY');
	owner.alexa.emit('ws-volume-change', { volume: 3 });
	assert.deepEqual(first.sent, [{ payload: { volume: 1 } }]);
	assert.deepEqual(second.sent, [1, 2, 3].map(volume => ({ payload: { volume } })));
});

test('a dropped push stream reconnects automatically and delivers DND changes once', t => {
	t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
	const owner = account();
	const node = listen(t, owner, 'ws-dnd-state-change');
	const sessions = [];
	// Keep the real v9 retry, frame parser and event dispatcher. No login or socket.
	owner.alexa.updateApiBearerToken = callback => callback(null);
	t.mock.method(require('node:http2'), 'connect', (url, connected) => {
		const stream = Object.assign(new EventEmitter(), { destroy() {} });
		sessions.push({ connected, stream });
		return Object.assign(new EventEmitter(), { request: () => stream, ping: cb => cb(), destroy() {} });
	});
	t.after(() => owner.alexa.resetExt());
	const dopplerId = { deviceSerialNumber: 'A', deviceType: 'Echo' };
	function deliver({ connected, stream }, enabled) {
		connected();
		stream.emit('response', { ':status': 200 });
		const payload = JSON.stringify({ destinationUserId: 'user', dopplerId, enabled });
		const resourceMetadata = JSON.stringify({ command: 'PUSH_DND_STATE_CHANGE', payload });
		const frame = { directive: { payload: { renderingUpdates: [{ resourceMetadata }] } } };
		stream.emit('data', Buffer.from('------' + JSON.stringify(frame)));
	}

	owner.alexa.initPushConnection();
	deliver(sessions[0], true);
	sessions[0].stream.emit('close');
	assert.equal(sessions.length, 1);
	t.mock.timers.tick(1000);
	assert.equal(sessions.length, 2);
	deliver(sessions[1], false);
	assert.deepEqual(node.sent, [true, false].map(enabled => ({
		payload: { destinationUserId: 'user', ...dopplerId, enabled }
	})));
});

test('reset prevents a late push retry and only the replacement client delivers events', t => {
	mockTimers(t);
	const owner = account();
	const node = listen(t, owner);
	const old = owner.alexa;
	const attempts = [];
	old.updateApiBearerToken = callback => attempts.push(callback);
	old.initPushConnection();
	assert.equal(attempts.length, 1);
	old.emit('ws-volume-change', { volume: 1 });
	old.resetExt();
	// Let the pending request fail after reset, without opening a socket.
	attempts[0](new Error('offline'));
	t.mock.timers.runAll();
	assert.equal(attempts.length, 1, 'the old push client tried to reconnect');
	owner.alexa = account().alexa;
	owner.setState('UNINITIALISED');
	owner.setState('READY');
	old.emit('ws-volume-change', { volume: 2 });
	owner.alexa.emit('ws-volume-change', { volume: 3 });
	assert.deepEqual(node.sent, [1, 3].map(volume => ({ payload: { volume } })));
});

test('Alexa Event offers Do Not Disturb as a separate command', () => {
	const html = readFileSync(require.resolve('../nodes/alexa-remote-event.html'), 'utf8');
	assert.match(html, /<option value="ws-dnd-state-change"\s*>\s*Do Not Disturb\s*<\/option>/);
});

for (const [command, payload] of [
	['PUSH_DND_STATE_CHANGE', { destinationUserId: 'user', dopplerId: { deviceSerialNumber: 'A', deviceType: 'Echo' }, enabled: true }],
	['PUSH_DND_STATE_CHANGE', { destinationUserId: 'user', dopplerId: { deviceSerialNumber: 'A', deviceType: 'Echo' }, enabled: false }],
	['PUSH_TEST_UNKNOWN', { other: 42 }],
]) {
	test(`Do Not Disturb, Unknown Command and raw flows route ${command} once (${payload.enabled ?? 'control'})`, t => {
		mockTimers(t);
		const owner = account();
		const dnd = listen(t, owner, 'ws-dnd-state-change');
		const unknown = listen(t, owner, 'ws-unknown-command');
		const raw = listen(t, owner, 'command');
		// Run the actual library dispatcher, not a synthetic ws-unknown-command.
		// Stop before the HTTP/2 connection by never starting token acquisition.
		owner.alexa.updateApiBearerToken = () => {};
		t.after(() => owner.alexa.resetExt());
		owner.alexa.initPushConnection();
		owner.alexa.alexahttp2Push.emit('command', command, structuredClone(payload));
		assert.deepEqual(dnd.sent, command === 'PUSH_DND_STATE_CHANGE'
			? [{ payload: { destinationUserId: 'user', ...payload.dopplerId, enabled: payload.enabled } }]
			: []);
		assert.deepEqual(unknown.sent, [{ payload: command }]);
		assert.deepEqual(raw.sent, [{ payload: { command, payload } }]);
	});
}

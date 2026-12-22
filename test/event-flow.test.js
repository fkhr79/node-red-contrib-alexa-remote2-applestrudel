const assert = require('node:assert/strict');
const { test } = require('node:test');
const { account, mount } = require('./helpers/flow');

// Only mock the two-second status timers in tests that subscribe to events.
function mockTimers(t) {
	t.mock.timers.enable({ apis: ['setTimeout'] });
}

function listen(t, owner, event = 'ws-volume-change') {
	return mount(t, 'event', owner, { event });
}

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
	first.close();
	owner.alexa.emit('ws-volume-change', { volume: 2 });
	owner.setState('READY');
	owner.alexa.emit('ws-volume-change', { volume: 3 });
	assert.deepEqual(first.sent, [{ payload: { volume: 1 } }]);
	assert.deepEqual(second.sent, [1, 2, 3].map(volume => ({ payload: { volume } })));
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

for (const [command, payload] of [
	['PUSH_DND_STATE_CHANGE', { dopplerId: { deviceSerialNumber: 'A', deviceType: 'Echo' }, enabled: true }],
	['PUSH_DND_STATE_CHANGE', { dopplerId: { deviceSerialNumber: 'A', deviceType: 'Echo' }, enabled: false }],
	['PUSH_TEST_UNKNOWN', { other: 42 }],
]) {
	test(`existing Unknown Command and raw flows receive ${command} once (${payload.enabled ?? 'control'})`, t => {
		mockTimers(t);
		const owner = account();
		const unknown = listen(t, owner, 'ws-unknown-command');
		const raw = listen(t, owner, 'command');
		// Run the actual library dispatcher, not a synthetic ws-unknown-command.
		// Stop before the HTTP/2 connection by never starting token acquisition.
		owner.alexa.updateApiBearerToken = () => {};
		t.after(() => owner.alexa.resetExt());
		owner.alexa.initPushConnection();
		owner.alexa.alexahttp2Push.emit('command', command, structuredClone(payload));
		assert.deepEqual(unknown.sent, [{ payload: command }]);
		assert.deepEqual(raw.sent, [{ payload: { command, payload } }]);
	});
}

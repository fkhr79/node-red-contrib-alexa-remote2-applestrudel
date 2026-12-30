const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const http2 = require('node:http2');
const { test } = require('node:test');
const { setImmediate } = require('node:timers/promises');
const { account, mount } = require('./helpers/flow');

// Keep the installed library's framing, parser and command dispatcher. No sockets or sign-in.
async function open(t, owner, ping = callback => { callback(null); return true; }, session = new EventEmitter()) {
	const client = owner.alexa;
	const stream = new EventEmitter();
	stream.destroy = () => { stream.destroyed = true; };
	session.request = () => stream;
	if (ping) session.ping = ping;
	session.destroy = () => {};
	t.mock.method(http2, 'connect', (url, connected) => {
		queueMicrotask(connected);
		return session;
	});
	client._options.pushDispatchHost = 'example.invalid';
	client.updateApiBearerToken = callback => callback(null);
	t.after(() => client.resetExt());
	client.initPushConnection();
	await setImmediate();
	const data = text => stream.emit('data', Buffer.from(text));
	return { push: client.alexahttp2Push, stream, session, data };
}

async function connect(t, owner) {
	const { push, stream, session, data } = await open(t, owner);
	stream.emit('response', { ':status': 200 });
	data('------boundary\r\n');
	assert.equal(push.isConnected(), true);
	return { push, stream, session, data };
}

function diagnostic(t, owner) {
	const node = mount(t, 'init', owner, { option: 'pushDiagnostics' });
	return Object.assign(node, {
		async read(payload) {
			const before = node.sent.length;
			await node.input({ payload, topic: 'private-input', extra: 'private-input' });
			assert.deepEqual(node.errors, []);
			assert.equal(node.sent.length, before + 1);
			const message = node.sent.at(-1);
			assert.deepEqual(Object.keys(message), ['payload']);
			return message.payload;
		},
	});
}

const volume = { resourceMetadata: JSON.stringify({
	command: 'PUSH_VOLUME_CHANGE',
	payload: JSON.stringify({ dopplerId: { deviceSerialNumber: 'private-device' }, volumeSetting: 42 }),
}) };
const envelope = (...renderingUpdates) => JSON.stringify({ directive: { payload: { renderingUpdates } } });

test('push diagnostics separate transport, complete messages, commands, events and sends', async t => {
	const owner = account();
	const { data, session } = await connect(t, owner);
	const raw = mount(t, 'event', owner, { event: 'command' });
	const activity = mount(t, 'event', owner, { event: 'ws-device-activity' });
	const diag = diagnostic(t, owner);
	assert.deepEqual(await diag.read(), { status: 'idle' });
	const start = await diag.read('start');
	assert.equal(start.status, 'running');
	assert.equal(start.connected, true);
	session.emit('ping', Buffer.alloc(8));
	assert.equal((await diag.read()).dataChunks, 0);
	const frame = envelope(volume, volume);
	data(frame.slice(0, 20));
	const partial = await diag.read(123);
	assert.equal(partial.dataChunks, 1);
	assert.equal(partial.messages, 0);
	data(frame.slice(20) + '{}{bad}' + envelope({ resourceMetadata: 'bad' }));
	owner.alexa.emit('ws-device-activity', { text: 'private-speech' });
	const result = await diag.read('stop');
	assert.ok(result.elapsedMs >= 0);
	assert.deepEqual(result, {
		status: 'stopped', connected: true, stateSync: 'unseen', elapsedMs: result.elapsedMs, autoQueryActivities: false,
		stateSyncSetEndpoint: 'unseen',
		httpPing: { attempts: 0, successes: 0, result: 'unseen' },
		previousAttempts: [], pushHost: null, dataBytes: Buffer.byteLength(frame + '{}{bad}' + envelope({ resourceMetadata: 'bad' })),
		fromSetup: false, connectionAttempt: null, streamSeen: true, httpStatus: null, firstDataMs: null,
		registrationAttempts: 0, registrationRedirects: 0, registrationResult: 'unseen',
		registrationHttpStatus: null, registrationFinalStatus: null,
		initialPing: 'unseen', pingCalls: 0, pingsSent: 0, pingAcks: 0, pingErrors: 0,
		dataChunks: 2, parserCalls: 4, messages: 3, invalidMessages: 1,
		withoutCommand: 2, unexpectedResponses: 2, commands: 2,
		rawEvents: 2, volumeEvents: 2, activityEvents: 1, pushErrors: 0,
		rawSends: 2, volumeSends: 0, activitySends: 1,
	});
	assert.equal(start.dataChunks, 0, 'old snapshots must not change');
	assert.equal(raw.sent.length, 2);
	assert.deepEqual(activity.sent, [{ payload: { text: 'private-speech' } }]);
	assert.deepEqual(owner.requests, []);
	assert.doesNotMatch(JSON.stringify([diag.sent, diag.statuses]), /private-|PUSH_VOLUME_CHANGE|resourceMetadata/);
});

test('a multipart boundary can end broken JSON even after a nested closing brace', async t => {
	const owner = account();
	const { data } = await connect(t, owner);
	const diag = diagnostic(t, owner);
	await diag.read('start');
	data('{"private-broken":{}\r\n--boundary\r\n' + envelope({}, volume));
	const result = await diag.read('stop');
	assert.equal(result.parserCalls, 2);
	assert.equal(result.invalidMessages, 1);
	assert.equal(result.messages, 1);
	assert.equal(result.withoutCommand, 0);
	assert.equal(result.unexpectedResponses, 1, 'missing metadata does not emit a warning event');
	assert.equal(result.commands, 1);
	assert.doesNotMatch(JSON.stringify(diag.sent), /private-/);
});

test('unavailable measurements never look like an observed window with zero events', async t => {
	const owner = account();
	const diag = diagnostic(t, owner);
	owner.usePushConnection = false;
	assert.deepEqual(await diag.read('start'), { status: 'events-disabled' });
	owner.usePushConnection = true;
	owner.setState('WAIT_PROXY');
	assert.deepEqual(await diag.read('start'), { status: 'not-ready' });
	owner.setState('READY');
	assert.deepEqual(await diag.read('start'), { status: 'no-stream' });
	const { push, stream } = await connect(t, owner);
	const original = push.handleMessage;
	const listeners = stream.listeners('data');
	push.handleMessage = original.bind(push);
	assert.deepEqual(await diag.read('start'), { status: 'unsupported' });
	assert.deepEqual(stream.listeners('data'), listeners);
	assert.deepEqual(owner.requests, []);
});

test('windows are exclusive, restart cleanly and count each real Event node send', async t => {
	const owner = account();
	const { push, stream, data } = await connect(t, owner);
	const original = push.handleMessage;
	const first = diagnostic(t, owner);
	const other = diagnostic(t, owner);
	const volumes = [1, 2].map(() => mount(t, 'event', owner, { event: 'ws-volume-change' }));
	const inputs = [stream, push, owner.alexa, owner.emitter];
	const listeners = () => inputs.map(emitter => emitter.eventNames().sort().map(key => [key, emitter.listeners(key)]));
	const before = listeners();
	await first.read('start');
	assert.deepEqual(await other.read('start'), { status: 'busy' });
	await other.read('stop');
	data(envelope(volume));
	assert.equal((await first.read()).volumeSends, 2);
	assert.equal((await first.read('start')).commands, 0);
	data(envelope(volume));
	const result = await first.read('stop');
	assert.equal(result.volumeEvents, 1);
	assert.equal(result.volumeSends, 2);
	assert.equal(result.rawSends, 0);
	assert.equal(push.handleMessage, original);
	assert.equal(Object.hasOwn(push, 'handleMessage'), false);
	assert.deepEqual(listeners(), before);
	data(envelope(volume));
	assert.deepEqual(await first.read(), result);
	assert.deepEqual(volumes.map(node => node.sent.length), [3, 3]);
	await other.read('start');
	other.close();
	assert.equal(push.handleMessage, original);
	assert.deepEqual(listeners(), before);
});

test('only the selected account is measured and its parser is untouched until start', async t => {
	const owner = account();
	const { data, push } = await connect(t, owner);
	const original = push.handleMessage;
	const other = account();
	const otherNode = mount(t, 'event', other, { event: 'ws-device-activity' });
	const diag = diagnostic(t, owner);
	data(envelope(volume));
	assert.deepEqual(await diag.read('stop'), { status: 'idle' });
	assert.equal(push.handleMessage, original);
	owner.autoQueryActivityOnTrigger = true;
	await diag.read('start');
	other.alexa.emit('ws-device-activity', {});
	const result = await diag.read('stop');
	assert.equal(result.autoQueryActivities, true);
	assert.equal(result.messages, 0);
	assert.equal(result.activityEvents, 0);
	assert.equal(result.activitySends, 0);
	assert.equal(otherNode.sent.length, 1);
});

test('a cache update rebinds Event nodes without interrupting the measurement', async t => {
	const owner = account();
	const { data } = await connect(t, owner);
	const diag = diagnostic(t, owner);
	mount(t, 'event', owner, { event: 'ws-volume-change' });
	await diag.read('start');
	owner.setState('UPDATE');
	data(envelope(volume));
	owner.setState('READY');
	data(envelope(volume));
	const result = await diag.read('stop');
	assert.equal(result.volumeEvents, 2);
	assert.equal(result.volumeSends, 2);
});

test('a failed cache update ends the window without claiming a reset or disconnect', async t => {
	const owner = account();
	const { push } = await connect(t, owner);
	const diag = diagnostic(t, owner);
	const original = push.handleMessage;
	await diag.read('start');
	owner.setState('UPDATE');
	owner.setState('ERROR');
	const result = await diag.read();
	assert.equal(result.status, 'account-error');
	assert.equal(result.connected, true);
	assert.equal(push.handleMessage, original);
});

test('a stream failure freezes the counts without exposing the error', async t => {
	const owner = account();
	const { stream, push, data } = await connect(t, owner);
	const diag = diagnostic(t, owner);
	const original = push.handleMessage;
	await diag.read('start');
	data('{}');
	stream.emit('error', new Error('private-error'));
	const result = await diag.read();
	assert.equal(result.status, 'disconnected');
	assert.equal(result.connected, false);
	assert.equal(result.pushErrors, 1);
	assert.equal(result.messages, 1);
	assert.equal(push.handleMessage, original);
	owner.alexa.emit('ws-device-activity', {});
	assert.deepEqual(await diag.read('stop'), result);
	assert.doesNotMatch(JSON.stringify([diag.sent, diag.statuses]), /private-error/);
});

test('stream end is not a connected measurement even before HTTP/2 close', async t => {
	const owner = account();
	const { stream } = await connect(t, owner);
	const diag = diagnostic(t, owner);
	await diag.read('start');
	stream.emit('end');
	const result = await diag.read();
	assert.equal(result.status, 'disconnected');
	assert.equal(result.connected, false);
});

test('reset does not transfer a measurement to the replacement account client', async t => {
	const owner = account();
	const { push } = await connect(t, owner);
	const diag = diagnostic(t, owner);
	const original = push.handleMessage;
	await diag.read('start');
	owner.alexa.resetExt();
	owner.alexa = account().alexa;
	owner.setState('UNINITIALISED');
	owner.setState('READY');
	owner.alexa.emit('command', {});
	const result = await diag.read();
	assert.equal(result.status, 'reset');
	assert.equal(result.rawEvents, 0);
	assert.equal(push.handleMessage, original);
	assert.deepEqual(await diag.read('start'), { status: 'no-stream' });
});

test('the ten-minute limit removes the observer even if stop is forgotten', async t => {
	const owner = account();
	const { push } = await connect(t, owner);
	const original = push.handleMessage;
	const diag = diagnostic(t, owner);
	t.mock.timers.enable({ apis: ['setTimeout'] });
	await diag.read('start');
	t.mock.timers.tick(10 * 60 * 1000);
	assert.equal((await diag.read()).status, 'expired');
	assert.equal(push.handleMessage, original);
});

// A manual Initialise replaces the idle client before announcing the sign-in method.
async function arm(t, owner) {
	owner.setState('UNINITIALISED');
	const diag = diagnostic(t, owner);
	assert.equal((await diag.read('start')).status, 'armed');
	assert.deepEqual(owner.requests, []);
	owner.alexa = account().alexa;
	owner.setState('UNINITIALISED');
	owner.setState('INIT_PROXY');
	owner.setState('WAIT_PROXY');
	assert.equal((await diag.read()).status, 'connecting');
	return diag;
}

test('manual start captures setup, the first block and separate initial and periodic acknowledgements', async t => {
	const owner = account();
	const diag = await arm(t, owner);
	const callbacks = [];
	const ping = callback => { callbacks.push(callback); return true; };
	const { stream, session, data, push } = await open(t, owner, ping);
	t.mock.timers.enable({ apis: ['setInterval'] });
	stream.emit('response', { ':status': 200, other: 'private-header' });
	const waiting = await diag.read();
	assert.equal(waiting.status, 'running');
	assert.equal(waiting.fromSetup, true);
	assert.equal(waiting.streamSeen, true);
	assert.equal(waiting.httpStatus, 200);
	assert.equal(waiting.firstDataMs, null);
	assert.equal(callbacks.length, 0);
	data('------boundary\r\n');
	const first = await diag.read();
	assert.equal(first.dataChunks, 1);
	assert.ok(Number.isInteger(first.firstDataMs) && first.firstDataMs <= first.elapsedMs);
	assert.equal(first.messages, 0);
	assert.equal(first.initialPing, 'pending');
	assert.equal(first.pingsSent, 1);
	assert.equal(first.pingAcks, 0);
	assert.equal(first.connected, false);
	callbacks.shift()(null, 7, Buffer.from('private-'));
	assert.equal(push.isConnected(), true);
	owner.setState('READY');
	session.emit('ping', Buffer.alloc(8));
	t.mock.timers.tick(180000);
	const next = await diag.read();
	assert.equal(next.initialPing, 'ack');
	assert.equal(next.pingCalls, 2);
	assert.equal(next.pingsSent, 2);
	assert.equal(next.pingAcks, 1);
	callbacks.shift()(null);
	data(envelope(volume));
	const end = await diag.read('stop');
	assert.equal(end.pingAcks, 2);
	assert.equal(end.pingErrors, 0);
	assert.equal(end.firstDataMs, first.firstDataMs);
	assert.equal(end.dataChunks, 2);
	assert.equal(end.commands, 1);
	assert.equal(session.ping, ping);
	assert.doesNotMatch(JSON.stringify([diag.sent, diag.statuses]), /private-|boundary|resourceMetadata/);
});

test('response rejection and failure before stream creation are not empty successful streams', async t => {
	const owner = account();
	const diag = await arm(t, owner);
	owner.setState('READY'); // account readiness need not mean a stream exists
	const { stream } = await open(t, owner);
	stream.emit('response', { ':status': 403 });
	const failed = await diag.read();
	assert.equal(failed.status, 'disconnected');
	assert.equal(failed.httpStatus, 403);
	assert.equal(failed.firstDataMs, null);
	assert.equal(failed.pingCalls, 0);
	const other = account();
	const next = await arm(t, other);
	other.alexa.updateApiBearerToken = callback => callback(new Error('private-error'));
	t.after(() => other.alexa.resetExt());
	other.alexa.initPushConnection();
	const early = await next.read();
	assert.equal(early.status, 'disconnected');
	assert.equal(early.streamSeen, false);
	assert.equal(early.httpStatus, null);
	assert.doesNotMatch(JSON.stringify(next.sent), /private-/);
});

test('a rejected ping, callback error and thrown ping preserve the original behavior without extra requests', async t => {
	const owner = account();
	const diag = await arm(t, owner);
	let calls = 0;
	const failure = new Error('private-error');
	const { session, data, stream } = await open(t, owner, callback => {
		if (++calls === 3) throw failure;
		queueMicrotask(() => callback(failure));
		return calls === 1;
	});
	stream.emit('response', { ':status': 200 });
	data('------boundary\r\n' + envelope(volume));
	// Input takes its snapshot immediately, before the queued callback.
	assert.equal((await diag.read()).initialPing, 'pending');
	assert.equal((await diag.read()).initialPing, 'error');
	let received;
	assert.equal(session.ping(error => { received = error; }), false);
	assert.throws(() => session.ping(() => {}), failure);
	const end = await diag.read('stop');
	assert.equal(received, failure);
	assert.equal(end.pingCalls, 3);
	assert.equal(end.pingsSent, 1);
	assert.equal(end.pingErrors, 3);
	assert.equal(end.pingAcks, 0);
	assert.equal(end.messages, 1, 'a command can share the first block');
	assert.doesNotMatch(JSON.stringify(diag.sent), /private-/);
});

test('late ping replies reach the library but neither the stopped nor the next window', async t => {
	const owner = account();
	const diag = await arm(t, owner);
	let reply;
	const { data, stream, push } = await open(t, owner, callback => { reply = callback; return true; });
	owner.setState('READY');
	stream.emit('response', { ':status': 200 });
	data('------boundary\r\n');
	const first = await diag.read('stop');
	assert.equal(first.initialPing, 'pending');
	await diag.read('start');
	reply(null);
	assert.equal(push.isConnected(), true);
	const last = await diag.read('stop');
	assert.equal(first.pingAcks, 0);
	assert.equal(last.initialPing, 'unseen');
	assert.equal(last.pingAcks, 0);
	assert.equal(last.httpStatus, null);
});

test('arming is exclusive and is released on expiry, failed login or close before stream creation', async t => {
	const owner = account();
	owner.setState('UNINITIALISED');
	const first = diagnostic(t, owner);
	const second = diagnostic(t, owner);
	t.mock.timers.enable({ apis: ['setTimeout'] });
	await first.read('start');
	assert.deepEqual(await second.read('start'), { status: 'busy' });
	t.mock.timers.tick(10 * 60 * 1000);
	assert.equal((await first.read()).status, 'expired');
	assert.equal((await second.read('start')).status, 'armed');
	const original = Object.getOwnPropertyDescriptor(owner.alexa, 'alexahttp2Push');
	owner.setState('INIT_COOKIE');
	owner.setState('ERROR');
	assert.equal((await second.read()).status, 'account-error');
	assert.deepEqual(Object.getOwnPropertyDescriptor(owner.alexa, 'alexahttp2Push'), original);
	owner.setState('UNINITIALISED');
	await first.read('start');
	owner.setState('INIT_PASSWORD');
	owner.alexa.updateApiBearerToken = () => {};
	owner.alexa.initPushConnection();
	const push = owner.alexa.alexahttp2Push;
	first.close();
	assert.equal(Object.hasOwn(push, 'handleMessage'), false);
	assert.deepEqual(Object.getOwnPropertyDescriptor(push, 'stream'), {
		value: null, configurable: true, writable: true, enumerable: true,
	});
	owner.alexa.resetExt();
});

test('joining a ready session counts only later pings and restores its inherited method on timeout', async t => {
	const owner = account();
	let calls = 0;
	class Session extends EventEmitter {
		ping(callback) {
			if (++calls === 1) callback(null);
			return true;
		}
	}
	t.mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
	const { stream, session, data } = await open(t, owner, null, new Session());
	stream.emit('response', { ':status': 200 });
	data('------boundary\r\n');
	const diag = diagnostic(t, owner);
	await diag.read('start');
	t.mock.timers.tick(180000);
	const waiting = await diag.read();
	assert.equal(waiting.connected, true);
	assert.equal(waiting.pingsSent, 1);
	assert.equal(waiting.initialPing, 'unseen');
	assert.equal(waiting.pingAcks, 0);
	t.mock.timers.tick(30000);
	const end = await diag.read();
	assert.equal(end.status, 'disconnected');
	assert.equal(end.pingAcks, 0);
	assert.equal(Object.hasOwn(session, 'ping'), false);
});

test('a synchronous HTTP/2 setup error ends the window even without a disconnect', async t => {
	const owner = account();
	const diag = await arm(t, owner);
	const client = owner.alexa;
	t.after(() => client.resetExt());
	const failure = new Error('private-setup-error');
	t.mock.method(http2, 'connect', () => { throw failure; });
	client.updateApiBearerToken = callback => callback(null);
	const errors = [];
	client.on('ws-error', error => errors.push(error));
	client.initPushConnection();
	assert.deepEqual(errors, [failure]);
	const end = await diag.read();
	assert.equal(end.status, 'setup-error');
	assert.equal(end.pushErrors, 1);
	assert.equal(end.streamSeen, false);
	assert.equal(end.connected, false);
	assert.equal(Object.hasOwn(client.alexahttp2Push, 'handleMessage'), false);
	assert.equal(client.listenerCount('ws-error'), 1);
	assert.equal(owner.emitter.listenerCount('state'), 0);
	owner.setState('READY');
	assert.deepEqual(await diagnostic(t, owner).read('start'), { status: 'no-stream' });
	assert.deepEqual(await diag.read(), end);
	assert.doesNotMatch(JSON.stringify([diag.sent, diag.statuses]), /private-/);
});

for (const stage of ['session', 'request']) {
	test(`a current ${stage} error before the stream is a setup error even with a session object`, async t => {
		const owner = account();
		const diag = await arm(t, owner);
		const client = owner.alexa;
		t.after(() => client.resetExt());
		const failure = new Error('private-failure');
		const session = Object.assign(new EventEmitter(), { destroy() {}, request() { throw failure; } });
		t.mock.method(http2, 'connect', (url, connected) => {
			if (stage === 'request') queueMicrotask(connected);
			return session;
		});
		client.updateApiBearerToken = callback => callback(null);
		const errors = [];
		client.on('ws-error', error => errors.push(error));
		client.initPushConnection();
		if (stage === 'session') session.emit('error', failure);
		await setImmediate();
		assert.deepEqual(errors, [failure]);
		const end = await diag.read();
		assert.equal(end.status, 'setup-error');
		assert.equal(end.pushErrors, 1);
		assert.equal(end.streamSeen, false);
		assert.equal(owner.emitter.listenerCount('state'), 0);
		assert.doesNotMatch(JSON.stringify(diag.sent), /private-/);
	});
}

for (const duringRead of [false, true]) {
	test(`reset during a pending file read ends a window started ${duringRead ? 'during' : 'before'} the read`, async t => {
		const owner = account();
		owner.setState('UNINITIALISED');
		const diag = diagnostic(t, owner);
		if (!duringRead) assert.equal((await diag.read('start')).status, 'armed');
		// Initialise replaces the client, then awaits the file before emitting INIT_*.
		owner.alexa = account().alexa;
		owner.setState('UNINITIALISED');
		owner.initing = true;
		if (duringRead) await diag.read('start');
		assert.equal((await diag.read()).status, 'armed');
		owner.alexa = account().alexa;
		owner.initing = false;
		owner.setState('UNINITIALISED');
		const end = await diag.read();
		assert.equal(end.status, 'reset');
		assert.equal(end.streamSeen, false);
		assert.equal(owner.emitter.listenerCount('state'), 0);
		assert.equal((await diagnostic(t, owner).read('start')).status, 'armed');
		owner.alexa = account().alexa;
		owner.setState('UNINITIALISED');
		owner.setState('INIT_PROXY');
		assert.deepEqual(await diag.read(), end);
	});
}

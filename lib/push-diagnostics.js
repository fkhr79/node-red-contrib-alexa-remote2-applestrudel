'use strict';

const { randomUUID } = require('node:crypto');
const { AsyncLocalStorage } = require('node:async_hooks');
const { stateSync } = require('./push-state');
const { httpPing } = require('./push-http-ping');

// Only the selected account's Event nodes contribute to this measurement.
const windows = new WeakMap();
const measuring = new WeakSet();
const attemptIds = new WeakMap();

// The bundled libraries only need a window identity, never the counters.
function traceWindow(client, push) {
	if (push && client.alexahttp2Push !== push) return;
	return windows.get(client)?.id;
}

// Retries reuse the push emitter. Late callbacks from a previous connection
// can still fire on it, so identify starts only, never outcomes.
function createAttemptLog(account) {
	const run = randomUUID();
	let sequence = 0;
	return function logAttempt(client) {
		const push = client.alexahttp2Push;
		if (client !== account.alexa || !push) return;
		const kind = attemptIds.has(push) ? 'retry' : sequence ? 'replacement' : 'initial';
		const id = `${run}/${++sequence}`;
		attemptIds.set(push, id);
		account.logCb(`Push attempt ${id}: ${kind}`);
		account.emitter.emit('push-attempt', id);
	};
}

// Bind the capability request and its redirects to the measurement active at dispatch.
// This excludes unrelated cookie requests, including concurrent renewals.
const deferred = new AsyncLocalStorage();
function sendRegistration(client, send) {
	const counts = windows.get(client)?.counts;
	try {
		deferred.run(counts, send);
	} catch {
		// A synchronous request error must not escape the stream's response handler.
		if (counts?.registrationResult === 'pending') counts.registrationResult = 'error';
		client.logWarn?.(new Error('Push registration failed.'));
	}
}

function recordRegistration(client, line) {
	const counts = windows.get(client)?.counts;
	if (!counts?.fromSetup || (client.alexahttp2Push && deferred.getStore() !== counts)) return;
	if (line === 'Alexa-Cookie: Register capabilities') {
		counts.registrationAttempts++;
		counts.registrationRedirects = 0;
		counts.registrationHttpStatus = counts.registrationFinalStatus = null;
		counts.registrationResult = 'pending';
		return;
	}
	if (counts.registrationResult !== 'pending') return;
	// Mark a pending request as failed if the library reports failure before a final status.
	if (line === 'Alexa-Cookie: Could not set capabilities, Push connection might not work!') {
		counts.registrationResult = 'error';
		return;
	}
	// Match only the status prefix, never the redirect URL.
	const response = /^Alexa-Cookie: Response \(([1-5]\d{2})\)$/.exec(line.slice(0, 'Alexa-Cookie: Response (000)'.length));
	if (!response) return;
	const code = Number(response[1]);
	counts.registrationHttpStatus ??= code;
	if (code >= 300 && code < 400) {
		counts.registrationRedirects++;
		return;
	}
	counts.registrationFinalStatus = code;
	// A redirected success may be a PUT or a GET; the account log records each method.
	if (code !== 200 && code !== 204) counts.registrationResult = 'rejected';
	else counts.registrationResult = counts.registrationRedirects ? 'redirected' : 'http-ok';
}

function recordSend(client, event) {
	const counts = windows.get(client)?.counts;
	if (!counts) return;
	if (event === 'command') counts.rawSends++;
	if (event === 'ws-volume-change') counts.volumeSends++;
	if (event === 'ws-device-activity') counts.activitySends++;
}

// Observe the stream as soon as it is assigned, before the first ping can
// trigger a connect event. Restore the original field before notifying listeners.
const observers = new WeakMap();
function onCreation(object, key, observe, cleanup) {
	const field = Object.getOwnPropertyDescriptor(object, key);
	// Share an observation without replacing another window's setter.
	let watch = observers.get(field?.set);
	if (!watch) {
		if (!field?.configurable || !field.writable || field.value != null) return false;
		function set(value) {
			Object.defineProperty(object, key, { ...field, value });
			if (value != null) {
				for (const listener of watch.listeners) listener(value);
			}
			watch.listeners.clear();
		}
		if (!Reflect.defineProperty(object, key, { get: () => field.value, set })) return false;
		watch = { field, set, listeners: new Set() };
		observers.set(set, watch);
	}
	watch.listeners.add(observe);
	cleanup?.push(() => {
		watch.listeners.delete(observe);
		if (!watch.listeners.size && Object.getOwnPropertyDescriptor(object, key)?.set === watch.set) {
			Object.defineProperty(object, key, watch.field);
		}
	});
	return true;
}

// Count only client ping calls and their outcomes. Peer pings are not acknowledgments.
// Forward the original callback even when its reply arrives after the measurement.
function watchPings(session, counts, cleanup) {
	const original = session?.ping;
	if (typeof original !== 'function') return false;
	const own = Object.getOwnPropertyDescriptor(session, 'ping');
	if (own && (!own.configurable || !own.writable)) return false;
	function ping(...args) {
		const callback = args.at(-1);
		if (typeof callback !== 'function') return original.apply(this, args);
		counts.pingCalls++;
		const initial = counts.fromSetup && counts.pingCalls === 1;
		if (initial) counts.initialPing = 'pending';
		let settled = false;
		function settle(failed) {
			// A refused submission can also report an asynchronous error.
			if (settled) return;
			settled = true;
			if (initial) counts.initialPing = failed ? 'error' : 'ack';
			if (failed) counts.pingErrors++;
			else counts.pingAcks++;
		}
		args[args.length - 1] = function (error) {
			settle(error !== null);
			return callback.apply(this, arguments);
		};
		try {
			const sent = original.apply(this, args);
			if (sent === true) counts.pingsSent++;
			if (sent === false) settle(true);
			return sent;
		} catch (error) {
			settle(true);
			throw error;
		}
	}
	if (!Reflect.defineProperty(session, 'ping', { configurable: true, writable: true, value: ping })) return false;
	cleanup.push(() => {
		if (session.ping !== ping) return;
		if (own) Object.defineProperty(session, 'ping', own);
		else delete session.ping;
	});
	return true;
}

function watchParser(push, counts, cleanup) {
	// Count complete messages even when they emit no command. Observe this client's
	// parser synchronously without retaining message contents.
	const original = push.handleMessage;
	function observeMessage(message) {
		const before = counts.commands;
		const warnings = counts.unexpectedResponses;
		counts.parserCalls++;
		const result = original.apply(this, arguments);
		if (counts.commands === before) {
			// The same warning is emitted for truncated outer JSON and broken nested
			// updates. Validate only ambiguous cases; discard both result and error.
			if (counts.unexpectedResponses !== warnings) {
				try {
					JSON.parse(message);
				} catch {
					counts.invalidMessages++;
					return result;
				}
			}
			counts.withoutCommand++;
		}
		counts.messages++;
		return result;
	}
	if (typeof original !== 'function' || typeof push.isConnected !== 'function' ||
		Object.hasOwn(push, 'handleMessage') || !Reflect.defineProperty(push, 'handleMessage', {
			value: observeMessage, configurable: true, writable: true,
		})) return false;

	cleanup.push(() => {
		if (push.handleMessage === observeMessage) delete push.handleMessage;
	});
	return true;
}

function setup(node) {
	const account = node.account;
	let active;
	let last = { status: 'idle' };

	function start() {
		if (!account.usePushConnection) return 'events-disabled';
		if (measuring.has(account)) return 'busy';
		const fromSetup = account.state.code === 'UNINITIALISED';
		if (!fromSetup && (account.state.code !== 'READY' || !account.alexa)) return 'not-ready';
		if (!fromSetup && !account.alexa.alexahttp2Push?.stream) return 'no-stream';

		let client, push, stream;
		let pendingClient = account.initing ? account.alexa : null;
		let phase = 'armed';
		const counts = {
			fromSetup, connectionAttempt: null, streamSeen: false, httpStatus: null, firstDataMs: null,
			registrationAttempts: 0, registrationRedirects: 0, registrationResult: 'unseen',
			registrationHttpStatus: null, registrationFinalStatus: null,
			initialPing: 'unseen', pingCalls: 0, pingsSent: 0, pingAcks: 0, pingErrors: 0,
			dataChunks: 0, parserCalls: 0, messages: 0, invalidMessages: 0,
			withoutCommand: 0, unexpectedResponses: 0, commands: 0,
			rawEvents: 0, volumeEvents: 0, activityEvents: 0, pushErrors: 0,
			rawSends: 0, volumeSends: 0, activitySends: 0,
		};

		const started = performance.now();
		const elapsed = () => Math.round(performance.now() - started);
		const snapshot = (status = phase) => ({
			status, elapsedMs: elapsed(),
			connected: status !== 'disconnected' && !!push?.isConnected(),
			stateSync: stateSync(stream),
			httpPing: httpPing(stream),
			autoQueryActivities: !!account.autoQueryActivityOnTrigger,
			...counts,
		});
		const cleanup = [];
		function listen(emitter, event, handler) {
			emitter.prependListener(event, handler);
			cleanup.push(() => emitter.removeListener(event, handler));
		}
		function finish(status) {
			if (active?.finish !== finish) return;
			active = null;
			measuring.delete(account);
			if (client && windows.get(client)?.counts === counts) windows.delete(client);
			clearTimeout(timer);
			for (const remove of cleanup) remove();
			last = ['unsupported', 'busy', 'no-stream'].includes(status) ? { status } : snapshot(status);
			if (status !== 'closed') node.status({ fill: 'grey', shape: 'ring', text: status });
		}
		const disconnected = () => finish('disconnected');
		function watchStream(value) {
			stream = value;
			if (stream.destroyed || stream.closed || stream.readableEnded) return finish('no-stream');
			if (typeof stream.prependListener !== 'function' || typeof stream.removeListener !== 'function' ||
				!watchPings(push.client, counts, cleanup)) return finish('unsupported');
			counts.streamSeen = true;
			listen(stream, 'close', disconnected);
			listen(stream, 'end', disconnected);
			listen(stream, 'response', headers => {
				const status = headers[':status'];
				if (Number.isInteger(status) && status >= 100 && status <= 599) counts.httpStatus = status;
			});
			listen(stream, 'data', () => {
				if (fromSetup && counts.dataChunks === 0) counts.firstDataMs = elapsed();
				counts.dataChunks++;
			});
			phase = 'running';
			node.status({ fill: 'blue', shape: 'dot', text: phase });
		}
		function watchPush(value) {
			if (typeof value.prependListener !== 'function' || typeof value.removeListener !== 'function' ||
				!watchParser(value, counts, cleanup)) return finish('unsupported');
			push = value;
			counts.connectionAttempt = attemptIds.get(push) ?? null;
			listen(account.emitter, 'push-attempt', id => {
				// Replacement can remove all push listeners without emitting disconnect.
				if (client.alexahttp2Push !== push || counts.connectionAttempt) return disconnected();
				counts.connectionAttempt = id;
			});
			listen(push, 'disconnect', disconnected);
			listen(push, 'unexpected-response', () => counts.unexpectedResponses++);
			listen(push, 'command', () => counts.commands++);
			if (!fromSetup) watchStream(push.stream);
			else if (!onCreation(push, 'stream', watchStream, cleanup)) finish('unsupported');
		}
		function bindClient() {
			client = account.alexa;
			if (windows.has(client)) return finish('busy');
			windows.set(client, { counts, id: Symbol() });
			listen(client, 'command', () => counts.rawEvents++);
			listen(client, 'ws-volume-change', () => counts.volumeEvents++);
			listen(client, 'ws-device-activity', () => counts.activityEvents++);
			listen(client, 'ws-error', () => {
				counts.pushErrors++;
				// A failed HTTP/2 connect can emit only ws-error, without a disconnect.
				if (!stream) finish('setup-error');
			});
			if (!fromSetup) return watchPush(client.alexahttp2Push);
			phase = 'connecting';
			node.status({ fill: 'blue', shape: 'dot', text: phase });
			if (!onCreation(client, 'alexahttp2Push', watchPush, cleanup)) finish('unsupported');
		}
		function checkWindow(state) {
			const code = account.state.code;
			if (code === 'ERROR') return finish('account-error');
			// Initialise replaces the idle client before announcing the sign-in method.
			if (!client) {
				// A second replacement during the pending file read is a reset.
				if (pendingClient && pendingClient !== account.alexa) return finish('reset');
				if (code === 'UNINITIALISED') {
					// Only a state event (not a status read) claims the new client.
					if (state === 'UNINITIALISED') pendingClient = account.alexa;
					return;
				}
				if (code.startsWith('INIT_')) return bindClient();
				return finish('account-change');
			}
			if (account.alexa !== client || code === 'UNINITIALISED') return finish('reset');
			if (push && client.alexahttp2Push !== push) return disconnected();
			if (stream && (push.stream !== stream || stream.destroyed || stream.closed)) return disconnected();
			if (fromSetup && (code.startsWith('INIT_') || code === 'WAIT_PROXY')) return;
			if (code !== 'READY' && code !== 'UPDATE') finish('account-change');
		}
		const timer = setTimeout(() => finish('expired'), 10 * 60 * 1000);
		timer.unref();
		active = { checkWindow, snapshot, finish };
		measuring.add(account);
		listen(account.emitter, 'state', checkWindow);
		if (fromSetup) node.status({ fill: 'blue', shape: 'dot', text: phase });
		else bindClient();
	}

	node.on('close', () => active?.finish('closed'));
	node.on('input', msg => {
		active?.checkWindow();
		if (msg.payload === 'start' || msg.payload === 'stop') active?.finish('stopped');
		if (msg.payload === 'start') {
			const status = start();
			if (status) {
				last = { status };
				node.status({ fill: 'yellow', shape: 'dot', text: status });
			}
		}
		// Never forward the input message, account data, event fields or error text.
		node.send({ payload: active ? active.snapshot() : { ...last } });
	});
}

module.exports = { onCreation, sendRegistration, setup, recordSend, recordRegistration, createAttemptLog, traceWindow };

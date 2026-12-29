'use strict';

const { ClientRequest } = require('node:http');
const created = require('node:diagnostics_channel').channel('http.client.request.created');
const { onCreation } = require('./push-diagnostics');

// Only publish known regional values. All four settings are free text in the editor.
const pages = new Set([
	'amazon.com', 'amazon.ca', 'amazon.com.mx', 'amazon.com.br', 'amazon.co.uk', 'amazon.de',
	'amazon.fr', 'amazon.it', 'amazon.es', 'amazon.nl', 'amazon.in', 'amazon.co.jp', 'amazon.com.au',
	'amazon.co.nz', 'amazon.ae', 'amazon.sa', 'amazon.pl', 'amazon.se', 'amazon.com.be',
]);
const hosts = new Set(['pitangui.amazon.com', 'layla.amazon.de', ...Array.from(pages, page => `alexa.${page}`)]);
const dispatch = new Set(['na', 'eu', 'fe'].map(region => `bob-dispatch-prod-${region}.amazon.com`));
dispatch.add(require('./push-dispatch').defaultHost);
const languages = new Set([
	'en-US', 'en-CA', 'fr-CA', 'en-GB', 'en-AU', 'en-IN', 'de-DE', 'fr-FR', 'it-IT', 'es-ES',
	'es-MX', 'es-US', 'pt-BR', 'hi-IN', 'ja-JP', 'nl-NL', 'ar-SA',
]);
function known(values, value) {
	if (value == null || value === '') return null;
	return values.has(value) ? value : 'other';
}

const sessions = new WeakMap();
function session(client) {
	if (!sessions.has(client)) sessions.set(client, {});
	return sessions.get(client);
}

// Match only the HTTPS request created during this call. Unsubscribe before
// waiting for a response so concurrent requests stay out of the measurement.
function observeTransport(route, attempt, send) {
	let match;
	function capture(message) {
		const request = message?.request;
		if (!(request instanceof ClientRequest) || request.protocol !== 'https:' || request.method !== 'GET' ||
			request.path?.split('?')[0] !== route) return;
		match = match === undefined ? request : null;
	}
	created.subscribe(capture);
	try {
		return send();
	} finally {
		created.unsubscribe(capture);
		match?.prependOnceListener('response', function (response) {
			attempt.statusCode = response.statusCode;
			attempt.host = known(hosts, this.host);
		});
	}
}

function validDevices(list) {
	return Array.isArray(list) && list.every(device =>
		typeof device?.serialNumber === 'string' && device.serialNumber.trim().length > 0);
}

function recordReply(measurement, devices, error, result) {
	const { statusCode, host } = measurement.attempt;
	if (error || (devices && !validDevices(result?.devices)) ||
		(statusCode != null && !(statusCode >= 200 && statusCode < 300))) {
		measurement.status = 'failed';
	} else if (!Number.isInteger(statusCode)) {
		measurement.status = 'unseen';
	} else {
		measurement.status = 'passed';
		if (devices) measurement.host = host;
		else if (typeof result?.websiteApiUrl === 'string') {
			const authority = /^https?:\/\/([^/?#]+)\/?$/.exec(result.websiteApiUrl)?.[1];
			measurement.host = known(hosts, authority);
		}
	}
}

// Use the shared callback to keep each retry in its original measurement,
// even when another query or sign-in has started.
const retries = new WeakMap();
function observe(client, path, callback, send) {
	const route = typeof path === 'string' && path.split('?', 1)[0];
	const devices = route === '/api/devices-v2/device';
	if ((!devices && route !== '/api/endpoints') || typeof callback !== 'function' || client.disposedExt) {
		return send(callback);
	}
	let measurement = retries.get(callback);
	if (!measurement) {
		const current = session(client);
		current.page = known(pages, client.cookieData?.amazonPage);
		measurement = current[devices ? 'devices' : 'endpoint'] = { status: 'pending' };
		const original = callback;
		callback = (error, result) => {
			recordReply(measurement, devices, error, result);
			return original(error, result);
		};
		retries.set(callback, measurement);
	}
	measurement.attempt = {};
	return observeTransport(route, measurement.attempt, () => send(callback));
}

function reset(client) {
	sessions.get(client)?.push?.stop?.();
	sessions.delete(client);
}

// Requests can still use the previous cookie while sign-in is pending.
// Isolate them until the new login is accepted, even if they retry later.
function beginSignIn(client) {
	reset(client);
	sessions.set(client, { signingIn: true });
}

// The push emitter survives retries. Bind evidence to one attempt and its
// actual HTTP/2 session, not to the emitter's current connection flag.
const pushOwners = new WeakMap();
const mayHaveSession = new WeakSet();
function watchPush(client) {
	const push = client.alexahttp2Push;
	const current = session(client);
	const owner = pushOwners.get(push);
	if (owner && owner !== current) return;
	pushOwners.set(push, current);
	if (current.signingIn) return;
	current.push?.stop?.();
	const cleanup = [];
	const attempt = current.push = { status: 'unseen', stop, events: false, volumeEvents: 0 };
	function listen(emitter, event, handler, prepend = false) {
		if (prepend) emitter.prependListener(event, handler);
		else emitter.on(event, handler);
		cleanup.push(() => emitter.removeListener(event, handler));
	}
	function stop(status = 'disconnected') {
		if (current.push !== attempt) return;
		current.push = { status };
		for (const remove of cleanup) remove();
	}
	const ended = () => stop(attempt.status === 'passed' ? 'disconnected' : 'failed');
	listen(push, 'disconnect', ended);
	if (!onCreation(push, 'stream', bind, cleanup)) {
		mayHaveSession.add(push);
		return stop('unseen');
	}
	// Token failures retry without ever creating an HTTP/2 session. Only
	// once a session existed can a late error be mistaken for a setup error.
	if (!mayHaveSession.has(push)) {
		const opened = () => mayHaveSession.add(push);
		if (!onCreation(push, 'client', opened, cleanup)) opened();
		listen(push, 'error', () => {
			if (!attempt.active) stop('failed');
		});
	}

	function bind(stream) {
		const connection = push.client;
		const active = () => current.push === attempt && !client.disposedExt && client.alexahttp2Push === push &&
			!push.stop && connection && push.client === connection && !connection.closed && !connection.destroyed &&
			push.stream === stream && stream.session === connection && !stream.closed && !stream.destroyed && !stream.readableEnded;
		if (!active()) return stop('unseen');
		attempt.active = active;
		attempt.status = 'pending';
		listen(stream, 'close', ended);
		listen(stream, 'end', ended);
		listen(stream, 'response', headers => {
			if (!active() || attempt.status !== 'pending') return;
			if (headers[':status'] !== 200) return stop('failed');
			attempt.host = known(dispatch, stream.sentHeaders?.[':authority']);
			attempt.status = 'passed';
			// Associate commands with the stream being parsed, not the current stream
			// on a push client that can be reused across connections.
			let parsing = false;
			listen(stream, 'data', () => { parsing = true; }, true);
			listen(stream, 'data', () => { parsing = false; });
			listen(push, 'command', command => {
				if (!parsing || !active() || typeof command !== 'string' || !command.trim()) return;
				attempt.events = true;
				if (command === 'PUSH_VOLUME_CHANGE') attempt.volumeEvents++;
			}, true);
		});
	}
}

function snapshot(account) {
	const observed = sessions.get(account.alexa);
	const current = observed && !observed.signingIn ? observed : {};
	const push = account.usePushConnection ? current.push : null;
	const live = push?.active?.() && push.status === 'passed';
	const fallback = account.usePushConnection ? 'unseen' : 'disabled';
	return {
		configured: {
			serviceHost: known(hosts, account.alexaServiceHost),
			amazonPage: known(pages, account.amazonPage),
			language: known(languages, account.acceptLanguage),
			pushHost: known(dispatch, account.pushDispatchHost),
		},
		detected: {
			amazonPage: current.page ?? null,
			websiteApiHost: current.endpoint?.host ?? null,
			serviceHost: current.devices?.host ?? null,
			pushHost: live ? push.host : null,
		},
		verification: {
			deviceQuery: current.devices?.status ?? 'unseen',
			pushConnection: push?.active && !push.active() ? 'disconnected' : push?.status ?? fallback,
			pushEvents: live && push.events ? 'passed' : fallback,
			volumeEvents: live ? push.volumeEvents : null,
		},
	};
}

module.exports = { observe, watchPush, snapshot, reset, beginSignIn };

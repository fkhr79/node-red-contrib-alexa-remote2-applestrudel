'use strict';

const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { createRequire } = require('node:module');
const { compileFunction } = require('node:vm');
const { onCreation, sendRegistration } = require('./push-diagnostics');

// SPA recovery may replace the object; a token refresh may change it in place.
function snapshot({ accessToken, refreshToken, deviceId, deviceSerial }) {
	return { accessToken, refreshToken, deviceId, deviceSerial };
}

function sameRegistration(data, current) {
	return current && current.accessToken === data.accessToken && current.refreshToken === data.refreshToken &&
		current.deviceId === data.deviceId && current.deviceSerial === data.deviceSerial;
}

// Reserve the serial before opening the proxy. The browser can report the same
// success again while the first device registration is still in flight.
function browserResult(options, complete) {
	const serial = options.formerRegistrationData?.deviceSerial || require('node:crypto').randomBytes(16).toString('hex');
	let handled = false;
	return (error, data) => {
		if (handled) return;
		handled = true;
		if (!error && data?.authorization_code) data.deviceSerial = serial;
		return complete(error, data);
	};
}

// alexa-cookie2 5.0.7 keeps registerTokenCapabilities private and calls it
// before looking up the marketplace. A native refresh also sends its own
// PUT before its callback, so stop superseded refresh requests at dispatch.
// Adapt a private copy only. Never rewrite the installation or change
// the shared require cache. Review this bridge when updating the dependency.
const digest = 'f6779d23db7ff3353f29ed73c895f014d2b72ed63ee8dcc1961e182552331f21';
let load;
function createCookie(client, superseded) {
	const filename = require.resolve('alexa-cookie2');
	if (!load) {
		const source = readFileSync(filename, 'utf8');
		const proxy = 'amazonProxy.initAmazonProxy(_options, prepareResult,';
		const serial = /let deviceSerial;[\s\S]*?loginData\.deviceSerial = deviceSerial;/;
		const call = 'registerTokenCapabilities(accessToken, () => {';
		const dispatch = 'const req = https.request(options,';
		if (createHash('sha256').update(source).digest('hex') !== digest || !source.includes(proxy) ||
			!serial.test(source) || !source.includes(call) || !source.includes(dispatch)) {
			throw new Error('Unsupported alexa-cookie2 source for push registration.');
		}
		const adapted = source
			.replaceAll(proxy, 'amazonProxy.initAmazonProxy(_options, browserResult(_options, prepareResult),')
			.replace(serial, 'const deviceSerial = loginData.deviceSerial;')
			.replace(call, 'defer(loginData, registerTokenCapabilities, () => {')
			.replace(dispatch, `if (superseded?.()) return callback(new Error('Sign-in superseded.')); ${dispatch}`);
		load = compileFunction(adapted, ['module', 'require', 'defer', 'superseded', 'browserResult'], { filename });
	}
	const cookie = {};
	load(cookie, createRequire(filename), (data, register, next) => {
		const original = snapshot(data);
		if (!client.disposedExt && client.alexaCookie === cookie.exports &&
			original.accessToken && original.refreshToken && original.deviceId && original.deviceSerial) {
			deferred.set(data, () => {
				if (sameRegistration(original, client.cookieData)) register(original.accessToken);
			});
		}
		next();
	}, superseded, browserResult);
	return cookie.exports;
}

// The marketplace lookup can still fail or be superseded. Only the exact
// result accepted by generateCookie may arm a PUT for the client's streams.
const deferred = new WeakMap();
const pending = new WeakMap();
function activate(client, data) {
	const send = deferred.get(data);
	if (send) pending.set(client, send);
	deferred.delete(data);
}

function watch(client) {
	const push = client.alexahttp2Push;
	// The same client can sign in again before this stream responds, even with identical tokens.
	const send = pending.get(client);
	if (!push || !send) return;
	function arm() {
		const armed = onCreation(push, 'stream', stream => {
			const session = push.client;
			stream.once('response', headers => {
				if (headers[':status'] !== 200 || client.disposedExt || client.alexahttp2Push !== push ||
					push.stop || !session || push.client !== session || push.stream !== stream ||
					stream.destroyed || stream.closed || stream.readableEnded) return;
				push.removeListener('disconnect', retry);
				if (pending.get(client) !== send) return;
				pending.delete(client);
				sendRegistration(client, send);
			});
		});
		if (!armed) client.logWarn?.('Cannot observe stream creation for push registration.');
	}
	function retry(again) {
		if (again && pending.get(client) === send) arm();
	}
	push.on('disconnect', retry);
	arm();
}

module.exports = { createCookie, activate, snapshot, sameRegistration, watch, cancel: client => pending.delete(client) };

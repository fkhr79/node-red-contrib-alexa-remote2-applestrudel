'use strict';

const { browserDevice } = require('./device-profile');
const GuardedCookie = require('alexa-cookie2/guarded-refresh.js').constructor;
const { sendRegistration, recordRegistration } = require('./push-diagnostics');

// Compare values rather than object identity: renewal can mutate or replace the registration.
function snapshot({ accessToken, refreshToken, deviceId, deviceSerial }) {
	return { accessToken, refreshToken, deviceId, deviceSerial };
}

function sameRegistration(data, current) {
	return current && current.accessToken === data.accessToken && current.refreshToken === data.refreshToken &&
		current.deviceId === data.deviceId && current.deviceSerial === data.deviceSerial;
}

function createCookie(client, superseded, options) {
	const cookie = new GuardedCookie();
	// Even with Events off, a late marketplace reply must not start another request.
	Object.defineProperty(options, 'isRefreshSuperseded', { value: superseded });
	// Select both values before the first redirect, also when Events is off.
	if (typeof cookie.deviceSerialSelectorKey !== 'symbol') throw new Error('Missing bundled cookie library.');
	const device = browserDevice(options.formerRegistrationData || client.cookieData);
	if (!device) return null;
	const { deviceId: app, deviceSerial: serial } = device;
	Object.defineProperty(options, 'proxyDeviceId', { value: app });
	options[cookie.deviceSerialSelectorKey] = id => id === app && !superseded() ? serial : undefined;
	if (!options.usePushConnection) return cookie;

	let pending, accepted, previousPush, consumed = false;
	options.pushRegistration = {
		defer(send) {
			if (pending || consumed || superseded()) return false;
			pending = send;
			return true;
		},
		accept(data) {
			if (superseded() || !pending || data.deviceSerial !== serial || data.deviceId !== app ||
				!data.accessToken || !data.refreshToken) return;
			accepted = snapshot(data);
			previousPush = client.alexahttp2Push;
			client._options.pushRegistration = this;
		},
		// Only the current push client may consume this sign-in's pending request.
		// A previous client can still share the same options when its stream opens.
		onStreamAccepted(push) {
			if (!pending || !accepted || superseded() || push === previousPush || client.alexahttp2Push !== push) return;
			const send = pending;
			pending = null;
			consumed = true;
			if (sameRegistration(accepted, client.cookieData)) sendRegistration(client, send);
			accepted = previousPush = null;
		},
		record(line) {
			// Count response codes once via the cookie logger; forward only registration messages here.
			if (consumed && !superseded() && !line.startsWith('Alexa-Cookie: Response (')) recordRegistration(client, line);
		},
		cancel() {
			accepted = pending = previousPush = null;
			consumed = true;
		},
	};
	return cookie;
}

function cancel(client) {
	client._options?.pushRegistration?.cancel();
	if (client._options) delete client._options.pushRegistration;
}

module.exports = { createCookie, snapshot, sameRegistration, cancel };

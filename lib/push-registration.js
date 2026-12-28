'use strict';

const crypto = require('node:crypto');
const GuardedCookie = require('alexa-cookie2/guarded-refresh.js').constructor;
const { sendRegistration, recordRegistration } = require('./push-diagnostics');

// SPA recovery may replace the object; a token refresh may change it in place.
function snapshot({ accessToken, refreshToken, deviceId, deviceSerial }) {
	return { accessToken, refreshToken, deviceId, deviceSerial };
}

function sameRegistration(data, current) {
	return current && current.accessToken === data.accessToken && current.refreshToken === data.refreshToken &&
		current.deviceId === data.deviceId && current.deviceSerial === data.deviceSerial;
}

// The bundled cookie library selects the serial once, when the browser returns
// the existing app ID. Its private PUT stays with that exact cookie instance.
function createCookie(client, superseded, options) {
	const cookie = new GuardedCookie();
	// A late marketplace response can start another exchange. Keep the same
	// pre-dispatch check as native renewal, local to this cookie instance.
	Object.defineProperty(options, 'isRefreshSuperseded', { value: superseded });
	if (typeof cookie.as246Serial !== 'symbol') throw new Error('Missing bundled cookie library.');
	const serial = options.formerRegistrationData?.deviceSerial || crypto.randomBytes(16).toString('hex');
	let app, pending, accepted, previousPush, consumed = false;
	options[cookie.as246Serial] = id => {
		if (!id || app || superseded()) return;
		app = id;
		return serial;
	};
	options.as246E = {
		defer(send) {
			if (!app || pending || consumed || superseded()) return false;
			pending = send;
			return true;
		},
		accept(data) {
			if (superseded() || !pending || data.deviceSerial !== serial || data.deviceId !== app ||
				!data.accessToken || !data.refreshToken) return;
			accepted = snapshot(data);
			previousPush = client.alexahttp2Push;
			client._options.as246E = this;
		},
		// The library checks the stream, session and status in its own response
		// handler. An older push can still share this client's options.
		after200(push) {
			if (!pending || !accepted || superseded() || push === previousPush || client.alexahttp2Push !== push) return;
			const send = pending;
			pending = null;
			consumed = true;
			if (sameRegistration(accepted, client.cookieData)) sendRegistration(client, send);
			accepted = previousPush = null;
		},
		record(line) {
			// Response status and redirects already arrive through the cookie logger.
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
	client._options?.as246E?.cancel();
	if (client._options) delete client._options.as246E;
}

module.exports = { createCookie, snapshot, sameRegistration, cancel };

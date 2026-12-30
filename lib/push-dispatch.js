'use strict';

const { snapshot, sameRegistration } = require('./push-registration');
const { stateSender } = require('./push-state');
const { isDirectivePart } = require('./push-state-response');
const { attemptId } = require('./push-diagnostics');

const defaultHost = 'avs-alexa-13-na.amazon.com';
const { authority, displayHost } = require('./push-authority');

// Native renewal works on a copy. A move or its acknowledgement may have
// happened since that copy was made. Never transfer either to another device.
function carryEndpoint(original, current, renewed) {
	if (!original || !sameRegistration(original, current) || current === renewed ||
		renewed.deviceId !== original.deviceId || renewed.deviceSerial !== original.deviceSerial) return;
	const host = authority(current.avsEndpoint);
	if (!host) return;
	renewed.avsEndpoint = `https://${host}`;
	if (current.avsSyncPending === renewed.avsEndpoint) renewed.avsSyncPending = renewed.avsEndpoint;
	else delete renewed.avsSyncPending;
}

// A retry may reuse the push object, but not the previous stream's authority
// to change this registration. Revalidate stored destinations on every open.
function openEndpoint(client, push) {
	const pinned = client._options.pushDispatchHost;
	const stored = authority(client.cookieData?.avsEndpoint);
	const host = pinned || stored || defaultHost;
	const origin = `https://${host}`;
	const needsSync = !pinned && !!stored && client.cookieData.avsSyncPending === origin;
	const original = client.cookieData && snapshot(client.cookieData);
	const current = () => original && !client.disposedExt && client.alexahttp2Push === push &&
		sameRegistration(original, client.cookieData);
	const attempt = attemptId(push);
	function report(event, fields) {
		try {
			client._options.onPushChannel?.({ attempt, event, host: displayHost(host), ...fields });
		} catch { /* Diagnostics never decide a connection outcome. */ }
	}
	function decision(source, result, value) {
		report('SetEndpoint', { source, decision: result, target: authority(value, host) ?? null });
		return false;
	}
	report('selected', { source: pinned ? 'configured' : stored ? 'stored' : 'default', needsSync });
	return {
		host, isDirectivePart, needsSync, report, decision,
		change(value, source) {
			if (pinned) return decision(source, 'pinned', value);
			if (!current()) return decision(source, 'inactive');
			const next = authority(value, host);
			if (!next) return decision(source, 'invalid');
			if (next === host) return decision(source, 'unchanged', value);
			client.cookieData.avsEndpoint = `https://${next}`;
			client.cookieData.avsSyncPending = client.cookieData.avsEndpoint;
			client.emit('cookie-ready');
			decision(source, 'accepted', value);
			return true;
		},
		synced() {
			if (!needsSync || !current() || client.cookieData.avsEndpoint !== origin ||
				client.cookieData.avsSyncPending !== origin) return;
			delete client.cookieData.avsSyncPending;
			client.emit('cookie-ready');
		},
		resync(signal, ready) {
			stateSender(push, current, signal, client._options.onStateSync, ready)();
		},
	};
}

module.exports = { displayHost, defaultHost, openEndpoint, carryEndpoint };

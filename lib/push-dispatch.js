'use strict';

const { snapshot, sameRegistration } = require('./push-registration');
const { stateSender } = require('./push-state');
const { isDirectivePart } = require('./push-state-response');

const defaultHost = 'avs-alexa-13-na.amazon.com';
const domains = ['.amazon.com', '.amazonalexa.com', '.amazon-aqt.com', '.gateway.devices.a2z.com'];

// Only the HTTPS authority is used. Keep paths, credentials and query strings
// out of the saved destination and out of requests on the new channel.
function authority(value, current) {
	if (typeof value !== 'string' || /[\s\\\x00-\x1f\x7f]/.test(value)) return;
	const match = /^https:\/\/([a-z0-9.-]+)(?::([0-9]+))?(?:[/?#]|$)/i.exec(value);
	if (!match) return;
	const host = match[1].toLowerCase();
	if (host.length > 253 || !domains.some(domain => host.endsWith(domain)) ||
		host.split('.').some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return;
	// An omitted port does not request a port change on the same host.
	if (!match[2] && current?.split(':')[0] === host) return current;
	const port = Number(match[2] ?? 443);
	if (port > 0 && port <= 65535) return port === 443 ? host : `${host}:${port}`;
}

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
	return {
		host, isDirectivePart, needsSync,
		change(value) {
			if (pinned || !current()) return false;
			const next = authority(value, host);
			if (!next || next === host) return false;
			client.cookieData.avsEndpoint = `https://${next}`;
			client.cookieData.avsSyncPending = client.cookieData.avsEndpoint;
			client.emit('cookie-ready');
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

module.exports = { defaultHost, openEndpoint, carryEndpoint };

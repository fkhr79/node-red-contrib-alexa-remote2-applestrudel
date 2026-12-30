'use strict';

const { displayHost } = require('./push-authority');

// A measurement owns its requests, not the reusable HTTP/2 push emitter.
// Track application body bytes, not TLS, HTTP framing or header sizes.
const channels = new WeakMap();
function traffic(stream, operation, method, host) {
	return channels.get(stream)?.(operation, method, host ?? stream.sentHeaders?.[':authority']);
}

function transfers(attempt, next, write, cleanup, fromSetup) {
	const pending = new Set();
	let stopped = false;
	cleanup.push(() => {
		stopped = true;
		for (const end of pending) end('detached');
	});
	function begin(operation, method, destination) {
		if (stopped) return;
		const request = next();
		const start = performance.now();
		const host = displayHost(destination);
		let sentBytes = 0, receivedBytes = 0, blocks = 0, status = null, type, encoding;
		function log(phase) {
			try {
				write({ attempt, request, operation, method, host, phase, elapsedMs: Math.round(performance.now() - start),
					sentBytes, receivedBytes, blocks, status, type, encoding });
			} catch { /* A missing log destination must not interrupt a request. */ }
		}
		function end(phase) {
			if (pending.delete(end)) log(phase);
		}
		pending.add(end);
		log(operation === 'directives' && !fromSetup ? 'attached' : 'start');
		return {
			sent(size) {
				if (!pending.has(end)) return;
				sentBytes = size;
				log('sent');
			},
			response(code, headers) {
				if (!pending.has(end)) return;
				if (Number.isInteger(code) && code >= 100 && code < 600) status = code;
				const mime = String(headers?.['content-type'] ?? '').split(';', 1)[0].trim().toLowerCase();
				type = mime.startsWith('multipart/') ? 'multipart' : mime === 'application/json' ? 'json' : mime ? 'other' : 'none';
				const codec = headers?.['content-encoding'];
				encoding = ['gzip', 'deflate', 'br', 'identity'].includes(codec) ? codec : codec ? 'other' : 'none';
				log('response');
			},
			data(chunk) {
				if (!pending.has(end)) return;
				receivedBytes += Buffer.byteLength(chunk);
				blocks++;
				log('data');
			},
			end,
		};
	}
	return begin;
}

function bindTraffic(stream, session, attempt, next, write, cleanup, fromSetup) {
	const begin = transfers(attempt, next, write, cleanup, fromSetup);
	channels.set(stream, begin);
	const incoming = traffic(stream, 'directives', 'GET');
	if (fromSetup) incoming.sent(0);
	const peer = () => traffic(stream, 'transport', 'PING')?.end('peer');
	session.on?.('ping', peer);
	cleanup.push(() => {
		channels.delete(stream);
		session.off?.('ping', peer);
	});
	return { incoming, capability: (method, host) => begin('capabilities', method, host) };
}

module.exports = { traffic, bindTraffic, transfers };

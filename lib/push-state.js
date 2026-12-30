'use strict';

const { randomUUID } = require('node:crypto');
const { NGHTTP2_CANCEL } = require('node:http2').constants;
const { traffic } = require('./push-traffic');
const { inspectSetEndpoint } = require('./push-state-response');
const maxResponseBytes = 64 * 1024;

// State of this virtual phone, never the state of an Echo on the account.
const context = [
	{ header: { namespace: 'Speaker', name: 'VolumeState' }, payload: { volume: 50, muted: false } },
	{ header: { namespace: 'AudioPlayer', name: 'PlaybackState' },
		payload: { token: '', offsetInMilliseconds: 0, playerActivity: 'IDLE' } },
	{ header: { namespace: 'SpeechSynthesizer', name: 'SpeechState' },
		payload: { token: '', offsetInMilliseconds: 0, playerActivity: 'FINISHED' } },
	// The virtual window uses the mobile template and size already in the capability PUT.
	{ header: { namespace: 'Alexa.Display.Window', name: 'WindowState' },
		payload: { defaultWindowId: 'app_window', instances: [
			{ id: 'app_window', templateId: 'app_window_template', token: '',
				configuration: { interactionMode: 'mobile_mode', sizeConfigurationId: 'fullscreen' } },
		] } },
];

function metadata(boundary) {
	const header = { namespace: 'System', name: 'SynchronizeState', messageId: randomUUID() };
	return [
		`--${boundary}`, 'Content-Disposition: form-data; name="metadata"',
		'Content-Type: application/json; charset=UTF-8', '',
		JSON.stringify({ context, event: { header, payload: {} } }), `--${boundary}--`, '',
	].join('\r\n');
}

// Only fixed status messages, scoped to this stream even if a retry reuses the push client.
const outcomes = new WeakMap();
function stateSync(stream) {
	return outcomes.get(stream) ?? { stateSync: 'unseen', stateSyncSetEndpoint: 'unseen' };
}

// Bind the send to this channel before the PUT starts. A changed endpoint
// gets a new sender, never a delayed callback from the previous stream.
function stateSender(push, current, signal, report, ready) {
	const { client: session, stream } = push;
	const active = () => !signal.aborted && current() && !push.stop &&
		push.client === session && push.stream === stream && stream.session === session &&
		!session.closed && !session.destroyed && !stream.closed && !stream.destroyed &&
		!stream.aborted && !stream.rstCode && !stream.readableEnded;
	let handled = false;
	return beforeSync => {
		if (handled) return;
		handled = true;
		if (!active() || beforeSync?.()) return;
		const headers = stream.sentHeaders;
		if (!push.access_token || headers?.authorization !== `Bearer ${push.access_token}`) return;
		sendState(session, stream, headers, signal, active, report, ready);
	};
}

function sendState(session, stream, headers, signal, active, log, ready) {
	function report(result, setEndpoint) {
		outcomes.set(stream, { stateSync: result, stateSyncSetEndpoint: setEndpoint });
		log?.(result, setEndpoint);
	}
	const trace = traffic(stream, 'state', 'POST');
	let post, timer, status, finished = false;
	let contentType, contentLength, chunks = [], size = 0;
	const cancel = () => finish();
	const failed = () => finish('result unknown');
	function finish(result, success = false) {
		if (finished) return;
		finished = true;
		trace?.end(!result ? 'cancelled' : result.startsWith('HTTP ') ? 'end' : result.startsWith('timeout') ? 'timeout' : 'error');
		clearTimeout(timer);
		signal.removeEventListener('abort', cancel);
		stream.off('close', cancel);
		if (post && !post.closed && !post.destroyed && !post.readableEnded) post.close(NGHTTP2_CANCEL);
		let directive;
		if (result && active()) {
			const complete = success && status !== 206 && chunks &&
				(contentLength === undefined || Number(contentLength) === size);
			if (complete) directive = inspectSetEndpoint(contentType, Buffer.concat(chunks, size));
			report(result, directive?.status ?? 'unknown');
		} else if (outcomes.get(stream)?.stateSyncSetEndpoint === 'pending') {
			// A registration can change while its GET stays open. Retire only that
			// stream's pending status without inspecting or logging a stale reply.
			outcomes.set(stream, { stateSync: 'result unknown', stateSyncSetEndpoint: 'unknown' });
		}
		chunks = null;
		if (success && active()) ready(directive?.endpoint, directive?.status);
	}

	try {
		// Use the very same HTTP/2 session, authority and API bearer as the accepted GET.
		const boundary = randomUUID();
		const body = metadata(boundary);
		post = session.request({
			':method': 'POST', ':path': '/v20160207/events', ':scheme': 'https',
			':authority': headers[':authority'], authorization: headers.authorization,
			'user-agent': headers['user-agent'], 'content-length': Buffer.byteLength(body),
			'content-type': `multipart/form-data; boundary=${boundary}`,
		});
		post.on('error', failed);
		post.once('aborted', failed);
		post.once('close', failed);
		post.once('response', reply => {
			status = reply[':status'];
			trace?.response(status, reply);
			contentType = reply['content-type'];
			contentLength = reply['content-length'];
		});
		post.on('data', chunk => {
			trace?.data(chunk);
			if (!chunks || !(status >= 200 && status < 300)) return;
			size += chunk.length;
			if (size > maxResponseBytes) chunks = null; // Keep draining, never parse a prefix.
			else chunks.push(chunk);
		});
		post.once('end', () => {
			if (post.aborted || post.rstCode || !Number.isInteger(status) || status < 200 || status > 599) return failed();
			finish(`HTTP ${status}`, status < 300);
		});
		stream.once('close', cancel);
		signal.addEventListener('abort', cancel, { once: true });
		timer = setTimeout(() => finish('timeout, result unknown'), 10000);
		timer.unref?.();
		post.resume();
		post.end(body);
		trace?.sent(Buffer.byteLength(body));
		if (!finished && active()) report('queued', 'pending');
	} catch {
		failed(); // Never log headers, bodies or transport errors.
	}
}

module.exports = { stateSender, stateSync };

'use strict';

const { randomUUID } = require('node:crypto');
const { NGHTTP2_CANCEL } = require('node:http2').constants;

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
	return outcomes.get(stream) ?? 'unseen';
}

// One response to this sign-in's deferred PUT. Do not follow redirects, reconnect
// or issue another request if the result is unknown.
function afterCapabilityPut(push, current, signal, report, ready) {
	const { client: session, stream } = push;
	const active = () => !signal.aborted && current() && !push.stop &&
		push.client === session && push.stream === stream && stream.session === session &&
		!session.closed && !session.destroyed && !stream.closed && !stream.destroyed &&
		!stream.aborted && !stream.rstCode && !stream.readableEnded;
	let handled = false;
	return ok => {
		if (handled) return;
		handled = true;
		if (!ok || !active()) return;
		const headers = stream.sentHeaders;
		if (!push.access_token || headers?.authorization !== `Bearer ${push.access_token}`) return;
		sendState(session, stream, headers, signal, active, report, ready);
	};
}

function sendState(session, stream, headers, signal, active, log, ready) {
	function report(result) {
		outcomes.set(stream, result);
		log?.(result);
	}
	let post, timer, status, finished = false;
	const cancel = () => finish();
	const failed = () => finish('result unknown');
	function finish(result, success = false) {
		if (finished) return;
		finished = true;
		clearTimeout(timer);
		signal.removeEventListener('abort', cancel);
		stream.off('close', cancel);
		if (post && !post.closed && !post.destroyed && !post.readableEnded) post.close(NGHTTP2_CANCEL);
		if (result && active()) report(result);
		if (success && active()) ready();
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
		post.once('response', reply => { status = reply[':status']; });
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
		if (!finished && active()) report('queued');
	} catch {
		failed(); // Never log headers, bodies or transport errors.
	}
}

module.exports = { afterCapabilityPut, stateSync };

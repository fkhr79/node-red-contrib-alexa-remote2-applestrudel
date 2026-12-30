'use strict';

const { NGHTTP2_CANCEL } = require('node:http2').constants;

const { traffic } = require('./push-traffic');
const results = new WeakMap();
function httpPing(stream) {
	return { attempts: 0, successes: 0, result: 'unseen', ...results.get(stream) };
}

// One fixed-delay schedule per downchannel. Never turn a GET into a transport
// acknowledgement, an event, a token refresh or a reason to reconnect.
function startHttpPing(push, live) {
	const { client: session, stream } = push;
	const headers = stream.sentHeaders;
	if (!push.access_token || headers?.authorization !== `Bearer ${push.access_token}`) return;
	const stats = httpPing(stream);
	results.set(stream, stats);
	let stopped = false, timer, pending, cancelTrace;

	function stop() {
		if (stopped) return;
		stopped = true;
		clearTimeout(timer);
		stream.off('end', stop);
		stream.off('aborted', stop);
		session.off('goaway', stop);
		if (pending) {
			stats.result = 'cancelled';
			cancelTrace?.();
			pending.close(NGHTTP2_CANCEL);
			pending = null;
		}
	}

	function schedule(delay) {
		timer = setTimeout(send, delay);
		timer.unref?.();
	}

	function send() {
		if (stopped || !live() || stream.session !== session) return stop();
		const trace = traffic(stream, 'ping', 'GET');
		cancelTrace = () => trace?.end('cancelled');
		stats.attempts++;
		stats.result = 'pending';
		let req, status, done = false;
		function finish(result, success = false) {
			if (done || stopped) return;
			done = true;
			if (!live()) return stop();
			clearTimeout(timer);
			pending = null;
			trace?.end(result.startsWith('HTTP ') ? 'end' : result);
			stats.result = result;
			if (success) stats.successes++;
			if (req && !req.closed && !req.destroyed && !req.readableEnded) req.close(NGHTTP2_CANCEL);
			schedule(300000);
		}
		const fail = () => finish('error');
		try {
			req = pending = session.request({
				':method': 'GET', ':path': '/ping', ':scheme': 'https',
				':authority': headers[':authority'], authorization: headers.authorization,
				'user-agent': headers['user-agent'],
			}, { endStream: true });
			req.on('error', fail);
			req.once('aborted', fail);
			req.once('close', fail);
			trace?.sent(0);
			if (trace) req.on('data', trace.data);
			req.once('response', reply => {
				status = reply[':status'];
				trace?.response(status, reply);
			});
			req.once('end', () => {
				if (req.aborted || req.rstCode || !Number.isInteger(status) || status < 200 || status > 599) return fail();
				finish(`HTTP ${status}`, status < 300);
			});
			timer = setTimeout(() => finish('timeout'), 15000);
			timer.unref?.();
			req.resume(); // Drain without retaining headers, body or error text in diagnostics.
		} catch {
			fail();
		}
	}

	stream.once('end', stop);
	stream.once('aborted', stop);
	session.once('goaway', stop);
	schedule(10000);
	return stop;
}

module.exports = { startHttpPing, httpPing };

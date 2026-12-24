const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { setImmediate } = require('node:timers/promises');
const AlexaRemoteExt = require('../../lib/alexa-remote-ext');

// Keep the real lookup, Promise wrappers and response mapping. Only fake the transport.
function account(...responses) {
	const requests = [];
	const alexa = new AlexaRemoteExt({ context: { global: new Map() } });
	alexa._options = { amazonPage: 'example.invalid' };
	alexa.logError = assert.fail;
	alexa.httpsGet = (url, callback, options = {}) => {
		requests.push({ url, method: options.method, body: options.data && JSON.parse(options.data) });
		assert.ok(responses.length, 'unexpected request');
		const reply = responses.shift();
		if (reply instanceof Error) return callback(reply);
		callback(null, reply);
	};
	return {
		alexa, requests, emitter: new EventEmitter(), usePushConnection: true,
		state: { code: 'READY' },
		setState(code) {
			this.state = { code };
			this.emitter.emit('state', code);
		},
	};
}

// Let alexa-remote2 handle the HTTP response, including empty bodies and retries.
function mockHttp(t, owner, ...responses) {
	delete owner.alexa.httpsGet;
	owner.alexa.baseUrl = 'example.invalid';
	owner.alexa.lastAuthCheck = Date.now();
	t.mock.method(require('node:https'), 'request', ({ method, path }, respond) => {
		const request = new EventEmitter();
		let body;
		request.write = data => { body = JSON.parse(data); };
		request.end = () => {
			owner.requests.push({ method, url: path, body });
			assert.ok(responses.length, 'unexpected HTTP request');
			const reply = responses.shift();
			if (reply instanceof Error) {
				request.emit('error', reply);
				request.emit('close');
				return;
			}
			const { statusCode, text } = reply;
			const response = Object.assign(new EventEmitter(), { statusCode, headers: {} });
			respond(response);
			if (text) response.emit('data', Buffer.from(text));
			response.emit('end');
		};
		return request;
	});
}

// Exercise the registered node, including common.js status and close handlers.
function mount(t, kind, owner, options, util) {
	const events = new EventEmitter();
	const sent = [], errors = [], errorInputs = [], statuses = [];
	let Node;
	require(`../../nodes/alexa-remote-${kind}`)({
		nodes: {
			registerType(name, ctor) {
				assert.equal(name, `alexa-remote-${kind}`);
				Node = ctor;
			},
			getNode: id => id === 'account' ? owner : undefined,
			createNode(node) {
				node.on = (event, fn) => events.on(event, fn.bind(node));
				node.send = msg => sent.push(msg);
				node.error = (error, msg) => {
					errors.push(error);
					errorInputs.push(msg);
				};
				node.status = status => statuses.push(status);
			},
		},
		util: util || {
			evaluateNodeProperty(key, type, node, msg) {
				assert.equal(type, 'msg');
				return msg[key];
			},
		},
	});
	new Node({ account: 'account', ...options });
	function close() {
		events.emit('close');
		events.removeAllListeners();
	}
	t.after(close);
	return {
		sent, errors, errorInputs, statuses, close,
		async input(msg) {
			events.emit('input', msg);
			// The transport responds synchronously. Let the Promise chain finish.
			await setImmediate();
		},
	};
}

// A successful HTTP status is not enough for reads that extract a response field.
async function checkReadResponses(t, owner, node, key, valid, expected = valid) {
	const wrongType = Array.isArray(valid) ? {} : [];
	const invalid = [undefined, 'null', '{}', JSON.stringify({ [key]: null }), JSON.stringify({ [key]: wrongType })];
	mockHttp(t, owner, ...invalid.map(text => ({ statusCode: 200, text })),
		{ statusCode: 200, text: JSON.stringify({ [key]: valid }) });

	for (const i of invalid.keys()) {
		const msg = { topic: `request-${i}`, payload: false };
		await node.input(msg);
		assert.deepEqual(node.sent, []);
		assert.equal(node.errors.length, i + 1);
		assert.match(node.errors[i], /: unexpected response layout$/);
		assert.equal(node.errorInputs[i], msg);
		assert.equal(msg.payload, false);
		assert.equal(node.statuses.at(-1).fill, 'red');
	}

	await node.input({ topic: 'retry' });
	assert.equal(node.errors.length, invalid.length);
	assert.deepEqual(node.sent, [{ topic: 'retry', payload: expected }]);
	assert.equal(node.statuses.at(-1).fill, 'green');
}

module.exports = { account, mockHttp, mount, checkReadResponses };

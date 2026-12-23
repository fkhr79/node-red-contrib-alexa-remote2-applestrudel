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

module.exports = { account, mount };

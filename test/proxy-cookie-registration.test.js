const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const https = require('node:https');
const http2 = require('node:http2');
const { mount } = require('./helpers/flow');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { Readable } = require('node:stream');
const { test } = require('node:test');
const proxy = require('alexa-cookie2/lib/proxy');
const Remote = require('../lib/alexa-remote-ext');
const tools = require('../lib/common');
const registerAccount = require('../nodes/alexa-remote-account');

// Keep the real registration, response parsing and cookie file handling. Only
// simulate the browser handoff, HTTPS transport and unrelated account services.
function fixture(t, emptyPath, statusCode = 200) {
	const dir = fs.mkdtempSync(join(tmpdir(), 'applestrudel-'));
	const cookieFile = join(dir, 'cookie.json');
	t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
	const requests = [], states = [];
	const tokens = { bearer: { refresh_token: 'test-refresh', access_token: 'test-access' }, mac_dms: {} };
	const cookies = { '.amazon.co.uk': [{ Name: 'session-id', Value: 'local' }] };
	const replies = {
		'/auth/register': { body: { response: { success: { tokens } } } },
		'/v1/devices/@self/capabilities': { statusCode: 204 },
		'/api/users/me': { body: { marketPlaceDomainName: 'www.amazon.co.uk' } },
		'/ap/exchangetoken/cookies': { body: { response: { tokens: { cookies } } } },
		'/api/language': { headers: { 'set-cookie': ['csrf=test; Path=/'] } },
	};
	if (emptyPath) replies[emptyPath] = { statusCode };
	t.mock.method(https, 'request', ({ host, path, method }, respond) => {
		const request = new EventEmitter();
		request.write = () => {};
		request.end = () => {
			const route = path.split('?')[0];
			requests.push({ host, method, path: route });
			const reply = replies[route];
			assert.ok(reply, `unexpected request: ${route}`);
			if (reply.error) return request.emit('error', reply.error);
			const response = Readable.from(reply.body ? [JSON.stringify(reply.body)] : []);
			response.statusCode = reply.statusCode ?? 200;
			response.headers = reply.headers ?? {};
			if (reply.hold) return reply.hold(() => respond(response));
			respond(response);
		};
		return request;
	});
	t.mock.method(tools, 'portAvailable', async () => {});
	t.mock.method(proxy, 'initAmazonProxy', (options, complete, listening) => {
		listening({ close(done) { done(); } });
		complete(null, { loginCookie: 'session-id=browser', authorization_code: 'test', verifier: 'test', deviceId: 'test' });
	});
	t.mock.method(Remote.prototype, 'checkAuthentication', callback => callback(true));
	t.mock.method(Remote.prototype, 'getEndpoints', callback => callback(null, {}));
	t.mock.method(Remote.prototype, 'updateExt', async () => {});

	let Account;
	const events = new EventEmitter();
	registerAccount({
		nodes: {
			registerType(name, ctor) { Account = ctor; },
			createNode(node) {
				const context = { global: new Map() };
				node.context = () => context;
				node.on = (event, fn) => events.on(event, fn.bind(node));
				node.error = assert.fail;
				node.log = node.debug = node.warn = node.status = () => {};
			},
		},
		auth: { needsPermission() {} }, httpAdmin: { get() {} },
	});
	function createAccount() {
		const owner = new Account({
			authMethod: 'proxy', cookieFile, amazonPage: 'amazon.co.uk', acceptLanguage: 'en-GB',
			proxyOwnIp: '127.0.0.1', proxyPort: 3456,
		});
		owner.buildUiJson = async () => {};
		owner.emitter.on('state', code => states.push(code));
		return owner;
	}
	function close() {
		events.emit('close');
		events.removeAllListeners();
	}
	t.after(close);
	return { owner: createAccount(), createAccount, close, cookieFile, requests, states, replies };
}

async function signIn({ owner, cookieFile, requests, states }) {
	const result = await owner.initAlexa();
	assert.ok(states.includes('WAIT_PROXY'));
	assert.equal(owner.state.code, 'READY');
	const exchange = requests.find(request => request.path === '/ap/exchangetoken/cookies');
	assert.equal(exchange?.host, 'www.amazon.co.uk');
	const saved = JSON.parse(fs.readFileSync(cookieFile, 'utf8'));
	assert.deepEqual(saved, result);
	assert.equal(saved.amazonPage, 'amazon.co.uk');
	assert.equal(saved.refreshToken, 'test-refresh');
	assert.match(saved.loginCookie, /session-id=browser/);
	assert.match(saved.localCookie, /session-id=local/);
	assert.match(saved.localCookie, /csrf=test/);
	return saved;
}

for (const status of [200, 401]) {
	test(`empty /api/users/me (HTTP ${status}) uses the configured marketplace and saves cookies`, async t => {
		const flow = fixture(t, '/api/users/me', status);
		await signIn(flow);
		assert.ok(flow.requests.some(request => request.path === '/api/users/me'));
	});
}

for (const path of ['/auth/register', '/ap/exchangetoken/cookies']) {
	test(`empty ${path} (HTTP 200) fails cleanly without creating a cookie file`, async t => {
		const { owner, cookieFile, requests, states } = fixture(t, path);
		const message = 'Account initialisation failed.';
		await assert.rejects(owner.initAlexa(), { message });
		assert.equal(requests.at(-1)?.path, path);
		assert.ok(states.includes('WAIT_PROXY'));
		assert.deepEqual(owner.state, { code: 'ERROR', message });
		assert.equal(fs.existsSync(cookieFile), false);
	});
}

test('proxy sign-in replaces a zero-byte cookie file and the next start reuses it', async t => {
	const flow = fixture(t);
	fs.writeFileSync(flow.cookieFile, '');
	const saved = await signIn(flow);
	flow.close();
	flow.requests.length = 0;
	flow.states.length = 0;
	const restarted = flow.createAccount();
	assert.deepEqual(await restarted.initAlexa(), saved);
	assert.equal(restarted.state.code, 'READY');
	assert.ok(!flow.states.includes('WAIT_PROXY'));
	assert.deepEqual(flow.requests, []);
});

// Run the actual account logger and cookie library; only the transport is simulated.
async function measure(t, owner) {
	owner.usePushConnection = true;
	const node = mount(t, 'init', owner, { option: 'pushDiagnostics' });
	const read = async payload => {
		await node.input({ payload });
		assert.deepEqual(node.errors, []);
		return node.sent.at(-1).payload;
	};
	assert.equal((await read('start')).status, 'armed');
	return read;
}

const capabilities = '/v1/devices/@self/capabilities';

test('a rejected push registration is visible even when the stream connects', async t => {
	const flow = fixture(t, capabilities, 403);
	const read = await measure(t, flow.owner);
	const stream = Object.assign(new EventEmitter(), { destroy() {} });
	const session = Object.assign(new EventEmitter(), {
		request: () => stream, destroy() {}, ping(callback) { callback(null); return true; },
	});
	t.mock.method(Remote.prototype, 'updateApiBearerToken', callback => callback(null));
	t.mock.method(http2, 'connect', (url, connected) => {
		queueMicrotask(connected);
		return session;
	});
	await signIn(flow);
	stream.emit('response', { ':status': 200 });
	stream.emit('data', Buffer.from('------boundary\r\n'));
	const result = await read('stop');
	assert.equal(result.connected, true);
	assert.equal(result.httpStatus, 200);
	assert.equal(flow.requests.filter(r => r.path === capabilities).length, 1);
	assert.equal(result.registrationAttempts, 1);
	assert.equal(result.registrationHttpStatus, 403);
	assert.equal(result.registrationFinalStatus, 403);
	assert.equal(result.registrationResult, 'rejected');
});

test('a successful GET after redirects is not a successful capability PUT', async t => {
	const flow = fixture(t);
	t.mock.method(Remote.prototype, 'initPushConnection', () => {});
	flow.replies[capabilities] = { statusCode: 307, headers: { location: '/private-hop?data=hidden' } };
	flow.replies['/private-hop'] = { statusCode: 302, headers: { location: '/private-end' } };
	flow.replies['/private-end'] = { statusCode: 200 };
	let leaked = false;
	flow.owner.debug = line => {
		if (/test-access|test-refresh|session-id=|private-|hidden|authorization|csrf=test/i.test(line)) leaked = true;
	};
	const read = await measure(t, flow.owner);
	await signIn(flow);
	const result = await read('stop');
	assert.deepEqual(flow.requests.slice(1, 4).map(r => r.method), ['PUT', 'GET', 'GET']);
	assert.equal(result.registrationAttempts, 1);
	assert.equal(result.registrationHttpStatus, 307);
	assert.equal(result.registrationRedirects, 2);
	assert.equal(result.registrationFinalStatus, 200);
	assert.equal(result.registrationResult, 'redirected');
	assert.equal(result.httpStatus, null);
	assert.equal(leaked, false, 'sign-in data reached debug');
	assert.doesNotMatch(JSON.stringify(result), /private-|hidden|test-access|test-refresh|session-id|csrf/i);
});

test('a registration network error cannot borrow the next sign-in request’s status', async t => {
	const flow = fixture(t);
	t.mock.method(Remote.prototype, 'initPushConnection', () => {});
	flow.replies[capabilities] = { error: new Error('private-error') };
	const read = await measure(t, flow.owner);
	await signIn(flow);
	const result = await read('stop');
	assert.equal(result.registrationResult, 'error');
	assert.equal(result.registrationAttempts, 1);
	assert.equal(result.registrationRedirects, 0);
	assert.equal(result.registrationHttpStatus, null);
	assert.equal(result.registrationFinalStatus, null);
	assert.doesNotMatch(JSON.stringify(result), /private-error/);
});

test('overlapping registrations keep out-of-order responses with the right account', async t => {
	const flow = fixture(t);
	t.mock.method(Remote.prototype, 'initPushConnection', () => {});
	const other = flow.createAccount();
	flow.owner.cookieFile = other.cookieFile = '';
	const first = await measure(t, flow.owner);
	const second = await measure(t, other);

	// Hold the first PUT until the second account has finished signing in.
	const held = Promise.withResolvers();
	flow.replies[capabilities] = { statusCode: 204, hold: held.resolve };
	const firstLogin = flow.owner.initAlexa();
	const resume = await held.promise;
	flow.replies[capabilities] = { statusCode: 403 };
	await other.initAlexa();
	const pending = await first();
	resume();
	await firstLogin;

	assert.equal(pending.registrationResult, 'pending');
	assert.equal(pending.registrationHttpStatus, null);
	const a = await first('stop');
	const b = await second('stop');
	assert.deepEqual([a.registrationAttempts, a.registrationHttpStatus, a.registrationResult], [1, 204, 'http-ok']);
	assert.deepEqual([b.registrationAttempts, b.registrationHttpStatus, b.registrationResult], [1, 403, 'rejected']);
});

test('a saved sign-in has no registration result from the account that created it', async t => {
	const flow = fixture(t);
	t.mock.method(Remote.prototype, 'initPushConnection', () => {});
	const other = flow.createAccount();
	const first = await measure(t, flow.owner);
	const second = await measure(t, other);
	await signIn(flow);
	const registered = await first('stop');
	assert.equal(registered.registrationResult, 'http-ok');
	assert.equal(registered.registrationHttpStatus, 204);
	assert.equal(registered.registrationFinalStatus, 204);
	assert.equal(registered.registrationRedirects, 0);
	flow.requests.length = 0;
	await other.initAlexa();
	const reused = await second('stop');
	assert.deepEqual(flow.requests, []);
	assert.equal(reused.registrationAttempts, 0);
	assert.equal(reused.registrationResult, 'unseen');
	assert.equal(reused.registrationHttpStatus, null);
	assert.equal(reused.registrationFinalStatus, null);
});

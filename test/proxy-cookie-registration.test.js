const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const https = require('node:https');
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
	t.mock.method(https, 'request', ({ host, path }, respond) => {
		const request = new EventEmitter();
		request.write = () => {};
		request.end = () => {
			const route = path.split('?')[0];
			requests.push({ host, path: route });
			const reply = replies[route];
			assert.ok(reply, `unexpected request: ${route}`);
			const response = Readable.from(reply.body ? [JSON.stringify(reply.body)] : []);
			response.statusCode = reply.statusCode ?? 200;
			response.headers = reply.headers ?? {};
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
	return { owner: createAccount(), createAccount, close, cookieFile, requests, states };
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

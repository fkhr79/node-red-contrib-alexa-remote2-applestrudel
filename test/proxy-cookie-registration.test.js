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
const nativeRemote = Object.getPrototypeOf(Remote.prototype);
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
	t.mock.method(nativeRemote, 'checkAuthentication', callback => callback(true));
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

test('the final account check may confirm a new browser session after an initial rejection', async t => {
	const flow = fixture(t);
	nativeRemote.checkAuthentication.mock.mockImplementationOnce(done => done(false));
	await signIn(flow);
});

test('only a completed proxy start saves once; later renewals still persist', async t => {
	const flow = fixture(t);
	const { owner, cookieFile } = flow;
	const writes = t.mock.method(owner, 'persistCookieData');
	owner.buildUiJson = async () => assert.equal(fs.existsSync(cookieFile), false);
	await signIn(flow);
	assert.equal(writes.mock.callCount(), 1);
	for (const state of ['READY', 'UPDATE']) {
		owner.setState(state);
		owner.alexa.setCookie({ ...owner.alexa.cookieData, testState: state });
		assert.equal(JSON.parse(fs.readFileSync(cookieFile, 'utf8')).testState, state);
	}
});

for (const failure of ['device load', 'reset during UI setup']) {
	test(`proxy sign-in keeps the previous file on ${failure}`, async t => {
		const flow = fixture(t);
		await signIn(flow);
		const { owner, cookieFile } = flow;
		const previous = fs.readFileSync(cookieFile);
		const writes = t.mock.method(owner, 'persistCookieData');
		if (failure === 'device load') {
			Remote.prototype.updateExt.mock.mockImplementationOnce(async () => { throw new Error('offline'); });
		} else {
			owner.buildUiJson = async () => owner.resetAlexa();
		}
		await assert.rejects(owner.initAlexa(undefined, true), /initialisation failed|was aborted/);
		assert.equal(writes.mock.callCount(), 0);
		assert.ok(previous.equals(fs.readFileSync(cookieFile)));
	});
}

for (const success of [false, true]) {
	test(`internal sign-in while READY waits for authentication (success: ${success})`, async t => {
		const flow = fixture(t);
		await signIn(flow);
		const { owner, cookieFile } = flow;
		const client = owner.alexa;
		const previous = fs.readFileSync(cookieFile);
		const check = Promise.withResolvers();
		nativeRemote.checkAuthentication.mock.mockImplementationOnce(check.resolve);
		const config = { ...client._options, cookie: { ...client.cookieData, testGeneration: 2 } };
		const finished = new Promise(resolve => client.init(config, err => resolve(!err)));
		const resume = await check.promise;
		assert.ok(previous.equals(fs.readFileSync(cookieFile)));
		if (success) resume(true);
		else resume(null, new Error('offline'));
		assert.equal(await finished, success);
		assert.equal(owner.state.code, 'READY');
		if (success) assert.equal(JSON.parse(fs.readFileSync(cookieFile, 'utf8')).testGeneration, 2);
		else assert.ok(previous.equals(fs.readFileSync(cookieFile)));
	});
}

test('a superseded authentication result cannot save a newer unconfirmed session', async t => {
	const flow = fixture(t);
	await signIn(flow);
	const { owner, cookieFile } = flow;
	const client = owner.alexa;
	const previous = fs.readFileSync(cookieFile);
	const checks = [];
	nativeRemote.checkAuthentication.mock.mockImplementation(done => checks.push(done));
	for (const testGeneration of [2, 3]) {
		client.init({ ...client._options, cookie: { ...client.cookieData, testGeneration } }, () => {});
	}
	assert.equal(checks.length, 2);
	checks[0](true);
	checks[1](null, new Error('offline'));
	assert.ok(previous.equals(fs.readFileSync(cookieFile)));
});

test('a rejected browser check on a running client cannot replace the saved session', async t => {
	const flow = fixture(t);
	await signIn(flow);
	const client = flow.owner.alexa;
	const previous = fs.readFileSync(flow.cookieFile);
	const next = { ...client.cookieData, testGeneration: 2 };
	client.cookie = null;
	t.mock.method(client, 'generateCookie', (email, password, done) => done(null, next));
	// The native client can finish without an error after a fresh browser login.
	nativeRemote.checkAuthentication.mock.mockImplementationOnce(done => done(false));
	await new Promise(resolve => client.init({ ...client._options, cookie: undefined }, resolve));
	assert.ok(previous.equals(fs.readFileSync(flow.cookieFile)));
});

test('an internal sign-in during UI setup cannot flush a pending cookie at READY', async t => {
	const flow = fixture(t);
	await signIn(flow);
	const { owner, cookieFile } = flow;
	const previous = fs.readFileSync(cookieFile);
	const check = Promise.withResolvers();
	owner.buildUiJson = async () => {
		const client = owner.alexa;
		nativeRemote.checkAuthentication.mock.mockImplementationOnce(check.resolve);
		client.init({ ...client._options, cookie: { ...client.cookieData, testGeneration: 2 } }, () => {});
	};
	await owner.initAlexa();
	const finish = await check.promise;
	finish(null, new Error('offline'));
	assert.ok(previous.equals(fs.readFileSync(cookieFile)));
});

test('a late browser reply cannot overwrite a newer successful internal sign-in', async t => {
	const flow = fixture(t);
	await signIn(flow);
	const { owner, cookieFile } = flow;
	const client = owner.alexa;
	const saved = client.cookieData;
	client.cookie = null;
	const browser = Promise.withResolvers();
	t.mock.method(client.alexaCookie, 'generateAlexaCookie', (email, password, options, done) => browser.resolve(done));
	client.init({ ...client._options, cookie: undefined }, () => {});
	const reply = await browser.promise;
	await new Promise(resolve => client.init({ ...client._options, cookie: { ...saved, testGeneration: 3 } }, resolve));
	reply(null, { ...saved, testGeneration: 2 });
	assert.equal(JSON.parse(fs.readFileSync(cookieFile, 'utf8')).testGeneration, 3);
});

test('a late renewal from an older sign-in cannot replace a newer saved session', async t => {
	const flow = fixture(t);
	await signIn(flow);
	const { owner, cookieFile } = flow;
	const client = owner.alexa;
	const saved = client.cookieData;
	const renewal = Promise.withResolvers();
	t.mock.method(client, 'refreshRegistrationExt', (options, done) => renewal.resolve({ options, done }));
	const first = new Promise(resolve => client.init({ ...client._options, cookie: { ...saved, tokenDate: 0 } }, resolve));
	const { options, done } = await renewal.promise;
	await new Promise(resolve => client.init({ ...client._options, cookie: { ...saved, testGeneration: 3 } }, resolve));
	options.formerRegistrationData.testGeneration = 2;
	options.formerRegistrationData.macDms.testGeneration = 2;
	done(null, options.formerRegistrationData);
	await first;
	assert.equal(client.cookieData.macDms.testGeneration, undefined);
	assert.equal(JSON.parse(fs.readFileSync(cookieFile, 'utf8')).testGeneration, 3);
});

test('renewal events cannot make a rejected sign-in eligible for saving', async t => {
	const flow = fixture(t);
	await signIn(flow);
	const { owner, cookieFile } = flow;
	const client = owner.alexa;
	const previous = fs.readFileSync(cookieFile);
	const next = { ...client.cookieData, testGeneration: 2 };
	nativeRemote.checkAuthentication.mock.mockImplementationOnce(done => done(null, new Error('offline')));
	const error = await new Promise(resolve => client.init({ ...client._options, cookie: next }, resolve));
	assert.ok(error);
	for (const state of ['READY', 'UPDATE']) {
		owner.setState(state);
		client.setCookie(next);
		assert.ok(previous.equals(fs.readFileSync(cookieFile)));
	}
	await new Promise(resolve => client.init({ ...client._options, cookie: next }, resolve));
	assert.equal(JSON.parse(fs.readFileSync(cookieFile, 'utf8')).testGeneration, 2);
});

test('a failed native renewal cannot change the active data before its callback', async t => {
	const flow = fixture(t);
	await signIn(flow);
	const client = flow.owner.alexa;
	const current = client.cookieData;
	const previous = fs.readFileSync(flow.cookieFile);
	t.mock.method(client, 'refreshRegistrationExt', (options, done) => {
		options.formerRegistrationData.testGeneration = 2;
		options.formerRegistrationData.macDms.testGeneration = 2;
		done(new Error('offline'));
	});
	t.mock.method(client.auth, 'request', async () => { throw new Error('offline'); });
	await assert.rejects(client.refreshAlexaCookies(), /offline/);
	assert.equal(client.cookieData, current);
	assert.equal(client.cookieData.testGeneration, undefined);
	assert.equal(client.cookieData.macDms.testGeneration, undefined);
	client.emit('cookie');
	assert.ok(previous.equals(fs.readFileSync(flow.cookieFile)));
});

test('overlapping native renewals keep independent working copies until completion', async t => {
	const flow = fixture(t);
	await signIn(flow);
	const client = flow.owner.alexa;
	const previous = fs.readFileSync(flow.cookieFile);
	const attempts = [];
	for (const generation of ['one', 'two']) {
		const held = Promise.withResolvers();
		flow.replies['/auth/token'] = {
			body: {}, headers: { 'set-cookie': [`session-id=${generation}; Path=/`] }, hold: held.resolve,
		};
		const data = structuredClone(client.cookieData);
		const finished = new Promise(resolve => client.refreshRegistrationExt(
			{ ...client._options, formerRegistrationData: data }, resolve));
		attempts.push({ data, finished, resume: await held.promise, generation });
	}
	for (const { data, finished, resume, generation } of attempts.reverse()) {
		resume();
		assert.ok(await finished instanceof Error);
		assert.ok(data.loginCookie.includes(`session-id=${generation}`));
	}
	assert.ok(previous.equals(fs.readFileSync(flow.cookieFile)));
});

test('a late web renewal cannot write or restore the previous sign-in', async t => {
	const flow = fixture(t);
	await signIn(flow);
	const { owner, cookieFile } = flow;
	const client = owner.alexa;
	const web = Promise.withResolvers();
	t.mock.method(client, 'refreshRegistrationExt', (options, done) => done(new Error('offline')));
	t.mock.method(client.auth, 'request', () => new Promise(resolve => web.resolve(resolve)));
	const renewal = client.refreshAlexaCookies();
	const reply = await web.promise;
	const cookie = { ...client.cookieData, testGeneration: 3 };
	await new Promise(resolve => client.init({ ...client._options, cookie }, resolve));
	reply({ statusCode: 200, headers: { 'set-cookie': ['csrf=late'] } });
	await assert.rejects(renewal, /superseded/);
	assert.equal(client.cookieData.testGeneration, 3);
	assert.equal(JSON.parse(fs.readFileSync(cookieFile, 'utf8')).testGeneration, 3);
});

test('a damaged sign-in file fails without logging its contents or starting a proxy', async t => {
	const { owner, cookieFile, requests } = fixture(t);
	const warn = t.mock.method(owner, 'warnCb');
	const message = 'Cannot read saved sign-in. Check File Path or use Fresh Authentication.';
	for (const contents of [
		'{broken', 'null', '[]', '{}', 'true', '"text"',
		...[
			{ loginCookie: true }, { localCookie: 42 }, { loginCookie: ' \t' }, { localCookie: '' },
			{ loginCookie: 'test', localCookie: null }, { localCookie: 'test', loginCookie: [] },
		].map(data => JSON.stringify(data)),
	]) {
		fs.writeFileSync(cookieFile, contents);
		await assert.rejects(owner.initAlexa(), { message });
		assert.deepEqual(owner.state, { code: 'ERROR', message });
		assert.equal(owner.initing, false);
		assert.ok(fs.readFileSync(cookieFile, 'utf8') === contents);
	}
	assert.equal(warn.mock.callCount(), 0);
	assert.equal(proxy.initAmazonProxy.mock.callCount(), 0);
	assert.equal(requests.length, 0);
});

test('an unreadable path does not start a replacement sign-in', async t => {
	const { owner, cookieFile, requests } = fixture(t);
	fs.mkdirSync(cookieFile);
	await assert.rejects(owner.initAlexa(), /Cannot read saved sign-in/);
	assert.equal(owner.state.code, 'ERROR');
	assert.equal(requests.length, 0);
});

test('both legacy cookie fields are supported and explicit input still takes precedence', async t => {
	const { owner, cookieFile } = fixture(t);
	const start = t.mock.method(Remote.prototype, 'initExt', async () => { throw new Error('test boundary'); });
	for (const data of [{ loginCookie: 'test' }, { localCookie: 'test' }]) {
		fs.writeFileSync(cookieFile, JSON.stringify(data));
		await assert.rejects(owner.initAlexa(), /Account initialisation failed/);
		assert.deepEqual(start.mock.calls.at(-1).arguments[0].cookie, data);
	}
	fs.writeFileSync(cookieFile, '{broken');
	const input = { loginCookie: 'explicit' };
	await assert.rejects(owner.initAlexa(input), /Account initialisation failed/);
	assert.deepEqual(start.mock.calls.at(-1).arguments[0].cookie, input);
	assert.equal(start.mock.callCount(), 3);
});

test('whitespace allows first sign-in and Fresh Authentication can replace a damaged file', async t => {
	const flow = fixture(t);
	fs.writeFileSync(flow.cookieFile, ' \n\t');
	await signIn(flow);
	fs.writeFileSync(flow.cookieFile, '{broken');
	const result = await flow.owner.initAlexa(undefined, true);
	assert.equal(flow.owner.state.code, 'READY');
	assert.deepEqual(JSON.parse(fs.readFileSync(flow.cookieFile, 'utf8')), result);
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

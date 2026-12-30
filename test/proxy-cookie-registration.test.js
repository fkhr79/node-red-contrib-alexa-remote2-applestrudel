const assert = require('node:assert/strict');
const { EventEmitter, once } = require('node:events');
const fs = require('node:fs');
const https = require('node:https');
const http2 = require('node:http2');
const { createServer } = require('node:net');
const { mount } = require('./helpers/flow');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { Readable } = require('node:stream');
const { test } = require('node:test');
const proxy = require('alexa-cookie2/lib/proxy');
const Remote = require('../lib/alexa-remote-ext');
const tools = require('../lib/common');
const registerAccount = require('../nodes/alexa-remote-account');

function handoff(complete, { proxyDeviceId }) {
	complete(null, { loginCookie: 'session-id=browser', authorization_code: 'test', verifier: 'test', deviceId: proxyDeviceId || 'test' });
}

// Keep the real registration, response parsing and cookie file handling. Only
// simulate the browser handoff, HTTPS transport and unrelated account services.
function fixture(t, emptyPath, statusCode = 200, account = {}) {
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
	t.mock.method(https, 'request', (options, respond, callback) => {
		// The SPA request uses https.request(url, options, callback).
		if (options instanceof URL) {
			options = { host: options.host, path: options.pathname, method: respond.method };
			respond = callback;
		}
		const { host, path, method } = options;
		const request = new EventEmitter();
		// The cookie library removes Content-Length after the response.
		request.headers = { ...options.headers };
		let posted;
		request.write = t.mock.fn(data => { posted = data; });
		request.end = () => {
			const route = path.split('?')[0];
			requests.push({ host, method, path: route });
			const reply = Array.isArray(replies[route]) ? replies[route].shift() : replies[route];
			assert.ok(reply, `unexpected request: ${route}`);
			if (reply.error) return request.emit('error', reply.error);
			const body = typeof reply.body === 'function' ? reply.body(posted) : reply.body;
			const response = Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []);
			response.statusCode = reply.statusCode ?? 200;
			response.headers = reply.headers ?? {};
			if (reply.hold) return reply.hold.then(() => respond(response));
			respond(response);
		};
		return request;
	});
	t.mock.method(tools, 'portAvailable', async () => {});
	t.mock.method(proxy, 'initAmazonProxy', (options, complete, listening) => {
		listening({ close(done) { done(); } });
		handoff(complete, options);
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
			proxyOwnIp: '127.0.0.1', proxyPort: 3456, ...account,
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

test('a cookie library caller without a supplied device retains the shared store across proxy starts', async t => {
	const dir = fs.mkdtempSync(join(tmpdir(), 'proxy-store-'));
	t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
	const formerDataStorePath = join(dir, 'store.json');
	const start = extra => new Promise(resolve => proxy.initAmazonProxy({
		baseAmazonPage: 'amazon.com', proxyOwnIp: '127.0.0.1', proxyListenBind: '127.0.0.1',
		acceptLanguage: 'en-US', proxyLogLevel: 'silent', proxyPort: 0, formerDataStorePath, ...extra,
	}, assert.fail, server => {
		if (!server) return resolve(false);
		server.close(() => resolve(true));
	}));
	assert.ok(await start());
	const stored = () => JSON.parse(fs.readFileSync(formerDataStorePath, 'utf8'));
	const first = stored();
	assert.ok(first.deviceId && first.frc && first['map-md']);
	assert.ok(await start());
	assert.deepEqual(stored(), first);
	assert.equal(await start({ validateStoredDeviceId: () => false }), false);
	assert.deepEqual(stored(), first);
});

test('Initialise does not replace an unreadable registration with a new installation', async t => {
	const { owner, cookieFile } = fixture(t);
	fs.writeFileSync(cookieFile, '{');
	await assert.rejects(owner.initAlexa(), /Fresh Authentication/);
	assert.equal(proxy.initAmazonProxy.mock.callCount(), 0);
	assert.equal(fs.readFileSync(cookieFile, 'utf8'), '{');
});

test('a rejected device handoff never registers a different client ID', async t => {
	const flow = fixture(t);
	proxy.initAmazonProxy.mock.mockImplementation((options, complete, listening) => {
		listening({ close(done) { done(); } });
		handoff(complete, { proxyDeviceId: 'other' });
	});
	await assert.rejects(flow.owner.initAlexa(), /initialisation failed/);
	assert.deepEqual(flow.requests, []);
	assert.ok(!fs.existsSync(flow.cookieFile));
});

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

function assertDevice(device) {
	assert.match(device.deviceSerial, /^[0-9a-f]{32}$/);
	assert.equal(device.deviceId, Buffer.from(`${device.deviceSerial}#A2IVLV5VM2W81`).toString('hex'));
}

function assertAppForm(call) {
	const form = new URLSearchParams(call.result.write.mock.calls[0].arguments[0]);
	assert.equal(form.get('app_name'), 'Amazon Alexa');
	assert.equal(form.get('app_version'), '2.2.739222.0');
	assert.equal(form.get('di.os.version'), '18.7.8');
	assert.equal(form.get('di.hw.version'), 'iPhone');
	assert.equal(form.get('di.sdk.version'), '6.12.4');
}

test('Initialise reuses the active device without a file; separate accounts get separate devices', async t => {
	const { owner, createAccount } = fixture(t);
	const other = createAccount();
	owner.cookieFile = other.cookieFile = '';
	const [a, b] = await Promise.all([owner.initAlexa(), other.initAlexa()]);
	assertDevice(a);
	assertDevice(b);
	assert.notEqual(a.deviceId, b.deviceId);
	assert.deepEqual(await owner.initAlexa(), a);
	assert.deepEqual(await other.initAlexa(), b);
	assert.equal(proxy.initAmazonProxy.mock.callCount(), 2);
	owner.resetAlexa();
	const again = await owner.initAlexa();
	assert.equal(again.deviceId, a.deviceId);
	assert.equal(again.deviceSerial, a.deviceSerial);
});

test('Initialise keeps a legacy pair even when the browser must open again', async t => {
	const flow = fixture(t);
	const legacy = await signIn(flow);
	legacy.deviceId = Buffer.from(`${'A'.repeat(32)}#A2IVLV5VM2W81`).toString('hex');
	legacy.localCookie = '';
	const result = await flow.owner.initAlexa(legacy);
	assert.equal(proxy.initAmazonProxy.mock.callCount(), 2);
	assert.equal(result.deviceId, legacy.deviceId);
	assert.equal(result.deviceSerial, legacy.deviceSerial);
	delete legacy.deviceId;
	await assert.rejects(flow.owner.initAlexa(legacy), /Fresh Authentication/);
	assert.equal(proxy.initAmazonProxy.mock.callCount(), 2);
	assert.deepEqual(JSON.parse(fs.readFileSync(flow.cookieFile, 'utf8')), result);
});

test('Refresh Cookie renews even a recent cookie without changing the saved device or opening a proxy', async t => {
	const flow = fixture(t);
	const first = await signIn(flow);
	holdNativeRefresh(flow).held.resolve();
	flow.requests.length = 0;
	const result = await flow.owner.refreshAlexa();
	assert.equal(result.accessToken, 'renewed-access');
	assert.equal(result.deviceId, first.deviceId);
	assert.equal(result.deviceSerial, first.deviceSerial);
	assert.deepEqual(JSON.parse(fs.readFileSync(flow.cookieFile, 'utf8')), result);
	assert.equal(proxy.initAmazonProxy.mock.callCount(), 1);
	assert.ok(!flow.requests.some(r => r.path === '/auth/register'));
	for (const call of https.request.mock.calls.filter(c => ['/auth/token', '/ap/exchangetoken/cookies'].includes(c.arguments[0].path))) {
		assertAppForm(call);
	}
	Remote.prototype.checkAuthentication.mock.mockImplementation(callback => callback(false));
	await assert.rejects(flow.owner.refreshAlexa(), /Account refresh failed/);
	assert.equal(proxy.initAmazonProxy.mock.callCount(), 1);
	assert.deepEqual(JSON.parse(fs.readFileSync(flow.cookieFile, 'utf8')), result);
});

test('the mobile profile covers marketplace, notification and saved-device renewal requests', async t => {
	const flow = fixture(t);
	const first = await signIn(flow);
	const client = flow.owner.alexa;
	flow.replies['/api/notifications'] = { body: { notifications: [] } };
	await new Promise((resolve, reject) => client.getUsersMe(err => err ? reject(err) : resolve()));
	await new Promise((resolve, reject) => client.getNotifications(false, err => err ? reject(err) : resolve()));
	const [user, notifications] = https.request.mock.calls.slice(-2);
	assert.equal(user.arguments[0].path, '/api/users/me?platform=ios&version=2.2.739222.0');
	assert.match(notifications.result.headers['User-Agent'], /iPhone OS 18_7_8 .*Version\/18\.7\.8 /);
	const legacy = { ...first, deviceAppName: 'previous', 'map-md': 'old', loginCookie: first.loginCookie + '; map-md=old' };
	legacy.deviceId = Buffer.from(`${'B'.repeat(32)}#A2IVLV5VM2W81`).toString('hex');
	await flow.owner.initAlexa(legacy);
	holdNativeRefresh(flow).held.resolve();
	const result = await flow.owner.refreshAlexa();
	assert.equal(result.deviceAppName, 'Amazon Alexa');
	assert.equal(result.deviceId, legacy.deviceId);
	assert.equal(result.deviceSerial, legacy.deviceSerial);
	assert.equal(legacy['map-md'], 'old');
	const token = https.request.mock.calls.find(c => c.arguments[0].path === '/auth/token');
	assertAppForm(token);
	assert.ok(token.result.headers.Cookie.includes(`map-md=${result['map-md']}`));
	const meta = JSON.parse(Buffer.from(result['map-md'], 'base64'));
	assert.equal(meta.app_identifier.app_version, '2.2.739222.0');
	assert.equal(meta.device_registration_data.software_version, '130050002');
});

test('Refresh Cookie cannot report success on a failed renewal using the old cookie', async t => {
	const flow = fixture(t);
	const first = await signIn(flow);
	flow.replies['/auth/token'] = { statusCode: 401 };
	// Even a rejected SPA request can echo the original CSRF cookie.
	flow.replies['/spa/index.html'] = { statusCode: 401, headers: flow.replies['/api/language'].headers };
	await assert.rejects(flow.owner.refreshAlexa(), /Account refresh failed/);
	assert.equal(flow.requests.at(-1).path, '/spa/index.html');
	assert.equal(proxy.initAmazonProxy.mock.callCount(), 1);
	assert.deepEqual(JSON.parse(fs.readFileSync(flow.cookieFile, 'utf8')), first);
});

test('failed Fresh Authentication cannot overwrite the previous successful sign-in', async t => {
	const flow = fixture(t);
	const saved = await signIn(flow);
	Remote.prototype.updateExt.mock.mockImplementation(() => { throw new Error('device load failed'); });
	await assert.rejects(flow.owner.initAlexa(undefined, true), /initialisation failed/);
	assert.deepEqual(JSON.parse(fs.readFileSync(flow.cookieFile, 'utf8')), saved);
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

function pushTransport(t, expectedBearer) {
	const streams = [];
	if (!expectedBearer) t.mock.method(Remote.prototype, 'updateApiBearerToken', callback => callback(null));
	t.mock.method(http2, 'connect', (url, connected) => {
		const stream = Object.assign(new EventEmitter(), { destroy() { this.destroyed = true; } });
		stream.posts = [];
		stream.httpPings = [];
		stream.httpsCallsAtConnect = https.request.mock.callCount();
		streams.push(stream);
		queueMicrotask(connected);
		return Object.assign(new EventEmitter(), {
			request(headers, options) {
				if (headers[':path'] === '/ping') {
					const ping = Object.assign(new EventEmitter(), {
						headers, options, resume() {}, close() { this.closed = true; },
					});
					stream.httpPings.push(ping);
					return ping;
				}
				if (headers[':method'] === 'POST') {
					const post = Object.assign(new EventEmitter(), {
						headers, end(data) { this.body = data; }, resume() {}, close() { this.closed = true; },
					});
					stream.posts.push(post);
					return post;
				}
				stream.session = this;
				stream.sentHeaders = { ...headers };
				if (expectedBearer) stream.authorized = headers.authorization === `Bearer ${expectedBearer()}`;
				stream.headers = { ...headers };
				return stream;
			},
			destroy() {}, ping(callback) { callback(null); return true; },
		});
	});
	return streams;
}

function replaceRegistration({ replies }) {
	const tokens = replies['/auth/register'].body.response.success.tokens;
	tokens.bearer = { refresh_token: 'replacement-refresh', access_token: 'replacement-access' };
	return tokens.bearer;
}

// Let alexa-remote2 exchange and cache a bearer tied to the submitted refresh token.
function bearerTransport(t, flow) {
	flow.owner.usePushConnection = true;
	const tokens = flow.replies['/auth/register'].body.response.success.tokens;
	flow.replies['/auth/token'] = {
		body: data => ({
			access_token: `api-${new URLSearchParams(data).get('source_token')}`,
			token_type: 'bearer', expires_in: 3600,
		}),
	};
	const streams = pushTransport(t, () => `api-${tokens.bearer.refresh_token}`);
	const exchanges = () => flow.requests.filter(r => r.path === '/auth/token').length;
	return { streams, exchanges, changeRegistration: () => replaceRegistration(flow) };
}

function freshPush(t, account) {
	const flow = fixture(t, undefined, 200, account);
	const { owner, replies } = flow;
	Object.assign(owner, {
		amazonPage: 'amazon.de', acceptLanguage: 'de-DE', userAgent: 'test-browser', alexaServiceHost: 'layla.amazon.de',
		pushDispatchHost: '', autoQueryActivityOnTrigger: true, usePushConnection: true,
	});
	replies['/api/users/me'].body.marketPlaceDomainName = 'www.amazon.de';
	replies['/ap/exchangetoken/cookies'].body.response.tokens.cookies = {
		'.amazon.de': [{ Name: 'session-id', Value: 'local' }],
	};
	replies['/api/endpoints'] = { body: {
		websiteApiUrl: 'https://eu-api-alexa.amazon.de', alexaApiUrl: 'https://api.eu.amazonalexa.com',
		bobDispatchUrl: 'https://eu-bob-dispatch-prod-alexa.amazon.de', awsRegion: 'eu-west-1', retailDomain: 'amazon.de',
	} };
	replies['/api/customer-status'] = { body: {} };
	Remote.prototype.checkAuthentication.mock.restore();
	Remote.prototype.getEndpoints.mock.restore();
	const { streams } = bearerTransport(t, flow);
	return { ...flow, streams };
}

// Snapshot the headers at dispatch and the body of each synthetic request, not the package version
// or the order of header keys. Keep the routes and identity checks readable below.
function fingerprint({ result }) {
	const headers = { ...result.headers };
	const pkg = require('../package.json');
	headers['User-Agent'] = headers['User-Agent'].replace(`${pkg.name}/${pkg.version}`, pkg.name);
	const body = result.write.mock.calls.map(call => call.arguments[0]).join('');
	return require('node:crypto').createHash('sha256')
		.update(JSON.stringify([Object.entries(headers).sort(), body])).digest('hex');
}

function volumeFrame(volumeSetting) {
	const payload = JSON.stringify({ dopplerId: { deviceSerialNumber: 'test-device' }, volumeSetting });
	const resourceMetadata = JSON.stringify({ command: 'PUSH_VOLUME_CHANGE', payload });
	return Buffer.from(JSON.stringify({ directive: { payload: { renderingUpdates: [{ resourceMetadata }] } } }));
}

for (const outcome of ['ready', 'rejected', 'reset']) {
	test(`browser push: events during account setup belong to that sign-in only (${outcome})`, async t => {
		const { owner, streams } = freshPush(t);
		const volumes = mount(t, 'event', owner, { event: 'ws-volume-change' });
		const check = Promise.withResolvers();
		t.mock.method(Remote.prototype, 'checkAuthenticationExt', () => check.promise);
		const signIn = owner.initAlexa(undefined, true);
		await new Promise(setImmediate);
		const [stream] = streams;
		assert.notEqual(owner.state.code, 'READY');
		stream.emit('response', { ':status': 200 });
		stream.emit('data', volumeFrame(34));
		stream.emit('data', volumeFrame(35));
		clearTimeout(owner.alexa.activityUpdateTimeout);
		assert.deepEqual(volumes.sent, [], 'do not expose data before authentication');
		if (outcome === 'reset') owner.resetAlexa();
		check.resolve(outcome !== 'rejected');
		if (outcome === 'ready') {
			await signIn;
			assert.deepEqual(volumes.sent.map(msg => msg.payload.volume), [34, 35]);
		} else {
			await assert.rejects(signIn, /failed|aborted/i);
			assert.deepEqual(volumes.sent, []);
			assert.equal(owner.alexa.listenerCount('ws-volume-change'), 0);
		}
	});
}

test('push readiness: an early ping and real events do not complete the pending PUT or POST', async t => {
	const { owner, streams, replies } = freshPush(t);
	const read = await measure(t, owner);
	const volumes = mount(t, 'event', owner, { event: 'ws-volume-change' });
	const put = Promise.withResolvers();
	replies[capabilities].hold = put.promise;
	t.mock.timers.enable({ apis: ['setInterval'] });
	await owner.initAlexa(undefined, true);
	const client = owner.alexa;
	const connected = t.mock.fn();
	client.on('ws-connect', connected);
	const [stream] = streams;
	stream.emit('response', { ':status': 200 });
	stream.emit('data', Buffer.from('------boundary01\r\n'));
	assert.equal(owner.state.code, 'READY');
	assert.equal(client.isPushConnected(), false);
	const opened = await read('report');
	assert.equal(opened.initialPing, 'ack');
	assert.equal(opened.registrationResult, 'pending');
	assert.equal(opened.connected, false);
	stream.emit('data', volumeFrame(36));
	clearTimeout(client.activityUpdateTimeout);
	assert.deepEqual(volumes.sent.map(msg => msg.payload.volume), [36]);
	await release(put);
	const [post] = stream.posts;
	post.emit('response', { ':status': 204 });
	const waiting = await read('report');
	assert.equal(waiting.registrationResult, 'http-ok');
	assert.equal(waiting.stateSync, 'queued');
	assert.equal(waiting.stateSyncSetEndpoint, 'pending');
	assert.equal(waiting.connected, false);
	assert.equal(connected.mock.callCount(), 0);
	post.emit('end');
	t.mock.timers.tick(180000);
	const ready = await read('stop');
	assert.equal(ready.pingAcks, 2);
	assert.equal(ready.stateSync, 'HTTP 204');
	assert.equal(ready.stateSyncSetEndpoint, 'absent');
	assert.equal(ready.connected, true);
	assert.equal(ready.commands, 1);
	assert.equal(connected.mock.callCount(), 1);
	assert.equal(client.isPushConnected(), true);
	assert.equal(stream.posts.length, 1);
});

test('push readiness: a late state response cannot complete a retry on the same client', async t => {
	const { owner, streams } = freshPush(t);
	const logs = [];
	owner.log = line => logs.push(line);
	t.mock.timers.enable({ apis: ['setTimeout'] });
	await owner.initAlexa(undefined, true);
	const connected = t.mock.fn();
	owner.alexa.on('ws-connect', connected);
	streams[0].emit('response', { ':status': 200 });
	await new Promise(setImmediate);
	const [post] = streams[0].posts;
	post.emit('response', { ':status': 200 });
	post.emit('data', validChange);
	streams[0].emit('close');
	t.mock.timers.tick(1000);
	await new Promise(setImmediate);
	streams[1].emit('response', { ':status': 200 });
	post.emit('end');
	assert.equal(owner.alexa.isPushConnected(), false);
	assert.equal(connected.mock.callCount(), 0);
	streams[1].emit('data', Buffer.from('------boundary01\r\n'));
	assert.equal(connected.mock.callCount(), 1);
	assert.deepEqual(streams.map(s => s.posts.length), [1, 0]);
	const diag = mount(t, 'init', owner, { option: 'pushDiagnostics' });
	await diag.input({ payload: 'start' });
	assert.equal(diag.sent.at(-1).payload.stateSyncSetEndpoint, 'unseen');
	assert.ok(!logs.some(line => line.includes('SetEndpoint: present')));
});

test('state sync: a legacy off value cannot suppress the initial POST after a successful PUT', async t => {
	const { owner, streams, replies } = freshPush(t, { synchronizeState: 'off' });
	const put = Promise.withResolvers();
	replies[capabilities].hold = put.promise;
	await owner.initAlexa(undefined, true);
	const [stream] = streams;
	assert.equal(owner.state.code, 'READY');
	stream.emit('response', { ':status': 200 });
	assert.equal(stream.posts.length, 0);
	put.resolve();
	await new Promise(setImmediate);
	assert.equal(stream.posts.length, 1);
	const [post] = stream.posts;
	assert.equal(post.headers[':path'], '/v20160207/events');
	assert.equal(post.headers[':authority'], stream.headers[':authority']);
	assert.ok(post.headers.authorization === stream.headers.authorization);
	assert.equal(post.headers['user-agent'], stream.headers['user-agent']);
	assert.equal(post.headers.cookie, undefined);
	assert.equal(http2.connect.mock.callCount(), 1);
	post.emit('response', { ':status': 204 });
	post.emit('end');
	assert.equal(owner.alexa.isPushConnected(), true, 'sync completes without waiting for a ping or command');
	stream.emit('response', { ':status': 200 });
	await new Promise(setImmediate);
	assert.equal(stream.posts.length, 1);
	assert.equal(owner.state.code, 'READY');
});

for (const [label, reply] of [
	['rejected', { statusCode: 403 }], ['server error', { statusCode: 500 }],
	['transport error', { error: new Error('offline') }],
	['redirected GET', { statusCode: 302, headers: { location: '/end' } }],
	['unauthenticated PUT', { statusCode: 307, headers: { location: 'https://other.amazonalexa.com/end' } }],
]) {
	test(`state sync: no POST after ${label}`, async t => {
		const { owner, streams, replies, requests } = freshPush(t);
		replies[capabilities] = reply;
		replies['/end'] = { statusCode: 200 };
		await owner.initAlexa(undefined, true);
		streams[0].emit('response', { ':status': 200 });
		await new Promise(setImmediate);
		assert.equal(requests.at(-1).path, reply.headers ? '/end' : capabilities);
		assert.equal(streams[0].posts.length, 0);
		assert.equal(owner.state.code, 'READY');
	});
}

test('state sync: a late PUT cannot post on the old stream or its retry on the same client', async t => {
	const { owner, streams, replies } = freshPush(t);
	const put = Promise.withResolvers();
	replies[capabilities].hold = put.promise;
	t.mock.timers.enable({ apis: ['setTimeout'] });
	await owner.initAlexa(undefined, true);
	streams[0].emit('response', { ':status': 200 });
	streams[0].emit('close');
	t.mock.timers.tick(1000);
	await new Promise(setImmediate);
	streams[1].emit('response', { ':status': 200 });
	await release(put);
	assert.deepEqual(streams.map(s => s.posts.length), [0, 0]);
});

function stateLogs(owner) {
	const logs = [];
	owner.log = line => { if (line.startsWith('SynchronizeState POST: ')) logs.push(line); };
	return logs;
}

const classicHost = 'avs-alexa-13-na.amazon.com';
const newHost = 'test-target.amazonalexa.com';
function setEndpoint(endpoint) {
	return Buffer.from(JSON.stringify({ directive: { header: { namespace: 'System', name: 'SetEndpoint' }, payload: { endpoint } } }));
}

const endpointDirective = setEndpoint('https://private-target.invalid/');
const validChange = setEndpoint(`https://${newHost}`);
const otherDirective = JSON.stringify({ directive: {
	header: { namespace: 'Other', name: 'SetEndpoint' }, payload: JSON.parse(endpointDirective),
} });
const replyType = 'multipart/related; type="application/json"; boundary="evt=42"';
function stateReply(json) {
	return Buffer.from([
		'--evt=42', 'Content-Type: application/octet-stream', '', endpointDirective,
		'--evt=42', 'content-type: application/json; charset=UTF-8', '', json, '--evt=42--', '',
	].join('\r\n'));
}

for (const [label, status, type, body, expected] of [
	['JSON', 200, 'application/json', endpointDirective, 'present'],
	['multipart', 200, replyType, stateReply(endpointDirective), 'present'],
	['second JSON part', 200, replyType, stateReply(`${otherDirective}\r\n--evt=42\r\nContent-Type: application/json\r\n\r\n${endpointDirective}`), 'present'],
	['attachment, nested match and wrong namespace', 200, replyType, stateReply(otherDirective), 'absent'],
	['missing boundary', 200, 'multipart/related', stateReply(endpointDirective), 'unknown'],
	['missing directive header', 200, 'application/json', Buffer.from('{"directive":{"payload":{}}}'), 'unknown'],
	['other System directive', 200, 'application/json', Buffer.from('{"directive":{"header":{"namespace":"System","name":"Other"}}}'), 'absent'],
	['unfinished multipart', 200, replyType, stateReply(endpointDirective).subarray(0, -6), 'unknown'],
	['broken JSON', 200, 'application/json', endpointDirective.subarray(0, -1), 'unknown'],
	['unsupported format', 200, 'text/plain', endpointDirective, 'unknown'],
	['oversize', 200, 'application/json', Buffer.concat([endpointDirective, Buffer.alloc(65536, 32)]), 'unknown'],
	['HTTP error', 403, 'application/json', validChange, 'unknown'],
	['partial response', 206, 'application/json', validChange, 'unknown'],
	['ambiguous destinations', 200, replyType, stateReply(`${validChange}\r\n--evt=42\r\nContent-Type: application/json\r\n\r\n${validChange}`), 'unknown'],
]) {
	test(`state sync: SetEndpoint in ${label} without a usable destination does not switch`, async t => {
		const { owner, streams } = freshPush(t);
		const read = await measure(t, owner);
		const logs = [];
		owner.log = line => logs.push(line);
		await owner.initAlexa(undefined, true);
		streams[0].emit('response', { ':status': 200 });
		await new Promise(setImmediate);
		const [post] = streams[0].posts;
		post.emit('response', { ':status': status, 'content-type': type });
		for (const chunk of [body.subarray(0, 3), body.subarray(3, -9), body.subarray(-9)]) post.emit('data', chunk);
		assert.equal((await read('report')).stateSyncSetEndpoint, 'pending');
		post.emit('end');
		const result = await read('stop');
		assert.equal(result.stateSyncSetEndpoint, expected);
		assert.equal(result.stateSync, `HTTP ${status}`);
		assert.equal(result.connected, status >= 200 && status < 300);
		assert.equal(owner.alexa.cookieData.avsEndpoint, undefined);
		assert.ok(!streams[0].destroyed);
		assert.deepEqual([result.dataChunks, result.parserCalls, result.commands], [0, 0, 0]);
		assert.equal(http2.connect.mock.callCount(), 1);
		assert.equal(streams[0].posts.length, 1);
		assert.ok(logs.includes(`SynchronizeState SetEndpoint: ${expected}`));
		assert.doesNotMatch(JSON.stringify([logs, result]), /private-target|test-target|evt=42|octet-stream/);
	});
}

test('state sync: a timeout cancels only the POST; late responses cannot confirm or retry it', async t => {
	const { owner, streams } = freshPush(t);
	const read = await measure(t, owner);
	const logs = stateLogs(owner);
	t.mock.timers.enable({ apis: ['setTimeout'] });
	await owner.initAlexa(undefined, true);
	const [stream] = streams;
	stream.emit('response', { ':status': 200 });
	await new Promise(setImmediate);
	const [post] = stream.posts;
	post.emit('response', { ':status': 200 }); // headers alone do not complete the POST
	post.emit('data', validChange);
	t.mock.timers.tick(10000);
	assert.equal(post.closed, true);
	post.emit('end');
	assert.equal((await read('stop')).stateSyncSetEndpoint, 'unknown');
	post.emit('error', new Error('not-for-log'));
	stream.emit('data', Buffer.from('------boundary01\r\n'));
	assert.equal(owner.alexa.isPushConnected(), false);
	assert.deepEqual(logs, ['SynchronizeState POST: queued', 'SynchronizeState POST: timeout, result unknown']);
	assert.ok(!stream.destroyed);
	assert.equal(stream.posts.length, 1);
	assert.equal(owner.state.code, 'READY');
});

test('state sync: three fresh logins get separate events, not a saved sign-in or a late acknowledgment', async t => {
	const { owner, streams, replies } = freshPush(t);
	const logs = stateLogs(owner);
	replies[capabilities] = { statusCode: 307, headers: { location: '/end' } };
	replies['/end'] = { statusCode: 200 };
	const ids = new Set();
	for (let i = 0; i < 3; i++) {
		await owner.initAlexa(undefined, true);
		streams[i].emit('response', { ':status': 200 });
		await new Promise(setImmediate);
		const [post] = streams[i].posts;
		const data = await new Response(post.body, { headers: { 'content-type': post.headers['content-type'] } }).formData();
		ids.add(JSON.parse(data.get('metadata')).event.header.messageId);
		if (i === 1) {
			const [late] = streams[0].posts;
			assert.ok(late.closed);
			late.emit('response', { ':status': 204 });
			late.emit('end');
			assert.equal(owner.alexa.isPushConnected(), false);
			post.emit('response', { ':status': 403 });
			post.emit('end');
			streams[i].emit('data', Buffer.from('------boundary01\r\n'));
			assert.equal(owner.alexa.isPushConnected(), false);
		}
	}
	assert.equal(ids.size, 3);
	await owner.initAlexa();
	streams[3].emit('response', { ':status': 200 });
	await new Promise(setImmediate);
	assert.deepEqual(streams.map(s => s.posts.length), [1, 1, 1, 0]);
	assert.deepEqual(logs, ['SynchronizeState POST: queued', 'SynchronizeState POST: queued',
		'SynchronizeState POST: HTTP 403', 'SynchronizeState POST: queued']);
});

test('state sync: renewing the registration during the PUT invalidates the pending snapshot', async t => {
	const { owner, streams, replies } = freshPush(t);
	const put = Promise.withResolvers();
	replies[capabilities].hold = put.promise;
	await owner.initAlexa(undefined, true);
	streams[0].emit('response', { ':status': 200 });
	owner.alexa.cookieData.accessToken = 'renewed-in-place';
	await release(put);
	assert.equal(streams[0].posts.length, 0);
});

for (const completion of ['end', 'timeout']) {
	test(`state sync: renewal during the POST discards the stale result on ${completion}`, async t => {
		const { owner, streams } = freshPush(t);
		const read = await measure(t, owner);
		const logs = [];
		owner.log = line => { if (line.startsWith('SynchronizeState ')) logs.push(line); };
		t.mock.timers.enable({ apis: ['setTimeout'] });
		await owner.initAlexa(undefined, true);
		const [stream] = streams;
		stream.emit('response', { ':status': 200 });
		await new Promise(setImmediate);
		const [post] = stream.posts;
		post.emit('response', { ':status': 200, 'content-type': 'application/json' });
		post.emit('data', validChange);
		assert.equal((await read('report')).stateSyncSetEndpoint, 'pending');
		owner.alexa.cookieData.accessToken = 'renewed-in-place';
		if (completion === 'timeout') t.mock.timers.tick(10000);
		else post.emit('end');
		const result = await read('stop');
		assert.equal(result.stateSyncSetEndpoint, 'unknown');
		assert.equal(result.stateSync, 'result unknown');
		assert.equal(result.connected, false);
		assert.ok(!stream.destroyed);
		assert.deepEqual(logs, ['SynchronizeState POST: queued']);
	});
}

test('state sync: a reset after response headers does not confirm the event or stop push', async t => {
	const { owner, streams } = freshPush(t);
	const read = await measure(t, owner);
	const logs = stateLogs(owner);
	await owner.initAlexa(undefined, true);
	const [stream] = streams;
	stream.emit('response', { ':status': 200 });
	await new Promise(setImmediate);
	const [post] = stream.posts;
	post.emit('response', { ':status': 200 });
	post.emit('data', validChange);
	post.rstCode = http2.constants.NGHTTP2_CANCEL;
	post.emit('end');
	post.emit('close');
	assert.equal((await read('stop')).stateSyncSetEndpoint, 'unknown');
	assert.deepEqual(logs, ['SynchronizeState POST: queued', 'SynchronizeState POST: result unknown']);
	assert.ok(!stream.destroyed);
	assert.equal(stream.posts.length, 1);
});

test('HTTP ping: start before headers, wait five minutes from completion, leave readiness to state and transport', async t => {
	const { owner, streams, requests } = freshPush(t);
	const read = await measure(t, owner);
	t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
	await owner.initAlexa(undefined, true);
	const [stream] = streams;
	const connected = t.mock.fn();
	owner.alexa.on('ws-connect', connected);
	t.mock.timers.tick(9999);
	assert.equal(stream.httpPings.length, 0);
	t.mock.timers.tick(1);
	assert.equal(stream.httpPings.length, 1);
	const [ping] = stream.httpPings;
	assert.equal(ping.headers[':method'], 'GET');
	assert.equal(ping.options.endStream, true);
	for (const key of [':authority', ':scheme', 'authorization', 'user-agent']) {
		assert.ok(ping.headers[key] && ping.headers[key] === stream.sentHeaders[key], key);
	}
	assert.ok(!ping.headers.cookie);
	ping.emit('response', { ':status': 200, 'set-cookie': 'private-cookie' });
	ping.emit('data', Buffer.from('private-body'));
	t.mock.timers.tick(3200);
	const pending = await read('report');
	assert.deepEqual(pending.httpPing, { attempts: 1, successes: 0, result: 'pending' });
	ping.emit('end');
	ping.emit('close');
	assert.equal(pending.httpPing.result, 'pending');
	const first = await read('report');
	assert.deepEqual(first.httpPing, { attempts: 1, successes: 1, result: 'HTTP 200' });
	assert.equal(first.connected, false);
	assert.equal(first.pingCalls, 0);
	assert.equal(first.dataChunks, 0);
	assert.equal(connected.mock.callCount(), 0);
	assert.equal(owner.alexa.isPushConnected(), false);
	stream.emit('response', { ':status': 200 });
	stream.emit('data', Buffer.from('------boundary01\r\n'));
	await new Promise(setImmediate);
	assert.equal(owner.alexa.isPushConnected(), false);
	stream.posts[0].emit('response', { ':status': 204 });
	stream.posts[0].emit('end');
	t.mock.timers.tick(180000);
	assert.equal((await read('report')).pingAcks, 2);
	t.mock.timers.tick(119999);
	assert.equal(stream.httpPings.length, 1);
	t.mock.timers.tick(1);
	assert.equal(stream.httpPings.length, 2);
	const before = requests.length;
	stream.httpPings[1].emit('response', { ':status': 403 });
	stream.httpPings[1].emit('end');
	const next = await read('stop');
	assert.deepEqual(next.httpPing, { attempts: 2, successes: 1, result: 'HTTP 403' });
	assert.equal(next.connected, true);
	assert.equal(next.commands, 0);
	assert.equal(next.pingErrors, 0);
	assert.equal(connected.mock.callCount(), 1);
	assert.equal(requests.length, before);
	assert.equal(streams.length, 1);
	assert.equal(stream.posts.length, 1);
	assert.doesNotMatch(JSON.stringify(next), /private-|Bearer|test-refresh/);
});

test('HTTP ping: timeout closes only the GET, a late end cannot confirm it or move the next attempt', async t => {
	const { owner, streams } = freshPush(t);
	t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
	await owner.initAlexa(undefined, true);
	const [stream] = streams;
	stream.emit('response', { ':status': 200 });
	stream.emit('data', Buffer.from('------boundary01\r\n'));
	await new Promise(setImmediate);
	stream.posts[0].emit('response', { ':status': 204 });
	stream.posts[0].emit('end');
	t.mock.timers.tick(10000);
	const [ping] = stream.httpPings;
	assert.ok(ping, 'runs without diagnostics');
	ping.emit('response', { ':status': 204 });
	t.mock.timers.tick(14999);
	assert.ok(!ping.closed);
	t.mock.timers.tick(1);
	assert.equal(ping.closed, true);
	t.mock.timers.tick(1000);
	ping.emit('end');
	ping.emit('error', new Error('private-error'));
	const diag = mount(t, 'init', owner, { option: 'pushDiagnostics' });
	await diag.input({ payload: 'start' });
	assert.deepEqual(diag.sent.at(-1).payload.httpPing, { attempts: 1, successes: 0, result: 'timeout' });
	t.mock.timers.tick(298999);
	assert.equal(stream.httpPings.length, 1);
	t.mock.timers.tick(1);
	assert.equal(stream.httpPings.length, 2);
	stream.httpPings[1].emit('error', new Error('private-error'));
	await diag.input({ payload: 'stop' });
	assert.deepEqual(diag.sent.at(-1).payload.httpPing, { attempts: 2, successes: 0, result: 'error' });
	assert.equal(owner.alexa.isPushConnected(), true);
	assert.equal(streams.length, 1);
});

test('HTTP ping: retry owns its timer, and reset cancels the active GET even without a close event', async t => {
	const { owner, streams } = freshPush(t);
	t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
	await owner.initAlexa(undefined, true);
	const [first] = streams;
	first.emit('response', { ':status': 200 });
	await new Promise(setImmediate);
	t.mock.timers.tick(10000);
	const [old] = first.httpPings;
	assert.ok(old);
	first.emit('close');
	assert.equal(old.closed, true);
	t.mock.timers.tick(1000);
	await new Promise(setImmediate);
	const retry = streams[1];
	retry.emit('response', { ':status': 200 });
	old.emit('response', { ':status': 204 });
	old.emit('end');
	t.mock.timers.tick(9999);
	assert.equal(retry.httpPings.length, 0);
	t.mock.timers.tick(1);
	assert.equal(retry.httpPings.length, 1);
	const [current] = retry.httpPings;
	current.emit('response', { ':status': 204 });
	current.emit('end');
	assert.equal(owner.alexa.isPushConnected(), false);
	retry.emit('data', Buffer.from('------boundary01\r\n'));
	assert.equal(owner.alexa.isPushConnected(), true);
	t.mock.timers.tick(300000);
	assert.equal(retry.httpPings.length, 2);
	owner.resetAlexa();
	assert.equal(retry.httpPings[1].closed, true);
	retry.httpPings[1].emit('error', new Error('private-error'));
	t.mock.timers.tick(305000);
	assert.deepEqual(streams.map(s => s.httpPings.length), [1, 2]);
});

test('HTTP ping: rejected downchannel cancels the GET before the 403 refresh completes', async t => {
	const { owner, streams, replies } = freshPush(t);
	t.mock.timers.enable({ apis: ['setTimeout'] });
	await owner.initAlexa(undefined, true);
	const hold = Promise.withResolvers();
	replies['/auth/token'].hold = hold.promise;
	t.mock.timers.tick(10000);
	const [stream] = streams;
	stream.emit('response', { ':status': 403 });
	assert.equal(stream.httpPings[0].closed, true);
	assert.ok(!stream.destroyed);
	await release(hold);
	assert.ok(stream.destroyed);
});

test('HTTP ping: saved sign-in replaces the first timer and GOAWAY cancels the next request', async t => {
	const { owner, streams } = freshPush(t);
	t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
	await owner.initAlexa(undefined, true);
	t.mock.timers.tick(6000);
	await owner.initAlexa();
	const saved = streams[1];
	saved.emit('response', { ':status': 200 });
	saved.emit('data', Buffer.from('------boundary01\r\n'));
	t.mock.timers.tick(9999);
	assert.deepEqual(streams.map(s => s.httpPings.length), [0, 0]);
	t.mock.timers.tick(1);
	assert.equal(saved.httpPings.length, 1);
	assert.equal(saved.posts.length, 0);
	saved.session.emit('goaway');
	assert.equal(saved.httpPings[0].closed, true);
	t.mock.timers.tick(310000);
	assert.deepEqual(streams.map(s => s.httpPings.length), [0, 1]);
});

test('state sync and HTTP ping: one multipart idle snapshot shares a local HTTP/2 session with working push', { timeout: 5000 }, async t => {
	const connect = http2.connect;
	const { owner } = freshPush(t);
	const server = http2.createServer();
	const calls = [], completed = Promise.withResolvers();
	let down, body = '';
	server.on('stream', (stream, headers) => {
		calls.push(headers);
		if (headers[':path'] === '/ping') {
			stream.respond({ ':status': 204 });
			stream.end();
			return;
		}
		if (headers[':method'] === 'GET') {
			down = stream;
			stream.respond({ ':status': 200 });
			return;
		}
		stream.setEncoding('utf8');
		stream.on('data', chunk => { body += chunk; });
		stream.on('end', () => {
			stream.respond({ ':status': 200, 'content-type': replyType });
			stream.end(stateReply(endpointDirective));
		});
	});
	server.listen(0, '127.0.0.1');
	t.after(() => server.close());
	await once(server, 'listening');
	http2.connect.mock.mockImplementation((url, connected) => connect(`http://127.0.0.1:${server.address().port}`, connected));
	owner.log = line => { if (line === 'SynchronizeState POST: HTTP 200') completed.resolve(); };
	const volumes = mount(t, 'event', owner, { event: 'ws-volume-change' });
	t.mock.timers.enable({ apis: ['setTimeout'] });
	await owner.initAlexa(undefined, true);
	await completed.promise;
	assert.equal(owner.alexa.isPushConnected(), true);
	assert.equal(http2.connect.mock.callCount(), 1);
	assert.deepEqual(calls.map(h => `${h[':method']} ${h[':path']}`), ['GET /v20160207/directives', 'POST /v20160207/events']);
	const [get, post] = calls;
	assert.equal(get[':authority'], classicHost);
	assert.ok(get.authorization && post.authorization === get.authorization);
	assert.equal(post[':authority'], get[':authority']);
	assert.equal(Number(post['content-length']), Buffer.byteLength(body));
	const form = await new Response(body, { headers: { 'content-type': post['content-type'] } }).formData();
	assert.deepEqual([...form.keys()], ['metadata']);
	const { context, event } = JSON.parse(form.get('metadata'));
	assert.match(event.header.messageId, /^[0-9a-f-]{36}$/);
	assert.deepEqual(event, { header: { namespace: 'System', name: 'SynchronizeState', messageId: event.header.messageId }, payload: {} });
	const state = Object.fromEntries(context.map(({ header, payload }) => [`${header.namespace}.${header.name}`, payload]));
	assert.deepEqual(state, {
		'Speaker.VolumeState': { volume: 50, muted: false },
		'AudioPlayer.PlaybackState': { token: '', offsetInMilliseconds: 0, playerActivity: 'IDLE' },
		'SpeechSynthesizer.SpeechState': { token: '', offsetInMilliseconds: 0, playerActivity: 'FINISHED' },
		'Alexa.Display.Window.WindowState': { defaultWindowId: 'app_window', instances: [
			{ id: 'app_window', templateId: 'app_window_template', token: '',
				configuration: { interactionMode: 'mobile_mode', sizeConfigurationId: 'fullscreen' } },
		] },
	});
	const session = owner.alexa.alexahttp2Push.client;
	const request = t.mock.method(session, 'request');
	t.mock.timers.tick(10000);
	assert.equal(request.mock.callCount(), 1);
	await once(request.mock.calls[0].result, 'end');
	assert.equal(calls.length, 3);
	assert.equal(calls[2][':path'], '/ping');
	assert.equal(calls[2][':method'], 'GET');
	assert.ok(calls[2].authorization === get.authorization);
	assert.equal(calls[2][':authority'], get[':authority']);
	assert.equal(http2.connect.mock.callCount(), 1);
	const diag = mount(t, 'init', owner, { option: 'pushDiagnostics' });
	await diag.input({ payload: 'start' });
	assert.equal(diag.sent.at(-1).payload.stateSyncSetEndpoint, 'present');
	assert.deepEqual(diag.sent.at(-1).payload.httpPing, { attempts: 1, successes: 1, result: 'HTTP 204' });
	await diag.input({ payload: 'stop' });
	const received = once(owner.alexa, 'ws-volume-change');
	const payload = JSON.stringify({ dopplerId: { deviceSerialNumber: 'test-device' }, volumeSetting: 41 });
	const resourceMetadata = JSON.stringify({ command: 'PUSH_VOLUME_CHANGE', payload });
	down.write('------boundary01\r\n' + JSON.stringify({ directive: { payload: { renderingUpdates: [{ resourceMetadata }] } } }));
	await received;
	clearTimeout(owner.alexa.activityUpdateTimeout);
	assert.deepEqual(volumes.sent.map(msg => msg.payload.volume), [41]);
});

function checkTarget(streams, i, host) {
	assert.equal(http2.connect.mock.calls[i].arguments[0], `https://${host}`);
	assert.equal(streams[i].headers[':authority'], host);
	assert.equal(streams[i].headers[':path'], '/v20160207/directives');
}

function channelLog(owner) {
	const events = [];
	owner.log = line => {
		if (line.startsWith('Push channel ')) events.push(JSON.parse(line.slice('Push channel '.length)));
	};
	return events;
}

test('channel log: GET and POST decisions, actual destination and readiness remain distinct without a measurement', async t => {
	const { owner, streams } = freshPush(t);
	const events = channelLog(owner);
	t.mock.timers.enable({ apis: ['setTimeout'] });
	await owner.initAlexa(undefined, true);
	const first = streams[0];
	first.emit('response', { ':status': 200 });
	await new Promise(setImmediate);
	first.emit('data', endpointDirective);
	first.emit('data', setEndpoint(`https://${classicHost}/private-path`));
	const [post] = first.posts;
	post.emit('response', { ':status': 200, 'content-type': 'application/json' });
	post.emit('data', setEndpoint(`https://${newHost}/private-path?secret`));
	post.emit('end');
	const history = () => events.map(e => [e.event, e.host, e.source ?? e.status]);
	assert.deepEqual(history().slice(0, 3), [
		['selected', classicHost, 'default'], ['GET', classicHost, undefined], ['response', classicHost, 200],
	]);
	assert.deepEqual(events.filter(e => e.event === 'SetEndpoint').map(e => [e.source, e.decision, e.host, e.target]), [
		['GET', 'invalid', classicHost, null], ['GET', 'unchanged', classicHost, classicHost], ['POST', 'accepted', classicHost, newHost],
	]);
	assert.ok(events.every(e => e.attempt === events[0].attempt && e.host === classicHost));
	t.mock.timers.tick(1000);
	await new Promise(setImmediate);
	const second = streams[1];
	second.emit('response', { ':status': 200 });
	assert.equal(events.some(e => e.event === 'ready'), false);
	second.posts[0].emit('response', { ':status': 204 });
	second.posts[0].emit('end');
	assert.deepEqual(history().slice(-4), [
		['selected', newHost, 'stored'], ['GET', newHost, undefined], ['response', newHost, 200], ['ready', newHost, undefined],
	]);
	assert.notEqual(events.at(-1).attempt, events[0].attempt);
	const region = mount(t, 'init', owner, { option: 'regionalDiagnostics' });
	await region.input({});
	assert.equal(region.sent.at(-1).payload.detected.pushHost, newHost);
	assert.doesNotMatch(JSON.stringify(events), /private-|secret|Bearer|accessToken|deviceSerial/);
});

test('push history: one window follows an actual move and preserves separate stream counters', async t => {
	const { owner, streams } = freshPush(t);
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const read = await measure(t, owner);
	await owner.initAlexa(undefined, true);
	const [old] = streams;
	old.emit('response', { ':status': 200 });
	await new Promise(setImmediate);
	old.posts[0].emit('response', { ':status': 204 });
	old.posts[0].emit('end');
	old.emit('data', validChange);
	const before = await read();
	assert.equal(before.pushHost, classicHost);
	assert.equal(before.dataBytes, validChange.length);
	t.mock.timers.tick(1000);
	await new Promise(setImmediate);
	const next = streams[1];
	next.emit('response', { ':status': 200 });
	next.posts[0].emit('response', { ':status': 204 });
	next.posts[0].emit('end');
	old.emit('data', volumeFrame(15));
	next.emit('data', volumeFrame(30));
	const now = await read();
	assert.equal(now.status, 'running');
	assert.equal(now.pushHost, newHost);
	assert.notEqual(now.connectionAttempt, before.connectionAttempt);
	assert.equal(now.dataBytes, volumeFrame(30).length);
	assert.equal(now.commands, 1);
	assert.equal(now.registrationAttempts, 0);
	assert.equal(now.previousAttempts.length, 1);
	assert.equal(now.previousAttempts[0].connectionAttempt, before.connectionAttempt);
	assert.equal(now.previousAttempts[0].dataBytes, validChange.length);
	assert.equal(now.previousAttempts[0].registrationAttempts, 1);
	now.previousAttempts[0].httpStatus = 999;
	assert.equal((await read('stop')).previousAttempts[0].httpStatus, 200);
});

test('traffic: a capability redirect cannot enter a second measurement on the same stream', async t => {
	const { owner, streams, replies, requests } = freshPush(t);
	const first = Promise.withResolvers();
	replies[capabilities] = { statusCode: 307, headers: { location: '/second' }, hold: first.promise };
	replies['/second'] = { statusCode: 204 };
	const events = trafficLog(owner);
	const read = await measure(t, owner);
	await owner.initAlexa(undefined, true);
	streams[0].emit('response', { ':status': 200 });
	assert.ok(events.some(e => e.operation === 'capabilities'));
	await read('stop');
	await read('start');
	events.length = 0;
	await release(first);
	assert.ok(requests.some(r => r.path === '/second'));
	assert.ok(!events.some(e => e.operation === 'capabilities'));
	assert.equal((await read('stop')).registrationAttempts, 0);
});

test('traffic: only an actual token exchange is counted, including forced renewal after a 403', async t => {
	const { owner, streams, requests } = freshPush(t);
	const events = trafficLog(owner);
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const read = await measure(t, owner);
	await owner.initAlexa(undefined, true);
	const first = await read();
	streams[0].emit('response', { ':status': 403 });
	await new Promise(setImmediate);
	t.mock.timers.tick(1000);
	await new Promise(setImmediate);
	const next = await read('stop');
	const tokens = events.filter(e => e.operation === 'token' && e.phase === 'end');
	assert.equal(requests.filter(r => r.path === '/auth/token').length, 2);
	assert.equal(tokens.length, 2);
	assert.ok(tokens.every(e => e.attempt === first.connectionAttempt && e.status === 200 && e.method === 'POST' && e.host === 'api.amazon.de' && e.sentBytes > 0 && e.receivedBytes > 0));
	assert.notEqual(first.connectionAttempt, next.connectionAttempt);
	assert.doesNotMatch(JSON.stringify(tokens), /access_token|test-refresh|Bearer|api-test/);
});

test('traffic: a forced token POST outlives the rejected stream', async t => {
	const { owner, streams, replies } = freshPush(t);
	const events = trafficLog(owner);
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const read = await measure(t, owner);
	await owner.initAlexa(undefined, true);
	const first = await read();
	const hold = Promise.withResolvers();
	replies['/auth/token'].hold = hold.promise;
	events.length = 0;
	streams[0].emit('response', { ':status': 403 });
	streams[0].emit('end');
	assert.equal((await read()).status, 'disconnected');
	await release(hold);
	const rows = events.filter(e => e.operation === 'token');
	assert.equal(rows.at(-1).phase, 'end');
	assert.equal(rows.at(-1).status, 200);
	assert.ok(rows.at(-1).receivedBytes > 0);
	assert.ok(rows.every(e => e.attempt === first.connectionAttempt && e.request === rows[0].request));
	await read('stop');
});

test('traffic: stopping the measurement detaches even an outstanding forced token POST', async t => {
	const { owner, streams, replies } = freshPush(t);
	const events = trafficLog(owner);
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const read = await measure(t, owner);
	await owner.initAlexa(undefined, true);
	const hold = Promise.withResolvers();
	replies['/auth/token'].hold = hold.promise;
	events.length = 0;
	streams[0].emit('response', { ':status': 403 });
	streams[0].emit('end');
	assert.equal((await read('stop')).status, 'stopped');
	assert.equal(events.filter(e => e.operation === 'token').at(-1).phase, 'detached');
	events.length = 0;
	await release(hold);
	assert.deepEqual(events, []);
});

function trafficLog(owner) {
	const events = [];
	owner.log = line => {
		if (line.startsWith('Push traffic ')) events.push(JSON.parse(line.slice('Push traffic '.length)));
	};
	return events;
}

test('traffic: selected account, methods, destinations, byte counts, response types and outcomes only', async t => {
	const { owner, streams, replies } = freshPush(t);
	replies[capabilities] = { statusCode: 307, headers: { location: '/private-hop' } };
	replies['/private-hop'] = { statusCode: 308, headers: { location: '/private-redirect' } };
	replies['/private-redirect'] = { statusCode: 200, body: { value: 'private-response' } };
	const events = trafficLog(owner);
	t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
	const read = await measure(t, owner);
	await owner.initAlexa(undefined, true);
	const [stream] = streams;
	stream.emit('response', { ':status': 200, 'content-type': 'multipart/related; boundary=private-boundary', 'set-cookie': 'private-cookie' });
	stream.emit('data', Buffer.from('------boundary01\r\n'));
	await new Promise(setImmediate);
	const [post] = stream.posts;
	post.emit('response', { ':status': 403, 'content-encoding': 'gzip', 'x-other': 'private' });
	post.emit('data', Buffer.from('private-body'));
	post.emit('end');
	t.mock.timers.tick(10000);
	const [ping] = stream.httpPings;
	ping.emit('response', { ':status': 204 });
	ping.emit('end');
	const active = await read();
	assert.ok(events.some(e => e.operation === 'directives' && e.phase === 'response' && e.type === 'multipart'));
	assert.ok(events.some(e => e.operation === 'directives' && e.phase === 'data' && e.receivedBytes === 18));
	assert.ok(events.some(e => e.operation === 'transport' && e.phase === 'ack'));
	const complete = events.filter(e => e.phase === 'end' && e.operation !== 'token').sort((a, b) => a.request - b.request);
	assert.deepEqual(complete.map(e => [e.operation, e.method, e.host, e.status]), [
		['capabilities', 'PUT', 'api.amazonalexa.com', 307], ['capabilities', 'PUT', 'api.amazonalexa.com', 308],
		['capabilities', 'PUT', 'api.amazonalexa.com', 200], ['state', 'POST', classicHost, 403], ['ping', 'GET', classicHost, 204],
	]);
	assert.ok(complete[0].sentBytes > 0);
	assert.equal(complete[1].sentBytes, complete[0].sentBytes);
	assert.equal(complete[2].sentBytes, complete[0].sentBytes);
	assert.equal(complete[2].receivedBytes, Buffer.byteLength(JSON.stringify(replies['/private-redirect'].body)));
	assert.equal(complete[3].sentBytes, Buffer.byteLength(post.body));
	assert.equal(complete[3].receivedBytes, 12);
	assert.equal(complete[3].encoding, 'gzip');
	assert.equal(complete[4].sentBytes, 0);
	assert.equal(complete[4].receivedBytes, 0);
	assert.ok(events.every(e => e.attempt === active.connectionAttempt && Number.isInteger(e.request) && e.elapsedMs >= 0));
	assert.doesNotMatch(JSON.stringify(events), /private|test-access|test-refresh|authorization|deviceSerial|boundary01/i);
	await read('stop');
	const total = events.length;
	stream.emit('data', Buffer.from('---'));
	t.mock.timers.tick(300000);
	assert.equal(events.length, total);
});

test('traffic: transport timeouts and cancellation are terminal; stopped replies cannot cross windows', async t => {
	const { owner, streams } = freshPush(t);
	const events = trafficLog(owner);
	t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
	const read = await measure(t, owner);
	await owner.initAlexa(undefined, true);
	streams[0].emit('response', { ':status': 200 });
	streams[0].emit('data', Buffer.from('------boundary01\r\n'));
	await new Promise(setImmediate);
	t.mock.timers.tick(10000);
	assert.equal(events.filter(e => e.operation === 'state' && e.phase === 'timeout').length, 1);
	t.mock.timers.tick(15000);
	assert.equal(events.filter(e => e.operation === 'ping' && e.phase === 'timeout').length, 1);
	t.mock.timers.tick(300000);
	const late = streams[0].httpPings[1];
	await read('stop');
	await read('start');
	const total = events.length;
	late.emit('response', { ':status': 204 });
	late.emit('end');
	assert.equal(events.length, total);
	t.mock.timers.tick(300000);
	streams[0].session.emit('goaway');
	assert.ok(events.some(e => e.operation === 'ping' && e.phase === 'cancelled'));
});

test('traffic: redirected GET, withheld authority and transport errors are visible without private details', async t => {
	const { owner, streams, replies } = freshPush(t);
	replies[capabilities] = { statusCode: 302, headers: { location: 'https://private.invalid/private-location' } };
	replies['/private-location'] = { error: new Error('private-error') };
	const events = trafficLog(owner);
	await measure(t, owner);
	await owner.initAlexa(undefined, true);
	streams[0].emit('response', { ':status': 200 });
	await new Promise(setImmediate);
	const error = events.find(e => e.phase === 'error');
	assert.equal(error?.host, 'other');
	assert.equal(error.method, 'GET');
	assert.equal(error.sentBytes, 0);
	assert.equal(error.status, null);
	assert.doesNotMatch(JSON.stringify(events), /private/i);
});

test('traffic: renewal PUT is not a browser registration and a stopped measurement leaves a summary', async t => {
	const flow = await refreshFixture(t);
	const { owner, client } = flow;
	const rows = [];
	owner.log = line => { if (/^Push (traffic|summary) /.test(line)) rows.push(line); };
	const diag = mount(t, 'init', owner, { option: 'pushDiagnostics' });
	await diag.input({ payload: 'start' });
	const { held } = holdNativeRefresh(flow);
	const refresh = client.refreshAlexaCookies();
	await release(held);
	await refresh;
	await diag.input({ payload: 'stop' });
	const result = diag.sent.at(-1).payload;
	assert.equal(result.registrationAttempts, 0);
	const records = rows.map(row => JSON.parse(row.slice(row.indexOf('{'))));
	assert.ok(records.some(e => e.operation === 'renewal' && e.method === 'PUT' && e.status === 204 && e.attempt === null));
	assert.equal(records.at(-1).status, 'stopped');
	assert.equal(records.at(-1).connectionAttempt, result.connectionAttempt);
	assert.doesNotMatch(JSON.stringify(rows), /test-access|renewed-access|test-refresh|session-id|private|Bearer/i);
});

test('classic push: a regional BOB assignment never selects the opening GET or its retry', async t => {
	const { owner, streams, replies } = freshPush(t);
	replies['/api/endpoints'].body = { bobDispatchUrl: 'https://bob-dispatch-prod-eu.amazon.com' };
	t.mock.timers.enable({ apis: ['setTimeout'] });
	await owner.initAlexa(undefined, true);
	checkTarget(streams, 0, classicHost);
	streams[0].emit('response', { ':status': 503 });
	t.mock.timers.tick(1000);
	await new Promise(setImmediate);
	checkTarget(streams, 1, classicHost);
});

test('classic push: complete state reply moves the channel, not the PUT; only the new sync connects', async t => {
	const { owner, streams, requests, cookieFile } = freshPush(t);
	t.mock.timers.enable({ apis: ['setTimeout'] });
	await owner.initAlexa(undefined, true);
	const ready = t.mock.fn();
	owner.alexa.on('ws-connect', ready);
	const [old] = streams;
	old.emit('response', { ':status': 200 });
	await new Promise(setImmediate);
	const [post] = old.posts;
	post.emit('response', { ':status': 200, 'content-type': replyType });
	post.emit('data', stateReply(setEndpoint(`https://${newHost}:443/ignored?omit`)));
	assert.ok(!old.destroyed);
	post.emit('end');
	assert.equal(ready.mock.callCount(), 0);
	assert.ok(old.destroyed);
	t.mock.timers.tick(1000);
	await new Promise(setImmediate);
	checkTarget(streams, 1, newHost);
	const next = streams[1];
	assert.equal(next.posts.length, 0);
	next.emit('response', { ':status': 200 });
	next.emit('data', Buffer.from('------boundary01\r\n'));
	old.emit('data', setEndpoint(`https://${classicHost}`));
	old.emit('close');
	assert.equal(ready.mock.callCount(), 0);
	assert.equal(next.posts.length, 1);
	assert.equal(next.posts[0].headers[':authority'], newHost);
	assert.equal(next.posts[0].headers[':path'], '/v20160207/events');
	assert.equal(requests.filter(r => r.path === capabilities).length, 1);
	next.posts[0].emit('response', { ':status': 204 });
	next.posts[0].emit('end');
	assert.equal(ready.mock.callCount(), 1);
	t.mock.timers.tick(10000);
	assert.equal(next.httpPings[0].headers[':authority'], newHost);
	assert.doesNotMatch(fs.readFileSync(cookieFile, 'utf8'), /ignored\?omit/);
	await owner.initAlexa();
	checkTarget(streams, 2, newHost);
	await owner.initAlexa(undefined, true);
	checkTarget(streams, 3, classicHost);
});

test('classic push: only an accepted, current channel can move; a late POST cannot move it back', async t => {
	const { owner, streams } = freshPush(t);
	t.mock.timers.enable({ apis: ['setTimeout'] });
	await owner.initAlexa(undefined, true);
	const [old] = streams;
	const target = setEndpoint(`https://${newHost}:8443`);
	old.emit('data', target);
	assert.ok(!old.destroyed);
	old.emit('response', { ':status': 200 });
	await new Promise(setImmediate);
	const [post] = old.posts;
	const events = t.mock.fn();
	owner.alexa.on('command', events);
	old.emit('data', Buffer.concat([target, volumeFrame(15)]));
	assert.ok(old.destroyed);
	assert.equal(events.mock.callCount(), 0);
	post.emit('response', { ':status': 200 });
	post.emit('data', setEndpoint(`https://${classicHost}`));
	post.emit('end');
	t.mock.timers.tick(1000);
	await new Promise(setImmediate);
	checkTarget(streams, 1, newHost + ':8443');
	streams[1].emit('response', { ':status': 200 });
	streams[1].emit('data', validChange); // no port supplied: keep the current one
	assert.ok(!streams[1].destroyed);
	assert.equal(owner.alexa.isPushConnected(), false);
});

test('classic push: same origin, unsafe targets and V3 do not change the channel', async t => {
	const { owner, streams } = freshPush(t);
	await owner.initAlexa(undefined, true);
	const [stream] = streams;
	stream.emit('response', { ':status': 200 });
	await new Promise(setImmediate);
	const [post] = stream.posts;
	post.emit('response', { ':status': 200 });
	post.emit('data', setEndpoint(`https://${classicHost.toUpperCase()}:443/`));
	post.emit('end');
	assert.equal(owner.alexa.isPushConnected(), true);
	for (const value of [`http://${newHost}`, `https://${newHost}.invalid`, `https://user@${newHost}`,
		'https://eu-bob-dispatch-prod-alexa.amazon.de', 'https://notamazon.com', 'https://amazon.com',
		`https://${newHost}:65536`, `https://${newHost}:0`, `//${newHost}`, null, [`https://${newHost}`]]) {
		stream.emit('data', setEndpoint(value));
	}
	stream.emit('data', Buffer.from(JSON.stringify({ directive: {
		header: { namespace: 'Alexa.ApiGateway', name: 'SetGateway' }, payload: { gateway: `https://${newHost}` },
	} })));
	assert.ok(!stream.destroyed);
	assert.equal(owner.alexa.cookieData.avsEndpoint, undefined);
});

test('classic push: a directive during the capability PUT waits for it, then syncs only the new channel', async t => {
	const { owner, streams, replies, requests } = freshPush(t);
	const put = Promise.withResolvers();
	replies[capabilities].hold = put.promise;
	t.mock.timers.enable({ apis: ['setTimeout'] });
	await owner.initAlexa(undefined, true);
	const [old] = streams;
	old.emit('response', { ':status': 200 });
	old.emit('data', setEndpoint(`https://${newHost}`));
	assert.ok(!old.destroyed);
	await release(put);
	assert.ok(old.destroyed);
	assert.equal(old.posts.length, 0);
	t.mock.timers.tick(1000);
	await new Promise(setImmediate);
	checkTarget(streams, 1, newHost);
	streams[1].emit('response', { ':status': 200 });
	assert.equal(streams[1].posts.length, 1);
	assert.equal(requests.filter(r => r.path === capabilities).length, 1);
});

test('classic push: only the JSON part of a live multipart stream can change the endpoint', async t => {
	const { owner, streams } = freshPush(t);
	await owner.initAlexa(undefined, true);
	const [stream] = streams;
	stream.emit('response', { ':status': 200, 'content-type': replyType });
	await new Promise(setImmediate);
	const [post] = stream.posts;
	post.emit('response', { ':status': 204 });
	post.emit('end');
	const bytes = setEndpoint(`https://${newHost}`);
	stream.emit('data', Buffer.from('--evt=42\r\nContent-Type: application/octet-stream\r\n\r\n'));
	stream.emit('data', bytes);
	assert.ok(!stream.destroyed);
	stream.emit('data', Buffer.from('\r\n--evt=42\r\nContent-Type: appli'));
	stream.emit('data', Buffer.from('cation/json; charset=utf-8\r\n\r\n'));
	stream.emit('data', bytes.subarray(0, -3));
	assert.ok(!stream.destroyed);
	stream.emit('data', bytes.subarray(-3));
	assert.ok(stream.destroyed);
	assert.equal(owner.alexa.cookieData.avsEndpoint, `https://${newHost}`);
});

test('classic push: HTTP/2 moves GET and POST together and delivers volume on the new session', { timeout: 5000 }, async t => {
	const connect = http2.connect;
	const { owner, requests } = freshPush(t);
	const server = http2.createServer();
	const calls = [], peers = new Set();
	let down;
	server.on('stream', (stream, headers) => {
		peers.add(stream.session);
		calls.push([peers.size, headers[':authority'], headers[':method'], headers[':path']]);
		if (headers[':method'] === 'GET') {
			down = stream;
			stream.respond({ ':status': 200 });
			return;
		}
		stream.on('end', () => {
			if (peers.size === 1) {
				stream.respond({ ':status': 200, 'content-type': replyType });
				stream.end(stateReply(setEndpoint(`https://${newHost}`)));
			} else {
				stream.respond({ ':status': 204 });
				stream.end();
			}
		});
		stream.resume();
	});
	server.listen(0, '127.0.0.1');
	t.after(() => server.close());
	await once(server, 'listening');
	http2.connect.mock.mockImplementation((url, connected) => connect(`http://127.0.0.1:${server.address().port}`, connected));
	const volumes = mount(t, 'event', owner, { event: 'ws-volume-change' });
	await owner.initAlexa(undefined, true);
	await once(owner.alexa, 'ws-connect');
	assert.deepEqual(http2.connect.mock.calls.map(c => c.arguments[0]), [`https://${classicHost}`, `https://${newHost}`]);
	assert.deepEqual(calls, [
		[1, classicHost, 'GET', '/v20160207/directives'], [1, classicHost, 'POST', '/v20160207/events'],
		[2, newHost, 'GET', '/v20160207/directives'], [2, newHost, 'POST', '/v20160207/events'],
	]);
	assert.equal(requests.filter(r => r.path === capabilities).length, 1);
	const received = once(owner.alexa, 'ws-volume-change');
	down.write(volumeFrame(41));
	await received;
	clearTimeout(owner.alexa.activityUpdateTimeout);
	assert.deepEqual(volumes.sent.map(msg => msg.payload.volume), [41]);
});

test('classic push: an explicit user host remains pinned', async t => {
	const { owner, streams } = freshPush(t);
	owner.pushDispatchHost = 'bob-dispatch-prod-eu.amazon.com';
	await owner.initAlexa(undefined, true);
	checkTarget(streams, 0, owner.pushDispatchHost);
	streams[0].emit('response', { ':status': 200 });
	await new Promise(setImmediate);
	const [post] = streams[0].posts;
	post.emit('response', { ':status': 200 });
	post.emit('data', setEndpoint(`https://${newHost}`));
	post.emit('end');
	assert.ok(!streams[0].destroyed);
	assert.equal(owner.alexa.cookieData.avsEndpoint, undefined);
});

test('browser push: fresh sign-in binds one device to the stream before READY and delivers volume changes', async t => {
	const { owner, streams, replies } = freshPush(t);
	const read = await measure(t, owner);
	const volumes = mount(t, 'event', owner, { event: 'ws-volume-change' });
	const connects = mount(t, 'event', owner, { event: 'ws-connect' });
	const ready = Promise.withResolvers();
	Remote.prototype.updateExt.mock.mockImplementation(() => ready.promise);
	const put = Promise.withResolvers();
	replies[capabilities].hold = put.promise;
	const random = t.mock.method(require('node:crypto'), 'randomBytes', size => {
		assert.equal(proxy.initAmazonProxy.mock.callCount(), 0, 'choose the serial before opening the browser');
		return Buffer.alloc(size, 0xff);
	});
	const signIn = owner.initAlexa(undefined, true);
	await new Promise(setImmediate);
	const routes = () => https.request.mock.calls.map(({ arguments: [o] }) => `${o.method} ${o.host}${o.path}`);
	assert.deepEqual(routes(), [
		'POST api.amazon.com/auth/register',
		'GET alexa.amazon.com/api/users/me?platform=ios&version=2.2.739222.0',
		'POST www.amazon.de/ap/exchangetoken/cookies',
		'GET alexa.amazon.de/api/language',
		'GET layla.amazon.de/api/customer-status',
		'GET layla.amazon.de/api/endpoints',
		'POST api.amazon.de/auth/token',
		'GET eu-api-alexa.amazon.de/api/customer-status',
	]);
	const [stream] = streams;
	assert.equal(stream.httpsCallsAtConnect, 7, 'open the stream immediately after the bearer exchange');
	const host = classicHost;
	assert.equal(http2.connect.mock.calls[0].arguments[0], `https://${host}`);
	assert.deepEqual(stream.headers, {
		':method': 'GET', ':path': '/v20160207/directives', ':authority': host, ':scheme': 'https',
		authorization: 'Bearer api-test-refresh', 'accept-encoding': 'gzip', 'user-agent': 'AmazonWebView/Amazon Alexa/2.2.739222.0/iOS/18.7.8/iPhone',
	});
	assert.notEqual(owner.state.code, 'READY');
	stream.emit('response', { ':status': 200 });
	assert.equal(routes().at(-1), `PUT api.amazonalexa.com${capabilities}`);
	const regional = mount(t, 'init', owner, { option: 'regionalDiagnostics' });
	await regional.input({});
	assert.equal(regional.sent[0].payload.detected.pushHost, host);
	assert.equal(regional.sent[0].payload.configured.pushHost, null);
	assert.equal((await read('report')).registrationResult, 'pending');
	stream.emit('data', Buffer.from('------boundary01\r\n'));
	put.resolve();
	await new Promise(setImmediate);
	const idle = await read('report');
	assert.equal(idle.initialPing, 'ack');
	assert.equal(idle.parserCalls, 0);
	assert.equal(idle.registrationFinalStatus, 204);
	assert.equal(stream.posts.length, 1, 'Events alone includes the initial state');
	stream.posts[0].emit('response', { ':status': 200 });
	stream.posts[0].emit('end');
	assert.equal(owner.alexa.isPushConnected(), true);
	assert.notEqual(owner.state.code, 'READY');
	assert.deepEqual(connects.sent, []);
	ready.resolve();
	const device = await signIn;
	assert.equal(owner.state.code, 'READY');
	assert.deepEqual(connects.sent, [{ payload: undefined }]);

	const expected = [40, 41, 40, 41];
	for (const volumeSetting of expected) stream.emit('data', volumeFrame(volumeSetting));
	clearTimeout(owner.alexa.activityUpdateTimeout);
	const end = await read('stop');
	assert.deepEqual(volumes.sent.map(msg => msg.payload.volume), expected);
	assert.equal(end.commands, 4);
	assert.equal(end.volumeSends, 4);
	assert.equal(end.registrationAttempts, 1);
	assert.equal(streams.length, 1);
	const calls = https.request.mock.calls;
	assert.equal(calls.length, 9);
	const registration = JSON.parse(calls[0].result.write.mock.calls[0].arguments[0]);
	assertDevice(device);
	assert.deepEqual(registration.registration_data, {
		domain: 'DeviceLegacy', app_name: 'Amazon Alexa', app_version: '2.2.739222.0',
		device_type: 'A2IVLV5VM2W81', device_model: 'iPhone', device_serial: device.deviceSerial,
		device_name: "%FIRST_NAME%'s%DUPE_STRATEGY_1ST%Amazon Alexa", os_version: '18.7.8', software_version: '130050002',
	});
	assert.equal(registration.auth_data.client_domain, 'DeviceLegacy');
	assertAppForm(calls[2]);
	assertAppForm(calls[6]);
	assert.equal(calls[0].result.headers['User-Agent'], stream.headers['user-agent']);
	assert.equal(calls.at(-1).result.headers['User-Agent'], stream.headers['user-agent']);
	assert.match(calls[4].result.headers['User-Agent'], /PitanguiBridge\/2\.2\.739222\.0-.*SOFTWARE=18\.7\.8/);
	assert.equal(registration.registration_data.device_serial, device.deviceSerial);
	assert.equal(device.deviceId, registration.auth_data.client_id);
	assert.equal(device.deviceSerial, 'ff'.repeat(16));
	assert.deepEqual(random.mock.calls.map(call => call.arguments[0]), [16]);
	const last = calls.at(-1);
	assert.equal(last.arguments[0].headers.authorization, 'Bearer test-access');
	assert.equal(JSON.parse(last.result.write.mock.calls[0].arguments[0]).capabilities.length, 33);
	assert.deepEqual(calls.map(fingerprint), [
		'4d270c22782f1568919cca661def045d76645b82ae174aea15143f7264f24374', // /auth/register
		'98e62fbd7ad73d4ce335427af0424e5b81301025e4cd063bd4db2ae5f231710c', // /api/users/me
		'15a38012706021edd6acb7062c7f6d2144ce606832b293f2784b9cdb0b9b0525', // /ap/exchangetoken/cookies
		'7da6735e92a88ac25bdfb98db415f39e6a3ad9b5cee62afeda21be7e8bb1572a', // /api/language
		'c8d78debe76f520e6c22803b8359a239d543e9f3f07b6e9e4d57390fad2011ba', // /api/customer-status
		'c8d78debe76f520e6c22803b8359a239d543e9f3f07b6e9e4d57390fad2011ba', // /api/endpoints
		'23de41654e0289496aaaef07a22738edf018650a33a0a63ec8ad7b69eda6337c', // /auth/token
		'c8d78debe76f520e6c22803b8359a239d543e9f3f07b6e9e4d57390fad2011ba', // /api/customer-status
		'a9a844de3d35fce8d102b6060c9246e418359f8fee790fe520e7fe1349e2fcd5', // /v1/devices/@self/capabilities
	]);
});

test('browser push: two success callbacks during registration produce one sign-in and one PUT after READY', async t => {
	const { owner, streams, requests, replies } = freshPush(t);
	const registered = Promise.withResolvers();
	replies['/auth/register'].hold = registered.promise;
	proxy.initAmazonProxy.mock.mockImplementation((options, complete, listening) => {
		listening({ close(done) { done(); } });
		handoff(complete, options);
		handoff(complete, options);
	});
	const signIn = owner.initAlexa(undefined, true);
	await new Promise(setImmediate);
	assert.deepEqual(requests.map(r => r.path), ['/auth/register']);
	registered.resolve();
	await signIn;
	assert.equal(owner.state.code, 'READY');
	assert.equal(streams.length, 1);
	assert.equal(requests.some(r => r.path === capabilities), false);
	streams[0].emit('response', { ':status': 200 });
	assert.deepEqual(requests.filter(r => r.method === 'PUT').map(r => r.path), [capabilities]);
});

// Run the actual Fresh node and browser proxy on loopback. Only the upstream
// sign-in page is local; subsequent HTTPS and HTTP/2 calls use the fixture.
test('browser push: redirects register the new device once without using the shared store', async t => {
	const http = require('node:http');
	const open = proxy.initAmazonProxy;
	const { owner, cookieFile, replies, requests, streams } = freshPush(t);
	const fresh = mount(t, 'init', owner, { option: 'fresh' });
	const start = t.mock.method(owner, 'initAlexa');
	const store = join(require('node:path').dirname(cookieFile), 'app.json');
	const app = { storeVersion: 4, deviceId: 'test-app', frc: 'test-context', 'map-md': 'test-metadata' };
	fs.writeFileSync(store, JSON.stringify(app));
	const host = '127.0.0.1';
	const listening = Promise.withResolvers();
	proxy.initAmazonProxy.mock.mockImplementation((options, complete, listen) => {
		Object.assign(options, { proxyListenBind: host, proxyPort: 0, formerDataStorePath: store });
		open(options, complete, server => {
			listen(server);
			listening.resolve(server);
		});
	});
	const pages = [];
	const site = http.createServer((req, res) => {
		pages.push(new URL(req.url, `https://${req.headers.host}`));
		res.writeHead(302, {
			location: 'https://www.amazon.com/ap/maplanding?openid.oa2.authorization_code=test',
			'set-cookie': ['session-id=browser; Secure; HttpOnly; Path=/'],
		});
		res.end();
	});
	t.after(() => new Promise(done => site.close(done)));
	site.listen(0, host);
	await once(site, 'listening');
	const registered = Promise.withResolvers();
	replies['/auth/register'].hold = registered.promise;
	await fresh.input({});
	const signIn = start.mock.calls[0].result;
	const server = await Promise.race([listening.promise, signIn]);
	assert.equal(owner.state.code, 'WAIT_PROXY');
	const port = server.address().port;
	for (let i = 0; i < 2; i++) {
		https.request.mock.mockImplementationOnce(options => {
			assert.ok(options.path.startsWith('/ap/signin?'));
			return http.request({ host, port: site.address().port, path: options.path, headers: options.headers });
		});
		const headers = { cookie: `frc=${app.frc}; map-md=${app['map-md']}` };
		const [res] = await once(http.get({ host, port, headers, agent: false }), 'response');
		res.resume();
		assert.equal(res.statusCode, 302);
		assert.equal(res.headers.location, `http://${host}:${port}/cookie-success`);
		if (i) assert.ok(!res.headers['set-cookie'], 'a repeated redirect must not restore browser cookies');
	}
	assert.equal(pages.length, 2);
	assert.equal(pages[0].href, pages[1].href);
	assert.equal(pages[0].origin, 'https://www.amazon.com');
	const params = pages[0].searchParams;
	assert.notEqual(params.get('openid.oa2.client_id'), `device:${app.deviceId}`);
	assert.equal(params.get('openid.oa2.code_challenge_method'), 'S256');
	assert.deepEqual(requests.map(r => r.path), ['/auth/register']);
	const registration = https.request.mock.calls.find(call => call.arguments[0].path === '/auth/register');
	const body = JSON.parse(registration.result.write.mock.calls[0].arguments[0]);
	assert.equal(params.get('openid.oa2.client_id'), `device:${body.auth_data.client_id}`);
	assert.equal(body.auth_data.authorization_code, 'test');
	assert.ok(body.user_context_map.frc && body.user_context_map.frc !== app.frc);
	assert.equal(params.get('openid.oa2.code_challenge'),
		require('node:crypto').createHash('sha256').update(body.auth_data.code_verifier).digest('base64url'));
	registered.resolve();
	await signIn;
	assert.deepEqual(fresh.errors, []);
	assert.equal(fresh.sent.length, 1);
	assert.equal(fresh.sent[0].payload.deviceSerial, body.registration_data.device_serial);
	assertDevice(fresh.sent[0].payload);
	assert.equal(fresh.sent[0].payload.deviceId, body.auth_data.client_id);
	const meta = JSON.parse(Buffer.from(fresh.sent[0].payload['map-md'], 'base64'));
	assert.equal(meta.device_registration_data.software_version, '130050002');
	assert.deepEqual(meta.app_identifier, { app_version: '2.2.739222.0', bundle_id: 'com.amazon.echo' });
	assert.deepEqual(JSON.parse(fs.readFileSync(store, 'utf8')), app);
	assert.equal(streams.length, 1);
	streams[0].emit('response', { ':status': 200 });
	assert.deepEqual(requests.filter(r => r.method === 'PUT').map(r => r.path), [capabilities]);
});

test('an unavailable push adapter reports a safe sign-in error without sending requests', t => {
	const flow = fixture(t);
	const client = flow.owner.alexa;
	client._options = { proxyOnly: true, usePushConnection: true };
	t.mock.method(require('../lib/push-registration'), 'createCookie', () => { throw new Error('private-error'); });
	const errors = [];
	client.generateCookie(undefined, undefined, error => errors.push(error.message));
	assert.deepEqual(errors, ['Cannot prepare push registration with alexa-cookie2.']);
	assert.deepEqual(flow.requests, []);
});

async function assertDeferredRegistration({ owner, requests }, streams) {
	const puts = () => requests.filter(r => r.path === capabilities);
	assert.deepEqual(puts(), [], 'registration ran before the push response');
	streams[0].emit('response', { ':status': 200 });
	assert.deepEqual(puts(), [{ host: 'api.amazonalexa.com', method: 'PUT', path: capabilities }]);
	owner.alexa.initPushConnection();
	await new Promise(setImmediate);
	streams[1].emit('response', { ':status': 200 });
	assert.equal(puts().length, 1);
}

test('a fresh proxy sign-in registers once, only after the current push stream returns 200', async t => {
	const flow = fixture(t);
	const streams = pushTransport(t);
	flow.owner.usePushConnection = true;
	await signIn(flow);
	await assertDeferredRegistration(flow, streams);
});

function cookieFallback(t) {
	const flow = fixture(t);
	const streams = pushTransport(t);
	flow.owner.usePushConnection = true;
	flow.owner.authMethod = 'cookie';
	flow.owner.credentials = { cookie: 'session-id=incomplete' };
	return { ...flow, streams };
}

test('Cookie authentication falling back to browser sign-in waits for the push stream', async t => {
	const flow = cookieFallback(t);
	await flow.owner.initAlexa();
	assert.ok(flow.states.includes('INIT_COOKIE'));
	assert.ok(flow.states.includes('WAIT_PROXY'));
	assert.equal(flow.owner.state.code, 'READY');
	assert.equal(fs.existsSync(flow.cookieFile), false);
	await assertDeferredRegistration(flow, flow.streams);
});

test('Cookie authentication keeps the browser device across Initialise and Reset, but not Fresh', async t => {
	const { owner, cookieFile } = cookieFallback(t);
	fs.writeFileSync(cookieFile, 'unrelated file');
	const first = await owner.initAlexa();
	assertDevice(first);
	const again = await owner.initAlexa();
	assert.equal(proxy.initAmazonProxy.mock.callCount(), 1);
	assert.ok(again.deviceId === first.deviceId && again.deviceSerial === first.deviceSerial);
	owner.resetAlexa();
	const reset = await owner.initAlexa();
	assert.equal(proxy.initAmazonProxy.mock.callCount(), 2);
	assert.ok(reset.deviceId === first.deviceId && reset.deviceSerial === first.deviceSerial);
	const fresh = await owner.initAlexa(undefined, true);
	assert.equal(proxy.initAmazonProxy.mock.callCount(), 3);
	assert.ok(fresh.deviceId !== first.deviceId && fresh.deviceSerial !== first.deviceSerial);
	assert.equal(fs.readFileSync(cookieFile, 'utf8'), 'unrelated file');
});

test('Cookie authentication renews the active browser registration without a browser or file', async t => {
	const flow = cookieFallback(t);
	const { owner, cookieFile, replies } = flow;
	const first = await owner.initAlexa();
	holdNativeRefresh(flow).held.resolve();
	const result = await owner.refreshAlexa();
	assert.equal(proxy.initAmazonProxy.mock.callCount(), 1);
	assert.ok(result.accessToken === 'renewed-access');
	assert.ok(result.deviceId === first.deviceId && result.deviceSerial === first.deviceSerial);
	replies['/auth/token'] = { statusCode: 401 };
	replies['/spa/index.html'] = { statusCode: 401 };
	await assert.rejects(owner.refreshAlexa(), /Account refresh failed/);
	assert.equal(proxy.initAmazonProxy.mock.callCount(), 1);
	assert.equal(fs.existsSync(cookieFile), false);
});

const devices = '/api/devices-v2/device';
function device401({ replies }) {
	replies[devices] = [{ statusCode: 401 }, { body: { devices: [] } }];
	replies['/auth/token'] = { statusCode: 401, body: {} };
	replies['/spa/index.html'] = { headers: { 'set-cookie': ['csrf=renewed; Path=/'] } };
}

test('a device 401 followed by SPA cookie recovery preserves the pending browser registration', async t => {
	const flow = fixture(t);
	const streams = pushTransport(t);
	flow.owner.usePushConnection = true;
	Remote.prototype.updateExt.mock.mockImplementationOnce(Remote.prototype.initDevicesExt);
	device401(flow);

	const data = await flow.owner.initAlexa();
	assert.ok(flow.states.includes('WAIT_PROXY'));
	assert.equal(flow.owner.state.code, 'READY');
	assert.equal(data.csrf, 'renewed');
	assertDevice(data);
	assert.equal(data.deviceId, proxy.initAmazonProxy.mock.calls[0].arguments[0].proxyDeviceId);
	assert.deepEqual(flow.requests.slice(-4).map(r => r.path), [devices, '/auth/token', '/spa/index.html', devices]);
	await assertDeferredRegistration(flow, streams);
});

async function refreshFixture(t) {
	const flow = fixture(t);
	const streams = pushTransport(t);
	flow.owner.usePushConnection = true;
	const first = await signIn(flow);
	device401(flow);
	const puts = () => flow.requests.filter(r => r.path === capabilities).length;
	return { ...flow, client: flow.owner.alexa, streams, puts, first };
}

test('a device 401 after another browser sign-in refreshes the new registration, not the previous SPA result', async t => {
	const flow = await refreshFixture(t);
	const { client, replies, puts, streams } = flow;
	await client.getDevicesPromise();
	assert.equal(client.csrf, 'renewed');
	assert.ok(JSON.parse(fs.readFileSync(flow.cookieFile, 'utf8')).csrf === client.csrf);

	const replacement = replaceRegistration(flow);
	await signInAgain(client);
	device401(flow);
	let usedCurrent;
	replies['/auth/token'].body = data => {
		usedCurrent = new URLSearchParams(data).get('source_token') === replacement.refresh_token;
		return {};
	};
	await client.getDevicesPromise();
	assert.equal(puts(), 0);
	streams[1].emit('response', { ':status': 200 });
	assert.equal(puts(), 1);
	assert.ok(usedCurrent && client.cookieData.refreshToken === replacement.refresh_token);
});

for (const stage of ['device 401', 'SPA refresh success', 'SPA refresh failure']) {
	test(`a late ${stage} cannot replace a new sign-in or retry its old device request`, async t => {
		const flow = await refreshFixture(t);
		const { client, requests, replies, puts, streams } = flow;
		const held = Promise.withResolvers();
		const path = stage === 'device 401' ? devices : '/spa/index.html';
		const reply = path === devices ? replies[devices][0] : replies[path];
		reply.hold = held.promise;
		if (stage === 'SPA refresh failure') delete reply.headers;
		const pending = client.getDevicesPromise().then(() => 'retried', () => 'failed');
		await new Promise(setImmediate);
		assert.equal(requests.at(-1).path, path);
		replaceRegistration(flow);
		await signInAgain(client);
		const before = requests.length;
		const current = client.cookieData;
		const events = t.mock.fn();
		client.on('cookie', events);
		await release(held);
		assert.ok(client.cookieData === current && client._options.formerRegistrationData === current);
		assert.equal(events.mock.callCount(), 0);
		assert.equal(await pending, 'failed');
		assert.equal(requests.length, before);
		assert.equal(puts(), 0);
		streams[1].emit('response', { ':status': 200 });
		assert.equal(puts(), 1);
	});
}

test('Events off rejects a late 401 from a device request started during browser sign-in', async t => {
	const flow = fixture(t);
	const first = await signIn(flow);
	const { owner: { alexa: client }, requests, replies } = flow;
	device401(flow);
	const replacement = replaceRegistration(flow);
	const login = Promise.withResolvers(), device = Promise.withResolvers();
	replies['/auth/register'].hold = login.promise;
	replies[devices][0].hold = device.promise;
	// Keep the old cookie in use until the browser supplies its replacement.
	client.generateCookie(undefined, undefined, (err, data) => { if (!err) client.setCookie(data); });
	assert.equal(requests.at(-1).path, '/auth/register');
	const pending = client.getDevicesPromise().then(() => 'retried', error => error.message);
	assert.equal(requests.at(-1).path, devices);
	assert.ok(https.request.mock.calls.at(-1).arguments[0].headers.Cookie === first.localCookie);

	await release(login);
	const current = client.cookieData;
	assert.ok(current.refreshToken === replacement.refresh_token);
	const before = requests.length;
	await release(device);
	assert.deepEqual({
		result: await pending, current: client.cookieData === current,
		requests: requests.slice(before).map(r => r.path),
	}, { result: '401 Unauthorized', current: true, requests: [] });
});

test('regional: a successful device reply from the previous sign-in cannot confirm the new region', async t => {
	const realRequest = https.request;
	const flow = fixture(t);
	await signIn(flow);
	const client = flow.owner.alexa;
	const regional = mount(t, 'init', flow.owner, { option: 'regionalDiagnostics' });
	const login = Promise.withResolvers();
	replaceRegistration(flow);
	flow.replies['/auth/register'].hold = login.promise;
	client.generateCookie(undefined, undefined, (err, data) => { if (!err) client.setCookie(data); });
	assert.equal(flow.requests.at(-1).path, '/auth/register');

	// This request still uses the previous login. Build a real ClientRequest
	// but hold it at the agent so it cannot open a socket.
	let held;
	t.mock.method(https.globalAgent, 'addRequest', request => { held = request; });
	https.request.mock.mockImplementationOnce(realRequest);
	const previous = client.cookieData;
	const pending = client.getDevicesPromise();
	assert.equal(held.path.split('?')[0], devices);
	await release(login);
	assert.ok(client.cookieData !== previous);
	const reply = Object.assign(Readable.from([Buffer.from('{"devices":[]}')]), { headers: {}, statusCode: 200 });
	held.emit('response', reply);
	assert.deepEqual(await pending, { devices: [] });
	await regional.input({});
	assert.equal(regional.sent[0].payload.verification.deviceQuery, 'unseen');
	assert.equal(regional.sent[0].payload.detected.serviceHost, null);
});

test('a routine refresh started during browser sign-in cannot restore the previous registration', async t => {
	const flow = await refreshFixture(t);
	const { client, requests, replies, first, puts, streams } = flow;
	const login = Promise.withResolvers(), spa = Promise.withResolvers();
	const replacement = replaceRegistration(flow);
	replies['/auth/register'].hold = login.promise;
	replies['/spa/index.html'].hold = spa.promise;
	replies['/api/customer-status'] = { body: {} };
	replies['/api/behaviors/preview'] = { body: { success: true } };
	await signInAgain(client);
	assert.equal(requests.at(-1).path, '/auth/register');
	assert.ok(client.cookieData.refreshToken === first.refreshToken);
	const pending = client.sendSequenceNodeExt({}, true).then(() => 'sent', () => 'failed');
	await new Promise(setImmediate);
	assert.equal(requests.at(-1).path, '/spa/index.html');

	await release(login);
	const current = client.cookieData;
	assert.ok(current.refreshToken === replacement.refresh_token);
	const before = requests.length;
	await release(spa);
	assert.equal(puts(), 0);
	streams[1].emit('response', { ':status': 200 });
	assert.deepEqual({
		current: client.cookieData === current && client._options.formerRegistrationData === current,
		routine: await pending,
		requests: requests.slice(before).map(r => `${r.method} ${r.path}`),
	}, { current: true, routine: 'failed', requests: [`PUT ${capabilities}`] });
});

function holdNativeRefresh({ replies }) {
	replies['/auth/token'] = { body: { access_token: 'renewed-access' } };
	const exchange = replies['/ap/exchangetoken/cookies'];
	const cookies = exchange.body.response.tokens.cookies;
	cookies['.amazon.com'] = cookies['.amazon.co.uk'];
	const held = Promise.withResolvers();
	exchange.hold = held.promise; // after token mutation, before the native PUT
	return { held, exchange };
}

test('classic push: renewal cannot roll back a move accepted after it copied the registration', async t => {
	t.mock.timers.enable({ apis: ['setTimeout'] });
	const flow = await refreshFixture(t);
	const { client, requests, streams, cookieFile } = flow;
	streams[0].emit('response', { ':status': 200 });
	await new Promise(setImmediate);
	const { held } = holdNativeRefresh(flow);
	const renewal = client.refreshAlexaCookies();
	await new Promise(setImmediate);
	assert.equal(requests.at(-1).path, '/ap/exchangetoken/cookies');
	streams[0].emit('data', validChange);
	assert.equal(client.cookieData.avsEndpoint, `https://${newHost}`);
	await release(held);
	await renewal;
	assert.ok(client.cookieData.accessToken === 'renewed-access');
	assert.equal(client.cookieData.avsEndpoint, `https://${newHost}`);
	const saved = JSON.parse(fs.readFileSync(cookieFile, 'utf8'));
	assert.equal(saved.avsEndpoint, `https://${newHost}`);
	assert.equal(saved.avsSyncPending, saved.avsEndpoint);
	t.mock.timers.tick(1000);
	await new Promise(setImmediate);
	checkTarget(streams, 1, newHost);
});

test('classic push: replacement clients must complete the pending sync on the new target exactly once', async t => {
	const { owner, streams, requests } = freshPush(t);
	t.mock.timers.enable({ apis: ['setTimeout'] });
	await owner.initAlexa(undefined, true);
	const client = owner.alexa;
	streams[0].emit('response', { ':status': 200 });
	await new Promise(setImmediate);
	const [post] = streams[0].posts;
	post.emit('response', { ':status': 200 });
	post.emit('data', validChange);
	post.emit('end');
	async function replace(i) {
		client.initPushConnection();
		await new Promise(setImmediate);
		checkTarget(streams, i, newHost);
		streams[i].emit('response', { ':status': 200 });
		streams[i].emit('data', Buffer.from('------boundary01\r\n'));
		return streams[i].posts;
	}
	const [stale] = await replace(1);
	assert.equal(client.isPushConnected(), false);
	assert.equal(stale.headers[':authority'], newHost);
	const [failed] = await replace(2);
	stale.emit('response', { ':status': 204 });
	stale.emit('end');
	failed.emit('response', { ':status': 503 });
	failed.emit('end');
	assert.equal(client.isPushConnected(), false);
	const [current] = await replace(3);
	assert.equal(client.isPushConnected(), false);
	current.emit('response', { ':status': 204 });
	current.emit('end');
	assert.equal(client.isPushConnected(), true);
	assert.equal((await replace(4)).length, 0);
	assert.equal(client.isPushConnected(), true);
	assert.equal(requests.filter(r => r.path === capabilities).length, 1);
});

test('parallel native refreshes share one registration for the same sign-in', async t => {
	const flow = await refreshFixture(t);
	const { client, requests, replies, puts } = flow;
	const { held, exchange } = holdNativeRefresh(flow);
	const applied = [];
	client.on('cookie', () => applied.push(client.cookieData.accessToken === 'renewed-access' ? 'first' : 'second'));
	const first = client.refreshAlexaCookies();
	await new Promise(setImmediate);
	assert.equal(requests.at(-1).path, '/ap/exchangetoken/cookies');
	delete exchange.hold;
	replies['/auth/token'].body.access_token = 'second-access';
	const second = client.refreshAlexaCookies().then(() => client.cookieData);
	await new Promise(setImmediate);
	const early = puts();
	await release(held);
	const [, received] = await Promise.all([first, second]);
	assert.deepEqual({ early, applied, shared: received === client.cookieData, puts: puts() },
		{ early: 0, applied: ['first'], shared: true, puts: 1 });

	// Neither success nor failure may pin the completed refresh to this sign-in.
	device401(flow);
	delete replies['/spa/index.html'].headers;
	await assert.rejects(client.refreshAlexaCookies(), /No Alexa cookies received/);
	replies['/auth/token'] = { body: { access_token: 'next-access' } };
	await client.refreshAlexaCookies();
	assert.ok(client.cookieData.accessToken === 'next-access');
});

test('a late native refresh cannot mutate the live cookie or send its own PUT for a replacement sign-in', async t => {
	const flow = await refreshFixture(t);
	const { client, requests, first, puts, streams } = flow;
	const { held, exchange } = holdNativeRefresh(flow);
	const pending = client.getDevicesPromise().then(() => 'retried', () => 'failed');
	await new Promise(setImmediate);
	assert.equal(requests.at(-1).path, '/ap/exchangetoken/cookies');
	assert.ok(client.cookieData.accessToken === first.accessToken);
	delete exchange.hold;
	replaceRegistration(flow);
	await signInAgain(client);
	const current = structuredClone(client.cookieData);
	const events = t.mock.fn();
	client.on('cookie', events);
	const next = holdNativeRefresh(flow);
	const renewal = client.refreshAlexaCookies();
	await release(held);
	assert.equal(await pending, 'failed');
	assert.equal(puts(), 0);
	assert.equal(events.mock.callCount(), 0);
	assert.deepEqual(client.cookieData, current);
	assert.ok(!requests.some(r => r.path === '/spa/index.html'));
	streams[1].emit('response', { ':status': 200 });
	assert.equal(puts(), 1);

	// The old refresh must neither block nor clear the replacement sign-in's renewal.
	const joined = client.refreshAlexaCookies();
	await release(next.held);
	await Promise.all([renewal, joined]);
	assert.equal(puts(), 2);
	assert.equal(client.cookieData.accessToken, 'renewed-access');
});

test('a late v9 customer-status 401 cannot restart init or send the previous device request', async t => {
	const flow = await refreshFixture(t);
	const { client, requests, replies, streams, puts } = flow;
	Remote.prototype.checkAuthentication.mock.restore();
	client.lastAuthCheck = 0;
	const held = Promise.withResolvers();
	replies['/api/customer-status'] = { statusCode: 401, hold: held.promise };
	replies[devices] = { body: { devices: [] } };
	const results = [];
	client.getDevices(err => results.push(err instanceof Error ? 'failed' : 'sent'));
	await new Promise(setImmediate);
	assert.equal(requests.at(-1).path, '/api/customer-status');

	replies['/api/customer-status'] = { body: {} };
	const replacement = replaceRegistration(flow);
	await signInAgain(client);
	assert.ok(client.cookieData.refreshToken === replacement.refresh_token);
	assert.equal(streams.length, 2);
	const before = requests.length;
	const init = t.mock.method(client, 'init');
	await release(held);
	assert.deepEqual({
		results, inits: init.mock.callCount(), streams: streams.length,
		requests: requests.slice(before).map(r => r.path),
	}, { results: ['failed'], inits: 0, streams: 2, requests: [] });
	assert.equal(puts(), 0);
	streams[1].emit('response', { ':status': 200 });
	assert.equal(puts(), 1);
});

test('a late v9 refresh fails the original device callback once without continuing the old init', async t => {
	const { client, requests, replies, streams, puts } = await refreshFixture(t);
	Remote.prototype.checkAuthentication.mock.restore();
	client.lastAuthCheck = client.cookieData.tokenDate = 0;
	const held = Promise.withResolvers();
	replies['/api/customer-status'] = { statusCode: 401 };
	replies['/auth/token'] = { body: { access_token: 'late-access' }, hold: held.promise };
	replies[devices] = { body: { devices: [] } };
	const results = [];
	client.getDevices(err => results.push(err ? 'failed' : 'retried'));
	await new Promise(setImmediate);
	assert.equal(requests.at(-1).path, '/auth/token');
	replies['/api/customer-status'] = { body: {} };
	await signInAgain(client);
	assert.equal(streams.length, 2);
	const before = requests.length;
	await release(held);
	assert.deepEqual(results, ['failed']);
	assert.equal(requests.length, before);
	assert.equal(streams.length, 2);
	streams[1].emit('response', { ':status': 200 });
	assert.equal(puts(), 1);
});

test('each fresh registration gets its own device pair with or without Events and keeps the original capabilities', async t => {
	const flow = fixture(t);
	const streams = pushTransport(t);
	const bodies = [];
	const transport = https.request;
	t.mock.method(https, 'request', (options, respond) => {
		if (options.path === capabilities) bodies.push(options.body);
		return transport(options, respond);
	});
	const first = await signIn(flow); // Events off
	const original = require('alexa-cookie2');
	flow.owner.usePushConnection = true;
	const second = await flow.owner.initAlexa(undefined, true);
	assertDevice(first);
	assertDevice(second);
	assert.notEqual(second.deviceId, first.deviceId);
	assert.notEqual(second.deviceSerial, first.deviceSerial);
	assert.equal(bodies.length, 1);
	streams[0].emit('response', { ':status': 200 });
	assert.equal(bodies.length, 2);
	assert.ok(bodies[1] && bodies[1] === bodies[0]);
	assert.equal(require('alexa-cookie2'), original);
	assert.deepEqual(JSON.parse(fs.readFileSync(flow.cookieFile, 'utf8')), second);
});

test('a failed account setup cannot register or become ready on a late push response and ping', async t => {
	const flow = fixture(t);
	const streams = pushTransport(t);
	flow.owner.usePushConnection = true;
	t.mock.method(Remote.prototype, 'checkAuthenticationExt', async () => false);
	await assert.rejects(flow.owner.initAlexa(), { message: 'Account initialisation failed.' });
	const client = flow.owner.alexa;
	const connected = t.mock.fn();
	client.on('ws-connect', connected);
	streams[0].emit('response', { ':status': 200 });
	streams[0].emit('data', Buffer.from('------boundary01\r\n'));
	assert.ok(!flow.requests.some(r => r.path === capabilities));
	assert.equal(streams[0].posts.length, 0);
	assert.equal(connected.mock.callCount(), 0);
	assert.equal(client.isPushConnected(), false);
	assert.equal(client.alexahttp2Push.pingPongInterval, null);
});

test('a failed account check retires even an already synchronized push connection', async t => {
	const { owner, streams } = freshPush(t);
	const check = Promise.withResolvers();
	t.mock.method(Remote.prototype, 'checkAuthenticationExt', () => check.promise);
	const login = owner.initAlexa(undefined, true);
	await new Promise(setImmediate);
	const client = owner.alexa;
	const connects = mount(t, 'event', owner, { event: 'ws-connect' });
	const [stream] = streams;
	stream.emit('response', { ':status': 200 });
	await new Promise(setImmediate);
	const [post] = stream.posts;
	post.emit('response', { ':status': 204 });
	post.emit('end');
	assert.equal(client.isPushConnected(), true);
	check.resolve(false);
	await assert.rejects(login, /initialisation failed/);
	assert.deepEqual(connects.sent, []);
	assert.equal(client.isPushConnected(), false);
	stream.emit('close');
	assert.equal(client.alexahttp2Push.reconnectTimeout, null);
});

test('a changed device registration cannot release the old PUT', async t => {
	const flow = fixture(t);
	const streams = pushTransport(t);
	flow.owner.usePushConnection = true;
	for (const field of ['deviceSerial', 'deviceId', 'accessToken', 'refreshToken']) {
		await flow.owner.initAlexa(undefined, true);
		flow.owner.alexa.cookieData[field] = 'changed';
		streams.at(-1).emit('response', { ':status': 200 });
		assert.ok(!flow.requests.some(r => r.path === capabilities), field);
	}
});

test('Events off uses the original registration before the marketplace lookup', async t => {
	const flow = fixture(t, undefined, 200, { synchronizeState: 'on' });
	const connect = t.mock.method(http2, 'connect', assert.fail);
	await signIn(flow);
	assert.equal(connect.mock.callCount(), 0);
	assert.deepEqual(flow.requests.slice(0, 3).map(r => r.path), ['/auth/register', capabilities, '/api/users/me']);
});

for (const status of [403, 503]) {
	test(`HTTP ${status} leaves registration for the first successful stream on retry`, async t => {
		const flow = fixture(t);
		const streams = pushTransport(t);
		flow.owner.usePushConnection = true;
		t.mock.timers.enable({ apis: ['setTimeout'] });
		await signIn(flow);
		const regional = mount(t, 'init', flow.owner, { option: 'regionalDiagnostics' });
		streams[0].emit('response', { ':status': status });
		await regional.input({});
		assert.equal(regional.sent[0].payload.verification.pushConnection, 'failed');
		t.mock.timers.tick(1000);
		await new Promise(setImmediate);
		assert.ok(!flow.requests.some(r => r.path === capabilities));
		streams[1].emit('response', { ':status': 200 });
		await regional.input({});
		assert.equal(regional.sent[1].payload.detected.pushHost, classicHost);
		assert.equal(flow.requests.filter(r => r.path === capabilities).length, 1);
	});
}

test('the first stream registers without installing a response observer', async t => {
	const flow = fixture(t);
	const streams = pushTransport(t);
	flow.owner.usePushConnection = true;
	Remote.prototype.updateApiBearerToken.mock.mockImplementationOnce(function (callback) {
		delete this.alexahttp2Push.stream;
		callback(null);
	});
	await signIn(flow);
	await assertDeferredRegistration(flow, streams);
});

test('registration on retry does not need an observable stream property', async t => {
	const flow = fixture(t);
	const streams = pushTransport(t);
	flow.owner.usePushConnection = true;
	const warnings = [];
	flow.owner.warnCb = (...args) => warnings.push(args);
	Remote.prototype.updateApiBearerToken.mock.mockImplementationOnce(function (callback) {
		// No setter can be installed. The library handles the response directly.
		delete this.alexahttp2Push.stream;
		callback(null);
	});
	t.mock.timers.enable({ apis: ['setTimeout'] });
	await flow.owner.initAlexa(undefined, true);
	assert.deepEqual(warnings, []);
	streams[0].emit('response', { ':status': 503 });
	t.mock.timers.tick(1000);
	await new Promise(setImmediate);
	assert.ok(!flow.requests.some(r => r.path === capabilities));
	streams[1].emit('response', { ':status': 200 });
	assert.equal(flow.requests.filter(r => r.path === capabilities).length, 1);
});

// A failed periodic authentication check starts another proxy sign-in on this client.
function signInAgain(client) {
	client.lastAuthCheck = 0;
	client.cookie = null;
	client.checkAuthentication.mock?.mockImplementationOnce(callback => callback(false));
	client.getDevices(() => {});
	return new Promise(setImmediate);
}

for (const failure of ['offline', 401, 403, 500]) {
	test(`an internal browser sign-in keeps the previous file when its authentication check is ${failure}`, async t => {
		const flow = fixture(t);
		await signIn(flow);
		const { owner, cookieFile, replies, requests } = flow;
		const previous = fs.readFileSync(cookieFile, 'utf8');
		const replacement = replaceRegistration(flow);
		Remote.prototype.checkAuthentication.mock.restore();
		replies['/api/customer-status'] = failure === 'offline' ? { error: new Error('offline') } : { statusCode: failure, body: { error: true } };
		await signInAgain(owner.alexa);
		assert.ok(fs.readFileSync(cookieFile, 'utf8') === previous);
		assert.equal(requests.at(-1).path, '/api/customer-status');
		assert.ok(owner.alexa.cookieData.refreshToken === replacement.refresh_token);
	});
}

test('a JSON error from the second account check cannot replace a saved registration', async t => {
	const flow = fixture(t);
	await signIn(flow);
	const previous = fs.readFileSync(flow.cookieFile, 'utf8');
	Remote.prototype.checkAuthentication.mock.restore();
	flow.replies['/api/customer-status'] = [{ body: {} }, { statusCode: 403, body: { error: true } }];
	await assert.rejects(flow.owner.initAlexa(undefined, true), { message: 'Account initialisation failed.' });
	assert.equal(flow.replies['/api/customer-status'].length, 0);
	assert.ok(fs.readFileSync(flow.cookieFile, 'utf8') === previous);
});

test('only the final check of the current internal browser sign-in can save the registration', async t => {
	const flow = fixture(t);
	await signIn(flow);
	const { owner, cookieFile, replies } = flow;
	const writes = t.mock.method(owner, 'persistCookieData');
	const old = Promise.withResolvers(), current = Promise.withResolvers();
	Remote.prototype.checkAuthentication.mock.restore();
	replies['/api/customer-status'] = [{ body: {}, hold: old.promise }, { body: {}, hold: current.promise }];
	await signInAgain(owner.alexa);
	const replacement = replaceRegistration(flow);
	await signInAgain(owner.alexa);
	await release(old);
	assert.equal(writes.mock.callCount(), 0);
	await release(current);
	assert.equal(writes.mock.callCount(), 1);
	assert.ok(JSON.parse(fs.readFileSync(cookieFile, 'utf8')).refreshToken === replacement.refresh_token);
});

test('recursive internal init saves a native renewal once, after authentication', async t => {
	const flow = fixture(t);
	await signIn(flow);
	const { owner, cookieFile, replies } = flow;
	const writes = t.mock.method(owner, 'persistCookieData');
	const checked = Promise.withResolvers();
	Remote.prototype.checkAuthentication.mock.restore();
	// Reject the periodic check and the recent cookie, then validate the recursive renewal.
	replies['/api/customer-status'] = [{ statusCode: 401 }, { statusCode: 401 }, { body: {}, hold: checked.promise }];
	replies[devices] = { body: { devices: [] } };
	holdNativeRefresh(flow).held.resolve();
	owner.alexa.lastAuthCheck = 0;
	const pending = owner.alexa.getDevicesPromise();
	await new Promise(setImmediate);
	assert.equal(replies['/api/customer-status'].length, 0);
	assert.equal(writes.mock.callCount(), 0);
	await release(checked);
	await pending;
	assert.equal(writes.mock.callCount(), 1);
	assert.ok(JSON.parse(fs.readFileSync(cookieFile, 'utf8')).accessToken === 'renewed-access');
});

test('a late native renewal from a superseded internal init cannot overwrite its successor', async t => {
	const flow = fixture(t);
	await signIn(flow);
	const { owner, cookieFile, replies, requests } = flow;
	const writes = t.mock.method(owner, 'persistCookieData');
	const old = Promise.withResolvers();
	Remote.prototype.checkAuthentication.mock.restore();
	owner.alexa.lastAuthCheck = owner.alexa.cookieData.tokenDate = 0;
	holdNativeRefresh(flow).held.resolve();
	replies['/auth/token'] = [{ body: { access_token: 'late-access' }, hold: old.promise }, replies['/auth/token']];
	replies['/api/customer-status'] = [{ statusCode: 401 }, { statusCode: 401 }, { body: {} }, { error: new Error('offline') }];
	replies[devices] = { body: { devices: [] } };
	const results = [];
	const request = () => owner.alexa.getDevices(error => results.push(error ? 'failed' : 'sent'));
	request();
	await new Promise(setImmediate);
	assert.equal(requests.at(-1).path, '/auth/token');
	request();
	await new Promise(setImmediate);
	assert.equal(writes.mock.callCount(), 1);
	await release(old);
	assert.equal(writes.mock.callCount(), 1);
	assert.deepEqual(results, ['sent', 'failed']);
	assert.ok(owner.alexa.cookieData.accessToken === 'renewed-access');
	assert.ok(JSON.parse(fs.readFileSync(cookieFile, 'utf8')).accessToken === 'renewed-access');
});

// Let the OS choose the first port, then require each sign-in to bind that same
// port. No HTTP handler or real browser traffic is needed to exercise close().
async function loopbackProxy(t) {
	const flow = fixture(t);
	const streams = pushTransport(t);
	const ports = [];
	function bind(port) {
		const server = createServer(socket => socket.destroy());
		t.after(() => server.listening && new Promise(done => server.close(done)));
		return server.listen({ host: '127.0.0.1', port, exclusive: true });
	}
	proxy.initAmazonProxy.mock.mockImplementation((options, complete, listening) => {
		const { proxyPort } = options;
		const server = bind(proxyPort);
		server.once('error', () => listening(null));
		server.once('listening', () => {
			ports.push(server.address().port);
			listening(server);
			if (server.listening) handoff(complete, options);
		});
	});
	flow.owner.proxyPort = 0;
	flow.owner.usePushConnection = true;
	let prompt;
	flow.owner.emitter.on('state', (code, message) => { if (code === 'WAIT_PROXY') prompt = message; });
	await signIn(flow);
	const client = flow.owner.alexa;
	const port = client._options.proxyPort;
	assert.ok(port > 0);
	assert.equal(prompt, `open http://127.0.0.1:${port} in your browser`);
	return { ...flow, streams, client, ports, port, rebind: () => once(bind(port), 'listening') };
}

for (const path of ['/auth/register', '/ap/exchangetoken/cookies']) {
	test(`a final ${path} error releases the listening port without a reset`, async t => {
		const { client, replies, requests, port, ports, rebind } = await loopbackProxy(t);
		const held = Promise.withResolvers();
		replies[path] = { hold: held.promise, statusCode: 400 };
		await signInAgain(client);
		assert.deepEqual(ports, [port, port]);
		assert.equal(requests.at(-1).path, path);
		await assert.rejects(rebind(), { code: 'EADDRINUSE' });
		await release(held);
		await rebind();
	});
}

for (const action of ['reset', 'replacement sign-in']) {
	test(`Events off: a late marketplace reply after ${action} sends no further requests`, async t => {
		const flow = fixture(t);
		const { owner, requests, replies } = flow;
		const streams = pushTransport(t);
		owner.usePushConnection = false;
		await signIn(flow);
		const client = owner.alexa;
		const held = Promise.withResolvers();
		// Only the interrupted sign-in would exchange cookies for the US marketplace.
		const cookies = replies['/ap/exchangetoken/cookies'].body.response.tokens.cookies;
		cookies['.amazon.com'] = cookies['.amazon.co.uk'];
		replies['/api/users/me'] = [
			{ body: { marketPlaceDomainName: 'www.amazon.com' }, hold: held.promise }, replies['/api/users/me'],
		];
		await signInAgain(client);
		assert.equal(requests.at(-1).path, '/api/users/me');
		if (action === 'reset') {
			owner.resetAlexa();
			assert.ok(client.disposedExt);
		} else {
			const replacement = replaceRegistration(flow);
			await signInAgain(client);
			assert.ok(client.cookieData.refreshToken === replacement.refresh_token);
		}
		const current = client.cookieData;
		const refreshToken = current?.refreshToken;
		const before = requests.length;
		await release(held);
		assert.deepEqual(requests.slice(before).map(r => r.host + r.path), []);
		assert.ok(client.cookieData === current);
		assert.ok(client.cookieData?.refreshToken === refreshToken);
		assert.equal(streams.length, 0);
	});
}

test('reset while waiting for the marketplace prevents any follow-up request', async t => {
	const { client, owner, requests, replies, rebind } = await loopbackProxy(t);
	const held = Promise.withResolvers();
	replies['/api/users/me'].hold = held.promise;
	await signInAgain(client);
	assert.equal(requests.at(-1).path, '/api/users/me');
	const count = requests.length;
	owner.resetAlexa();
	await release(held);
	assert.deepEqual(requests.slice(count).map(r => r.path), []);
	await rebind();
});

test('a replacement browser sign-in reuses the proxy port while registration is pending', async t => {
	const { owner, client, replies, requests, streams, ports, port, rebind } = await loopbackProxy(t);
	const held = Promise.withResolvers();
	const reply = replies['/auth/register'];
	replies['/auth/register'] = [{ ...reply, hold: held.promise }, reply];
	await signInAgain(client);
	await assert.rejects(rebind(), { code: 'EADDRINUSE' });
	assert.equal(requests.filter(r => r.path === '/auth/register').length, 2);
	await signInAgain(client);
	assert.deepEqual(ports, [port, port, port]);
	assert.equal(streams.length, 2, 'replacement sign-in did not finish');
	const current = client.cookieData;
	const requestCount = requests.length;
	held.resolve();
	await new Promise(setImmediate);
	assert.deepEqual(requests.slice(requestCount).map(r => r.path), []);
	assert.ok(client.cookieData === current);
	assert.equal(streams.length, 2);
	streams[0].emit('response', { ':status': 200 });
	assert.ok(!requests.some(r => r.path === capabilities));
	streams[1].emit('response', { ':status': 200 });
	assert.deepEqual(requests.filter(r => r.path === capabilities).map(r => r.method), ['PUT']);
	owner.resetAlexa();
	await rebind();
});

test('reset releases the proxy port even if listening is reported later', async t => {
	const { owner, client, ports, port, rebind, requests } = await loopbackProxy(t);
	const opening = signInAgain(client);
	owner.resetAlexa();
	await opening;
	assert.deepEqual(ports, [port, port]);
	await rebind();
	assert.equal(requests.filter(r => r.path === '/auth/register').length, 1);
});

test('concurrent browser sign-ins do not compete for the proxy port', async t => {
	const { owner, client, rebind, streams, requests } = await loopbackProxy(t);
	await Promise.all([signInAgain(client), signInAgain(client)]);
	assert.equal(streams.length, 2, 'the latest sign-in must finish');
	assert.equal(requests.filter(r => r.path === '/auth/register').length, 2);
	streams[1].emit('response', { ':status': 200 });
	assert.equal(requests.filter(r => r.path === capabilities).length, 1);
	owner.resetAlexa();
	await rebind();
});

test('a proxy startup exception cannot leave the next sign-in waiting for listen', async t => {
	const { client, streams } = await loopbackProxy(t);
	proxy.initAmazonProxy.mock.mockImplementationOnce(() => { throw new Error('private-error'); });
	await signInAgain(client);
	await signInAgain(client);
	assert.equal(streams.length, 2);
});

test('reset and browser sign-in never stop the shared cookie proxy', async t => {
	const flow = fixture(t);
	const shared = flow.owner.alexa.getAlexaCookie();
	const stop = t.mock.method(shared, 'stopProxyServer', () => {});
	flow.owner.usePushConnection = true;
	pushTransport(t);
	await signIn(flow); // resets the client that only looked up the shared module
	flow.owner.alexa.alexaCookie = shared;
	await signInAgain(flow.owner.alexa);
	assert.equal(stop.mock.callCount(), 0);
});

for (const fallback of ['disabled', 'success', 'failure']) {
	test(`password rejection with browser fallback: ${fallback}`, async t => {
		const { owner, replies, requests, port, ports, rebind } = await loopbackProxy(t);
		owner.resetAlexa();
		requests.length = 0;
		const config = {
			email: 'fixture', password: 'fixture', macDms: {}, amazonPage: 'amazon.co.uk',
			cookieRefreshInterval: 0, proxyOwnIp: '127.0.0.1', proxyPort: port,
		};
		replies[''] = {};
		replies['/ap/signin'] = [{ headers: { 'set-cookie': ['session-id=browser; Path=/; HttpOnly'] } }, {}];
		if (fallback !== 'disabled') {
			const held = Promise.withResolvers();
			if (fallback === 'failure') replies['/auth/register'] = { statusCode: 400, body: {} };
			replies['/auth/register'].hold = held.promise;
			const listening = Promise.withResolvers();
			const login = owner.alexa.initExt({ ...config, setupProxy: true }, listening.resolve);
			assert.equal(await Promise.race([listening.promise, login]), `http://127.0.0.1:${port}`);
			assert.equal(requests.at(-1).path, '/auth/register');
			await assert.rejects(rebind(), { code: 'EADDRINUSE' });
			const result = fallback === 'failure' ? assert.rejects(login, /No tokens in Register response/) : login;
			await release(held);
			await result;
		} else {
			Object.assign(owner, { authMethod: 'password', credentials: config, proxyPort: port });
			await assert.rejects(owner.initAlexa(), /Account initialisation failed/);
			assert.deepEqual(requests.map(r => r.path), ['', '/ap/signin', '/ap/signin']);
		}
		assert.deepEqual(ports, fallback === 'disabled' ? [port] : [port, port]);
		await rebind();
	});
}

for (const method of ['password', 'browser with Events off']) {
	test(`${method} sign-in and reset never take over a shared cookie proxy`, async t => {
		const { owner, replies } = fixture(t);
		const client = owner.alexa;
		const shared = client.getAlexaCookie();
		const stop = t.mock.method(shared, 'stopProxyServer');
		const close = t.mock.fn(done => done());
		proxy.initAmazonProxy.mock.mockImplementation((options, complete, listening) => {
			listening({ close });
			handoff(complete, options);
		});
		const config = { amazonPage: 'amazon.co.uk', cookieRefreshInterval: 0, proxyOwnIp: '127.0.0.1', proxyPort: 3456 };
		if (method === 'password') {
			Object.assign(config, { email: 'fixture', password: 'fixture', macDms: {} });
			replies[''] = {};
			replies['/ap/signin'] = [
				{ headers: { 'set-cookie': ['session-id=browser; Path=/'] } },
				{ statusCode: 302, headers: { location: 'https://alexa.amazon.co.uk/spa/index.html' } },
			];
			replies['/spa/index.html'] = {};
		}
		await client.initExt(config);
		const onSuccess = stop.mock.callCount();
		owner.resetAlexa();
		assert.deepEqual([onSuccess, stop.mock.callCount()], [0, 0]);
		assert.equal(proxy.initAmazonProxy.mock.callCount(), method === 'password' ? 0 : 1);
		assert.equal(close.mock.callCount(), proxy.initAmazonProxy.mock.callCount());
	});
}

for (const stage of ['registration', 'marketplace', 'endpoint']) {
	test(`an old stream cannot release a PUT during the next sign-in's ${stage} request`, async t => {
		const flow = fixture(t);
		const streams = pushTransport(t);
		flow.owner.usePushConnection = true;
		await signIn(flow);
		const client = flow.owner.alexa;
		const puts = () => flow.requests.filter(r => r.path === capabilities);
		const held = Promise.withResolvers();
		if (stage === 'registration') {
			flow.replies['/auth/register'].hold = held.promise;
		} else if (stage === 'marketplace') {
			// The active registration still owns the device if the option has been cleared.
			delete client._options.formerRegistrationData;
			flow.replies['/api/users/me'].hold = held.promise;
		} else {
			client.getEndpoints.mock.mockImplementationOnce(callback => held.promise.then(() => callback(null, {})));
		}

		await signInAgain(client);
		assert.equal(flow.requests.filter(r => r.path === '/auth/register').length, 2);
		assert.equal(flow.requests.filter(r => r.path === '/api/users/me').length, stage === 'registration' ? 1 : 2);
		assert.equal(client.getEndpoints.mock.callCount(), stage === 'endpoint' ? 2 : 1);
		assert.equal(streams.length, 1);
		const connected = t.mock.fn();
		client.on('ws-connect', connected);
		streams[0].emit('response', { ':status': 200 });
		streams[0].emit('data', Buffer.from('------boundary01\r\n'));
		assert.equal(puts().length, 0);
		assert.equal(connected.mock.callCount(), 0);
		assert.equal(client.isPushConnected(), false);

		held.resolve();
		await new Promise(setImmediate);
		assert.equal(streams.length, 2);
		assert.equal(puts().length, 0);
		streams[1].emit('response', { ':status': 200 });
		assert.deepEqual(puts().map(r => r.method), ['PUT']);
	});
}

async function release(held) {
	held.resolve();
	await new Promise(setImmediate);
}

for (const [stage, timing] of [
	['endpoints', 'before cookie'], ['endpoints', 'before push'], ['endpoints', 'after push'],
	['customer-status', 'before cookie'], ['customer-status', 'after push'],
]) {
	test(`overlapping device sign-ins ignore the old ${stage} reply (${timing})`, async t => {
		const flow = fixture(t);
		const { streams, changeRegistration } = bearerTransport(t, flow);
		await signIn(flow);
		const { owner: { alexa: client }, replies, requests } = flow;
		Remote.prototype.checkAuthentication.mock.restore();
		Remote.prototype.getEndpoints.mock.restore();
		const old = Promise.withResolvers(), marketplace = Promise.withResolvers(), current = Promise.withResolvers();
		replies['/api/customer-status'] = { body: {}, hold: old.promise };
		replies['/api/endpoints'] = { body: { websiteApiUrl: 'https://old.example' }, hold: old.promise };
		if (stage === 'endpoints') delete replies['/api/customer-status'].hold;
		await signInAgain(client);
		assert.equal(requests.at(-1).path, `/api/${stage}`);
		const first = client.cookieData;
		if (timing === 'before cookie') changeRegistration(); // otherwise even the registration data match
		replies['/api/customer-status'] = { body: {} };
		replies['/api/users/me'].hold = marketplace.promise;
		await signInAgain(client);
		assert.equal(requests.at(-1).path, '/api/users/me');
		if (timing !== 'after push') await release(old);
		if (timing === 'before cookie') streams.at(-1).emit('response', { ':status': 200 });
		replies['/api/endpoints'] = { body: { websiteApiUrl: 'https://current.example' }, hold: current.promise };
		await release(marketplace);
		assert.ok(client.cookieData !== first);
		assert.equal(requests.at(-1).path, '/api/endpoints');
		if (timing === 'before push') streams.at(-1).emit('response', { ':status': 200 });
		assert.ok(!requests.some(r => r.path === capabilities));
		await release(current);
		streams.at(-1).emit('response', { ':status': 200 });
		if (timing === 'after push') await release(old);
		assert.equal(client.baseUrl, 'current.example');
		assert.deepEqual(requests.filter(r => r.path === capabilities).map(r => r.method), ['PUT']);
		assert.equal(streams.length, 2, 'the superseded initialization opened a stream');
		assert.equal(requests.filter(r => r.path === '/api/endpoints').length, stage === 'endpoints' ? 2 : 1);
	});
}

test('a push restart during marketplace lookup cannot claim the new registration', async t => {
	const flow = fixture(t);
	const regional = mount(t, 'init', flow.owner, { option: 'regionalDiagnostics' });
	const streams = pushTransport(t);
	flow.owner.usePushConnection = true;
	await signIn(flow);
	const client = flow.owner.alexa;
	const held = Promise.withResolvers();
	flow.replies['/api/users/me'].hold = held.promise;
	await signInAgain(client);
	assert.equal(flow.requests.at(-1).path, '/api/users/me');
	client.initPushConnection();
	await new Promise(setImmediate);
	streams.at(-1).emit('response', { ':status': 200 });
	assert.ok(!flow.requests.some(r => r.path === capabilities));
	await regional.input({});
	assert.equal(regional.sent[0].payload.verification.pushConnection, 'unseen');
	await release(held);
	client.initPushConnection(); // a genuine reconnect before the first successful response
	await new Promise(setImmediate);
	streams.at(-1).emit('response', { ':status': 200 });
	assert.equal(flow.requests.filter(r => r.path === capabilities).length, 1);
	await regional.input({});
	assert.equal(regional.sent[1].payload.verification.pushConnection, 'passed');
});

test('regional: an earlier push retry cannot confirm a new login waiting for its endpoint', async t => {
	const flow = fixture(t);
	const streams = pushTransport(t);
	flow.owner.usePushConnection = true;
	t.mock.timers.enable({ apis: ['setTimeout'] });
	await signIn(flow);
	const regional = mount(t, 'init', flow.owner, { option: 'regionalDiagnostics' });
	const client = flow.owner.alexa;
	const held = Promise.withResolvers();
	client.getEndpoints.mock.mockImplementationOnce(callback => held.promise.then(() => callback(null, {})));
	streams[0].emit('response', { ':status': 503 });
	await signInAgain(client);
	assert.equal(client.getEndpoints.mock.callCount(), 2);
	t.mock.timers.tick(1000);
	await new Promise(setImmediate);
	streams[1].emit('response', { ':status': 200 });
	await regional.input({});
	assert.equal(regional.sent[0].payload.verification.pushConnection, 'unseen');
	assert.ok(!flow.requests.some(r => r.path === capabilities));
	await release(held);
	streams[2].emit('response', { ':status': 200 });
	await regional.input({});
	assert.equal(regional.sent[1].payload.verification.pushConnection, 'passed');
	assert.equal(flow.requests.filter(r => r.path === capabilities).length, 1);
});

test('a retry and a late browser registration cannot revive a superseded PUT', async t => {
	const flow = fixture(t);
	const regional = mount(t, 'init', flow.owner, { option: 'regionalDiagnostics' });
	const streams = pushTransport(t);
	flow.owner.usePushConnection = true;
	t.mock.timers.enable({ apis: ['setTimeout'] });
	await signIn(flow);
	const client = flow.owner.alexa;
	const held = Promise.withResolvers();
	const reply = flow.replies['/auth/register'];
	flow.replies['/auth/register'] = [{ ...reply, hold: held.promise }, reply];
	streams[0].emit('response', { ':status': 503 });
	await signInAgain(client);
	t.mock.timers.tick(1000);
	await new Promise(setImmediate);
	streams[1].emit('response', { ':status': 200 });
	assert.ok(!flow.requests.some(r => r.path === capabilities));
	await regional.input({});
	assert.equal(regional.sent[0].payload.verification.pushConnection, 'unseen');
	assert.equal(regional.sent[0].payload.detected.pushHost, null);

	await signInAgain(client);
	held.resolve();
	await new Promise(setImmediate);
	assert.equal(streams.length, 3, 'a stale response replaced the current stream');
	assert.ok(!flow.requests.some(r => r.path === capabilities));
	streams[2].emit('response', { ':status': 200 });
	assert.equal(flow.requests.filter(r => r.path === capabilities).length, 1);
	await regional.input({});
	assert.equal(regional.sent[1].payload.verification.pushConnection, 'passed');
});

for (const status of [403, 503]) {
	test(`a late marketplace reply cannot change the active region on HTTP ${status} retry`, async t => {
		const flow = fixture(t);
		const { streams, exchanges } = bearerTransport(t, flow);
		t.mock.timers.enable({ apis: ['setTimeout'] });
		flow.owner.amazonPage = 'amazon.com';
		await signIn(flow);
		const client = flow.owner.alexa;
		assert.equal(client._options.amazonPage, 'amazon.co.uk');
		assert.equal(client._options.baseAmazonPage, 'amazon.com');
		assert.ok(client._options.deviceAppName && client._options.deviceAppName === client.cookieData.deviceAppName);

		const held = Promise.withResolvers();
		const cookies = flow.replies['/ap/exchangetoken/cookies'].body.response.tokens.cookies;
		cookies['.amazon.com'] = cookies['.amazon.co.uk'];
		flow.replies['/api/users/me'] = [
			{ body: { marketPlaceDomainName: 'www.amazon.com' }, hold: held.promise }, flow.replies['/api/users/me'],
		];
		await signInAgain(client);
		assert.equal(flow.requests.at(-1).path, '/api/users/me');
		await signInAgain(client);
		assert.equal(streams.length, 2);
		const requestCount = flow.requests.length;
		await release(held);
		assert.deepEqual(flow.requests.slice(requestCount).map(r => r.path), []);
		streams[1].emit('response', { ':status': status });
		await new Promise(setImmediate);
		t.mock.timers.tick(1000);
		await new Promise(setImmediate);
		assert.equal(exchanges(), status === 403 ? 2 : 1);
		assert.deepEqual([
			client.cookieData.amazonPage, client._options.amazonPage,
			flow.requests.findLast(r => r.path === '/auth/token').host, http2.connect.mock.calls.at(-1).arguments[0],
		], ['amazon.co.uk', 'amazon.co.uk', 'api.amazon.co.uk', `https://${classicHost}`]);
		streams[2].emit('response', { ':status': 200 });
		assert.equal(flow.requests.filter(r => r.path === capabilities).length, 1);
	});
}

test('a replacement stream uses the new API bearer but a normal retry reuses it', async t => {
	const flow = fixture(t);
	const { streams, exchanges, changeRegistration } = bearerTransport(t, flow);
	t.mock.timers.enable({ apis: ['setTimeout'] });
	await signIn(flow);
	const client = flow.owner.alexa;
	await new Promise(setImmediate);
	assert.ok(streams[0].authorized && client.isApiBearerTokenValid());
	await signInAgain(client); // same registration data
	assert.ok(streams[1].authorized);
	assert.equal(exchanges(), 1);

	changeRegistration();
	await signInAgain(client);
	assert.ok(streams[2].authorized, 'replacement stream used the wrong bearer');
	assert.equal(exchanges(), 2);
	streams[2].emit('response', { ':status': 503 });
	t.mock.timers.tick(1000);
	await new Promise(setImmediate);
	assert.ok(streams[3].authorized);
	assert.equal(exchanges(), 2);
	assert.ok(!flow.requests.some(r => r.path === capabilities));
	streams[3].emit('response', { ':status': 200 });
	assert.equal(flow.requests.filter(r => r.path === capabilities).length, 1);
});

for (const timing of ['before', 'after']) {
	test(`an old API bearer arriving ${timing} the new one cannot affect its waiters or cache`, async t => {
		const flow = fixture(t);
		const { streams, exchanges, changeRegistration } = bearerTransport(t, flow);
		const old = Promise.withResolvers(), current = Promise.withResolvers();
		const reply = flow.replies['/auth/token'];
		flow.replies['/auth/token'] = [{ ...reply, hold: old.promise }, { ...reply, hold: current.promise }];
		await signIn(flow);
		const client = flow.owner.alexa;
		const results = [];
		client.updateApiBearerToken(err => results.push(err ? 'cancelled' : 'stale success'));
		assert.equal(exchanges(), 1);
		changeRegistration();
		await signInAgain(client);
		assert.equal(exchanges(), 2, 'new sign-in joined the old token request');
		assert.deepEqual(results, ['cancelled']);

		if (timing === 'before') {
			old.resolve();
			await new Promise(setImmediate);
			assert.equal(client.isApiBearerTokenValid(), false);
		}
		client.updateApiBearerToken(err => results.push(err ? 'error' : 'current'));
		assert.equal(exchanges(), 2, 'new waiters did not share the current request');
		assert.equal(streams.length, 0);
		current.resolve();
		await new Promise(setImmediate);
		assert.ok(streams[0].authorized);
		if (timing === 'after') {
			old.resolve();
			await new Promise(setImmediate);
		}
		assert.deepEqual(results, ['cancelled', 'current']);
		assert.ok(!flow.requests.some(r => r.path === capabilities));
		await assertDeferredRegistration(flow, streams);
		assert.ok(streams[1].authorized, 'a late response poisoned the cache');
		assert.equal(exchanges(), 2);
	});
}

test('an in-place registration change cancels a pending API bearer renewal without reusing the old cache', async t => {
	const flow = fixture(t);
	const { streams, exchanges } = bearerTransport(t, flow);
	await signIn(flow);
	await new Promise(setImmediate);
	const { owner: { alexa: client }, replies } = flow;
	assert.ok(streams[0].authorized && client.isApiBearerTokenValid());
	const held = Promise.withResolvers();
	const reply = replies['/auth/token'];
	replies['/auth/token'] = [{ ...reply, hold: held.promise }, reply];
	client.authApiBearerRenewAt = 0; // v9 normally keeps the unexpired bearer on renewal failure
	const results = [];
	client.updateApiBearerToken(err => results.push(err ? 'cancelled' : 'stale success'));
	assert.equal(exchanges(), 2);
	const data = client.cookieData;
	data.refreshToken = replaceRegistration(flow).refresh_token;
	client.setCookie(data);
	client.initPushConnection();
	await new Promise(setImmediate);
	await release(held);
	assert.deepEqual(results, ['cancelled']);
	assert.ok(streams[1].authorized && client.isApiBearerTokenValid());
	assert.equal(exchanges(), 3);
});

test('reset before the endpoints reply prevents a late token request and push connection', async t => {
	const flow = fixture(t);
	const { streams, exchanges } = bearerTransport(t, flow);
	Remote.prototype.getEndpoints.mock.restore();
	const held = Promise.withResolvers();
	flow.replies['/api/endpoints'] = { body: { websiteApiUrl: 'https://late.example' }, hold: held.promise };
	const pending = flow.owner.initAlexa(undefined, true);
	const client = flow.owner.alexa;
	t.after(() => client.alexahttp2Push?.disconnect());
	await new Promise(setImmediate);
	assert.equal(flow.requests.at(-1).path, '/api/endpoints');
	flow.owner.resetAlexa();
	held.resolve();
	await assert.rejects(pending, { message: 'Initialisation was aborted!' });
	await new Promise(setImmediate);
	assert.deepEqual([exchanges(), streams.length, !!client.alexahttp2Push], [0, 0, false]);
});

test('a replaced stream and a reset client cannot release the pending PUT', async t => {
	const flow = fixture(t);
	const streams = pushTransport(t);
	flow.owner.usePushConnection = true;
	await signIn(flow);
	flow.owner.alexa.initPushConnection();
	await new Promise(setImmediate);
	streams[0].emit('response', { ':status': 200 });
	flow.owner.resetAlexa();
	streams[1].emit('response', { ':status': 200 });
	assert.ok(!flow.requests.some(r => r.path === capabilities));
});

function captureTraces(t) {
	const traces = [];
	t.mock.method(console, 'info', line => {
		const match = typeof line === 'string' && line.match(/^\[Applestrudel:(auth|http2)\] /);
		if (match) traces.push(match[1]);
	});
	return traces;
}

test('detailed traces follow only the measured account, including an already open stream', async t => {
	const traces = captureTraces(t);
	const { owner, createAccount } = fixture(t);
	const streams = pushTransport(t);
	const other = createAccount();
	owner.cookieFile = other.cookieFile = '';
	other.usePushConnection = true;
	const read = await measure(t, owner);
	await owner.initAlexa();
	streams[0].emit('response', { ':status': 200 });
	assert.ok(traces.includes('auth') && traces.includes('http2'));
	traces.length = 0;
	await other.initAlexa();
	streams[1].emit('response', { ':status': 200 });
	assert.deepEqual(traces, []);
	await read('stop');
	const data = () => streams[0].emit('data', Buffer.from('------boundary01\r\n'));
	data();
	assert.deepEqual(traces, []);
	assert.equal((await read('start')).status, 'running');
	data();
	assert.ok(traces.includes('http2'));
});

test('a delayed authentication reply cannot write into a new diagnostic window', async t => {
	const traces = captureTraces(t);
	const { owner, streams, replies } = freshPush(t);
	const read = await measure(t, owner);
	await owner.initAlexa(undefined, true);
	streams[0].emit('response', { ':status': 200 });
	const held = Promise.withResolvers();
	replies['/api/customer-status'].hold = held.promise;
	traces.length = 0;
	const check = owner.alexa.checkAuthenticationExt();
	assert.ok(traces.includes('auth'));
	assert.equal((await read('start')).status, 'running');
	traces.length = 0;
	await release(held);
	assert.equal(await check, true);
	assert.deepEqual(traces, []);
});

test('stopping diagnostics during connection setup does not cancel the original registration', async t => {
	const traces = captureTraces(t);
	const flow = fixture(t);
	const streams = pushTransport(t);
	const read = await measure(t, flow.owner);
	let resume;
	t.mock.method(Remote.prototype, 'updateApiBearerToken', callback => { resume = callback; });
	await signIn(flow);
	assert.equal((await read('stop')).registrationResult, 'unseen');
	traces.length = 0;
	resume(null);
	await new Promise(setImmediate);
	streams[0].emit('response', { ':status': 200 });
	assert.equal(flow.requests.filter(r => r.path === capabilities).length, 1);
	assert.deepEqual(traces, []);
});

test('a synchronous transport failure does not escape the stream handler or trigger another PUT', async t => {
	const flow = fixture(t);
	const streams = pushTransport(t);
	const read = await measure(t, flow.owner);
	await signIn(flow);
	t.mock.method(https, 'request', () => { throw new Error('private-error'); });
	assert.doesNotThrow(() => streams[0].emit('response', { ':status': 200 }));
	const result = await read('stop');
	assert.equal(result.registrationResult, 'error');
	assert.doesNotMatch(JSON.stringify(result), /private-error/);
	flow.owner.alexa.initPushConnection();
	await new Promise(setImmediate);
	streams[1].emit('response', { ':status': 200 });
	assert.equal(https.request.mock.callCount(), 1);
});

test('a rejected registration keeps push unready even after the initial ping', async t => {
	const flow = fixture(t, capabilities, 403);
	const read = await measure(t, flow.owner);
	const streams = pushTransport(t);
	await signIn(flow);
	streams[0].emit('response', { ':status': 200 });
	streams[0].emit('data', Buffer.from('------boundary\r\n'));
	const result = await read('stop');
	assert.equal(result.connected, false);
	assert.equal(result.initialPing, 'ack');
	assert.equal(result.stateSync, 'unseen');
	assert.equal(result.httpStatus, 200);
	assert.equal(flow.requests.filter(r => r.path === capabilities).length, 1);
	assert.equal(result.registrationAttempts, 1);
	assert.equal(result.registrationHttpStatus, 403);
	assert.equal(result.registrationFinalStatus, 403);
	assert.equal(result.registrationResult, 'rejected');
});

function captureCapabilities(owner) {
	const logs = [];
	owner.log = line => { if (line.startsWith('Capabilities ')) logs.push(line); };
	return logs;
}

test('a deferred PUT keeps its JSON and headers through 307 and 308 and logs each status', async t => {
	const flow = fixture(t);
	const logs = captureCapabilities(flow.owner);
	const streams = pushTransport(t);
	const read = await measure(t, flow.owner);
	flow.replies[capabilities] = { statusCode: 307, headers: { location: '/private/hop' } };
	flow.replies['/private/hop'] = { statusCode: 308, headers: { location: 'end?data=hidden' } };
	flow.replies['/private/end'] = { statusCode: 204 };
	await signIn(flow);
	assert.deepEqual(logs, []);
	streams[0].emit('response', { ':status': 200 });
	const result = await read('stop');
	assert.deepEqual(flow.requests.slice(-3).map(r => [r.method, r.path]), [
		['PUT', capabilities], ['PUT', '/private/hop'], ['PUT', '/private/end'],
	]);
	const sent = https.request.mock.calls.slice(-3);
	assert.ok(sent[0].result.write.mock.calls[0].arguments[0].length > 0);
	assert.deepEqual(sent.map(fingerprint), Array(3).fill(fingerprint(sent[0])));
	assert.deepEqual(logs, ['Capabilities PUT: HTTP 307', 'Capabilities PUT: HTTP 308', 'Capabilities PUT: HTTP 204']);
	assert.equal(result.registrationAttempts, 1);
	assert.equal(result.registrationRedirects, 2);
	assert.equal(result.registrationFinalStatus, 204);
	assert.equal(result.registrationResult, 'redirected');
});

for (const events of [false, true]) {
	test(`native renewal with Events ${events} logs 308 and rejection outside diagnostics`, async t => {
		const flow = events ? await refreshFixture(t) : fixture(t);
		const logs = captureCapabilities(flow.owner);
		if (!events) {
			await signIn(flow);
			assert.deepEqual(logs.splice(0), ['Capabilities PUT: HTTP 204']);
		}
		holdNativeRefresh(flow).held.resolve();
		flow.replies[capabilities] = { statusCode: 308, headers: { location: 'https://other.amazonalexa.com/target' } };
		flow.replies['/target'] = { statusCode: 403 };
		await flow.owner.alexa.refreshAlexaCookies();
		const index = flow.requests.findIndex(r => r.path === '/target');
		assert.deepEqual(flow.requests[index], { method: 'PUT', host: 'other.amazonalexa.com', path: '/target' });
		const [first, next] = https.request.mock.calls.slice(index - 1, index + 1).map(call => call.result);
		assert.ok(first.headers.authorization);
		assert.ok(!Object.keys(next.headers).some(key => /^(authorization|cookie)$/i.test(key)));
		assert.equal(next.write.mock.calls[0].arguments[0], first.write.mock.calls[0].arguments[0]);
		assert.deepEqual(logs, ['Capabilities PUT: HTTP 308', 'Capabilities PUT: HTTP 403']);
	});
}

for (const statusCode of [301, 303]) {
	test(`capability redirect: ${statusCode} still switches to GET and a later 307 keeps GET`, async t => {
		const flow = fixture(t);
		const logs = captureCapabilities(flow.owner);
		flow.replies[capabilities] = { statusCode, headers: { location: '/hop' } };
		flow.replies['/hop'] = { statusCode: 307, headers: { location: '/end' } };
		flow.replies['/end'] = { statusCode: 500 };
		await signIn(flow);
		assert.deepEqual(flow.requests.slice(1, 4).map(r => r.method), ['PUT', 'GET', 'GET']);
		for (const { result } of https.request.mock.calls.slice(2, 4)) {
			assert.equal(result.write.mock.callCount(), 0);
			assert.equal(result.headers['Content-Length'], undefined);
		}
		assert.deepEqual(logs, [`Capabilities PUT: HTTP ${statusCode}`, 'Capabilities GET: HTTP 307', 'Capabilities GET: HTTP 500']);
	});
}

test('a successful GET after redirects is not a successful capability PUT', async t => {
	const flow = fixture(t);
	const logs = captureCapabilities(flow.owner);
	const streams = pushTransport(t);
	flow.replies[capabilities] = { statusCode: 307, headers: { location: '/private-hop?data=hidden' } };
	flow.replies['/private-hop'] = { statusCode: 302, headers: { location: '/private-end' } };
	flow.replies['/private-end'] = { statusCode: 200 };
	let leaked = false;
	flow.owner.debug = line => {
		if (/test-access|test-refresh|session-id=|private-|hidden|authorization|csrf=test/i.test(line)) leaked = true;
	};
	const read = await measure(t, flow.owner);
	await signIn(flow);
	streams[0].emit('response', { ':status': 200 });
	const result = await read('stop');
	assert.deepEqual(flow.requests.slice(-3).map(r => r.method), ['PUT', 'PUT', 'GET']);
	assert.equal(https.request.mock.calls.at(-1).result.write.mock.callCount(), 0);
	assert.deepEqual(logs, ['Capabilities PUT: HTTP 307', 'Capabilities PUT: HTTP 302', 'Capabilities GET: HTTP 200']);
	assert.equal(result.registrationAttempts, 1);
	assert.equal(result.registrationHttpStatus, 307);
	assert.equal(result.registrationRedirects, 2);
	assert.equal(result.registrationFinalStatus, 200);
	assert.equal(result.registrationResult, 'redirected');
	assert.equal(result.httpStatus, 200);
	assert.equal(leaked, false, 'sign-in data reached debug');
	assert.doesNotMatch(JSON.stringify(result), /private-|hidden|test-access|test-refresh|session-id|csrf/i);
});

for (const [label, location, count] of [
	['missing location', undefined, 1], ['non-HTTPS URL', 'http://api.amazonalexa.com/unsafe', 1],
	['invalid URL', 'https://[', 1], ['redirect loop', capabilities, 21],
]) {
	test(`capability redirect: ${label} stops safely after logging the response`, async t => {
		const flow = fixture(t);
		const streams = pushTransport(t);
		const logs = captureCapabilities(flow.owner);
		const read = await measure(t, flow.owner);
		flow.replies[capabilities] = { statusCode: 307, headers: { location } };
		await signIn(flow);
		streams[0].emit('response', { ':status': 200 });
		const result = await read('stop');
		assert.equal(result.registrationResult, 'error');
		assert.equal(result.registrationFinalStatus, null);
		assert.equal(flow.requests.filter(r => r.method === 'PUT').length, count);
		assert.deepEqual(logs, Array(count).fill('Capabilities PUT: HTTP 307'));
	});
}

test('a deferred registration network error does not fail sign-in or expose the error', async t => {
	const flow = fixture(t);
	const streams = pushTransport(t);
	flow.replies[capabilities] = { error: new Error('private-error') };
	const read = await measure(t, flow.owner);
	await signIn(flow);
	streams[0].emit('response', { ':status': 200 });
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
	const streams = pushTransport(t);
	const other = flow.createAccount();
	flow.owner.cookieFile = other.cookieFile = '';
	const first = await measure(t, flow.owner);
	const second = await measure(t, other);

	// Hold the first PUT until the second account has finished signing in.
	const held = Promise.withResolvers();
	flow.replies[capabilities] = { statusCode: 204, hold: held.promise };
	await flow.owner.initAlexa();
	streams[0].emit('response', { ':status': 200 });
	flow.replies[capabilities] = { statusCode: 403 };
	await other.initAlexa();
	streams[1].emit('response', { ':status': 200 });
	flow.owner.alexa._options.logger('Alexa-Cookie: Response (401)'); // unrelated request
	const pending = await first();
	held.resolve();
	await new Promise(setImmediate);

	assert.equal(pending.registrationResult, 'pending');
	assert.equal(pending.registrationHttpStatus, null);
	const a = await first('stop');
	const b = await second('stop');
	assert.deepEqual([a.registrationAttempts, a.registrationHttpStatus, a.registrationResult], [1, 204, 'http-ok']);
	assert.deepEqual([b.registrationAttempts, b.registrationHttpStatus, b.registrationResult], [1, 403, 'rejected']);
});

test('a saved sign-in has no registration result from the account that created it', async t => {
	const flow = fixture(t);
	const streams = pushTransport(t);
	const other = flow.createAccount();
	const first = await measure(t, flow.owner);
	const second = await measure(t, other);
	await signIn(flow);
	streams[0].emit('response', { ':status': 200 });
	const registered = await first('stop');
	assert.equal(registered.registrationResult, 'http-ok');
	assert.equal(registered.registrationHttpStatus, 204);
	assert.equal(registered.registrationFinalStatus, 204);
	assert.equal(registered.registrationRedirects, 0);
	flow.requests.length = 0;
	await other.initAlexa();
	streams[1].emit('response', { ':status': 200 });
	const reused = await second('stop');
	assert.deepEqual(flow.requests, []);
	assert.equal(reused.registrationAttempts, 0);
	assert.equal(reused.registrationResult, 'unseen');
	assert.equal(reused.registrationHttpStatus, null);
	assert.equal(reused.registrationFinalStatus, null);
});

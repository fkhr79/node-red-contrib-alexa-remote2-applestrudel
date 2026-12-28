const assert = require('node:assert/strict');
const { once } = require('node:events');
const http = require('node:http');
const https = require('node:https');
const { test } = require('node:test');
const { isDeepStrictEqual } = require('node:util');
const { CookieJar } = require('tough-cookie');
const AlexaCookie = require('alexa-cookie2').constructor;

const host = '127.0.0.1';
const page = 'amazon.test';

async function openProxy(t, id, logger) {
	const client = new AlexaCookie();
	const options = {
		setupProxy: true, proxyOwnIp: host, proxyListenBind: host, proxyPort: 0, proxyLogLevel: 'silent',
		amazonPage: page, baseAmazonPage: page, proxyDeviceId: id, logger,
		formerRegistrationData: { frc: `context-${id}`, 'map-md': `metadata-${id}` },
		[client.deviceSerialSelectorKey]: device => device === id && `serial-${id}`,
	};
	const listening = Promise.withResolvers(), done = Promise.withResolvers();
	client.generateAlexaCookie(undefined, undefined, options, (err, data) => {
		// The library first reports the browser URL, then the registration result.
		if (err && err.message.startsWith('Please open ')) return listening.resolve();
		if (!options.proxyPort) return listening.reject(new Error('Proxy did not start'));
		done.resolve(data);
	});
	await listening.promise;
	t.after(() => new Promise(resolve => client.stopProxyServer(resolve)));
	return { id, origin: `http://${host}:${options.proxyPort}`, result: done.promise };
}

test('one browser can sign in on two proxy ports without sharing cookies or registration data', { timeout: 10000 }, async t => {
	const requests = [], registrations = [], failures = [];
	const asset = Promise.withResolvers();
	const replies = {
		'/auth/register': { response: { success: { tokens: { bearer: { access_token: 'fixture', refresh_token: 'fixture' } } } } },
		'/v1/devices/@self/capabilities': {},
		'/api/users/me': { marketPlaceDomainName: `www.${page}` },
		'/ap/exchangetoken/cookies': { response: { tokens: { cookies: { [`.${page}`]: [{ Name: 'session-id', Value: 'marketplace' }] } } } },
		'/api/language': {},
	};
	const site = http.createServer((req, res) => {
		const { pathname, searchParams } = new URL(req.url, `https://www.${page}`);
		if (pathname === '/late.js') return asset.resolve(res);
		if (replies[pathname]) {
			if (pathname === '/api/language') res.setHeader('set-cookie', 'csrf=fixture; Path=/');
			return res.end(JSON.stringify(replies[pathname]));
		}
		requests.push(req.headers.cookie || '');
		const id = searchParams.get('openid.oa2.client_id')?.slice('device:'.length) || searchParams.get('id');
		function redirect(next, cookies) {
			res.writeHead(302, { location: `https://www.${page}/ap/${next}`, 'set-cookie': cookies });
			res.end();
		}
		if (pathname === '/ap/signin') return redirect(`continue?id=${id}`, [
			`session-id=first-${id}; Domain=.${page}; Secure; HttpOnly; Path=/ap`, `challenge=step-${id}==; Path=/`,
		]);
		if (pathname === '/ap/continue') return redirect(`finish?id=${id}`, [`session-id=next-${id}; Path=/`, `ubid-main=own-${id}; Path=/`]);
		if (pathname === '/ap/finish') return redirect('maplanding?openid.oa2.authorization_code=fixture', [
			`session-token=final-${id}; HttpOnly; Path=/`, `sid=last-${id}`,
		]);
		res.writeHead(204, { 'set-cookie': [pathname === '/other' ? 'x-other=second-browser; Path=/' : `x-icon=${pathname[1]}; Path=/`] });
		res.end();
	});
	site.listen(0, host);
	await once(site, 'listening');
	t.after(() => new Promise(resolve => site.close(resolve)));
	// Both proxy traffic and the library's registration requests stay on loopback.
	t.mock.method(https, 'request', ({ method, path, headers, body }, respond) => {
		if (path === '/auth/register') registrations.push({ header: headers.Cookie, body: JSON.parse(body) });
		return http.request({ host, port: site.address().port, method, path, headers, agent: false }, respond);
	});
	let loggedForeign = false;
	const logger = line => { if (String(line).includes('prior-profile')) loggedForeign = true; };
	const a = await openProxy(t, 'a', logger), b = await openProxy(t, 'b', logger);
	assert.notEqual(a.origin, b.origin);
	const browser = new CookieJar();
	for (const name of ['session-id', 'at-main', 'frc', 'map-md', 'unrelated']) {
		browser.setCookieSync(`${name}=prior-profile; Path=/`, a.origin);
	}
	const metadata = id => [`frc=context-${id}`, `map-md=metadata-${id}`];
	// Report the failing stage only, never cookie values, even on an assertion failure.
	function check(label, header, expected) {
		const pairs = (header || '').split(/;\s*/).filter(Boolean);
		if (!isDeepStrictEqual(pairs.sort(), [...expected].sort())) failures.push(label);
	}
	async function visit(login, path, expected, jar = browser) {
		const url = new URL(path, login.origin);
		assert.ok(url.origin === login.origin);
		const headers = { cookie: jar.getCookieStringSync(url) };
		const [res] = await once(http.get(url, { agent: false, headers }), 'response');
		res.resume();
		check(`${login.id} ${url.pathname}`, requests.shift(), expected);
		for (const line of res.headers['set-cookie'] || []) jar.setCookieSync(line, url);
		return res.headers.location;
	}
	for (const login of [a, b]) login.next = await visit(login, '/', metadata(login.id));
	await visit(a, '/other', metadata('a'), new CookieJar());
	for (const login of [a, b]) {
		const { id } = login;
		const first = [`session-id=first-${id}`, `challenge=step-${id}==`];
		await visit(login, `/${id}.js`, first);
		login.next = await visit(login, login.next, [...metadata(id), ...first, `x-icon=${id}`]);
	}
	// An asset can still be in flight when the browser finishes signing in.
	const pending = once(http.get(`${a.origin}/late.js`, { agent: false }), 'response');
	const delayed = await asset.promise;
	for (const login of [a, b]) {
		const { id } = login;
		const current = [...metadata(id), `session-id=next-${id}`, `ubid-main=own-${id}`, `x-icon=${id}`];
		const end = await visit(login, login.next, [...current, `challenge=step-${id}==`]);
		if (login === a) {
			delayed.writeHead(204, { 'set-cookie': 'session-id=late; Path=/' });
			delayed.end();
			const [reply] = await pending;
			reply.resume();
			assert.ok(!reply.headers['set-cookie'], 'a late asset must not restore expired cookies');
		}
		assert.ok(end === `${login.origin}/cookie-success`);
		// Completed logins must not accumulate one new set of cookies per sign-in.
		const remaining = browser.getCookiesSync(login.origin);
		assert.ok(!remaining.some(c => c.value === `next-${id}` || c.value === `final-${id}`));
		assert.ok(remaining.some(c => c.key === 'unrelated' && c.value === 'prior-profile'));
		const data = await login.result;
		const registration = registrations.shift();
		assert.ok(data?.deviceId === id && registration?.body.auth_data.client_id === id);
		const expected = [...current, `session-token=final-${id}`, `sid=last-${id}`];
		check(`${id} register header`, registration.header, expected);
		check(`${id} register body`, registration.body.cookies.website_cookies.map(c => `${c.Name}=${c.Value}`).join('; '), expected);
		check(`${id} saved login`, data.loginCookie, expected);
		// The marketplace exchange starts with a clean jar, separate from loginCookie.
		check(`${id} local cookie`, data.localCookie, ['session-id=marketplace', 'csrf=fixture']);
	}
	if (loggedForeign) failures.push('logger');
	assert.deepEqual(failures, []);
});

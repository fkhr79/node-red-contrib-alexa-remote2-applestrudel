const AlexaRemote = require('alexa-remote2');
// alexa-cookie2 exports a singleton, but its constructor creates an independent proxy owner.
const AlexaCookie = require('alexa-cookie2').constructor;
const RefreshCookie = require('alexa-cookie2/guarded-refresh.js').constructor;
const registration = require('./push-registration');
const { profile } = require('./device-profile');
const regional = require('./regional-diagnostics');
const { openEndpoint, carryEndpoint } = require('./push-dispatch');
const tough = require('tough-cookie');
const tools = require('./common.js');
const known = require('./known-color-values.js');
const convert = require('./color-convert.js');
const deltaE = require('./delta-e.js');
const DEBUG_THIS = tools.DEBUG_THIS;
const REQUEST_RATE_LIMIT_EXPIRATION_IN_M = 5;

function requireUncached(mod) {
	delete require.cache[require.resolve(mod)];
	return require(mod);
}

// The cookie library delivers the proxy's listening notice as a non-final error.
function isProxyPrompt(err) {
	return /^You can try to get the cookie manually by opening https?:\/\/.*\/ with your browser\.$/.test(err?.message) ||
		/^Please open https?:\/\/.*\/ with your browser and login to Amazon\. The cookie will be output here after successfull login\.$/.test(err?.message);
}

function isAuthError(err) {
	if (!err) return false;
	const code = Number(err.statusCode || err.code);
	if (code === 401 || code === 403) return true;
	const message = String(err.message || '').toLowerCase();
	return message.includes('401') || message.includes('403') || message.includes('unauthorized') || message.includes('forbidden');
}

function getHeader(headers, name) {
	if (!headers) return undefined;
	const lowerName = name.toLowerCase();
	const key = Object.keys(headers).find(candidate => candidate.toLowerCase() === lowerName);
	return key ? headers[key] : undefined;
}

function normalizeSetCookieHeaders(setCookie) {
	if (!setCookie) return [];
	return (Array.isArray(setCookie) ? setCookie : [setCookie])
		.map(cookie => String(cookie || '').split(';')[0].trim())
		.filter(Boolean);
}

function mergeCookieStrings(existingCookie, setCookie) {
	const cookieMap = new Map();
	const addCookie = cookie => {
		const separator = cookie.indexOf('=');
		if (separator <= 0) return;
		cookieMap.set(cookie.slice(0, separator).trim(), cookie.trim());
	};

	String(existingCookie || '').split(';').map(cookie => cookie.trim()).filter(Boolean).forEach(addCookie);
	normalizeSetCookieHeaders(setCookie).forEach(addCookie);
	return Array.from(cookieMap.values()).join('; ');
}

// my own implementation to keep track of the value on errors, for debugging
function promisify(fun, withRefresh) {
	return (function () {
		const args = Array.from(arguments);
		const call = () => new Promise((resolve, reject) => {
			fun.bind(this)(...args, (err, val) => {
				if (err) {
					if (typeof err === 'object') {
						err.value = val;
					}
					reject(err);
				}
				else {
					resolve(val);
				}
			});
		});

		return withRefresh.call(this, call);
	});
}
function stringForCompare(str) {
	return String(str).replace(/[^a-z0-9]/ig, '').toLowerCase();
}

function ensureMatch(response, template) {
	if (!tools.matches(response, template)) throw new Error('unexpected response layout');
}

function isHexColor(str) {
	if (str.startsWith('#')) str = str.slice(1);
	if (str.length !== 6) return false;
	for (const c of str) if (Number.isNaN(parseInt(c, 16))) return false;
	return true;
}

class AlexaRemoteExt extends AlexaRemote {
	// getAlexaCookie() can return a shared module. Only close proxies started here.
	#proxyCookie;
	#browserRegistration = 0;
	#cookieRefresh;
	#openingProxy;
	#signIn;
	#pendingInit;

	constructor(options = {}) {
		super(options);
		this.context = options.context; // Node-RED global
		this.options = options;

		this.cookieJar = new tough.CookieJar();

		const { AlexaAuthController } = require('./auth/auth-controller');
		const { TokenStore } = require('./auth/token-store');
		const { OAuthDevice } = require('./auth/oauth-device');

		this.tokenStore = new TokenStore(this.context.global);
		this.oauth = new OAuthDevice(options);
		this.auth = new AlexaAuthController(this.tokenStore, this.oauth);
		this.loggedIn = false;

		// blacklist: ^(?:\t|[ ]{4})(?![A-z]*constructor)[A-z]*\((?![^\)]*callback)[^\)]*\)
		const names = [
			// smarthome
			'getSmarthomeDevices',
			'getSmarthomeEntities',
			'getSmarthomeGroups',
			'getSmarthomeBehaviourActionDefinitions',
			'discoverSmarthomeDevice',
			'deleteAllSmarthomeDevices',
			// echo
			'getDevices',
			'getMedia',
			'getPlayerInfo',
			'getDeviceNotificationState',
			'getDevicePreferences',
			'getDeviceStatusList',
			'getNotifications',
			'getBluetooth',
			'getWakeWords',
			'renameDevice',
			'deleteDevice',
			'setTunein',
			'setDoNotDisturb',
			'setAlarmVolume',
			'getDoNotDisturb',
			'sendCommand',
			// other
			'getAccount',
			'getContacts',
			'getConversations',
			'getAutomationRoutines',
			'getMusicProviders',
			'getActivities',
			'getCustomerHistoryRecords',
			'getHomeGroup',
			'getCards',
			'sendTextMessage',
			'deleteConversation',

			// 'connectBluetooth',
			// 'unpaireBluetooth',
			// 'disconnectBluetooth',

			'getListsV2',
			'getList',
			'getListItems',
			'addListItem',
			'updateListItem',
			'deleteListItem'
		];

		for (const name of names) {
			if (typeof this[name] === 'function') {
				this[name + 'Promise'] = promisify(this[name], this.#withRefresh);
			}
		}

		this.disposedExt = false;
		this.errorMessagesExt = {};
		this.smarthomeSimplifiedByEntityIdExt = new Map();
		this.smarthomeRequestsRateLimit = new Map();
		this.routineByIdExt = new Map();
		this.routineByUtteranceExt = new Map();
		this.musicProvidersExt = [];
		this.deviceByIdExt = new Map();
		this.deviceByNameExt = new Map();
		this.bluetoothStateByIdExt = new Map();
		this.wakeWordByIdExt = new Map();
		this.notificationByIdExt = new Map();
		this.notificationByNameExt = new Map();
		this.notificationUpdatesExt = [];
		this.notificationUpdatesRunning = false;

		this.colorNamesExt = new Set();
		this.colorNameToLabelExt = new Map();
		this.compareToColorNameExt = new Map();
		this.colorNameToHexExt = new Map();

		this.colorTemperatureNamesExt = new Set();
		this.colorTemperatureNameToLabelExt = new Map();
		this.compareToColorTemperatureNameExt = new Map();
		this.colorTemperatureNameToKelvinExt = new Map();

		this.logWarn = () => { };

		// Standalone renewals can be saved immediately. During init, setCookie
		// fires before the authentication check, sometimes more than once.
		this.on('cookie', () => {
			if (!this.#pendingInit) this.emit('cookie-ready');
		});

		// Forward Do Not Disturb updates to flows that listen for Unknown Command.
		this.on('ws-dnd-state-change', () => this.emit('ws-unknown-command', 'PUSH_DND_STATE_CHANGE'));
	}

	_rateLimitRequestHasExpired(date) {
		const expirationDate = Date.now() - REQUEST_RATE_LIMIT_EXPIRATION_IN_M * 60 * 1000;
		return expirationDate > date;
	}

	_requestRateLimitCheck(key) {
	    if (this.smarthomeRequestsRateLimit.has(key)) {
            if (this._rateLimitRequestHasExpired(this.smarthomeRequestsRateLimit.get(key))) {
                this.smarthomeRequestsRateLimit.set(key, Date.now());
            } else {
                throw new Error('Too many request. Try again in ' + REQUEST_RATE_LIMIT_EXPIRATION_IN_M + ' minutes.');
            }
	    } else {
	        this.smarthomeRequestsRateLimit.set(key, Date.now());
	    }
	}

	// Account reset retires this client while its outstanding requests can still complete.
	assertActiveExt() {
		if (this.disposedExt) throw new Error('Account was reset.');
	}

	async initExt(config, proxyActiveCallback = () => { }, logWarn = () => { }, logError = () => { }) {
		this.logWarn = logWarn;
		this.logError = logError;

		const value = await new Promise((resolve, reject) => this.init(config, (err, val) => {
			if (err) {
				if (isProxyPrompt(err)) {
					const url = `http://${config.proxyOwnIp}:${config.proxyPort}`;
					proxyActiveCallback(url);
				} else {
					reject(err);
				}
			}
			else {
				resolve(null);
			}
		}));

		this.assertActiveExt();
		await this.checkAuthenticationExt().then(authenticated => {
			if (!authenticated) throw new Error('Authentication unsuccessful');
		}).catch(error => {
			error.message = `Authentication failed: "${error.message}"`;
			throw error;
		});

		await this.updateExt();
		this.assertActiveExt();

		this.on('ws-notification-change', payload => {
			this.updateNotificationsExt(payload.eventType, payload.notificationId, String(payload.notificationVersion));
		});
		
		return this.cookieData || value;
	}
    
	// Capture the sign-in when scheduling each callback. Only that sign-in may
	// select the service endpoint and start its push connection.
	#signInCallback(next, login = this.#signIn) {
		if (!login) return next;
		return (...args) => {
			if (login.superseded()) return login.callback?.(new Error('Sign-in superseded.'));
			const previous = this.#signIn;
			this.#signIn = login;
			try { return next(...args); }
			finally { this.#signIn = previous; }
		};
	}

	// Report cancellation to the original caller so initialization cannot resume
	// with an existing cookie after a superseded refresh.
	init(config, callback, refreshCallback = callback) {
		if (config && typeof config === 'object') {
			config.deviceProfile = profile;
			config.strictAuthStatus = true;
			config.openPushEndpoint = push => openEndpoint(this, push);
			config.userAgent ||= profile.browserUserAgent;
		}
		regional.reset(this);
		// A proxy prompt is not final. A recursive retry or a replacement init
		// takes ownership of the result, even if it calls back into this one.
		const login = this.#pendingInit = {};
		login.superseded = this.#superseded(login);
		login.callback = (...args) => {
			const [error] = args;
			if (this.#pendingInit === login && !isProxyPrompt(error)) {
				this.#pendingInit = null;
				if (!error && !this.disposedExt) this.emit('cookie-ready');
			}
			return callback?.apply(this, args);
		};
		return this.#signInCallback(super.init.bind(this), login)(config, login.callback, refreshCallback);
	}

	// Bind the customer status check to the caller of either request signature:
	// httpsGet(path, cb, flags) or httpsGet(false, path, cb, flags).
	httpsGet(noCheck, path, callback, flags = {}) {
		if (noCheck === true) return super.httpsGet(noCheck, path, callback, flags);
		const login = { superseded: this.#superseded(), callback: noCheck === false ? callback : path };
		return this.#signInCallback(super.httpsGet.bind(this), login)(noCheck, path, callback, flags);
	}

	checkAuthentication(callback) {
		const login = this.#signIn;
		if (!login?.browser) return super.checkAuthentication(this.#signInCallback(callback));
		// The library normally tolerates a rejected check just after registration.
		// Do not publish this device or start push for an unconfirmed browser login.
		return super.checkAuthentication(this.#signInCallback((valid, error) => {
			if (valid === false) return login.callback(new Error('Browser sign-in rejected.'));
			return callback(valid, error);
		}));
	}

	// Preserve the authentication trace while measuring the HTTP response and any retries.
	httpsGetCall(path, callback, flags, trace) {
		return regional.observe(this, path, callback, done => super.httpsGetCall(path, done, flags, trace));
	}

	getEndpoints(callback) {
		return super.getEndpoints(this.#signInCallback(callback));
	}

	// The proxy changes on opening, but requests can still use the old cookie
	// until the browser registration is accepted. Invalidate them at both points.
	#superseded(init) {
		const owner = this.#proxyCookie;
		const version = this.#browserRegistration;
		return () => this.disposedExt || this.#proxyCookie !== owner || this.#browserRegistration !== version
			|| (init != null && this.#pendingInit !== init);
	}

	async refreshAlexaCookies() {
		this.assertActiveExt();
		// Two internal renewals can compete without either opening a new proxy.
		const superseded = this.#superseded(this.#pendingInit);
		const primaryOptions = this.options || {};
		const legacyOptions = this._options || {};
		const getTokenRegistrationData = data => tools.isObject(data) && data.loginCookie && data.refreshToken
			? data
			: undefined;
		// Prefer the active sign-in over registration data retained in the options.
		const tokenRegistrationData = getTokenRegistrationData(this.cookieData)
			|| getTokenRegistrationData(legacyOptions.formerRegistrationData)
			|| getTokenRegistrationData(primaryOptions.formerRegistrationData)
			|| getTokenRegistrationData(primaryOptions.cookie)
			|| getTokenRegistrationData(legacyOptions.cookie);
		const renew = () => this.#renewCookies(superseded, primaryOptions, legacyOptions, tokenRegistrationData);
		if (!legacyOptions.usePushConnection || !tokenRegistrationData) return renew();

		// A native refresh sends its own PUT. Share the entire renewal, including
		// SPA fallback, but never wait for a superseded sign-in's response.
		const active = this.#cookieRefresh;
		if (active && !active.superseded()) return active.promise;
		const pending = this.#cookieRefresh = { superseded, promise: renew() };
		try { return await pending.promise; }
		finally { if (this.#cookieRefresh === pending) this.#cookieRefresh = null; }
	}

	async #renewCookies(superseded, primaryOptions, legacyOptions, tokenRegistrationData) {
		const existingStructuredCookieData = tokenRegistrationData
			|| [primaryOptions.cookie, legacyOptions.cookie, this.cookieData]
				.find(cookieData => tools.isObject(cookieData));
		const snapshotProperty = (target, property) => ({
			target,
			property,
			hasOwn: !!target && Object.prototype.hasOwnProperty.call(target, property),
			value: target && target[property],
		});
		const snapshotProperties = (target, properties) => properties.map(property => snapshotProperty(target, property));
		const refreshStateSnapshots = [
			...snapshotProperties(this, ['cookie', 'csrf', 'macDms', 'cookieData']),
			...snapshotProperties(primaryOptions, ['cookie', 'csrf', 'macDms', 'formerRegistrationData']),
			...snapshotProperties(legacyOptions, ['cookie', 'csrf', 'macDms', 'formerRegistrationData']),
			...snapshotProperties(primaryOptions.headers, ['Cookie', 'csrf']),
			...snapshotProperties(legacyOptions.headers, ['Cookie', 'csrf']),
		];
		const restoreRefreshState = () => {
			refreshStateSnapshots.forEach(snapshot => {
				if (!snapshot.target) return;
				if (snapshot.hasOwn) {
					snapshot.target[snapshot.property] = snapshot.value;
				}
				else {
					delete snapshot.target[snapshot.property];
				}
			});
		};

		// Prefer alexa-remote2's native refresh flow when we have saved proxy auth data.
		if (tokenRegistrationData) {
			try {
				const original = legacyOptions.usePushConnection && registration.snapshot(tokenRegistrationData);
				const refreshed = await new Promise((resolve, reject) => {
					// alexa-cookie2 keeps mutable options on the instance and writes into
					// formerRegistrationData before the refresh has finished.
					const isolate = legacyOptions.usePushConnection || this.#pendingInit;
					const cookie = isolate ? new RefreshCookie()
						: (this.alexaCookie ??= requireUncached('alexa-cookie2'));
					const options = isolate ? { ...legacyOptions } : legacyOptions;
					if (isolate) {
						// Native renewal registers its own capabilities, independently of the browser stream.
						delete options.pushRegistration;
						options.isRefreshSuperseded = superseded;
					}
					options.formerRegistrationData = isolate ? { ...tokenRegistrationData } : tokenRegistrationData;
					cookie.refreshAlexaCookie(options, (err, result) => err ? reject(err) : resolve(result));
				});

				if (superseded()) throw new Error('Sign-in superseded.');
				const refreshedCookieData = refreshed || this.cookieData || tokenRegistrationData;
				carryEndpoint(original, this.cookieData, refreshedCookieData);
				primaryOptions.cookie = refreshedCookieData;
				legacyOptions.cookie = refreshedCookieData;
				primaryOptions.formerRegistrationData = refreshedCookieData;
				legacyOptions.formerRegistrationData = refreshedCookieData;
				this.setCookie(refreshedCookieData);

				if (this.cookie && this.csrf) {
					primaryOptions.headers = primaryOptions.headers || {};
					primaryOptions.headers.Cookie = this.cookie;
					primaryOptions.headers['csrf'] = this.csrf;

					legacyOptions.headers = legacyOptions.headers || {};
					legacyOptions.headers.Cookie = this.cookie;
					legacyOptions.headers['csrf'] = this.csrf;
					return;
				}
			} catch (error) {
				if (superseded()) throw error;
				// Token refresh failed — fall through to SPA refresh below.
			}
		}

		let refreshedCookie;
		let refreshedCsrf;
		try {
			const normalizeAmazonPage = value => String(value || '')
				.replace(/^https?:\/\//, '')
				.replace(/^alexa\./, '')
				.replace(/\/.*$/, '');
			const normalizeHost = value => String(value || '')
				.replace(/^https?:\/\//, '')
				.replace(/\/.*$/, '');
			const amazonPage = normalizeAmazonPage(primaryOptions.amazonPage || legacyOptions.amazonPage);
			const alexaServiceHost = normalizeHost(primaryOptions.alexaServiceHost || legacyOptions.alexaServiceHost || primaryOptions.baseUrl || legacyOptions.baseUrl || this.baseUrl);
			const spaHost = amazonPage ? `alexa.${amazonPage}` : alexaServiceHost;
			if (!spaHost) {
				throw new Error('Missing amazonPage/alexaServiceHost for Alexa SPA URL (both options and _options are empty)');
			}

			const existingCookie = this.cookie
				|| (existingStructuredCookieData && existingStructuredCookieData.localCookie)
				|| getHeader(primaryOptions.headers, 'Cookie')
				|| getHeader(legacyOptions.headers, 'Cookie');
			const spaHeaders = {
				'Accept-Language': primaryOptions.acceptLanguage || legacyOptions.acceptLanguage || 'de-DE'
			};
			const userAgent = primaryOptions.userAgent || legacyOptions.userAgent;
			if (userAgent) {
				spaHeaders['User-Agent'] = userAgent;
			}
			if (existingCookie) {
				spaHeaders.Cookie = existingCookie;
			}

			const res = await this.auth.request({
				method: 'GET',
				url: `https://${spaHost}/spa/index.html`,
				headers: spaHeaders,
				followRedirect: true
			});

			if (!res || !res.headers) {
				throw new Error('No response headers from Alexa SPA');
			}
			if (!Number.isInteger(res.statusCode) || res.statusCode < 200 || res.statusCode >= 300) {
				throw new Error('Alexa SPA cookie refresh failed');
			}

			const setCookie = res.headers['set-cookie'];
			const responseSetCookie = normalizeSetCookieHeaders(setCookie);
			if (!responseSetCookie.length) {
				throw new Error('No Alexa cookies received');
			}

			const responseCookie = responseSetCookie.join('; ');
			refreshedCsrf = this._extractCsrf(responseCookie);
			if (!refreshedCsrf) {
				throw new Error('Alexa SPA cookies did not include csrf');
			}
			refreshedCookie = mergeCookieStrings(existingCookie, setCookie);
		}
		catch (error) {
			if (!superseded()) restoreRefreshState();
			throw error;
		}

		if (superseded()) throw new Error('Sign-in superseded.');
		this.cookie = refreshedCookie;
		this.csrf = refreshedCsrf;

		if (this.csrf && existingStructuredCookieData) {
			const refreshedCookieData = Object.assign({}, existingStructuredCookieData, {
				localCookie: this.cookie,
				csrf: this.csrf
			});
			this.cookieData = refreshedCookieData;
			primaryOptions.cookie = refreshedCookieData;
			legacyOptions.cookie = refreshedCookieData;
			primaryOptions.formerRegistrationData = refreshedCookieData;
			legacyOptions.formerRegistrationData = refreshedCookieData;

			if (this.csrf) {
				this.macDms = legacyOptions.macDms = legacyOptions.macDms || refreshedCookieData.macDms;
				this.emit('cookie', this.cookie, this.csrf, this.macDms);
			}
		}

    	primaryOptions.headers = primaryOptions.headers || {};
    	primaryOptions.headers.Cookie = this.cookie;
    	primaryOptions.headers['csrf'] = this.csrf;

    	legacyOptions.headers = legacyOptions.headers || {};
    	legacyOptions.headers.Cookie = this.cookie;
    	legacyOptions.headers['csrf'] = this.csrf;
	}

	_extractCsrf(cookie) {
    	const match = cookie.match(/csrf=([^;]+)/);
    	return match ? match[1] : null;
	}
	// Full updates and individual retries must update the same source status.
	async loadSourceExt(source, load) {
		try {
			await load.call(this);
			delete this.errorMessagesExt[source];
		} catch (error) {
			this.errorMessagesExt[source] = true;
			throw error;
		}
	}

	async loadOptionalExt(source, load, label = source) {
		try {
			await this.loadSourceExt(source, load);
		} catch {
			this.logWarn(new Error(`Failed to load ${label}.`));
		}
	}

	async loadSmarthomeExt() {
		// Color lookup depends on the devices, but has its own warning.
		await this.loadOptionalExt('smarthome', this.initSmarthomeSimplifiedExt, 'smarthome devices');
		await this.loadOptionalExt('colors', this.initSmarthomeColorsExt, 'smarthome colors');
	}

	async loadNotificationsExt() {
		await this.loadOptionalExt('notifications', this.initNotificationsExt);
		this._notificationChange();
	}

	async updateExt() {
		this.assertActiveExt();
		await Promise.all([
			this.initAccountExt(),
			this.loadSourceExt('devices', this.initDevicesExt),
			this.loadNotificationsExt(),
			this.loadOptionalExt('routines', this.initRoutinesExt),
			this.loadOptionalExt('musicProviders', this.initMusicProvidersExt, 'music providers'),
			this.loadSmarthomeExt(),
		]);

		this.assertActiveExt();
		//get customer id of logged in user
		this.ownerCustomerId = await this.getCustomerId();
		//tools.log({id:this.ownerCustomerId});
	}

	async initSmarthomeSimplifiedExt() {
		//throw new Error('TESTING');
		const [groups, entityByEntityId, deviceByApplianceId] = await Promise.all([
			this.getSmarthomeGroupsPromise().then(response => response.applianceGroups),
			this.getSmarthomeEntitiesPromise().then(entities => {
				if (!Array.isArray(entities)) {
					throw new Error(JSON.stringify(entities));
				}
				return new Map(entities.map(o => [o.id, o]));
			}),
			this.getSmarthomeDevicesPromise().then(response => {
				// Array.prototype.flat only supported since 11
				//tools.log({response:response}, 1);
				const locations = Object.values(response.locationDetails);
				//tools.log({locations:locations}, 1);
				const bridges = tools.flat(locations.map(o => Object.values(o.amazonBridgeDetails.amazonBridgeDetails)));
				//tools.log({bridges:bridges}, 1);
				const devices = tools.flat(bridges.map(o => Object.values(o.applianceDetails.applianceDetails)));
				//tools.log({devices:devices}, 0);
				return new Map(devices.map(o => [o.applianceId, o]));
			})
		]);

		this.smarthomeSimplifiedByEntityIdExt = new Map();
		for (const device of deviceByApplianceId.values()) {
			const properties = [];

			if (device.capabilities) {
				for (const capability of device.capabilities) {
					if (!capability.properties || !capability.properties.supported) continue;
					for (const property of capability.properties.supported) {
						properties.push(property.name);
					}
				}
			}


			const entity = entityByEntityId.get(device.entityId) || {};

			let isDuplicate = false;

			try {
				if (entity.providerData.relationships.find(x => x.type === 'isDuplicateOf')) {
					isDuplicate = true;
				}
			}
			catch (ex) {
			}

			// supportedOperations is enough? we don't care about unsupported operations anyway
			//
			// const uniqueActions = new Set();
			// for(const action of device.actions) {
			// 	uniqueActions.add(action);
			// }
			// for(const action of entity.supportedOperations || []) {
			// 	uniqueActions.add(action);
			// }
			// for(const action of entity.supportedProperties || []) {
			// 	uniqueActions.add(action);
			// }

			if (device.applianceTypes[0] === 'OTHER' && device.manufacturerName === 'AMAZON' && device.driverIdentity && device.driverIdentity.namespace === 'AAA') {
				// this is probably an Echo
				device.applianceTypes[0] = 'ECHO';
			}

			// common
			const entry = {};
			entry.entityId = device.entityId;
			entry.applianceId = device.applianceId;
			entry.name = device.friendlyName;
			entry.type = 'APPLIANCE';
			entry.actions = entity.supportedOperations || [];
			entry.properties = properties;
			entry.applianceTypes = device.applianceTypes;
			entry.isDuplicate = isDuplicate;
			// entry.actions = Array.from(uniqueActions);

			this.smarthomeSimplifiedByEntityIdExt.set(entry.entityId, entry);
		}
		for (const group of groups) {

			const entry = {};

			// group specific
			const applianceIds = group.applianceIds || [];
			const entityIds = applianceIds.map(id => deviceByApplianceId.get(id)).filter(o => o).map(o => o.entityId);
			entry.children = entityIds.map(id => this.smarthomeSimplifiedByEntityIdExt.get(id)).filter(x => x);

			const uniqueActions = new Set();
			const uniqueProperties = new Set();
			const uniqueTypes = new Set();
			for (const entity of entry.children) {
				for (const action of entity.actions) uniqueActions.add(action);
				for (const property of entity.properties) uniqueProperties.add(property);
				for (const type of entity.applianceTypes) uniqueTypes.add(type);
			}

			// common
			entry.groupId = group.groupId;
			entry.entityId = group.groupId.slice(group.groupId.lastIndexOf('.') + 1);
			entry.name = group.name;
			entry.type = 'GROUP';
			entry.actions = Array.from(uniqueActions);
			entry.properties = Array.from(uniqueProperties);
			entry.applianceTypes = Array.from(uniqueTypes);

			this.smarthomeSimplifiedByEntityIdExt.set(entry.entityId, entry);
		}
	}

	async initSmarthomeColorsExt() {
		let colorNamesRequired = false;
		for (const entity of this.smarthomeSimplifiedByEntityIdExt.values()) {
			if (entity.actions.includes('setColor')) {
				colorNamesRequired = true;
				break;
			}
		}

		let colorTemperatureNamesRequired = false;
		for (const entity of this.smarthomeSimplifiedByEntityIdExt.values()) {
			if (entity.actions.includes('setColorTemperature')) {
				colorTemperatureNamesRequired = true;
				break;
			}
		}

		if (!colorNamesRequired && !colorTemperatureNamesRequired) {
			return;
		}

		//throw new Error('TESTING');
		const definitions = await this.getSmarthomeBehaviourActionDefinitionsPromise();
		//const definitions = [];

		//tools.log({simplified: this.smarthomeSimplifiedByEntityId});

		// build color names
		// this is not required to succeed

		if (colorNamesRequired) {
			const colorNameOptions = definitions
				.find(x => x.id === 'setColor').parameters
				.find(x => x.name === 'colorName').constraint.options
				.map(option => {
					const hex = known.colorNameToHex.get(option.data);
					const rgb = hex && convert.hex2rgb(hex);
					const hsv = rgb && convert.rgb2hsv(rgb);

					const value = option.data;
					const label = option.displayName;
					//const label = hex ? `${option.displayName} (${hex})` : option.displayName;

					// sort by hue but put grayscale at the back
					let sortkey = !hsv ? Infinity : (hsv[1] !== 0) ? hsv[0] : (hsv[2] + 42);

					return {
						value: value,
						label: label,
						// hex: hex,
						// rgb: rgb,
						// hsv: hsv,
						// color: hex,
						sortkey: sortkey
					};
				})
				.sort((a, b) => a.sortkey - b.sortkey);

			this.colorNamesExt = new Set();
			this.colorNameToLabelExt = new Map();
			this.compareToColorNameExt = new Map();
			for (const { value, label } of colorNameOptions) {
				this.colorNamesExt.add(value);
				this.compareToColorNameExt.set(stringForCompare(value), value);
				this.colorNameToLabelExt.set(value, label);
			}

			this.colorNameToHexExt = new Map();
			for (const [name, hex] of known.colorNameToHex) {
				if (this.colorNamesExt.has(name)) {
					this.colorNameToHexExt.set(name, hex);
				}
			}
		}

		if (colorTemperatureNamesRequired) {
			const colorTemperatureNameOptions = definitions
				.find(x => x.id === 'setColorTemperature').parameters
				.find(x => x.name === 'colorTemperatureName').constraint.options
				.map(option => {
					const number = known.colorTemperatureNameToKelvin.get(option.data);
					const value = option.data;
					const label = option.displayName;
					//const label = number ? `${option.displayName} (${number})` : option.displayName;

					return {
						value: value,
						label: label,
						sortkey: number
					};
				})
				.sort((a, b) => a.sortkey - b.sortkey);

			this.colorTemperatureNamesExt = new Set();
			this.colorTemperatureNameToLabelExt = new Map();
			this.compareToColorTemperatureNameExt = new Map();
			for (const { value, label } of colorTemperatureNameOptions) {
				this.colorTemperatureNamesExt.add(value);
				this.colorTemperatureNameToLabelExt.set(value, label);
				this.compareToColorTemperatureNameExt.set(stringForCompare(value), value);
			}



			this.colorTemperatureNameToKelvinExt = new Map();
			for (const [name, kelvin] of known.colorTemperatureNameToKelvin) {
				if (this.colorTemperatureNamesExt.has(name)) {
					this.colorTemperatureNameToKelvinExt.set(name, kelvin);
				}
			}
		}
	}

	async initRoutinesExt() {
		//throw new Error('TESTING');
		const routines = await this.getAutomationRoutinesPromise();
		this.routineByIdExt = new Map(routines.map(o => [o.automationId, o]));
		this.routineByUtteranceExt = new Map(routines.filter(o => o.triggers && o.triggers[0] && o.triggers[0].type === 'CustomUtterance').map(o => [stringForCompare(o.triggers[0].payload.utterance), o]));
	}

	async initMusicProvidersExt() {
		//throw new Error('TESTING');
		this.musicProvidersExt = await this.getMusicProvidersPromise();
	}

	// short circuit default initializers
	prepare(callback) { callback && callback(); }
	initDeviceState(callback) { callback && callback(); }
	initWakewords(callback) { callback && callback(); }
	initBluetoothState(callback) { callback && callback(); }
	initNotifications(callback) { callback && callback(); }

	// overrides
	find(id) {
		let found;
		if (typeof id === 'object') return id;
		if (typeof id !== 'string') return null;
		if (found = this.deviceByIdExt.get(id)) return found;
		if (found = this.deviceByNameExt.get(stringForCompare(id))) return found;
	}


	findRoutineExt(id) {
		let found;
		if (typeof id === 'object') return id;
		if (typeof id !== 'string') return null;
		if (found = this.routineByIdExt.get(id)) return found;
		if (found = this.routineByUtteranceExt.get(stringForCompare(id))) return found;
	}

	async initAccountExt() {
		return this.getAccountPromise().then(response => {
			for (const account of response) {
				if (account.commsId) {
					this.commsId = account.commsId;
					break;
				}
			}
		});
	}

	_deviceChange() {
		this.deviceByNameExt = new Map(Array.from(this.deviceByIdExt.values(), o => [stringForCompare(o.accountName), o]));
		this.serialNumbers = {};
		for (const device of this.deviceByIdExt.values()) {
			this.serialNumbers[device.serialNumber] = device;
		}
		this.emit('change-device');
	}
	async initDevicesExt() {
		return this.getDevicesPromise().then(response => {
			if (!response || !Array.isArray(response.devices)) throw new Error('Invalid device list.');
			this.deviceByIdExt = new Map(response.devices.map(o => [o.serialNumber, o]));
			this._deviceChange();
		});
	}

	_notificationChange() {
		this.notificationByNameExt = new Map(Array.from(this.notificationByIdExt.values())
			.filter(o => o.type === 'Timer' ? o.timerLabel : o.reminderLabel)
			.map(o => [stringForCompare(o.type === 'Timer' ? o.timerLabel : o.reminderLabel), o]));

		this.emit('change-notification');
	}
	async initNotificationsExt() {
		//throw new Error('TESTING');
		return this.getNotificationsPromise().then(response => {
			if (!tools.matches(response, { notifications: [{ id: '' }] })) throw new Error(`unexpected notifications response: "${JSON.stringify(response)}"`);
			this.notificationByIdExt = new Map(response.notifications.map(o => [o.notificationIndex, o]));
		});
	}

	async updateNotificationsExt(type, id, version) {
		this.notificationUpdatesExt.push({ type: type, id: id, version: version });
		if (DEBUG_THIS) tools.log(`notification update added: ${type} ${id} @ ${version}`);

		if (this.notificationUpdatesRunning) return tools.log(`notification update already running...`);
		this.notificationUpdatesRunning = true;
		if (DEBUG_THIS) tools.log(`notification update starting...`);

		const applyAll = async () => {
			let update;
			while (update = this.notificationUpdatesExt.pop()) {
				const { type, id, version } = update;
				if (DEBUG_THIS) tools.log(`notification update popped: ${type} ${id} @ ${version}`);

				if (type === 'DELETE') {
					const notification = this.notificationByIdExt.get(id);
					if (!notification) {
						tools.log(`notification update apply but already gone: ${type} ${id} @ ${version}`);
						continue;
					}
					this.notificationByIdExt.delete(id);
					if (DEBUG_THIS) tools.log(`notification update apply: ${type} ${id} @ ${version} (previous version: ${notification && notification.version})`);
					this._notificationChange();
				}
				else {
					const notification = this.notificationByIdExt.get(id);
					if (notification && Number(notification.version) >= Number(version)) {
						tools.log(`notification update apply but we are already up to date: ${type} ${id} @ ${version}`);
						continue;
					}
					if (DEBUG_THIS) tools.log(`notification update apply: ${type} ${id} @ ${version} (previous version: ${notification && notification.version})`);
					await this.loadNotificationsExt();
				}
			}
		};

		await applyAll().then(() => {
			this.notificationUpdatesRunning = false;
			tools.log(`notification update ended successfully...`);
		}).catch(() => {
			this.notificationUpdatesRunning = false;
			tools.log(`notification update ended erronously...`);
			this.logWarn(new Error('Failed to update notifications.'));
		});
	}

	async refreshExt() {
		if (!this.cookie || !this.csrf) {
	        await this.refreshAlexaCookies();
	    }
	    return true;
	}

	resetExt() {
		regional.reset(this);
		this.disposedExt = true;
		registration.cancel(this);
		if (this.alexahttp2Push) {
			this.alexahttp2Push.on('error', this.logError);
		}

		if (this.readyState === 1) { 
			this.close();
		}

		this.#proxyCookie?.stopProxyServer();
		if (this.alexahttp2Push) {
			// Disconnect to stop automatic retries. Keep an error listener for network
			// errors that arrive while the socket is closing.
			const push = this.alexahttp2Push;
			const warn = this.logWarn;
			push.removeAllListeners();
			push.on('error', (e) => { if (typeof warn === 'function') warn(e); });
			push.disconnect();
			this.alexahttp2Push = null;
		}

		// The push error handler keeps its own logger; late loads must not update the account.
		this.logWarn = () => {};
		this.removeAllListeners();
	}

	async httpsGetPromise(noCheck, path, flags) {
		if (typeof noCheck !== 'boolean') {
			flags = path;
			path = noCheck;
			noCheck = false;
		}

		const request = () => new Promise((resolve, reject) => {
			const callback = (err, val) => err ? reject(err) : resolve(val);
			this.httpsGet(noCheck, path, callback, flags);
		});
		return this.#withRefresh(request, flags);
	}

	// Neither a late 401 nor a completed refresh may replay a request on a new login.
	#withRefresh(request, flags) {
		const superseded = this.#superseded();
		return request().catch(async error => {
			// Skip renewal for a strict HTTP 403: it can signal throttling rather than an expired sign-in.
			if (!isAuthError(error) || (flags?.failOnHttpError && error.statusCode === 403) || superseded()) {
				throw error;
			}

			await this.refreshAlexaCookies();
			if (superseded()) throw new Error('Sign-in superseded.');
			return request();
		});
	}

	// overrides
	generateCookie(email, password, callback) {
		regional.beginSignIn(this);
		// alexa-cookie2 also selects the browser when a cookie is unusable and login credentials are missing.
		const browserSignIn = this._options.proxyOnly || !email || !password || this._options.formerRegistrationData;
		// Cancel any pending capability request before the next sign-in can open a stream.
		registration.cancel(this);
		if (browserSignIn) {
			// Keep defaults and marketplace changes private until this sign-in reports them.
			const previous = { ...this._options };
			const options = { ...previous };
			const defer = options.usePushConnection;
			let cookie;
			const superseded = () => this.disposedExt || this.alexaCookie !== cookie;
			try {
				cookie = registration.createCookie(this, superseded, options);
			} catch {
				return callback(new Error(defer
					? 'Cannot prepare push registration with alexa-cookie2.'
					: 'Cannot prepare browser sign-in.'));
			}
			if (!cookie) return callback(Object.assign(new Error('Incomplete device registration.'), { code: 'ERR_DEVICE_IDENTITY' }));
			this.#proxyCookie?.stopProxyServer();
			this.#proxyCookie = this.alexaCookie = cookie;
			// alexa-cookie2 stores the server just before its first callback. Wait
			// only for that listen result, never for the browser or registration.
			const opening = Promise.withResolvers();
			const report = (err, data) => {
				if (this.#openingProxy === opening) {
					this.#openingProxy = null;
					opening.resolve();
				}
				if (superseded()) {
					cookie.stopProxyServer();
					return callback(new Error('Sign-in superseded.'));
				}
				// Publish only this login's changes: defaults and port on listen, then marketplace.
				for (const [key, value] of Object.entries(options)) {
					// Publish the push hook only after the returned device and tokens are accepted.
					if (key !== 'pushRegistration' && value !== previous[key]) this._options[key] = previous[key] = value;
				}
				if (err || !data) {
					if (!isProxyPrompt(err)) {
						options.pushRegistration?.cancel();
						cookie.stopProxyServer();
						this.#proxyCookie = null;
					}
					return callback(err, data);
				}
				this.#browserRegistration++;
				regional.reset(this);
				if (defer) {
					if (!registration.sameRegistration(data, this.cookieData)) this.authApiBearerToken = null;
					options.pushRegistration.accept(data);
				}
				return this.#signInCallback(callback, { superseded, callback, browser: true })(err, data);
			};
			const start = () => {
				if (superseded()) return report();
				this.#openingProxy = opening;
				try {
					return cookie.generateAlexaCookie(email, password, options, report);
				} catch (error) {
					if (this.#openingProxy !== opening) throw error; // callback already ran
					report(new Error('Cannot start the sign-in proxy.'));
				}
			};
			return this.#openingProxy ? this.#openingProxy.promise.then(start) : start();
		}
		// Give password sign-in its own cookie client so proxy cleanup stays with this account.
		this.#proxyCookie?.stopProxyServer();
		const cookie = this.alexaCookie = new AlexaCookie();
		this.#proxyCookie = this._options.setupProxy ? cookie : null;
		cookie.generateAlexaCookie(email, password, this._options, (err, data) => {
			if (this.disposedExt || this.alexaCookie !== cookie) {
				cookie.stopProxyServer();
				return callback(new Error('Sign-in superseded.'));
			}
			if (this.#proxyCookie === cookie && (err || !data)) {
				// The password fallback prefixes its listening notice with the login error.
				// Only accept a prompt for the address of this sign-in's own proxy.
				const { proxyOwnIp, proxyPort } = this._options;
				const start = err?.message?.lastIndexOf(`Please open http://${proxyOwnIp}:${proxyPort}/ `) ?? -1;
				if (start >= 0) {
					const prompt = new Error(err.message.slice(start));
					if (isProxyPrompt(prompt)) return callback(prompt, null);
				}
				cookie.stopProxyServer();
				this.#proxyCookie = null;
			}
			if (!err && data) regional.reset(this);
			callback(err, data);
		});
	}

	getAuthApiBearerToken(callback, tokenTrace) {
		if (!this._options?.usePushConnection || !this.cookieData) return super.getAuthApiBearerToken(callback, tokenTrace);
		const original = registration.snapshot(this.cookieData);
		const changed = () => this.disposedExt || !registration.sameRegistration(original, this.cookieData);

		// Complete the library's shared request once, so it drains its own waiters
		// before the replacement push starts. A late reply must not touch the new cache.
		const finish = (err, result) => {
			this.off('cookie', onCookie);
			if (!callback) return;
			const done = callback;
			callback = null;
			if (changed()) {
				// Prevent the replacement sign-in from reusing a bearer from this registration.
				this.authApiBearerToken = null;
				return done(new Error('Sign-in superseded.'));
			}
			done(err, result);
		};
		const onCookie = () => { if (changed()) finish(); };
		this.on('cookie', onCookie);
		return super.getAuthApiBearerToken(finish, tokenTrace);
	}

	initPushConnection() {
		if (this.disposedExt) return;
		super.initPushConnection();
	}

	// overrides
	refreshCookie(callback) {
		// Use the same native renewal and SPA fallback as requests that receive HTTP 401.
		const done = this.#signInCallback(callback);
		this.refreshAlexaCookies().then(() => done(null, this.cookieData || this.cookie), done);
	}

	async _routineRequest(path, disableRetries, payload) {
		const flags = payload === undefined ? {} : { method: 'POST', data: JSON.stringify(payload) };
		if (!disableRetries) return this.httpsGetPromise(path, flags);

		// Run the periodic sign-in check with retries disabled too, so throttling
		// cannot delay an alert until it is no longer relevant.
		if (Date.now() - (this.lastAuthCheck || 0) >= 30 * 60 * 1000) {
			if (!this.cookie || !this.csrf) await this.refreshAlexaCookies();
			const status = await this._routineRequestWithoutRetries('/api/customer-status');
			if (!status) throw new Error('Request failed');
			this.lastAuthCheck = Date.now();
		}
		return this._routineRequestWithoutRetries(path, flags);
	}

	async _routineRequestWithoutRetries(path, flags) {
		// Skip the implicit status check; the request still handles HTTP 401.
		const response = await this.httpsGetPromise(true, path, { ...flags, failOnHttpError: true });
		// Reject throttling in successful HTTP responses before a volume lookup can
		// fall back to regular speech. Limit the check to error fields, not song titles.
		const details = typeof response === 'string' ? [response] :
			[response?.message, response?.__type, response?.code, response?.error];
		if (details.some(value => typeof value === 'string' && /ThrottlingException|Rate exceeded|Too many requests/.test(value))) {
			throw new Error('Request failed');
		}
		return response;
	}

	async getRoutineMediaExt(device, disableRetries = false) {
		if (!disableRetries) return this.getMediaPromise(device);

		// Request the resolved device directly so the media lookup honors the retry policy.
		const query = new URLSearchParams({
			deviceSerialNumber: device.serialNumber, deviceType: device.deviceType, screenWidth: 1392
		});
		return this._routineRequest(`/api/media/state?${query}&_=%t`, disableRetries);
	}

	async sendSequenceNodeExt(sequenceNode, disableRetries = false) {
		const wrapperNode = {
			'@type': 'com.amazon.alexa.behaviors.model.Sequence',
			startNode: sequenceNode
		};

		const requestData = {
			behaviorId: 'PREVIEW',
			sequenceJson: JSON.stringify(wrapperNode),
			status: 'ENABLED',
		};

		//tools.log({sequenceNode: sequenceNode});

		return this._routineRequest('/api/behaviors/preview', disableRetries, requestData);
	}

	findSmarthomeEntityExt(id) {
		if (typeof id !== 'string' || !this.smarthomeSimplifiedByEntityIdExt) return undefined;

		// by entityId
		let entity = this.smarthomeSimplifiedByEntityIdExt.get(id);
		if (entity) return entity;

		// by applianceId
		for (const entity of this.smarthomeSimplifiedByEntityIdExt.values()) {
			if (entity.applianceId === id) return entity;
		}

		// by name
		const lowercase = id.toLowerCase();
		for (const entity of this.smarthomeSimplifiedByEntityIdExt.values()) {
			if (entity.name.toLowerCase() === lowercase) return entity;
		}

		return undefined;
	}

	async findSmarthomeEntityExtAsync(id) {
		const entity = findSmarthomeEntityExt(id);
		if (!entity) throw new Error(`smarthome entity not found: "${id}"`);
		return entity;
	}

	findSmarthomeColorNameExt(arg) {
		if (typeof arg !== 'string') return undefined;

		if (!arg.startsWith('#')) {
			const string = stringForCompare(arg);
			const name = this.compareToColorNameExt.get(string);
			if (name) return name;
		}

		if (!isHexColor(arg)) return undefined;

		const target = convert.hex2lab(arg);
		let closestDelta = Infinity;
		let closestName;

		for (const [name, hex] of this.colorNameToHexExt) {
			const lab = convert.hex2lab(hex);
			const delta = deltaE(target, lab);
			if (delta < closestDelta) {
				closestDelta = delta;
				closestName = name;
			}
		}

		return closestName;
	}

	findSmarthomeColorTemperatureNameExt(arg) {
		const type = typeof arg;
		if (type === 'string' && !arg.startsWith('#')) {
			const string = stringForCompare(arg);
			const name = this.compareToColorTemperatureNameExt.get(string);
			if (name) return name;
		}

		let target;
		const number = Number(arg);
		if (!Number.isNaN(number)) {
			target = convert.tmp2lab(number);
		}
		else if (isHexColor(arg)) {
			target = convert.hex2lab(arg);
		}

		if (!target) {
			return undefined;
		}

		let closestDelta = Infinity;
		let closestName;

		for (const [name, kelvin] of this.colorTemperatureNameToKelvinExt) {
			const lab = convert.tmp2lab(kelvin);
			const delta = deltaE(target, lab);
			if (delta < closestDelta) {
				closestDelta = delta;
				closestName = name;
			}
		}

		return closestName;
	}

	// requests like ['Lamp 1', '1234-DEAD-BEEF-5678' }]
	async querySmarthomeDeviceStatesExt(requests) {
	    this._requestRateLimitCheck(JSON.stringify(requests));

		const entities = requests.map(request => this.findSmarthomeEntityExt(request.entity));
		const nativeRequests = entities.filter(e => e).map(entity => ({
			entityType: entity.type,
			entityId: entity.applianceId,
		}));

		const response = await querySmarthomeDevicesRawExt(nativeRequests);
		if (!tools.matches(response, { deviceStates: [{}], errors: [{}] }, 2)) {
			throw new Error('unexpected response layout');
		}

		const states = response.deviceStates;
		const errors = response.errors;

		return [states, errors];
	}

	async querySmarthomeDevicesExt(stateRequests) {
   	    this._requestRateLimitCheck(JSON.stringify(stateRequests));

		/*
		'stateRequests': [
			{
				'entityId': 'AAA_SonarCloudService_00:17:88:01:04:1D:4C:A0',
				'entityType': 'APPLIANCE'
			}
		]
		*/

		const flags = {
			method: 'POST',
			data: JSON.stringify({
				'stateRequests': stateRequests
			})
		};

		return this.httpsGetPromise('/api/phoenix/state', flags);
	}

	async executeSmarthomeDeviceActionExt(controlRequests) {
	    this._requestRateLimitCheck(JSON.stringify(controlRequests));
		/*
        {
            'controlRequests': [
                {
                    'entityId': 'bbd72582-4b16-4d1f-ab1b-28a9826b6799',
                    'entityType':'APPLIANCE',
                    'parameters':{
                        'action':'turnOn'
                    }
                }
            ]
		}
		*/

		const flags = {
			method: 'PUT',
			data: JSON.stringify({
				'controlRequests': controlRequests
			})
		};

		return this.httpsGetPromise('/api/phoenix/state', flags);
	}

	async deleteSmarthomeDeviceExt(id) {
		return new Promise((resolve, reject) => {
			const entity = this.findSmarthomeEntityExt(id);
			if (!entity || entity.type !== 'APPLIANCE') throw new Error(`smarthome device not found: "${id}"`);
			this.deleteSmarthomeDevice(entity.applianceId, (err, val) =>
				err ? reject(err) : resolve(val)
			);
		});
	}

	async deleteSmarthomeGroupExt(id) {
		return new Promise((resolve, reject) => {
			const entity = this.findSmarthomeEntityExt(id);
			if (!entity || entity.type !== 'GROUP') throw new Error(`smarthome group not found: "${id}"`);
			this.deleteSmarthomeGroup(entity.groupId, (err, val) =>
				err ? reject(err) : resolve(val)
			);
		});
	}

	async deleteAllSmarthomeDevicesExt() {
		return new Promise((resolve, reject) => {
			this.deleteAllSmarthomeDevices((err, val) =>
				err ? reject(err) : resolve(val)
			);
		});
	}

	// type like "TASK" or "SHOPPING_ITEM"
	async getListExt(type = 'TASK', size = 100) {
		if (!['TASK', 'SHOPPING_ITEM'].includes(type)) throw new Error(`invalid list type: "${type}"`);
		return this.httpsGetPromise(`/api/todos?type=${type}&size=${size}&_=%t`);
	}

	// type like "TASK" or "SHOPPING_ITEM"
	async addListItemExt(type, text) {
		if (!['TASK', 'SHOPPING_ITEM'].includes(type)) throw new Error(`invalid list type: "${type}"`);

		const request = {
			type: type,
			text: text,
			createdDate: new Date().getTime(),
			completed: false,
			deleted: false,
		};

		return this.httpsGetPromise(`/api/todos`, {
			method: 'POST',
			data: JSON.stringify(request),
			headers: {
				'Content-Type': 'application/x-www-form-urlencoded; charset=UTF-8'
			}
		});
	}

	findNotificationExt(id) {
		let found;
		if (found = this.notificationByIdExt.get(id)) return found;
		if (found = this.notificationByNameExt.get(stringForCompare(id))) return found;
	}

	// type like "Reminder" or "Alarm" or "Timer"
	// status like "ON" or "OFF" or "PAUSED"
	createNotificationObjectExt(serialOrName, type, label, time, status = 'ON', sound = null) {
		const device = this.find(serialOrName);
		if (!device) throw new Error('device not found');
		if (!['Reminder', 'Alarm', 'Timer'].includes(type)) throw new Error(`invalid notification type: "${type}"`);
		if (!['ON', 'OFF', 'PAUSED'].includes(status)) throw new Error(`invalid notification status: "${status}"`);
		const timer = type === 'Timer';
		time = Number(timer ? tools.parseDuration(time) : new Date(time).getTime());
		if (Number.isNaN(time)) throw new Error('invalid date/time');
		const now = Date.now();
		const [Y, M, D, h, m, s, u] = timer ? [] : tools.dateToStringPieces(new Date(time));

		return {
			"alarmTime": timer ? 0 : time,
			"createdDate": now,
			"deferredAtTime": null,
			"deviceSerialNumber": device.serialNumber,
			"deviceType": device.deviceType,
			"extensibleAttribute": null,
			"geoLocationTriggerData": null,
			"id": `${device.deviceType}-${device.serialNumber}-${type.toLowerCase()}-${now}`,
			"lastUpdatedDate": now,
			"musicAlarmId": null,
			"musicEntity": null,
			"notificationIndex": `${type.toLowerCase()}-${now}`,
			"originalDate": timer ? null : `${Y}-${M}-${D}`,
			"originalTime": timer ? null : `${h}:${m}:${s}.${u}`,
			"personProfile": null,
			"provider": null,
			"rRuleData": type !== 'Reminder' ? null : {
				"byMonthDays": null,
				"byWeekDays": null,
				"flexibleRecurringPatternType": null,
				"frequency": null,
				"intervals": null,
				"nextTriggerTimes": null,
				"notificationTimes": null,
				"recurEndDate": null,
				"recurEndTime": null,
				"recurStartDate": null,
				"recurStartTime": null,
				"recurrenceRules": null
			},
			"recurringPattern": null,
			"remainingTime": timer ? time : 0,
			"reminderLabel": timer ? null : label,
			"skillInfo": null,
			"snoozedToTime": null,
			"sound": sound ? sound : {
				"displayName": "Simple Alarm",
				"folder": null,
				"id": "system_alerts_melodic_01",
				"providerId": "ECHO",
				"sampleUrl": "https://s3.amazonaws.com/deeappservice.prod.notificationtones/system_alerts_melodic_01.mp3"
			},
			"status": status,
			"targetPersonProfiles": null,
			"timeZoneId": null,
			"timerLabel": timer ? label : null,
			"triggerTime": 0,
			"type": type,
			"version": '1'
		};
	}

	changeNotificationObjectExt(notification, label, time, status, sound) {
		if (status && !['ON', 'OFF', 'PAUSED'].includes(status)) throw new Error(`invalid notification status: "${status}"`);

		const timer = notification.type === 'Timer';
		if (time) {
			time = Number(timer ? tools.parseDuration(time) : new Date(time).getTime());
			if (Number.isNaN(time)) throw new Error('invalid date/time');
		}

		if (timer) {
			if (status !== notification.status) notification.triggerTime = Date.now();
			if (label) notification.timerLabel = label;
			//if(time) notification.remainingTime = time;
			notification.remainingTime = time || null;
		}
		else {
			const [Y, M, D, h, m, s, u] = tools.dateToStringPieces(new Date(time));
			notification.reminderIndex = null;
			notification.isSaveInFlight = true;
			notification.isRecurring = !!notification.recurringPattern; // ?? i guess....
			if (status) notification.status = status;
			if (label) notification.reminderLabel = label;
			if (time) {
				notification.alarmTime = time;
				notification.originalDate = `${Y}-${M}-${D}`;
				notification.originalTime = `${h}:${m}:${s}.${u}`;
			}
		}

		if (status) notification.status = status;
		if (sound) notification.sound = sound;
	}

	async createNotificationExt(serialOrName, type, label, time, status, sound) {
		const notification = this.createNotificationObjectExt(serialOrName, type, label, time, status, sound);

		return this.httpsGetPromise(`/api/notifications/createReminder`, {
			data: JSON.stringify(notification),
			method: 'PUT',
		}).then(notification => {
			this.notificationByIdExt.set(notification.notificationIndex, notification);
			this._notificationChange();
			return notification;
		});
	}

	async changeNotificationExt(notification, label, time, status, sound) {
		const found = typeof notification === 'object' ? notification : this.findNotificationExt(notification);
		if (!found) throw new Error(`notification not found: "${notification}"`);
		const changed = tools.clone(found);
		this.changeNotificationObjectExt(changed, label, time, status, sound);

		return this.httpsGetPromise(`/api/notifications/${changed.id}`, {
			data: JSON.stringify(changed),
			method: 'PUT',
		}).then(notification => {
			this.notificationByIdExt.set(notification.notificationIndex, notification);
			this._notificationChange();
			return notification;
		});
	}

	async deleteNotificationExt(notification) {
		const found = typeof notification === 'object' ? notification : this.findNotificationExt(notification);
		if (!found) throw new Error(`notification not found: "${notification}"`);

		return this.httpsGetPromise(`/api/notifications/${found.id}`, {
			data: JSON.stringify(found),
			method: 'DELETE',
		}).then(response => {
			this.updateNotificationsExt('DELETE', found.notificationIndex, found.version);
			return response;
		});
	}

	async getSoundsExt(device) {
		const found = this.find(device);
		if (!found) throw new Error(`device not found: "${device}"`);
		const response = await this.httpsGetPromise(`/api/notification/migration/sounds?deviceSerialNumber=${found.serialNumber}&deviceType=${found.deviceType}&softwareVersion=${found.softwareVersion}&_=%t`);
		ensureMatch(response, { notificationSounds: [{}] });
		return response.notificationSounds;
	}

	async getDefaultSound(device, notificationType = 'Alarm') {
		const found = this.find(device);
		if (!found) throw new Error(`device not found: "${device}"`);

		return this.httpsGetPromise(`/api/notification/migration/default-sound?deviceSerialNumber=${found.serialNumber}&deviceType=${found.deviceType}&softwareVersion=${found.softwareVersion}&notificationType=${notificationType.toUpperCase()}&_=%t`);
	}

	async getDeviceNotificationStatesExt() {
		const response = await this.httpsGetPromise(`/api/device-notification-state&_=%t`);
		ensureMatch(response, { deviceNotificationStates: [{}] });
		return response.deviceNotificationStates;
	}

	async findAsync(device) {
		const found = this.find(device);
		if (!found) throw new Error(`device not found: "${device}"`);
		return found;
	}

	async getCustomerId() {
		const response = await new Promise((resolve, reject) => {
			const callback = (err, val) => err ? reject(err) : resolve(val);
			this.getUsersMe(callback);
		});
		ensureMatch(response, { id: '' });
		return response.id;
	}

	async checkAuthenticationExt() {
		return new Promise((resolve, reject) => {
			this.checkAuthentication((authenticated, error) =>
				error ? (isAuthError(error) ? resolve(false) : reject(error)) : resolve(authenticated)
			);
		});
	}

	async renameDeviceExt(device, name) {
		const found = await this.findAsync(device);
		return this.renameDevicePromise(found, name).then(response => {
			if (!tools.matches(response, { accountName: '', serialNumber: '' })) return response;
			found.accountName = response.accountName;
			//this.deviceByIdExt.set(response.serialNumber, response);
			this._deviceChange();
			return found;
		});
	}

	async deleteDeviceExt(device) {
		const found = await this.findAsync(device);
		return this.deleteDevicePromise(found).then(response => {
			this.deviceByIdExt.delete(found.serialNumber);
			this._deviceChange();
			return response;
		});
	}

	async validateRoutineNodeExt(node, disableRetries = false) {
		return this._routineRequest('/api/behaviors/operation/validate', disableRetries, node).then(response => {
			if (response.result !== 'VALID') throw new Error('invalid routine');
			node.operationPayload = response.operationPayload;
			return node;
		});
	}

	async pairBluetoothExt(device, bluetoothAddress) {
		const found = await this.findAsync(device);
		return this.httpsGetPromise(`/api/bluetooth/pair-sink/${found.deviceType}/${found.serialNumber}`, {
			method: 'POST',
			data: JSON.stringify({
				bluetoothDeviceAddress: bluetoothAddress
			})
		});
	}

	async unpairBluetoothExt(device, bluetoothAddress) {
		const found = await this.findAsync(device);
		return this.httpsGetPromise(`/api/bluetooth/unpair-sink/${found.deviceType}/${found.serialNumber}`, {
			method: 'POST',
			data: JSON.stringify({
				bluetoothDeviceAddress: bluetoothAddress,
				bluetoothDeviceClass: 'OTHER',
			})
		});
	}

	async disconnectBluetoothExt(device, bluetoothAddress) {
		const found = await this.findAsync(device);
		return this.httpsGetPromise(`/api/bluetooth/disconnect-sink/${found.deviceType}/${found.serialNumber}`, {
			method: 'POST'
		});
	}

	async getSkillsExt() {
		return this.httpsGetPromise(`https://skills-store.${this._options.amazonPage}/app/secure/your-skills-page?deviceType=app&ref-suffix=ysa_gw&pfm=A1PA6795UKMFR9&cor=DE&lang=en-us&_=%t`, {
			method: 'GET',
			headers: {
				'Accept': 'application/vnd+amazon.uitoolkit+json;ns=1;fl=0',
				// 'Accept-Encoding': 'gzip, deflate, br',
				'Accept-Language': 'en-US,en;q=0.9,de;q=0.8',
				'Connection': 'keep-alive',
				'Host': `skills-store.${this._options.amazonPage}`,
				'Origin': `https://alexa.${this._options.amazonPage}`,
				'Referer': `https://alexa.${this._options.amazonPage}/spa/index.html?returnFromLogin=1`,
				'Sec-Fetch-Mode': 'cors',
				'Sec-Fetch-Site': 'same-site',
			}
		}).then(response => {
			return response
				.find(o => o.block === 'data' && Array.isArray(o.contents))
				.contents
				.find(o => o.id === 'skillsPageData')
				.contents
				.products
				.map(o => ({
					id: o.productMetadata.skillId,
					name: o.title,
					type: o.productDetails.skillTypes[0]
				}));
		});
	}
}

module.exports = AlexaRemoteExt;

const util = require('util');
const fs = require('fs');
const readFileAsync = util.promisify(fs.readFile);
const EventEmitter = require('events');

const AlexaRemote = require('../lib/alexa-remote-ext.js');
const tools = require('../lib/common.js');
const { createAttemptLog, recordRegistration, traceWindow, capabilityTrace, tokenTrace, stalePushSignal, attemptId } = require('../lib/push-diagnostics');
const { watchPush } = require('../lib/regional-diagnostics');
const { startHttpPing } = require('../lib/push-http-ping');
const { cancel: cancelPushRegistration } = require('../lib/push-registration');
const pjson = require('../package.json')

// we are building all sorts of json payloads to send to the webpage when
// initializing the account (can be updated via an 'update' query or account.updateAlexa)
// they are built by the account.builders and stored in account.ui
// any error that happens during building these payloads are reported in
// the json payload account.ui.errors

const uiJsonBuilders = {
	devices: async (alexa, fresh = true) => {
		function getIcon(device) {
			switch(device.deviceFamily) {
				case 'TABLET':                        return 'f10a'; // tablet
				case 'VOX':                           return 'f007'; // user
				case 'THIRD_PARTY_AVS_MEDIA_DISPLAY': return 'f135'; // app
				case 'ECHO':                          return 'f270'; // amazon
				case 'FIRE_TV':                       return 'f06d'; // fire
				case 'WHA':                           return 'f247'; // object-group
				case 'AMAZONMOBILEMUSIC_ANDROID':     return 'f17b'; // android
				default:                              return 'f059'; // question-circle
			}
		}
	
		function getLabel(device) {
			return `&#x${getIcon(device)};  ${device.accountName}`
		}
	
		function getSortValue(device) {
			let value = device.accountName ? device.accountName.charCodeAt(0) : 0;
		
			switch(device.deviceFamily) {
				case 'ECHO':                          value -= 1000;
				case 'WHA':                           value -= 1000;
				case 'FIRE_TV':                       value -= 1000;
				case 'TABLET':                        value -= 1000;
				case 'VOX':                           value -= 1000;
				case 'THIRD_PARTY_AVS_MEDIA_DISPLAY': value -= 1000;
				case 'AMAZONMOBILEMUSIC_ANDROID':     value -= 1000;
				default:                              value -= 1000;
			}
		
			return value;
		}
	
		if(fresh) {
			await alexa.loadOptionalExt('devices', alexa.initDevicesExt);
		}
	
		return JSON.stringify(Array.from(alexa.deviceByIdExt.values())
       		.filter(d => d.deviceFamily != 'WHA' || d.clusterMembers.length > 0)
			.sort((a,b) => getSortValue(a) - getSortValue(b))
			.map(x => [x.serialNumber, getLabel(x), x.capabilities])
		);
	},
	smarthome: async (alexa, fresh = true) => {
		function getIcon(applianceType) {
			switch(applianceType) {
				case 'LIGHT':               return 'f0eb'; // lightbulb-o 
				case 'SWITCH':              return 'f205'; // toggle-on
				case 'THERMOSTAT':          return 'f2c9'; // thermometer-half
				case 'SMARTLOCK':           return 'f084'; // key
				case 'SCENE_TRIGGER':       return 'f144'; // play-circle
				case 'ACTIVITY_TRIGGER':    return 'f0f3'; // bell
				case 'HUB':                 return 'f233'; // server
				case 'ECHO': /*not native*/ return 'f270'; // amazon
				case 'OTHER':               return 'f2db'; // microchip
				default:                    return 'f128'; // question
			}
		}
	
		function getLabel(entity) {
			if(entity.type === 'APPLIANCE') {
				return entity.applianceTypes.map(getIcon).map(c => `&#x${c};`).join('') + `  ${entity.name}`;
			}
			else {
				const icon = 'f247'; // object-group
				return `&#x${icon};  ${entity.name}`; 
			}
		}

		if(fresh) {
			await alexa.loadSmarthomeExt();
		}
	
		const entityById = Array.from(alexa.smarthomeSimplifiedByEntityIdExt.values())
			.filter(e => !e.isDuplicate)
			.sort((a, b) => {
				if (a.type !== b.type) {
					return a.type === 'APPLIANCE' ? -1 : 1;
				}
	
				const an = a.name.toLowerCase();
				const bn = b.name.toLowerCase();
	
				return an < bn ? -1 : an > bn ? 1 : 0;
			})
			.reduce((obj, entity) => (obj[entity.entityId] =
				[getLabel(entity), entity.properties, entity.actions, entity.type],
				obj), {});
	
		const colorNames = Array.from(alexa.colorNameToLabelExt.entries());
		const colorTemperatureNames = Array.from(alexa.colorTemperatureNameToLabelExt.entries());
	
		//tools.log({smarthomeForUi: smarthomeForUi}, 10, 250);
		return JSON.stringify({
			entityById: entityById,
			colorNames: colorNames,
			colorTemperatureNames: colorTemperatureNames,
		});
	},
	bluetooth: async (alexa, fresh = true) => {
		function getLabel(device) {
			return device.friendlyName;
		}
	
		return JSON.stringify((await alexa.getBluetoothPromise()).bluetoothStates
			.filter(state => Array.isArray(state.pairedDeviceList))
			.reduce((o, state) => (o[state.deviceSerialNumber] = state.pairedDeviceList
				.map(device => [device.address, getLabel(device)]
			), o), {})
		);
	},
	notifications: async (alexa, fresh = true) => {
		function getLabel(not) {
			if(!tools.matches(not, { type: '', status: '', id: ''})) return `&#xf059;  ???`;
		
			const name = not.type === 'Timer' ? not.timerLabel : not.reminderLabel;
			const suffix = not.status === 'ON' ? '' : ` (${String(not.status).toLowerCase()})`;
			const icon = not.type === 'Timer' ? 'f017' : not.type === 'Alarm' ? 'f0f3' : not.type === 'Reminder' ? 'f073' : 'f059';
			const shortId = not.id.slice(not.id.lastIndexOf('-') + 1);
			const shortTime = (not.originalTime || '').slice(0, 5);
		
			return `&#x${icon};  ${name || (not.type === 'Alarm' ? shortTime : shortId)}${suffix}`;
		}

		const getSortValue = (noti) => {
			const name = noti.type === 'Timer' ? noti.timerLabel : noti.reminderLabel;		
		
			const nameValue = name ? name.charCodeAt(0) : 1000;
		
			const typeValue = 
					noti.type === 'Timer' ? 0
				: noti.type === 'Alarm' ? 10000
				: noti.type === 'Reminder' ? 20000
				: 30000;
		
			return nameValue + typeValue;
		};

		if (fresh) await alexa.loadNotificationsExt();

		return JSON.stringify(Array.from(alexa.notificationByIdExt.values())
			.sort((a,b) => getSortValue(a) - getSortValue(b))
			.map(noti => [noti.notificationIndex, getLabel(noti), noti.type, noti.deviceSerialNumber])
		);
	},
	routines: async (alexa, fresh = true) => {
		function getLabel(routine, smarthomeSimplifiedByEntityIdExt) {
			routine = tools.isObject(routine) && routine || {};
			const id = String(routine.automationId);
			const trigger = Array.isArray(routine.triggers) && routine.triggers[0] || {}; 
			const type = trigger.type || '';
			const disabled = routine.status === 'DISABLED';
			const suffix = disabled ? ' (disabled)' : '';
		
			// const shortId = 
			// 	  id.startsWith('amzn1.alexa.automation') 				? id.slice(id.lastIndexOf('-') + 1) 
			// 	: id.startsWith('amzn1.alexa.behaviors.preconfigured') 	? tools.keyToLabel(id.slice(id.lastIndexOf(':') + 1, tools.nthIndexOf(id, '_', 1)))
			// 	: '???';
		
			if(type.startsWith('Alexa.Trigger.Alarms')) {
				let action = type.slice(type.lastIndexOf('.') + 1);
				if(action === 'NotificationStopped') action = 'dismissed';
				return `&#xf0f3;  Alarm ${tools.keyToLabel(action)}${suffix}`; //bell
			}
		
			if(type.startsWith('Alexa.Trigger.Gadget.EchoButton')) {
				let action = type.slice(type.lastIndexOf('.') + 1);
				let shortId = trigger.payload.gadgetDsn.slice(-3);
				if(action === 'ButtonPress') action = 'pressed';
				return `&#xf111;  Button ${shortId} ${tools.keyToLabel(action)}${suffix}`; // circle
			}
		
			if(type === 'CustomUtterance') {
				const utterance = trigger.payload.utterance;
				return `&#xf130;  "${utterance}"`; // microphone
			}
		
			if(type === 'motionSensorDetectionStateTrigger') {
				const entityId = trigger.payload.target;
				const entity = smarthomeSimplifiedByEntityIdExt.get(entityId);
				const name = entity && entity.name || '???';
				return `&#xf047;  Motion in ${name}${suffix}`; // arrows
			}
		
			if(type === 'AbsoluteTimeSchedule') {
				const time = trigger.schedule && trigger.schedule.triggerTime || '??????';
				const formatted = `${time.slice(0,2)}:${time.slice(2,4)}:${time.slice(4,6)}`;
				return `&#xf017;  Schedule ${formatted}${suffix}`; // clock-o
			}
		
			return `&#xf059;  ${id}${suffix}`; // question-circle
		}

		if(fresh) {
			await alexa.loadOptionalExt('routines', alexa.initRoutinesExt);
		}

		return JSON.stringify(Array.from(alexa.routineByIdExt.values())
			.sort((a,b) => (a.status === 'DISABLED' ? 1 : -1) - (b.status === 'DISABLED' ? 1 : -1))
			.map(routine => [routine.automationId, getLabel(routine, alexa.smarthomeSimplifiedByEntityIdExt)]));
	},
	musicProviders: async(alexa, fresh = true) => {
		if(fresh) {
			await alexa.loadOptionalExt('musicProviders', alexa.initMusicProvidersExt, 'music providers');
		}

		return JSON.stringify(alexa.musicProvidersExt
			.filter(provider => provider.supportedOperations.includes('Alexa.Music.PlaySearchPhrase'))
			.map(provider => [provider.id, provider.displayName]));
	},
	skills: async(alexa, fresh = true) => {
		function getIcon(skill) {
			switch(skill.type) {
				case 'CUSTOM':           return 'f013'; // cog
				case 'SMART_HOME':       return 'f015'; // home
				case 'CONTENT':          return 'f1ea'; // newspaper-o
				default:                 return 'f059'; // question-circle
			}
		}
	
		function getLabel(skill) {
			return `&#x${getIcon(skill)};  ${skill.name}`;
		}

		return JSON.stringify((await alexa.getSkillsExt())
			.map(o => [o.id, getLabel(o)])
		);
	},
	lists: async (alexa, fresh = true) => {
		function getIcon(list) {
			switch(list.listType) {
				case 'SHOP':          return 'f07a'; // shopping-cart
				case 'TODO':          return 'f14a'; // check-square
				default:              return 'f03a'; // list
			}
		}
	
		function getName(list) {
			if(list.listName) return list.listName;
	
			switch(list.listType) {
				case 'SHOP':          return 'Shopping';
				case 'TODO':          return 'To-do';
				default:              return 'Unnamed';
			}
		}
	
		function getLabel(list) {
			return `&#x${getIcon(list)};  ${getName(list)}`;
		}
	
		return JSON.stringify((await alexa.getListsV2Promise())
			.filter(x => x.listStatus == 'ACTIVE')
			.map(x => [x.listId, getLabel(x)])
		);
	},
};

function accountHttpResponse(RED, property, label, req, res) {
	const account = RED.nodes.getNode(req.query.account);
	
	if(!account) {
		res.writeHead(400, {'Content-Type': 'text/plain'});
		return res.end(`Could not load ${label}: Account not deployed!`);
	}
	
	if(account.state.code !== 'READY') {
		res.writeHead(400, {'Content-Type': 'text/plain'});
		return res.end(`Could not load ${label}: Account not initialised!`);
	}
	
	// this won't throw, update failures are reported through ui.errors
	(req.query.refresh === '1' ? account.builders[property]() : Promise.resolve()).then(() => {
		if(!account.ui.hasOwnProperty(property)) {
			res.writeHead(500, {'Content-Type': 'text/plain'});
			return res.end(`Could not load ${label}: Account is missing "${property}" property!`);
		}

		res.writeHead(200, {'Content-Type': 'application/json'});
		res.end(typeof account.ui[property] === 'string' ? account.ui[property] : JSON.stringify(account.ui[property]));
	});
}

module.exports = function (RED) {
	let proxyCloseWindowHTML;
	try {
		proxyCloseWindowHTML = fs.readFileSync(require.resolve('../lib/cookie-success.html'), 'utf8');
	} catch {
		RED.log.warn('Applestrudel: could not load cookie-success.html. Using the default sign-in page.');
	}

	function AlexaRemoteAccountNode(input) {
		RED.nodes.createNode(this, input);

		tools.assign(this, ['authMethod', 'proxyOwnIp', 'proxyPort', 'cookieFile', 'refreshInterval', 'alexaServiceHost', 'pushDispatchHost', 'amazonPage', 'acceptLanguage', 'onKeywordInLanguage', 'userAgent'], input);
		this.usePushConnection = input.usePushConnection === 'on';
		this.autoQueryActivityOnTrigger = input.autoQueryActivityOnTrigger === "on";
		this.autoInit  = input.autoInit  === 'on';
		this.name = input.name;
		this.onKeywordInLanguage = input.onKeywordInLanguage;
		this.locale = this.acceptLanguage;
		this.refreshInterval = Number(this.refreshInterval) * 1000 * 60 * 60 * 24;
		if(this.refreshInterval < 15000) this.refreshInterval = NaN;

		this.alexa = new AlexaRemote({ context: this.context() }).setMaxListeners(32);
		this.emitter = new EventEmitter().setMaxListeners(128);
		this.initing = false;
		this.state = { code: 'UNINITIALISED', message: '' };
		this.debugCb = tools.nodeGetDebugCb(this);
		this.logCb = tools.nodeGetLogCb(this);
		const logPushAttempt = createAttemptLog(this);
		this.emitter.on('push-attempt', () => watchPush(this.alexa));
		this.warnCb = tools.nodeGetWarnCb(this);
		this.errorCb = tools.nodeGetErrorCb(this);

		this.refreshTimeoutStartTime = null;
		this.refreshTimeout = null;
		this.errorMessages = {};
		this.ui = {};
		this.builders = {};
		this.persistCookieData = () => {
			if (this.authMethod !== 'proxy' || !this.cookieFile || !this.alexa || !this.alexa.cookieData) return;
			const json = JSON.stringify(this.alexa.cookieData);
			try { fs.writeFileSync(this.cookieFile, json, 'utf8'); }
			catch (error) { this.warnCb(error); }
		};
		this.attachAlexaHandlers = () => {
			if (!this.alexa) return;
			this.alexa.on('cookie-ready', () => {
				// Account initialisation also has to finish loading devices before saving.
				if (!this.initing && this.state.code !== 'ERROR') this.persistCookieData();
			});
		};

		this.attachAlexaHandlers();

		// Only signal a change. The editor still needs read permission to fetch warnings.
		let lastErrors = '{}';
		const notifyErrorChange = () => {
			if (this.state.code !== 'READY' || this.ui.errors === lastErrors) return;
			lastErrors = this.ui.errors;
			if (RED.comms) RED.comms.publish('alexa-remote/errors-changed', true, false);
		};
		this.buildUiErrorJson = () => {
			const combined = {};
			for (const source of [this.errorMessages, this.alexa.errorMessagesExt]) {
				for (const key of Object.keys(source)) {
					if (source[key]) combined[key] = 'Data unavailable';
				}
			}
			this.ui.errors = JSON.stringify(combined);
			notifyErrorChange();
		};
		this.buildUiJson = async (fresh = true) => {
			await Promise.all(Object.values(this.builders).map(fn => fn(fresh)));
		};
		Object.keys(uiJsonBuilders).forEach(key => {
			this.builders[key] = async (fresh = true) => {
				const alexa = this.alexa;
				try {
					const json = await uiJsonBuilders[key](alexa, fresh);
					if (alexa !== this.alexa) return;
					this.ui[key] = json;
					delete this.errorMessages[key];
				} catch {
					if (alexa !== this.alexa) return;
					this.errorMessages[key] = true;
					this.warnCb(new Error(`Failed to load ${key}.`));
				}
				this.buildUiErrorJson();
			};
		});

		this.setState = function(code, message) {
			this.state = {
				code: code,
				message: message || code
			};
			this.emitter.emit('state', code, message);
			if (code === 'READY') notifyErrorChange();
		};
		// Both the shared node status and the rejected operation reach the editor.
		const accountError = message => {
			this.setState('ERROR', message);
			return new Error(message);
		};
		// Reset replaces the client. A pending operation belongs to that client only.
		const requireCurrent = (alexa, action = 'Initialisation') => {
			if (alexa !== this.alexa) throw new Error(`${action} was aborted!`);
		};
		const runAutomatic = pending => {
			const alexa = this.alexa;
			pending.catch(error => {
				if (alexa === this.alexa) this.errorCb(error);
			});
		};
		const clearRefreshTimeout = () => {
			clearTimeout(this.refreshTimeout);
			this.refreshTimeout = null;
		};
		this.renewTimeout = function(start = Date.now()) {
			clearRefreshTimeout();
			if (!this.refreshInterval || this.state.code !== 'READY') return;

			this.refreshTimeoutStartTime = start;
			this.refreshTimeout = setTimeout(() => {
				this.log('auto refreshing cookie...');
				runAutomatic(this.refreshAlexa());
			}, Math.max(0, start + this.refreshInterval - Date.now()));
		};
		this.resetAlexa = function () {
			clearRefreshTimeout();
			this.refreshTimeoutStartTime = null;
			if (!this.alexa) return;
			this.alexa.resetExt();
			this.initing = false;
			this.initialised = false;
			this.alexa = new AlexaRemote({ context: this.context() }).setMaxListeners(32);
			this.attachAlexaHandlers();

      this.ui.smarthome      = JSON.stringify({ entityById: {}, colorNames: [], colorTemperatureNames: []});
      this.ui.devices        = JSON.stringify([]);
      this.ui.notifications  = JSON.stringify([]);
      this.ui.routines       = JSON.stringify([]);
      this.ui.musicProviders = JSON.stringify([]);
      this.ui.bluetooth      = JSON.stringify({});
      this.ui.errors         = JSON.stringify({});
      this.ui.skills         = JSON.stringify([]);

			this.errorMessages = {};

			this.setState('UNINITIALISED');
		};

		// Without a file, keep only the device pair across Reset, not the session.
		let lastDevice;
		this.initAlexa = async function(input, ignoreFile = false, refreshing = false) {
			if(this.initing)  {
				this.debugCb('Already initializing Alexa!');
				return;
			}
			const active = this.state.code === 'READY' || refreshing ? this.alexa.cookieData : undefined;
			// Claim the client before any asynchronous work, including the cookie file read.
			this.resetAlexa();
			const alexa = this.alexa;
			this.initing = true;
			const initError = message => {
				cancelPushRegistration(alexa);
				requireCurrent(alexa);
				// Push may already be connected or retrying when the final account check fails.
				alexa.alexahttp2Push?.disconnect();
				this.initing = false;
				return accountError(refreshing ? 'Account refresh failed.' : message);
			};

			let config = {};
			tools.assign(config, ['proxyOwnIp', 'proxyPort', 'alexaServiceHost', 'pushDispatchHost', 'amazonPage', 'acceptLanguage', 'onKeywordInLanguage', 'userAgent', 'usePushConnection', 'autoQueryActivityOnTrigger'], this);
			config.pushTraceWindow = push => traceWindow(alexa, push);
			config.pushAttemptId = attemptId;
			config.stalePushSignal = stalePushSignal;
			config.tokenTrace = () => tokenTrace(alexa);
			config.capabilityTrace = () => capabilityTrace(alexa);
			config.onPushChannel = info => this.logCb(`Push channel ${JSON.stringify(info)}`);
			if (this.usePushConnection) {
				config.onStateSync = (result, setEndpoint) => {
					this.logCb(`SynchronizeState POST: ${result}`);
					if (setEndpoint !== 'pending') this.logCb(`SynchronizeState SetEndpoint: ${setEndpoint}`);
				};
				config.startHttpPing = (push, live) => startHttpPing(push, () =>
					this.alexa === alexa && alexa.alexahttp2Push === push && live());
			}
			// One safe info line per capability response, even outside a diagnostic window.
			config.onCapabilityResponse = (method, status) => {
				if ((method === 'PUT' || method === 'GET') && Number.isInteger(status) && status >= 100 && status <= 599) {
					this.logCb(`Capabilities ${method}: HTTP ${status}`);
				}
			};
			// Both libraries log sign-in data, including unprefixed JSON. Never forward
			// arbitrary lines to Debug, even when the diagnostic window is closed.
			config.logger = line => {
				if (typeof line !== 'string') return;
				if (line.startsWith('Alexa-Cookie: ')) return recordRegistration(alexa, line);
				// alexa-remote2 9.0.0 emits this exact line once at entry to connect(),
				// also on retries. Its forced refresh after HTTP 403 has a different line.
				if (line === 'Alexa-Remote: Update access token ...') return logPushAttempt(alexa);
				if (line === 'Alexa-Remote: Initialize HTTP2 Push Connection' ||
					line === 'Alexa-Remote HTTP2-PUSH: Initialization completed' ||
					line === 'Alexa-Remote HTTP2-PUSH: Send Ping') return this.debugCb(line);
				if (!line.startsWith('Alexa-Remote: Response')) return;
				const status = /^Alexa-Remote: Response(?:: Status: | Status |: No body \(code=)([1-5]\d{2})\b/.exec(line);
				if (status) return this.debugCb(`Alexa-Remote: HTTP ${status[1]}`);
				if (/^Alexa-Remote: Response: (401 Unauthorized|503 \.\.\. Retrying once|Timeout|Closed)$/.test(line)) this.debugCb(line);
			};
			config.refreshCookieInterval = 0;
			config.proxyLogLevel = 'warn';
			config.bluetooth = false;
			config.setupProxy = false;
			config.apiUserAgentPostfix = pjson.name + '/' + pjson.version;

			// Cookie authentication can fall back to a real browser registration.
			// Reuse it in memory only; input and files belong to the configured proxy method.
			const browserFallback = this.authMethod === 'cookie' && (lastDevice || active?.loginCookie);
			switch (browserFallback ? 'proxy' : this.authMethod) {
				case 'proxy':
					if (proxyCloseWindowHTML) config.proxyCloseWindowHTML = proxyCloseWindowHTML;
					config.proxyOnly = true; // should not matter					

					const loadProxyData = this.authMethod === 'proxy' && !ignoreFile;
					let cookieData;
					if (loadProxyData && tools.isObject(input) && input.loginCookie) {
						cookieData = tools.clone(input);
					} else if (loadProxyData && this.cookieFile) {
						try {
							const saved = await readFileAsync(this.cookieFile, 'utf8');
							if (saved.trim()) {
								cookieData = JSON.parse(saved);
								if (!cookieData?.loginCookie && !cookieData?.localCookie) throw new Error('Invalid sign-in file.');
							}
						} catch (error) {
							if (error.code !== 'ENOENT') {
								if (error.code === 'EISDIR' || error.code === 'EACCES') throw initError(`${error.code}: Check File Path.`);
								throw initError('Cannot read saved sign-in. Check File Path or use Fresh Authentication.');
							}
						}
						requireCurrent(alexa);
					}
					if (!ignoreFile) {
						if (!cookieData && active?.loginCookie) cookieData = tools.clone(active);
						// A saved login may need the browser again even if its local cookie is missing.
						config.formerRegistrationData = cookieData || lastDevice;
					}
					if (refreshing) config.requireCookieRefresh = true;
					config.cookie = cookieData;
					config.cookieJustCreated = !cookieData;

					// Prefer the marketplace from saved cookie data (set by
					// Amazon's getUserData) over the configured value.
					if (cookieData && cookieData.amazonPage && cookieData.amazonPage !== config.amazonPage) {
						this.warnCb(`amazonPage corrected: "${config.amazonPage}" → "${cookieData.amazonPage}"`);
						config.amazonPage = cookieData.amazonPage;
					}
					break;
				case 'cookie':
					tools.assign(config, ['cookie'], this.credentials);
					config.cookieJustCreated = false;
					break;
				case 'password':
					tools.assign(config, ['email', 'password'], this.credentials);
					config.cookieJustCreated = false;
					break;
			}

			if (!config.amazonPageProxyLanguage) config.amazonPageProxyLanguage = config.acceptLanguage && config.acceptLanguage.replace('-', '_') || undefined;

			// guess authentication method that AlexaRemote will use
			// useful if we want to drive init by input
			// currently initType should not differ this.authMethod
			const initType = config.cookie ? (config.cookie.loginCookie ? 'proxy' : 'cookie') : (config.email && config.password ? 'password' : 'proxy');

			switch(initType) {
				case 'proxy': this.setState('INIT_PROXY'); break;
				case 'cookie': this.setState('INIT_COOKIE'); break;
				case 'password': this.setState('INIT_PASSWORD'); break;
			}

			this.logCb(`intialising ${this.name ? `"${this.name}" ` : ''}with the ${initType.toUpperCase()} method and ${config.cookie ? '' : 'NO '}saved data...`);

			this.debugCb(`Alexa-Remote: starting initialisation:`);
			const debugCookie = config.cookie
				? { present: true, type: Array.isArray(config.cookie) ? 'array' : typeof config.cookie }
				: { present: false };
			this.debugCb(`Alexa-Remote: ${JSON.stringify({ authMethod: this.authMethod, initType: initType, cookie: debugCookie })}`);

			const proxyWaitCallback = (url) => {
				if(alexa !== this.alexa) return;
				const text = `open ${url} in your browser`;
				this.warn(text);
				this.setState('WAIT_PROXY', text);
			};

			if(initType === 'proxy' && !config.requireCookieRefresh) {
				await tools.portAvailable(config.proxyPort).catch(error => {
					throw initError(error && error.code === 'EADDRINUSE' ? 'Proxy port already in use.' : 'Proxy port unavailable.');
				});
				requireCurrent(alexa);
			}

			const cookieData = await alexa.initExt(config, proxyWaitCallback, this.warnCb, this.errorCb).catch(error => {
				if (error?.code === 'ERR_DEVICE_IDENTITY') throw initError('Incomplete device registration. Use Fresh Authentication.');
				throw initError('Account initialisation failed.');
			});
			requireCurrent(alexa);

			await this.buildUiJson(false);
			requireCurrent(alexa);
			if (alexa.cookieData && (this.authMethod === 'proxy' || (this.authMethod === 'cookie' && alexa.cookieData.loginCookie))) {
				const { deviceId, deviceSerial } = alexa.cookieData;
				lastDevice = { deviceId, deviceSerial };
				if (this.authMethod === 'proxy' && this.cookieFile) this.persistCookieData();
			}

			alexa.on('change-device', _ => this.builders.devices(false).catch(this.warnCb));
			alexa.on('change-smarthome', _ => this.builders.smarthome().catch(this.warnCb));
			alexa.on('change-notification', _ => this.builders.notifications(false).catch(this.warnCb));

			this.initing = false;
			this.setState('READY');
			this.renewTimeout();
			return cookieData;
		};
		this.refreshAlexa = async function() {
			if(this.state.code !== 'READY') throw new Error('account must be initialised before refreshing');
			this.setState('REFRESH');

			let cookieData;
			if(this.authMethod === 'proxy'
					&& this.alexa
					&& tools.isObject(this.alexa.cookieData)
					&& this.alexa.cookieData.loginCookie) {
				cookieData = this.alexa.cookieData;
			}

			// Initialisation owns the new client, the READY transition and its timer.
			return this.initAlexa(cookieData, false, true);
		};
		this.updateAlexa = async function() {
			if(this.state.code !== 'READY') throw new Error('account must be initialised before updating');
			const alexa = this.alexa;
			// Pause automatic refresh during Update. Only success resumes the original schedule.
			const refreshStart = this.refreshTimeoutStartTime;
			clearRefreshTimeout();
			this.setState('UPDATE');

			let value;
			try {
				value = await alexa.updateExt();
				if (alexa === this.alexa) await this.buildUiJson(false);
			} catch {
				requireCurrent(alexa, 'Update');
				throw accountError('Account update failed.');
			}
			requireCurrent(alexa, 'Update');
			this.setState('READY');
			if (refreshStart !== null) this.renewTimeout(refreshStart);
			return value;
		};

		this.on('close', function () {
			this.resetAlexa();
		});
		
		if(this.autoInit) {
			runAutomatic(this.initAlexa());
		}
	}

	RED.nodes.registerType("alexa-remote-account", AlexaRemoteAccountNode, {
		credentials: {
			cookie: { type: 'text' },
			email: { type: 'text' },
			password: { type: 'password' },
		}
	});

	RED.httpAdmin.get('/alexa-remote-error-messages.json', RED.auth.needsPermission('alexa-remote.read'), (req, res) => accountHttpResponse(RED, 'errors', 'Error Messages', req, res));
	RED.httpAdmin.get('/alexa-remote-skills.json',         RED.auth.needsPermission('alexa-remote.read'), (req, res) => accountHttpResponse(RED, 'skills', 'Skills', req, res));
	RED.httpAdmin.get('/alexa-remote-routines.json',       RED.auth.needsPermission('alexa-remote.read'), (req, res) => accountHttpResponse(RED, 'routines', 'Routines', req, res));
	RED.httpAdmin.get('/alexa-remote-musicProviders.json', RED.auth.needsPermission('alexa-remote.read'), (req, res) => accountHttpResponse(RED, 'musicProviders', 'Music Providers', req, res));
	RED.httpAdmin.get('/alexa-remote-devices.json',        RED.auth.needsPermission('alexa-remote.read'), (req, res) => accountHttpResponse(RED, 'devices', 'Devices', req, res));
	RED.httpAdmin.get('/alexa-remote-smarthome.json',      RED.auth.needsPermission('alexa-remote.read'), (req, res) => accountHttpResponse(RED, 'smarthome', 'Smarthome Devices', req, res));
	RED.httpAdmin.get('/alexa-remote-bluetooth.json',      RED.auth.needsPermission('alexa-remote.read'), (req, res) => accountHttpResponse(RED, 'bluetooth', 'Bluetooth Devices', req, res));
	RED.httpAdmin.get('/alexa-remote-notifications.json',  RED.auth.needsPermission('alexa-remote.read'), (req, res) => accountHttpResponse(RED, 'notifications', 'Notifications', req, res));
	RED.httpAdmin.get('/alexa-remote-lists.json',          RED.auth.needsPermission('alexa-remote.read'), (req, res) => accountHttpResponse(RED, 'lists', 'Lists', req, res));

	// we request sounds on demand because they are per device
	RED.httpAdmin.get('/alexa-remote-sounds.json', RED.auth.needsPermission('alexa-remote.read'), (req, res) => {
		const account = RED.nodes.getNode(req.query.account);
		const device = req.query.device;
		const label = 'Sounds';

		if (!account) {
			res.writeHead(400, { 'Content-Type': 'text/plain' });
			return res.end(`Could not load ${label}: Account not deployed!`);
		}

		if (account.state.code !== 'READY') {
			res.writeHead(400, { 'Content-Type': 'text/plain' });
			return res.end(`Could not load ${label}: Account not initialised!`);
		}

		account.alexa.getSoundsExt(device).then(sounds => {
			const pairs = sounds.map(sound => [JSON.stringify(sound), sound.displayName]);
			res.writeHead(200, { 'Content-Type': 'application/json' });
			res.end(JSON.stringify(pairs));
		}).catch(() => {
			res.writeHead(400, { 'Content-Type': 'text/plain' });
			return res.end('Could not load sounds.');
		});
	});
};

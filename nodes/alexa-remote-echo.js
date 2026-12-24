const tools = require('../lib/common.js');
// alexa-remote2 returns without a callback for unknown commands. Keep jump for existing flows.
const musicCommands = new Set(['play', 'pause', 'next', 'previous', 'forward', 'rewind', 'volume', 'shuffle', 'repeat', 'jump']);

module.exports = function (RED) {

	function AlexaRemoteEcho(input) {
		RED.nodes.createNode(this, input);
		tools.assign(this, ['config', 'outputs'], input);
		tools.assignNode(RED, this, ['account'], input);
		if(!tools.nodeSetup(this, input, true)) return;

		tools.nodeOnInput(this, async (msg, current) => {
			const send = tools.nodeGetSendCb(this, msg);
			if(this.account.state.code !== 'READY') return tools.nodeError(this, 'account not initialised');
			this.status({ shape: 'dot', fill: 'grey', text: 'sending' });
			const alexa = this.account.alexa;
			let config = tools.nodeEvaluateProperties(RED, this, msg, this.config);
			if (config instanceof Promise) config = await config;
			if (!current()) return;
			if(!tools.matches(config, { option: '', value: undefined })) return tools.nodeError(this, `invalid input: "${JSON.stringify(config)}"`);
			const {option, value} = config;
			let action = option === 'get' || option === 'command' ? value?.what : option;
			if (action === 'doNotDisturb' || action === 'alarmVolume') {
				action = (option === 'get' ? 'Get ' : 'Set ') + action;
			}
			const error = tools.nodeGetRequestErrorCb(this, msg, 'Echo', action, option === 'bluetooth' ? value?.action : null);

			switch(option) {
				case 'get': 
					if(!tools.matches(value, { what: '', device: '' })) return error(`invalid input: "${JSON.stringify(config)}"`);

					switch(value.what) {
						case 'media': return alexa.getMediaPromise(value.device).then(send).catch(error);
						case 'playerInfo': return alexa.getPlayerInfoPromise(value.device).then(tools.responseField('playerInfo', {})).then(send).catch(error);
						//case 'alarmVolume': return alexa.getDeviceNotificationStatePromise(value.device).then(send).catch(error);
					}

					const all = value.device === 'ALEXA_ALL_DSN';
					const device = !all && alexa.find(value.device);
					if(!all && !device) return error(`device not found: "${value.device}"`);

					switch(value.what) {
						case 'device': 
							if(value.cached) {
								if(all)	return send(Array.from(alexa.deviceByIdExt.values()));
								else	return send(device);
							}
							return alexa.getDevicesPromise().then(tools.responseField('devices', [{}])).then(list => {
								if (all) return list;
								const found = list.find(o => o.serialNumber === device.serialNumber);
								if (!found) throw new Error(`no response for device: "${device.accountName}" (${device.serialNumber})`);
								return found;
							}).then(send).catch(error);

						case 'notifications':
							return alexa.getNotificationsPromise().then(tools.responseField('notifications', [{}]))
								.then(list => all ? list : list.filter(o => o.deviceSerialNumber === device.serialNumber))
								.then(send).catch(error);
					}

					const find = all ? (list => list) : (list => {
						const found = list.find(o => o.deviceSerialNumber === device.serialNumber);
						if(!found) throw new Error(`no response for device: "${device.accountName}" (${device.serialNumber})`);
						return found;
					});

					switch(value.what) {
						case 'alarmVolume': 	return alexa.getDeviceNotificationStatesExt()	.then(list => find(list)).then(send).catch(error);
						case 'preferences': 	return alexa.getDevicePreferencesPromise()		.then(tools.responseField('devicePreferences', [{}])).then(find).then(send).catch(error);
						case 'doNotDisturb': 	return alexa.getDoNotDisturbPromise()					.then(tools.responseField('doNotDisturbDeviceStatusList', [{}])).then(find).then(send).catch(error);
						case 'wakeWord': 			return alexa.getWakeWordsPromise()						.then(tools.responseField('wakeWords', [{}])).then(find).then(send).catch(error);
						case 'bluetooth': 		return alexa.getBluetoothPromise()						.then(tools.responseField('bluetoothStates', [{}])).then(find).then(send).catch(error);
						default: 				return error(`invalid input: "${JSON.stringify(config)}"`);
					}
				
				case 'command': 
					if(!tools.matches(value, { device: '', what: '', value: undefined })) return error(`invalid input: "${JSON.stringify(config)}"`);
					if (!musicCommands.has(value.what)) throw new Error('Alexa Echo: unsupported music command');
					return alexa.sendCommandPromise(value.device, value.what, value.value).then(send).catch(error);
				
				case 'bluetooth': 
					if(!tools.matches(value, { action: '', device: '', gadget: '' })) return error(`invalid input: "${JSON.stringify(config)}"`);
					switch(value.action) {
						case 'pair': return alexa.pairBluetoothExt(value.device, value.gadget).then(send).catch(error);
						case 'unpair': return alexa.unpairBluetoothExt(value.device, value.gadget).then(send).catch(error);
						case 'disconnect': return alexa.disconnectBluetoothExt(value.device, value.gadget).then(send).catch(error);
						default: return error(`invalid input: "${JSON.stringify(config)}"`);
					}
				
				case 'rename': 
					if(!tools.matches(value, { device: '', name: '' })) return error(`invalid input: "${JSON.stringify(config)}"`);
					return alexa.renameDeviceExt(value.device, value.name).then(send).catch(error);
				
				case 'delete': 
					if(!tools.matches(value, { device: '' })) return error(`invalid input: "${JSON.stringify(config)}"`);
					return alexa.deleteDeviceExt(value.device).then(send).catch(error);
				
				case 'tuneIn': 
					if(!tools.matches(value, { device: '', guideId: '', contentType: '' })) return error(`invalid input: "${JSON.stringify(config)}"`);
					return alexa.setTuneinPromise(value.device, value.guideId, value.contentType).then(send).catch(error);
				
				case 'doNotDisturb': 
					if(!tools.matches(value, { device: '', enabled: false })) return error(`invalid input: "${JSON.stringify(config)}"`);
					return alexa.setDoNotDisturbPromise(value.device, value.enabled).then(send).catch(error);
				
				case 'alarmVolume': 
					if(!tools.matches(value, { device: '', volume: 50 })) return error(`invalid input: "${JSON.stringify(config)}"`);
					return alexa.setAlarmVolumePromise(value.device, value.volume).then(send).catch(error);
				default:
					return error('invalid option');
			}
		});
	}
	RED.nodes.registerType("alexa-remote-echo", AlexaRemoteEcho);
};
'use strict';

const crypto = require('node:crypto');

// One application profile, with the wire format expected by each API.
const appName = 'Amazon Alexa';
const appVersion = '2.2.739222.0';
const osVersion = '18.7.8';
const softwareVersion = '130050002';
const deviceType = 'A2IVLV5VM2W81';
const deviceModel = 'iPhone';
const profile = Object.freeze({
	appName, appVersion, osVersion, softwareVersion, deviceType, deviceModel,
	domain: 'DeviceLegacy',
	userAgent: `AmazonWebView/${appName}/${appVersion}/iOS/${osVersion}/${deviceModel}`,
	apiUserAgent: `AppleWebKit PitanguiBridge/${appVersion}-[HARDWARE=iPhone14_7][SOFTWARE=${osVersion}][DEVICE=${deviceModel}]`,
	browserUserAgent: `Mozilla/5.0 (iPhone; CPU iPhone OS ${osVersion.replaceAll('.', '_')} like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/${osVersion} Mobile/15E148 Safari/604.1`,
	mapMd: Buffer.from(JSON.stringify({
		device_user_dictionary: [],
		device_registration_data: { software_version: softwareVersion },
		app_identifier: { app_version: appVersion, bundle_id: 'com.amazon.echo' },
	})).toString('base64'),
});

function browserDevice(saved) {
	if (saved) {
		// Legacy IDs were generated independently. Do not repair half a pair or
		// migrate an existing registration while it still owns a session.
		const { deviceId, deviceSerial } = saved;
		if (typeof deviceId !== 'string' || !/^[a-f0-9]{92}$/i.test(deviceId) ||
			typeof deviceSerial !== 'string' || !/^[a-f0-9]{32}$/i.test(deviceSerial)) return null;
		return { deviceId, deviceSerial };
	}
	const deviceSerial = crypto.randomBytes(16).toString('hex');
	return { deviceSerial, deviceId: Buffer.from(`${deviceSerial}#${deviceType}`).toString('hex') };
}

module.exports = { profile, browserDevice };

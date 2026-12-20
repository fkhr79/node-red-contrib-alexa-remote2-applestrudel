const assert = require('assert');
const EventEmitter = require('events');
const AlexaRemoteExt = require('../lib/alexa-remote-ext');

const push = new EventEmitter();
push.disconnect = () => { push.disconnected = true; };

const alexa = new AlexaRemoteExt({ context: { global: new Map() } });
Object.assign(alexa, { alexahttp2Push: push, logError: assert.fail });

alexa.resetExt();

assert.ok(push.disconnected, 'resetExt() did not call disconnect()');
assert.doesNotThrow(() => push.emit('error', new Error('ECONNRESET')));

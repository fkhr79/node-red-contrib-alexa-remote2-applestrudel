// Preloaded only in the isolated Node-RED child. Keep the installed account,
// initExt, device request and timeout handler real; never contact Amazon.
'use strict';
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const https = require('node:https');
const { dirname } = require('node:path');
const { name } = require('../package.json');
const Remote = require(`${process.cwd()}/node_modules/${name}/lib/alexa-remote-ext.js`);
const empty = async () => [];
let finishSmarthome;
let requests = 0;

Remote.prototype.init = function (config, done) {
    assert.equal(config.cookie?.loginCookie, true, 'Expected saved proxy data');
    this._options = config;
    this.baseUrl = 'example.invalid';
    this.cookieData = config.cookie;
    this.checkAuthentication = callback => callback(true);
    Object.assign(this, {
        getAccountPromise: empty, getCustomerId: async () => 'owner',
        getNotificationsPromise: async () => ({ notifications: [] }),
        getBluetoothPromise: async () => ({ bluetoothStates: [] }),
        getAutomationRoutinesPromise: empty, getMusicProvidersPromise: empty,
        initSmarthomeColorsExt: empty, getSkillsExt: empty, getListsV2Promise: empty,
        initSmarthomeSimplifiedExt: requests ? empty : () => new Promise(resolve => {
            finishSmarthome = resolve;
        })
    });
    done(null);
};

https.request = ({ path }, respond) => {
    assert.match(path, /^\/api\/devices-v2\/device\?/);
    const request = new EventEmitter();
    request.end = () => setImmediate(() => {
        const account = require(dirname(process.argv[1])).nodes.getNode('a2');
        assert.equal(account.state.code, 'INIT_PROXY');
        if (++requests === 1) {
            // In 5.1.1 the device rejection was unhandled until Smarthome finished.
            assert.equal(typeof finishSmarthome, 'function');
            const checkError = () => {
                assert.equal(account.state.code, 'ERROR');
                assert.equal(account.state.message, 'Account initialisation failed.');
            };
            request.emit('timeout');
            setImmediate(() => {
                checkError();
                request.emit('error', new Error('late socket error'));
                request.emit('close');
                finishSmarthome();
                setImmediate(() => {
                    checkError();
                    process.send('timeout handled');
                });
            });
            return;
        }
        assert.equal(requests, 2, 'Unexpected additional device request');
        account.emitter.once('state', code => process.send(code));
        const response = Object.assign(new EventEmitter(), { statusCode: 200, headers: {} });
        respond(response);
        response.emit('data', Buffer.from('{"devices":[]}'));
        response.emit('end');
    });
    return request;
};

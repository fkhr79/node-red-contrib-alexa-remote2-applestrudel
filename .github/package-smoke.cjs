// Run only in the network-disabled test container, using a fresh user directory.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const source = require('../package.json');
const red = process.argv[2];
const user = `/work/user-${red}`;
const runtime = `/work/red-${red}/node_modules/node-red`;
const dir = `${user}/node_modules/${source.name}`;
const installed = require(`${dir}/package.json`);
const expected = Object.keys(source['node-red'].nodes).sort();

assert.equal(fs.realpathSync(dir), dir, 'Expected a real npm installation');
assert.equal(require(`${runtime}/package.json`).version, red);
assert.equal(installed.name, source.name);
const testStartup = process.version !== 'v22.18.0';
if (!testStartup) {
    assert.equal(installed.version, '5.1.2');
    assert.equal(installed.dependencies['alexa-remote2'], '^8.2.1');
} else {
    assert.equal(installed.version, source.version);
    assert.deepEqual(installed.dependencies, source.dependencies);
    assert.deepEqual(installed.engines, source.engines);
    const entry = require('node:module').createRequire(`${dir}/lib/alexa-remote-ext.js`);
    for (const [name, { version, files }] of Object.entries(require('../patches/libraries.json'))) {
        const root = `${dir}/node_modules/${name}`;
        assert.equal(entry.resolve(name), require.resolve(root));
        assert.equal(require(`${root}/package.json`).version, version);
        for (const [file, { patched }] of Object.entries(files)) {
            const bytes = fs.readFileSync(`${root}/${file}`);
            assert.equal(require('node:crypto').createHash('sha256').update(bytes).digest('hex'), patched, file);
        }
    }
}

// A real message must pass through the installed Init node without signing in.
const flow = [
    { id: 'f1', type: 'tab', label: 'Offline' },
    { id: 'a1', type: 'alexa-remote-account', autoInit: 'off', authMethod: 'proxy', refreshInterval: '0' },
    { id: 'b1', z: 'f1', type: 'http in', method: 'get', url: '/check-flow', wires: [['c1']] },
    { id: 'c1', z: 'f1', type: 'alexa-remote-init', account: 'a1', option: 'reset', wires: [['d1']] },
    { id: 'd1', z: 'f1', type: 'http response', statusCode: '204', wires: [] }
];
if (testStartup) {
    const cookieFile = `${user}/offline.json`;
    fs.writeFileSync(cookieFile, JSON.stringify({ loginCookie: true }), { flag: 'wx' });
    flow.push(
        { id: 'a2', type: 'alexa-remote-account', autoInit: 'on', authMethod: 'proxy',
            proxyPort: 0, amazonPage: 'example.invalid', refreshInterval: '0', cookieFile },
        { id: 'b2', z: 'f1', type: 'http in', method: 'get', url: '/retry', wires: [['c2']] },
        { id: 'c2', z: 'f1', type: 'alexa-remote-init', account: 'a2', option: 'initialise', wires: [['d1']] },
        { id: 'b3', z: 'f1', type: 'http in', method: 'get', url: '/health', wires: [['d1']] }
    );
}
fs.writeFileSync(`${user}/flows.json`, JSON.stringify(flow), { flag: 'wx' });
fs.writeFileSync(`${user}/settings.js`, "module.exports = { uiHost: '127.0.0.1', uiPort: 1880 };\n", { flag: 'wx' });

async function check() {
    const args = [`${runtime}/red.js`, '--userDir', user, '--settings', `${user}/settings.js`, 'flows.json'];
    if (testStartup) args.unshift('--require', `${__dirname}/startup-timeout.cjs`);
    const child = spawn(process.execPath, args, {
        cwd: user, stdio: testStartup ? ['ignore', 'inherit', 'inherit', 'ipc'] : 'inherit'
    });
    const stopped = once(child, 'exit');
    const expectMessage = async expected => {
        const [message] = await Promise.race([
            once(child, 'message', { signal: AbortSignal.timeout(30000) }), stopped
        ]);
        assert.equal(message, expected, `Node-RED did not confirm: ${expected}`);
    };
    const get = path => fetch(`http://127.0.0.1:1880${path}`, {
        headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(3000)
    });
    try {
        if (testStartup) await expectMessage('timeout handled');
        const deadline = Date.now() + 30000;
        while (Date.now() < deadline) {
            assert.equal(child.exitCode, null, 'Node-RED stopped early');
            const response = await get('/check-flow').catch(error => {
                if (error.cause?.code !== 'ECONNREFUSED') throw error;
            });
            if (response?.status === 204) break;
            if (response) {
                await response.body?.cancel();
                assert.equal(response.status, 404, 'Unexpected flow response during startup');
            }
            await delay(250);
        }
        assert.ok(Date.now() < deadline, 'Offline flow did not respond');
        const response = await get(`/nodes/${source.name}`);
        assert.equal(response.status, 200);
        const info = await response.json();
        assert.equal(info.name, installed.name);
        assert.equal(info.version, installed.version);
        const types = info.nodes.filter(node => node.enabled && !node.err).flatMap(node => node.types).sort();
        assert.deepEqual(types, expected);
        console.log(`Node-RED ${red}: ${installed.name}@${installed.version}, ${types.length} types, reset flow OK`);
        if (testStartup) {
            assert.equal((await get('/health')).status, 204, 'Independent flow failed after timeout');
            const [, retry] = await Promise.all([expectMessage('READY'), get('/retry')]);
            assert.equal(retry.status, 204, 'Manual retry did not complete');
            assert.equal(child.exitCode, null);
            console.log(`Node-RED ${red}: startup timeout, independent flow and manual retry OK`);
        }
    } finally {
        child.kill('SIGTERM');
        const timer = setTimeout(() => child.kill('SIGKILL'), 5000);
        await stopped;
        clearTimeout(timer);
    }
}

check().catch(error => {
    console.error(error);
    process.exitCode = 1;
});

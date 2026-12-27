// Offline integration test (Linux). ci.sh prepares Node-RED, the candidate archive,
// a pristine 5.1.2 installation and the npm cache. Only disposable copies run flows.
'use strict';
const assert = require('node:assert/strict');
const { execFileSync, fork } = require('node:child_process');
const { createHash } = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');

const name = 'node-red-contrib-alexa-remote2-applestrudel';
const published = 'sha512-QRPlFnSnIDbazSC0rdml6JL7eh2iRfnp9kO/KaempiFI2fSfmuOsrP/IXf0522F80WQ0bVRFc33nYwV0dKTHvg==';
const flow = [
    { id: 'f1', type: 'tab', label: 'Upgrade' },
    { id: 'a1', type: 'alexa-remote-account', autoInit: 'off', authMethod: 'proxy', refreshInterval: '3' },
    { id: 'b1', z: 'f1', type: 'http in', method: 'get', url: '/interval', wires: [['c1']] },
    { id: 'c1', z: 'f1', type: 'alexa-remote-init', account: 'a1', option: 'interval', wires: [['d1']] },
    { id: 'd1', z: 'f1', type: 'http response', wires: [] }
];

// A fresh process per start. Only expose the test flow on a private Unix socket, never the editor.
async function runProfile({ runtime, phase, integrity }) {
    const user = process.cwd();
    const dir = `node_modules/${name}`;
    const installed = require(`${user}/${dir}/package.json`);
    assert.equal(installed.name, name);
    assert.equal(require(`${user}/package-lock.json`).packages[dir].integrity, integrity);
    assert.equal(fs.realpathSync(dir), `${user}/${dir}`);
    if (integrity === published) assert.equal(installed.version, '5.1.2');
    // The development build can still carry the old version. Reject an old package packed again.
    const dependencyRoot = integrity === published ? user : `${user}/${dir}`;
    const alexa = require(`${dependencyRoot}/node_modules/alexa-remote2/package.json`).version;
    assert.equal(alexa.split('.')[0], integrity === published ? '8' : '9');
    const RED = require(runtime);
    const server = http.createServer();
    RED.init(server, { userDir: user, flowFile: 'flows.json', telemetry: false, disableEditor: true,
        externalModules: { autoInstall: false }, logging: { console: { level: 'error' } } });
    server.on('request', RED.httpNode);
    const socketPath = './flow.sock';
    const start = async action => {
        const started = once(RED.events, 'flows:started');
        await action();
        await started;
    };
    const deploy = flows => start(() => RED.runtime.flows.setFlows({
        deploymentType: 'full', flows: { flows: structuredClone(flows) }
    }));
    async function check(days) {
        const saved = (await RED.runtime.flows.getFlows({})).flows;
        const expected = structuredClone(flow);
        expected.find(n => n.id === 'a1').refreshInterval = String(days);
        assert.deepEqual(saved, expected);
        const req = http.get({ socketPath, path: '/interval', agent: false, signal: AbortSignal.timeout(5000) });
        const [response] = await once(req, 'response');
        assert.equal(response.statusCode, 200);
        let body = '';
        for await (const chunk of response) body += chunk;
        assert.equal(JSON.parse(body).interval, days * 86400000);
        console.log(`${phase}: ${installed.version}, alexa-remote2 ${alexa}, ${days} days`);
        return structuredClone(saved);
    }
    await start(() => RED.start());
    const init = installed['node-red'].nodes['alexa-remote-init'];
    assert.ok(require.cache[require.resolve(`${user}/${dir}/${init}`)], 'Init not loaded from test profile');
    assert.ok(require.cache[require.resolve(`${dependencyRoot}/node_modules/alexa-remote2`)], 'Wrong Alexa runtime');
    if (integrity !== published) {
        assert.ok(require.cache[require.resolve(`${dependencyRoot}/node_modules/alexa-cookie2`)], 'Wrong cookie runtime');
    }
    server.listen(socketPath);
    await once(server, 'listening');
    try {
        if (phase === 'baseline') await deploy(flow);
        const existing = await check(phase === 'restart' ? 5 : 3);
        if (phase === 'upgrade') {
            await deploy(existing); // No conversions or editing before the first full redeploy.
            await check(3);
            existing.find(n => n.id === 'a1').refreshInterval = '5';
            await deploy(existing); // Distinguish the saved configuration from the backup.
            await check(5);
        }
    } finally {
        await new Promise(resolve => server.close(resolve));
        await RED.stop();
    }
}

async function main() {
    assert.equal(process.argv.length, 5, 'Expected the node-red directory, candidate .tgz and 5.1.2 profile');
    const runtime = fs.realpathSync(process.argv[2]);
    const archive = fs.realpathSync(process.argv[3]);
    const previous = fs.realpathSync(process.argv[4]);
    assert.equal(require(`${runtime}/package.json`).name, 'node-red');
    assert.ok(archive.endsWith('.tgz') && fs.statSync(archive).isFile());
    assert.ok(process.env.npm_config_cache, 'Provide a prepared npm_config_cache');
    const candidate = 'sha512-' + createHash('sha512').update(fs.readFileSync(archive)).digest('base64');
    assert.notEqual(candidate, published, 'The candidate must not be the original 5.1.2 archive');
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'upgrade-'));
    const user = path.join(work, 'profile');
    const env = { HOME: work, TMPDIR: work, PATH: process.env.PATH, npm_config_userconfig: '/dev/null',
        npm_config_cache: path.resolve(process.env.npm_config_cache), npm_config_offline: 'true' };
    async function boot(phase, integrity, cwd = user) {
        const child = fork(__filename, ['--profile'], { env, cwd, timeout: 30000, killSignal: 'SIGKILL' });
        const stopped = once(child, 'exit');
        child.send({ runtime, phase, integrity });
        const [code, signal] = await stopped;
        assert.equal(code, 0, `${phase} failed (${signal || code})`);
    }
    try {
        const npm = execFileSync('npm', ['--version'], { env, cwd: work, encoding: 'utf8', timeout: 10000 }).trim();
        console.log(`Upgrade: Node.js ${process.version} / npm ${npm} / Node-RED ${require(`${runtime}/package.json`).version} / ${process.platform}-${process.arch}`);
        console.log(`Candidate: ${candidate}`);
        fs.cpSync(previous, user, { recursive: true, verbatimSymlinks: true });
        await boot('baseline', published);
        const backup = path.join(work, 'backup');
        fs.cpSync(user, backup, { recursive: true, verbatimSymlinks: true });
        execFileSync('npm', [
            'install', '--offline', '--ignore-scripts', '--engine-strict', '--no-audit', '--no-fund',
            '--no-update-notifier', '--save-exact', '--prefix', user, archive
        ], { env, cwd: user, stdio: 'inherit', timeout: 60000 });
        await boot('upgrade', candidate);
        await boot('restart', candidate);
        const restored = path.join(work, 'restored');
        fs.cpSync(backup, restored, { recursive: true, verbatimSymlinks: true });
        await boot('restore', published, restored);
    } finally {
        fs.rmSync(work, { recursive: true, force: true });
    }
}

if (process.send && process.argv[2] === '--profile') {
    process.once('message', options => {
        process.exitCode = 1;
        runProfile(options).then(() => process.exit(0), error => { console.error(error); process.exit(1); });
    });
} else {
    main().catch(error => { console.error(error); process.exitCode = 1; });
}

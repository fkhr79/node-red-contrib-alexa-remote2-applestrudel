// Check npm pack's report against the files needed by Node-RED before installation.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const pkg = require('../package.json');
const lock = require('../package-lock.json');

// npm 10/11 return an array; npm 12 keys the report by package name.
const reports = Object.values(JSON.parse(fs.readFileSync(0, 'utf8')));
assert.equal(reports.length, 1, 'Expected one npm package');
const [pack] = reports;
for (const manifest of [lock, lock.packages[''], pack]) {
    assert.equal(manifest.name, pkg.name, 'Package names differ');
    assert.equal(manifest.version, pkg.version, 'Package versions differ');
}
assert.ok(pkg.keywords.includes('node-red'), 'Missing Node-RED keyword');

const expected = [
    'package.json', 'LICENSE', 'README.md', 'CHANGELOG.md',
    'examples.md', 'get_cookie.md', 'Bug.md', 'Question.md',
    'lib/cookie-success.html', 'nodes/icons/alexa-remote-icon.png', 'nodes/icons/alexa-remote-list.png',
];
for (const dir of ['lib', 'lib/auth']) {
    for (const file of fs.readdirSync(path.join(__dirname, '..', dir))) {
        if (/^[a-z][a-z0-9-]*\.js$/.test(file)) expected.push(`${dir}/${file}`);
    }
}
const nodes = Object.entries(pkg['node-red'].nodes);
assert.equal(nodes.length, 8, 'Expected all eight Node-RED nodes');
for (const [type, entry] of nodes) {
    assert.equal(entry, `nodes/${type}.js`);
    expected.push(entry, `nodes/${type}.html`, `nodes/locales/de/${type}.html`,
        `nodes/locales/de/${type}.json`, `nodes/locales/en-US/${type}.json`);
}
const files = pack.files.map(file => file.path).sort();
// Permit only the reviewed bundle, including transitive dependencies. A file
// from a running proxy or an unpatched package must never enter an archive.
const bundle = files.filter(file => file.startsWith('node_modules/'));
assert.deepEqual(files.filter(file => !file.startsWith('node_modules/')), expected.sort(), 'Unexpected or missing package files');
assert.deepEqual(pkg.bundleDependencies, ['alexa-cookie2', 'alexa-remote2']);
const digest = createHash('sha256');
for (const file of bundle) {
    assert.ok(!file.includes('..') && !file.includes('\\'));
    const bytes = fs.readFileSync(path.join(__dirname, '..', file));
    digest.update(file + '\0').update(createHash('sha256').update(bytes).digest());
}
assert.equal(digest.digest('hex'), '5f8da7d167b3bffab1d81ba17e7d803fa43b3738493d282015e9d2cafd5cb944',
    'Review bundled file names and contents after dependency or patch changes');

// The install phase must see just the archive that npm inspected.
const dir = process.argv[2];
assert.equal(pack.filename, `${pkg.name}-${pkg.version}.tgz`);
assert.deepEqual(fs.readdirSync(dir).filter(file => file.endsWith('.tgz')), [pack.filename]);
const archive = fs.readFileSync(path.join(dir, pack.filename));
const integrity = 'sha512-' + createHash('sha512').update(archive).digest('base64');
assert.equal(integrity, pack.integrity, 'Archive checksum differs from npm pack');
console.log(`Package test: ${pack.filename} (${files.length} files)\n${integrity}\n${expected.join('\n')}\n${bundle.length} reviewed dependency files`);

'use strict';

// Maintainer build only. No install hook is needed on the Node-RED host.
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { parsePatch, applyPatch } = require('diff');
const libraries = require('./libraries.json');
const pkg = require('../package.json');
const root = path.resolve(__dirname, '..');
const sha = value => createHash('sha256').update(value).digest('hex');
const changes = new Map();

assert.deepEqual(pkg.bundleDependencies, Object.keys(libraries));
assert.ok(!fs.existsSync(path.join(root, 'node_modules/alexa-cookie2/lib/formerDataStore.json')),
	'Build in a clean checkout, not a running installation');
for (const [name, { version, files }] of Object.entries(libraries)) {
	const dir = `node_modules/${name}`;
	assert.equal(pkg.dependencies[name], version, name);
	assert.equal(require(path.join(root, dir, 'package.json')).version, version, name);
	const patches = parsePatch(fs.readFileSync(path.join(__dirname, `${name}.patch`), 'utf8'));
	assert.deepEqual(patches.map(p => p.newFileName), Object.keys(files).map(file => `b/${dir}/${file}`));
	for (const patch of patches) {
		const file = patch.newFileName.slice(2);
		const { original, patched, from } = files[file.slice(dir.length + 1)];
		const sourceName = from ? `${dir}/${from}` : file;
		assert.equal(patch.oldFileName, `a/${sourceName}`);
		const target = path.join(root, file);
		if (fs.existsSync(target)) {
			assert.equal(fs.realpathSync(target), target, `Unexpected link: ${file}`);
			const hash = sha(fs.readFileSync(target));
			if (hash === patched) continue;
			assert.ok(original && hash === original, `Unexpected source: ${file}`);
		} else assert.ok(from, `Missing source: ${file}`);
		// Derive the guarded entry for browser sign-in and native renewal from
		// the validated cookie file. Only stale requests are stopped.
		const source = path.join(root, sourceName);
		const result = applyPatch(changes.get(source) ?? fs.readFileSync(source, 'utf8'), patch);
		assert.ok(typeof result === 'string' && sha(result) === patched, `Patch mismatch: ${file}`);
		changes.set(target, result);
	}
}

// Validate both libraries before modifying either one.
for (const [file, contents] of changes) {
	fs.writeFileSync(file, contents, { flag: fs.existsSync(file) ? 'w' : 'wx', encoding: 'utf8' });
}

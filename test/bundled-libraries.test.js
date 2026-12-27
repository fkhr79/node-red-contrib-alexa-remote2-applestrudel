'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const { createRequire } = require('node:module');
const fs = require('node:fs');
const path = require('node:path');
const pkg = require('../package.json');
const manifest = require('../patches/libraries.json');

for (const [name, { version, files }] of Object.entries(manifest)) {
	test(`${name}: load the reviewed files from this package, not a hoisted copy`, () => {
		assert.ok(pkg.bundleDependencies.includes(name));
		assert.equal(pkg.dependencies[name], version);
		const root = path.join(__dirname, '..', 'node_modules', name);
		assert.equal(require(path.join(root, 'package.json')).version, version);
		const entry = createRequire(require.resolve('../lib/alexa-remote-ext'));
		assert.equal(entry.resolve(name), require.resolve(root));
		for (const [file, { patched }] of Object.entries(files)) {
			assert.equal(createHash('sha256').update(fs.readFileSync(path.join(root, file))).digest('hex'), patched, file);
		}
	});
}

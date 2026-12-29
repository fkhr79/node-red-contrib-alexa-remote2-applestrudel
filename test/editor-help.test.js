const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');

const read = file => fs.readFileSync(path.join(__dirname, '../nodes', file), 'utf8');

for (const type of Object.keys(require('../package.json')['node-red'].nodes)) {
	const name = type.slice('alexa-remote-'.length);
	test(`${name}: editor hints and sidebar help are available in both languages`, () => {
		const html = read(`${type}.html`);
		const help = new RegExp(`<script type="text/markdown" data-help-name="${type}">([\\s\\S]*?)</script>`);
		const english = html.match(help)?.[1].trim();
		assert.match(english, /### (Details|Settings)/);
		// The npm package includes the embedded help but excludes the Markdown sources.
		if (fs.existsSync(path.join(__dirname, '../nodes/markdown'))) {
			assert.equal(english, read(`markdown/${name}.md`).trim(), 'English help differs from its Markdown source');
		}
		const german = read(`locales/de/${type}.html`).match(help)?.[1].trim();
		assert.match(german, /### (Details|Einstellungen)/);
		assert.notEqual(german, english);
		for (const text of [english, german]) {
			for (const [, block, inline] of text.matchAll(/```json\s+([^`]+)```|`(\{[^`\n]*\})`/g)) {
				assert.doesNotThrow(() => JSON.parse(block || inline), 'invalid JSON example');
			}
		}
		if (name === 'smarthome') {
			// The dynamic list clears its children. The outputs row must be a sibling.
			assert.match(html, /id="node-input-inputs">\s*<\/div>\s*<div[^>]*>\s*<label for="node-input-outputs"/);
		}
		const catalog = lang => JSON.parse(read(`locales/${lang}/${type}.json`)).tips;
		const tips = catalog('en-US');
		const translated = catalog('de');
		assert.deepEqual(Object.keys(translated).sort(), Object.keys(tips).sort());
		for (const key of Object.keys(tips)) {
			assert.ok(tips[key].trim() && translated[key].trim(), `empty hint: ${key}`);
			assert.notEqual(tips[key], translated[key], `untranslated hint: ${key}`);
		}
		if (name === 'account') {
			const select = html.match(/<select id="node-config-input-synchronizeState"[^>]*>([\s\S]*?)<\/select>/);
			assert.ok(select, 'missing account opt-in');
			assert.deepEqual([...select[1].matchAll(/option value="([^"]+)"/g)].map(m => m[1]), ['off', 'on']);
			assert.match(html, /synchronizeState:\s*\{ required: false, value: 'off' \}/);
			assert.ok(tips.synchronizeState && [english, german].every(text => text.includes('**Sync State**')));
		}
		if (name === 'init' || name === 'event') {
			for (const [, value] of html.matchAll(/<option value="([^"]+)"/g)) {
				assert.ok(tips[value], `no hint for ${value}`);
			}
		}
	});
}

'use strict';

const domains = ['.amazon.com', '.amazonalexa.com', '.amazon-aqt.com', '.gateway.devices.a2z.com'];
const pages = new Set([
	'amazon.com', 'amazon.ca', 'amazon.com.mx', 'amazon.com.br', 'amazon.co.uk', 'amazon.de',
	'amazon.fr', 'amazon.it', 'amazon.es', 'amazon.nl', 'amazon.in', 'amazon.co.jp', 'amazon.com.au',
	'amazon.co.nz', 'amazon.ae', 'amazon.sa', 'amazon.pl', 'amazon.se', 'amazon.com.be',
]);

// Only the HTTPS authority is used. Keep paths, credentials and query strings
// out of the saved destination and out of requests on the new channel.
function authority(value, current) {
	if (typeof value !== 'string' || /[\s\\\x00-\x1f\x7f]/.test(value)) return;
	const match = /^https:\/\/([a-z0-9.-]+)(?::([0-9]+))?(?:[/?#]|$)/i.exec(value);
	if (!match) return;
	const host = match[1].toLowerCase();
	if (host.length > 253 || !domains.some(domain => host.endsWith(domain)) ||
		host.split('.').some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return;
	// An omitted port does not request a port change on the same host.
	if (!match[2] && current?.split(':')[0] === host) return current;
	const port = Number(match[2] ?? 443);
	if (port > 0 && port <= 65535) return port === 443 ? host : `${host}:${port}`;
}

// Display only a validated Amazon authority; never a free-form override or a URL.
function displayHost(host) {
	if (!host) return null;
	// Regional token hosts are safe to display, not additional SetEndpoint targets.
	if (typeof host === 'string' && host.startsWith('api.') && pages.has(host.slice(4))) return host;
	return typeof host === 'string' && !/[/?#]/.test(host) && authority(`https://${host}`) || 'other';
}

module.exports = { authority, displayHost, pages };

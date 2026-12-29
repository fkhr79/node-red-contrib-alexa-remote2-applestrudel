'use strict';

const { MIMEType } = require('node:util');

const multipartTypes = ['multipart/related', 'multipart/mixed', 'multipart/form-data'];

function partType(headers) {
	const types = headers.match(/^content-type:[^\r\n]+/gim);
	if (types?.length === 1) return new MIMEType(types[0].slice('content-type:'.length).trim()).essence;
}

// The event parser also sees braces in attachments. A stream control message
// must start in a JSON part, even if its MIME header came in a previous chunk.
function isDirectivePart(contentType, prefix) {
	try {
		const type = new MIMEType(contentType ?? 'application/json');
		if (type.essence === 'application/json') return !prefix.toString('latin1').trim();
		const boundary = type.params.get('boundary');
		if (!multipartTypes.includes(type.essence) || !boundary || boundary.length > 70) return false;
		const marker = `\r\n--${boundary}\r\n`;
		const text = '\r\n' + prefix.toString('latin1');
		const at = text.lastIndexOf(marker);
		if (at === -1) return false;
		const part = text.slice(at + marker.length);
		const end = part.indexOf('\r\n\r\n');
		return end > 0 && !part.slice(end + 4).trim() && partType(part.slice(0, end)) === 'application/json';
	} catch {
		return false;
	}
}

// A valid envelope with no change is distinct from an unreadable reply.
// Never feed a state response to the event parser or log its payload.
function directive(bytes) {
	const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
	const { header, payload } = JSON.parse(text)?.directive ?? {};
	if (typeof header?.namespace !== 'string' || typeof header.name !== 'string') return;
	if (header.namespace !== 'System' || header.name !== 'SetEndpoint') return { status: 'absent' };
	return { status: 'present', endpoint: payload?.endpoint };
}

function multipart(bytes, boundary) {
	if (!boundary || boundary.length > 70 || /[\r\n]/.test(boundary)) return;
	// Preserve binary attachments byte for byte while separating MIME lines.
	const parts = ('\r\n' + bytes.toString('latin1')).split('\r\n--' + boundary);
	let result = { status: 'absent' };
	for (let i = 1; i < parts.length; i++) {
		const part = parts[i];
		if (/^--[ \x09]*(?:\r\n|$)/.test(part)) return i > 1 ? result : undefined;
		const end = part.indexOf('\r\n\r\n');
		if (!/^[ \x09]*\r\n/.test(part) || end < 0) return;
		const type = partType(part.slice(0, end));
		if (type === 'application/octet-stream') continue;
		if (type !== 'application/json') return;
		const current = directive(Buffer.from(part.slice(end + 4), 'latin1'));
		if (!current) return;
		if (current.status === 'present') {
			if (result.status === 'present') return; // Ambiguous response.
			result = current;
		}
	}
	return; // No closing delimiter, even if a complete directive preceded it.
}

function inspectSetEndpoint(contentType, bytes) {
	try {
		if (!bytes.length) return { status: 'absent' };
		const type = new MIMEType(contentType ?? 'application/json');
		if (type.essence === 'application/json') return directive(bytes);
		if (multipartTypes.includes(type.essence)) {
			return multipart(bytes, type.params.get('boundary'));
		}
	} catch {
		// Invalid MIME, UTF-8 or JSON. Never publish parse errors containing response data.
	}
	return;
}

module.exports = { inspectSetEndpoint, isDirectivePart };

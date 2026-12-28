const tools = require('../lib/common.js');

module.exports = function (RED) {
	function AlexaRemoteInitNode(input) {
		RED.nodes.createNode(this, input);
		tools.assignNode(RED, this, ['account'], input);
		tools.assign(this, ['option'], input);
		const diagnostics = this.option === 'pushDiagnostics' || this.option === 'regionalDiagnostics';
		if(!tools.nodeSetup(this, input, !diagnostics)) return;
		if (this.option === 'regionalDiagnostics') {
			const { snapshot } = require('../lib/regional-diagnostics');
			this.on('input', () => this.send({ payload: snapshot(this.account) }));
			return;
		}
		if(diagnostics) return require('../lib/push-diagnostics').setup(this);

		let closed = false;
		this.on('close', () => { closed = true; });
		this.on('input', function (msg) {
			const send = tools.nodeGetSendCb(this, msg);
			const error = tools.nodeGetErrorCb(this);

			const finish = pending => {
				const alexa = this.account.alexa;
				return pending.then(value => {
					if (!closed && alexa === this.account.alexa) send(value);
				}).catch(err => {
					// Keep the abort notice after Reset, but never overwrite a new session's status.
					if (!closed && (alexa === this.account.alexa ||
						(!this.account.initing && this.account.state.code === 'UNINITIALISED'))) error(err);
				});
			};

			switch(this.option) {
				case 'initialise': return finish(this.account.initAlexa(msg.payload));
				case 'fresh': return finish(this.account.initAlexa(undefined, true));
				case 'refresh': return finish(this.account.refreshAlexa());
				case 'update': return finish(this.account.updateAlexa());
				case 'reset': this.account.resetAlexa(); return send();
				case 'debug': return send(tools.stringifyOmitCircular(this.account));
				case 'interval': 
					const start = this.account.refreshTimeoutStartTime;
					const delta = this.account.refreshInterval;
					const end = start + delta;
					const now = Date.now();
					const left = end - now;
					const [d,h,m,s,u] = tools.durationToPieces(left);
					return send({
						message: `next refresh in ${d}d ${h}h ${m}m ${s}s`,
						start: start,
						interval: delta,
						end: end,
					});

				default: return error('what the heck');
			}
		});
	}

	RED.nodes.registerType("alexa-remote-init", AlexaRemoteInitNode);
};

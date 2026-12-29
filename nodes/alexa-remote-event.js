const tools = require('../lib/common.js');
const { recordSend } = require('../lib/push-diagnostics');

module.exports = function (RED) {
	function AlexaRemoteEventNode(input) {
		RED.nodes.createNode(this, input);
		tools.assign(this, ['event'], input);
		tools.assignNode(RED, this, ['account'], input);
		if(!tools.nodeSetup(this, input, true)) return;

		if(!this.account.usePushConnection) {
			return this.status({ fill: "red", shape: "dot", text: "events not supported by account" });
		}

		let listeningTimer;
		let subscription;
		let closed = false;
		const showActivity = (fill, text) => {
			clearTimeout(listeningTimer);
			listeningTimer = setTimeout(() => {
				if(this.account.state.code === 'READY') this.status({ fill: "grey", shape: "dot", text: "listening" });
			}, 2000);
			this.status({ fill, shape: "dot", text });
		};
		const stopListening = () => {
			clearTimeout(listeningTimer);
			if(!subscription) return;
			subscription.client.removeListener(this.event, subscription.onEvent);
			subscription = null;
		};
		const listen = client => {
			stopListening();
			const onEvent = val => {
				// EventEmitter can still invoke a removed listener during an active dispatch.
				if(subscription?.onEvent !== onEvent || client !== this.account.alexa) return;
				const { pending } = subscription;
				if (pending) {
					// Push starts before the final account check. Never expose a failed login's events.
					if (pending.length === 64) {
						pending.shift();
						if (!subscription.overflow) this.error('Alexa Event: sign-in buffer full; dropping oldest events.');
						subscription.overflow = true;
					}
					const stream = this.event === 'ws-connect' ? client.alexahttp2Push?.stream : undefined;
					pending.push({ val, stream });
					return;
				}
				showActivity("green", "event fired!");
				this.send({ payload: val });
				recordSend(client, this.event);
			};
			subscription = { client, onEvent, pending: [] };
			client.addListener(this.event, onEvent);
		};
		const onStatus = code => {
			if(closed || code !== this.account.state.code || code === 'UPDATE') return;
			const signingIn = code.startsWith('INIT_') || code === 'WAIT_PROXY';
			const pushEvent = this.event === 'command' || this.event?.startsWith('ws-');
			if (code !== 'READY' && !(signingIn && pushEvent)) return stopListening();
			const client = this.account.alexa;
			if (subscription?.client !== client) listen(client);
			if (code !== 'READY') return;

			const { pending, onEvent } = subscription;
			subscription.pending = null;
			showActivity("yellow", "starting listening");
			for (const { val, stream } of pending || []) {
				if (this.event === 'ws-connect' && (!stream || stream !== client.alexahttp2Push?.stream || !client.isPushConnected())) continue;
				onEvent(val);
			}
		};

		this.account.emitter.addListener('state', onStatus);
		onStatus(this.account.state.code);
		this.on('close', () => {
			closed = true;
			this.account.emitter.removeListener('state', onStatus);
			stopListening();
		});
	}
	RED.nodes.registerType("alexa-remote-event", AlexaRemoteEventNode);
};
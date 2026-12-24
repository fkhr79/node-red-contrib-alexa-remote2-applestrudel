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
		const onStatus = code => {
			if(closed || code !== this.account.state.code || code === 'UPDATE') return;
			stopListening();
			if(code !== 'READY') return;

			const client = this.account.alexa;
			const onEvent = val => {
				// EventEmitter can still invoke a removed listener during an active dispatch.
				if(subscription?.onEvent !== onEvent || client !== this.account.alexa) return;
				showActivity("green", "event fired!");
				this.send({ payload: val });
				recordSend(client, this.event);
			};
			subscription = { client, onEvent };
			client.addListener(this.event, onEvent);
			showActivity("yellow", "starting listening");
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
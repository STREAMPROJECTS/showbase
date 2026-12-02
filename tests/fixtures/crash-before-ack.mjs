import { WebSocket } from "ws";

// Only preloaded by the E2E harness into its disposable host. At revision 2
// SQLite has committed the point, but no ACK or snapshot has reached the relay.
const send = WebSocket.prototype.send;
WebSocket.prototype.send = function (frame, ...args) {
	const envelope = JSON.parse(frame);
	if (
		envelope.type === "deliver" &&
		envelope.body?.type === "ack" &&
		envelope.body.revision === 2
	) {
		process.exit(72);
	}
	return send.call(this, frame, ...args);
};

// The library of the connections with a line of the test between it and the network. See narrow-line.mjs.
import { PeerConnection as Real } from "node-datachannel";

export * from "node-datachannel";

/** rate: kbit/s; queue and delay: ms; loss: a share; only: names of pages; until: ms after which the line is good again. */
const line = JSON.parse(process.env.SHOWBASE_TEST_LINE ?? "{}");
const begun = performance.now();
let busy = 0;
function through(name, bytes, send) {
	const now = performance.now();
	if ((line.only && !line.only.includes(name)) || (line.until && now - begun > line.until)) return send();
	if (line.loss && Math.random() < line.loss) return;
	if (line.rate) {
		busy = Math.max(busy, now);
		if (busy - now > (line.queue ?? 300)) return;
		busy += ((bytes + 50) * 8) / line.rate;
	}
	setTimeout(send, (line.rate ? busy - now : 0) + (line.delay ?? 0));
}
const bound = (target, key) => (typeof target[key] === "function" ? target[key].bind(target) : target[key]);
const narrow = (track, name) =>
	new Proxy(track, {
		get: (_, key) =>
			key !== "sendMessageBinary"
				? bound(track, key)
				: (packet) => {
						const copy = Buffer.from(packet);
						through(name, copy.length, () => {
							try {
								if (track.isOpen()) track.sendMessageBinary(copy);
							} catch {}
						});
						return true;
					},
	});
export const PeerConnection = new Proxy(Real, {
	construct(_, [name, config]) {
		const pc = new Real(name, config);
		return new Proxy(pc, { get: (_target, key) => (key === "addTrack" ? (media) => narrow(pc.addTrack(media), name.replace("camera/", "")) : bound(pc, key)) });
	},
});

import { PeerConnection } from "node-datachannel";
import { negotiationServers, stun, policy, turnOnly } from "./rtc-config.js";
import { parse, browserAction } from "../../packages/protocol/index.js";
import type { Command, PageRequest } from "../../packages/protocol/index.js";
import type { Client } from "./participants.js";
import { reachable, type Path, type Reason } from "./connections.js";

// The authenticated Host uplink remains the revocation boundary after signaling ends.
export function offer(
	peer: string,
	signal: Client,
	on: {
		opened: (channel: Client, path: Path) => void;
		/** The page has read everything that came through the server and now listens here. */
		released?: () => void;
		dispatch: (
			action: Command | PageRequest | { type: "ping"; id: string },
		) => void;
		failed: (code: string | undefined, reason: Reason) => void;
	},
) {
	const { iceServers, turn } = negotiationServers();
	const pc = new PeerConnection(peer, {
		iceServers,
		iceTransportPolicy: turnOnly ? "relay" : "all",
		maxMessageSize: 16384,
		disableAutoNegotiation: true,
	});
	let closed = false,
		answered = false,
		ready = false,
		asked = false,
		released = false,
		directPath = false,
		hostVisible = true,
		playerVisible = true;
	const timeout = setTimeout(fail, 12000);
	let search: NodeJS.Timeout | undefined;
	// Only a room with a STUN server expects addresses that are visible from the internet.
	const why = (): Reason =>
		stun && !hostVisible ? "host" : !answered ? "silent" : stun && !playerVisible ? "player" : "network";
	function close() {
		if (closed) return;
		closed = true;
		ready = false;
		clearTimeout(timeout);
		clearTimeout(search);
		pc.close();
	}
	function fail(code?: string) {
		if (closed) return;
		const reason = why();
		close();
		on.failed(code, reason);
	}
	const dc = (() => {
		try {
			return pc.createDataChannel("showbase-v1", { unordered: false });
		} catch (e) {
			close();
			throw e;
		}
	})();
	const channel: Client = {
		deliver(body) {
			if (closed) return;
			const json = JSON.stringify(body);
			if (Buffer.byteLength(json) > 16384 || dc.bufferedAmount() > 262144) {
				fail();
				return;
			}
			try {
				if (!dc.sendMessage(json)) fail();
			} catch {
				fail();
			}
		},
		drop(code) {
			if (released) channel.deliver({ v: 1, type: "reject", code });
			fail(code);
		},
	};
	dc.onClosed(fail);
	dc.onError(() => fail());
	let intervalStart = Date.now(),
		received = 0;
	dc.onMessage((raw) => {
		if (closed) return;
		if (Date.now() - intervalStart >= 1000) {
			intervalStart = Date.now();
			received = 0;
		}
		if (++received > 20) {
			channel.drop("RATE_LIMITED");
			return;
		}
		try {
			if (!ready || typeof raw !== "string" || Buffer.byteLength(raw) > 16384)
				throw Error();
			const frame = JSON.parse(raw);
			if (
				!asked &&
				frame?.v === 1 &&
				frame.type === "release-signaling" &&
				Object.keys(frame).length === 2
			) {
				asked = true;
				// A page behind a TURN server keeps its line to the Showbase server.
				released = directPath;
				on.released?.();
				channel.deliver({ v: 1, type: "signaling-released" });
				return;
			}
			on.dispatch(parse(browserAction, frame));
		} catch {
			channel.drop("FORBIDDEN");
		}
	});
	dc.onOpen(() => {
		if (closed) return;
		const pair = pc.getSelectedCandidatePair();
		if (!pair) return fail();
		const relayed = pair.local.type === "relay" || pair.remote.type === "relay";
		if (relayed && policy === "direct-only") return fail();
		ready = true;
		clearTimeout(timeout);
		directPath = !relayed;
		channel.deliver({
			v: 1,
			type: "path",
			path: relayed ? "turn" : "direct",
			...(directPath
				? {
						releaseSignaling: true,
						fallbackAllowed: policy === "prefer-direct",
					}
				: {}),
		});
		if (closed) return;
		on.opened(channel, relayed ? "turn" : "direct");
	});
	pc.onStateChange((state) => {
		if (state === "failed" || state === "disconnected" || state === "closed")
			fail();
	});
	let offered = false;
	function send() {
		if (closed || offered) return;
		offered = true;
		clearTimeout(search);
		const sdp = pc.localDescription()?.sdp;
		if (!sdp || Buffer.byteLength(sdp) > 12000) {
			fail();
			return;
		}
		hostVisible = reachable(sdp);
		signal.deliver({
			v: 1,
			type: "rtc-offer",
			sdp,
			...(stun ? { stun } : {}),
			...(turn ? { turn } : {}),
		});
	}
	pc.onGatheringStateChange((state) => {
		if (state === "complete") send();
	});
	// One address that never answers (a dead IPv6 route, closed UDP) must not eat the whole attempt: after three
	// seconds the offer goes with the addresses found so far. The page waits for its own no longer than that.
	search = setTimeout(send, 3000);
	try {
		pc.setLocalDescription("offer");
	} catch (e) {
		close();
		throw e;
	}
	return {
		retainsDirectChannel: () => released && ready && !closed,
		close,
		respond(answer?: string) {
			if (closed) return;
			try {
				if (
					!answer ||
					answered ||
					!/^m=application /m.test(answer) ||
					/^m=(audio|video) /m.test(answer)
				)
					return fail();
				if (
					policy === "direct-only" &&
					/^a=candidate:.* typ relay(?:\s|$)/im.test(answer)
				)
					return fail();
				answered = true;
				playerVisible = reachable(answer);
				pc.setRemoteDescription(answer, "answer");
			} catch {
				fail();
			}
		},
		rtt() {
			const ms = ready && !closed ? pc.rtt() : -1;
			return ms > 0 ? ms : undefined;
		},
		stats() {
			return {
				ready,
				tx: ready && !closed ? pc.bytesSent() : 0,
				rx: ready && !closed ? pc.bytesReceived() : 0,
			};
		},
	};
}

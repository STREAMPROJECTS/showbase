// Signaling uses the authenticated room WebSocket. Game frames use the ordered DC.
import type { Line } from "../../packages/protocol/thin-line.js";

// How long a silent channel is waited for. A phone between two masts or a computer that is busy for a moment says
// "disconnected" after about six seconds, and mostly the same channel goes on right after it: nothing is lost then.
const patience = 4000;
export class BrowserChannel {
	private pc?: RTCPeerConnection;
	private dc?: RTCDataChannel;
	private ended = false;
	private silence: ReturnType<typeof setTimeout> | undefined;
	released = false;
	/** The Host was told that this page listens to the direct channel from now on. */
	asked = false;
	since = 0;
	path: "relay" | "connecting" | "moving" | "direct" | "turn" = "relay";
	constructor(
		private ws: Line,
		private receive: (text: string) => void,
		private disconnected: () => void,
		private stays: () => void,
	) {}
	async answer(
		sdp: string,
		stun?: string,
		rendezvous?: string,
		turn?: unknown,
	) {
		try {
			if (
				this.pc ||
				(rendezvous !== undefined &&
					(typeof rendezvous !== "string" ||
						!/^[a-f0-9]{64}$/.test(rendezvous))) ||
				sdp.length > 12000 ||
				(stun && !/^stun:[a-z0-9.-]+:\d+$/i.test(stun))
			)
				throw Error();
			const servers: RTCIceServer[] = stun ? [{ urls: stun }] : [];
			let relayOnly = false;
			if (turn !== undefined) {
				if (
					typeof turn !== "object" ||
					!turn ||
					!("urls" in turn) ||
					typeof turn.urls !== "string" ||
					!/^turn:[a-z0-9.-]+:[0-9]{1,5}\?transport=udp$/i.test(turn.urls) ||
					!("username" in turn) ||
					typeof turn.username !== "string" ||
					turn.username.length > 128 ||
					!("credential" in turn) ||
					typeof turn.credential !== "string" ||
					turn.credential.length > 128 ||
					!("only" in turn) ||
					typeof turn.only !== "boolean"
				)
					throw Error();
				servers.push({
					urls: turn.urls,
					username: turn.username,
					credential: turn.credential,
				});
				relayOnly = turn.only;
			}
			const pc = new RTCPeerConnection({
				iceServers: servers,
				iceTransportPolicy: relayOnly ? "relay" : "all",
			});
			this.pc = pc;
			pc.ondatachannel = (e) => {
				const dc = e.channel;
				if (
					this.dc ||
					dc.label !== "showbase-v1" ||
					!dc.ordered ||
					dc.maxPacketLifeTime !== null ||
					dc.maxRetransmits !== null
				) {
					this.fail();
					return;
				}
				this.dc = dc;
				dc.onmessage = (m) => {
					if (typeof m.data !== "string" || m.data.length > 16384) {
						this.fail();
						return;
					}
					this.receive(m.data);
				};
				dc.onclose = () => this.fail();
				dc.onerror = () => this.fail();
			};
			pc.onconnectionstatechange = () => {
				const state = pc.connectionState;
				if (state === "failed") this.fail();
				else if (state === "disconnected") this.silence ??= setTimeout(() => this.fail(), patience);
				else if (state === "connected") {
					clearTimeout(this.silence);
					this.silence = undefined;
				}
			};
			await pc.setRemoteDescription({ type: "offer", sdp });
			await pc.setLocalDescription(await pc.createAnswer());
			let submitted = false;
			const submit = (enough = false) => {
				if (this.ended || submitted || (!enough && pc.iceGatheringState !== "complete")) return;
				submitted = true;
				const body = JSON.stringify({
					v: 1,
					type: "signal",
					answer: pc.localDescription?.sdp,
				});
				if (rendezvous) {
					const url = new URL("/api/rendezvous/answer", this.ws.url);
					url.protocol = url.protocol === "wss:" ? "https:" : "http:";
					void fetch(url, {
						method: "POST",
						redirect: "error",
						credentials: "omit",
						referrerPolicy: "no-referrer",
						headers: {
							"Content-Type": "application/json",
							Authorization: `Bearer ${rendezvous}`,
						},
						body,
						signal: AbortSignal.timeout(5000),
					}).catch(() => {});
					// The existing host negotiation deadline decides recovery. An HTTP reply
					// can be lost after the host has already accepted the answer.
				} else this.ws.send(body);
			};
			pc.onicegatheringstatechange = () => submit();
			// An address that never answers must not eat the whole attempt (apps/host-cli/rtc.ts).
			setTimeout(submit, 3000, true);
			submit();
		} catch {
			this.fail();
		}
	}
	send(text: string) {
		if (this.dc?.readyState !== "open") return false;
		if (this.dc.bufferedAmount > 262144) {
			this.fail();
			return true;
		}
		try {
			this.dc.send(text);
		} catch {
			this.fail();
		}
		return true;
	}
	private fail() {
		if (this.ended) return;
		this.close();
		if (this.path === "connecting") {
			// A Host before 0.7 gives the game only over the direct channel and waits for this word.
			if (this.ws.readyState === WebSocket.OPEN)
				this.ws.send(JSON.stringify({ v: 1, type: "signal", failed: true }));
		} else if (this.path === "relay" || (this.path === "moving" && !this.asked)) {
			// The game goes on through the server.
			this.path = "relay";
			this.stays();
		} else this.disconnected();
	}
	close() {
		this.ended = true;
		clearTimeout(this.silence);
		this.pc?.close();
	}
}

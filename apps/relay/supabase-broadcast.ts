import { randomUUID } from "node:crypto";
import { WebSocket } from "ws";

export interface AnswerSlot {
	publish(answer: string): Promise<void>;
	close(): void;
}
// Credential-type guard only. Supabase verifies the signature and applies RLS.
function configuredRole(token: string): unknown {
	try {
		return JSON.parse(
			Buffer.from(token.split(".")[1] ?? "", "base64url").toString(),
		).role;
	} catch {
		return undefined;
	}
}
// Both credentials belong to a narrowly scoped Realtime user on the gateway.
// The browser and Host receive neither credential.
export class SupabaseBroadcast {
	private endpoint: URL;
	constructor(
		endpoint: string,
		private key: string,
		private jwt: string,
	) {
		const url = new URL(endpoint);
		if (
			url.username ||
			url.password ||
			url.pathname !== "/" ||
			url.search ||
			url.hash ||
			!(
				url.protocol === "https:" ||
				(url.protocol === "http:" && url.hostname === "127.0.0.1")
			)
		)
			throw Error("Invalid Supabase signaling origin");
		if (
			(!key.startsWith("sb_publishable_") && configuredRole(key) !== "anon") ||
			configuredRole(jwt) !== "authenticated"
		)
			throw Error(
				"Use Supabase publishable key and an authenticated signaling user",
			);
		this.endpoint = url;
	}
	async open(receive: (answer: string) => void): Promise<AnswerSlot> {
		const topic = `showbase:answer:${randomUUID()}`,
			wireTopic = `realtime:${topic}`;
		const wsUrl = new URL("/realtime/v1/websocket", this.endpoint);
		wsUrl.protocol = this.endpoint.protocol === "https:" ? "wss:" : "ws:";
		wsUrl.searchParams.set("apikey", this.key);
		wsUrl.searchParams.set("vsn", "1.0.0");
		const ws = new WebSocket(wsUrl, {
			maxPayload: 16384,
			handshakeTimeout: 2500,
			perMessageDeflate: false,
			followRedirects: false,
		});
		const cancel = new AbortController();
		const close = () => {
			cancel.abort();
			if (ws.readyState !== WebSocket.CLOSED) ws.terminate();
		};
		try {
			await new Promise<void>((resolve, reject) => {
				const timer = setTimeout(
					() => reject(Error("Subscription timeout")),
					3000,
				);
				const failed = () => {
					clearTimeout(timer);
					reject(Error("Subscription unavailable"));
				};
				ws.on("error", failed);
				ws.once("close", failed);
				ws.once("open", () =>
					ws.send(
						JSON.stringify({
							topic: wireTopic,
							event: "phx_join",
							ref: "1",
							join_ref: "1",
							payload: {
								access_token: this.jwt,
								config: {
									private: true,
									broadcast: { self: false, ack: false },
									presence: { enabled: false },
									postgres_changes: [],
								},
							},
						}),
					),
				);
				ws.on("message", (raw, binary) => {
					try {
						if (binary) return;
						const event = JSON.parse(raw.toString());
						if (event.topic !== wireTopic) return;
						if (event.event === "phx_reply" && event.ref === "1") {
							clearTimeout(timer);
							if (event.payload?.status === "ok") resolve();
							else failed();
							return;
						}
						if (
							event.event === "broadcast" &&
							event.payload?.event === "answer"
						) {
							const data = event.payload.payload;
							if (
								data &&
								Object.keys(data).length === 1 &&
								typeof data.answer === "string" &&
								Buffer.byteLength(data.answer) <= 12000
							)
								receive(data.answer);
						}
					} catch {
						failed();
						close();
					}
				});
			});
			const endpoint = new URL(
				"/realtime/v1/api/broadcast/" +
					encodeURIComponent(topic) +
					"/events/answer",
				this.endpoint,
			);
			endpoint.searchParams.set("private", "true");
			return {
				close,
				publish: async (answer) => {
					const reply = await fetch(endpoint, {
						method: "POST",
						redirect: "error",
						signal: AbortSignal.any([AbortSignal.timeout(2500), cancel.signal]),
						headers: {
							apikey: this.key,
							Authorization: `Bearer ${this.jwt}`,
							"Content-Type": "application/json",
						},
						body: JSON.stringify({ answer }),
					});
					if (!reply.ok) throw Error("Broadcast unavailable");
				},
			};
		} catch (err) {
			close();
			throw err;
		}
	}
}

import {
	hello,
	join,
	grant,
	browserAction,
	signal,
	visibility,
	delivery,
	batch,
	parse,
	reject,
	Fault,
	errorCode,
} from "../../packages/protocol/index.ts";

import { canAdmitSocket } from "./capacity.ts";

const send = (socket, value) => socket.send(JSON.stringify(value));
const textSize = new TextEncoder();
const digest = async (key) =>
	Array.from(
		new Uint8Array(await crypto.subtle.digest("SHA-256", textSize.encode(key))),
		(b) => b.toString(16).padStart(2, "0"),
	).join("");
// A Host may put the frames of many guests into one message: the platform counts messages, not bytes.
const batchBytes = 131072;
// Slow mobile networks on the other side of the world need time for two round trips.
const authTime = 15000,
	grantTime = 10000;
// A room asks the database about its Host twice a minute: the listing there lives 45 seconds, and every question
// counts against the daily quota. A revoked device is cut off at once by /control/revoke, not by this timer.
const checkEvery = 30000,
	checkAgain = 10000;
// While the database does not answer, nobody can be revoked either: the evening goes on this long without it.
const grace = 600000;
const roomPattern = /^[A-F0-9]{8}$/;
async function gateway(
	env,
	room,
	fingerprint = null,
	lease = null,
	event = "check",
	game = null,
) {
	const response = await fetch(
		env.SUPABASE_URL + "/rest/v1/rpc/sb_gateway_room",
		{
			method: "POST",
			redirect: "manual",
			signal: AbortSignal.timeout(3500),
			headers: {
				apikey: env.SUPABASE_PUBLISHABLE_KEY,
				"Content-Type": "application/json",
			},
			body: JSON.stringify({
				p_secret: env.GATEWAY_SECRET,
				p_code: room,
				p_device: fingerprint,
				p_lease: lease,
				p_event: event,
				p_game: game,
			}),
		},
	);
	if (response.status === 429 || response.status >= 500)
		throw Error("Database unavailable");
	return response.ok && (await response.json()) === true;
}
const reply = (data, status = 200) =>
	Response.json(data, { status, headers: { "Cache-Control": "no-store" } });
export default {
	async fetch(request, env) {
		const url = new URL(request.url);
		if (request.method === "POST" && url.pathname === "/control/revoke") {
			const code = url.searchParams.get("room");
			const fingerprint = request.headers.get("X-Showbase-Device");
			if (
				!roomPattern.test(code || "") ||
				!/^[a-f0-9]{64}$/.test(fingerprint || "") ||
				!env.REVOCATION_KEY ||
				request.headers.get("Authorization") !== "Bearer " + env.REVOCATION_KEY
			)
				return new Response(null, { status: 403 });
			return env.ROOMS.get(env.ROOMS.idFromName(code)).fetch(
				"https://internal/close",
				{ method: "POST", headers: { "X-Showbase-Device": fingerprint } },
			);
		}
		if (request.method !== "GET") return new Response(null, { status: 405 });
		if (url.pathname === "/health")
			return reply({ service: "showbase-relay", protocol: 1 });
		if (url.pathname === "/directory") {
			const list = await fetch(
				env.SUPABASE_URL +
					"/rest/v1/sb_lobbies?select=code,title,gameId:game_id&limit=100",
				{
					headers: { apikey: env.SUPABASE_PUBLISHABLE_KEY },
					signal: AbortSignal.timeout(3500),
				},
			);
			return list.ok
				? reply({ lobbies: await list.json() })
				: reply({ error: "directory offline" }, 503);
		}
		const code = url.searchParams.get("room");
		if (
			!["/host", "/room"].includes(url.pathname) ||
			!roomPattern.test(code || "")
		)
			return new Response(null, { status: 404 });
		if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket")
			return new Response(null, { status: 426 });
		const origin = request.headers.get("Origin");
		if (url.pathname === "/room" ? origin !== env.SITE_ORIGIN : origin !== null)
			return new Response(null, { status: 403 });
		const allowed = await env.UPGRADES.limit({
			key: `${url.pathname}:${request.headers.get("CF-Connecting-IP") || "unknown"}`,
		});
		if (!allowed.success)
			return new Response(null, {
				status: 429,
				headers: { "Retry-After": "60" },
			});
		// For guests the room itself knows whether its Host is here, without a question to the database.
		if (url.pathname === "/host") {
			const known = await gateway(env, code).catch(() => undefined);
			if (!known) return new Response(null, { status: known === false ? 404 : 503 });
		}
		return env.ROOMS.get(env.ROOMS.idFromName(code)).fetch(request);
	},
};
export class PilotRoom {
	constructor(ctx, env) {
		this.ctx = ctx;
		this.env = env;
		this.pending = new Map();
		ctx.setWebSocketAutoResponse(
			new WebSocketRequestResponsePair("showbase:keepalive", "showbase:alive"),
		);
	}
	currentHost() {
		return this.ctx
			.getWebSockets("host")
			.find((s) => s.readyState === 1 && s.deserializeAttachment()?.ready);
	}
	async refresh(socket, update = "check") {
		const s = socket.deserializeAttachment();
		const valid = await gateway(
			this.env,
			s.room,
			s.fingerprint,
			s.peer,
			update,
			s.game || null,
		);
		if (!valid) reject("UNAUTHENTICATED");
		const latest = socket.deserializeAttachment();
		latest.checkedAt = Date.now();
		latest.validUntil = Date.now() + checkEvery + 20000;
		socket.serializeAttachment(latest);
		await this.ctx.storage.setAlarm(Date.now() + checkEvery);
	}
	async alarm() {
		const host = this.currentHost();
		if (!host) return;
		try {
			const s = host.deserializeAttachment();
			const last =
				this.ctx.getWebSocketAutoResponseTimestamp(host)?.getTime() ??
				s.connectedAt ??
				0;
			if (Date.now() - last > 20000) reject("HOST_OFFLINE");
			await this.refresh(host, s.game ? "publish" : "check");
		} catch (error) {
			const s = host.deserializeAttachment();
			if (
				!(error instanceof Fault) &&
				Date.now() - (s.checkedAt ?? 0) < grace
			) {
				s.validUntil = Date.now() + checkAgain + 20000;
				host.serializeAttachment(s);
				await this.ctx.storage.setAlarm(Date.now() + checkAgain);
				return;
			}
			host.close(4003, "DEVICE_UNAVAILABLE");
			this.webSocketClose(host);
		}
	}
	async fetch(request) {
		const url = new URL(request.url);
		if (request.method === "POST" && url.pathname === "/close") {
			const fingerprint = request.headers.get("X-Showbase-Device");
			for (const host of this.ctx.getWebSockets("host")) {
				const route = host.deserializeAttachment();
				if (!route?.ready || route.fingerprint !== fingerprint) continue;
				for (const peer of this.ctx.getWebSockets("peer")) {
					if (peer.deserializeAttachment()?.generation === route.peer)
						peer.close(4003, "DEVICE_REVOKED");
				}
				host.close(4003, "DEVICE_REVOKED");
			}
			return new Response(null, { status: 204 });
		}
		const isHost = url.pathname === "/host";
		if (!isHost) {
			const live = this.currentHost()?.deserializeAttachment();
			if (!(live && Date.now() <= live.validUntil)) {
				const known = await gateway(this.env, url.searchParams.get("room")).catch(() => undefined);
				if (!known) return new Response(null, { status: known === false ? 404 : 503 });
			}
		}
		if (
			!canAdmitSocket(
				isHost,
				this.ctx.getWebSockets().length,
				this.ctx.getWebSockets("host").length,
			)
		)
			return new Response(null, {
				status: 429,
				headers: { "Retry-After": "5" },
			});
		const pair = new WebSocketPair(),
			socket = pair[1],
			peer = crypto.randomUUID();
		this.ctx.acceptWebSocket(socket, [isHost ? "host" : "peer", peer]);
		socket.serializeAttachment({
			isHost,
			peer,
			room: url.searchParams.get("room"),
			ready: false,
			count: 0,
			since: Date.now(),
		});
		const timer = setTimeout(() => {
			if (!socket.deserializeAttachment()?.ready)
				socket.close(1008, "AUTH_TIMEOUT");
			this.pending.delete(peer);
		}, authTime);
		this.pending.set(peer, { timer });
		return new Response(null, { status: 101, webSocket: pair[0] });
	}
	/** One frame of the Host to one guest. A guest who has just left must not hold up the rest. */
	hand(hostState, msg) {
		const peer = this.ctx
			.getWebSockets(msg.peer)
			.find((p) => p.deserializeAttachment()?.generation === hostState.peer);
		if (peer?.readyState !== 1) return;
		try {
			if (msg.type === "deliver") send(peer, msg.body);
			else {
				send(peer, { v: 1, type: "reject", code: msg.code });
				peer.close(4003, msg.code);
			}
		} catch {}
	}
	authenticated(socket, s) {
		const p = this.pending.get(s.peer);
		if (p) clearTimeout(p.timer);
		this.pending.delete(s.peer);
		s.ready = true;
		socket.serializeAttachment(s);
	}
	async webSocketMessage(socket, raw) {
		const s = socket.deserializeAttachment();
		try {
			const largest = s.batch ? batchBytes : 16384;
			if (
				typeof raw !== "string" ||
				raw.length > largest ||
				textSize.encode(raw).length > largest
			)
				reject("INVALID_PAYLOAD");
			if (Date.now() - s.since >= 1000) {
				s.since = Date.now();
				s.count = 0;
			}
			if (++s.count > (s.isHost ? 512 : 20)) reject("RATE_LIMITED");
			socket.serializeAttachment(s);
			const value = JSON.parse(raw);
			if (s.isHost) {
				if (!s.ready) {
					const reg = parse(hello, value);
					s.fingerprint = await digest(reg.device);
					if (
						reg.room !== s.room ||
						!(await gateway(this.env, s.room, s.fingerprint))
					)
						reject("UNAUTHENTICATED");
					const previous = this.currentHost();
					if (previous) {
						const prior = previous.deserializeAttachment();
						const last =
							this.ctx.getWebSocketAutoResponseTimestamp(previous)?.getTime() ??
							prior.connectedAt ??
							0;
						if (Date.now() - last < 20000) reject("HOST_BUSY");
						previous.close(4003, "HOST_OFFLINE");
						this.webSocketClose(previous);
						if (prior.game)
							await gateway(
								this.env,
								prior.room,
								prior.fingerprint,
								prior.peer,
								"close",
								null,
							);
					}
					s.connectedAt = Date.now();
					s.mode = reg.transport || "protected";
					// Hosts before 0.7 check this answer strictly and play only directly.
					s.batch = s.mode === "prefer-direct";
					s.game = reg.listing?.gameId;
					s.checkedAt = Date.now();
					s.validUntil = Date.now() + checkEvery + 20000;
					// The place is taken at once, but guests wait for the database's word: a guest who came in before
					// "registered" would reach a Host that is not ready for one.
					s.opening = true;
					this.authenticated(socket, s);
					await this.refresh(socket, s.game ? "publish" : "check");
					const open = socket.deserializeAttachment();
					delete open.opening;
					socket.serializeAttachment(open);
					send(socket, {
						v: 1,
						type: "registered",
						room: s.room,
						...(s.batch ? { batch: batchBytes } : {}),
					});
					return;
				}
				if (Date.now() > s.validUntil) reject("UNAUTHENTICATED");
				if (value.type === "visibility") {
					s.game = parse(visibility, value).listing?.gameId;
					socket.serializeAttachment(s);
					await this.refresh(socket, s.game ? "publish" : "close");
					return;
				}
				const items =
					value.type === "batch" && s.batch
						? parse(batch, value).items
						: [parse(delivery, value)];
				for (const msg of items) this.hand(s, msg);
				return;
			}
			const host = this.currentHost(),
				hs = host?.deserializeAttachment();
			if (!host || hs.opening || Date.now() > hs.validUntil) reject("HOST_OFFLINE");
			if (!s.ready) {
				const p = this.pending.get(s.peer);
				if (!p) reject("UNAUTHENTICATED");
				if (!p.request) {
					p.request = parse(join, value);
					if (p.request.room !== s.room) reject("ROOM_NOT_FOUND");
					s.generation = hs.peer;
					socket.serializeAttachment(s);
					p.token = Array.from(
						crypto.getRandomValues(new Uint8Array(32)),
						(b) => b.toString(16).padStart(2, "0"),
					).join("");
					p.until = Date.now() + grantTime;
					send(socket, { v: 1, type: "grant", token: p.token });
					return;
				}
				if (
					parse(grant, value).token !== p.token ||
					Date.now() >= p.until ||
					s.generation !== hs.peer
				)
					reject("UNAUTHENTICATED");
				this.authenticated(socket, s);
				// Hosts before 0.8 validate join keys strictly.
				if (!hs.batch) delete p.request.quiet;
				send(host, { v: 1, type: "attach", peer: s.peer, join: p.request });
				return;
			}
			if (s.generation !== hs.peer) reject("HOST_OFFLINE");
			if (value.type === "signal") {
				if (hs.mode === "protected") reject("FORBIDDEN");
				send(host, {
					v: 1,
					type: "signal",
					peer: s.peer,
					signal: parse(signal, value),
				});
				return;
			}
			if (hs.mode === "direct-only") reject("FORBIDDEN");
			const msg = parse(browserAction, value);
			if (msg.type === "ping") {
				send(host, { v: 1, type: "ping", peer: s.peer, id: msg.id });
				return;
			}
			if (msg.room !== s.room) reject("ROOM_NOT_FOUND");
			send(host, { v: 1, type: "dispatch", peer: s.peer, command: msg });
		} catch (err) {
			const code = errorCode(err);
			try {
				send(socket, { v: 1, type: "reject", code });
			} finally {
				socket.close(1008, code);
			}
		}
	}
	webSocketClose(socket) {
		const s = socket.deserializeAttachment(),
			p = this.pending.get(s.peer);
		if (p) {
			clearTimeout(p.timer);
			this.pending.delete(s.peer);
		}
		if (s.ready && s.isHost) {
			if (s.game)
				this.ctx.waitUntil(
					gateway(this.env, s.room, s.fingerprint, s.peer, "close", null).catch(
						() => false,
					),
				);
			for (const other of this.ctx.getWebSockets("peer"))
				if (other.deserializeAttachment()?.generation === s.peer)
					other.close(4010, "HOST_OFFLINE");
		} else if (s.ready) {
			const host = this.currentHost();
			if (host?.deserializeAttachment().peer === s.generation)
				send(host, { v: 1, type: "detach", peer: s.peer });
		}
		try {
			socket.close(1000);
		} catch {}
	}
	webSocketError(socket) {
		this.webSocketClose(socket);
	}
}

import {
	hello,
	join,
	grant,
	nextLine,
	take,
	browserAction,
	signal,
	visibility,
	pagePiece,
	outbound,
	delivery,
	batch,
	parse,
	reject,
	Fault,
	errorCode,
} from "../../packages/protocol/index.ts";

import { Backlog, Pieces, tooBig } from "../../packages/protocol/backlog.ts";
import { canAdmitSocket, guestSeats } from "./capacity.ts";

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
// A quiet room falls asleep after ten seconds and forgets what waits for somebody's next line. A line that does not
// come in this time never will.
const staysAwake = 60000;
/** A Host may change its line; its guests and its place in the catalogue belong to the first one. */
const lease = (s) => s.route ?? s.peer;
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
		// The room itself knows whether its Host is here, without a question to the database.
		return env.ROOMS.get(env.ROOMS.idFromName(code)).fetch(request);
	},
};
export class PilotRoom {
	constructor(ctx, env) {
		this.ctx = ctx;
		this.env = env;
		this.pending = new Map();
		this.backlog = new Backlog();
		/** Pages on short lines: their sockets by the id of the line and by the guest, and what waits for their next line. */
		this.turned = undefined;
		this.thin = new Map();
		/** Big frames that are coming in parts through short lines. */
		this.fromHost = new Pieces(256);
		this.fromPages = new Pieces();
		this.awake = undefined;
		this.awakeUntil = 0;
		ctx.setWebSocketAutoResponse(
			new WebSocketRequestResponsePair("showbase:keepalive", "showbase:alive"),
		);
	}
	currentHost() {
		return this.ctx
			.getWebSockets("host")
			.find((s) => {
				const state = s.readyState === 1 && s.deserializeAttachment();
				return state?.ready && !state.retired;
			});
	}
	/** The line that carries the room now: the one a question was asked for may have been replaced meanwhile. */
	heir(host) {
		const now = this.currentHost();
		return now && lease(now.deserializeAttachment()) === lease(host.deserializeAttachment()) ? now : host;
	}
	/** Everything a guest says goes to the Host through here: a short line takes only a part (backlog.ts). */
	toHost(host, frame) {
		const s = host.deserializeAttachment();
		s.line ??= { sent: 0, frames: 0 };
		if (tooBig(frame)) reject("INVALID_PAYLOAD");
		if (frame.type !== "detach" && (this.backlog.full || this.backlog.crowded(frame.peer))) reject("RATE_LIMITED");
		const texts = this.backlog.pass(s.line, frame);
		host.serializeAttachment(s);
		for (const text of texts) host.send(text);
		if (this.backlog.waiting) this.stay();
	}
	/** Something is kept in memory only: the room must not fall asleep before it has gone. */
	stay() {
		this.awakeUntil = Date.now() + staysAwake;
		if (this.awake) return;
		const look = () => {
			const waits = this.backlog.waiting || this.fromHost.waiting || this.fromPages.waiting || [...this.thin.values()].some((one) => one.waiting);
			this.awake = waits && Date.now() < this.awakeUntil ? setTimeout(look, 5000) : undefined;
			this.awake?.unref?.();
		};
		this.awake = setTimeout(look, 5000);
		this.awake.unref?.();
	}
	/** The list of pages on short lines; after a sleep of this object it is made anew once. */
	lines() {
		if (!this.turned) {
			this.turned = new Map();
			for (const socket of this.ctx.getWebSockets("peer")) {
				const s = socket.deserializeAttachment();
				if (s?.ready && s.line && !s.retired) this.remember(socket, s);
			}
		}
		return this.turned;
	}
	remember(socket, s) {
		this.turned?.set(s.line.id, socket).set(s.peer, socket);
	}
	/** The socket a guest listens to now. An ordinary one is found by its tag, a page on short lines has a new one each time. */
	guest(peer) {
		return (
			this.ctx.getWebSockets(peer).find((p) => p.readyState === 1 && !p.deserializeAttachment()?.retired) ??
			this.lines().get(peer)
		);
	}
	/** Everything the Host says to a guest. */
	say(socket, body) {
		const s = socket.deserializeAttachment();
		if (!s.line) return send(socket, body);
		const backlog = this.thin.get(s.peer) ?? new Backlog(262144, true);
		this.thin.set(s.peer, backlog);
		if (backlog.full || backlog.forgot(s.line)) return this.restart(socket);
		const texts = backlog.pass(s.line, body);
		socket.serializeAttachment(s);
		for (const text of texts) socket.send(text);
		if (backlog.waiting) this.stay();
	}
	/** Something of this guest is lost: the page comes in anew at once and gets a fresh state. The others play on. */
	restart(socket) {
		socket.close(4003, "RTC_RECONNECT");
		this.webSocketClose(socket);
	}
	/** A page on its next line: the Host does not notice, and nothing is lost or doubled. */
	turn(socket, s, value, host) {
		const { id, bytes } = parse(nextLine, value);
		const previous = this.lines().get(id);
		const prior = previous?.readyState === 1 && previous.deserializeAttachment();
		if (!prior || prior.retired || prior.generation !== lease(host)) reject("HOST_OFFLINE");
		// What has waited for this line is gone with the memory of a sleeping server: the page comes in anew.
		const backlog = this.thin.get(prior.peer) ?? new Backlog(262144, true);
		if (backlog.forgot(prior.line)) reject("HOST_OFFLINE");
		this.authenticated(socket, s);
		previous.serializeAttachment({ ...prior, retired: true });
		try {
			send(previous, { v: 1, type: "end" });
		} catch {}
		// Nothing more is read on the old line: the page says again here what has not come through it.
		send(socket, { v: 1, type: "line", got: prior.heard ?? 0 });
		Object.assign(s, {
			peer: prior.peer,
			generation: prior.generation,
			line: { id, bytes, sent: 0, frames: 0 },
			heard: 0,
			// A new line is not a way around the limit.
			since: prior.since,
			count: prior.count,
		});
		const texts = backlog.flush(s.line);
		socket.serializeAttachment(s);
		this.remember(socket, s);
		for (const text of texts) socket.send(text);
	}
	async refresh(socket, update = "check") {
		const s = socket.deserializeAttachment();
		const valid = await gateway(
			this.env,
			s.room,
			s.fingerprint,
			lease(s),
			update,
			s.game || null,
		);
		if (!valid) reject("UNAUTHENTICATED");
		const now = this.heir(socket);
		const latest = now.deserializeAttachment();
		latest.checkedAt = Date.now();
		latest.validUntil = Date.now() + checkEvery + 20000;
		if (update === "close") delete latest.hide;
		now.serializeAttachment(latest);
		await this.ctx.storage.setAlarm(Date.now() + checkEvery);
	}
	/** The database is away for a moment, the room is not: the timer asks again. False: it has been away for too long. */
	async later(socket) {
		const host = this.heir(socket);
		const s = host.deserializeAttachment();
		if (Date.now() - (s.checkedAt ?? 0) >= grace) return false;
		s.validUntil = Date.now() + checkAgain + 20000;
		host.serializeAttachment(s);
		await this.ctx.storage.setAlarm(Date.now() + checkAgain);
		return true;
	}
	async alarm() {
		let host = this.currentHost();
		if (!host) return;
		try {
			const s = host.deserializeAttachment();
			const last =
				this.ctx.getWebSocketAutoResponseTimestamp(host)?.getTime() ??
				s.connectedAt ??
				0;
			if (Date.now() - last > 20000) reject("HOST_OFFLINE");
			await this.refresh(host, s.game ? "publish" : s.hide ? "close" : "check");
		} catch (error) {
			host = this.heir(host);
			if (!(error instanceof Fault) && (await this.later(host))) return;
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
					if (peer.deserializeAttachment()?.generation === lease(route))
						peer.close(4003, "DEVICE_REVOKED");
				}
				host.close(4003, "DEVICE_REVOKED");
			}
			return new Response(null, { status: 204 });
		}
		const isHost = url.pathname === "/host";
		const live = this.currentHost()?.deserializeAttachment();
		if (!(live && Date.now() <= live.validUntil)) {
			const known = await gateway(this.env, url.searchParams.get("room")).catch(() => undefined);
			// A page of a browser cannot read the status of a refused line: it is told in words that the lobby is closed.
			if (known === false && !isHost) {
				const [theirs, ours] = Object.values(new WebSocketPair());
				ours.accept();
				send(ours, { v: 1, type: "reject", code: "ROOM_NOT_FOUND" });
				ours.close(4003, "ROOM_NOT_FOUND");
				return new Response(null, { status: 101, webSocket: theirs });
			}
			if (!known) return new Response(null, { status: known === false ? 404 : 503 });
		}
		const hosts = this.ctx.getWebSockets("host").filter((s) => !isHost || s.readyState === 1);
		if (!canAdmitSocket(isHost, this.seats() + hosts.length, hosts.length)) {
			// Whoever has not said who they are gives way: a stranger with the code of the lobby cannot keep its Host out.
			const idle = isHost && hosts.find((s) => !s.deserializeAttachment()?.ready);
			if (!idle)
				return new Response(null, {
					status: 429,
					headers: { "Retry-After": "5" },
				});
			idle.close(1008, "AUTH_TIMEOUT");
			this.webSocketClose(idle);
		}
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
	/** Guests of the room. An old short line that is only being tested is nobody's seat. */
	seats() {
		const peers = this.ctx.getWebSockets("peer");
		return peers.length < guestSeats ? peers.length : peers.filter((p) => !p.deserializeAttachment()?.retired).length;
	}
	/** One frame of the Host to one guest. A guest who has just left must not hold up the rest. */
	hand(hostState, msg) {
		const peer = this.guest(msg.peer);
		if (peer?.readyState !== 1 || peer.deserializeAttachment()?.generation !== lease(hostState)) return this.fromHost.forget(msg.peer);
		if (msg.type === "piece") {
			const whole = this.fromHost.add(msg.peer, msg);
			if (whole === undefined) return this.restart(peer);
			if (!whole) return this.stay();
			return this.hand(hostState, parse(delivery, JSON.parse(whole)));
		}
		try {
			if (msg.type === "deliver") this.say(peer, msg.body);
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
		// The Host says everything again that came here after the change.
		if (s.retired && s.base === undefined) return;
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
			// A page on short lines sends ten a second; a network that was away for a moment brings them all at once.
			if (++s.count > (s.isHost ? 512 : s.line ? 40 : 20)) reject("RATE_LIMITED");
			const heard = !s.isHost || (s.ready && s.base === undefined);
			const again = heard && s.skip > 0;
			if (heard) s.heard = (s.heard ?? 0) + 1;
			if (again) s.skip--;
			socket.serializeAttachment(s);
			if (again) return;
			let value = JSON.parse(raw);
			if (s.isHost) {
				if (s.base !== undefined) return this.take(socket, s, value);
				if (!s.ready) {
					const reg = parse(hello, value);
					s.fingerprint = await digest(reg.device);
					if (reg.room === s.room && this.follow(socket, s, reg)) return;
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
								lease(prior),
								"close",
								null,
							);
					}
					this.backlog.clear();
					this.fromHost.clear();
					s.connectedAt = Date.now();
					s.mode = reg.transport || "protected";
					// Hosts before 0.7 check this answer strictly and play only directly.
					s.batch = s.mode === "prefer-direct";
					if (reg.line) s.line = { ...reg.line, sent: 0, frames: 0 };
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
					s.hide = !s.game;
					socket.serializeAttachment(s);
					try {
						await this.refresh(socket, s.game ? "publish" : "close");
					} catch (error) {
						if (error instanceof Fault || !(await this.later(socket))) throw error;
					}
					return;
				}
				const items =
					value.type === "batch" && s.batch
						? parse(batch, value).items
						: [parse(outbound, value)];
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
					if (value?.type === "line") return this.turn(socket, s, value, hs);
					const { line, ...request } = parse(join, value);
					if (line) s.line = { ...line, sent: 0, frames: 0 };
					p.request = request;
					if (p.request.room !== s.room) reject("ROOM_NOT_FOUND");
					if (this.ctx.getWebSockets("peer").length > guestSeats && this.seats() > guestSeats) reject("ROOM_FULL");
					s.generation = lease(hs);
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
					s.generation !== lease(hs)
				)
					reject("UNAUTHENTICATED");
				this.authenticated(socket, s);
				if (s.line) {
					this.remember(socket, s);
					// From now on the page may change its line.
					send(socket, { v: 1, type: "line", got: s.heard });
				}
				// Hosts before 0.8 validate join keys strictly.
				if (!hs.batch) delete p.request.quiet;
				this.toHost(host, { v: 1, type: "attach", peer: s.peer, join: p.request });
				return;
			}
			if (s.generation !== lease(hs)) reject("HOST_OFFLINE");
			if (value?.type === "piece") {
				const whole = this.fromPages.add(s.peer, parse(pagePiece, value));
				if (whole === undefined) return this.restart(socket);
				if (!whole) return this.stay();
				if (textSize.encode(whole).length > largest) reject("INVALID_PAYLOAD");
				value = JSON.parse(whole);
			}
			if (value.type === "signal") {
				if (hs.mode === "protected") reject("FORBIDDEN");
				this.toHost(host, {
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
				this.toHost(host, { v: 1, type: "ping", peer: s.peer, id: msg.id });
				return;
			}
			if (msg.room !== s.room) reject("ROOM_NOT_FOUND");
			this.toHost(host, { v: 1, type: "dispatch", peer: s.peer, command: msg });
		} catch (err) {
			const code = errorCode(err);
			try {
				send(socket, { v: 1, type: "reject", code });
			} finally {
				socket.close(1008, code);
			}
		}
	}
	/** The same Host opens its next line. The old one carries the room until the Host has answered on this one. */
	follow(socket, s, reg) {
		const prior = this.currentHost()?.deserializeAttachment();
		if (!prior?.line?.id || prior.line.id !== reg.line?.id || prior.fingerprint !== s.fingerprint) return false;
		if (prior.opening || Date.now() > prior.validUntil) return false;
		Object.assign(s, {
			route: lease(prior),
			mode: prior.mode,
			batch: prior.batch,
			connectedAt: Date.now(),
			line: { ...reg.line, sent: 0, frames: 0 },
			retired: true,
			base: prior.heard ?? 0,
		});
		this.authenticated(socket, s);
		send(socket, { v: 1, type: "registered", room: s.room, ...(s.batch ? { batch: batchBytes } : {}), got: s.base });
		return true;
	}
	/** The change itself. What has not arrived on the old line goes again on this one, in both directions. */
	take(socket, s, value) {
		const { got } = parse(take, value);
		const previous = this.currentHost();
		const prior = previous?.deserializeAttachment();
		if (!prior || lease(prior) !== s.route) reject("HOST_OFFLINE");
		if (!this.backlog.again(prior.line, got)) {
			// Nobody knows any more what was lost: everybody comes back for a fresh state.
			this.webSocketClose(previous);
			reject("HOST_OFFLINE");
		}
		previous.serializeAttachment({ ...prior, retired: true });
		const { base, ...now } = s;
		Object.assign(now, {
			retired: false,
			// What the old line was to skip and has not seen yet comes here as well.
			skip: (prior.heard ?? 0) - base + (prior.skip ?? 0),
			heard: 0,
			game: prior.game,
			hide: prior.hide,
			checkedAt: prior.checkedAt,
			validUntil: prior.validUntil,
		});
		const texts = this.backlog.flush(now.line);
		socket.serializeAttachment(now);
		send(socket, { v: 1, type: "taken" });
		for (const text of texts) socket.send(text);
	}
	webSocketClose(socket) {
		const s = socket.deserializeAttachment(),
			p = this.pending.get(s.peer);
		if (p) {
			clearTimeout(p.timer);
			this.pending.delete(s.peer);
		}
		if (s.ready && s.isHost) {
			if (!s.retired) {
				this.backlog.clear();
				this.fromHost.clear();
				if (s.game)
					this.ctx.waitUntil(
						gateway(this.env, s.room, s.fingerprint, lease(s), "close", null).catch(
							() => false,
						),
					);
			}
			for (const other of s.retired ? [] : this.ctx.getWebSockets("peer"))
				if (other.deserializeAttachment()?.generation === lease(s))
					other.close(4010, "HOST_OFFLINE");
			// The platform may report the end of a frozen line much later: the room belongs to the next Host by then.
			if (!s.retired) socket.serializeAttachment({ ...s, retired: true });
		} else if (s.ready && !s.retired) {
			this.thin.delete(s.peer);
			this.fromHost.forget(s.peer);
			this.fromPages.forget(s.peer);
			this.turned?.delete(s.peer);
			if (s.line) this.turned?.delete(s.line.id);
			socket.serializeAttachment({ ...s, retired: true });
			const host = this.currentHost();
			if (host && lease(host.deserializeAttachment()) === s.generation)
				this.toHost(host, { v: 1, type: "detach", peer: s.peer });
		}
		try {
			socket.close(1000);
		} catch {}
	}
	webSocketError(socket) {
		this.webSocketClose(socket);
	}
}

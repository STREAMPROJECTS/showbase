// Showbase room adapter for the original Lotomal rules and pages.
// The Host keeps the authoritative game; browsers reach it through the Showbase relay or the local screen.
// Every page request and socket frame of the original pages rides inside one Showbase "app" command.
import { randomUUID } from "node:crypto";
import network from "./rules/hub.js";
import { originalState } from "./state.mjs";

export const manifest = Object.freeze({
	manifestVersion: 1,
	sdkVersion: 1,
	id: "lotomal",
	version: "0.3.0",
	stateVersion: 1,
});
const themes = {
	paper: "Бумажный билет",
	broadcast: "Эфир",
	spruce: "Под ёлкой",
	midnight: "Полночь",
};
const denied = { type: "error", message: "Нет допуска к этому экрану" };
// The relay accepts host frames up to 16 KiB; larger original messages travel in parts.
const frameBytes = 15000;
const channelLimit = 8;
const ticketPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const record = (x) => typeof x === "object" && x !== null && !Array.isArray(x);
// A Showbase profile picture: the Twitch avatar, a preset emoji (short, no ASCII) or a picture uploaded
// to the Showbase site the room belongs to.
const profilePicture = (x, site) =>
	typeof x === "string" &&
	((x.length <= 300 && /^https:\/\/static-cdn\.jtvnw\.net\/[\w./-]+$/.test(x)) ||
		(x.length > 0 && x.length <= 8 && [...x].every((ch) => ch.charCodeAt(0) > 127)) ||
		(x.startsWith(`${site}/api/avatar?u=`) && /^\/api\/avatar\?u=[0-9a-f-]{36}&v=[1-9][0-9]{0,8}$/.test(x.slice(site.length))))
		? x
		: undefined;
// The test players of a rehearsal: a person's name for the scene, and never taken for a real player.
const testNames = ["Аня", "Борис", "Вика", "Гоша", "Даша", "Егор"].map((name) => `${name} (тест)`);
const text = (x, max) => typeof x === "string" && x.length <= max;

function originalRole(actor) {
	if (actor.role === "owner") return "owner";
	if (actor.role === "admin") return "operator";
	if (actor.role === "overlay") return "overlay";
	// Lotomal has no spectators in the room (ADR 0027): its audience watches the organizer's stream.
	if (actor.role !== "player") return null;
	return "player" + actor.id;
}

export function parts(body) {
	const whole = JSON.stringify(body);
	if (Buffer.byteLength(whole) <= frameBytes) return [body];
	const id = randomUUID();
	const pieces = [];
	for (let at = 0; at < whole.length; ) {
		let size = Math.min(6000, whole.length - at);
		for (;;) {
			// Never split a surrogate pair between two parts.
			if (size > 1 && /[\uD800-\uDBFF]/.test(whole[at + size - 1])) size--;
			if (Buffer.byteLength(JSON.stringify(whole.slice(at, at + size))) <= frameBytes - 200) break;
			size = Math.max(1, Math.floor(size / 2));
		}
		pieces.push(whole.slice(at, at + size));
		at += size;
	}
	return pieces.map((s, i) => ({ v: 1, type: "app-part", id, i, n: pieces.length, s }));
}

/**
 * @param {{file: string, link: (kind: "player" | "admin" | "overlay") => string, round?: (event: object) => void, host?: {name: string, avatar?: string}, practice?: number, pause?: () => number}} options
 */
export function openLotomal({ file, link, round = () => {}, host, practice = 0, pause = () => 900 + Math.random() * 2600 }) {
	const state = originalState(file);
	// Uploaded avatars live on the site that serves the player page.
	const site = new URL(link("player")).origin;
	const roomCode = new URL(link("player")).searchParams.get("room")?.toUpperCase();
	// The organizer plays under the signed-in Twitch name, not a generic "Ведущий".
	const hostName = typeof host?.name === "string" ? host.name.trim().slice(0, 40) : "";
	if (hostName) {
		const picture = profilePicture(host.avatar, site);
		state.profile(state.ids.owner, hostName, picture ?? state.store.getUser(state.ids.owner)?.avatar);
	}
	const peers = new Map();
	const decoded = new WeakMap();
	// Accounts proved by a platform ticket, by seat. A seat keeps its ticket when a new lobby gives it a new user id.
	// Display names stay claims of the browser.
	const accounts = state.accounts;
	let closed = false;
	/** Finished rounds the Host has not written down yet. */
	let unsaid = [];

	function lobbyNotice() {
		const lobby = state.lobby();
		return lobby ? { id: lobby.id, code: lobby.code } : null;
	}
	function deliver(peer, body) {
		for (const frame of parts({ v: 1, type: "app", ...body })) peer.out(frame);
	}
	function announce() {
		const lobby = lobbyNotice();
		for (const peer of peers.values()) deliver(peer, { lobby });
	}
	function decode(data) {
		if (typeof data === "string") return JSON.parse(data);
		let value = decoded.get(data);
		if (value === undefined) {
			value = JSON.parse(data.toString("utf8"));
			decoded.set(data, value);
		}
		return value;
	}
	function ensureLobby() {
		if (state.lobby()) return;
		// One Showbase room holds one Lotomal lobby; the organizer finds it ready.
		state.action(
			"owner",
			{
				action: "create_lobby",
				commandId: randomUUID(),
				name: "Лотомаль",
				password: "",
				maxPlayers: 1000,
				mode: "classic",
				rounds: 1,
			},
			null,
		);
	}
	function seat(peer) {
		if (peer.role === "operator" || peer.role === "owner") return state.ids.owner;
		if (peer.role === "overlay") return "";
		return state.admitPlayer(peer.role, peer.name);
	}
	function roundState() {
		const lobby = state.lobby();
		return lobby && { id: lobby.id, status: lobby.status, started: lobby.started_at };
	}
	function finished(before) {
		const lobby = state.lobby();
		if (before && lobby && lobby.id === before.id && before.status === "playing" && lobby.status === "finished") unsaid.push(result(lobby));
		if (unsaid.length) tell();
	}
	/** The round is over whatever happens to its record: a disk that is full now may have room a move later. */
	function tell() {
		unsaid = unsaid.filter((event) => {
			try {
				round(event);
				return false;
			} catch {
				return true;
			}
		});
	}
	function result(lobby) {
		const seconds = Math.max(0, Math.min(14400, Math.round((lobby.finished_at - lobby.started_at) / 1000)));
		const ranks = new Map((lobby.finishers ?? []).map((f) => [f.userId, f.rank]));
		const tickets = new Map();
		const people = new Map();
		for (const [role, id] of Object.entries(state.ids)) {
			const account = accounts.get(role);
			if (!account) continue;
			tickets.set(id, account.ticket);
			people.set(id, account.person ?? account.ticket);
		}
		const players = [];
		const counted = new Map();
		for (const p of lobby.players.values()) {
			// Whoever came after the start has not played this round.
			if (!p.card) continue;
			const ticket = tickets.get(p.id);
			const entry = {
				name: state.store.getUser(p.id)?.nickname ?? "",
				// The organizer's seat is counted for the signed-in organizer: the client adds its own ticket.
				...(ticket ? { ticket } : p.id === state.ids.owner ? { organizer: true } : {}),
				won: p.id === lobby.winner_id,
				rank: ranks.get(p.id) ?? null,
				seconds,
			};
			// Two cards of one account are one player for the profile: the better of them counts.
			const person = people.get(p.id);
			const other = person && counted.get(person);
			if (other) {
				if ((entry.rank ?? Infinity) < (other.rank ?? Infinity)) Object.assign(other, entry);
				continue;
			}
			if (person) counted.set(person, entry);
			players.push(entry);
		}
		return { round: `${lobby.id}/${lobby.started_at}`, seconds, drawn: lobby.drawn.length, players };
	}
	// Test players take seats through the same commands as people and cover a number a little later than it is drawn.
	const testers = testNames.slice(0, practice).map((name, i) => {
		// A line of their own, so that the organizer sees them in the room; nobody reads it.
		const session = new network.Session({ readyState: 1, bufferedAmount: 0, send() {}, terminate() {} }, randomUUID());
		state.hub.add(session);
		return { role: `playertest${i + 1}`, name, session };
	});
	const hands = new Set();
	const order = (role, command, session = null) => state.action(role, { ...command, commandId: randomUUID() }, session);
	function seatTesters() {
		const lobby = state.lobby();
		if (!lobby || closed) return;
		for (const { role, name, session } of testers) {
			session.authUserId = state.admitPlayer(role, name);
			order(role, { action: "join_lobby", code: lobby.code }, session);
		}
	}
	function coverNumber(number) {
		const lobby = state.lobby();
		if (lobby?.status !== "playing") return;
		const started = lobby.started_at;
		for (const { role } of testers) {
			if (!lobby.players.get(state.ids[role])?.cardSet.has(number)) continue;
			const hand = setTimeout(() => {
				hands.delete(hand);
				const now = state.lobby();
				if (closed || now?.id !== lobby.id || now.status !== "playing" || now.started_at !== started || !now.drawnSet.has(number)) return;
				const before = roundState();
				order(role, { action: "mark_cell", lobbyId: now.id, number });
				finished(before);
			}, pause());
			hands.add(hand);
		}
	}
	/** One account at two seats gets one player; the pages that had another one read their session again. */
	function unite() {
		const changed = state.unite();
		if (!changed.length) return;
		for (const peer of peers.values()) if (changed.includes(peer.role)) deliver(peer, { moved: true });
	}
	function dispatch(peer, command, session) {
		// A closed lobby retires player seats; the next command of that player takes a fresh one.
		if (peer.role.startsWith("player")) seat(peer);
		const before = roundState();
		const lobby = before?.id;
		// People read and type the room's code: the lobby's own one is never shown to them.
		if (command.action === "join_lobby" && before && typeof command.code === "string" && command.code.trim().toUpperCase() === roomCode)
			command = { ...command, code: state.lobby().code };
		if (command.action === "start_game" && peer.role === "owner") unite();
		const result = state.action(peer.role, command, session);
		finished(before);
		if (lobby !== state.lobby()?.id) {
			seatTesters();
			announce();
		}
		if (testers.length && command.action === "draw_number" && result.type === "number_drawn") coverNumber(result.number);
		return result;
	}
	function profile(peer, user) {
		const account = accounts.get(peer.role);
		return {
			userId: user.id,
			...state.store.profileView(user),
			activeLobby: state.lobby()?.players.has(user.id) ? state.lobby().id : null,
			twitchLinked: Boolean(account),
			twitchEnabled: peer.relay,
		};
	}
	function http(peer, request) {
		const { method, path, body } = request;
		const url = new URL(path, "http://lotomal.invalid");
		const role = peer.role;
		const current = state.lobby();
		const id = role === "overlay" ? "" : seat(peer);
		const user = id ? state.store.getUser(id) : undefined;
		const route = url.pathname;
		if (route === "/api/session" && method === "GET" && user) return [200, profile(peer, user)];
		if (route === "/api/appearance" && (method === "GET" || (role === "owner" && method === "POST"))) {
			if (method === "POST") {
				if (!record(body) || !Object.hasOwn(themes, body.theme)) return [400, denied];
				state.setTheme(body.theme);
			}
			return [200, { theme: state.theme, themes }];
		}
		// The stream scene tells viewers where to join: the one player link and its room code.
		if (route === "/api/join-info" && method === "GET" && (role === "overlay" || role === "owner")) {
			const url = new URL(link("player"));
			return [200, { url: url.href, site: url.host, code: url.searchParams.get("room") ?? "" }];
		}
		if (route === "/api/player-invite" && method === "POST" && role === "owner") {
			if (!current) return [409, { message: "Сначала создайте лобби" }];
			return [200, { url: link("player") }];
		}
		if (route === "/api/panel" && method === "POST" && role === "owner") {
			if (!record(body) || !["admin", "overlay"].includes(body.kind) || !current) return [400, denied];
			const target = new URL(link(body.kind));
			target.searchParams.set("lobbyId", current.id);
			if (body.kind === "overlay" && ["relay", "framed"].includes(body.variant))
				target.searchParams.set("variant", body.variant);
			return [200, { url: target.href }];
		}
		if (route === "/api/loto") {
			const command = method === "POST" ? body : Object.fromEntries(url.searchParams);
			if (!record(command)) return [400, denied];
			if (method !== "POST" && (method !== "GET" || !["get_state", "list_lobbies"].includes(command.action)))
				return [405, denied];
			return [200, dispatch(peer, command, null)];
		}
		if (method === "GET" && current && url.searchParams.get("lobbyId") === current.id) {
			if (route === "/api/admin-state" && role === "operator") return [200, state.store.adminState(current)];
			if (route === "/api/overlay" && role === "overlay") return [200, state.store.overlayState(current)];
		}
		if (method === "GET" && user && route === "/api/users/" + id + "/stats")
			return [200, state.store.profileView(user)];
		return [404, denied];
	}
	function openChannel(peer, ch) {
		if (peer.channels.has(ch)) return;
		if (peer.channels.size >= channelLimit) {
			const [oldest] = peer.channels.keys();
			closeChannel(peer, oldest, true);
		}
		const socket = {
			readyState: 1,
			bufferedAmount: 0,
			send(data) {
				if (socket.readyState === 1) deliver(peer, { ch, m: decode(data) });
			},
			terminate() {
				closeChannel(peer, ch, true);
			},
		};
		const session = new network.Session(socket, randomUUID());
		const id = seat(peer);
		if (peer.role !== "overlay" && peer.role !== "operator") session.authUserId = id;
		state.hub.add(session);
		peer.channels.set(ch, { socket, session });
	}
	function closeChannel(peer, ch, notify) {
		const channel = peer.channels.get(ch);
		if (!channel) return;
		peer.channels.delete(ch);
		channel.socket.readyState = 3;
		if (!closed) state.store.onSessionClosed(channel.session);
		state.hub.remove(channel.session);
		if (notify) deliver(peer, { ch, closed: true });
	}
	function frame(peer, ch, envelope) {
		const channel = peer.channels.get(ch);
		if (!channel) return deliver(peer, { ch, closed: true });
		if (!state.hub.takeToken(channel.session)) return closeChannel(peer, ch, true);
		if (
			!record(envelope) ||
			envelope.type !== "api" ||
			!text(envelope.requestId, 100) ||
			!record(envelope.payload)
		)
			return closeChannel(peer, ch, true);
		const result = dispatch(peer, envelope.payload, channel.session);
		state.hub.send(
			channel.session,
			Array.isArray(result)
				? { type: "list", items: result, requestId: envelope.requestId }
				: { ...result, requestId: envelope.requestId },
		);
	}
	function identify(peer, value) {
		const id = seat(peer);
		if (!id || peer.role === "operator" || !text(value.ticket, 36) || !ticketPattern.test(value.ticket)) return;
		// A player's seat and card belong to the account that first named it: the site gives one account the
		// same ticket in a room. Another account in the same tab (sign-out, sign-in) gets a seat of its own
		// instead of the previous player's card and results; the first account coming back keeps its card.
		// The site renews a ticket after twelve hours; `person` is the same person all the time.
		const person = text(value.person, 64) && /^[0-9a-f]{64}$/.test(value.person) ? value.person : undefined;
		const prior = accounts.get(peer.role);
		const same = prior && (prior.person && person ? prior.person === person : prior.ticket === value.ticket);
		if (prior && !same && peer.role.startsWith("player")) {
			deliver(peer, { seatTaken: true });
			return;
		}
		const name = typeof value.name === "string" ? value.name.trim().slice(0, 40) : "";
		const avatar = profilePicture(value.avatar, site);
		if (!prior || prior.ticket !== value.ticket || prior.person !== person) state.account(peer.role, { ticket: value.ticket, person: person ?? (same ? prior.person : undefined) });
		unite();
		const now = state.ids[peer.role] ?? id;
		if (name) state.profile(now, name, avatar ?? state.store.getUser(now)?.avatar);
		// The program's own list of guests reads the name here: the profile may come after its owner.
		if (name && peer.role.startsWith("player")) peer.actor.name = name;
	}

	ensureLobby();
	seatTesters();
	// The program may have ended between the last cell and the record: the Host knows the rounds it has.
	if (state.lobby()?.status === "finished") unsaid.push(result(state.lobby()));
	tell();
	return {
		manifest,
		connect(key, actor, out, relay = true) {
			if (!originalRole(actor)) {
				for (const frame of parts({ v: 1, type: "app", refused: "NO_SPECTATORS" })) out(frame);
				return;
			}
			const peer = {
				role: originalRole(actor),
				actor,
				name: actor.name,
				out,
				relay,
				channels: new Map(),
				throttle: new network.Session(null, randomUUID()),
			};
			peers.set(key, peer);
			if (peer.role.startsWith("player")) seat(peer);
			deliver(peer, { hello: { lobby: lobbyNotice() } });
		},
		receive(key, payload) {
			const peer = peers.get(key);
			if (!peer || closed || !record(payload)) return;
			try {
				switch (payload.op) {
					case "open":
						if (text(payload.ch, 12)) openChannel(peer, payload.ch);
						return;
					case "close":
						if (text(payload.ch, 12)) closeChannel(peer, payload.ch, false);
						return;
					case "send":
						if (text(payload.ch, 12)) frame(peer, payload.ch, payload.m);
						return;
					case "identify":
						identify(peer, payload);
						return;
					case "http": {
						if (!text(payload.id, 16) || !["GET", "POST"].includes(payload.method) || !text(payload.path, 400))
							return;
						if (!state.hub.takeToken(peer.throttle))
							return deliver(peer, { res: payload.id, status: 429, body: denied });
						let status, body;
						try {
							[status, body] = http(peer, payload);
						} catch {
							[status, body] = [400, { type: "error", message: "Команда не сохранена" }];
						}
						return deliver(peer, { res: payload.id, status, body });
					}
				}
			} catch {
				if (text(payload.ch, 12)) closeChannel(peer, payload.ch, true);
			}
		},
		remove(actorId) {
			if (!closed) state.removePlayer("player" + actorId);
		},
		disconnect(key) {
			const peer = peers.get(key);
			if (!peer) return;
			peers.delete(key);
			for (const ch of [...peer.channels.keys()]) closeChannel(peer, ch, false);
		},
		close() {
			closed = true;
			for (const hand of hands) clearTimeout(hand);
			for (const key of [...peers.keys()]) this.disconnect(key);
			state.close();
		},
	};
}

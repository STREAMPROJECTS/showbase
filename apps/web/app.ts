import { BrowserChannel } from "./rtc.js";
import type { Line, ThinLine } from "../../packages/protocol/thin-line.js";
import { ru } from "./strings.js";
import { decodeReply, type Snapshot } from "./frames.js";
import { views } from "./registry.js";
import type { Command, Role } from "../../packages/protocol/index.js";

function el<T extends HTMLElement = HTMLElement>(id: string) {
	return document.getElementById(id) as T;
}
const code = el<HTMLInputElement>("code"),
	nick = el<HTMLInputElement>("nick"),
	role = el<HTMLSelectElement>("role");
const form = el<HTMLFormElement>("entry"),
	status = el("status");
const params = new URLSearchParams(location.search);
if (params.get("diag") === "1") document.body.dataset.diag = "on";
const initialRole = params.get("role") ?? "player";
const privileged = ["owner", "admin", "overlay"].includes(initialRole);
const invitationKey = `showbase/invite/${params.get("room")}/${initialRole}`;
const fragment = location.hash.slice(1);
if (Object.hasOwn(ru.roles, initialRole) && /^[a-f0-9]{64}$/.test(fragment))
	sessionStorage.setItem(invitationKey, fragment);
const invited = sessionStorage.getItem(invitationKey);
if (fragment)
	history.replaceState(null, "", location.pathname + location.search);
// Each invitation carries one role; the form names it instead of offering a picker.
const entryRole = Object.hasOwn(ru.roles, initialRole)
	? (initialRole as keyof typeof ru.roles)
	: "player";
role.add(new Option(ru.roles[entryRole], entryRole));
role.value = entryRole;
el("roleChip").textContent = ru.roles[entryRole];
// The entry card takes the colour of the chosen role before the session starts.
document.body.dataset.role = role.value;
role.addEventListener("change", () => {
	document.body.dataset.role = role.value;
});
code.value = params.get("room") ?? "";
// The organizer arrives from the Host with a fresh invitation; one click on «Войти» is enough.
if (entryRole === "owner") nick.value = ru.host;
el("title").textContent = ru.title;
el("codeLabel").textContent = ru.code;
el("nickLabel").textContent = ru.nick;
el("enter").textContent = ru.enter;
type Saved = {
	proof: string;
	name: string;
	joined: boolean;
	invite?: string;
	pending?: Command;
};

let saved: Saved,
	room = "",
	as: Role,
	key = "",
	socket: Line | undefined,
	attempt = 0,
	refusals = 0,
	online = false,
	stopped = false;
let last: Snapshot | undefined;
let reconnects = 0;
// A direct channel that keeps breaking is worse than the server: after two short lives this tab stays on the server.
// A direct channel that died young counts against the direct way only if the server still answered: then the next
// attempt gets in at once. When the organizer's program restarts or the whole network is gone, the way is not to blame.
let shaky = 0;
let suspect = false;
// Some providers let a connection to a foreign server carry a few kilobytes, and then it goes silent without closing.
// After one such line this tab takes short ones that change in time (thin-line.ts), also after a reload.
const frozenKey = "showbase/short-lines";
let frozen = Number(sessionStorage.getItem(frozenKey)) > Date.now();
function remember(short: boolean) {
	frozen = short;
	sessionStorage.setItem(frozenKey, String(short ? Date.now() + 1800000 : 0));
}
let Thin: typeof ThinLine | undefined;
let thinWaited = false;
/** This tab has gone back to ordinary lines once. If that was a mistake, it does not try again. */
let cured = false;
const thinFile = "/thin-line.js";
const thinLoaded = document.querySelector('meta[name="showbase-local"]')
	? Promise.resolve()
	: import(thinFile).then((m: { ThinLine: typeof ThinLine }) => { Thin = m.ThinLine; }, () => {});
/** When this page began to look for the room. */
let sought = performance.now();
let rtc: BrowserChannel | undefined;
let closeTransport: (() => void) | undefined;
function diagnostics(rtt?: number) {
	el("transport").textContent = [
		document.querySelector('meta[name="showbase-local"]')
			? ru.localTransport
			: rtc?.path === "direct"
				? ru.direct
				: rtc?.path === "turn"
					? ru.turn
					: ru.transport,
		`${ru.reconnects} ${reconnects}`,
		...(rtt === undefined ? [] : [`${ru.latency} ${Math.round(rtt)} ${ru.ms}`]),
	].join(" · ");
}
function save() {
	sessionStorage.setItem(key, JSON.stringify(saved));
}
function report(message: string) {
	status.textContent = message;
}
function chip(className: string, value: string, hint?: string) {
	const span = document.createElement("span");
	span.className = className;
	if (hint) {
		const label = document.createElement("span");
		label.className = "visually-hidden";
		label.textContent = `${hint} `;
		span.append(label);
	}
	span.append(value);
	return span;
}
/** The own page of a game for this role; the test game is drawn right here. */
function gamePage(game: string, role: string) {
	const folder = ({ "quiz-board": "/quiz/", "wheel-show": "/wheel/", "poker-table": "/poker/" } as Record<string, string>)[game];
	if (folder) {
		return role === "player" ? folder : role === "overlay" && game !== "quiz-board" ? `${folder}overlay.html?role=overlay` : `${folder}?role=${role}`;
	}
	if (game !== "lotomal") return "";
	switch (role) {
		case "player":
			return "/lotomal/";
		case "owner":
			return "/lotomal/?role=owner";
		case "admin":
			return "/lotomal/admin.html?role=admin";
		case "overlay":
			return "/lotomal/overlay.html?role=overlay";
		default:
			return "";
	}
}
function draw() {
	if (!last) return;
	const roleLabel = ru.roles[last.role];
	el("identity").replaceChildren(
		// Seats without a chosen name are called by their role; one chip is enough then.
		...(last.name === roleLabel ? [] : [chip("who", last.name)]),
		chip("role", roleLabel),
		chip("room-code", room, ru.code),
	);
	document.body.dataset.game = last.game;
	el("revision").textContent = `${ru.revision} ${last.revision}`;
	if (last.game === "lotomal") {
		el("game").replaceChildren();
		report("Зрители Лотомали смотрят игру на стриме ведущего. Чтобы играть, войдите как игрок.");
		return;
	}
	const render = views.get(`${last.game}@${last.gameVersion}`);
	if (!render) {
		el("game").replaceChildren();
		report(explain("VERSION_MISMATCH"));
		stopped = true;
		closeTransport?.();
		return;
	}
	render(
		el("game"),
		last.view,
		last.role,
		action,
		online && !saved.pending,
		(name, cursor) => {
			if (online && socket && !saved.pending)
				sendAction(
					socket,
					JSON.stringify({
						v: 1,
						type: "page",
						room,
						id: crypto.randomUUID(),
						name,
						cursor,
					}),
				);
		},
	);
}
function action(kind: string, payload: Record<string, unknown> = {}) {
	if (
		!online ||
		!last ||
		saved.pending ||
		!socket ||
		(!rtc?.released && socket.readyState !== WebSocket.OPEN)
	)
		return;
	saved.pending = {
		v: 1,
		type: "command",
		kind,
		payload,
		id: crypto.randomUUID(),
		room,
		expectedRevision: last.revision,
	};
	save();
	sendAction(socket, JSON.stringify(saved.pending));
	report(ru.waiting);
	draw();
}
function explain(code: string) {
	return ru.errors[code as keyof typeof ru.errors] ?? code;
}
/** Frames of this page while the game moves from the server to the direct channel. */
const waiting: string[] = [];
function sendAction(ws: Line, text: string) {
	if (rtc?.path === "moving") waiting.push(text);
	else if (rtc?.path === "direct" || rtc?.path === "turn") rtc.send(text);
	else if (rtc?.path === "relay") ws.send(text);
}
function flush(ws: Line) {
	for (const text of waiting.splice(0)) sendAction(ws, text);
}
// A phone was unlocked or changed its network: the old line is often dead, and the page asks at once instead of
// waiting for its timer.
let check: (() => void) | undefined;
let retry: ReturnType<typeof setTimeout> | undefined;
const isLocal = document.querySelector('meta[name="showbase-local"]') !== null;
/** Since when the lobby has been out of reach; 0 while the page is in it. */
let lostAt = 0;
// Every attempt costs the free server, so a lobby that has been away for long is asked less often. An opened tab,
// an unlocked phone and a new network ask at once (`nudge`).
function pause() {
	const quick = Math.min(5000, 250 * 2 ** Math.min(attempt++, 5)) + Math.random() * 300;
	lostAt ||= performance.now();
	const away = performance.now() - lostAt;
	if (isLocal || away < 60000) return quick;
	return (away < 300000 ? 20000 : away < 900000 ? 60000 : 300000) * (0.8 + Math.random() * 0.4);
}
/** A hidden tab of a lobby that left long ago waits for its reader. */
const asleep = () => !isLocal && document.hidden && lostAt > 0 && performance.now() - lostAt > 900000;
function nudge() {
	if (stopped || document.hidden) return;
	if (online) return check?.();
	if (retry === undefined) return check?.();
	clearTimeout(retry);
	retry = undefined;
	attempt = lostAt = 0;
	connect();
}
addEventListener("online", nudge);
document.addEventListener("visibilitychange", nudge);
(navigator as { connection?: EventTarget }).connection?.addEventListener?.("change", nudge);
function connect() {
	retry = undefined;
	if (asleep()) {
		retry = setTimeout(connect, 300000);
		return;
	}
	if (frozen && Number(sessionStorage.getItem(frozenKey)) <= Date.now()) frozen = false;
	// Without the short lines the page goes on as before.
	if (frozen && !Thin && !thinWaited) {
		thinWaited = true;
		void Promise.race([thinLoaded, new Promise((resolve) => setTimeout(resolve, 4000))]).then(connect);
		return;
	}
	const endpoint =
		document.querySelector<HTMLMetaElement>('meta[name="showbase-relay"]')
			?.content ||
		(location.protocol === "https:" ? "wss://" : "ws://") + location.host;
	const target = new URL("/room", endpoint);
	if (target.hostname.endsWith(".workers.dev"))
		target.searchParams.set("room", room);
	const thin = frozen && Thin !== undefined;
	const ws = (thin && Thin ? new Thin(target) : new WebSocket(target)) as Line;
	socket = ws;
	let healthy = false;
	if (thin && !cured)
		ws.onhealthy = () => {
			cured = healthy = true;
			remember(false);
		};
	let first = true,
		finished = false,
		releaseOffered = false;
	const move: { to: "direct" | "turn"; after: string; held: string[] } = { to: "direct", after: "", held: [] };
	// When the server was asked and has not answered yet. A hidden tab wakes up once a minute, so time since the last
	// frame says nothing about the line.
	let unanswered = 0,
		beats = 0,
		frames = 0,
		bytes = 0,
		ticked = performance.now();
	/** The game goes through the server now, or is about to. */
	const served = () => !isLocal && (channel.path === "relay" || channel.path === "moving");
	/** The line went silent by itself: the server does not answer either. One that has carried a lot was an ordinary one. */
	const silent = () => {
		if (!thin && served() && lived >= 7 && frames > 0 && frames <= 60 && bytes <= 65536) remember(true);
		disconnect();
	};
	// How many half-seconds the page has lived through since the question. One that stood still itself, on a busy phone
	// or in a hidden tab, has not heard the answer either and blames nobody.
	let lived = 0,
		living: ReturnType<typeof setInterval> | undefined;
	/** The server answers this word by itself: a page that only watches costs it nothing. */
	function ask() {
		if (ws.readyState !== WebSocket.OPEN) return;
		if (!unanswered) {
			unanswered = performance.now();
			living = setInterval(() => lived++, 500);
		}
		ws.send("showbase:keepalive");
	}
	function answered() {
		unanswered = lived = 0;
		clearInterval(living);
	}
	waiting.length = 0;
	let probe: { id: string; at: number } | undefined;
	function ping() {
		// After a sleep the old line is dead whatever the network is.
		const dead = performance.now() - ticked > 8000 ? disconnect : silent;
		ticked = performance.now();
		if (!channel.released && ws.readyState !== WebSocket.OPEN) return;
		if (online && probe && performance.now() - probe.at > 10000) return dead();
		if (healthy && online && !saved.pending) return disconnect();
		if (served()) {
			if (unanswered && performance.now() - unanswered > 10000) return dead();
			ask();
			if (beats++ % 8) return;
		}
		if (!online || probe) return;
		probe = { id: crypto.randomUUID(), at: performance.now() };
		sendAction(ws, JSON.stringify({ v: 1, type: "ping", id: probe.id }));
	}
	check = () => {
		if (finished) return;
		if (!online) {
			if (channel.path === "connecting") return;
			// An attempt that has just begun may belong to the new network already.
			if (performance.now() - began < 1500) return void setTimeout(() => check?.(), 1500);
			attempt = 0;
			return disconnect();
		}
		if (!probe) {
			probe = { id: crypto.randomUUID(), at: performance.now() };
			sendAction(ws, JSON.stringify({ v: 1, type: "ping", id: probe.id }));
		}
		const { id } = probe;
		setTimeout(() => {
			if (probe?.id === id) disconnect();
		}, 4000);
	};
	const interval = setInterval(ping, 4000);
	// The first attempt is short: it often starts while the network is still away. A slow line gets more time next.
	const began = performance.now();
	const timeout = setTimeout(
		() => {
			if (!online && channel.path !== "connecting") silent();
		},
		attempt > 1 ? 16000 : 8000,
	);
	const asking = setTimeout(() => {
		if (!online && served()) ask();
	}, 2500);
	const longest = setTimeout(() => {
		if (!online) disconnect();
	}, 16000);
	// A call made while the network was away is repeated by the system ever more rarely: a new one gets through sooner.
	// Some calls are more patient, for a network that really is slow.
	const dialing = setTimeout(() => {
		if (ws.readyState === WebSocket.CONNECTING) disconnect();
	}, attempt % 6 ? (attempt % 3 ? 6000 : 9000) : 16000);
	ws.onopen = () =>
		ws.send(
			JSON.stringify({
				v: 1,
				type: "join",
				room,
				role: as,
				name: saved.name,
				proof: saved.proof,
				resume: saved.joined,
				delta: true,
				rtc: true,
				...(ws.line ? { line: ws.line } : {}),
				...(shaky + Number(suspect) >= 2 ? { fallback: true } : {}),
				invite: saved.invite,
			}),
		);
	const channel = new BrowserChannel(
		ws,
		(text) => receive(text, true),
		() => {
			suspect = performance.now() - channel.since < 60000;
			if (!suspect) shaky = 0;
			disconnect();
		},
		() => flush(ws),
	);
	// Without a network the browser keeps a closing socket for minutes: the page does not wait for its word.
	function disconnect() {
		endSession();
		ws.close();
	}
	closeTransport = disconnect;
	rtc = channel;
	ws.onmessage = (event) => {
		answered();
		frames++;
		bytes += String(event.data).length;
		if (frozen && !thin && (frames > 60 || bytes > 65536)) remember(false);
		if (event.data !== "showbase:alive") receive(event.data, false);
	};
	function receive(text: string, direct: boolean) {
		if (finished) return;
		let m: ReturnType<typeof decodeReply>;
		try {
			const wire = JSON.parse(text);
			if (
				!direct &&
				wire.v === 1 &&
				wire.type === "rtc-offer" &&
				typeof wire.sdp === "string"
			) {
				// Whoever already plays through the server goes on playing while the direct channel is looked for.
				if (!online) channel.path = "connecting";
				void channel.answer(wire.sdp, wire.stun, wire.rendezvous, wire.turn);
				return;
			}
			if (
				direct &&
				wire.v === 1 &&
				wire.type === "path" &&
				["direct", "turn"].includes(wire.path)
			) {
				channel.since = performance.now();
				if (online) {
					// Our own frames wait. Once the Host answers this ping, it has read everything sent through the server.
					channel.path = "moving";
					move.to = wire.path;
					move.after = crypto.randomUUID();
					ws.send(JSON.stringify({ v: 1, type: "ping", id: move.after }));
					ask();
					// The game stands still until the server has said its last word. A frozen line never says it.
					setTimeout(() => {
						if (!finished && channel.path === "moving") silent();
					}, 8000);
					return;
				}
				channel.path = wire.path;
				releaseOffered =
					wire.path === "direct" && wire.releaseSignaling === true;
				return;
			}
			if (channel.path === "moving") {
				if (!direct && wire.type === "pong" && wire.id === move.after) {
					channel.asked = channel.send(JSON.stringify({ v: 1, type: "release-signaling" }));
					return;
				}
				if (!direct && wire.type === "moved") {
					// Nothing more comes through the server: read what the direct channel has brought meanwhile.
					channel.path = move.to;
					if (move.to === "direct") {
						channel.released = true;
						ws.close(1000);
					}
					for (const held of move.held.splice(0)) receive(held, true);
					flush(ws);
					diagnostics();
					return;
				}
				if (direct) {
					move.held.push(text);
					return;
				}
			}
			if (
				direct &&
				wire.v === 1 &&
				wire.type === "signaling-released"
			) {
				// After a move this answer may come later than the last word of the server; only an older Host waits for it.
				if (releaseOffered && online) {
					channel.released = true;
					ws.close(1000);
				}
				return;
			}
			m = decodeReply(wire, last);
		} catch (e) {
			if (e instanceof Error && e.message === "RESYNC") {
				disconnect();
				return;
			}
			stopped = true;
			report(
				explain(
					e instanceof Error && e.message === "VERSION_MISMATCH"
						? "VERSION_MISMATCH"
						: "INVALID_PAYLOAD",
				),
			);
			disconnect();
			return;
		}
		if (m.type === "pong") {
			if (probe && m.id === probe.id) {
				diagnostics(performance.now() - probe.at);
				probe = undefined;
			}
			return;
		}
		if (m.type === "grant") {
			ws.send(JSON.stringify({ v: 1, type: "grant", token: m.token }));
			return;
		}
		if (m.type === "reject") {
			if (m.id && saved.pending?.id === m.id) {
				delete saved.pending;
				save();
			}
			if (m.code === "RTC_RECONNECT" || m.code === "RTC_FALLBACK") return;
			// Somebody who already plays is never turned away by a network: it may come back, and the seat waits.
			// A newcomer gets a second attempt by itself.
			const again = m.code === "DIRECT_UNAVAILABLE" && (++refusals < 2 || saved.joined);
			if (!m.id && m.code !== "HOST_OFFLINE" && m.code !== "RATE_LIMITED" && !again) stopped = true;
			report(m.code === "HOST_OFFLINE" ? ru.offline : explain(m.code));
			draw();
			return;
		}
		if (m.type === "ack" && m.id === saved.pending?.id) {
			delete saved.pending;
			save();
			report(ru.online);
			draw();
			return;
		}
		if (
			m.type !== "snapshot" ||
			m.room !== room ||
			m.role !== as ||
			!Number.isSafeInteger(m.revision)
		)
			return;
		if (last && m.revision < last.revision) return;
		// Games with their own pages continue there with the same seat and proof.
		const page = gamePage(m.game, m.role);
		if (page) {
			saved.joined = true;
			delete saved.invite;
			sessionStorage.removeItem(invitationKey);
			save();
			finished = true;
			ws.close(1000);
			location.replace(`${page}${page.includes("?") ? "&" : "?"}room=${room}`);
			return;
		}
		last = m;
		if (!online && suspect) shaky++;
		suspect = false;
		online = true;
		attempt = refusals = lostAt = 0;
		saved.joined = true;
		delete saved.invite;
		sessionStorage.removeItem(invitationKey);
		save();
		clearTimeout(timeout);
		form.hidden = true;
		el("room").hidden = false;
		document.body.classList.add("online", "in-room");
		draw();
		report(saved.pending ? ru.waiting : ru.online);
		if (first) {
			if (direct && releaseOffered)
				channel.send(JSON.stringify({ v: 1, type: "release-signaling" }));
			diagnostics();
			ping();
		}
		if (first && saved.pending) sendAction(ws, JSON.stringify(saved.pending));
		first = false;
	}
	ws.onclose = () => {
		if (!channel.released) endSession();
	};
	function endSession() {
		if (finished) return;
		finished = true;
		channel.close();
		clearInterval(interval);
		clearTimeout(timeout);
		clearTimeout(longest);
		clearTimeout(asking);
		clearInterval(living);
		clearTimeout(dialing);
		if (!online) suspect = false;
		// Where no direct channel is possible either, the server is still better than nothing.
		online = false;
		diagnostics();
		document.body.classList.remove("online");
		draw();
		if (stopped) {
			if (!saved.joined || !last || channel.path !== "relay") {
				form.hidden = false;
				el<HTMLButtonElement>("enter").disabled = false;
			}
			return;
		}
		reconnects++;
		// After a refusal the advice stays on the screen during the next attempt.
		// The server does not say why it did not open the line: the browser keeps that from the page.
		if (!refusals) report(saved.joined ? ru.offline : performance.now() - sought > 15000 ? ru.unreachable : ru.connecting);
		retry = setTimeout(connect, pause());
	}
}
const passwordField = el<HTMLInputElement>("guestPassword");
const allowPassword =
	!privileged &&
	!invited &&
	location.hostname === "127.0.0.1" &&
	document
		.querySelector('meta[name="showbase-guest-password"]')
		?.getAttribute("content") === "yes";
el("passwordLabel").hidden = !allowPassword;
async function begin() {
	room = code.value.trim().toUpperCase();
	as = role.value as Role;
	key = `showbase/${room}/${as}`;
	const prior = sessionStorage.getItem(key);
	saved = prior
		? JSON.parse(prior)
		: {
				name: nick.value.trim(),
				joined: false,
				proof: Array.from(crypto.getRandomValues(new Uint8Array(32)), (n) =>
					n.toString(16).padStart(2, "0"),
				).join(""),
			};
	if (!saved.joined && allowPassword && passwordField.value) {
		const password = passwordField.value;
		passwordField.value = "";
		el<HTMLButtonElement>("enter").disabled = true;
		try {
			const enc = new TextEncoder();
			const base = await crypto.subtle.importKey(
				"raw",
				enc.encode(password),
				"PBKDF2",
				false,
				["deriveKey"],
			);
			const key = await crypto.subtle.deriveKey(
				{
					name: "PBKDF2",
					salt: enc.encode("Showbase/guest/" + room),
					iterations: 600000,
					hash: "SHA-256",
				},
				base,
				{ name: "HMAC", hash: "SHA-256", length: 256 },
				false,
				["sign"],
			);
			const tag = await crypto.subtle.sign(
				"HMAC",
				key,
				enc.encode([room, as, saved.proof].join("/")),
			);
			saved.invite = Array.from(new Uint8Array(tag), (byte) =>
				byte.toString(16).padStart(2, "0"),
			).join("");
		} catch {
			el<HTMLButtonElement>("enter").disabled = false;
			report("Не удалось подготовить вход по паролю.");
			return;
		}
	}
	if (!saved.joined) {
		saved.name = nick.value.trim() || saved.name;
		if (invited && params.get("room") === room && initialRole === as)
			saved.invite = invited;
	}
	save();
	stopped = false;
	shaky = 0;
	suspect = false;
	last = undefined;
	attempt = refusals = lostAt = 0;
	sought = performance.now();
	history.replaceState(null, "", `/?room=${room}&role=${as}`);
	document.body.dataset.role = as;
	document.body.classList.toggle("overlay", as === "overlay");
	// OBS composes the page over video, so even the canvas must stay transparent.
	document.documentElement.classList.toggle("transparent", as === "overlay");
	form.hidden = true;
	el<HTMLButtonElement>("enter").disabled = true;
	report(ru.connecting);
	connect();
}
form.onsubmit = (e) => {
	e.preventDefault();
	begin();
};
if (
	code.value &&
	(role.value === "overlay" ||
		sessionStorage.getItem(`showbase/${code.value}/${role.value}`))
) {
	if (role.value === "overlay") nick.value = ru.roles.overlay;
	begin();
}

// The pages of «Своя игра», «Поле чудес» and the poker table ↔ the organizer's Host, inside one Showbase room connection: through
// the server at once, then a direct channel to the organizer's computer (or the local screen there).
import type { Line, ThinLine } from "../../../packages/protocol/thin-line.js";
import type { AppFrame } from "../model.js";

// The installation fills these in; request parameters never do.
const relay = "__SHOWBASE_RELAY__" as string;
const local = "__SHOWBASE_LOCAL__" as unknown as boolean;

// Every game serves this file from its own folder, and the folder says whose page it is.
const games: Record<string, { folder: string; title: string }> = {
	lotomal: { folder: "/lotomal/", title: "Lotomal" },
	"quiz-board": { folder: "/quiz/", title: "Своя игра" },
	"wheel-show": { folder: "/wheel/", title: "Поле чудес" },
	"poker-table": { folder: "/poker/", title: "Покер" },
};
const gameId = Object.keys(games).find((id) => location.pathname.startsWith(games[id]?.folder ?? "?")) ?? "quiz-board";
const here = games[gameId] as { folder: string; title: string };

export type Role = "player" | "spectator" | "owner" | "admin" | "overlay";
export interface Ack {
	ok: boolean;
	code?: string;
	message?: string;
	token?: string;
}
export type Status =
	| { state: "connecting" | "online" }
	| { state: "offline"; text: string }
	/** `again`: the cause may pass, so the page offers one more try. */
	| { state: "failed"; text: string; again?: boolean }
	| { state: "signin" };

const roleNames: Record<Role, string> = {
	player: "Игрок",
	spectator: "Зритель",
	owner: "Ведущий",
	admin: "Оператор",
	overlay: "Сцена OBS",
};

const params = new URLSearchParams(location.search);
const room = (params.get("room") ?? "").toUpperCase();
const askedRole = params.get("role") ?? "player";
const role: Role = Object.hasOwn(roleNames, askedRole)
	? (askedRole as Role)
	: "player";
const inviteKey = `showbase/invite/${room}/${role}`;
const fragment = location.hash.slice(1);
if (/^[a-f0-9]{64}$/.test(fragment)) {
	sessionStorage.setItem(inviteKey, fragment);
	history.replaceState(null, "", location.pathname + location.search);
}
// «Открыть экран ведущего» once more: the previous link no longer works, so the window brings a fresh one.
addEventListener("hashchange", () => {
	const fresh = location.hash.slice(1);
	if (!/^[a-f0-9]{64}$/.test(fresh)) return;
	history.replaceState(null, "", location.pathname + location.search);
	if (online) return;
	sessionStorage.setItem(inviteKey, fresh);
	location.reload();
});
const key = `showbase/${room}/${role}`;
const hex = () =>
	Array.from(crypto.getRandomValues(new Uint8Array(32)), (n) =>
		n.toString(16).padStart(2, "0"),
	).join("");
interface Saved {
	proof: string;
	joined: boolean;
	name?: string;
	invite?: string | undefined;
}
let saved: Saved;
try {
	saved = JSON.parse(sessionStorage.getItem(key) ?? "null") as Saved;
} catch {
	saved = { proof: "", joined: false };
}
if (
	!saved ||
	typeof saved.proof !== "string" ||
	!/^[a-f0-9]{64}$/.test(saved.proof)
)
	saved = { proof: hex(), joined: false };
const save = () => sessionStorage.setItem(key, JSON.stringify(saved));

const isLocal = local === true;
const frameListeners: ((frame: AppFrame) => void)[] = [];
const statusListeners: ((status: Status) => void)[] = [];
let lastStatus: Status = { state: "connecting" };
function status(next: Status) {
	lastStatus = next;
	for (const listener of statusListeners) listener(next);
}

// ---- the account of a player on the site ----
interface Account {
	ticket: string;
	person?: string;
	name: string;
	avatar?: string;
}
let account: Account | undefined;
let signedOut = false;
const noteListeners: ((text: string) => void)[] = [];
/** Asks the site for the player's ticket. The answer is how many milliseconds to wait before the next question. */
async function askTicket(): Promise<number | undefined> {
	try {
		const response = await fetch("/api/play-ticket", {
			method: "POST",
			credentials: "same-origin",
			referrerPolicy: "same-origin",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ room }),
			signal: AbortSignal.timeout(10000),
		});
		if (response.ok) account = (await response.json()) as Account;
		signedOut = response.status === 401;
		if (response.ok || (response.status < 500 && response.status !== 429)) return undefined;
		return Math.min(Number(response.headers.get("Retry-After")) || 0, 60) * 1000;
	} catch {
		return 0;
	}
}
/** A busy site keeps nobody at the door: after the first answer the player comes in, and the profile follows. */
const accountReady = (async () => {
	if (isLocal || role !== "player") return;
	const pause = await askTicket();
	if (pause !== undefined) void askAgain(pause);
})();
async function askAgain(pause: number) {
	for (let n = 0, next: number | undefined = pause; next !== undefined && !stopped; n++) {
		// A whole hall was refused at the same moment: everybody comes back at a moment of their own.
		await new Promise((resolve) => setTimeout(resolve, Math.max(next as number, Math.min(60000, 2000 * 2 ** n)) * (1 + Math.random() / 2)));
		next = await askTicket();
		if (next !== undefined && n === 1) for (const note of noteListeners) note("Профиль пока не подключился: сайт занят. Играйте, он подключится сам.");
		if (next === undefined && n > 1) for (const note of noteListeners) note(account ? "Профиль подключён: победы этой игры попадут в него." : "Профиль не подключился. Чтобы победы сохранялись, войдите через Twitch на сайте и откройте ссылку снова.");
	}
	if (online) identify();
}
function identify() {
	if (account?.ticket)
		command({
			op: "identify",
			ticket: account.ticket,
			...(account.person ? { person: account.person } : {}),
			name: account.name,
			avatar: account.avatar,
		});
}

// ---- sending: the Host and the relay close a browser that sends more than 20 frames in a second ----
let ws: Line | undefined;
let rtc: DirectChannel | undefined;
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
const thinLoaded = isLocal
	? Promise.resolve()
	: import(thinFile).then((m: { ThinLine: typeof ThinLine }) => { Thin = m.ThinLine; }, () => {});
/** When this page began to look for the lobby. */
const opened = performance.now();
/** The room was lost and is not back yet: its notice stays through all the attempts. */
let gone = false;
let online = false;
let stopped = false;
let attempt = 0;
let probe: { id: string; at: number } | undefined;
let clockOffset = 0;
// Game commands go before file requests, and both share one budget on every path: at most 6 at once and
// 12 a second, so no second ever carries more than 18 frames. A big picture used to send a file request
// every few milliseconds over the direct channel, and the Host cut the player off (RATE_LIMITED).
const queue: string[] = [];
const mediaQueue: string[] = [];
const burst = 6;
let tokens = burst;
let refill: ReturnType<typeof setInterval> | undefined;
interface Sent {
	payload: Record<string, unknown>;
	/** The line broke before the Host answered: nobody knows whether the command arrived. */
	unsure: boolean;
	done: (ack: Ack) => void;
}
const pending = new Map<string, Sent>();
const assembling = new Map<string, string[]>();
const mediaWaiters = new Map<
	string,
	{
		resolve: (m: NonNullable<AppFrame["media"]>) => void;
		reject: (e: Error) => void;
	}
>();

function flush() {
	// The Host takes nothing before the page is in the room: a file asked too early used to end the visit.
	const direct = online && rtc?.open() === true;
	const socket = online && !direct && (!rtc || rtc.path === "relay") && ws?.readyState === WebSocket.OPEN;
	while ((queue.length || mediaQueue.length) && tokens >= 1 && (direct || socket)) {
		tokens--;
		const frame = (queue.length ? queue.shift() : mediaQueue.shift()) as string;
		if (direct) rtc?.send(frame);
		else ws?.send(frame);
	}
	if (!refill && (queue.length || mediaQueue.length || tokens < burst))
		refill = setInterval(() => {
			tokens = Math.min(burst, tokens + 1.2);
			flush();
			if (!queue.length && !mediaQueue.length && tokens >= burst) {
				clearInterval(refill);
				refill = undefined;
			}
		}, 100);
}
function post(text: string, media = false) {
	(media ? mediaQueue : queue).push(text);
	flush();
}
function command(payload: Record<string, unknown>, media = false) {
	post(
		JSON.stringify({
			v: 1,
			type: "command",
			room,
			id: crypto.randomUUID(),
			kind: "app",
			payload,
			expectedRevision: 0,
		}),
		media,
	);
}

// ---- receiving ----
function onApp(frame: AppFrame) {
	if (frame.seatTaken) {
		stopped = true;
		sessionStorage.removeItem(key);
		location.reload();
		return;
	}
	if (typeof frame.now === "number") clockOffset = frame.now - Date.now();
	if (typeof frame.ack === "string") {
		const sent = pending.get(frame.ack);
		if (sent) {
			pending.delete(frame.ack);
			sent.done({
				ok: frame.ok === true,
				...(frame.code ? { code: frame.code } : {}),
				...(frame.message ? { message: frame.message } : {}),
				...(frame.token ? { token: frame.token } : {}),
			});
		}
		return;
	}
	if (frame.media) {
		const m = frame.media;
		const waiter =
			mediaWaiters.get(`${m.id}:${m.offset ?? "x"}`) ??
			(m.error ? findWaiter(m.id) : undefined);
		if (waiter) waiter.resolve(m);
		return;
	}
	for (const listener of frameListeners) listener(frame);
}
function findWaiter(id: string) {
	for (const [k, w] of mediaWaiters) if (k.startsWith(`${id}:`)) return w;
	return undefined;
}
function receive(text: string) {
	let m: Record<string, unknown>;
	try {
		m = JSON.parse(text) as Record<string, unknown>;
	} catch {
		return;
	}
	if (!m || m.v !== 1) return;
	switch (m.type) {
		case "grant":
			ws?.send(JSON.stringify({ v: 1, type: "grant", token: m.token }));
			return;
		case "pong":
			if (probe && m.id === probe.id) probe = undefined;
			return;
		case "snapshot":
			// A code typed on the site may belong to another game of this organizer: its pages take over the seat
			// this tab has just got, so the person does not come in twice.
			if (typeof m.game === "string" && m.game !== gameId && Object.hasOwn(games, m.game)) {
				stopped = true;
				saved.joined = true;
				saved.invite = undefined;
				sessionStorage.removeItem(inviteKey);
				save();
				const target = new URL(games[m.game]?.folder ?? "/", location.origin);
				target.searchParams.set("room", room);
				if (role !== "player") target.searchParams.set("role", role);
				location.replace(target.href);
				return;
			}
			if (!online) joined();
			return;
		case "delta":
			if (!online) joined();
			return;
		case "app":
			return onApp(m as unknown as AppFrame);
		case "app-part": {
			const id = String(m.id);
			const n = Number(m.n);
			const i = Number(m.i);
			if (
				!Number.isInteger(n) ||
				n < 1 ||
				n > 4000 ||
				!Number.isInteger(i) ||
				i < 0 ||
				i >= n
			)
				return;
			const list = assembling.get(id) ?? [];
			list[i] = String(m.s);
			assembling.set(id, list);
			if (list.filter((x) => typeof x === "string").length === n) {
				assembling.delete(id);
				try {
					const body = JSON.parse(list.join("")) as Record<string, unknown>;
					if (body?.type === "app") onApp(body as unknown as AppFrame);
				} catch {}
			}
			return;
		}
		case "reject":
			if (m.id || m.code === "RTC_RECONNECT" || m.code === "RTC_FALLBACK") return;
			return fail(String(m.code));
	}
}
async function joined() {
	online = true;
	gone = false;
	if (suspect) shaky++;
	suspect = false;
	attempt = lostAt = 0;
	refusals = 0;
	saved.joined = true;
	saved.invite = undefined;
	sessionStorage.removeItem(inviteKey);
	save();
	status({ state: "online" });
	await accountReady;
	identify();
	command({ op: "hello" });
	// What the break caught on its way goes once more under the same number: the Host does it once.
	for (const sent of pending.values()) {
		if (!sent.unsure || !online) continue;
		sent.unsure = false;
		command(sent.payload);
	}
}
/** Closes the connection of the moment; the next attempt follows unless the page has stopped. */
let hangUp: (() => void) | undefined;
const messages: Record<string, string> = {
	FORBIDDEN:
		"Ссылка устарела или уже использована. Попросите ведущего прислать новую.",
	UNAUTHENTICATED: "Ссылка устарела. Попросите ведущего прислать новую.",
	ROOM_NOT_FOUND: "Лобби закрыто. Если ведущий откроет новое, он пришлёт новую ссылку.",
	ROOM_FULL: "Лобби заполнено.",
	ROOM_LIMIT: "Лобби заполнено.",
	REPLACED: "Игра открыта в другой вкладке.",
	RATE_LIMITED: "Слишком много нажатий подряд. Подключаемся снова…",
	HOST_OFFLINE: "Ведущий сейчас не в сети. Ждём, когда лобби снова появится…",
	DIRECT_UNAVAILABLE:
		"Не получилось подключиться к компьютеру ведущего. Выключите VPN, если он включён, или зайдите с другого интернета: с Wi-Fi вместо мобильного или наоборот.",
};
/** Why the next attempt is needed, in words, for the moment the connection closes. */
let cause = "";
let refusals = 0;
function fail(code: string) {
	// Somebody who already plays is never turned away by a network: it may come back, and the seat waits.
	// A newcomer reads the advice at once and gets a second attempt by itself.
	const away = code === "DIRECT_UNAVAILABLE" && saved.joined;
	const again = code === "DIRECT_UNAVAILABLE" && (++refusals < 2 || away);
	if (away && refusals > 1)
		cause = "Сеть не пускает к компьютеру ведущего. Выключите VPN или смените интернет: игра продолжится сама.";
	// The seat was here a moment ago: the link is fine, the organizer has let the person go.
	else if (code === "FORBIDDEN" && saved.joined && role !== "owner" && role !== "overlay") cause = "Ведущий убрал вас из лобби.";
	else if (!away) cause = (messages[code] ?? "Не удалось подключиться к лобби.") + (again ? " Пробуем ещё раз…" : "");
	// A lobby that has just been opened may still be on its way to the server: it is asked for again.
	if (!again && !["HOST_OFFLINE", "ROOM_NOT_FOUND", "RATE_LIMITED"].includes(code)) {
		stopped = true;
		status({ state: "failed", text: cause, again: code === "DIRECT_UNAVAILABLE" || code === "ROOM_FULL" });
	}
	hangUp?.();
}

// ---- a direct channel to the organizer's computer ----
// How long a silent channel is waited for. A phone between two masts or a computer that is busy for a moment says
// "disconnected" after about six seconds, and mostly the same channel goes on right after it: nothing is lost then.
const patience = 4000;
class DirectChannel {
	ended = false;
	released = false;
	/** The Host was told that this page listens to the direct channel from now on. */
	asked = false;
	since = 0;
	path: "relay" | "connecting" | "moving" | "direct" | "turn" = "relay";
	pc: RTCPeerConnection | undefined;
	dc: RTCDataChannel | undefined;
	silence: ReturnType<typeof setTimeout> | undefined;
	constructor(
		readonly socket: Line,
		readonly onText: (text: string) => void,
		readonly lost: () => void,
	) {}
	open() {
		return (
			this.dc?.readyState === "open" &&
			(this.path === "direct" || this.path === "turn")
		);
	}
	async answer(sdp: string, stun: unknown, rendezvous: unknown, turn: unknown) {
		try {
			if (
				this.pc ||
				(rendezvous !== undefined &&
					(typeof rendezvous !== "string" ||
						!/^[a-f0-9]{64}$/.test(rendezvous))) ||
				sdp.length > 12000 ||
				(stun !== undefined &&
					(typeof stun !== "string" || !/^stun:[a-z0-9.-]+:\d+$/i.test(stun)))
			)
				throw Error();
			const servers: RTCIceServer[] =
				typeof stun === "string" ? [{ urls: stun }] : [];
			let relayOnly = false;
			if (turn !== undefined) {
				const t = turn as Record<string, unknown>;
				if (
					!t ||
					typeof t !== "object" ||
					typeof t.urls !== "string" ||
					!/^turn:[a-z0-9.-]+:[0-9]{1,5}\?transport=udp$/i.test(t.urls) ||
					typeof t.username !== "string" ||
					t.username.length > 128 ||
					typeof t.credential !== "string" ||
					t.credential.length > 128 ||
					typeof t.only !== "boolean"
				)
					throw Error();
				servers.push({
					urls: t.urls,
					username: t.username,
					credential: t.credential,
				});
				relayOnly = t.only;
			}
			const pc = new RTCPeerConnection({
				iceServers: servers,
				iceTransportPolicy: relayOnly ? "relay" : "all",
			});
			this.pc = pc;
			pc.ondatachannel = (event) => {
				const dc = event.channel;
				if (
					this.dc ||
					dc.label !== "showbase-v1" ||
					!dc.ordered ||
					dc.maxPacketLifeTime !== null ||
					dc.maxRetransmits !== null
				)
					return this.fail();
				this.dc = dc;
				dc.onmessage = (m) => {
					if (typeof m.data !== "string" || m.data.length > 16384)
						return this.fail();
					this.onText(m.data);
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
				if (!rendezvous) return this.socket.send(body);
				const url = new URL("/api/rendezvous/answer", this.socket.url);
				url.protocol = url.protocol === "wss:" ? "https:" : "http:";
				fetch(url, {
					method: "POST",
					redirect: "error",
					credentials: "omit",
					referrerPolicy: "no-referrer",
					headers: {
						"Content-Type": "application/json",
						Authorization: `Bearer ${String(rendezvous)}`,
					},
					body,
					signal: AbortSignal.timeout(5000),
				}).catch(() => {});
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
	fail() {
		if (this.ended) return;
		this.close();
		if (this.path === "connecting") {
			// A Host before 0.7 gives the game only over the direct channel and waits for this word.
			if (this.socket.readyState === WebSocket.OPEN)
				this.socket.send(JSON.stringify({ v: 1, type: "signal", failed: true }));
		} else if (this.path === "relay" || (this.path === "moving" && !this.asked)) {
			// The game goes on through the server.
			this.path = "relay";
			flush();
		} else this.lost();
	}
	close() {
		this.ended = true;
		clearTimeout(this.silence);
		this.pc?.close();
	}
}

// ---- the room connection ----
// A phone was unlocked or changed its network: the old line is often dead, and the page asks at once instead of
// waiting for its timer.
let check: (() => void) | undefined;
let retry: ReturnType<typeof setTimeout> | undefined;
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
	if (stopped) return;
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
	if (!/^[A-F0-9]{8}$/.test(room)) {
		stopped = true;
		return status({
			state: "failed",
			text: "В ссылке нет кода лобби. Откройте ссылку от ведущего.",
		});
	}
	// After a refusal the advice stays on the screen during the next attempts.
	if (!refusals && !gone) status({ state: "connecting" });
	const target = new URL("/room", relay);
	if (target.hostname.endsWith(".workers.dev"))
		target.searchParams.set("room", room);
	const thin = frozen && Thin !== undefined;
	const socket = (thin && Thin ? new Thin(target) : new WebSocket(target)) as Line;
	ws = socket;
	let healthy = false;
	if (thin && !cured)
		socket.onhealthy = () => {
			cured = healthy = true;
			remember(false);
		};
	let finished = false;
	let releaseOffered = false;
	const move: { to: "direct" | "turn"; after: string; held: string[] } = { to: "direct", after: "", held: [] };
	// When the server was asked and has not answered yet. A hidden tab wakes up once a minute, so time since the last
	// frame says nothing about the line.
	let unanswered = 0;
	let beats = 0;
	let frames = 0;
	let bytes = 0;
	let ticked = performance.now();
	// How many half-seconds the page has lived through since the question. One that stood still itself, on a busy phone
	// or in a hidden tab, has not heard the answer either and blames nobody.
	let lived = 0;
	let living: ReturnType<typeof setInterval> | undefined;
	/** The server answers this word by itself: a page that only watches costs it nothing. */
	const ask = () => {
		if (socket.readyState !== WebSocket.OPEN) return;
		if (!unanswered) {
			unanswered = performance.now();
			living = setInterval(() => lived++, 500);
		}
		socket.send("showbase:keepalive");
	};
	const answered = () => {
		unanswered = lived = 0;
		clearInterval(living);
	};
	const channel =
		isLocal || typeof RTCPeerConnection !== "function"
			? undefined
			: new DirectChannel(
					socket,
					(text) => frame(text, true),
					() => {
						suspect = performance.now() - (channel?.since ?? 0) < 60000;
						if (!suspect) shaky = 0;
						disconnect();
					},
				);
	rtc = channel;
	// Without a network the browser keeps a closing socket for minutes: the page does not wait for its word.
	const disconnect = () => {
		end();
		socket.close();
	};
	hangUp = disconnect;
	/** The game goes through the server now, or is about to. */
	const served = () => !isLocal && (!channel || channel.path === "relay" || channel.path === "moving");
	/** The line went silent by itself: the server does not answer either. One that has carried a lot was an ordinary one. */
	const silent = () => {
		if (!thin && served() && lived >= 7 && frames > 0 && frames <= 60 && bytes <= 65536) remember(true);
		disconnect();
	};
	// The first attempt is short: it often starts while the network is still away. A slow line gets more time next.
	const began = performance.now();
	const timeout = setTimeout(
		() => {
			if (!online && channel?.path !== "connecting") silent();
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
		if (socket.readyState === WebSocket.CONNECTING) disconnect();
	}, attempt % 6 ? (attempt % 3 ? 6000 : 9000) : 16000);
	check = () => {
		if (finished) return;
		if (!online) {
			if (channel?.path === "connecting") return;
			// An attempt that has just begun may belong to the new network already.
			if (performance.now() - began < 1500) return void setTimeout(() => check?.(), 1500);
			attempt = 0;
			return disconnect();
		}
		if (!probe) {
			probe = { id: crypto.randomUUID(), at: performance.now() };
			post(JSON.stringify({ v: 1, type: "ping", id: probe.id }));
		}
		const { id } = probe;
		setTimeout(() => {
			if (probe?.id === id) disconnect();
		}, 4000);
	};
	const pinger = setInterval(() => {
		// After a sleep the old line is dead whatever the network is.
		const dead = performance.now() - ticked > 9000 ? disconnect : silent;
		ticked = performance.now();
		if (online && probe && performance.now() - probe.at > 12000) return dead();
		if (healthy && online && !queue.length && !mediaQueue.length && !pending.size && !mediaWaiters.size) return disconnect();
		if (served() && socket.readyState === WebSocket.OPEN) {
			if (unanswered && performance.now() - unanswered > 12000) return dead();
			ask();
			if (beats++ % 6) return;
		}
		if (!online || probe) return;
		probe = { id: crypto.randomUUID(), at: performance.now() };
		post(JSON.stringify({ v: 1, type: "ping", id: probe.id }));
	}, 5000);
	socket.onopen = () => {
		if (!saved.joined)
			saved.invite = sessionStorage.getItem(inviteKey) ?? undefined;
		socket.send(
			JSON.stringify({
				v: 1,
				type: "join",
				room,
				role,
				name: (saved.name || roleNames[role]).slice(0, 40),
				proof: saved.proof,
				resume: saved.joined,
				delta: true,
				...(channel ? { rtc: true } : {}),
				...(socket.line ? { line: socket.line } : {}),
				...(channel && shaky + Number(suspect) >= 2 ? { fallback: true } : {}),
				...(saved.invite ? { invite: saved.invite } : {}),
			}),
		);
	};
	socket.onmessage = (event) => {
		answered();
		frames++;
		bytes += String(event.data).length;
		if (frozen && !thin && (frames > 60 || bytes > 65536)) remember(false);
		if (event.data !== "showbase:alive") frame(String(event.data), false);
	};
	socket.onclose = () => {
		if (!channel?.released) end();
	};
	function frame(text: string, direct: boolean) {
		if (finished) return;
		let wire: Record<string, unknown>;
		try {
			wire = JSON.parse(text) as Record<string, unknown>;
		} catch {
			return;
		}
		if (!wire || wire.v !== 1) return;
		if (
			channel &&
			!direct &&
			wire.type === "rtc-offer" &&
			typeof wire.sdp === "string"
		) {
			// Whoever already plays through the server goes on playing while the direct channel is looked for.
			if (!online) channel.path = "connecting";
			void channel.answer(wire.sdp, wire.stun, wire.rendezvous, wire.turn);
			return;
		}
		if (
			channel &&
			direct &&
			wire.type === "path" &&
			(wire.path === "direct" || wire.path === "turn")
		) {
			channel.since = performance.now();
			if (online) {
				// Our own frames wait. Once the Host answers this ping, it has read everything sent through the server.
				channel.path = "moving";
				move.to = wire.path;
				move.after = crypto.randomUUID();
				socket.send(JSON.stringify({ v: 1, type: "ping", id: move.after }));
				ask();
				// The game stands still until the server has said its last word. A frozen line never says it.
				setTimeout(() => {
					if (!finished && channel.path === "moving") silent();
				}, 8000);
				return;
			}
			channel.path = wire.path;
			releaseOffered = wire.path === "direct" && wire.releaseSignaling === true;
			flush();
			return;
		}
		if (channel?.path === "moving") {
			if (!direct && wire.type === "pong" && wire.id === move.after) {
				channel.asked = channel.send(JSON.stringify({ v: 1, type: "release-signaling" }));
				return;
			}
			if (!direct && wire.type === "moved") {
				// Nothing more comes through the server: read what the direct channel has brought meanwhile.
				channel.path = move.to;
				if (move.to === "direct") {
					channel.released = true;
					socket.close(1000);
				}
				for (const held of move.held.splice(0)) frame(held, true);
				flush();
				return;
			}
			if (direct) {
				move.held.push(text);
				return;
			}
		}
		if (
			channel &&
			direct &&
			wire.type === "signaling-released"
		) {
			// After a move this answer may come later than the last word of the server; only an older Host waits for it.
			if (releaseOffered && online) {
				channel.released = true;
				socket.close(1000);
			}
			return;
		}
		const first = !online;
		receive(text);
		if (first && online && direct && releaseOffered)
			channel?.send(JSON.stringify({ v: 1, type: "release-signaling" }));
	}
	function end() {
		if (finished) return;
		finished = true;
		channel?.close();
		clearTimeout(timeout);
		clearTimeout(longest);
		clearTimeout(asking);
		clearInterval(living);
		clearTimeout(dialing);
		clearInterval(pinger);
		if (ws !== socket) return;
		if (!online) suspect = false;
		// Where no direct channel is possible either, the server is still better than nothing.
		online = false;
		probe = undefined;
		queue.length = 0;
		mediaQueue.length = 0;
		for (const sent of [...pending.values()])
			if (stopped) sent.done({ ok: false, code: "OFFLINE" });
			else sent.unsure = true;
		if (stopped) pending.clear();
		for (const waiter of mediaWaiters.values()) waiter.reject(Error("offline"));
		mediaWaiters.clear();
		if (stopped) return;
		if (saved.joined || cause) {
			gone = true;
			status({
				state: "offline",
				text: cause || "Связь с ведущим прервалась. Подключаемся снова…",
			});
		} else if (performance.now() - opened > 15000) {
			// The server does not say why it did not open the line: the browser keeps that from the page.
			gone = true;
			status({ state: "offline", text: "Пока не получается войти. Возможно, лобби уже закрыто или сеть не пускает к серверу Showbase. Пробуем ещё…" });
		}
		cause = "";
		retry = setTimeout(connect, pause());
	}
}

// ---- media: local pages read files from the organizer's computer, others get them in chunks ----
const mediaCache = new Map<string, Promise<string>>();
function chunk(id: string, offset: number) {
	return new Promise<NonNullable<AppFrame["media"]>>((resolve, reject) => {
		const k = `${id}:${offset}`;
		const timer = setTimeout(() => {
			mediaWaiters.delete(k);
			reject(Error("timeout"));
		}, 60000);
		mediaWaiters.set(k, {
			resolve: (m) => {
				clearTimeout(timer);
				mediaWaiters.delete(k);
				resolve(m);
			},
			reject: (e) => {
				clearTimeout(timer);
				mediaWaiters.delete(k);
				reject(e);
			},
		});
		command({ op: "media", id, offset }, true);
	});
}
// A dropped connection pauses a download; it goes on from the same place once the page is back.
function backOnline(within: number) {
	return new Promise<boolean>((resolve) => {
		const until = Date.now() + within;
		const check = () => {
			if (online) return resolve(true);
			if (stopped || Date.now() > until) return resolve(false);
			setTimeout(check, 250);
		};
		check();
	});
}
// At most two file parts in flight across all downloads: one answer is about 87 KB on the wire, and the Host
// closes a channel whose send buffer passes 256 KB on a slow uplink.
let partsInFlight = 0;
let downloads = 0;
let partWaiters: { turn: number; go: () => void }[] = [];
async function part(id: string, offset: number, turn: number) {
	while (partsInFlight >= 2) await new Promise<void>((go) => partWaiters.push({ turn, go }));
	partsInFlight++;
	try {
		return await chunk(id, offset);
	} finally {
		partsInFlight--;
		// The picture of the question on the table goes before the rest of an earlier one.
		const newest = partWaiters.reduce((most, w) => Math.max(most, w.turn), 0);
		const next = partWaiters.find((w) => w.turn === newest);
		partWaiters = partWaiters.filter((w) => w !== next);
		next?.go();
	}
}
async function piece(id: string, offset: number, turn: number) {
	for (let retries = 0; ; ) {
		let m: NonNullable<AppFrame["media"]>;
		try {
			if (!online && !(await backOnline(60000))) throw Error("offline");
			m = await part(id, offset, turn);
		} catch (error) {
			if (++retries > 5 || stopped) throw error;
			if (!(await backOnline(60000))) throw error;
			continue;
		}
		if (m.error || typeof m.data !== "string" || typeof m.total !== "number")
			throw Error(m.error ?? "media");
		const bytes = Uint8Array.from(atob(m.data), (c) => c.charCodeAt(0));
		if (!bytes.length && m.total > offset) throw Error("media");
		return { bytes, total: m.total, type: m.mime };
	}
}
async function download(id: string, mime: string) {
	// The first part tells the size of the file and of a part. The rest goes two parts at once: with one at a time an
	// organizer on the other side of the world makes every part wait for the whole way there and back.
	const turn = ++downloads;
	const first = await piece(id, 0, turn);
	const size = first.bytes.length;
	const rest: Promise<Uint8Array>[] = [];
	for (let offset = size; offset < first.total; offset += size)
		rest.push(
			piece(id, offset, turn).then(({ bytes }) => {
				if (bytes.length !== Math.min(size, first.total - offset)) throw Error("media");
				return bytes;
			}),
		);
	const pieces = [first.bytes, ...(await Promise.all(rest))];
	return URL.createObjectURL(new Blob(pieces as BlobPart[], { type: first.type ?? mime }));
}

// ---- the account gate ----
/** Asked at the door, so that nobody signs in for a lobby that is over: the server's refusal, "" for an open lobby, nothing without an answer. */
function askLobby(): Promise<string | undefined> {
	return new Promise((resolve) => {
		const target = new URL("/room", relay);
		if (target.hostname.endsWith(".workers.dev")) target.searchParams.set("room", room);
		const socket = new WebSocket(target);
		const done = (answer?: string) => {
			clearTimeout(timer);
			socket.onclose = null;
			socket.close();
			resolve(answer);
		};
		const timer = setTimeout(done, 6000);
		socket.onopen = () =>
			socket.send(JSON.stringify({ v: 1, type: "join", room, role, name: roleNames[role], proof: hex(), resume: false }));
		socket.onmessage = (event) => {
			let said: { type?: string; code?: string } | null;
			try {
				said = JSON.parse(String(event.data));
			} catch {
				return;
			}
			// The grant is not used: nobody enters.
			if (said?.type === "reject" || said?.type === "grant") done(said.code ?? "");
		};
		socket.onclose = () => done();
	});
}
function gate() {
	const layer = document.createElement("div");
	layer.className = "gate";
	const card = document.createElement("section");
	card.setAttribute("role", "dialog");
	card.setAttribute("aria-modal", "true");
	const mark = document.createElement("img");
	mark.src = `${here.folder}mark.svg`;
	mark.alt = "";
	const title = document.createElement("h2");
	title.textContent = here.title;
	const text = document.createElement("p");
	text.textContent =
		"Играем по Twitch: войдите, и ведущий увидит ваш ник и аватар, а победы попадут в профиль Showbase.";
	const link = document.createElement("a");
	link.className = "twitch";
	link.href = `/api/twitch/start?returnTo=${encodeURIComponent(location.pathname + location.search)}`;
	link.textContent = "Войти через Twitch";
	card.append(mark, title, text, link);
	layer.append(card);
	document.body.append(layer);
	link.focus();
	const usual = [title.textContent, text.textContent];
	const away: Record<string, string[]> = {
		HOST_OFFLINE: ["Ведущий не в сети", "Можно войти заранее: игра откроется сама, когда ведущий вернётся."],
		ROOM_NOT_FOUND: ["Лобби закрыто", `Игра ${room} уже закончилась или в коде ошибка. Попросите у ведущего новую ссылку.`],
	};
	// The organizer may come later: the words change by themselves. A tab that nobody looks at asks nothing.
	void (async () => {
		for (let n = 0; layer.isConnected; n++) {
			if (document.hidden) await new Promise((seen) => document.addEventListener("visibilitychange", seen, { once: true }));
			const answer = await askLobby();
			const words = away[answer ?? ""];
			if (words || answer !== undefined) [title.textContent, text.textContent] = (words ?? usual) as [string, string];
			if (answer !== undefined && !words) return;
			await new Promise((next) => setTimeout(next, n < 40 ? 15000 : 60000));
		}
	})();
}

export interface Session {
	room: string;
	role: Role;
	local: boolean;
	onFrame(listener: (frame: AppFrame) => void): void;
	onStatus(listener: (status: Status) => void): void;
	/** A short word to the player about their profile. */
	onNote(listener: (text: string) => void): void;
	/**
	 * `wait`: how long to wait for the Host's answer (15 s; starting a game waits for the engine's table). A command
	 * caught by a break is sent again within this time, so a press that is of no use later gets a short one.
	 */
	send(op: string, data?: Record<string, unknown>, wait?: number): Promise<Ack>;
	media(id: string, mime: string): Promise<string>;
	now(): number;
}

let started = false;
export function openSession(): Session {
	if (!started) {
		started = true;
		void accountReady.then(async () => {
			if (account?.name && !saved.joined)
				saved.name = account.name.slice(0, 40);
			if (role === "player" && !isLocal && !account && signedOut && /^[A-F0-9]{8}$/.test(room)) {
				status({ state: "signin" });
				if (document.readyState === "loading")
					document.addEventListener("DOMContentLoaded", gate, { once: true });
				else gate();
				return;
			}
			connect();
		});
	}
	return {
		room,
		role,
		local: isLocal,
		onFrame: (listener) => frameListeners.push(listener),
		onStatus: (listener) => {
			statusListeners.push(listener);
			listener(lastStatus);
		},
		onNote: (listener) => noteListeners.push(listener),
		send(op, data = {}, wait = 15000) {
			if (!online) return Promise.resolve({ ok: false, code: "OFFLINE" });
			const cid = crypto.randomUUID();
			return new Promise<Ack>((resolve) => {
				const timer = setTimeout(() => {
					pending.delete(cid);
					resolve({ ok: false, code: "TIMEOUT" });
				}, wait);
				const payload = { ...data, op, cid };
				pending.set(cid, {
					payload,
					unsure: false,
					done: (ack) => {
						clearTimeout(timer);
						resolve(ack);
					},
				});
				command(payload);
			});
		},
		media(id, mime) {
			if (isLocal) return Promise.resolve(`/app/media/${id}`);
			let promise = mediaCache.get(id);
			if (!promise) {
				promise = download(id, mime);
				mediaCache.set(id, promise);
				promise.catch(() => mediaCache.delete(id));
			}
			return promise;
		},
		now: () => Date.now() + clockOffset,
	};
}

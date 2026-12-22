import { writeFileSync, renameSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { createInterface } from "node:readline";
import { WebSocket } from "ws";
import { fieldPilot, loadGame } from "./first-party.js";
import { Room } from "../../packages/host-runtime/index.js";
import type { RoomApp } from "../../packages/sdk/index.js";
import {
	inbound,
	errorCode,
	parse,
	proof,
	reject,
	guestFrame,
	type GuestFrame,
	type Join,
} from "../../packages/protocol/index.js";
import { Pieces } from "../../packages/protocol/backlog.js";
import { data, relayOrigin, origin } from "../config.js";
import { Participants, type Client } from "./participants.js";
import { Uplink } from "./uplink.js";
import { FreezeWatch } from "./freeze.js";
import { Connections, type Guest, type Reason } from "./connections.js";
import { policy, peerLimit } from "./rtc-config.js";
import { Cameras } from "./cameras.js";
import { localScreen } from "./local.js";
import { RoundLog } from "./results.js";

const device = proof.parse(
	readFileSync(join(data, "device.key"), "utf8").trim(),
);
// The OS releases this SQLite lock even after a forced process exit.
const lock = new DatabaseSync(join(data, "host-lock.sqlite"));
lock.exec("BEGIN EXCLUSIVE");
process.on("exit", () => lock.close());
const rtc =
	policy === "protected"
		? undefined
		: await import("./rtc.js").catch(() => {
				console.error(JSON.stringify({ event: "rtc_adapter_unavailable" }));
				return undefined;
			});
const channels = new Map<
	string,
	ReturnType<NonNullable<typeof rtc>["offer"]>
>();
const allowGuestCodes = process.env.SHOWBASE_ALLOW_GUEST_CODES !== "no";
const loaded = await loadGame(process.env.SHOWBASE_GAME_ID);
const room = new Room(
	join(data, "room.sqlite"),
	loaded.module,
	fieldPilot ? 12 : Math.max(256, peerLimit + 16),
	allowGuestCodes,
	process.env.SHOWBASE_EXPERIMENTAL_LOTOMAL === "1" &&
		new URL(origin).hostname === "127.0.0.1" &&
		new URL(relayOrigin).hostname === "127.0.0.1",
);
let listed = allowGuestCodes && process.env.SHOWBASE_PUBLIC_LISTING === "yes";
let syncListing: (() => void) | undefined;
const listing = () => (listed ? { gameId: room.game.manifest.id } : null);
// A room app's pages (the original Lotomal under /lotomal/, «Своя игра» under /quiz/) live on the site
// and on the local screen; other games use the generic room page.
const pages: Record<string, string> = { ...loaded.pages };
const playerPath =
	pages.player ?? (new URL(origin).protocol === "https:" ? "/play.html" : "/");
const player = `${origin}${playerPath}?room=${room.code}`;
// The local screen serves the room page at its root; the public site serves it at playerPath.
const screen = (base: string, role: string) =>
	`${base}${pages[role] ?? (base === origin ? playerPath : "/")}?room=${room.code}&role=${role}`;
const portFile = join(data, "local-port");
const localPort = Number(
	process.env.SHOWBASE_LOCAL_PORT ??
		(existsSync(portFile) ? readFileSync(portFile, "utf8") : 0),
);
if (!Number.isInteger(localPort) || localPort < 0 || localPort > 65535)
	throw Error("Invalid local port");
// Files a room app keeps across the organizer's rooms, e.g. question packs; the supervisor names the folder.
const library = process.env.SHOWBASE_APP_LIBRARY;
if (library !== undefined && !/^[A-Za-z]:[\\/]|^\//.test(library)) throw Error("Invalid app library");
// A rehearsal brings test players; a real lobby never does.
const practice = Number(process.env.SHOWBASE_PRACTICE ?? 0);
if (!Number.isInteger(practice) || practice < 0 || practice > 6) throw Error("Invalid number of test players");
// An operator gets the link in a messenger and opens it when they are ready, not within five minutes.
const operatorInvite = fieldPilot ? 300000 : 60 * 60 * 1000;
const { id: gameId } = loaded.module.manifest;
const rounds = new RoundLog(join(data, "results.jsonl"), { gameId, title: process.env.SHOWBASE_GAME_TITLE ?? gameId });
// Only a game that shows people to each other gets the cameras; their process starts with the first page that asks.
const cameras = loaded.cameras ? new Cameras() : undefined;
const roomApp: RoomApp | undefined = loaded.openApp?.({
	file: join(data, loaded.store ?? "app.sqlite"),
	data: join(data, "app"),
	...(library ? { library } : {}),
	...(practice ? { practice } : {}),
	...(cameras ? { cameras } : {}),
	link: (kind): string =>
		kind === "player"
			? player
			: kind === "admin"
				? `${screen(origin, "admin")}#${room.invite("admin", operatorInvite)}`
				: `${screen(local, "overlay")}#${room.invite("overlay", 300000, "local")}`,
	...(process.env.SHOWBASE_HOST_NAME
		? { host: { name: process.env.SHOWBASE_HOST_NAME, avatar: process.env.SHOWBASE_HOST_AVATAR ?? "" } }
		: {}),
	// A result is in the room's folder first. It leaves the Host only through the signed-in organizer's client.
	round: (event) => {
		// Where the round was played: the service of this computer reports it to that site, also after a restart.
		rounds.add({ ...event, code: room.code, site: origin });
		console.log(JSON.stringify({ event: "round_finished", room: room.code, ...event }));
	},
});
const participants: Participants<unknown, unknown> = new Participants(room, roomApp);
const connections = new Connections();
// Who is behind a connection through the site, from the first attempt until it ends.
const guests = new Map<string, Guest>();
function leave(key: string) {
	const guest = guests.get(key);
	guests.delete(key);
	participants.detach(key);
	// A page that already came back through another channel is not lost.
	if (guest && !participants.connected(guest.id)) connections.lost(guest.id);
}
const local: string = await localScreen(participants, localPort, room.code, roomApp, data, origin);
writeFileSync(`${portFile}.tmp`, new URL(local).port);
renameSync(`${portFile}.tmp`, portFile);
let attempt = 0;
const links: Record<string, string> = {};
function invites(only?: string) {
	for (const role of [
		"player",
		"spectator",
		"owner",
		"admin",
		"overlay",
	] as const) {
		// A game with pages of its own gets links only for the roles it has a page for.
		const hasPage = role === "player" || !Object.keys(pages).length || Boolean(pages[role]);
		if (hasPage && (!only || only === role) && !(fieldPilot && (role === "owner" || role === "overlay"))) {
			const base = role === "player" ? player : screen(origin, role);
			links[role] =
				allowGuestCodes && (role === "player" || role === "spectator")
					? base
					: `${base}#${room.invite(role, role === "admin" ? operatorInvite : undefined)}`;
		}
		if (
			(role === "owner" || role === "overlay") &&
			hasPage &&
			(!only || only === `local_${role}`)
		) {
			links[`local_${role}`] =
				`${screen(local, role)}#${room.invite(role, 300000, "local")}`;
		}
	}
	const path = join(data, "invites.json");
	writeFileSync(`${path}.tmp`, JSON.stringify(links, null, 2), { mode: 0o600 });
	renameSync(`${path}.tmp`, path);
	console.log(
		JSON.stringify({
			event: "invites_ready",
			file: path,
			expiresInSeconds: 300,
		}),
	);
}
// Everybody who came through the site, over every uplink of this process.
const remote = new Set<string>();
// Direct guests whose signaling is already over: the relay has nothing to tell them.
const releasedSignals = new Set<string>();
/**
 * The site went away: guests on a direct channel of their own play on, the rest reconnect through the next uplink.
 * A revoked device loses everybody at once, also those who stayed through an outage.
 */
function closeRemote(everybody: boolean) {
	for (const key of remote) {
		const channel = channels.get(key);
		if (!everybody && channel?.retainsDirectChannel()) {
			releasedSignals.add(key);
			continue;
		}
		channel?.close();
		channels.delete(key);
		remote.delete(key);
		releasedSignals.delete(key);
		leave(key);
	}
}
const freeze = new FreezeWatch();
/**
 * Nobody plays before a direct channel opens, and the server never carries the game: the whole room is like that, or
 * the line of this guest (`quiet`) or of this program to the server freezes. Such a guest comes back through the server.
 */
function onlyDirect(key: string, peer: string, req: Join, client: Client) {
	if (channels.size >= peerLimit) {
		connections.failed({ id: key, name: req.name, role: req.role }, "full");
		client.drop("ROOM_FULL");
		return;
	}
	let guest: Guest;
	try {
		guest = participants.admit(req);
	} catch (e) {
		client.drop(errorCode(e));
		return;
	}
	guests.set(key, guest);
	connections.trying(guest);
	let direct: Client | undefined;
	const failed = (code: string | undefined, reason: Reason) => {
		channels.delete(key);
		remote.delete(key);
		leave(key);
		if (!direct) connections.failed(guest, reason);
		if (releasedSignals.delete(key)) return;
		client.drop(code ?? (direct || policy === "prefer-direct" ? "RTC_RECONNECT" : "DIRECT_UNAVAILABLE"));
	};
	if (!rtc) {
		failed(undefined, "host");
		return;
	}
	try {
		const connection = rtc.offer(peer, client, {
			opened(channel, path) {
				direct = channel;
				participants.attach(key, req, channel);
				if (participants.connected(guest.id)) connections.online(guest, path, () => connection.rtt());
			},
			dispatch(action) {
				if (direct) participants.dispatch(key, action, direct);
			},
			failed,
		});
		channels.set(key, connection);
	} catch {
		failed(undefined, "host");
	}
}
/**
 * Guests whose direct channel broke soon after it opened, while this program was running. A page asks to stay on the
 * server after two short lives of its channel, but it cannot tell a bad way from a restart of this program: a page
 * notices a dead channel seconds later, when the new process already answers.
 */
const broken = new Set<string>();
const shortLife = 60000;
/**
 * The guest already plays through the server. A direct channel is looked for at the same time and takes the game
 * over once it is open; where the networks do not allow one, nothing changes for the guest.
 */
function seekDirect(key: string, peer: string, guest: Guest, client: Client) {
	if (!rtc || channels.size >= peerLimit) return;
	let direct: Client | undefined;
	let way: "direct" | "turn" | "relay" = "relay";
	let moved = 0;
	const move = () => {
		if (moved || !direct) return;
		moved = Date.now();
		// The last frame through the server: the page reads the direct channel from here on, so nothing is lost,
		// doubled or out of order.
		client.deliver({ v: 1, type: "moved" });
		participants.move(key, direct);
		connections.online(guest, way, () => channels.get(key)?.rtt());
	};
	try {
		channels.set(
			key,
			rtc.offer(peer, client, {
				opened(channel, path) {
					direct = channel;
					way = path;
				},
				released: move,
				dispatch(action) {
					move();
					if (direct) participants.dispatch(key, action, direct);
				},
				failed(code, reason) {
					channels.delete(key);
					if (!moved) {
						console.log(JSON.stringify({ event: "no_direct_way", reason }));
						client.deliver({ v: 1, type: "reject", code: "RTC_FALLBACK" });
						return;
					}
					if (Date.now() - moved < shortLife) broken.add(guest.id);
					else broken.delete(guest.id);
					remote.delete(key);
					leave(key);
					if (!releasedSignals.delete(key)) client.drop(code ?? "RTC_RECONNECT");
				},
			}),
		);
	} catch {
		// No adapter for this computer: the server's path stays.
	}
}
/**
 * Behind a provider that freezes lines this program changes the line while it is still alive, and no guest notices.
 * The frozen ones end after about 16 KB, the greetings of a new line take a part of that. Both sides may write at
 * once without knowing of each other, so each has a share of its own.
 */
const shortBytes = 7000;
const serverBytes = 5000;
const shortFrames = 14;
/** When a line that is not needed any more is asked whether the provider still freezes them, and how rarely. */
let nextTest = 0;
let testPause = 600000;
let healthyAt = 0;
function connect() {
	const routed = new URL(relayOrigin).hostname.endsWith(".workers.dev");
	const line = randomUUID();
	/** The line in use, and the one that is about to replace it. */
	let ws: WebSocket;
	let next: WebSocket | undefined;
	/** The one before, until the server says that it has changed over. */
	let old: WebSocket | undefined;
	const shorts = new WeakSet<WebSocket>();
	let used = { frames: 0, read: 0, written: 0 };
	/** Messages of the server read on the line in use, and what a short line was given since it opened. */
	let got = 0;
	let given: string[] = [];
	let renewal: NodeJS.Timeout | undefined;
	let replacedAt = 0;
	let over = false;
	let lastContact = Date.now(),
		registered = false,
		silent = false,
		ticked = Date.now();
	const watch = setInterval(() => {
		// After a sleep of the computer the line is dead whatever the network is.
		const slept = Date.now() - ticked > 10000;
		ticked = Date.now();
		if (Date.now() - lastContact > 15000) {
			silent = !slept;
			ws.terminate();
		} else if (routed && registered && ws.readyState === WebSocket.OPEN) {
			ws.send("showbase:keepalive");
			spend(0, 18);
		}
	}, 5000);
	const worn = () => shorts.has(ws) && (used.frames >= shortFrames || used.read >= serverBytes || used.written >= shortBytes);
	/** Counts what the short line has carried; a worn one is replaced. */
	function spend(read: number, written: number) {
		used.frames++;
		used.read += read;
		used.written += written;
		if (worn()) renew();
	}
	function renew() {
		if (next || old || renewal || over || !registered) return;
		// Every line is a request to the free server, and opening one takes about as long as this pause.
		renewal = setTimeout(() => {
			renewal = undefined;
			if (over || !registered) return;
			const line = dial();
			next = line;
			setTimeout(() => {
				if (next === line) line.terminate();
			}, 8000);
		}, Math.max(0, replacedAt + 250 - Date.now()));
	}
	/**
	 * The next line takes over. Nothing more is read on the old one: the server repeats what has not been read there,
	 * and this program repeats what the server has not (`arrived` is the number it has).
	 */
	function replace(line: WebSocket, arrived: number) {
		const before = ws;
		const rest = given.slice(arrived);
		old = before;
		ws = line;
		next = undefined;
		used = { frames: 0, read: 0, written: 0 };
		lastContact = replacedAt = Date.now();
		ws.send(JSON.stringify({ v: 1, type: "take", got }));
		got = 0;
		given = [];
		for (const frame of rest) put(frame);
		setTimeout(() => {
			if (old === before) line.terminate();
		}, 8000);
	}
	/** The server has changed over. */
	function taken() {
		const before = old;
		old = undefined;
		if (!before) return;
		if (shorts.has(before) && shorts.has(ws) && Date.now() >= nextTest) test(before);
		else {
			before.close(1000);
			setTimeout(() => before.terminate(), 1000);
		}
		if (worn()) renew();
	}
	/**
	 * The organizer may have changed the network: a line that is not needed any more shows whether it still freezes.
	 * Its 40 KB are far more than such a provider lets through, whether it counts bytes or packets.
	 */
	function test(line: WebSocket) {
		nextTest = Date.now() + testPause;
		let asked = 0,
			answers = 0;
		line.on("pong", () => {
			answers++;
		});
		const timer = setInterval(() => {
			if (answers < 300 && asked - answers < 12 && line.readyState === WebSocket.OPEN && !over) {
				line.ping("showbase".repeat(15));
				asked++;
				return;
			}
			clearInterval(timer);
			line.terminate();
			if (answers < 300) return;
			freeze.healthy();
			healthyAt = Date.now();
			console.log(JSON.stringify({ event: "uplink_healthy" }));
			renew();
		}, 1000);
	}
	// A slow line is the uplink's business: these few short frames wait for their turn like everything else.
	function send(frame: unknown) {
		if (ws.readyState === WebSocket.OPEN) put(JSON.stringify(frame));
	}
	function put(frame: string) {
		ws.send(frame);
		if (!shorts.has(ws)) return freeze.sent(frame.length);
		given.push(frame);
		spend(0, Buffer.byteLength(frame));
	}
	const uplink = new Uplink({
		write(frame) {
			if (ws.readyState === WebSocket.OPEN) put(frame);
		},
		room: () => (shorts.has(ws) ? Math.max(0, shortBytes - used.written) : Number.POSITIVE_INFINITY),
		change() {
			used.written = shortBytes;
			renew();
		},
		// A worn line takes nothing more: the frames wait for the next one.
		buffered: () => (worn() ? Number.POSITIVE_INFINITY : ws.bufferedAmount),
		overflow: (peer) => uplink.push(peer, { v: 1, type: "drop", peer, code: "RTC_RECONNECT" }),
	});
	/** Big frames of guests that came in parts. */
	const pieces = new Pieces();
	let advertised = listed;
	function dial() {
		const socket = new WebSocket(
			`${relayOrigin}/host${routed ? "?room=" + room.code : ""}`,
			{
				maxPayload: 65536,
				handshakeTimeout: 5000,
				perMessageDeflate: false,
				followRedirects: false,
			},
		);
		const short = policy === "prefer-direct" && freeze.frozen;
		if (short) shorts.add(socket);
		socket.on("open", () => {
			if (!registered) advertised = listed;
			socket.send(
				JSON.stringify({
					v: 1,
					type: "register",
					device,
					room: room.code,
					transport: policy,
					...(advertised ? { listing: listing() } : {}),
					// Servers before 0.9 do not know this word; an ordinary line does without it.
					...(short || registered ? { line: { id: line, ...(short ? { bytes: serverBytes } : {}) } } : {}),
				}),
			);
		});
		const heard = () => {
			if (socket === ws) lastContact = Date.now();
		};
		socket.on("pong", heard);
		socket.on("ping", () => {
			heard();
			if (socket === ws && shorts.has(ws)) spend(0, 0);
		});
		socket.on("message", (raw) => read(socket, raw.toString()));
		socket.on("error", () => socket.terminate());
		socket.on("close", (_code, reason) => {
			if (socket === ws) return finish(reason.toString());
			if (socket !== next) return;
			next = undefined;
			replacedAt = Date.now() + 500;
			if (worn()) renew();
		});
		return socket;
	}
	function read(socket: WebSocket, frame: string) {
		try {
			if (socket !== ws && socket !== next) return;
			if (socket === ws) {
				if (shorts.has(ws)) spend(Buffer.byteLength(frame), 0);
				else freeze.heard(frame.length, frame === "showbase:alive");
			}
			if (frame === "showbase:alive" && routed && registered) {
				if (socket === ws) lastContact = Date.now();
				return;
			}
			const obj = JSON.parse(frame);
			if (obj?.type === "reject" && socket === next) return socket.terminate();
			if (obj?.type === "reject" && !registered) {
				const code = ["UNAUTHENTICATED", "ROOM_RESERVED", "HOST_BUSY"].includes(
					obj.code,
				)
					? obj.code
					: "REGISTRATION_FAILED";
				if (code === "UNAUTHENTICATED" || code === "ROOM_RESERVED") closeRemote(true);
				// A server of an older version does not know the word about short lines.
				if (code === "REGISTRATION_FAILED") freeze.healthy();
				console.log(JSON.stringify({ event: "registration_rejected", code }));
				ws.close();
				return;
			}
			const msg = parse(inbound, obj);
			lastContact = Date.now();
			if (msg.type === "registered") {
				if (msg.room !== room.code) reject("ROOM_NOT_FOUND");
				uplink.batch = Math.min(msg.batch ?? 0, shorts.has(socket) ? shortBytes : Number.POSITIVE_INFINITY);
				if (socket === next) {
					if (msg.got !== undefined) return replace(socket, msg.got);
					// The server has lost the room and begins a new one: everybody it knew has been sent away.
					closeRemote(false);
					pieces.clear();
					uplink.stop();
					old = ws;
					ws = socket;
					next = undefined;
					used = { frames: 0, read: 0, written: 0 };
					got = 0;
					given = [];
					replacedAt = Date.now();
					send({ v: 1, type: "visibility", listing: listing() });
					return taken();
				}
				registered = true;
				freeze.opened();
				syncListing = () => {
					if (listed !== advertised) {
						send({ v: 1, type: "visibility", listing: listing() });
						advertised = listed;
					}
				};
				syncListing();
				attempt = 0;
				console.log(
					JSON.stringify({ event: "room_online", room: room.code, player }),
				);
				return;
			}
			// A guest who was faster than our own registration comes again by itself: closing here would send everybody away.
			if (!registered || socket !== ws) return;
			if (msg.type === "taken") return taken();
			got++;
			if (msg.type === "more") {
				used.frames = shortFrames;
				renew();
			} else
				for (const one of msg.type === "batch" ? msg.items : [msg]) {
					if (one.type !== "piece") take(one);
					else {
						const whole = pieces.add(one.peer, one);
						if (whole) take(parse(guestFrame, JSON.parse(whole)));
					}
				}
		} catch {
			socket.close(1008, "INVALID_PAYLOAD");
		}
	}
	function take(msg: GuestFrame) {
		const key = `relay/${msg.peer}`;
		const client = {
			deliver: (body: unknown) =>
				uplink.push(msg.peer, { v: 1, type: "deliver", peer: msg.peer, body }),
			drop: (code: string) =>
				uplink.push(msg.peer, { v: 1, type: "drop", peer: msg.peer, code }),
		};
		if (msg.type === "attach") {
			const req = msg.join;
			if (fieldPilot && (req.role === "owner" || req.role === "overlay")) {
				client.drop("FORBIDDEN");
				return;
			}
			remote.add(key);
			if (policy === "direct-only") {
				if (req.rtc && !req.fallback) onlyDirect(key, msg.peer, req, client);
				else client.drop("DIRECT_UNAVAILABLE");
				return;
			}
			// Only pages of 0.8 ask for this.
			if (policy === "prefer-direct" && req.quiet && req.rtc && rtc && channels.size < peerLimit) {
				onlyDirect(key, msg.peer, req, client);
				return;
			}
			participants.attach(key, req, client);
			const guest = participants.actorOf(key);
			if (!guest) return;
			guests.set(key, guest);
			connections.online(guest, "relay");
			if (policy === "prefer-direct" && req.rtc && !(req.fallback && broken.has(guest.id))) seekDirect(key, msg.peer, guest, client);
		} else if (msg.type === "detach") {
			pieces.forget(msg.peer);
			uplink.forget(msg.peer);
			if (channels.get(key)?.retainsDirectChannel()) {
				releasedSignals.add(key);
				return;
			}
			channels.get(key)?.close();
			channels.delete(key);
			remote.delete(key);
			leave(key);
		} else if (msg.type === "signal")
			channels.get(key)?.respond(msg.signal.answer);
		else if (policy !== "direct-only")
			participants.dispatch(
				key,
				msg.type === "ping" ? msg : msg.command,
				client,
			);
	}
	function finish(reason: string) {
		over = true;
		clearTimeout(renewal);
		next?.terminate();
		old?.terminate();
		syncListing = undefined;
		if (registered) {
			const before = freeze.frozen;
			freeze.lost(silent, Date.now(), shorts.has(ws));
			if (freeze.frozen && !before) {
				// The test has been wrong about this network, or the network was away twice: it is repeated more rarely.
				if (Date.now() - healthyAt < 1800000) testPause = Math.min(testPause * 2, 3600000);
				nextTest = healthyAt ? Date.now() + testPause : 0;
				console.log(JSON.stringify({ event: "uplink_frozen" }));
			}
		}
		uplink.stop();
		clearInterval(watch);
		closeRemote(reason === "DEVICE_REVOKED");
		// Everybody waits for this line. A network that is away costs the server nothing; a server that refuses is asked less.
		const delay = Math.min(attempt < 60 ? 2000 : 5000, 250 * 2 ** Math.min(attempt++, 5)) + Math.random() * 200;
		console.log(
			JSON.stringify({ event: "room_offline", retryMs: Math.ceil(delay) }),
		);
		setTimeout(connect, delay);
	}
	ws = dial();
}
createInterface({ input: process.stdin }).on("line", (line) => {
	if (line.trim() === "listing on" || line.trim() === "listing off") {
		listed = allowGuestCodes && line.trim() === "listing on";
		syncListing?.();
		return;
	}
	if (line.trim() === "shutdown") {
		roomApp?.close();
		cameras?.stop();
		room.close();
		process.exit(0);
	}
	const request =
		/^invite(?: (player|spectator|owner|admin|overlay|local_owner|local_overlay))?$/.exec(
			line.trim(),
		);
	if (request) invites(request[1]);
});
process.on("message", (msg) => {
	if (msg === "roster")
		process.send?.({
			type: "roster",
			guests: participants.guests().map((guest) => ({ ...guest, ...connections.line(guest.id) })),
			operators: participants.operators().map((guest) => ({ ...guest, ...connections.line(guest.id) })),
			waiting: connections.waiting(),
			screens: participants.screens(),
			ready: roomApp?.ready?.() ?? null,
			frozen: freeze.frozen,
		});
	if (
		msg &&
		typeof msg === "object" &&
		"kick" in msg &&
		typeof msg.kick === "string"
	) {
		const ok = participants.kick(msg.kick);
		if (ok) connections.forget(msg.kick);
		process.send?.({ type: "kick", ok });
	}
	if (msg === "metrics")
		process.send?.({
			cpu: process.cpuUsage(),
			rss: process.memoryUsage().rss,
			rtc: [...channels.values()].reduce(
				(sum, c) => {
					const s = c.stats();
					return {
						ready: sum.ready + Number(s.ready),
						tx: sum.tx + s.tx,
						rx: sum.rx + s.rx,
					};
				},
				{ ready: 0, tx: 0, rx: 0 },
			),
		});
});
invites();
connect();

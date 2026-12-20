import { createServer } from "node:http";

import { randomUUID, randomBytes } from "node:crypto";
import { WebSocket, WebSocketServer } from "ws";
import {
	browserAction,
	signal,
	pagePiece,
	outbound,
	delivery,
	batch,
	hello,
	visibility,
	grant,
	join,
	nextLine,
	take,
	parse,
	reject,
	errorCode,
	type Join,
} from "../../packages/protocol/index.js";
import { registry, origin, relayOrigin, port } from "../config.js";
import { Devices } from "./devices.js";
import { createInterface } from "node:readline";
import { Backlog, Pieces, tooBig, type ShortLine } from "../../packages/protocol/backlog.js";
import { configuredRendezvous } from "./rendezvous.js";
import { site } from "../web/serve.js";
import { configuredDirectory, type DirectoryPublisher } from "./directory.js";
const directory = configuredDirectory();
const devices = new Devices(registry);
const hostHeader = new URL(relayOrigin).host;
const rendezvous = configuredRendezvous(origin, hostHeader);
const pages =
	process.env.SHOWBASE_RELAY_ONLY === "1"
		? (
				_req: import("node:http").IncomingMessage,
				res: import("node:http").ServerResponse,
			) => res.writeHead(404).end()
		: site(hostHeader, relayOrigin);
const server = createServer(
	{ requestTimeout: 10000, headersTimeout: 5000 },
	(req, res) => {
		if (rendezvous && req.url === "/api/rendezvous/answer") {
			void rendezvous.handle(req, res);
			return;
		}
		pages(req, res);
	},
);
// Node counts stream bytes here, including HTTP/WS headers and control frames.
const connections = new Set<import("node:net").Socket>();
let closedIn = 0,
	closedOut = 0;
server.on("connection", (sock) => {
	connections.add(sock);
	sock.once("close", () => {
		closedIn += sock.bytesRead;
		closedOut += sock.bytesWritten;
		connections.delete(sock);
	});
});
// A Host may put the frames of many guests into one message (deploy/cloudflare/worker.mjs does the same).
const batchBytes = 131072;
const wss = new WebSocketServer({
	noServer: true,
	maxPayload: batchBytes,
	perMessageDeflate: false,
});
let upgrades = 0;
const reset = setInterval(() => {
	upgrades = 0;
}, 10000);
server.on("upgrade", (req, socket, head) => {
	const path = req.url;
	if (
		req.headers.host !== hostHeader ||
		!(
			(path === "/host" && !req.headers.origin) ||
			(path === "/room" && req.headers.origin === origin)
		)
	) {
		socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
		return;
	}
	if (++upgrades > 300 || wss.clients.size >= 1100) {
		socket.end(
			"HTTP/1.1 429 Too Many Requests\r\nRetry-After: 10\r\nConnection: close\r\n\r\n",
		);
		return;
	}
	wss.handleUpgrade(req, socket, head, (ws) => connect(ws, path === "/host"));
});
const traffic = { inBytes: 0, outBytes: 0, inFrames: 0, outFrames: 0 };
function metrics() {
	let tcpIn = closedIn,
		tcpOut = closedOut;
	for (const sock of connections) {
		tcpIn += sock.bytesRead;
		tcpOut += sock.bytesWritten;
	}
	return {
		event: "relay_metrics",
		tcpIn,
		tcpOut,
		...traffic,
		rooms: rooms.size,
		sockets: wss.clients.size,
		cpu: process.cpuUsage(),
		rss: process.memoryUsage().rss,
	};
}
process.on("message", (msg) => {
	if (msg === "metrics") process.send?.(metrics());
});
createInterface({ input: process.stdin }).on("line", (cmd) => {
	if (cmd.trim() === "metrics") console.log(JSON.stringify(metrics()));
});
function send(ws: WebSocket, value: unknown) {
	write(ws, JSON.stringify(value));
}
/** Everything the server says goes through here: whoever does not read what they are sent may not fill its memory. */
function write(ws: WebSocket, frame: string) {
	if (ws.readyState !== WebSocket.OPEN) return;
	if (ws.bufferedAmount > 262144) {
		ws.terminate();
		return;
	}
	traffic.outBytes += Buffer.byteLength(frame);
	traffic.outFrames++;
	ws.send(frame);
}
type Route = {
	socket: WebSocket;
	room: string;
	device: string;
	directoryLease?: ReturnType<DirectoryPublisher["open"]> | undefined;
	requestedGame?: string | undefined;
	publishTimer?: NodeJS.Timeout | undefined;
	transport?: "protected" | "direct-only" | "prefer-direct" | undefined;
	peers: Map<string, WebSocket>;
	/** A Host behind a freezing provider changes its line under the same id. */
	line?: string | undefined;
	short: ShortLine;
	backlog: Backlog;
	/** Messages of the Host read on the line in use, and how many of the next ones were read on the old one already. */
	heard: number;
	skip: number;
	/** Big frames that are coming in parts through short lines. */
	parts: Pieces;
};
/** A page behind such a provider: known by the secret id of its line. */
interface Thin {
	route: Route;
	peer: string;
	socket: WebSocket;
	short: ShortLine;
	backlog: Backlog;
	/** Messages of the page read on the line in use: it says the others again on the next one. */
	heard: number;
	/** A new line is not a way around the limit. */
	rate: Rate;
	parts: Pieces;
}
interface Rate {
	frames: number;
	since: number;
}
const thin = new Map<string, Thin>();
const thinPeers = new Map<string, Thin>();
function say(target: WebSocket, peer: string, body: unknown) {
	const page = thinPeers.get(peer);
	if (!page) return send(target, body);
	if (page.backlog.full) return restart(target);
	for (const text of page.backlog.pass(page.short, body as { type?: unknown })) write(target, text);
}
/** Something of this guest is lost: the page comes in anew at once and gets a fresh state. The others play on. */
function restart(target: WebSocket) {
	target.close(4003, "RTC_RECONNECT");
}
/** Everything a guest says goes to the Host through here. */
function toHost(route: Route, frame: { v: 1; type: string; peer: string; [key: string]: unknown }) {
	if (frame.type !== "detach" && (route.backlog.full || route.backlog.crowded(frame.peer))) reject("RATE_LIMITED");
	if (tooBig(frame)) reject("INVALID_PAYLOAD");
	for (const text of route.backlog.pass(route.short, frame)) write(route.socket, text);
}
const rooms = new Map<string, Route>();
function setListing(route: Route, gameId?: string) {
	if (!directory || route.requestedGame === gameId) return;
	clearTimeout(route.publishTimer);
	route.directoryLease?.end();
	route.directoryLease = undefined;
	route.requestedGame = gameId;
	if (gameId)
		route.publishTimer = setTimeout(() => {
			if (rooms.get(route.room) === route && route.requestedGame === gameId)
				route.directoryLease = directory.open(route.device, route.room, gameId);
		}, 1000);
}
function retire(route: Route, revoked = false) {
	if (rooms.get(route.room) !== route) return;
	clearTimeout(route.publishTimer);
	route.directoryLease?.end(revoked);
	rooms.delete(route.room);
	for (const client of route.peers.values()) client.close(4010, "HOST_OFFLINE");
	route.peers.clear();
}
const reportTimer = setInterval(
	() => console.log(JSON.stringify(metrics())),
	60000,
);
let registryVersion = devices.version();
const revocations = setInterval(() => {
	const version = devices.version();
	if (version === registryVersion) return;
	registryVersion = version;
	for (const route of rooms.values())
		if (!devices.active(route.device)) {
			retire(route, true);
			route.socket.close(4003, "DEVICE_REVOKED");
		}
}, 250);

/** One frame of the Host to one guest. */
function hand(route: Route, frame: ReturnType<typeof outbound.parse>) {
	const target = route.peers.get(frame.peer);
	if (!target) return route.parts.forget(frame.peer);
	if (frame.type === "piece") {
		const whole = route.parts.add(frame.peer, frame);
		if (whole === undefined) restart(target);
		else if (whole) hand(route, parse(delivery, JSON.parse(whole)));
		return;
	}
	if (frame.type === "drop") {
		send(target, { v: 1, type: "reject", code: frame.code });
		target.close(4003, frame.code);
		return;
	}
	if (frame.body.type !== "rtc-offer" || !rendezvous) {
		say(target, frame.peer, frame.body);
		return;
	}
	const live = () =>
		rooms.get(route.room) === route &&
		route.socket.readyState === WebSocket.OPEN &&
		target.readyState === WebSocket.OPEN &&
		route.peers.get(frame.peer) === target &&
		devices.active(route.device);
	void rendezvous
		.issue(live, (answer) =>
			toHost(route, {
				v: 1,
				type: "signal",
				peer: frame.peer,
				signal: { v: 1, type: "signal", answer },
			}),
		)
		.then((ticket) => {
			if (live())
				say(target, frame.peer, ticket ? { ...frame.body, rendezvous: ticket } : frame.body);
		});
}

const alive = new WeakSet<WebSocket>();
const lease = setInterval(() => {
	for (const ws of wss.clients) {
		if (!alive.delete(ws)) {
			ws.terminate();
			continue;
		}
		ws.ping();
	}
}, 5000);
function connect(ws: WebSocket, isHost: boolean) {
	alive.add(ws);
	ws.on("pong", () => alive.add(ws));
	let peer: string = randomUUID();
	let line: string | undefined;
	let ready = false;
	let host: Route | undefined;
	let pending:
		| { token: string; req: Join; expires: number }
		| undefined;
	/** The next line of a Host that is here already: the old one carries the room until the Host has answered on this one. */
	let follows: { route: Route; short: ShortLine; base: number } | undefined;
	let rate: Rate = { frames: 0, since: Date.now() };
	let said = 0;
	const timeout = setTimeout(() => ws.close(1008, "AUTH_TIMEOUT"), 15000);
	ws.on("error", () => ws.terminate());
	ws.on("message", (raw, binary) => {
		if (ws.readyState !== WebSocket.OPEN) return;
		const size = Array.isArray(raw)
			? raw.reduce((sum, chunk) => sum + chunk.byteLength, 0)
			: raw.byteLength;
		if (size > 16384 && !(isHost && host?.transport === "prefer-direct")) {
			ws.close(1009);
			return;
		}
		let id: string | undefined;
		try {
			traffic.inBytes += size;
			traffic.inFrames++;
			if (binary) reject("INVALID_PAYLOAD");
			// The public server answers this word by itself, whatever else the line is busy with.
			if (size === 18 && raw.toString() === "showbase:keepalive") return write(ws, "showbase:alive");
			const page = line ? thin.get(line) : undefined;
			// The page says everything again that came here after the change.
			if (line && page?.socket !== ws) return;
			if (Date.now() - rate.since >= 1000) {
				rate.since = Date.now();
				rate.frames = 0;
			}
			// A page on short lines sends ten a second; a network that was away for a moment brings them all at once.
			if (++rate.frames > (isHost ? 8192 : page ? 40 : 20)) reject("RATE_LIMITED");
			said++;
			if (page) page.heard = said;
			let value: unknown;
			try {
				value = JSON.parse(raw.toString());
			} catch {
				reject("INVALID_PAYLOAD");
			}
			if (isHost) {
				if (!ready) {
					const req = parse(hello, value);
					const id = devices.authorize(req.device, req.room);
					const same = rooms.get(req.room);
					const takes = same?.line !== undefined && same.line === req.line?.id && same.device === id;
					if (same && !takes) reject("HOST_BUSY");
					const short = { bytes: req.line?.bytes, sent: 0, frames: 0 };
					if (same) follows = { route: same, short, base: same.heard };
					else {
						host = {
							socket: ws,
							room: req.room,
							device: id,
							transport: req.transport,
							peers: new Map(),
							line: req.line?.id,
							short,
							backlog: new Backlog(),
							heard: 0,
							skip: 0,
							parts: new Pieces(256),
						};
						rooms.set(req.room, host);
						setListing(host, req.listing?.gameId);
					}
					ready = true;
					clearTimeout(timeout);
					send(ws, {
						v: 1,
						type: "registered",
						room: req.room,
						...(req.transport === "prefer-direct" ? { batch: batchBytes } : {}),
						...(follows ? { got: follows.base } : {}),
					});
					return;
				}
				if (follows) {
					const { route, short, base } = follows;
					const { got } = parse(take, value);
					if (rooms.get(route.room) !== route) reject("HOST_OFFLINE");
					// What has not arrived on the old line goes again on this one, in both directions.
					route.backlog.again(route.short, got);
					route.socket = ws;
					route.short = short;
					// What the old line was to skip and has not seen yet comes here as well.
					route.skip += route.heard - base;
					route.heard = 0;
					host = route;
					follows = undefined;
					write(ws, '{"v":1,"type":"taken"}');
					for (const text of route.backlog.flush(short)) write(ws, text);
					return;
				}
				if (host && host.socket !== ws) return;
				if (host) host.heard++;
				if (host?.skip) {
					host.skip--;
					return;
				}
				if (
					value &&
					typeof value === "object" &&
					"type" in value &&
					value.type === "visibility"
				) {
					if (!host || rooms.get(host.room) !== host) reject("HOST_OFFLINE");
					setListing(host, parse(visibility, value).listing?.gameId);
					return;
				}
				if (!host || rooms.get(host.room) !== host) reject("HOST_OFFLINE");
				const route = host;
				const frames =
					(value as { type?: unknown } | null)?.type === "batch"
						? parse(batch, value).items
						: [parse(outbound, value)];
				for (const frame of frames) hand(route, frame);
				return;
			}
			if (!ready && !pending && (value as { type?: unknown } | null)?.type === "line") {
				const req = parse(nextLine, value);
				const page = thin.get(req.id);
				said = 0;
				if (!page || rooms.get(page.route.room) !== page.route || page.route.peers.get(page.peer) !== page.socket) reject("HOST_OFFLINE");
				// The old line says its last word and is closed by the page once it has come.
				write(page.socket, '{"v":1,"type":"end"}');
				page.socket = ws;
				page.short = { bytes: req.bytes, sent: 0, frames: 0 };
				host = page.route;
				peer = page.peer;
				line = req.id;
				host.peers.set(peer, ws);
				ready = true;
				clearTimeout(timeout);
				rate = page.rate;
				write(ws, JSON.stringify({ v: 1, type: "line", got: page.heard }));
				page.heard = 0;
				for (const text of page.backlog.flush(page.short)) write(ws, text);
				return;
			}
			if (!ready && !pending) {
				const req = parse(join, value);
				host = rooms.get(req.room);
				if (!host)
					reject(
						devices.knownRoom(req.room) ? "HOST_OFFLINE" : "ROOM_NOT_FOUND",
					);
				pending = {
					req,
					token: randomBytes(32).toString("hex"),
					expires: Date.now() + 10000,
				};
				send(ws, { v: 1, type: "grant", token: pending.token });
				return;
			}
			if (!ready && pending) {
				const req = parse(grant, value);
				if (req.token !== pending.token || Date.now() >= pending.expires)
					reject("UNAUTHENTICATED");
				if (
					!host ||
					rooms.get(host.room) !== host ||
					host.room !== pending.req.room
				)
					reject("HOST_OFFLINE");
				if (
					host.peers.size >=
					(host.transport && host.transport !== "protected" ? 1000 : 128)
				)
					reject("ROOM_FULL");
				host.peers.set(peer, ws);
				const { line: wanted, ...request } = pending.req;
				if (wanted) {
					line = wanted.id;
					const page = { route: host, peer, socket: ws, short: { bytes: wanted.bytes, sent: 0, frames: 0 }, backlog: new Backlog(262144, true), heard: said, rate, parts: new Pieces() };
					thin.set(line, page);
					thinPeers.set(peer, page);
				}
				if (!host.transport) {
					// Hosts from the original v1 release validate join keys strictly.
					delete request.rtc;
					delete request.delta;
					delete request.fallback;
				}
				if (host.transport !== "prefer-direct") delete request.quiet;
				// From now on the page may change its line.
				if (wanted) send(ws, { v: 1, type: "line", got: said });
				toHost(host, { v: 1, type: "attach", peer, join: request });
				ready = true;
				pending = undefined;
				clearTimeout(timeout);
				return;
			}
			if (page && (value as { type?: unknown } | null)?.type === "piece") {
				const whole = page.parts.add(peer, parse(pagePiece, value));
				if (whole === undefined) return restart(ws);
				if (!whole) return;
				if (Buffer.byteLength(whole) > 16384) reject("INVALID_PAYLOAD");
				value = JSON.parse(whole);
			}
			if (
				value &&
				typeof value === "object" &&
				"type" in value &&
				value.type === "signal"
			) {
				if (
					!host?.transport ||
					host.transport === "protected" ||
					rooms.get(host.room) !== host
				)
					reject("FORBIDDEN");
				toHost(host, {
					v: 1,
					type: "signal",
					peer,
					signal: parse(signal, value),
				});
				return;
			}
			if (host?.transport === "direct-only") reject("FORBIDDEN");
			const req = parse(browserAction, value);
			id = req.id;
			if (!host || rooms.get(host.room) !== host) reject("HOST_OFFLINE");
			if (req.type === "ping") {
				toHost(host, { v: 1, type: "ping", peer, id: req.id });
				return;
			}
			if (req.room !== host.room) reject("ROOM_NOT_FOUND");
			toHost(host, { v: 1, type: "dispatch", peer, command: req });
		} catch (e) {
			const code = errorCode(e);
			send(ws, { v: 1, type: "reject", id, code });
			if (!ready || isHost || code === "RATE_LIMITED" || !id)
				ws.close(1008, code);
		}
	});
	ws.on("close", () => {
		clearTimeout(timeout);
		if (host?.socket === ws) retire(host);
		else if (host && (!line || thin.get(line)?.socket === ws)) {
			if (line) {
				thin.delete(line);
				thinPeers.delete(peer);
			}
			if (host.peers.delete(peer) && rooms.get(host.room) === host) toHost(host, { v: 1, type: "detach", peer });
		}
	});
}
server.maxConnections = 1152;
server.on("close", () => {
	clearInterval(reset);
	clearInterval(lease);
	clearInterval(revocations);
	clearInterval(reportTimer);
	devices.close();
});
server.listen(port, "127.0.0.1", () =>
	console.log(JSON.stringify({ event: "relay_ready", origin })),
);

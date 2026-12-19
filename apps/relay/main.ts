import { createServer } from "node:http";

import { randomUUID, randomBytes } from "node:crypto";
import { WebSocket, WebSocketServer } from "ws";
import {
	browserAction,
	signal,
	delivery,
	batch,
	hello,
	visibility,
	grant,
	join,
	parse,
	reject,
	errorCode,
	type Join,
} from "../../packages/protocol/index.js";
import { registry, origin, relayOrigin, port } from "../config.js";
import { Devices } from "./devices.js";
import { createInterface } from "node:readline";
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
	if (++upgrades > 300 || wss.clients.size >= 1024) {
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
	if (ws.readyState !== WebSocket.OPEN) return;
	if (ws.bufferedAmount > 262144) {
		ws.terminate();
		return;
	}
	const frame = JSON.stringify(value);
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
};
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
function hand(route: Route, frame: ReturnType<typeof delivery.parse>) {
	const target = route.peers.get(frame.peer);
	if (!target) return;
	if (frame.type === "drop") {
		send(target, { v: 1, type: "reject", code: frame.code });
		target.close(4003, frame.code);
		return;
	}
	if (frame.body.type !== "rtc-offer" || !rendezvous) {
		send(target, frame.body);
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
			send(route.socket, {
				v: 1,
				type: "signal",
				peer: frame.peer,
				signal: { v: 1, type: "signal", answer },
			}),
		)
		.then((ticket) => {
			if (live())
				send(target, ticket ? { ...frame.body, rendezvous: ticket } : frame.body);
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
	const peer = randomUUID();
	let ready = false;
	let host: Route | undefined;
	let pending:
		| { token: string; req: Join; expires: number; hostSocket: WebSocket }
		| undefined;
	let frames = 0;
	let since = Date.now();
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
			if (Date.now() - since >= 1000) {
				since = Date.now();
				frames = 0;
			}
			if (++frames > (isHost ? 8192 : 20)) reject("RATE_LIMITED");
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
					if (rooms.has(req.room)) reject("HOST_BUSY");
					host = {
						socket: ws,
						room: req.room,
						device: id,
						transport: req.transport,
						peers: new Map(),
					};
					rooms.set(req.room, host);
					setListing(host, req.listing?.gameId);
					ready = true;
					clearTimeout(timeout);
					send(ws, {
						v: 1,
						type: "registered",
						room: req.room,
						...(req.transport === "prefer-direct" ? { batch: batchBytes } : {}),
					});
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
						: [parse(delivery, value)];
				for (const frame of frames) hand(route, frame);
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
					hostSocket: host.socket,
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
					host.socket !== pending.hostSocket ||
					host.room !== pending.req.room
				)
					reject("HOST_OFFLINE");
				if (
					host.peers.size >=
					(host.transport && host.transport !== "protected" ? 1000 : 128)
				)
					reject("ROOM_FULL");
				host.peers.set(peer, ws);
				const request = pending.req;
				if (!host.transport) {
					// Hosts from the original v1 release validate join keys strictly.
					delete request.rtc;
					delete request.delta;
					delete request.fallback;
				}
				if (host.transport !== "prefer-direct") delete request.quiet;
				send(host.socket, { v: 1, type: "attach", peer, join: request });
				ready = true;
				pending = undefined;
				clearTimeout(timeout);
				return;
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
				send(host.socket, {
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
				send(host.socket, { v: 1, type: "ping", peer, id: req.id });
				return;
			}
			if (req.room !== host.room) reject("ROOM_NOT_FOUND");
			send(host.socket, { v: 1, type: "dispatch", peer, command: req });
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
		else if (host?.peers.delete(peer) && rooms.get(host.room) === host)
			send(host.socket, { v: 1, type: "detach", peer });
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

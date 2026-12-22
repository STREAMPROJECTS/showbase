import { createServer } from "node:http";
import { once } from "node:events";
import { randomBytes, randomUUID, createHash } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import { join, extname } from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocketServer } from "ws";
import sessions from "./rules/hub.js";
import { originalState } from "./state.mjs";

const roles = new Map(
	Object.entries({
		owner: "index.html",
		player1: "index.html",
		player2: "index.html",
		operator: "admin.html",
		overlay: "overlay.html",
	}),
);
const themes = {
	paper: "Бумажный билет",
	broadcast: "Эфир",
	spruce: "Под ёлкой",
	midnight: "Полночь",
};
const types = {
	".css": "text/css",
	".js": "text/javascript",
	".html": "text/html; charset=utf-8",
	".svg": "image/svg+xml",
	".webp": "image/webp",
	".woff2": "font/woff2",
	".mp3": "audio/mpeg",
};
const token = () => randomBytes(32).toString("base64url");
const root = fileURLToPath(new URL("./", import.meta.url));
const json = (res, status, value) =>
	res
		.writeHead(status, { "Content-Type": "application/json" })
		.end(JSON.stringify(value));
const denied = { type: "error", message: "Нет допуска к этому экрану" };

function publicFiles() {
	const files = new Map();
	const manifest = JSON.parse(readFileSync(join(root, "files.json"), "utf8"));
	for (const [name, digest] of Object.entries(manifest)) {
		const data = readFileSync(join(root, name));
		if (createHash("sha256").update(data).digest("hex") !== digest)
			throw Error("Повреждены файлы локального Lotomal");
		if (name.startsWith("public/") && types[extname(name)])
			files.set(name.slice(7), data);
	}
	return files;
}
async function readJson(req) {
	let size = 0;
	const parts = [];
	for await (const part of req) {
		size += part.length;
		if (size > 16384) throw Error("Размер команды превышен");
		parts.push(part);
	}
	return JSON.parse(Buffer.concat(parts).toString());
}

export function openOriginalLab(directory) {
	const files = publicFiles();
	mkdirSync(directory, { recursive: true });
	const state = originalState(join(directory, "game-v1.sqlite"));
	const screens = new Map();
	const sockets = new WebSocketServer({
		noServer: true,
		maxPayload: 16384,
		perMessageDeflate: false,
		handleProtocols: () => "lotomal",
	});
	let closed = false;
	const lifetime = 120000;
	function retireScreen(role) {
		const started = screens.get(role);
		screens.delete(role);
		if (started) void started.then((screen) => screen.stop()).catch(() => {});
	}
	function dispatch(role, command, peer) {
		const before = state.lobby();
		const result = state.action(role, command, peer);
		if (before && !state.lobby())
			for (const role of screens.keys())
				if (role !== "owner") retireScreen(role);
		if (
			result.type === "left_lobby" &&
			role.startsWith("player") &&
			!state.lobby()?.players.has(state.ids[role])
		) {
			state.releasePlayer(role);
			retireScreen(role);
		}
		return result;
	}
	async function launch(role, variant = "clean") {
		const lobby = state.lobby();
		const appearance = role === "appearance";
		const next = role === "next-player";
		if (appearance) role = "owner";
		if (closed) throw Error("Host остановлен");
		if (next) {
			if (!lobby || lobby.status !== "waiting")
				throw Error("Создайте лобби и пригласите игрока до начала раунда");
			let slot = 1;
			while (
				slot < lobby.max_players &&
				(screens.has("player" + slot) ||
					lobby.players.has(state.ids["player" + slot]))
			)
				slot++;
			if (slot >= lobby.max_players)
				throw Error("Все места заняты или уже приглашены");
			role = "player" + slot;
		}
		const seat = /^player[1-9]\d{0,2}$/.test(role);
		const page =
			roles.get(role) ||
			(seat && (next || lobby?.players.has(state.ids[role]))
				? "index.html"
				: null);
		if (!page) throw Error("Это место недоступно");
		if (seat && lobby && !lobby.players.has(state.ids[role])) {
			if (
				lobby.status !== "waiting" ||
				Number(role.slice(6)) >= lobby.max_players
			)
				throw Error("Место недоступно в этом раунде");
		}
		if ((role === "operator" || role === "overlay") && !lobby)
			throw Error("Сначала создайте лобби в оригинальном Lotomal");
		if (!screens.has(role))
			screens.set(
				role,
				listen(role, page).catch((err) => {
					screens.delete(role);
					throw err;
				}),
			);
		const started = screens.get(role);
		const screen = await started;
		if (screens.get(role) !== started || closed) throw Error("Экран закрыт");
		const grant = token();
		const expires = Date.now() + lifetime;
		screen.grants.set(grant, expires);
		if (screen.grants.size > 8)
			screen.grants.delete(screen.grants.keys().next().value);
		screen.arm(expires);
		const url = new URL(
			"/lotomal/" + (appearance ? "appearance.html" : page),
			screen.origin,
		);
		if (seat) url.searchParams.set("seat", role.slice(6));
		if (next) {
			url.searchParams.set("join", lobby.code);
		}
		if (page !== "index.html") url.searchParams.set("lobbyId", lobby.id);
		if (role === "overlay" && ["relay", "framed"].includes(variant))
			url.searchParams.set("variant", variant);
		url.hash = "launch=" + grant;
		return url.href;
	}
	async function listen(role, page) {
		const screen = {
			grants: new Map(),
			sessions: new Set(),
			peers: new Map(),
			origin: "",
		};
		const server = createServer({
			requestTimeout: 10000,
			headersTimeout: 5000,
		});
		const throttle = new sessions.Session(null, role);
		let id = role === "operator" ? state.ids.owner : state.ids[role];
		server.maxConnections = 24;
		server.listen(0, "127.0.0.1");
		await once(server, "listening");
		const host = "127.0.0.1:" + server.address().port;
		screen.origin = "http://" + host;
		let timer;
		function arm(expires) {
			clearTimeout(timer);
			timer = setTimeout(
				() => {
					for (const [key, until] of screen.grants)
						if (until <= Date.now()) screen.grants.delete(key);
					// The clock of the computer may have been set back a little: the invitation is looked at again.
					if (screen.grants.size) return arm(Math.min(...screen.grants.values()));
					if (
						role !== "owner" &&
						!screen.grants.size &&
						!state.lobby()?.players.has(id) &&
						(!screen.sessions.size || role.startsWith("player"))
					) {
						state.releasePlayer(role);
						retireScreen(role);
					}
				},
				Math.max(1, expires - Date.now() + 1),
			);
			timer.unref();
		}
		async function request(req, res) {
			res.setHeader("Cache-Control", "no-store");
			res.setHeader("X-Content-Type-Options", "nosniff");
			res.setHeader("Referrer-Policy", "no-referrer");
			res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
			res.setHeader(
				"Content-Security-Policy",
				`default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; media-src 'self'; connect-src 'self' ws://${host}; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
			);
			if (
				req.headers.host !== host ||
				(req.headers.origin && req.headers.origin !== screen.origin)
			)
				return json(res, 403, denied);
			const url = new URL(req.url, screen.origin);
			const path = url.pathname;
			if (!path.startsWith("/api/")) {
				const file = path === "/" ? page : path.replace(/^\/lotomal\//, "");
				if (
					req.method !== "GET" ||
					!files.has(file) ||
					(file.endsWith(".html") &&
						file !== page &&
						!(role === "owner" && file === "appearance.html"))
				)
					return res.writeHead(404).end();
				return res
					.writeHead(200, { "Content-Type": types[extname(file)] })
					.end(files.get(file));
			}
			const key = /^Bearer ([\w-]{43})$/.exec(
				req.headers.authorization || "",
			)?.[1];
			if (
				!key ||
				(req.method === "POST" && req.headers.origin !== screen.origin)
			)
				return json(res, 403, denied);
			if (path === "/api/launch" && req.method === "POST") {
				const until = screen.grants.get(key);
				screen.grants.delete(key);
				if (!until || until <= Date.now()) return json(res, 403, denied);
				if (screen.sessions.size >= 16) {
					const oldest = screen.sessions.values().next().value;
					screen.sessions.delete(oldest);
					for (const [ws, sessionKey] of screen.peers)
						if (sessionKey === oldest) ws.terminate();
				}
				if (role.startsWith("player")) id = state.admitPlayer(role);
				const session = token();
				screen.sessions.add(session);
				return json(res, 200, { session });
			}
			if (!screen.sessions.has(key) || !state.hub.takeToken(throttle))
				return json(res, 403, denied);
			const current = state.lobby();
			const user = state.store.getUser(id);
			if (path === "/api/session" && req.method === "GET" && user) {
				return json(res, 200, {
					userId: id,
					...state.store.profileView(user),
					activeLobby: current?.players.has(id) ? current.id : null,
				});
			}
			if (
				path === "/api/appearance" &&
				(req.method === "GET" || (role === "owner" && req.method === "POST"))
			) {
				if (req.method === "POST") {
					const { theme } = await readJson(req);
					if (!Object.hasOwn(themes, theme)) return json(res, 400, denied);
					state.setTheme(theme);
				}
				return json(res, 200, { theme: state.theme, themes });
			}
			if (
				path === "/api/player-invite" &&
				req.method === "POST" &&
				role === "owner"
			) {
				try {
					return json(res, 200, { url: await launch("next-player") });
				} catch (error) {
					return json(res, 409, { message: error.message });
				}
			}
			if (path === "/api/panel" && req.method === "POST" && role === "owner") {
				const { kind, variant } = await readJson(req);
				if (!["admin", "overlay"].includes(kind)) return json(res, 400, denied);
				return json(res, 200, {
					url: await launch(kind === "admin" ? "operator" : "overlay", variant),
				});
			}
			if (path === "/api/loto") {
				const command =
					req.method === "POST"
						? await readJson(req)
						: Object.fromEntries(url.searchParams);
				if (
					req.method !== "POST" &&
					(req.method !== "GET" ||
						!["get_state", "list_lobbies"].includes(command.action))
				)
					return json(res, 405, denied);
				if (!screen.sessions.has(key)) return json(res, 403, denied);
				return json(res, 200, dispatch(role, command, null));
			}
			if (
				req.method === "GET" &&
				current &&
				url.searchParams.get("lobbyId") === current.id
			) {
				if (path === "/api/admin-state" && role === "operator")
					return json(res, 200, state.store.adminState(current));
				if (path === "/api/overlay" && role === "overlay")
					return json(res, 200, state.store.overlayState(current));
			}
			if (
				req.method === "GET" &&
				user &&
				path === "/api/users/" + id + "/stats"
			)
				return json(res, 200, state.store.profileView(user));
			return json(res, 404, denied);
		}
		server.on("request", (req, res) => {
			request(req, res).catch(() => {
				if (!res.headersSent)
					json(res, 400, { type: "error", message: "Команда не сохранена" });
				else res.end();
			});
		});
		server.on("upgrade", (req, socket, head) => {
			const [protocol, key] = (
				req.headers["sec-websocket-protocol"] || ""
			).split(/,\s*/);
			if (
				closed ||
				req.headers.host !== host ||
				req.headers.origin !== screen.origin ||
				req.url !== "/room" ||
				protocol !== "lotomal" ||
				!screen.sessions.has(key) ||
				sockets.clients.size >= 1016
			)
				return socket.destroy();
			sockets.handleUpgrade(req, socket, head, (ws) => {
				screen.peers.set(ws, key);
				const peer = new sessions.Session(ws, randomUUID());
				if (role !== "overlay" && role !== "operator") peer.authUserId = id;
				state.hub.add(peer);
				ws.on("message", (raw, binary) => {
					if (binary || !state.hub.takeToken(peer)) return ws.close(1008);
					try {
						const envelope = JSON.parse(raw.toString());
						if (
							envelope.type !== "api" ||
							typeof envelope.requestId !== "string" ||
							envelope.requestId.length > 100
						)
							return ws.close(1008);
						const result = dispatch(role, envelope.payload, peer);
						state.hub.send(
							peer,
							Array.isArray(result)
								? { type: "list", items: result, requestId: envelope.requestId }
								: { ...result, requestId: envelope.requestId },
						);
					} catch {
						ws.close(1011, "Command failed");
					}
				});
				ws.on("error", () => ws.terminate());
				ws.on("close", () => {
					screen.peers.delete(ws);
					if (!closed) state.store.onSessionClosed(peer);
					state.hub.remove(peer);
				});
			});
		});
		return {
			...screen,
			arm,
			stop() {
				clearTimeout(timer);
				screen.grants.clear();
				screen.sessions.clear();
				for (const ws of screen.peers.keys()) ws.terminate();
				const stopped = once(server, "close");
				server.close();
				server.closeAllConnections();
				return stopped;
			},
		};
	}
	return {
		launch,
		async close() {
			closed = true;
			for (const ws of sockets.clients) ws.terminate();
			sockets.close();
			for (const started of screens.values()) await (await started).stop();
			screens.clear();
			state.close();
		},
	};
}

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createReadStream, createWriteStream, mkdirSync, rmSync } from "node:fs";
import { join as joinPath } from "node:path";
import { pipeline } from "node:stream/promises";
import type { RoomApp } from "../../packages/sdk/index.js";
import { WebSocketServer, WebSocket } from "ws";
import { site } from "../web/serve.js";
import {
	browserAction,
	join,
	parse,
	errorCode,
	reject,
} from "../../packages/protocol/index.js";
import type { Participants } from "./participants.js";

export async function localScreen<S, P>(
	participants: Participants<S, P>,
	port: number,
	room: string,
	app?: RoomApp,
	scratch?: string,
	images?: string,
) {
	// A question pack of a few hundred megabytes still arrives within the request time over this loopback.
	const server = createServer({ requestTimeout: 300000, headersTimeout: 5000 });
	server.maxConnections = 32;
	const wss = new WebSocketServer({
		noServer: true,
		// Only pages of this computer come here. The organizer pastes a whole list of words for a game at once.
		maxPayload: 65536,
		perMessageDeflate: false,
	});
	server.listen(port, "127.0.0.1");
	await once(server, "listening");
	const addr = server.address();
	if (!addr || typeof addr === "string") throw Error("Missing local listener");
	const host = `127.0.0.1:${addr.port}`,
		origin = `http://${host}`;
	const pages = site(host, `ws://${host}`, true, images);
	server.on("request", (req, res) => {
		const path = (req.url ?? "").split("?")[0] ?? "";
		if (app && req.headers.host === host && path === "/app/upload") return void upload(req, res);
		if (app && req.headers.host === host && req.method === "GET" && path.startsWith("/app/media/")) return media(path, res);
		pages(req, res);
	});
	const answer = (res: ServerResponse, status: number, body: Record<string, unknown>) =>
		res
			.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" })
			.end(JSON.stringify(body));
	// A room app's owner page sends a file (a question pack) with a one-time token the app gave it over the
	// room connection. The custom header and the Origin check keep other sites' pages out.
	async function upload(req: IncomingMessage, res: ServerResponse) {
		const token = String(req.headers["x-showbase-upload"] ?? "");
		const bytes = Number(req.headers["content-length"]);
		const allowed = /^[A-Za-z0-9_-]{16,128}$/.test(token) ? app?.uploadAllowed?.(token) : undefined;
		if (req.method !== "POST" || req.headers.origin !== origin || req.headers["content-type"] !== "application/octet-stream")
			return answer(res, 403, { ok: false, message: "Загрузка доступна только с экрана ведущего на этом компьютере." });
		if (!allowed || !scratch) return answer(res, 403, { ok: false, message: "Ссылка для загрузки устарела. Нажмите «Загрузить» ещё раз." });
		if (!Number.isSafeInteger(bytes) || bytes < 1) return answer(res, 411, { ok: false, message: "Не удалось прочитать файл." });
		if (bytes > allowed) return answer(res, 413, { ok: false, message: "Файл слишком большой." });
		const dir = joinPath(scratch, "uploads");
		mkdirSync(dir, { recursive: true });
		const file = joinPath(dir, `${randomUUID()}.part`);
		let received = 0;
		req.setTimeout(10 * 60 * 1000);
		try {
			await pipeline(
				req,
				async function* (source: AsyncIterable<Buffer>) {
					for await (const chunk of source) {
						received += chunk.length;
						if (received > bytes) throw Error("too long");
						yield chunk;
					}
				},
				createWriteStream(file, { flags: "wx" }),
			);
			if (received !== bytes) throw Error("short");
		} catch {
			rmSync(file, { force: true });
			return answer(res, 400, { ok: false, message: "Файл пришёл не целиком. Попробуйте ещё раз." });
		}
		try {
			const result = (await app?.upload?.(token, file, bytes)) ?? { status: 404, body: { ok: false, message: "Загрузка недоступна." } };
			answer(res, result.status, result.body);
		} catch {
			answer(res, 500, { ok: false, message: "Не удалось открыть файл." });
		} finally {
			// The app moves what it keeps; whatever is left was not accepted.
			rmSync(file, { force: true });
		}
	}
	// Pack pictures, sounds and videos for the owner and OBS pages on this computer, by their sha256.
	function media(path: string, res: ServerResponse) {
		const id = path.slice("/app/media/".length);
		const found = /^[a-f0-9]{64}$/.test(id) ? app?.media?.(id) : undefined;
		if (!found) return void res.writeHead(404).end();
		res.writeHead(200, {
			"Content-Type": found.mime,
			"Content-Length": found.bytes,
			"Cache-Control": "private, max-age=86400, immutable",
			"X-Content-Type-Options": "nosniff",
			"Content-Security-Policy": "default-src 'none'; sandbox",
		});
		createReadStream(found.file).on("error", () => res.destroy()).pipe(res);
	}
	server.on("upgrade", (req, sock, head) => {
		if (
			req.url !== "/room" ||
			req.headers.host !== host ||
			req.headers.origin !== origin ||
			wss.clients.size >= 16
		) {
			sock.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
			return;
		}
		wss.handleUpgrade(req, sock, head, (ws) => {
			const peer = `local/${randomUUID()}`;
			const client = {
				deliver: (body: unknown) => {
					if (ws.readyState !== WebSocket.OPEN) return;
					// One answer may carry the organizer's whole list of words: nothing leaves this computer here.
					if (ws.bufferedAmount > 4194304) {
						ws.terminate();
						return;
					}
					ws.send(JSON.stringify(body));
				},
				drop: (code: string) => {
					client.deliver({ v: 1, type: "reject", code });
					ws.close(4003, code);
				},
			};
			const timeout = setTimeout(() => ws.close(1008, "AUTH_TIMEOUT"), 5000);
			let joined = false;
			ws.on("message", (raw, binary) => {
				if (ws.readyState !== WebSocket.OPEN) return;
				try {
					if (binary) reject("INVALID_PAYLOAD");
					const obj: unknown = JSON.parse(raw.toString());
					if (!joined) {
						const req = parse(join, obj);
						if (req.room !== room || !["owner", "overlay"].includes(req.role))
							reject("FORBIDDEN");
						participants.attach(peer, req, client, "local");
						joined = ws.readyState === WebSocket.OPEN;
						if (joined) clearTimeout(timeout);
					} else participants.dispatch(peer, parse(browserAction, obj), client);
				} catch (e) {
					client.drop(errorCode(e));
				}
			});
			ws.on("error", () => ws.terminate());
			ws.on("close", () => {
				participants.detach(peer);
				clearTimeout(timeout);
			});
		});
	});
	return origin;
}

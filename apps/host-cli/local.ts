import { createServer } from "node:http";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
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
) {
	const server = createServer({ requestTimeout: 10000, headersTimeout: 5000 });
	server.maxConnections = 32;
	const wss = new WebSocketServer({
		noServer: true,
		maxPayload: 16384,
		perMessageDeflate: false,
	});
	server.listen(port, "127.0.0.1");
	await once(server, "listening");
	const addr = server.address();
	if (!addr || typeof addr === "string") throw Error("Missing local listener");
	const host = `127.0.0.1:${addr.port}`,
		origin = `http://${host}`;
	server.on("request", site(host, `ws://${host}`, true));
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
					if (ws.bufferedAmount > 262144) {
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

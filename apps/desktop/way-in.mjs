// The player's way in, walked as far as the door: the page of the link, and the site's answer to a join request.
import { randomBytes } from "node:crypto";
import { WebSocket } from "ws";

/** "ok" when the page opens, "down" otherwise. */
export async function siteAnswers(address) {
	try {
		const res = await fetch(address, { redirect: "error", signal: AbortSignal.timeout(5000) });
		await res.body?.cancel();
		return res.ok ? "ok" : "down";
	} catch {
		return "down";
	}
}
/** A join request is answered with a grant only while the site knows the lobby. The grant is never used, so nobody enters. */
export function lobbyAnswers(relay, site, code) {
	return new Promise((done) => {
		const target = new URL("/room", relay);
		if (target.hostname.endsWith(".workers.dev")) target.searchParams.set("room", code);
		const ws = new WebSocket(target, { origin: site, handshakeTimeout: 5000, maxPayload: 16384, followRedirects: false });
		const finish = (result) => {
			clearTimeout(timer);
			ws.terminate();
			done(result);
		};
		const timer = setTimeout(() => finish("missing"), 6000);
		ws.on("open", () => ws.send(JSON.stringify({ v: 1, type: "join", room: code, role: "player", name: "Проверка",
			proof: randomBytes(32).toString("hex"), resume: false })));
		ws.on("message", (raw) => {
			try {
				finish(JSON.parse(raw.toString()).type === "grant" ? "ok" : "missing");
			} catch {
				finish("missing");
			}
		});
		ws.on("close", () => finish("missing"));
		ws.on("error", () => finish("missing"));
	});
}

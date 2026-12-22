import { createHmac } from "node:crypto";
import { isIP } from "node:net";
import type { IncomingMessage, ServerResponse } from "node:http";

/** Every API route the site answers on Vercel: its shared quota group, or the reason it has none. */
export const quotaGroups = new Map([
	// Players of one stream sign in at the same minute, often from one address of a mobile operator.
	["GET /api/twitch/start", "entry"],
	["GET /api/twitch/callback", "entry"],
	["POST /api/twitch/approve", "auth"],
	["POST /api/twitch/link", "auth"],
	["POST /api/twitch/exchange", "exchange"],
	["POST /api/device", "device"],
	["GET /api/devices", "device"],
	["POST /api/devices", "device"],
	["GET /api/session", "read"],
	["GET /api/catalog", "read"],
	["GET /api/lobbies", "read"],
	["POST /api/library", "account"],
	["POST /api/profile", "account"],
	["POST /api/logout", "account"],
	["POST /api/account-delete", "account"],
	// Existing categories only: quota.sql rejects unknown groups.
	["GET /api/social", "read"],
	["POST /api/friends", "account"],
	["POST /api/squads", "account"],
	["GET /api/profile-stats", "read"],
	// Uploading a picture and opening another person's profile: on Vercel only this shared quota limits them.
	["POST /api/avatar", "account"],
	["POST /api/profile-view", "read"],
	// Anyone's public profile on the site, signed in or not.
	["POST /api/profile-public", "read"],
	["POST /api/play-ticket", "ticket"],
	// Sent by the organizer's client like its Host heartbeat.
	["POST /api/results", "presence"],
	["POST /api/host-presence", "presence"],
	["POST /api/discovery", "device"],
	["POST /api/resolve", "join"],
	["GET /api/streams", "streams"],
	["GET /api/streamer", "streams"],
]);

export const unmetered = new Map([
	// A picture by a versioned address: the CDN keeps it for a day, so the function sees one request a day per
	// picture, and an organizer's room of 1000 players must not use up the visitor's «read» budget.
	["GET /api/avatar", "CDN cache and a per-instance limit"],
	["GET /api/twitch/config", "answers a constant, no database"],
	["POST /api/login", "answers 410, no database"],
	["POST /api/register", "answers 410, no database"],
	["POST /api/confirm", "answers 410, no database"],
	["POST /api/twitch/revoke", "Twitch's signed notification, the signature is checked first"],
]);

/** The answer to a request over the quota. Somebody on their way to Twitch and back waits a few seconds, not in front of raw JSON. */
export function refuse(req: IncomingMessage, res: ServerResponse, status: 429 | 503) {
	const path = req.url?.split("?")[0];
	const signingIn = req.method === "GET" && (path === "/api/twitch/start" || path === "/api/twitch/callback");
	const pause = signingIn ? 4 + Math.floor(Math.random() * 8) : status === 429 ? 60 : 5;
	// A queue moves by itself. An outage may last: the person reads what is wrong and decides, the page does not spin.
	const busy = status === 429;
	const link = "color:#c8f560;display:inline-block;margin:16px 16px 0 0";
	res.writeHead(status, {
		"Content-Type": `${signingIn ? "text/html" : "application/json"}; charset=utf-8`,
		"Cache-Control": "no-store",
		"Referrer-Policy": "no-referrer",
		"Retry-After": String(pause),
	});
	res.end(
		signingIn
			? `<!doctype html><html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width">${busy ? `<meta http-equiv="refresh" content="${pause}">` : ""}<title>Вход · Showbase</title><body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#111;color:#eee;font:18px/1.5 system-ui,sans-serif"><p style="max-width:22em;padding:24px">${busy ? "Сейчас входит много людей. Вход продолжится сам через несколько секунд." : `Вход через Twitch сейчас не отвечает. Это на нашей стороне, попробуйте через минуту.<br><a style="${link}" href="">Попробовать ещё раз</a><a style="${link}" href="/">На главную</a>`}</p></body></html>`
			: JSON.stringify({ error: status === 429 ? "Слишком много запросов. Повторите через минуту." : "Сервис временно недоступен." }),
	);
}

// Called at the Vercel function boundary. Never forward a visitor's IP to Postgres.
export async function publicQuota(
	req: IncomingMessage,
	origin: string,
	publishableKey: string,
	secret: string | undefined,
	send: typeof fetch = fetch,
): Promise<200 | 429 | 503> {
	const group = quotaGroups.get(`${req.method} ${req.url?.split("?")[0]}`);
	// An anonymous session lookup returns an empty local account without contacting Supabase.
	if (
		!group ||
		(req.method === "GET" &&
			req.url?.split("?")[0] === "/api/session" &&
			!req.headers.cookie)
	)
		return 200;
	if (!secret || secret.length < 32) return 503;
	const address = req.headers["x-vercel-forwarded-for"];
	const peer =
		typeof address === "string" && isIP(address.trim())
			? address.trim()
			: "unknown";
	const bytes = createHmac("sha256", secret).update(peer).digest();
	const slot = bytes.readUInt16BE() & 4095;
	try {
		const result = await send(
			new URL("/rest/v1/rpc/sb_consume_quota", origin),
			{
				method: "POST",
				redirect: "error",
				cache: "no-store",
				signal: AbortSignal.timeout(3500),
				headers: { apikey: publishableKey, "Content-Type": "application/json" },
				body: JSON.stringify({
					p_secret: secret,
					p_group: group,
					p_slot: slot,
				}),
			},
		);
		if (!result.ok) return 503;
		const allowed: unknown = await result.json();
		return allowed === true ? 200 : allowed === false ? 429 : 503;
	} catch {
		return 503;
	}
}

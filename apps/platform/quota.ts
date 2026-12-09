import { createHmac } from "node:crypto";
import { isIP } from "node:net";
import type { IncomingMessage } from "node:http";

const groups = new Map([
	["GET /api/twitch/start", "auth"],
	["GET /api/twitch/callback", "auth"],
	["POST /api/twitch/approve", "auth"],
	["POST /api/twitch/link", "auth"],
	["POST /api/twitch/exchange", "exchange"],
	["POST /api/device", "device"],
	["GET /api/devices", "device"],
	["POST /api/devices", "device"],
	["GET /api/session", "read"],
	["GET /api/lobbies", "read"],
	["POST /api/library", "account"],
	["POST /api/profile", "account"],
	["POST /api/logout", "account"],
	// Existing categories only: quota.sql rejects unknown groups.
	["GET /api/social", "read"],
	["POST /api/friends", "account"],
	["POST /api/squads", "account"],
	["GET /api/profile-stats", "read"],
	["POST /api/play-ticket", "read"],
	// Sent by the organizer's client like its Host heartbeat.
	["POST /api/results", "presence"],
	["POST /api/host-presence", "presence"],
	["POST /api/discovery", "device"],
	["POST /api/resolve", "join"],
	["GET /api/streams", "streams"],
	["GET /api/streamer", "streams"],
]);

// Called at the Vercel function boundary. Never forward a visitor's IP to Postgres.
export async function publicQuota(
	req: IncomingMessage,
	origin: string,
	publishableKey: string,
	secret: string | undefined,
	send: typeof fetch = fetch,
): Promise<200 | 429 | 503> {
	const group = groups.get(`${req.method} ${req.url?.split("?")[0]}`);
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

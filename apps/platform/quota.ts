import { createHmac } from "node:crypto";
import { isIP } from "node:net";
import type { IncomingMessage } from "node:http";

/** Every API route the site answers on Vercel: its shared quota group, or the reason it has none. */
export const quotaGroups = new Map([
	["GET /api/twitch/start", "auth"],
	["GET /api/twitch/callback", "auth"],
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
	["POST /api/play-ticket", "read"],
	// Sent by the organizer's client like its Host heartbeat.
	["POST /api/results", "presence"],
	["POST /api/host-presence", "presence"],
	["POST /api/discovery", "device"],
	["POST /api/resolve", "join"],
	["GET /api/streams", "streams"],
	["GET /api/streamer", "streams"],
]);

export const unmetered = new Map([
	// A picture by a versioned address: the CDN keeps it for a year, so the function sees one request per
	// picture, and an organizer's room of 1000 players must not use up the visitor's «read» budget.
	["GET /api/avatar", "CDN cache and a per-instance limit"],
	["GET /api/twitch/config", "answers a constant, no database"],
	["POST /api/login", "answers 410, no database"],
	["POST /api/register", "answers 410, no database"],
	["POST /api/confirm", "answers 410, no database"],
	["POST /api/twitch/revoke", "Twitch's signed notification, the signature is checked first"],
]);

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

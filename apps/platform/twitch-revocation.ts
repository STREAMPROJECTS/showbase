import { createHmac, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { z } from "zod";
import { PlatformError } from "./contracts.js";

export async function twitchRevocation(
	req: IncomingMessage,
	res: ServerResponse,
	client: string,
	secret: string,
	callback: string,
	withdraw: (id: string, at: string) => Promise<void>,
) {
	const denied = () =>
		new PlatformError(403, "Недействительное уведомление Twitch.");
	const id = req.headers["twitch-eventsub-message-id"],
		at = req.headers["twitch-eventsub-message-timestamp"],
		signature = req.headers["twitch-eventsub-message-signature"];
	if (
		typeof id !== "string" ||
		!id ||
		id.length > 128 ||
		typeof at !== "string" ||
		!Number.isFinite(Date.parse(at)) ||
		Math.abs(Date.now() - Date.parse(at)) > 600000 ||
		typeof signature !== "string" ||
		!/^sha256=[a-f0-9]{64}$/.test(signature)
	)
		throw denied();
	const chunks: Buffer[] = [];
	let size = 0;
	for await (const chunk of req) {
		const bytes = Buffer.from(chunk);
		size += bytes.length;
		if (size > 8192)
			throw new PlatformError(413, "Слишком большое уведомление.");
		chunks.push(bytes);
	}
	const raw = Buffer.concat(chunks);
	const hmac = createHmac("sha256", secret)
		.update(id)
		.update(at)
		.update(raw)
		.digest();
	if (!timingSafeEqual(hmac, Buffer.from(signature.slice(7), "hex")))
		throw denied();
	const data = z
		.object({
			subscription: z.object({
				type: z.literal("user.authorization.revoke"),
				version: z.literal("1"),
				status: z.string().optional(),
				condition: z.object({ client_id: z.literal(client) }),
				transport: z.object({
					method: z.literal("webhook"),
					callback: z.literal(callback),
				}),
			}),
			challenge: z.string().min(1).max(1024).optional(),
			event: z
				.object({
					client_id: z.literal(client),
					user_id: z.string().regex(/^[1-9][0-9]{0,21}$/),
				})
				.optional(),
		})
		.safeParse(JSON.parse(raw.toString("utf8")));
	if (!data.success) throw denied();
	const type = req.headers["twitch-eventsub-message-type"];
	if (type === "webhook_callback_verification" && data.data.challenge) {
		res.writeHead(200, {
			"Content-Type": "text/plain; charset=utf-8",
			"Content-Length": Buffer.byteLength(data.data.challenge),
		});
		res.end(data.data.challenge);
		return;
	}
	if (type === "notification" && data.data.event) {
		await withdraw(data.data.event.user_id, at);
		res.writeHead(204);
		res.end();
		return;
	}
	if (type === "revocation") {
		const status = data.data.subscription.status;
		const known = [
			"authorization_revoked",
			"notification_failures_exceeded",
			"user_removed",
			"version_removed",
		];
		console.warn(
			JSON.stringify({
				event: "twitch_eventsub_subscription_revoked",
				reason: status && known.includes(status) ? status : "other",
			}),
		);
		res.writeHead(204);
		res.end();
		return;
	}
	throw denied();
}

import { pathToFileURL } from "node:url";

const tokenUrl = "https://id.twitch.tv/oauth2/token";
const validateUrl = "https://id.twitch.tv/oauth2/validate";
const subscriptions = "https://api.twitch.tv/helix/eventsub/subscriptions";
const callback = "https://showbase-swart.vercel.app/api/twitch/revoke";
const type = "user.authorization.revoke";
const version = "1";
const pending = "webhook_callback_verification_pending";
const recoverable = [
	"webhook_callback_verification_failed",
	"notification_failures_exceeded",
];

class OperatorError extends Error {}

export async function checkEventSub({
	create = false,
	env = process.env,
	request = fetch,
} = {}) {
	const client = env.TWITCH_CLIENT_ID;
	if (!client) throw new OperatorError("TWITCH_CLIENT_ID is required");
	const send = async (url, options = {}) =>
		request(url, {
			...options,
			redirect: "error",
			signal: AbortSignal.timeout(15000),
		});
	const json = async (r) => {
		try {
			return await r.json();
		} catch {
			throw new OperatorError("Unexpected Twitch response format");
		}
	};
	let token = env.TWITCH_APP_ACCESS_TOKEN;
	if (!token) {
		if (!env.TWITCH_CLIENT_SECRET)
			throw new OperatorError(
				"Provide a protected app access token or app credentials",
			);
		const grant = await send(tokenUrl, {
			method: "POST",
			body: new URLSearchParams({
				client_id: client,
				client_secret: env.TWITCH_CLIENT_SECRET,
				grant_type: "client_credentials",
			}),
		});
		if (grant.status !== 200)
			throw new OperatorError("Twitch app grant HTTP " + grant.status);
		token = (await json(grant)).access_token;
		if (typeof token !== "string" || !token)
			throw new OperatorError("Twitch did not return an app token");
	}
	const valid = await send(validateUrl, {
		headers: { Authorization: "OAuth " + token },
	});
	if (valid.status !== 200)
		throw new OperatorError("Twitch token validation HTTP " + valid.status);
	const claims = await json(valid);
	if (claims.client_id !== client || claims.user_id || claims.login)
		throw new OperatorError(
			"Expected an app access token for the configured Twitch client",
		);
	const headers = { "Client-Id": client, Authorization: "Bearer " + token };
	const matches = (row) =>
		row?.type === type &&
		row.version === version &&
		row.condition?.client_id === client &&
		row.transport?.method === "webhook" &&
		row.transport.callback === callback;
	async function inspect() {
		let cursor;
		const visited = new Set(),
			statuses = [];
		do {
			const url = new URL(subscriptions);
			url.searchParams.set("type", type);
			if (cursor) url.searchParams.set("after", cursor);
			const response = await send(url, { headers });
			if (response.status !== 200)
				throw new OperatorError("List subscriptions HTTP " + response.status);
			const page = await json(response);
			if (
				!Array.isArray(page.data) ||
				!page.pagination ||
				typeof page.pagination !== "object"
			)
				throw new OperatorError("Incomplete subscription inventory");
			for (const row of page.data) if (matches(row)) statuses.push(row.status);
			cursor = page.pagination.cursor;
			if (cursor && (typeof cursor !== "string" || visited.has(cursor)))
				throw new OperatorError("Invalid subscription pagination");
			if (cursor) visited.add(cursor);
		} while (cursor);
		if (statuses.includes("enabled")) return "enabled";
		if (statuses.includes(pending)) return "pending";
		if (statuses.length === 0) return "missing";
		return statuses.every((status) => recoverable.includes(status))
			? "delivery_failed"
			: "needs_review";
	}
	const state = await inspect();
	if (!create || !["missing", "delivery_failed"].includes(state))
		return { state, created: false };
	const secret = env.SHOWBASE_TWITCH_EVENT_SECRET;
	if (typeof secret !== "string" || !/^[A-Za-z0-9_-]{32,100}$/.test(secret))
		throw new OperatorError("The deployed Showbase webhook secret is required");
	const response = await send(subscriptions, {
		method: "POST",
		headers: { ...headers, "Content-Type": "application/json" },
		body: JSON.stringify({
			type,
			version,
			condition: { client_id: client },
			transport: { method: "webhook", callback, secret },
		}),
	});
	if (response.status === 409) {
		const observed = await inspect();
		return {
			state: ["enabled", "pending"].includes(observed) ? observed : "conflict",
			created: false,
		};
	}
	if (response.status !== 202)
		throw new OperatorError("Create subscription HTTP " + response.status);
	const body = await json(response);
	if (!Array.isArray(body.data) || !body.data.some(matches))
		throw new OperatorError(
			"Twitch did not acknowledge the expected subscription",
		);
	const observed = await inspect();
	return {
		state: observed === "missing" ? "accepted_unconfirmed" : observed,
		created: true,
	};
}

if (
	process.argv[1] &&
	import.meta.url === pathToFileURL(process.argv[1]).href
) {
	const args = process.argv.slice(2);
	if (args.length > 1 || (args.length === 1 && args[0] !== "--create")) {
		console.error("Usage: node scripts/twitch-eventsub.mjs [--create]");
		process.exitCode = 1;
	} else {
		try {
			const result = await checkEventSub({ create: args[0] === "--create" });
			console.log(JSON.stringify(result));
			process.exitCode = result.state === "enabled" ? 0 : 2;
		} catch (error) {
			// Only known diagnostics are printed. Network errors may contain request metadata.
			console.error(
				error instanceof OperatorError
					? error.message
					: "Twitch EventSub check could not be completed",
			);
			process.exitCode = 1;
		}
	}
}

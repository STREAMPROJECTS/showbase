import assert from "node:assert/strict";
import test from "node:test";
import { checkEventSub } from "../scripts/twitch-eventsub.mjs";
const callback = "https://showbase-swart.vercel.app/api/twitch/revoke";
const env = {
	TWITCH_CLIENT_ID: "test-app",
	TWITCH_APP_ACCESS_TOKEN: "test-token",
};
const subscription = (status) => ({
	type: "user.authorization.revoke",
	version: "1",
	condition: { client_id: "test-app" },
	transport: { method: "webhook", callback },
	status,
});
const pending = "webhook_callback_verification_pending";
function fixture(helix, claims = { client_id: "test-app" }) {
	const calls = [];
	async function request(url, options) {
		const u = new URL(url);
		assert.equal(options.redirect, "error");
		if (u.href === "https://id.twitch.tv/oauth2/validate")
			return Response.json(claims);
		assert.equal(u.origin, "https://api.twitch.tv");
		assert.equal(u.pathname, "/helix/eventsub/subscriptions");
		const method = options.method ?? "GET";
		assert.ok(["GET", "POST"].includes(method));
		calls.push(method);
		return helix(method, u, options);
	}
	return { request, calls };
}
const listing = (data, cursor) =>
	Response.json({ data, pagination: cursor ? { cursor } : {} });
test("protected app credentials use the server grant before checking Helix", async () => {
	const f = fixture(() => listing([subscription("enabled")]));
	let grants = 0;
	const result = await checkEventSub({
		env: {
			TWITCH_CLIENT_ID: "test-app",
			TWITCH_CLIENT_SECRET: "fixture-secret",
		},
		request: (url, options) => {
			if (String(url) !== "https://id.twitch.tv/oauth2/token")
				return f.request(url, options);
			grants++;
			assert.equal(options.method, "POST");
			assert.equal(options.body.get("grant_type"), "client_credentials");
			assert.equal(options.body.get("client_secret"), "fixture-secret");
			return Response.json({ access_token: "test-token" });
		},
	});
	assert.equal(grants, 1);
	assert.deepEqual(f.calls, ["GET"]);
	assert.deepEqual(result, { state: "enabled", created: false });
});
test("default mode reads all pages and never creates or deletes", async () => {
	const f = fixture((method, u) => {
		assert.equal(method, "GET");
		assert.equal(u.searchParams.get("type"), "user.authorization.revoke");
		return u.searchParams.has("after")
			? listing([subscription("enabled")])
			: listing(
					[
						{
							...subscription("enabled"),
							transport: {
								method: "webhook",
								callback: "https://other.test/callback",
							},
						},
					],
					"next",
				);
	});
	assert.deepEqual(await checkEventSub({ env, request: f.request }), {
		state: "enabled",
		created: false,
	});
	assert.deepEqual(f.calls, ["GET", "GET"]);
	const absent = fixture(() => listing([]));
	assert.deepEqual(await checkEventSub({ env, request: absent.request }), {
		state: "missing",
		created: false,
	});
});
for (const [remote, expected] of [
	["enabled", "enabled"],
	[pending, "pending"],
	["version_removed", "needs_review"],
]) {
	test("explicit create preserves existing " + remote, async () => {
		const f = fixture(() => listing([subscription(remote)]));
		assert.deepEqual(
			await checkEventSub({ create: true, env, request: f.request }),
			{ state: expected, created: false },
		);
		assert.deepEqual(f.calls, ["GET"]);
	});
}
test("explicit recovery posts only the exact Showbase webhook and reports confirmation pending", async () => {
	let made = false;
	const secret = "x".repeat(40);
	const f = fixture((method, _url, opts) => {
		if (method === "GET")
			return listing([
				subscription(made ? pending : "notification_failures_exceeded"),
			]);
		const body = JSON.parse(opts.body);
		assert.deepEqual(body, {
			type: "user.authorization.revoke",
			version: "1",
			condition: { client_id: "test-app" },
			transport: { method: "webhook", callback, secret },
		});
		made = true;
		return Response.json({ data: [subscription(pending)] }, { status: 202 });
	});
	assert.deepEqual(
		await checkEventSub({
			create: true,
			env: { ...env, SHOWBASE_TWITCH_EVENT_SECRET: secret },
			request: f.request,
		}),
		{ state: "pending", created: true },
	);
	assert.deepEqual(f.calls, ["GET", "POST", "GET"]);
});
test("an overlapping create re-reads Twitch and leaves the existing subscription intact", async () => {
	let conflict = false;
	const f = fixture((method) => {
		if (method === "POST") {
			conflict = true;
			return new Response(null, { status: 409 });
		}
		return listing(conflict ? [subscription("enabled")] : []);
	});
	assert.deepEqual(
		await checkEventSub({
			create: true,
			env: { ...env, SHOWBASE_TWITCH_EVENT_SECRET: "y".repeat(32) },
			request: f.request,
		}),
		{ state: "enabled", created: false },
	);
	assert.deepEqual(f.calls, ["GET", "POST", "GET"]);
});
test("recovery needs a complete inventory, the right app credentials and the deployed secret", async () => {
	const bad = fixture(() => listing([]), {
		client_id: "test-app",
		user_id: "123",
	});
	await assert.rejects(
		checkEventSub({ create: true, env, request: bad.request }),
		/app access token/,
	);
	assert.equal(bad.calls.length, 0);
	const partial = fixture(() => Response.json({ data: [] }));
	await assert.rejects(
		checkEventSub({ create: true, env, request: partial.request }),
		/Incomplete/,
	);
	const missing = fixture(() => listing([]));
	await assert.rejects(
		checkEventSub({ create: true, env, request: missing.request }),
		/webhook secret/,
	);
	assert.deepEqual(missing.calls, ["GET"]);
});

import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import test from "node:test";
import { authorizeFieldOwner } from "./fixtures/field-twitch-owner.mjs";

const origin = "https://showbase-swart.vercel.app";

test("field owner completes the native Twitch callback and code exchange", async () => {
	const owner = randomUUID(),
		code = randomBytes(60).toString("base64url");
	let start;
	const paths = [];
	const id = await authorizeFieldOwner(
		origin,
		async (path, body) => {
			paths.push(path);
			if (path === "/api/twitch/config") return { enabled: true };
			assert.equal(path, "/api/twitch/exchange");
			assert.ok(
				body.code === code && body.state === start.searchParams.get("state"),
			);
			assert.ok(
				createHash("sha256").update(body.verifier).digest("base64url") ===
					start.searchParams.get("challenge"),
			);
			return { user: { id: owner, twitchLinked: true } };
		},
		async (url) => {
			start = url;
			assert.equal(url.origin, origin);
			assert.equal(url.pathname, "/api/twitch/start");
			const dest = new URL(
				"http://127.0.0.1:" + url.searchParams.get("port") + "/callback",
			);
			dest.searchParams.set("state", url.searchParams.get("state"));
			dest.searchParams.set("code", code);
			assert.equal((await fetch(dest)).status, 200);
		},
	);
	assert.equal(id, owner);
	assert.deepEqual(paths, ["/api/twitch/config", "/api/twitch/exchange"]);
});
test("a disabled provider stops before any browser or room is opened", async () => {
	const paths = [];
	await assert.rejects(
		authorizeFieldOwner(
			origin,
			async (path) => {
				paths.push(path);
				return { enabled: false };
			},
			() => assert.fail("unexpected browser"),
		),
		/disabled/,
	);
	assert.deepEqual(paths, ["/api/twitch/config"]);
});

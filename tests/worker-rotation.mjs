import assert from "node:assert/strict";
import test from "node:test";
import worker, { PilotRoom } from "../deploy/cloudflare/worker.mjs";

test("a delayed device revocation only closes the old Host and its guests", async () => {
	const oldKey = "a".repeat(64),
		newKey = "b".repeat(64);
	function socket(metadata) {
		return {
			closed: false,
			deserializeAttachment: () => metadata,
			close(code) {
				assert.equal(code, 4003);
				this.closed = true;
			},
		};
	}
	const hosts = [
		socket({ ready: true, fingerprint: oldKey, peer: "old" }),
		socket({ ready: true, fingerprint: newKey, peer: "new" }),
	];
	const guests = [socket({ generation: "old" }), socket({ generation: "new" })];
	const ctx = { getWebSockets: (tag) => (tag === "host" ? hosts : guests) };
	const handler = (request) => PilotRoom.prototype.fetch.call({ ctx }, request);
	const env = {
		REVOCATION_KEY: "fixture",
		ROOMS: {
			idFromName: (code) => {
				assert.equal(code, "1234ABCD");
				return code;
			},
			get: () => ({ fetch: (url, init) => handler(new Request(url, init)) }),
		},
	};
	const revoke = (headers) =>
		worker.fetch(
			new Request("https://relay.invalid/control/revoke?room=1234ABCD", {
				method: "POST",
				headers,
			}),
			env,
		);
	assert.equal((await revoke({ Authorization: "Bearer fixture" })).status, 403);
	assert.equal(
		(
			await revoke({
				Authorization: "Bearer fixture",
				"X-Showbase-Device": oldKey,
			})
		).status,
		204,
	);
	assert.deepEqual(
		[...hosts, ...guests].map((s) => s.closed),
		[true, false, true, false],
	);
});

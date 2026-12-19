import assert from "node:assert/strict";
import { once } from "node:events";
import { randomUUID, randomBytes } from "node:crypto";
import { WebSocket } from "ws";

export async function verifyRelay(origin, room) {
	const url = `${origin.replace("http:", "ws:")}/room`;
	const sockets = [];
	async function open() {
		const ws = new WebSocket(url, { origin });
		sockets.push(ws);
		await once(ws, "open");
		return ws;
	}
	const join = {
		v: 1,
		type: "join",
		role: "spectator",
		name: "Wire test",
		room,
		resume: false,
		proof: randomBytes(32).toString("hex"),
	};
	async function exchange(ws, frame) {
		const msg = once(ws, "message", { signal: AbortSignal.timeout(5000) });
		ws.send(JSON.stringify(frame));
		return JSON.parse((await msg)[0]);
	}
	async function enter(ws, req) {
		const challenge = await exchange(ws, req);
		assert.equal(challenge.type, "grant");
		return exchange(ws, { v: 1, type: "grant", token: challenge.token });
	}
	try {
		const expired = await open();
		const challenge = await exchange(expired, join);
		// Ten seconds are enough for a slow network on the other side of the world; after that the token is dead.
		const late = new Promise((resolve) => setTimeout(resolve, 10100)).then(() => exchange(expired, challenge));
		late.catch(() => {});
		const fresh = await open();
		await exchange(fresh, join);
		assert.equal((await exchange(fresh, challenge)).code, "UNAUTHENTICATED");
		const malformed = await open();
		assert.equal(
			(await exchange(malformed, { ...join, v: 2 })).code,
			"VERSION_MISMATCH",
		);
		const big = await open(),
			closed = once(big, "close");
		big.send(" ".repeat(16385));
		assert.equal((await closed)[0], 1009);
		const spectator = await open();
		const snap = await enter(spectator, join);
		const act = {
			v: 1,
			type: "command",
			id: randomUUID(),
			room,
			kind: "increment",
			payload: {},
			expectedRevision: snap.revision,
		};
		assert.equal((await exchange(spectator, act)).code, "FORBIDDEN");
		const close = once(spectator, "close");
		const replacement = await open();
		const resumed = await enter(replacement, { ...join, resume: true });
		assert.equal(resumed.revision, snap.revision);
		assert.equal((await close)[0], 4003);
		assert.equal(
			(await exchange(replacement, { ...act, role: "owner" })).code,
			"INVALID_PAYLOAD",
		);
		const noisy = await open();
		await enter(noisy, { ...join, resume: true });
		let limited = false;
		for (let i = 0; i < 24; i++) {
			const result = await exchange(noisy, {
				v: 1,
				type: "ping",
				id: randomUUID(),
			});
			if (result.code === "RATE_LIMITED") {
				limited = true;
				break;
			}
		}
		assert.ok(limited);
		assert.equal((await late).code, "UNAUTHENTICATED");
	} finally {
		for (const ws of sockets) ws.terminate();
	}
}

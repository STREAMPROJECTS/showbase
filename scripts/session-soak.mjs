// Runs exclusively against a new loopback Host and relay created by stand().
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { stand, sleep } from "../tests/stand.mjs";

const seconds = Number(process.argv[2] ?? 1800);
if (!Number.isInteger(seconds) || seconds < 1 || seconds > 3600)
	throw Error("Expected 1–3600 seconds");
const lab = await stand();
let checkpoint = "startup",
	completed = 0;
try {
	const device = await lab.setup("soak");
	await lab.relay();
	const host = await lab.host(device);
	await host.ready("room_online");
	const lead = await lab.enter(host, "owner");
	const cmd = (kind, expectedRevision) => ({
		v: 1,
		type: "command",
		room: host.code,
		kind,
		expectedRevision,
		id: randomUUID(),
		payload: {},
	});
	lead.send(cmd("start", 0));
	assert.equal((await lead.next()).m.type, "ack");
	let client = await lab.enter(host);
	const personal = client.snap.view.personal;
	const saved = client.req;
	let increments = 0;
	const start = performance.now();
	do {
		const request = cmd("increment", client.snap.revision);
		checkpoint = "increment ACK";
		client.send(request);
		const ack = (await client.next()).m;
		assert.equal(ack.type, "ack", ack.code);
		assert.equal(ack.id, request.id);
		checkpoint = "score broadcast";
		const updated = (await client.next()).m;
		assert.equal(updated.view.score, ++increments);
		const closed = once(client.ws, "close");
		client.ws.close();
		await closed;
		await sleep(
			Math.min(
				10000,
				Math.max(0, seconds * 1000 - (performance.now() - start)),
			),
		);
		checkpoint = "resume";
		client = await lab.enter(host, "player", saved);
		assert.equal(client.snap.view.personal, personal);
		assert.equal(client.snap.view.score, increments);
		checkpoint = "duplicate ACK";
		client.send(request);
		assert.equal((await client.next()).m.revision, updated.revision);
		completed++;
		if (completed % 12 === 0)
			console.log(
				JSON.stringify({
					completed,
					elapsedSeconds: Math.round((performance.now() - start) / 1000),
				}),
			);
	} while (performance.now() - start < seconds * 1000);
	console.log(
		JSON.stringify({
			seconds: (performance.now() - start) / 1000,
			reconnects: increments,
			score: increments,
			duplicateEffects: 0,
		}),
	);
} catch (error) {
	console.error(JSON.stringify({ checkpoint, completed }));
	throw error;
} finally {
	await lab.close();
}

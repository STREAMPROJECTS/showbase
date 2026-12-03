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
let latestHost, latestRelay;
const maxMs = {};
let mark = performance.now();
function nextCheckpoint(name) {
	maxMs[checkpoint] = Math.max(
		maxMs[checkpoint] ?? 0,
		Math.round(performance.now() - mark),
	);
	mark = performance.now();
	checkpoint = name;
}
try {
	const device = await lab.setup("soak");
	latestRelay = await lab.relay();
	const host = await lab.host(device);
	latestHost = host;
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
		nextCheckpoint("increment ACK");
		client.send(request);
		const ack = (await client.next()).m;
		assert.equal(ack.type, "ack", ack.code);
		assert.equal(ack.id, request.id);
		nextCheckpoint("score broadcast");
		const updated = (await client.next()).m;
		assert.equal(updated.view.score, ++increments);
		nextCheckpoint("close");
		const closed = once(client.ws, "close");
		client.ws.close();
		await closed;
		nextCheckpoint("scheduled idle");
		await sleep(
			Math.min(
				10000,
				Math.max(0, seconds * 1000 - (performance.now() - start)),
			),
		);
		nextCheckpoint("resume");
		client = await lab.enter(host, "player", saved);
		assert.equal(client.snap.view.personal, personal);
		assert.equal(client.snap.view.score, increments);
		nextCheckpoint("duplicate ACK");
		client.send(request);
		assert.equal((await client.next()).m.revision, updated.revision);
		nextCheckpoint("cycle");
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
			maxMs,
		}),
	);
} catch (error) {
	const safe = (p) => p?.stats().catch(() => null);
	const [host, relay] = await Promise.all([
		safe(latestHost),
		safe(latestRelay),
	]);
	console.error(
		JSON.stringify({
			checkpoint,
			completed,
			checkpointMs: Math.round(performance.now() - mark),
			maxMs,
			hostRSS: host?.rss,
			relaySockets: relay?.sockets,
		}),
	);
	throw error;
} finally {
	await lab.close();
}

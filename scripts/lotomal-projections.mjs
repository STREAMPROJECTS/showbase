import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { performance } from "node:perf_hooks";
import { lotomal } from "../dist/games/lotomal/index.js";
import { Room, secret } from "../dist/packages/host-runtime/index.js";

// Cost of preparing one full, authorized snapshot for each connected seat.
// No sockets or relay; payloads and credentials never leave this process.
for (const count of [100, 500, 1000]) {
	const room = new Room(":memory:", lotomal, count);
	try {
		const join = (role, name) =>
			room.attach({
				v: 1,
				type: "join",
				room: room.code,
				role,
				name,
				proof: secret(),
				resume: false,
				...(role === "owner" && { invite: room.invite(role) }),
			});
		const owner = join("owner", "Host");
		const command = (kind, payload) =>
			room.apply(owner, {
				v: 1,
				type: "command",
				room: room.code,
				id: randomUUID(),
				expectedRevision: room.revision,
				kind,
				payload,
			});
		command("settings", { name: "Bench", mode: "classic", maxPlayers: count });
		const actors = [owner];
		for (let i = 1; i < count; i++) actors.push(join("player", "Player " + i));
		command("start_game", {});
		const connected = new Set(actors.map((actor) => actor.id));
		const start = performance.now(),
			cpu = process.cpuUsage();
		const snapshotFor = process.argv.includes("--per-recipient")
			? (actor) => room.snapshot(actor, undefined, connected)
			: room.prepareSnapshots(connected);
		let bytes = 0;
		for (const actor of actors) {
			const snapshot = snapshotFor(actor);
			assert.equal(snapshot.view.leaders.length, 10);
			bytes += Buffer.byteLength(JSON.stringify(snapshot));
		}
		const elapsed = performance.now() - start,
			usage = process.cpuUsage(cpu);
		console.log(
			JSON.stringify({
				seats: count,
				fullSnapshotBytes: bytes,
				elapsedMs: Math.round(elapsed),
				cpuMs: Math.round((usage.user + usage.system) / 1000),
				rssMiB: Math.round(process.memoryUsage().rss / 1048576),
			}),
		);
	} finally {
		room.close();
	}
}

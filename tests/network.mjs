import assert from "node:assert/strict";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import test from "node:test";
import { stand, sleep } from "./stand.mjs";
test("two devices preserve room ownership, isolated streams and state through disconnect and revocation", {
	timeout: 45000,
}, async (t) => {
	const s = await stand();
	t.after(() => s.close());
	const da = await s.setup("a"),
		db = await s.setup("b"),
		dc = await s.setup("c");
	let relay = await s.relay(),
		a = await s.host(da);
	const b = await s.host(db);
	await Promise.all([a.ready("room_online"), b.ready("room_online")]);
	const pa = await s.enter(a),
		pb = await s.enter(b),
		owner = await s.enter(a, "owner");
	assert.notEqual(pa.snap.view.personal, pb.snap.view.personal);
	const cmd = {
		v: 1,
		type: "command",
		kind: "start",
		expectedRevision: 0,
		room: b.code,
		id: randomUUID(),
		payload: {},
	};
	owner.send(cmd);
	assert.equal((await owner.next()).m.code, "ROOM_NOT_FOUND");
	owner.send({ ...cmd, room: a.code });
	assert.equal((await owner.next()).m.type, "ack");
	await owner.next();
	const view = (await pa.next()).m;
	assert.equal(view.revision, 1);
	assert.equal(pb.queue.length, 0);
	assert.ok(!JSON.stringify(view).includes(pb.snap.view.personal));
	const offline = once(pa.ws, "close");
	await a.stop();
	await offline;
	const key = (
		await readFile(join(dc.env.SHOWBASE_DATA, "device.key"), "utf8")
	).trim();
	async function reclaim() {
		const other = await s.wire("/host");
		other.send({ v: 1, type: "register", room: a.code, device: key });
		assert.equal((await other.next()).m.code, "ROOM_RESERVED");
	}
	await reclaim();
	const shutB = once(pb.ws, "close");
	await relay.stop();
	await shutB;
	relay = await s.relay();
	await reclaim();
	a = await s.host(da);
	await a.ready("room_online");
	const restored = await s.enter(a, "player", pa.req);
	assert.equal(restored.snap.revision, 1);
	assert.equal(restored.snap.view.personal, pa.snap.view.personal);
	const deadline = Date.now() + 8000;
	while (b.events.filter((e) => e.event === "room_online").length < 2) {
		assert.ok(Date.now() < deadline);
		await sleep(30);
	}
	const rb = await s.enter(b, "player", pb.req);
	assert.equal(rb.snap.revision, 0);
	assert.equal(rb.snap.view.personal, pb.snap.view.personal);
	const revoked = once(restored.ws, "close");
	const op = s.run("scripts/manage-device.mjs", s.base, ["revoke", da.id]);
	assert.equal(await op.done, 0);
	await revoked;
	await a.ready("registration_rejected");
	assert.equal(
		a.events.find((e) => e.event === "registration_rejected").code,
		"UNAUTHENTICATED",
	);
	rb.send({ v: 1, type: "ping", id: randomUUID() });
	assert.equal((await rb.next()).m.type, "pong");
	const rejected = s.run("scripts/setup.mjs", da.env);
	assert.notEqual(await rejected.done, 0);
	const { DatabaseSync } = await import("node:sqlite");
	const disk = new DatabaseSync(join(da.env.SHOWBASE_DATA, "room.sqlite"), {
		readOnly: true,
	});
	try {
		assert.equal(disk.prepare("SELECT revision FROM room").get().revision, 1);
	} finally {
		disk.close();
	}
	assert.equal((await relay.stats()).rooms, 1);
});
test("delivery and drop are scoped to the registered room, pending grant expires with the host socket", {
	timeout: 25000,
}, async (t) => {
	const s = await stand();
	t.after(() => s.close());
	const da = await s.setup("left"),
		db = await s.setup("right");
	await s.relay();
	async function register(d, room) {
		const device = (
			await readFile(join(d.env.SHOWBASE_DATA, "device.key"), "utf8")
		).trim();
		const host = await s.wire("/host");
		host.send({ v: 1, type: "register", device, room });
		assert.equal((await host.next()).m.type, "registered");
		return host;
	}
	const a = await register(da, "ABABABAB"),
		b = await register(db, "CDCDCDCD");
	const req = {
		v: 1,
		type: "join",
		role: "spectator",
		name: "routing",
		room: "CDCDCDCD",
		proof: "1".repeat(64),
		resume: false,
	};
	const client = await s.wire();
	client.send({ ...req, rtc: true, delta: true });
	client.send((await client.next()).m);
	const attach = (await b.next()).m;
	assert.equal(attach.type, "attach");
	assert.deepEqual(attach.join, req);
	// The fixture supplies the exact destination id to both host connections.
	a.send({
		v: 1,
		type: "deliver",
		peer: attach.peer,
		body: { type: "foreign" },
	});
	a.send({ v: 1, type: "drop", peer: attach.peer, code: "REPLACED" });
	// Completing a second join on A is a barrier for both preceding frames.
	const pending = await s.wire();
	pending.send({ ...req, room: "ABABABAB" });
	const ticket = (await pending.next()).m;
	const barrier = await s.wire();
	barrier.send({ ...req, room: "ABABABAB" });
	barrier.send((await barrier.next()).m);
	assert.equal((await a.next()).m.type, "attach");
	b.send({ v: 1, type: "deliver", peer: attach.peer, body: { type: "own" } });
	assert.equal((await client.next()).m.type, "own");
	const closed = once(barrier.ws, "close");
	a.ws.close();
	await closed;
	await register(da, "ABABABAB");
	pending.send(ticket);
	assert.equal((await pending.next()).m.code, "HOST_OFFLINE");
	client.send({ v: 1, type: "ping", id: randomUUID() });
	assert.equal((await b.next()).m.type, "ping");
});

test("a pending frame and a subsequent read report a clean close immediately", async (t) => {
	const lab = await stand();
	t.after(() => lab.close());
	await lab.relay();
	const peer = await lab.wire();
	const pending = assert.rejects(peer.next(), /wire closed .*code=1000/);
	peer.ws.close(1000);
	await pending;
	await assert.rejects(peer.next(), /wire closed .*code=1000/);
});

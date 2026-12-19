// The production server code on the real Workers runtime, on loopback: a crowd from a stream enters one room and
// plays through the server. Pass a local Wrangler CLI JS entrypoint:
//   node scripts/worker-capacity.mjs <wrangler>/bin/wrangler.js [guests]
// It proves the code and its limits; the speed of Cloudflare's network is not measured here.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join, resolve } from "node:path";
import WebSocket from "ws";
import { Uplink } from "../dist/apps/host-cli/uplink.js";
import { freePort, sleep } from "../tests/stand.mjs";

if (!process.argv[2]) throw Error("Pass the local Wrangler CLI JS entrypoint");
const crowd = Number(process.argv[3] ?? 500);
const local = "127.0.0.1", origin = "http://127.0.0.1", room = "000000A1";
await mkdir("test-results", { recursive: true });
const dir = await mkdtemp(resolve("test-results/worker-capacity-"));
const port = await freePort();
let questions = 0;
const db = createServer(async (req, res) => {
	let data = "";
	for await (const chunk of req) data += chunk;
	questions++;
	const ok = req.method === "POST" && req.url === "/rest/v1/rpc/sb_gateway_room" && JSON.parse(data).p_code === room;
	res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(ok));
});
db.listen(0, local);
await once(db, "listening");
const config = join(dir, "wrangler.json");
const wrangler = JSON.parse(await readFile("deploy/cloudflare/wrangler.jsonc", "utf8"));
await writeFile(config, JSON.stringify({
	...wrangler,
	name: "showbase-local-capacity",
	main: resolve("deploy/cloudflare/worker.mjs"),
	vars: { SITE_ORIGIN: origin, SUPABASE_URL: `http://127.0.0.1:${db.address().port}` },
	// The whole crowd comes from one address here.
	ratelimits: wrangler.ratelimits.map((row) => ({ ...row, simple: { limit: 100000, period: 60 } })),
}));
const proc = spawn(process.execPath, [resolve(process.argv[2]), "dev", "--local", "--ip", local, "--port", String(port), "--config", config, "--persist-to", join(dir, "state")], {
	windowsHide: true, stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
});
let logs = "";
for (const stream of [proc.stdout, proc.stderr]) stream.on("data", (b) => { logs = (logs + b).slice(-1500); });
const done = once(proc, "exit"), sockets = new Set();

async function connect(path, code = room) {
	const ws = new WebSocket(`ws://127.0.0.1:${port}/${path}?room=${code}`, path === "room" ? { origin } : {});
	ws.on("error", () => {});
	sockets.add(ws);
	ws.once("close", () => sockets.delete(ws));
	const frames = [];
	let wake;
	ws.on("message", (raw) => { frames.push(JSON.parse(raw)); wake?.(); });
	await once(ws, "open", { signal: AbortSignal.timeout(20000) });
	return {
		ws,
		frames,
		send: (m) => ws.send(JSON.stringify(m)),
		async next(match = () => true) {
			for (const until = Date.now() + 20000; ; ) {
				const at = frames.findIndex(match);
				if (at >= 0) return frames.splice(at, 1)[0];
				assert.ok(Date.now() < until, "No frame in 20 s");
				await Promise.race([new Promise((go) => { wake = go; }), sleep(500)]);
			}
		},
	};
}
async function register(transport) {
	const host = await connect("host");
	host.send({ v: 1, type: "register", transport, room, device: randomBytes(32).toString("hex") });
	return { host, reply: await host.next() };
}
async function enter() {
	const guest = await connect("room");
	guest.send({ v: 1, type: "join", room, role: "player", name: "Guest", resume: false, rtc: true, proof: randomBytes(32).toString("hex") });
	const grant = await guest.next();
	assert.equal(grant.type, "grant");
	guest.send(grant);
	return guest;
}
const percentile = (list, p) => Math.round(list.sort((a, b) => a - b)[Math.min(list.length - 1, Math.floor(list.length * p))]);

try {
	for (let i = 0; i < 120; i++) {
		if (proc.exitCode !== null) throw Error("Wrangler startup: " + logs);
		if (await fetch(`http://127.0.0.1:${port}/health`).then((r) => r.ok).catch(() => false)) break;
		await sleep(250);
	}
	await assert.rejects(connect("room", "000000FF"), /404/);

	// A Host before 0.7 reads the answer strictly and never gives its game to the server.
	const old = await register("direct-only");
	assert.deepEqual(old.reply, { v: 1, type: "registered", room });
	const early = await enter();
	const { peer } = await old.host.next((m) => m.type === "attach");
	early.send({ v: 1, type: "ping", id: randomUUID() });
	assert.equal((await early.next()).code, "FORBIDDEN");
	await old.host.next((m) => m.type === "detach" && m.peer === peer);
	old.host.ws.close(1000);
	await sleep(300);

	const { host, reply } = await register("prefer-direct");
	assert.ok(reply.batch >= 65536);
	let messages = 0;
	const uplink = new Uplink({ write(frame) { messages++; host.ws.send(frame); }, buffered: () => host.ws.bufferedAmount, overflow: () => assert.fail("overflow") });
	uplink.batch = reply.batch;
	const asked = questions;
	const started = performance.now();
	const entry = [];
	const guests = await Promise.all(Array.from({ length: crowd }, async (_, i) => {
		await sleep(i * (10000 / crowd));
		const at = performance.now();
		const guest = await enter();
		entry.push(performance.now() - at);
		return guest;
	}));
	const peers = [];
	while (peers.length < crowd) peers.push((await host.next((m) => m.type === "attach")).peer);
	console.log(JSON.stringify({ guests: crowd, withinMs: Math.round(performance.now() - started), entryP50: percentile(entry, 0.5), entryP95: percentile(entry, 0.95), questionsToDatabase: questions - asked }));
	assert.ok(questions - asked < 10, "The crowd must not turn into questions to the database");

	// Twenty moves of the game, a frame of their own for everybody: whole, in order, in few messages.
	const moves = 20, body = "я".repeat(300);
	messages = 0;
	const spread = [];
	for (let n = 0; n < moves; n++) {
		const at = performance.now();
		for (const peer of peers) uplink.push(peer, { v: 1, type: "deliver", peer, body: { v: 1, type: "app", n, body } });
		await Promise.all(guests.map(async (guest) => assert.equal((await guest.next()).n, n)));
		spread.push(performance.now() - at);
		await sleep(100);
	}
	console.log(JSON.stringify({ moves, framesPerMove: crowd, messagesPerMove: messages / moves, toEverybodyP50: percentile(spread, 0.5), toEverybodyP95: percentile(spread, 0.95) }));
	assert.ok(messages / moves < Math.max(2, crowd / 20), "Frames must travel together");

	// Everybody answers at once; the Host hears every guest once.
	const marks = guests.map((guest) => { const id = randomUUID(); guest.send({ v: 1, type: "ping", id }); return id; });
	const heard = new Set();
	while (heard.size < crowd) heard.add((await host.next((m) => m.type === "ping")).id);
	assert.deepEqual([...heard].sort(), marks.sort());

	// The free word that keeps a quiet page alive never reaches the Host.
	guests[0].ws.removeAllListeners("message");
	const alive = once(guests[0].ws, "message", { signal: AbortSignal.timeout(4000) });
	guests[0].ws.send("showbase:keepalive");
	assert.equal(String((await alive)[0]), "showbase:alive");

	// Somebody who has gone does not hold up the rest of the same message.
	guests[1].ws.close(1000);
	await host.next((m) => m.type === "detach");
	for (const peer of peers) uplink.push(peer, { v: 1, type: "deliver", peer, body: { v: 1, type: "app", n: "last" } });
	assert.equal((await guests.at(-1).next()).n, "last");
	uplink.push(peers.at(-1), { v: 1, type: "drop", peer: peers.at(-1), code: "FORBIDDEN" });
	assert.equal((await guests.at(-1).next()).code, "FORBIDDEN");
	assert.deepEqual(host.frames.filter((m) => m.type === "reject"), []);
	console.log(`PASS: ${crowd} guests of one room play through the server; a Host before 0.7 is served as before`);
} finally {
	for (const ws of sockets) ws.terminate();
	proc.kill();
	await done;
	db.closeAllConnections();
	await new Promise((go) => db.close(go));
	await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
}

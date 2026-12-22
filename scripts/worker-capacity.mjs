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
import { ThinLine } from "../dist/packages/protocol/thin-line.js";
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
	console.log("ready");
	// A closed lobby: the page of a player hears it in words, the program of an organizer sees the status.
	const lost = await connect("room", "000000FF");
	const goodbye = once(lost.ws, "close", { signal: AbortSignal.timeout(4000) });
	assert.deepEqual(await lost.next(), { v: 1, type: "reject", code: "ROOM_NOT_FOUND" });
	assert.equal((await goodbye)[0], 4003);
	await assert.rejects(connect("host", "000000FF"), /404/);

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
	while (peers.length < crowd)
		peers.push((await host.next((m) => m.type === "attach").catch((error) => {
			throw Error(`${peers.length} of ${crowd} came in; the others were told: ${JSON.stringify(guests.flatMap((guest) => guest.frames)).slice(0, 500)}`, { cause: error });
		})).peer);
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
	host.ws.close(1000);
	await sleep(500);

	// A Host whose provider freezes lines takes a little through each and changes them; the guests stay where they are.
	const line = { id: randomUUID(), bytes: 8000 }, device = randomBytes(32).toString("hex");
	const heardThere = [], perLine = [];
	let current, got = 0, given = [], repeated = 0;
	const tell = (frame) => { given.push(frame); current.send(JSON.stringify(frame)); };
	async function dial() {
		const next = await connect("host");
		const seen = { frames: 0, bytes: 0 };
		perLine.push(seen);
		next.send({ v: 1, type: "register", transport: "prefer-direct", room, device, line });
		const registered = await next.next((m) => m.type === "registered");
		const old = current;
		current = next.ws;
		// Like the program: what the server had not read when it let the new line in is said again there.
		const rest = old ? given.slice(registered.got) : [];
		given = [];
		if (old) next.send({ v: 1, type: "take", got });
		got = 0;
		for (const frame of rest) tell(frame);
		repeated += rest.length;
		if (old) await next.next((m) => m.type === "taken");
		const take = (text) => {
			if (current !== next.ws) return;
			const m = JSON.parse(text);
			got++;
			seen.frames++;
			seen.bytes += text.length;
			// The program changes lines twice a second at most.
			if (m.type === "more") setTimeout(() => void dial(), 400);
			else heardThere.push(...(m.type === "batch" ? m.items : [m]));
		};
		for (const m of next.frames.splice(0)) take(JSON.stringify(m));
		next.ws.removeAllListeners("message");
		next.ws.on("message", (raw) => take(String(raw)));
		if (old) setTimeout(() => old.close(1000), 1000);
	}
	await dial();
	const before = questions;
	const few = await Promise.all(Array.from({ length: 60 }, () => enter()));
	const all = async (type, n) => {
		for (const until = Date.now() + 20000; heardThere.filter((m) => m.type === type).length < n; await sleep(20)) assert.ok(Date.now() < until, `${heardThere.filter((m) => m.type === type).length} of ${n} ${type}`);
	};
	await all("attach", 60);
	const there = heardThere.map((m) => m.peer);
	assert.equal(new Set(there).size, 60, "Every guest once");
	for (let n = 0; n < 5; n++) {
		for (const guest of few) guest.send({ v: 1, type: "ping", id: `${String(n).padStart(8, "0")}-0000-4000-8000-000000000000` });
		await sleep(150);
	}
	await all("ping", 300);
	for (const peer of there) assert.deepEqual(heardThere.filter((m) => m.type === "ping" && m.peer === peer).map((m) => Number(m.id.slice(0, 8))), [0, 1, 2, 3, 4], "In order, nothing lost or doubled");
	tell({ v: 1, type: "batch", items: there.map((peer) => ({ v: 1, type: "deliver", peer, body: { v: 1, type: "app", n: "after" } })) });
	await Promise.all(few.map(async (guest) => assert.equal((await guest.next()).n, "after")));
	assert.ok(few.every((guest) => guest.ws.readyState === WebSocket.OPEN));
	assert.ok(perLine.every((one) => one.frames <= 10 && one.bytes <= 9000), JSON.stringify(perLine));
	// Another program with a line of its own does not take the room away.
	const stranger = await connect("host");
	stranger.send({ v: 1, type: "register", transport: "prefer-direct", room, device, line: { id: randomUUID(), bytes: 8000 } });
	assert.equal((await stranger.next()).code, "HOST_BUSY");
	// Nor can strangers who only know the code of the lobby keep its Host from changing the line.
	for (let n = 0; n < 12; n++) await connect("host");
	few[0].ws.close(1000);
	await all("detach", 1);
	console.log(JSON.stringify({ lines: perLine.length, framesPerLine: Math.max(...perLine.map((one) => one.frames)), bytesPerLine: Math.max(...perLine.map((one) => one.bytes)), questionsToDatabase: questions - before }));
	assert.ok(questions - before < 8, "A change of line must not ask the database");

	// Players whose provider freezes lines: every page changes its own, nothing is lost, doubled or out of order.
	const loads = [];
	globalThis.WebSocket = class extends WebSocket {
		constructor(url) {
			super(url, { origin });
			const load = { frames: 0, bytes: 0 };
			loads.push(load);
			sockets.add(this);
			this.on("error", () => {});
			this.on("message", (raw) => { load.frames++; load.bytes += raw.length; });
		}
	};
	const pages = await Promise.all(Array.from({ length: 20 }, async () => {
		const page = { got: [], closed: false, link: new ThinLine(`ws://127.0.0.1:${port}/room?room=${room}`) };
		page.link.onclose = () => { page.closed = true; };
		await new Promise((go) => { page.link.onopen = go; });
		const grant = new Promise((go) => { page.link.onmessage = ({ data }) => go(data); });
		page.link.send(JSON.stringify({ v: 1, type: "join", room, role: "player", name: "Thin", resume: false, proof: randomBytes(32).toString("hex"), line: page.link.line }));
		const token = await grant;
		page.link.onmessage = ({ data }) => page.got.push(JSON.parse(data));
		page.link.send(token);
		return page;
	}));
	await all("attach", 80);
	const thin = heardThere.filter((m) => m.type === "attach").slice(60);
	assert.ok(thin.every((m) => m.join.line === undefined), "A Host does not hear about the lines of its guests");
	const big = "Барабан ".repeat(1200), steps = 30;
	for (let n = 0; n < steps; n++) {
		const items = thin.map(({ peer }) => ({ v: 1, type: "deliver", peer, body: { v: 1, type: "app", n, text: n % 10 ? "я".repeat(300) : big } }));
		for (let at = 0; at < items.length; at += 4) tell({ v: 1, type: "batch", items: items.slice(at, at + 4) });
		for (const page of pages) page.link.send(JSON.stringify({ v: 1, type: "ping", id: `${String(n).padStart(8, "0")}-0000-4000-8000-00000000000f` }));
		await sleep(250);
	}
	for (const until = Date.now() + 15000; pages.some((page) => page.got.length < steps); await sleep(50)) assert.ok(Date.now() < until, `Frames: ${pages.map((page) => page.got.length)}`);
	for (const page of pages) {
		assert.deepEqual(page.got.map((m) => m.n), Array.from({ length: steps }, (_, n) => n));
		assert.ok(page.got.every((m) => m.text === (m.n % 10 ? "я".repeat(300) : big)));
		assert.equal(page.closed, false);
	}
	await all("ping", 300 + 20 * steps);
	for (const { peer } of thin) assert.deepEqual(heardThere.filter((m) => m.type === "ping" && m.peer === peer).map((m) => Number(m.id.slice(0, 8))), Array.from({ length: steps }, (_, n) => n));
	const heaviest = Math.max(...loads.map((load) => load.bytes)), longest = Math.max(...loads.map((load) => load.frames));
	console.log(JSON.stringify({ pages: pages.length, linesPerPage: loads.length / pages.length, framesPerLine: longest, bytesPerLine: heaviest, repeated }));
	assert.ok(heaviest < 10000 && longest <= 12, "A line must end before a provider freezes it");
	for (const page of pages) page.link.close();
	await all("detach", 21);
	console.log(`PASS: ${crowd} guests of one room play through the server; a Host before 0.7 is served as before`);
} finally {
	for (const ws of sockets) ws.terminate();
	proc.kill();
	await done;
	db.closeAllConnections();
	await new Promise((go) => db.close(go));
	await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
}

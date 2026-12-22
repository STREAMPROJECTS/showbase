// A whole round of the real Lotomal with a crowd: every guest has a direct WebRTC channel of its own, a card, and covers
// its numbers, as the page does. The Host process is the one that runs on the organizer's computer.
// node scripts/lotomal-load.mjs [guests] : 100 by default. Everything stays on this computer.
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { constants, cpus, freemem, setPriority } from "node:os";
import { PeerConnection, cleanup } from "node-datachannel";
import { WebSocket } from "ws";
import { sleep, stand } from "../tests/stand.mjs";

setPriority(constants.priority.PRIORITY_BELOW_NORMAL);
const n = Number(process.argv[2] ?? 100);
assert.ok(Number.isInteger(n) && n > 0 && n <= 990, "Expected 1–990 guests");
const barrels = 20;
const pause = Number(process.env.SHOWBASE_LOAD_INTERVAL_MS ?? 1000);
const percent = (list, q) => Math.round(list.toSorted((a, b) => a - b)[Math.ceil(q * list.length) - 1]);

/** The frames of the room app, put together again, over either kind of line. */
function reader(line) {
	const parts = new Map();
	const waits = new Set();
	const seen = [];
	line.asked = new Map();
	line.bytes = 0;
	line.on = () => {};
	line.receive = (data) => {
		line.bytes += Buffer.byteLength(data);
		let m = JSON.parse(data);
		if (m.type === "app-part") {
			const had = parts.get(m.id) ?? [];
			had[m.i] = m.s;
			parts.set(m.id, had);
			if (had.filter((s) => s !== undefined).length < m.n) return;
			parts.delete(m.id);
			m = JSON.parse(had.join(""));
		}
		const id = m.res ?? m.m?.requestId;
		if (id && line.asked.has(id)) {
			line.asked.get(id)(m);
			line.asked.delete(id);
		}
		line.on(m);
		for (const wait of waits) wait(m);
		if (!line.ready) seen.push(m);
	};
	line.until = (what, test) => {
		const old = seen.find(test);
		if (old) return Promise.resolve(old);
		return new Promise((resolve, reject) => {
			const wait = (m) => {
				if (!test(m)) return;
				clearTimeout(timer);
				waits.delete(wait);
				resolve(m);
			};
			const timer = setTimeout(() => { waits.delete(wait); reject(Error(`No answer: ${what}`)); }, 20000);
			waits.add(wait);
		});
	};
	line.command = (payload) => line.send({ v: 1, type: "command", room: line.room, id: randomUUID(), kind: "app", payload, expectedRevision: 0 });
	const ask = (id, what, send) => new Promise((resolve, reject) => {
		const timer = setTimeout(() => reject(Error(`No answer: ${what}`)), 20000);
		line.asked.set(id, (m) => { clearTimeout(timer); resolve(m); });
		send();
	});
	line.api = (payload) => {
		const id = randomUUID();
		return ask(id, payload.action, () => line.command({ op: "send", ch: "a", m: { type: "api", requestId: id, payload: { ...payload, commandId: randomUUID() } } })).then((r) => r.m);
	};
	line.http = (method, path, body) => {
		const id = randomBytes(6).toString("hex");
		return ask(id, path, () => line.command({ op: "http", id, method, path, ...(body ? { body: { ...body, commandId: randomUUID() } } : {}) }));
	};
	return line;
}

const lab = await stand({ SHOWBASE_GAME_ID: "lotomal", SHOWBASE_TRANSPORT: "direct-only", SHOWBASE_ACCEPT_IP_EXPOSURE: "yes", SHOWBASE_RTC_PEERS: "1000" });
const connections = new Set();
const local = [];
let retries = 0;
try {
	const relay = await lab.relay();
	const host = await lab.host(await lab.setup("lotomal-load"));
	await host.ready("room_online");

	async function organizer(link, role) {
		const url = new URL(link);
		const ws = new WebSocket(`${url.origin.replace("http:", "ws:")}/room`, { origin: url.origin });
		local.push(ws);
		await once(ws, "open");
		const line = reader({ room: host.code, send: (m) => ws.send(JSON.stringify(m)) });
		ws.on("message", (data) => line.receive(data.toString()));
		line.send({ v: 1, type: "join", room: host.code, role, proof: randomBytes(32).toString("hex"), resume: false, name: role, invite: url.hash.slice(1) });
		line.lobby = (await line.until("hello", (m) => m.hello)).hello.lobby;
		line.command({ op: "open", ch: "a" });
		line.ready = true;
		return line;
	}
	async function guest(i) {
		const proof = randomBytes(32).toString("hex");
		for (let attempt = 0; ; attempt++) {
			try {
				return await enter(i, proof);
			} catch (error) {
				if (attempt > 3) throw error;
				retries++;
				await sleep(/429/.test(error.message) ? 10000 : 500 + Math.random() * 500);
			}
		}
	}
	async function enter(i, proof) {
		const at = performance.now();
		const wire = await lab.wire();
		wire.send({ v: 1, type: "join", room: host.code, role: "player", proof, resume: false, name: `Гость ${i}`, rtc: true, delta: true });
		const grant = (await wire.next()).m;
		assert.equal(grant.type, "grant");
		wire.send(grant);
		const offer = (await wire.next()).m;
		assert.equal(offer.type, "rtc-offer");
		const pc = new PeerConnection("load", { iceServers: [], maxMessageSize: 16384 });
		connections.add(pc);
		let channel;
		const line = reader({ room: host.code, send: (m) => assert.ok(channel.sendMessage(JSON.stringify(m))) });
		pc.onDataChannel((dc) => {
			channel = dc;
			dc.onMessage((data) => {
				if (data.includes('"signaling-released"')) return wire.ws.close();
				line.receive(data);
			});
		});
		pc.onGatheringStateChange((state) => state === "complete" && wire.send({ v: 1, type: "signal", answer: pc.localDescription().sdp }));
		pc.setRemoteDescription(offer.sdp, "offer");
		try {
			const hello = await line.until("hello", (m) => m.hello);
			line.send({ v: 1, type: "release-signaling" });
			line.command({ op: "open", ch: "a" });
			const joined = await line.api({ action: "join_lobby", code: hello.hello.lobby.code });
			assert.notEqual(joined.type, "error", joined.message);
			line.ready = true;
			line.entry = performance.now() - at;
			return line;
		} catch (error) {
			wire.ws.close();
			pc.close();
			connections.delete(pc);
			throw error;
		}
	}
	const owner = await organizer(host.links.local_owner, "owner");
	const guests = [];
	const begun = performance.now();
	while (guests.length < n) {
		if (freemem() < 2 * 1024 ** 3) throw Error("Less than 2 GB of memory is free");
		guests.push(...(await Promise.all(Array.from({ length: Math.min(8, n - guests.length) }, (_, k) => guest(guests.length + k)))));
		await sleep(200);
	}
	const entered = (performance.now() - begun) / 1000;
	console.error(`${n} guests are in, ${Math.round(entered)} s, ${retries} came again`);
	const lobbyId = owner.lobby.id;
	const lag = [], marks = [], errors = [];
	let waitFor, left = 0;
	const drawn = new Set();
	for (const line of guests) {
		line.bytes = 0;
		line.card = undefined;
		line.on = ({ m }) => {
			if (!m) return;
			if (m.type === "error") errors.push(m.message);
			if (m.type === "number_drawn" && m.number === waitFor?.number && !waitFor.got.has(line)) {
				waitFor.got.add(line);
				lag.push(performance.now() - waitFor.at);
				if (!--left) waitFor.done();
			}
		};
	}
	const start = await host.stats();
	const startAt = performance.now();
	let dealt = 0, lastCard = 0;
	for (const line of guests) {
		const usual = line.on;
		line.on = (frame) => {
			if (frame.m?.type === "game_started") {
				dealt++;
				lastCard = performance.now() - startAt;
			}
			usual(frame);
		};
	}
	const started = await owner.api({ action: "start_game", lobbyId });
	assert.notEqual(started.type, "error", started.message);
	for (let i = 0; i < 300 && dealt < n; i++) await sleep(100);
	assert.equal(dealt, n);
	const cards = await host.stats();
	console.error(`${n} cards in ${Math.round(lastCard)} ms`);
	// The card comes with the player's own state, as after a refresh of the page.
	await Promise.all(guests.map(async (line) => {
		const state = await line.api({ action: "get_state", lobbyId });
		line.card = (state.card ?? []).flat().filter(Boolean);
		assert.equal(line.card?.length, 15, JSON.stringify(state).slice(0, 300));
	}));
	console.error("everybody has read the own state");
	const order = Array.from({ length: 90 }, (_, i) => i + 1).toSorted(() => Math.random() - 0.5).slice(0, barrels);
	const before = await host.stats(), at = performance.now();
	let rss = before.rss;
	for (const [i, number] of order.entries()) {
		left = guests.length;
		await new Promise((done, fail) => {
			const timer = setTimeout(() => fail(Error(`Barrel ${number} has not reached ${left} guests`)), 20000);
			waitFor = { number, got: new Set(), at: performance.now(), done: () => { clearTimeout(timer); done(); } };
			owner.http("POST", "/api/loto", { action: "draw_number", number, lobbyId }).then((r) => { if (r.status !== 200 || r.body.type === "error") fail(Error(JSON.stringify(r.body))); }, fail);
		});
		drawn.add(number);
		// Everybody who has the number covers it within a second, as people do.
		await Promise.all(guests.filter((line) => line.card.includes(number)).map(async (line) => {
			await sleep(Math.random() * 600);
			const from = performance.now();
			const answer = await line.api({ action: "mark_cell", lobbyId, number });
			assert.notEqual(answer.type, "error", answer.message);
			marks.push(performance.now() - from);
		}));
		rss = Math.max(rss, (await host.stats()).rss);
		await sleep(Math.max(0, at + (i + 1) * pause - performance.now()));
	}
	const end = await host.stats(), seconds = (performance.now() - at) / 1000;
	assert.equal(end.rtc.ready, n);
	assert.deepEqual(errors, []);
	console.log(JSON.stringify({
		cpu: cpus()[0].model.trim(), guests: n, entrySeconds: Math.round(entered), entryP95: percent(guests.map((g) => g.entry), 0.95), retries,
		barrels, seconds: Math.round(seconds), deliveries: lag.length, barrelP50: percent(lag, 0.5), barrelP95: percent(lag, 0.95), barrelMax: percent(lag, 1),
		marks: marks.length, markP50: percent(marks, 0.5), markP95: percent(marks, 0.95), hostCPU: Math.round((end.cpu.user + end.cpu.system - before.cpu.user - before.cpu.system) / (seconds * 10000)),
		cardsMs: Math.round(lastCard), cardsMB: Number(((cards.rtc.tx - start.rtc.tx) / 1048576).toFixed(1)), cardsCPUms: Math.round((cards.cpu.user + cards.cpu.system - start.cpu.user - start.cpu.system) / 1000),
		statesMB: Number(((before.rtc.tx - cards.rtc.tx) / 1048576).toFixed(1)), statesCPUms: Math.round((before.cpu.user + before.cpu.system - cards.cpu.user - cards.cpu.system) / 1000), hostMB: Math.round(rss / 1048576),
		outMbps: Number(((end.rtc.tx - before.rtc.tx) * 8 / seconds / 1e6).toFixed(2)), outPerBarrelKB: Math.round((end.rtc.tx - before.rtc.tx) / barrels / 1024), sockets: (await relay.stats()).sockets,
	}));
} finally {
	for (const ws of local) ws.terminate();
	await lab.close();
	for (const pc of connections) pc.close();
	cleanup();
}

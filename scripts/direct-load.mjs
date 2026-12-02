import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { cpus, freemem } from "node:os";
import { once } from "node:events";
import { WebSocket } from "ws";
import { PeerConnection, cleanup } from "node-datachannel";
import { stand, sleep } from "../tests/stand.mjs";
import { readReply } from "../dist/apps/web/frames.js";

const intervalMs = Number(process.env.SHOWBASE_LOAD_INTERVAL_MS ?? 500);
if (!Number.isInteger(intervalMs) || intervalMs < 100 || intervalMs > 2000)
	throw Error("Expected a local sample interval of 100–2000ms");
async function run() {
	const s = await stand({
		SHOWBASE_TRANSPORT: "direct-only",
		SHOWBASE_ACCEPT_IP_EXPOSURE: "yes",
		SHOWBASE_RTC_PEERS: "1000",
	});
	const connections = [],
		users = [];
	let admin;
	try {
		const dev = await s.setup("direct-load"),
			relay = await s.relay(),
			h = await s.host(dev);
		await h.ready("room_online");
		const local = new URL(h.links.local_owner);
		admin = new WebSocket(`${local.origin.replace("http:", "ws:")}/room`, {
			origin: local.origin,
		});
		await once(admin, "open");
		admin.send(
			JSON.stringify({
				v: 1,
				type: "join",
				room: h.code,
				role: "owner",
				proof: randomBytes(32).toString("hex"),
				resume: false,
				name: "Owner",
				invite: local.hash.slice(1),
			}),
		);
		await once(admin, "message");
		admin.send(
			JSON.stringify({
				v: 1,
				type: "command",
				room: h.code,
				expectedRevision: 0,
				id: randomUUID(),
				kind: "start",
				payload: {},
			}),
		);
		await once(admin, "message");
		let score = 0;
		const percent = (list, q) =>
			list.toSorted((a, b) => a - b)[Math.ceil(q * list.length) - 1];
		async function player() {
			const wire = await s.wire();
			wire.send({
				v: 1,
				type: "join",
				room: h.code,
				role: "player",
				proof: randomBytes(32).toString("hex"),
				resume: false,
				name: "Load",
				rtc: true,
				delta: true,
			});
			const grant = (await wire.next()).m;
			assert.equal(grant.type, "grant");
			wire.send(grant);
			const offer = (await wire.next()).m;
			assert.equal(offer.type, "rtc-offer");
			const pc = new PeerConnection("load", {
				iceServers: [],
				maxMessageSize: 16384,
			});
			connections.push(pc);
			let dc, last, waiter;
			const queue = [];
			const user = {
				send(value) {
					assert.ok(dc.sendMessage(JSON.stringify(value)));
				},
				next() {
					if (queue.length) return queue.shift();
					return new Promise((resolve, reject) => {
						const timer = setTimeout(() => {
							waiter = undefined;
							reject(Error("RTC frame timeout"));
						}, 12000);
						waiter = (value) => {
							clearTimeout(timer);
							waiter = undefined;
							resolve(value);
						};
					});
				},
			};
			pc.onDataChannel((channel) => {
				dc = channel;
				channel.onMessage((data) => {
					const wire = JSON.parse(data);
					if (wire.type === "path") {
						assert.equal(wire.path, "direct");
						return;
					}
					const m = readReply(data, last);
					if (m.type === "snapshot") last = m;
					const event = {
						m,
						wire: wire.type,
						bytes: Buffer.byteLength(data),
						time: performance.now(),
					};
					if (waiter) waiter(event);
					else queue.push(event);
				});
			});
			pc.onGatheringStateChange((state) => {
				if (state === "complete")
					wire.send({
						v: 1,
						type: "signal",
						answer: pc.localDescription().sdp,
					});
			});
			pc.setRemoteDescription(offer.sdp, "offer");
			const first = await user.next();
			assert.equal(first.m.view.score, score);
			return user;
		}
		for (const n of [100, 500, 1000]) {
			const setup = await relay.stats();
			const previousCount = users.length;
			const setupStart = performance.now();
			while (users.length < n) {
				if (freemem() < 2 * 1024 ** 3)
					throw Error("Insufficient free memory for next batch");
				users.push(
					...(await Promise.all(
						Array.from({ length: Math.min(8, n - users.length) }, player),
					)),
				);
				// Pace the loopback run so that negotiations can complete between batches.
				await sleep(300);
			}
			const setupSeconds = (performance.now() - setupStart) / 1000;
			const baseline = await h.stats(),
				central = await relay.stats(),
				start = performance.now(),
				lag = [];
			let rss = baseline.rss,
				changes = 0,
				updateBytes = 0,
				fullBytes = 0;
			for (let t = 0; t < 20; t++) {
				const at = performance.now(),
					id = randomUUID(),
					actor = users[t % n];
				actor.send({
					v: 1,
					type: "command",
					expectedRevision: score + 1,
					id,
					room: h.code,
					kind: "increment",
					payload: {},
				});
				const ack = await actor.next();
				assert.equal(ack.m.type, "ack");
				assert.equal(ack.m.id, id);
				score++;
				await Promise.all(
					users.map(async (u) => {
						const e = await u.next();
						assert.equal(e.m.view.score, score);
						assert.equal(e.m.revision, score + 1);
						lag.push(e.time - at);
						if (e.wire === "delta") changes++;
						updateBytes += e.bytes;
						fullBytes += Buffer.byteLength(JSON.stringify(e.m));
					}),
				);
				await Promise.all(
					users
						.filter((_, i) => i % 8 === t % 8)
						.map(async (u) => {
							const id = randomUUID();
							u.send({ v: 1, type: "ping", id });
							assert.equal((await u.next()).m.id, id);
						}),
				);
				rss = Math.max(rss, (await h.stats()).rss);
				await sleep(
					Math.max(0, start + (t + 1) * intervalMs - performance.now()),
				);
			}
			const end = await h.stats(),
				other = await relay.stats(),
				ms = performance.now() - start;
			assert.equal(changes, 20 * n);
			assert.equal(end.rtc.ready, n);
			assert.equal(other.outFrames, central.outFrames);
			assert.equal(other.inFrames, central.inFrames);
			console.log(
				JSON.stringify({
					cpu: cpus()[0].model,
					n,
					ms,
					intervalMs,
					admitted: n - previousCount,
					admissionsPerSecond: (n - previousCount) / setupSeconds,
					controlSockets: central.sockets,
					deliveries: lag.length,
					deltas: changes,
					p50: percent(lag, 0.5),
					p95: percent(lag, 0.95),
					p99: percent(lag, 0.99),
					hostCPU:
						(100 *
							(end.cpu.user +
								end.cpu.system -
								baseline.cpu.user -
								baseline.cpu.system)) /
						(ms * 1000),
					hostMiB: rss / 2 ** 20,
					tx: end.rtc.tx - baseline.rtc.tx,
					rx: end.rtc.rx - baseline.rtc.rx,
					updateBytes,
					fullBytes,
					setupTcpOut: central.tcpOut - setup.tcpOut,
					setupTcpIn: central.tcpIn - setup.tcpIn,
					centralTcpOut: other.tcpOut - central.tcpOut,
					centralTcpIn: other.tcpIn - central.tcpIn,
					centralAppFrames: other.outFrames - central.outFrames,
				}),
			);
		}
	} finally {
		admin?.terminate();
		await s.close();
		for (const pc of connections) pc.close();
		cleanup();
	}
}
await run();

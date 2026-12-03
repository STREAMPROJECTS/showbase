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
	const connections = new Set(),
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
		let iceRetries = 0,
			capacityRetries = 0,
			phase = "setup",
			target = 0,
			completedInPhase = 0;
		async function admission() {
			const deadline = Date.now() + 45000;
			for (;;) {
				try {
					return await s.wire();
				} catch (error) {
					if (!/response: 429/.test(error.message) || Date.now() > deadline)
						throw error;
					capacityRetries++;
					await sleep(10000 + Math.random() * 500);
				}
			}
		}
		async function player(previous) {
			const proof = previous?.proof ?? randomBytes(32).toString("hex");
			for (let attempt = 0; ; attempt++) {
				try {
					return await negotiate(previous, proof);
				} catch (error) {
					if (!error.message.startsWith("RTC timeout:") || attempt >= 2)
						throw error;
					iceRetries++;
					console.log(error.message + " (retry with same identity)");
					await sleep(250 + Math.random() * 750);
				}
			}
		}
		async function negotiate(previous, proof) {
			const wire = await admission();
			wire.send({
				v: 1,
				type: "join",
				room: h.code,
				role: "player",
				proof,
				resume: Boolean(previous),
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
			connections.add(pc);
			let dc,
				last,
				waiter,
				lastType = "offer";
			const queue = [];
			const user = {
				proof,
				close: () => {
					pc.close();
					connections.delete(pc);
				},
				send(value) {
					assert.ok(dc.sendMessage(JSON.stringify(value)));
				},
				next() {
					if (queue.length) return queue.shift();
					return new Promise((resolve, reject) => {
						const timer = setTimeout(() => {
							waiter = undefined;
							reject(
								Error(
									`RTC timeout: phase=${phase}, target=${target}, complete=${completedInPhase}, peer=${pc.state()}, last=${lastType}`,
								),
							);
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
					const frame = JSON.parse(data);
					lastType = frame.type;
					if (frame.type === "path") {
						assert.equal(frame.path, "direct");
						assert.equal(frame.releaseSignaling, true);
						return;
					}
					if (frame.type === "signaling-released") {
						wire.ws.close();
						return;
					}
					const m = readReply(data, last);
					if (m.type === "snapshot") last = m;
					const event = {
						m,
						wire: frame.type,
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
			let first;
			try {
				first = await user.next();
			} catch (error) {
				wire.ws.close();
				user.close();
				throw error;
			}
			assert.equal(first.m.view.score, score);
			user.personal = first.m.view.personal;
			if (previous) assert.equal(user.personal, previous.personal);
			const closed = once(wire.ws, "close", {
				signal: AbortSignal.timeout(10000),
			});
			user.send({ v: 1, type: "release-signaling" });
			await closed;
			completedInPhase++;
			return user;
		}
		for (const n of [100, 500, 1000]) {
			target = n;
			phase = "admission";
			completedInPhase = users.length;
			const setup = await relay.stats();
			const previousCount = users.length;
			const setupStart = performance.now();
			while (users.length < n) {
				if (freemem() < 2 * 1024 ** 3)
					throw Error("Insufficient free memory for next batch");
				users.push(
					...(await Promise.all(
						Array.from({ length: Math.min(8, n - users.length) }, () =>
							player(),
						),
					)),
				);
				// Pace the loopback run so that negotiations can complete between batches.
				await sleep(300);
			}
			const setupSeconds = (performance.now() - setupStart) / 1000;
			phase = "resume";
			completedInPhase = 0;
			const resumeStart = performance.now();
			for (const user of users) user.close();
			const deadline = Date.now() + 20000;
			while ((await h.stats()).rtc.ready !== 0 && Date.now() < deadline)
				await sleep(50);
			assert.equal((await h.stats()).rtc.ready, 0);
			for (let i = 0; i < users.length; i += 8) {
				const restored = await Promise.all(
					users.slice(i, i + 8).map((prior) => player(prior)),
				);
				users.splice(i, restored.length, ...restored);
				await sleep(300);
			}
			phase = "game";
			const recoverySeconds = (performance.now() - resumeStart) / 1000;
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
			assert.equal(central.sockets, 1);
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
					resumed: n,
					recoverySeconds,
					capacityRetries,
					iceRetries,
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

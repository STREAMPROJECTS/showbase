import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { cpus, release } from "node:os";
import { stand, sleep } from "../tests/stand.mjs";

const price = Number(process.env.SHOWBASE_USD_PER_GB ?? 0.1);
if (!Number.isFinite(price) || price < 0)
	throw Error("Invalid marginal egress price");
const fixedMonthly = Number(process.env.SHOWBASE_FIXED_USD_MONTH ?? 5);
const roomHours = Number(process.env.SHOWBASE_ROOM_HOURS_MONTH ?? 100);
if (
	!Number.isFinite(fixedMonthly) ||
	fixedMonthly < 0 ||
	!Number.isFinite(roomHours) ||
	roomHours <= 0
)
	throw Error("Invalid monthly cost or room hours");
const pct = (values, q) =>
	[...values].sort((a, b) => a - b)[Math.ceil(q * values.length) - 1];
const cpu = (a, b, ms) =>
	(100 * (b.cpu.user + b.cpu.system - (a.cpu.user + a.cpu.system))) /
	(ms * 1000);
async function measure(n) {
	const s = await stand();
	try {
		const dev = await s.setup("load"),
			relay = await s.relay(),
			h = await s.host(dev);
		await h.ready("room_online");
		const clients = [],
			rtt = [],
			latencies = [];
		const initial = await relay.stats();
		const owner = await s.enter(h, "owner");
		for (let i = 0; i < n; i += 10)
			clients.push(
				...(await Promise.all(
					Array.from({ length: Math.min(10, n - i) }, () => s.enter(h)),
				)),
			);
		const mk = (kind, rev) => ({
			v: 1,
			type: "command",
			room: h.code,
			id: randomUUID(),
			kind,
			payload: {},
			expectedRevision: rev,
		});
		owner.send(mk("start", 0));
		assert.equal((await owner.next()).m.type, "ack");
		await owner.next();
		await Promise.all(
			clients.map(async (c) => assert.equal((await c.next()).m.revision, 1)),
		);
		const recovery = performance.now();
		const reconnects = Math.max(1, Math.floor(n / 10));
		for (let i = 0; i < reconnects; i++) {
			const old = clients[i];
			old.ws.close();
			clients[i] = await s.enter(h, "player", old.req);
			assert.equal(clients[i].snap.view.personal, old.snap.view.personal);
		}
		const recoveryMs = performance.now() - recovery;
		const before = await relay.stats(),
			hostBefore = await h.stats();
		let hostPeak = hostBefore.rss,
			relayPeak = before.rss;
		const start = performance.now();
		let id = 0;
		for (let tick = 0; tick < 20; tick++) {
			const actor = clients[tick % n];
			const at = performance.now(),
				command = mk("increment", tick + 1);
			actor.send(command);
			const ack = (await actor.next()).m;
			assert.equal(ack.type, "ack");
			assert.equal(ack.id, command.id);
			await Promise.all(
				[...clients, owner].map(async (c) => {
					const event = await c.next();
					assert.equal(event.m.type, "snapshot");
					assert.equal(event.m.view.score, tick + 1);
					assert.equal(event.m.revision, tick + 2);
					latencies.push(event.time - at);
				}),
			);
			id = tick + 1;
			if (tick % 8 === 0) {
				await Promise.all(
					[...clients, owner].map(async (c) => {
						const at = performance.now(),
							id = randomUUID();
						c.send({ v: 1, type: "ping", id });
						const p = await c.next();
						assert.equal(p.m.id, id);
						rtt.push(p.time - at);
					}),
				);
			}
			if (tick % 2 === 0) {
				const [hStats, rStats] = await Promise.all([h.stats(), relay.stats()]);
				hostPeak = Math.max(hostPeak, hStats.rss);
				relayPeak = Math.max(relayPeak, rStats.rss);
			}
			await sleep(Math.max(0, start + (tick + 1) * 500 - performance.now()));
		}
		const ms = performance.now() - start,
			after = await relay.stats(),
			hostAfter = await h.stats();
		return {
			n,
			commands: id,
			durationMs: Math.round(ms),
			updates: n * 20 + 20,
			p50: pct(latencies, 0.5),
			p95: pct(latencies, 0.95),
			p99: pct(latencies, 0.99),
			pingP95: pct(rtt, 0.95),
			inbound: after.inBytes - before.inBytes,
			outbound: after.outBytes - before.outBytes,
			outFrames: after.outFrames - before.outFrames,
			setupOut: before.outBytes - initial.outBytes,
			reconnects,
			recoveryMs,
			hostCpuPct: cpu(hostBefore, hostAfter, ms),
			relayCpuPct: cpu(before, after, ms),
			hostPeak,
			relayPeak,
			tcpIn: after.tcpIn - before.tcpIn,
			tcpOut: after.tcpOut - before.tcpOut,
			outGBPerHour: ((after.tcpOut - before.tcpOut) * 3600000) / ms / 1e9,
		};
	} finally {
		await s.close();
	}
}
const small = await measure(2),
	large = await measure(100);
const rows = [100, 500, 1000].map((n) => {
	const gb =
		large.outGBPerHour +
		((n - 100) * (large.outGBPerHour - small.outGBPerHour)) / 98;
	return {
		players: n,
		gbPerHour: gb,
		egressUsdPerHour: gb * price,
		totalUsdPerHour: fixedMonthly / roomHours + gb * price,
	};
});
console.log(
	JSON.stringify(
		{
			hardware: cpus()[0].model,
			platform: process.platform,
			os: release(),
			node: process.version,
			price,
			fixedMonthly,
			roomHours,
			small,
			large,
			rows,
		},
		null,
		2,
	),
);
assert.ok(large.p95 <= 300, "100-session local p95 exceeded 300ms");

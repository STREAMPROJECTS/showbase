import { afterEach, beforeEach, expect, test, vi } from "vitest";
// @ts-expect-error: plain modules without types
import { PilotRoom } from "../deploy/cloudflare/worker.mjs";

// The room on the server around its timer, without the Workers runtime (scripts/worker-capacity.mjs runs the real one).
function room(answer: () => Response | Promise<Response>) {
	let state: Record<string, unknown> = { isHost: true, ready: true, room: "1234ABCD", fingerprint: "f", peer: "p", game: "lotomal", checkedAt: Date.now(), validUntil: Date.now() + 50000, connectedAt: Date.now() };
	const host = {
		readyState: 1,
		closed: "",
		deserializeAttachment: () => structuredClone(state),
		serializeAttachment: (next: Record<string, unknown>) => { state = structuredClone(next); },
		close(_code: number, reason = "") { this.closed ||= reason; },
	};
	let alarm = 0;
	const asked = vi.fn(answer);
	vi.stubGlobal("fetch", asked);
	vi.stubGlobal("WebSocketRequestResponsePair", class {});
	const it = new PilotRoom(
		{
			setWebSocketAutoResponse() {},
			getWebSockets: (tag?: string) => (tag === "peer" ? [] : [host]),
			getWebSocketAutoResponseTimestamp: () => new Date(),
			storage: { setAlarm: async (at: number) => { alarm = at - Date.now(); } },
			waitUntil() {},
		},
		{ SUPABASE_URL: "https://database.invalid", SUPABASE_PUBLISHABLE_KEY: "fixture", GATEWAY_SECRET: "fixture" },
	);
	return { it, host, asked, next: () => alarm, valid: () => Number(state.validUntil) - Date.now() };
}
beforeEach(() => { vi.useFakeTimers({ toFake: ["Date"] }); });
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

test("a quiet room asks the database twice a minute and keeps its place in the catalog", async () => {
	const r = room(() => Response.json(true));
	await r.it.alarm();
	expect(r.next()).toBe(30000);
	// The listing lives 45 seconds in the database.
	expect(r.next()).toBeLessThan(45000 - 10000);
	expect(r.valid()).toBeGreaterThan(r.next());
	expect(r.host.closed).toBe("");
});
test("a database that does not answer does not end the evening, but not forever", async () => {
	const answers = [() => new Response("", { status: 503 }), () => { throw Error("timeout"); }, () => new Response("", { status: 429 })];
	let n = 0;
	const r = room(() => (answers[n++ % 3] as () => Response)());
	const started = Date.now();
	while (!r.host.closed && Date.now() - started < 3600000) {
		await r.it.alarm();
		if (r.host.closed) break;
		expect(r.next()).toBe(10000);
		expect(r.valid()).toBeGreaterThan(r.next());
		vi.setSystemTime(Date.now() + r.next());
	}
	expect(Date.now() - started).toBeGreaterThanOrEqual(600000);
	expect(Date.now() - started).toBeLessThan(620000);
	expect(r.host.closed).toBe("DEVICE_UNAVAILABLE");
});
test("a refusal of the database closes the room at once", async () => {
	const r = room(() => Response.json(false));
	await r.it.alarm();
	expect(r.host.closed).toBe("DEVICE_UNAVAILABLE");
});

/** A room with nobody in it yet. The database answers when the test says so. */
function empty() {
	const sockets: ReturnType<typeof line>[] = [];
	function line(tag: "host" | "peer", peer: string) {
		let state: Record<string, unknown> = { isHost: tag === "host", peer, room: "1234ABCD", ready: false, count: 0, since: Date.now() };
		return {
			tag, peer, readyState: 1, closed: 0, got: [] as Record<string, unknown>[], alive: undefined as Date | undefined,
			deserializeAttachment: () => structuredClone(state),
			serializeAttachment(next: Record<string, unknown>) { state = structuredClone(next); },
			send(text: string) { this.got.push(JSON.parse(text)); },
			close(code: number) { this.closed ||= code; this.readyState = 3; },
		};
	}
	vi.stubGlobal("WebSocketRequestResponsePair", class {});
	const answers: ((r: Response) => void)[] = [];
	vi.stubGlobal("fetch", () => new Promise<Response>((done) => answers.push(done)));
	const wake = () => new PilotRoom(
		{
			setWebSocketAutoResponse() {},
			getWebSockets: (tag?: string) => sockets.filter((s) => s.readyState === 1 && (!tag || s.tag === tag || s.peer === tag)),
			getWebSocketAutoResponseTimestamp: (s: { alive?: Date }) => s.alive ?? new Date(),
			storage: { setAlarm: async () => {} },
			waitUntil() {},
		},
		{ SUPABASE_URL: "https://database.invalid", SUPABASE_PUBLISHABLE_KEY: "fixture", GATEWAY_SECRET: "fixture" },
	);
	const it = wake();
	/** A quiet room is put to sleep: its sockets stay, its memory does not. */
	const sleep = () => Object.assign(it, wake());
	const enter = (tag: "host" | "peer", peer: string) => {
		const socket = line(tag, peer);
		sockets.push(socket);
		it.pending.set(peer, { timer: undefined });
		return socket;
	};
	const guest = async (peer: string, more: Record<string, unknown> = {}) => {
		const socket = enter("peer", peer);
		await it.webSocketMessage(socket, JSON.stringify({ v: 1, type: "join", room: "1234ABCD", role: "player", name: "Аня", proof: "a".repeat(64), resume: false, ...more }));
		const token = socket.got[0]?.token;
		if (token) await it.webSocketMessage(socket, JSON.stringify({ v: 1, type: "grant", token }));
		return socket;
	};
	const yes = async () => {
		await vi.waitFor(() => expect(answers.length).toBeGreaterThan(0));
		answers.shift()?.(Response.json(true));
	};
	const host = enter("host", "h");
	const register = (transport?: string) => it.webSocketMessage(host, JSON.stringify({ v: 1, type: "register", device: "d".repeat(64), room: "1234ABCD", ...(transport ? { transport } : {}) }));
	const say = (socket: ReturnType<typeof line>, frame: unknown) => it.webSocketMessage(socket, JSON.stringify(frame));
	/** A Host behind a provider that freezes lines, with its first line in place. */
	const short = async (game?: string) => {
		const hello = { v: 1, type: "register", device: "d".repeat(64), room: "1234ABCD", transport: "prefer-direct", line: { id: "00000000-0000-4000-8000-000000000001", bytes: 8000 }, ...(game ? { listing: { gameId: game } } : {}) };
		const registering = say(host, hello);
		await yes();
		await yes();
		await registering;
		return async (peer: string) => {
			const next = enter("host", peer);
			await say(next, hello);
			return next;
		};
	};
	return { it, host, register, guest, yes, answers, say, short, sleep, enter };
}
const pinged = (socket: { got: Record<string, unknown>[] }) =>
	socket.got.flatMap((m) => (m.type === "batch" ? (m.items as Record<string, unknown>[]) : [m])).filter((m) => m.type === "ping").map((m) => Number(String(m.id).slice(0, 8)));
const ping = (n: number) => ({ v: 1, type: "ping", id: `${String(n).padStart(8, "0")}-0000-4000-8000-000000000000` });
const deliver = (peer: string, n: number) => ({ v: 1, type: "deliver", peer, body: { v: 1, type: "pong", id: ping(n).id } });
test("a guest who is faster than the database does not reach a Host that is still registering", async () => {
	const { host, register, guest, yes, answers } = empty();
	const registering = register("prefer-direct");
	await yes();
	// The second question, about the lease, is still on its way.
	await vi.waitFor(() => expect(answers).toHaveLength(1));
	const early = await guest("early");
	expect(early.got).toEqual([{ v: 1, type: "reject", code: "HOST_OFFLINE" }]);
	expect(host.got).toEqual([]);
	await yes();
	await registering;
	expect(host.got).toMatchObject([{ type: "registered", room: "1234ABCD" }]);
	const late = await guest("late");
	expect(late.closed).toBe(0);
	expect(host.got.at(-1)).toMatchObject({ type: "attach", peer: "late" });
	expect(host.closed).toBe(0);
});
test("only a Host that knows the word hears that a guest's line freezes", async () => {
	// Older programs check every word of a guest and would close their whole room on an unknown one.
	for (const [transport, heard] of [["prefer-direct", true], ["direct-only", undefined]] as const) {
		const { host, register, guest, yes } = empty();
		const registering = register(transport);
		await yes();
		await yes();
		await registering;
		await guest("frozen", { rtc: true, quiet: true });
		const join = host.got.at(-1)?.join as Record<string, unknown>;
		expect(join.rtc).toBe(true);
		expect(join.quiet).toBe(heard);
	}
});
test("the next line of a Host repeats what was lost on the old one, in both directions, and nothing twice", async () => {
	const { host, guest, say, short } = empty();
	const dial = await short();
	const player = await guest("00000000-0000-4000-8000-0000000000aa");
	for (const n of [1, 2, 3]) await say(player, ping(n));
	await say(host, deliver(player.peer, 1));
	const next = await dial("next");
	expect(next.got).toMatchObject([{ type: "registered", got: 1 }]);
	// The old line carries the game until the Host has answered: one more frame arrives there, the third is lost.
	await say(host, deliver(player.peer, 2));
	await say(player, ping(4));
	expect(pinged(host)).toEqual([1, 2, 3, 4]);
	// The Host has read the guest itself and two pings.
	await say(next, { v: 1, type: "take", got: 3 });
	await say(host, deliver(player.peer, 99));
	for (const n of [2, 3]) await say(next, deliver(player.peer, n));
	expect(next.got[1]).toEqual({ v: 1, type: "taken" });
	expect(pinged(next)).toEqual([3, 4]);
	expect(player.got.filter((m) => m.type === "pong").map((m) => Number(String(m.id).slice(0, 8)))).toEqual([1, 2, 3]);
	await say(player, ping(5));
	expect(pinged(next)).toEqual([3, 4, 5]);
	expect([player.closed, next.closed]).toEqual([0, 0]);
});
test("the end of a frozen line, reported late, takes nothing from the Host that came back", async () => {
	const { it, host, register, guest, yes, say, enter } = empty();
	host.alive = new Date();
	const first = register("prefer-direct");
	await yes();
	await yes();
	await first;
	vi.setSystemTime(Date.now() + 21000);
	const hello = { v: 1, type: "register", device: "d".repeat(64), room: "1234ABCD", transport: "prefer-direct", line: { id: "00000000-0000-4000-8000-000000000002", bytes: 8000 } };
	const back = enter("host", "back");
	const registering = say(back, hello);
	await yes();
	await yes();
	await registering;
	const peers = ["aa", "ab", "ac"].map((end) => `00000000-0000-4000-8000-0000000000${end}`);
	for (const peer of peers) await guest(peer);
	it.webSocketClose(host);
	const next = enter("host", "next");
	await say(next, hello);
	// The Host has read only "registered": the three guests reach it over the next line.
	await say(next, { v: 1, type: "take", got: 0 });
	expect(next.closed).toBe(0);
	const seated = next.got.flatMap((m) => (m.type === "batch" ? (m.items as Record<string, unknown>[]) : [m])).filter((m) => m.type === "attach").map((m) => m.peer);
	expect(seated).toEqual(peers);
});
test("a next line that breaks before the Host has answered changes nothing", async () => {
	const { it, host, guest, say, short } = empty();
	const dial = await short();
	const player = await guest("00000000-0000-4000-8000-0000000000aa");
	const broken = await dial("broken");
	broken.readyState = 3;
	it.webSocketClose(broken);
	await say(player, ping(1));
	await say(host, deliver(player.peer, 1));
	expect(pinged(host)).toEqual([1]);
	const next = await dial("next");
	await say(next, { v: 1, type: "take", got: 2 });
	host.readyState = 3;
	it.webSocketClose(host);
	await say(player, ping(2));
	expect(pinged(next)).toEqual([2]);
	expect(player.closed).toBe(0);
});
test("the Host changes its line while the database is being asked: the answer belongs to the new one", async () => {
	for (const answer of [true, undefined]) {
		const { it, guest, say, short, answers } = empty();
		const dial = await short();
		const player = await guest("00000000-0000-4000-8000-0000000000aa");
		vi.setSystemTime(Date.now() + 30000);
		const asking = it.alarm();
		await vi.waitFor(() => expect(answers).toHaveLength(1));
		const next = await dial("next");
		await say(next, { v: 1, type: "take", got: 1 });
		answers.shift()?.(answer ? Response.json(true) : new Response("", { status: 503 }));
		await asking;
		// The old word was good for twenty seconds more.
		vi.setSystemTime(Date.now() + 25000);
		await say(next, deliver(player.peer, 1));
		expect(next.closed).toBe(0);
		expect(player.got.at(-1)?.type).toBe("pong");
		vi.setSystemTime(Date.now() - 55000);
	}
});
test("a lobby hidden during the change of a line stays hidden", async () => {
	const { host, yes, say, short } = empty();
	const dial = await short("lotomal");
	const next = await dial("next");
	const hiding = say(host, { v: 1, type: "visibility", listing: null });
	await say(next, { v: 1, type: "take", got: 0 });
	await yes();
	await hiding;
	expect(next.deserializeAttachment().game).toBeUndefined();
	expect(next.deserializeAttachment().retired).toBe(false);
});
test("a message that is too big for the Host ends the line of the guest who sent it, not the room", async () => {
	const { host, register, guest, yes, say } = empty();
	const registering = register("prefer-direct");
	await yes();
	await yes();
	await registering;
	const player = await guest("00000000-0000-4000-8000-0000000000aa");
	const command = (size: number) => ({ v: 1, type: "command", id: ping(1).id, room: "1234ABCD", kind: "move", payload: { text: "x".repeat(size) }, expectedRevision: 0 });
	await say(player, command(16000));
	expect(host.got.at(-1)?.type).toBe("dispatch");
	await say(player, command(16384 - JSON.stringify(command(0)).length));
	expect(player.got.at(-1)).toEqual({ v: 1, type: "reject", code: "INVALID_PAYLOAD" });
	expect(host.closed).toBe(0);
	expect(JSON.stringify(host.got.at(-1)).length).toBeLessThanOrEqual(16384);
});
test("a room that has slept goes on over the next line of its Host", async () => {
	for (const burst of [1, 12]) {
		const { host, guest, say, short, sleep } = empty();
		const dial = await short();
		const player = await guest("00000000-0000-4000-8000-0000000000aa");
		await say(player, ping(0));
		sleep();
		const next = await dial("next");
		// The Host has read the guest and one ping; the others are on their way while it answers on the new line.
		for (let n = 1; n <= burst; n++) await say(player, ping(n));
		await say(next, { v: 1, type: "take", got: 2 });
		expect(player.closed).toBe(0);
		expect(pinged(host)[0]).toBe(0);
		expect(pinged(next)).toEqual(Array.from({ length: burst }, (_, n) => n + 1));
	}
});
test("two changes in a row: what was read twice ago is not read again", async () => {
	const { host, guest, say, short } = empty();
	const dial = await short();
	const player = await guest("00000000-0000-4000-8000-0000000000aa");
	const first = await dial("first");
	// This one arrives between the two steps, so the Host is going to repeat it.
	await say(host, deliver(player.peer, 1));
	await say(first, { v: 1, type: "take", got: 1 });
	// The repetition is late, and the next line is here already.
	const second = await dial("second");
	expect(second.got[0]).toMatchObject({ type: "registered", got: 0 });
	await say(second, { v: 1, type: "take", got: 0 });
	for (const n of [1, 2]) await say(second, deliver(player.peer, n));
	expect(player.got.filter((m) => m.type === "pong").map((m) => Number(String(m.id).slice(0, 8)))).toEqual([1, 2]);
});

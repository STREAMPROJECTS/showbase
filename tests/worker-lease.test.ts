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

test("a guest who is faster than the database does not reach a Host that is still registering", async () => {
	const sockets: ReturnType<typeof line>[] = [];
	function line(tag: "host" | "peer", peer: string) {
		let state: Record<string, unknown> = { isHost: tag === "host", peer, room: "1234ABCD", ready: false, count: 0, since: Date.now() };
		return {
			tag, peer, readyState: 1, closed: 0, got: [] as Record<string, unknown>[],
			deserializeAttachment: () => structuredClone(state),
			serializeAttachment(next: Record<string, unknown>) { state = structuredClone(next); },
			send(text: string) { this.got.push(JSON.parse(text)); },
			close(code: number) { this.closed ||= code; this.readyState = 3; },
		};
	}
	vi.stubGlobal("WebSocketRequestResponsePair", class {});
	const answers: ((r: Response) => void)[] = [];
	vi.stubGlobal("fetch", () => new Promise<Response>((done) => answers.push(done)));
	const it = new PilotRoom(
		{
			setWebSocketAutoResponse() {},
			getWebSockets: (tag?: string) => sockets.filter((s) => s.readyState === 1 && (!tag || s.tag === tag || s.peer === tag)),
			getWebSocketAutoResponseTimestamp: () => new Date(),
			storage: { setAlarm: async () => {} },
			waitUntil() {},
		},
		{ SUPABASE_URL: "https://database.invalid", SUPABASE_PUBLISHABLE_KEY: "fixture", GATEWAY_SECRET: "fixture" },
	);
	const enter = (tag: "host" | "peer", peer: string) => {
		const socket = line(tag, peer);
		sockets.push(socket);
		it.pending.set(peer, { timer: undefined });
		return socket;
	};
	const guest = async (peer: string) => {
		const socket = enter("peer", peer);
		await it.webSocketMessage(socket, JSON.stringify({ v: 1, type: "join", room: "1234ABCD", role: "player", name: "Аня", proof: "a".repeat(64), resume: false }));
		const token = socket.got[0]?.token;
		if (token) await it.webSocketMessage(socket, JSON.stringify({ v: 1, type: "grant", token }));
		return socket;
	};
	const yes = async () => {
		await vi.waitFor(() => expect(answers.length).toBeGreaterThan(0));
		answers.shift()?.(Response.json(true));
	};
	const host = enter("host", "h");
	const registering = it.webSocketMessage(host, JSON.stringify({ v: 1, type: "register", device: "d".repeat(64), room: "1234ABCD", transport: "prefer-direct" }));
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

import { afterEach, beforeEach, expect, test, vi } from "vitest";
// @ts-expect-error: plain modules without types
import { PilotRoom } from "../deploy/cloudflare/worker.mjs";
import { ThinLine } from "../packages/protocol/thin-line.js";

// A page behind a provider that freezes lines, the real code of the server and a Host on an ordinary line. Every
// connection has a speed of its own, so the new one is often faster than the old one.
const room = "1234ABCD";
interface Frame { v: 1; type: string; peer?: string; [key: string]: unknown }
interface End {
	isHost: boolean;
	peer: string;
	readyState: number;
	got: Frame[];
	out(text: string): void;
	deserializeAttachment(): unknown;
	serializeAttachment(next: unknown): void;
	send(text: string): void;
	close(code?: number, reason?: string): void;
}
let seed = 1;
const random = () => {
	seed = (seed * 48271) % 2147483647;
	return seed / 2147483647;
};
let database: () => Response;
beforeEach(() => {
	vi.useFakeTimers();
	database = () => Response.json(true);
	vi.stubGlobal("fetch", async () => database());
	vi.stubGlobal("WebSocketRequestResponsePair", class {});
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

async function evening() {
	const ends: End[] = [];
	const wake = () => new PilotRoom(
		{
			setWebSocketAutoResponse() {},
			getWebSockets: (tag?: string) => ends.filter((s) => s.readyState === 1 && (!tag || tag === s.peer || tag === (s.isHost ? "host" : "peer"))),
			getWebSocketAutoResponseTimestamp: () => new Date(),
			storage: { setAlarm: async (at: number) => { clearTimeout(alarm); alarm = setTimeout(() => void server.alarm(), at - Date.now()); } },
			waitUntil() {},
		},
		{ SUPABASE_URL: "https://database.invalid", SUPABASE_PUBLISHABLE_KEY: "fixture", GATEWAY_SECRET: "fixture" },
	);
	let alarm: NodeJS.Timeout | undefined;
	let server = wake();
	let peers = 0;
	const enter = (isHost: boolean, out: (text: string) => void, gone: (code: number, reason: string) => void) => {
		const peer = `00000000-0000-4000-8000-${String(++peers).padStart(12, "0")}`;
		let state: unknown = { isHost, peer, room, ready: false, count: 0, since: Date.now() };
		const end: End = {
			isHost, peer, readyState: 1, got: [], out,
			deserializeAttachment: () => structuredClone(state),
			serializeAttachment(next) { state = structuredClone(next); },
			send(text) { if (this.readyState === 1) this.out(text); },
			close(code = 1000, reason = "") { if (this.readyState !== 1) return; this.readyState = 3; gone(code, reason); },
		};
		ends.push(end);
		server.pending.set(peer, { timer: undefined });
		return end;
	};
	const lines: { frames: number; bytes: number }[] = [];
	class Wire {
		readyState = 0;
		onopen: ((e: unknown) => void) | null = null;
		onmessage: ((e: { data: string }) => void) | null = null;
		onclose: ((e: { code: number; reason: string }) => void) | null = null;
		private end: End | undefined;
		private readonly slow = 20 + random() * 400;
		private up = 0;
		private down = 0;
		private readonly load = { frames: 0, bytes: 0 };
		constructor() {
			lines.push(this.load);
			setTimeout(() => {
				if (this.readyState !== 0) return;
				this.end = enter(false, (text) => this.pass(text, false), (code, reason) => setTimeout(() => {
					if (this.readyState === 3) return;
					this.readyState = 3;
					this.onclose?.({ code, reason });
				}, this.slow));
				this.readyState = 1;
				this.onopen?.({});
			}, this.slow * 2);
		}
		/** In order, at the speed of this line; after 25 packets or 16 KB nothing arrives any more and nobody is told. */
		private pass(text: string, up: boolean) {
			this.load.frames++;
			this.load.bytes += Buffer.byteLength(text);
			if (this.load.frames > 25 || this.load.bytes > 16000) return;
			const at = Math.max(Date.now() + this.slow * (0.5 + random()), up ? this.up : this.down);
			if (up) this.up = at;
			else this.down = at;
			setTimeout(() => {
				if (!up) return this.readyState === 1 && this.onmessage?.({ data: text });
				if (this.end?.readyState !== 1) return;
				if (text === "showbase:keepalive") return this.pass("showbase:alive", false);
				return server.webSocketMessage(this.end, text);
			}, at - Date.now());
		}
		send(text: string) { this.pass(text, true); }
		close() {
			if (this.readyState === 3) return;
			this.readyState = 3;
			const end = this.end;
			setTimeout(() => {
				if (end?.readyState !== 1) return;
				end.readyState = 3;
				server.webSocketClose(end);
			}, this.slow);
		}
	}
	vi.stubGlobal("WebSocket", Wire);
	const heard: Frame[] = [];
	const host = enter(true, (text) => {
		const m = JSON.parse(text) as Frame;
		heard.push(...(m.type === "batch" ? (m.items as Frame[]) : [m]));
	}, () => {});
	const tell = (frame: unknown) => server.webSocketMessage(host, JSON.stringify(frame));
	await tell({ v: 1, type: "register", room, device: "d".repeat(64), transport: "prefer-direct" });
	expect(heard.shift()?.type).toBe("registered");
	const page = async () => {
		const link = new ThinLine("ws://server.invalid/room");
		const got: Frame[] = [];
		const it = { link, got, closed: undefined as { code: number; reason: string } | undefined, peer: "" };
		link.onclose = (event) => { it.closed = event; };
		link.onopen = () => link.send(JSON.stringify({ v: 1, type: "join", room, role: "player", name: "Аня", proof: "a".repeat(64), resume: false, line: link.line }));
		link.onmessage = ({ data }) => {
			const m = JSON.parse(data) as Frame;
			if (m.type === "grant") link.send(data);
			else got.push(m);
		};
		const before = heard.length;
		while (heard.length === before) await vi.advanceTimersByTimeAsync(100);
		it.peer = heard.at(-1)?.peer as string;
		return it;
	};
	return { host, heard, tell, page, lines, sleep: () => { const { pending } = server; server = wake(); server.pending = pending; } };
}
const id = (n: number) => `${String(n).padStart(8, "0")}-0000-4000-8000-000000000000`;
const numbers = (n: number) => Array.from({ length: n }, (_, i) => i);
const move = (n: number) => ({ v: 1, type: "command", id: id(n), room, kind: "move", expectedRevision: 0, payload: { n, text: n % 25 === 7 ? "Барабан ".repeat(900) : "" } });

test("nothing is lost, doubled or out of order behind a provider that freezes lines, in both directions", async () => {
	for (seed of Array.from({ length: Number(process.env.ROUNDS ?? 8) }, (_, n) => 11 + n * 7919)) {
		const { heard, tell, page, lines } = await evening();
		const one = await page();
		for (const n of numbers(150)) {
			one.link.send(JSON.stringify(move(n)));
			await tell({ v: 1, type: "deliver", peer: one.peer, body: { v: 1, type: "app", n, text: n % 40 === 9 ? "Снимок ".repeat(1500) : "" } });
			await vi.advanceTimersByTimeAsync(random() * 900);
		}
		await vi.advanceTimersByTimeAsync(40000);
		expect(one.closed).toBeUndefined();
		const commands = heard.filter((m) => m.type === "dispatch").map((m) => m.command as ReturnType<typeof move>);
		expect(commands.map((m) => m.payload.n)).toEqual(numbers(150));
		expect(commands).toEqual(numbers(150).map(move));
		expect(one.got.map((m) => m.n)).toEqual(numbers(150));
		expect(Math.max(...lines.map((line) => line.frames))).toBeLessThanOrEqual(25);
		expect(Math.max(...lines.map((line) => line.bytes))).toBeLessThanOrEqual(16000);
		one.link.close();
	}
});
test("a burst of the player is sent at a pace the server takes", async () => {
	seed = 5;
	const { heard, page } = await evening();
	const one = await page();
	await vi.advanceTimersByTimeAsync(2000);
	for (const n of numbers(60)) one.link.send(JSON.stringify(move(n)));
	await vi.advanceTimersByTimeAsync(60000);
	expect(one.closed).toBeUndefined();
	expect(heard.filter((m) => m.type === "dispatch").map((m) => (m.command as ReturnType<typeof move>).payload.n)).toEqual(numbers(60));
});
test("a server that has slept never leaves a hole: the page reads on or comes in anew", async () => {
	let anew = 0;
	for (seed = 1; seed < 40; seed += 3) {
		const { tell, page, sleep } = await evening();
		const one = await page();
		const last = 10 + Math.floor(random() * 40);
		for (const n of numbers(80)) {
			if (n === last) sleep();
			await tell({ v: 1, type: "deliver", peer: one.peer, body: { v: 1, type: "app", n, text: n % 10 === 9 ? "Снимок ".repeat(1500) : "" } });
			await vi.advanceTimersByTimeAsync(random() * 200);
		}
		await vi.advanceTimersByTimeAsync(40000);
		expect(one.got.map((m) => m.n)).toEqual(numbers(one.got.length));
		if (one.closed) anew++;
		else expect(one.got).toHaveLength(80);
		one.link.close();
	}
	// Both ways have been taken.
	expect(anew).toBeGreaterThan(0);
	expect(anew).toBeLessThan(13);
});
test("a catalogue that is away for a moment does not end the room, and an unlisted lobby is said again", async () => {
	const { host, tell } = await evening();
	database = () => new Response("", { status: 503 });
	await tell({ v: 1, type: "visibility", listing: { gameId: "lotomal" } });
	await tell({ v: 1, type: "visibility", listing: null });
	expect(host.readyState).toBe(1);
	expect(host.deserializeAttachment()).toMatchObject({ hide: true });
	database = () => Response.json(false);
	await tell({ v: 1, type: "visibility", listing: { gameId: "lotomal" } });
	expect(host.readyState).toBe(3);
});

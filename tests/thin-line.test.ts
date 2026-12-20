import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ThinLine } from "../packages/protocol/thin-line.js";

/** A server that lets `limit` messages through each line and then goes silent. */
let limit = Number.POSITIVE_INFINITY;
let lines: Wire[] = [];
class Wire {
	readyState = 0;
	closed = false;
	got = 0;
	read = 0;
	onopen: ((e: unknown) => void) | null = null;
	onmessage: ((e: { data: string }) => void) | null = null;
	onclose: ((e: { code: number; reason: string }) => void) | null = null;
	private readonly before = lines.at(-1);
	constructor() {
		lines.push(this);
		setTimeout(() => {
			this.readyState = 1;
			this.onopen?.({});
			if (!this.before) this.say('{"v":1,"type":"line","got":0}');
		}, 50);
	}
	say(data: string) {
		setTimeout(() => { if (this.got++ < limit && !this.closed) this.onmessage?.({ data }); }, 20);
	}
	send(text: string) {
		if (text.includes('"type":"line"')) {
			this.before?.say('{"v":1,"type":"end"}');
			this.say(JSON.stringify({ v: 1, type: "line", got: this.before?.read }));
		}
		else if (text === "showbase:keepalive") this.say("showbase:alive");
		else {
			this.read++;
			this.say(text);
		}
	}
	close() {
		this.closed = true;
		this.readyState = 3;
	}
}
beforeEach(() => {
	vi.useFakeTimers();
	vi.stubGlobal("WebSocket", Wire);
	lines = [];
	limit = Number.POSITIVE_INFINITY;
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

async function play(seconds: number) {
	const line = new ThinLine("ws://server.invalid/room");
	const heard: number[] = [];
	let healthy = 0, closed = 0;
	line.onhealthy = () => { healthy++; };
	line.onclose = () => { closed++; };
	line.onmessage = ({ data }) => { if (data !== "showbase:alive") heard.push(JSON.parse(data).n); };
	await vi.advanceTimersByTimeAsync(60);
	for (let n = 0; n < seconds; n++) {
		line.send(JSON.stringify({ v: 1, type: "app", n }));
		await vi.advanceTimersByTimeAsync(1000);
	}
	return { line, heard, healthy: () => healthy, closed: () => closed };
}
test("an ordinary network is recognised by an old line, once, and the game does not notice", async () => {
	const { heard, healthy, closed, line } = await play(240);
	expect(healthy()).toBe(1);
	expect(closed()).toBe(0);
	expect(heard).toEqual(Array.from({ length: 240 }, (_, n) => n));
	// Only the line in use stays open.
	expect(lines.filter((one) => one.readyState === 1)).toHaveLength(1);
	line.close();
	expect(lines.filter((one) => one.readyState === 1)).toHaveLength(0);
});
test("where lines freeze the old one freezes too, and the page stays on short ones", async () => {
	limit = 25;
	const { heard, healthy, closed } = await play(240);
	expect(healthy()).toBe(0);
	expect(closed()).toBe(0);
	expect(heard).toHaveLength(240);
	expect(lines.filter((one) => one.readyState === 1)).toHaveLength(1);
});

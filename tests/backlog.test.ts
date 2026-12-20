import { expect, test } from "vitest";
import { Backlog, Pieces, type ShortLine, tooBig } from "../packages/protocol/backlog.js";

const frame = (type: string, peer: string, size = 10) => ({ v: 1, type, peer, text: "x".repeat(size) });
const items = (messages: string[]) =>
	messages.map((m) => JSON.parse(m)).flatMap((m) => (m.type === "batch" ? m.items : [])).map((m: { type: string; peer: string }) => `${m.type} ${m.peer}`);

test("an ordinary line takes everything at once", () => {
	const line: ShortLine = { sent: 0, frames: 0 };
	const backlog = new Backlog();
	for (let n = 0; n < 50; n++) expect(backlog.pass(line, frame("ping", String(n), 5000)).map((text) => JSON.parse(text).peer)).toEqual([String(n)]);
	expect(backlog.flush(line)).toEqual([]);
});
test("a short line takes a little, asks once for the next one, and the rest goes there in order", () => {
	const backlog = new Backlog();
	const first: ShortLine = { bytes: 8000, sent: 0, frames: 0 };
	const sent = Array.from({ length: 30 }, (_, n) => backlog.pass(first, frame("attach", String(n), 1500))).flat();
	expect(sent.at(-1)).toBe('{"v":1,"type":"more"}');
	expect(sent).toHaveLength(6);
	expect(sent.join("").length).toBeLessThan(8200);
	// Somebody left before the Host has heard of them; somebody the Host knows left too.
	expect(backlog.pass(first, frame("detach", "7"))).toEqual([]);
	expect(backlog.pass(first, frame("detach", "0"))).toEqual([]);

	const heard: string[] = [];
	for (let n = 0; n < 10; n++) {
		const line: ShortLine = { bytes: 8000, sent: 0, frames: 0 };
		const messages = backlog.flush(line);
		expect(messages.join("").length).toBeLessThan(8300);
		heard.push(...items(messages));
		if (messages.at(-1) !== '{"v":1,"type":"more"}') break;
	}
	expect(heard).toEqual([...Array.from({ length: 25 }, (_, n) => n + 5).filter((n) => n !== 7).map((n) => `attach ${n}`), "detach 0"]);
});
test("a frame bigger than a line travels in parts, and the parts of two guests do not mix", () => {
	const backlog = new Backlog();
	let line: ShortLine = { bytes: 8000, sent: 0, frames: 0 };
	const wire = ["a", "b"].flatMap((peer) => backlog.pass(line, frame("dispatch", peer, 12000)));
	while (wire.at(-1) === '{"v":1,"type":"more"}') {
		expect(line.sent).toBeLessThanOrEqual(8000);
		line = { bytes: 8000, sent: 0, frames: 0 };
		wire.push(...backlog.flush(line));
	}
	const parts = new Pieces();
	const whole = wire.map((m) => JSON.parse(m)).flatMap((m) => (m.type === "batch" ? m.items : [m])).filter((m) => m.type === "piece").map((m) => parts.add(m.peer, m));
	expect(whole).not.toContain(undefined);
	expect(whole.filter(Boolean)).toEqual(["a", "b"].map((peer) => JSON.stringify(frame("dispatch", peer, 12000))));
	expect(parts.waiting).toBe(false);
});
test("a guest who floods the room delays nobody else and runs into a limit of their own", () => {
	const backlog = new Backlog();
	let line: ShortLine = { bytes: 5000, sent: 0, frames: 0 };
	const wire: string[] = [];
	let said = 0;
	while (!backlog.crowded("loud")) wire.push(...backlog.pass(line, { ...frame("dispatch", "loud", 12000), n: said++ } as never));
	expect(said).toBeLessThan(8);
	expect(backlog.full).toBe(false);
	expect(backlog.crowded("calm")).toBe(false);
	for (let n = 0; n < 3; n++) wire.push(...backlog.pass(line, { ...frame("dispatch", "calm"), n } as never));
	// The calm guest has been heard with the first line for each message; the loud one gets the rest, in order.
	const parts = new Pieces();
	const heard: { peer: string; n: number; line: number }[] = [];
	for (let n = 0; n < 200; n++) {
		for (const m of wire.splice(0).map((text) => JSON.parse(text)).flatMap((x) => (x.type === "batch" ? x.items : [x]))) {
			const text = m.type === "piece" ? parts.add(m.peer, m) : JSON.stringify(m);
			expect(text).toBeDefined();
			if (text && m.type !== "more") heard.push({ ...JSON.parse(text), line: n });
		}
		if (!backlog.waiting) break;
		line = { bytes: 5000, sent: 0, frames: 0 };
		wire.push(...backlog.flush(line));
	}
	expect(heard.filter((m) => m.peer === "calm").map((m) => m.n)).toEqual([0, 1, 2]);
	expect(Math.max(...heard.filter((m) => m.peer === "calm").map((m) => m.line))).toBeLessThan(4);
	expect(heard.filter((m) => m.peer === "loud").map((m) => m.n)).toEqual(Array.from({ length: said }, (_, n) => n));
	// Gone, the loud guest leaves nothing behind.
	expect(backlog.crowded("loud")).toBe(false);
});
test("a part whose beginning is lost is noticed", () => {
	const parts = new Pieces();
	expect(parts.add("a", { i: 1, text: "x", last: false })).toBeUndefined();
	expect(parts.add("a", { i: 0, text: "x", last: false })).toBe("");
	expect(parts.add("b", { i: 1, text: "y", last: true })).toBeUndefined();
	expect(parts.add("a", { i: 2, text: "x", last: true })).toBeUndefined();
	expect(parts.waiting).toBe(false);
});
test("the network was changed: an ordinary line takes all that has waited", () => {
	const backlog = new Backlog();
	const line: ShortLine = { bytes: 2000, sent: 0, frames: 0 };
	for (let n = 0; n < 40; n++) backlog.pass(line, frame("dispatch", String(n), 900));
	const messages = backlog.flush({ sent: 0, frames: 0 });
	expect(items(messages)).toHaveLength(38);
	// A Host takes messages of up to 16 KB.
	expect(Math.max(...messages.map((m) => m.length))).toBeLessThan(16384);
	expect(messages).not.toContain('{"v":1,"type":"more"}');
});
test("a page gets a big frame in pieces, over several lines", () => {
	const backlog = new Backlog(262144, true);
	let line: ShortLine = { bytes: 8000, sent: 0, frames: 0 };
	const snapshot = { v: 1, type: "app", text: "Барабан ".repeat(2500) };
	const messages = backlog.pass(line, snapshot);
	messages.push(...backlog.pass(line, { v: 1, type: "app", text: "после" } as never));
	for (let n = 0; n < 20 && messages.at(-1) === '{"v":1,"type":"more"}'; n++) {
		line = { bytes: 8000, sent: 0, frames: 0 };
		const next = backlog.flush(line);
		expect(new TextEncoder().encode(next.join("")).length).toBeLessThan(8400);
		messages.push(...next);
	}
	let whole = "";
	const frames: string[] = [];
	for (const m of messages.map((text) => JSON.parse(text))) {
		for (const one of m.type === "batch" ? m.items : m.type === "more" ? [] : [m]) {
			if (one.type !== "piece") { frames.push(JSON.stringify(one)); continue; }
			whole += one.text;
			if (one.last) frames.push(whole);
		}
	}
	expect(frames).toEqual([JSON.stringify(snapshot), JSON.stringify({ v: 1, type: "app", text: "после" })]);
	expect(backlog.full).toBe(false);
});
test("what has not arrived on the old line begins the next one, once and in order", () => {
	const backlog = new Backlog();
	let line: ShortLine = { bytes: 2000, sent: 0, frames: 0 };
	const wire: string[] = [];
	for (let n = 0; n < 9; n++) wire.push(...backlog.pass(line, frame("ping", String(n), 400)));
	// Four pings and the call for the next line were written; the Host has read two of them.
	expect(wire).toHaveLength(5);
	expect(backlog.again(line, 2)).toBe(true);
	const heard = wire.slice(0, 2).map((text) => `ping ${JSON.parse(text).peer}`);
	for (let n = 0; n < 5; n++) {
		line = { bytes: 2000, sent: 0, frames: 0 };
		const messages = backlog.flush(line);
		heard.push(...items(messages));
		expect(backlog.again(line, messages.length)).toBe(true);
	}
	expect(heard).toEqual(Array.from({ length: 9 }, (_, n) => `ping ${n}`));
});
test("a server that has slept says so when something was lost with its memory", () => {
	const line: ShortLine = { bytes: 2000, sent: 0, frames: 0 };
	const before = new Backlog();
	before.pass(line, frame("ping", "a"));
	before.pass(line, frame("ping", "b"));
	expect(new Backlog().again({ ...line }, 2)).toBe(true);
	expect(new Backlog().again({ ...line }, 1)).toBe(false);
	// A burst after the sleep: everything from before has been read, and what came later is remembered.
	const awake = new Backlog();
	const burst = { ...line };
	for (let n = 0; n < 9; n++) awake.pass(burst, frame("ping", String(n), 300));
	expect(burst.asked).toBe(burst.out);
	const read = (burst.out as number) - 2;
	expect(awake.again(burst, read)).toBe(true);
	expect(items(awake.flush({ bytes: 8000, sent: 0, frames: 0 }))).toEqual(Array.from({ length: 9 }, (_, n) => `ping ${n}`).slice(read - 2));
	// It slept while something waited for the next line.
	for (let n = 0; n < 9; n++) before.pass(line, frame("ping", "c", 900));
	expect(line.asked).toBeGreaterThan(0);
	expect(new Backlog().again({ ...line }, line.out as number)).toBe(false);
});
test("nobody can send the Host a message that is too big for it", () => {
	for (const line of [{ sent: 0, frames: 0 }, { bytes: 8000, sent: 0, frames: 0 }] as ShortLine[]) {
		const backlog = new Backlog();
		expect(tooBig(frame("dispatch", "a", 16384))).toBe(true);
		expect(tooBig(frame("dispatch", "a", 16200))).toBe(false);
		for (const n of [1, 2]) expect(backlog.pass(line, frame("dispatch", "a", 16200)).join("").length).toBeLessThan(16384 * n);
		expect(Math.max(0, ...backlog.flush({ bytes: 8000, sent: 0, frames: 0 }).map((text) => text.length))).toBeLessThanOrEqual(16384);
	}
});

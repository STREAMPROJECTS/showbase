import { expect, test } from "vitest";
import { Backlog, type ShortLine } from "../packages/protocol/backlog.js";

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
test("one frame bigger than the whole line still goes", () => {
	const backlog = new Backlog();
	const line: ShortLine = { bytes: 2000, sent: 0, frames: 0 };
	expect(backlog.pass(line, frame("signal", "a", 9000))[0]).toContain('"signal"');
	backlog.pass(line, frame("signal", "b", 9000));
	expect(items(backlog.flush({ bytes: 2000, sent: 0, frames: 0 }))).toEqual(["signal b"]);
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

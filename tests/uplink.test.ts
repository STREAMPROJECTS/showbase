import { setTimeout as sleep } from "node:timers/promises";
import { expect, test } from "vitest";
import { Uplink } from "../apps/host-cli/uplink.js";

function line() {
	const sent: string[] = [];
	const state = { buffered: 0 };
	const gone: string[] = [];
	const uplink = new Uplink({ write: (frame) => void sent.push(frame), buffered: () => state.buffered, overflow: (peer) => void gone.push(peer) });
	const frames = () => sent.flatMap((text) => { const m = JSON.parse(text); return m.type === "batch" ? m.items : [m]; });
	return { uplink, sent, state, gone, frames };
}

test("one move of the game to everybody is one message; a server that takes no batches gets single frames", async () => {
	const { uplink, sent, frames } = line();
	uplink.batch = 131072;
	for (let i = 0; i < 200; i++) uplink.push(`p${i}`, { to: i });
	await sleep(20);
	expect(sent).toHaveLength(1);
	expect(frames().map((m) => m.to)).toEqual(Array.from({ length: 200 }, (_, i) => i));
	uplink.batch = 0;
	for (let i = 0; i < 3; i++) uplink.push(`p${i}`, { to: i });
	await sleep(20);
	expect(sent).toHaveLength(4);
});

test("messages stay under the server's limit in bytes, also in Russian", async () => {
	const { uplink, sent, frames } = line();
	uplink.batch = 16384;
	for (let i = 0; i < 60; i++) uplink.push(`p${i}`, { to: i, text: "ё".repeat(700) });
	await sleep(20);
	expect(frames()).toHaveLength(60);
	expect(Math.max(...sent.map((text) => Buffer.byteLength(text)))).toBeLessThanOrEqual(16384);
});

test("a picture for one guest does not hold up the others, and every guest reads their frames in order", async () => {
	const { uplink, state, frames } = line();
	uplink.batch = 32768;
	state.buffered = 1e9;
	for (let i = 0; i < 40; i++) uplink.push("slow", { to: "slow", i, data: "x".repeat(15000) });
	uplink.push("quick", { to: "quick", i: 0 });
	uplink.push("quick", { to: "quick", i: 1 });
	await sleep(40);
	expect(frames()).toHaveLength(0);
	state.buffered = 0;
	await sleep(40);
	const all = frames();
	expect(all.findIndex((m) => m.to === "quick" && m.i === 1)).toBeLessThan(5);
	expect(all.filter((m) => m.to === "slow").map((m) => m.i)).toEqual(Array.from({ length: 40 }, (_, i) => i));
});

test("a guest who never catches up is let go alone, and nothing waits after the line is gone", async () => {
	const { uplink, state, gone, frames } = line();
	uplink.batch = 131072;
	state.buffered = 1e9;
	for (let i = 0; i < 80 && !gone.length; i++) uplink.push("stuck", { data: "x".repeat(15000) });
	uplink.push("other", { to: "other" });
	expect(gone).toEqual(["stuck"]);
	state.buffered = 0;
	await sleep(40);
	expect(frames()).toEqual([{ to: "other" }]);
	uplink.push("other", { to: "late" });
	uplink.stop();
	await sleep(40);
	expect(frames()).toHaveLength(1);
});
test("a short line never carries more than its share, whatever comes after the first frame", async () => {
	const lines: string[][] = [[]];
	let full = false;
	const carried = () => (lines.at(-1) as string[]).reduce((sum, text) => sum + Buffer.byteLength(text), 0);
	const uplink = new Uplink({
		write: (frame) => void lines.at(-1)?.push(frame),
		buffered: () => (full ? Number.POSITIVE_INFINITY : 0),
		room: (bytes) => {
			if (carried() < 500) return 8000;
			if (carried() + bytes <= 8000) return 8000 - carried();
			full = true;
			return 0;
		},
		overflow: () => {},
	});
	uplink.batch = 8000;
	uplink.push("picture", { data: "x".repeat(6500) });
	await sleep(20);
	for (let i = 0; i < 60; i++) uplink.push(`p${i}`, { to: i, text: "ё".repeat(100) });
	for (let n = 0; n < 6; n++) {
		await sleep(40);
		expect(carried()).toBeLessThanOrEqual(8100);
		if (full) lines.push([]);
		full = false;
	}
	const frames = lines.flat().flatMap((text) => { const m = JSON.parse(text); return m.type === "batch" ? m.items : [m]; });
	expect(frames.slice(1).map((m) => m.to)).toEqual(Array.from({ length: 60 }, (_, i) => i));
});

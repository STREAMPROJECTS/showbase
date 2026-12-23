// Cameras of one table over bad lines: what the people at the table still see. Real Chrome pages, the real camera process.
// node tests/cameras-line.mjs narrow|losses|weak|hidden ['{"rate":700}'] — the second word changes the line, only to look.
import { lab, wait } from "./fixtures/camera-lab.mjs";

const lines = {
	// The organizer's own line carries the six pictures of three people only when each of them is coarse.
	narrow: { people: 3, line: { rate: 1500, queue: 300, delay: 40 } },
	losses: { people: 3, line: { loss: 0.05, delay: 40 } },
	// One person at the table has a bad network for a while.
	weak: { people: 4, line: { only: ["0"], rate: 250, queue: 300, delay: 40, until: 34_000 } },
	hidden: { people: 3, line: { delay: 40 } },
};
const name = process.argv[2] ?? "narrow";
const { people, line } = lines[name];
Object.assign(line, JSON.parse(process.argv[3] ?? "{}"));
let bad = 0;
const check = (ok, text) => { console.log(ok ? "PASS" : "FAIL", text); if (!ok) bad++; };
const table = await lab({ line });
const { cameras } = table;
try {
	const pages = await Promise.all(Array.from({ length: people }, (_, i) => table.enter(i, (text) => check(false, text))));
	const look = (p) => p.evaluate(() => stats());
	/** Pictures a second that each page has seen of each other one since the last look. */
	let before = await Promise.all(pages.map(look)), at = Date.now();
	const seen = async () => {
		const now = await Promise.all(pages.map(look)), took = (Date.now() - at) / 1000;
		const fps = now.map((s, i) => pages.flatMap((_, n) => (n === i ? [] : [Math.round(((s[`v${n}`]?.frames ?? 0) - (before[i][`v${n}`]?.frames ?? 0)) / took)])));
		before = now;
		at = Date.now();
		const { target, pages: rows } = await table.measure();
		const levels = Object.fromEntries(rows.map((r) => [r.id, r.level]));
		console.log(`  ${fps.map((x) => x.join("/")).join("  ")} fps, levels ${Object.values(levels).join("")}, ${Math.round(target)} kbit/s a camera`);
		return { fps, levels };
	};
	const watch = async (seconds) => {
		const all = [];
		for (let s = 0; s < seconds; s += 4) {
			await wait(4000);
			all.push(await seen());
		}
		return all;
	};
	if (name === "narrow" || name === "losses") {
		const all = await watch(60);
		// The width of the line becomes known when it is full for the first time.
		const known = all.slice(5).flatMap((x) => x.fps.flat()), first = Math.max(...all.slice(0, 5).map((x) => x.fps.flat()).map((row) => row.filter((fps) => fps === 0).length));
		const least = Math.min(...known), mean = known.reduce((a, b) => a + b, 0) / known.length;
		check(all.every((x) => Object.values(x.levels).every((l) => l === 2)), "nobody loses the pictures");
		check(first <= 1, `while the width of the line is being found, at most one picture stands still for four seconds: ${first}`);
		check(least >= 8 && mean >= 14, `the pictures move all the time: at least ${least}, on average ${mean.toFixed(1)} a second`);
	} else if (name === "weak") {
		let low = 2, others = 2, back;
		const steps = [];
		for (let i = 0, start = Date.now(); Date.now() - start < 95_000 && back === undefined; i++) {
			const turn = 1 + (i % 3);
			const had = (await look(pages[0]))[`v${turn}`]?.got ?? 0;
			cameras.focus(turn);
			await wait(700);
			const got = ((await look(pages[0]))[`v${turn}`]?.got ?? 0) - had;
			await wait(3300);
			const { levels } = await seen();
			if (levels[0] < 2) steps.push(got);
			low = Math.min(low, levels[0]);
			others = Math.min(others, ...[1, 2, 3].map((n) => levels[n]));
			if (low < 2 && levels[0] === 2) back = Math.round((Date.now() - start) / 1000);
		}
		check(low < 2 && others === 2, `only the page with the bad network gets fewer pictures: level ${low}, the others ${others}`);
		check(back !== undefined, `it gets them back after its network is well again: ${back} s from the start`);
		check(Math.max(...steps) < 90, `a turn brings no flood of old packets to it: at most ${Math.max(...steps)} in 0.7 s`);
	} else {
		await wait(4000);
		const again = async () => (await look(pages[0])).up.again;
		const sent = await again();
		cameras.cover(0, { video: true, audio: true });
		await wait(4500);
		const hidden = (await look(pages[1])).v0.frames;
		cameras.cover(0, { video: false, audio: false });
		const shown = Date.now();
		while ((await look(pages[1])).v0.frames < hidden + 5 && Date.now() - shown < 6000) await wait(100);
		check(Date.now() - shown < 1800, `a camera shown again moves after ${Date.now() - shown} ms`);
		check((await again()) - sent < 25, `nothing filmed while it was hidden is asked for: ${(await again()) - sent} packets`);
	}
} finally {
	await table.close();
}
console.log(bad ? `FAILED ${bad}` : "ALL PASS");
process.exit(bad ? 1 : 0);

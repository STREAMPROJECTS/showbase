// Cameras of one table: real browsers with a test picture, the real camera process of the organizer's computer.
// node tests/cameras.stand.mjs [people=3] [seconds=8] [headed|-] [screenshot]
import { lab, wait } from "./fixtures/camera-lab.mjs";

const people = Number(process.argv[2] ?? 3), seconds = Number(process.argv[3] ?? 8);
let bad = 0;
const check = (ok, text) => { console.log(ok ? "PASS" : "FAIL", text); if (!ok) bad++; };
const table = await lab({ headed: process.argv[4] === "headed" });
const { cameras } = table;
try {
	const pages = await Promise.all(Array.from({ length: people }, (_, i) => table.enter(i, (text) => check(false, text))));
	console.log(`answers of the pages: up to ${Math.max(...table.answers)} bytes`);
	await wait(2500);
	const a = await table.measure(), t = Date.now();
	await wait(seconds * 1000);
	const b = await table.measure(), took = Date.now() - t;
	const all = await Promise.all(pages.map((p) => p.evaluate(() => stats())));
	console.log(JSON.stringify(all[0]));
	for (const [i, s] of all.entries()) {
		const others = all.flatMap((_, n) => (n === i ? [] : [n]));
		check(others.every((n) => s[`v${n}`]?.fps >= 10 && s[`v${n}`].freezes === 0), `page ${i} sees the others move: ${others.map((n) => s[`v${n}`]?.fps).join(" ")} fps`);
		check(others.every((n) => s[`a${n}`] > 20) && !s[`v${i}`], `page ${i} hears the others and not itself`);
	}
	const cpu = (b.cpu.user + b.cpu.system - a.cpu.user - a.cpu.system) / 10 / took;
	const mbit = (k) => (((b[k] - a[k]) * 8) / 1000 / took).toFixed(1);
	console.log(`camera process: ${cpu.toFixed(1)} % of one core, out ${mbit("sent")} Mbit/s, in ${mbit("got")} Mbit/s, wish ${Math.round(b.target)} kbit/s a camera`);
	// One switches the camera off: the picture ends for everybody at once.
	await pages[0].evaluate(() => line.turn("video", false));
	const frames = () => pages[1].evaluate(async () => (await stats()).v0?.frames ?? 0);
	await wait(700); const before = await frames(); await wait(1200);
	check((await frames()) === before && await pages[0].evaluate(() => line.mine.video === null), "a camera that is off sends nothing");
	await pages[0].evaluate(() => line.turn("video", true)); await wait(1500);
	check((await frames()) > before + 10, "and on again it is seen again");
	cameras.cover(0, { video: true, audio: true }); await wait(300); const hidden = await frames(); await wait(1000);
	check((await frames()) - hidden <= 1, "the organizer hides a camera");
	cameras.cover(0, { video: false, audio: false }); await wait(1500);
	check((await frames()) > hidden + 10, "and shows it again");
	// Another person takes the chair of the first one.
	await pages[0].evaluate(() => { line.want(false); line.leave(); });
	const last = String(people - 1);
	cameras.place(last, 0, { video: true, audio: true }); await wait(1800);
	const moved = await frames(); await wait(1000);
	check(people < 3 || (await frames()) > moved + 8, "another camera takes over the same place");
	// The process of the cameras dies: the pages come back by themselves.
	process.kill(cameras.child.pid); await wait(300);
	const back = await pages[1].waitForFunction(() => line.state === "on", undefined, { timeout: 15000 }).then(() => true, () => false);
	check(back, "after a fault the cameras come back by themselves");
	if (process.argv[5]) await pages[1].screenshot({ path: process.argv[5] });
} finally {
	await table.close();
}
console.log(bad ? `FAILED ${bad}` : "ALL PASS");
process.exit(bad ? 1 : 0);

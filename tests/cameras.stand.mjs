// Cameras of one table: real browsers with a test picture, the real camera process of the organizer's computer.
// node tests/cameras.stand.mjs [people=3] [seconds=8] [headed]
import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { chromium } from "playwright-core";

process.env.SHOWBASE_TRANSPORT = "prefer-direct";
process.env.SHOWBASE_ACCEPT_IP_EXPOSURE = "yes";
const people = Number(process.argv[2] ?? 3), seconds = Number(process.argv[3] ?? 8);
const { Cameras } = await import("../dist/apps/host-cli/cameras.js");
const cameras = new Cameras();
const queues = new Map();
const page = `<!doctype html><meta charset="utf-8"><body style="background:#111;color:#fff"><script type="module">
import { CameraLine } from "/games/poker/public/camera.js";
const id = new URLSearchParams(location.search).get("id");
const line = window.line = new CameraLine({ send: (op, data) => fetch("/say?id=" + id, { method: "POST", body: JSON.stringify({ op, ...data }) }), changed: draw, say: (t) => (window.said = t) });
const shown = window.shown = {};
function draw() { for (let s = 0; s < 9; s++) { const stream = line.picture(s); if (stream && !shown[s]) { const v = shown[s] = document.createElement("video"); v.muted = v.autoplay = v.playsInline = true; v.width = 240; v.srcObject = stream; document.body.append(v); } } }
new EventSource("/news?id=" + id).onmessage = (e) => line.news(JSON.parse(e.data));
window.stats = async () => { const o = { state: line.state, level: line.level, speaking: [...line.speaking] }; for (const s of (await line.pc.getStats()).values()) { if (s.type === "inbound-rtp" && s.kind === "video" && s.framesDecoded) o[s.mid] = { frames: s.framesDecoded, fps: s.framesPerSecond, lost: s.packetsLost, nack: s.nackCount, freezes: s.freezeCount, pli: s.pliCount, width: s.frameWidth }; if (s.type === "inbound-rtp" && s.kind === "audio" && s.packetsReceived) o[s.mid] = s.packetsReceived; if (s.type === "outbound-rtp" && s.kind === "video") o.up = { fps: s.framesPerSecond, kbit: Math.round(s.targetBitrate / 1000), nack: s.nackCount, pli: s.pliCount, by: s.qualityLimitationReason }; if (s.type === "remote-inbound-rtp" && s.kind === "video") o.back = { rtt: s.roundTripTime, lost: s.fractionLost }; } return o; };
</script>`;
const server = createServer((q, r) => {
	const url = new URL(q.url, "http://x"), id = url.searchParams.get("id");
	if (url.pathname === "/news") {
		r.writeHead(200, { "content-type": "text/event-stream" });
		queues.set(id, (news) => r.write(`data: ${JSON.stringify(news)}\n\n`));
		return void r.write(":\n\n");
	}
	if (url.pathname === "/say") {
		let body = "";
		q.on("data", (d) => (body += d));
		q.on("end", () => {
			const m = JSON.parse(body);
			if (m.answer) console.log(`answer of ${id}: ${JSON.stringify(m).length} bytes`);
			if (m.op === "camera") m.open ? cameras.open(id, (news) => queues.get(id)?.(news), false) : m.answer ? cameras.answer(id, m.n, m.answer) : cameras.close(id);
			if (m.op === "cam") { places.set(id, { video: m.video, audio: m.audio }); cameras.place(id, seat(id), places.get(id)); }
			r.end();
		});
		return;
	}
	if (url.pathname.endsWith(".js")) return void r.writeHead(200, { "content-type": "text/javascript" }).end(readFileSync(`dist${url.pathname}`));
	r.writeHead(200, { "content-type": "text/html" }).end(page);
}).listen(0, "127.0.0.1");
const places = new Map();
const seat = (id) => (Number(id) < 9 ? Number(id) : null);
await new Promise((ok) => server.once("listening", ok));
const browser = await chromium.launch({ channel: "chrome", headless: process.argv[4] !== "headed", args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] });
let bad = 0;
const check = (ok, text) => { console.log(ok ? "PASS" : "FAIL", text); if (!ok) bad++; };
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
try {
	const pages = await Promise.all(Array.from({ length: people }, async (_, i) => {
		const p = await browser.newPage();
		p.on("pageerror", (e) => check(false, `page ${i}: ${e.message}`));
		await p.goto(`http://127.0.0.1:${server.address().port}/?id=${i}`);
		await p.waitForFunction(() => window.line);
		await wait(300);
		await p.evaluate(() => line.want(true));
		await p.waitForFunction(() => line.state === "on", undefined, { timeout: 15000 });
		await p.evaluate(async () => { await line.turn("video", true); await line.turn("audio", true); });
		return p;
	}));
	await wait(2500);
	cameras.measure(); await wait(200); const a = cameras.stats, t = Date.now();
	await wait(seconds * 1000);
	cameras.measure(); await wait(200); const b = cameras.stats, took = Date.now() - t;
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
	await browser.close();
	cameras.stop();
	server.close();
}
console.log(bad ? `FAILED ${bad}` : "ALL PASS");
process.exit(bad ? 1 : 0);

// A table without the game: Chrome pages with a test picture and the real camera process of the organizer's computer.
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { chromium } from "playwright-core";

process.env.SHOWBASE_TRANSPORT = "prefer-direct";
process.env.SHOWBASE_ACCEPT_IP_EXPOSURE = "yes";
export const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));
const html = `<!doctype html><meta charset="utf-8"><body style="background:#111;color:#fff"><script type="module">
import { CameraLine } from "/games/poker/public/camera.js";
const id = new URLSearchParams(location.search).get("id");
const line = window.line = new CameraLine({ send: (op, data) => fetch("/say?id=" + id, { method: "POST", body: JSON.stringify({ op, ...data }) }), changed: draw, say: (t) => (window.said = t) });
const shown = window.shown = {};
function draw() { for (let s = 0; s < 9; s++) { const stream = line.picture(s); if (stream && shown[s]?.srcObject !== stream) { const v = shown[s] ??= document.createElement("video"); v.muted = v.autoplay = v.playsInline = true; v.width = 240; v.srcObject = stream; document.body.append(v); } } }
new EventSource("/news?id=" + id).onmessage = (e) => line.news(JSON.parse(e.data));
window.stats = async () => { const o = { state: line.state, level: line.level, speaking: [...line.speaking] }; for (const s of (await line.pc.getStats()).values()) { if (s.type === "inbound-rtp" && s.kind === "video" && s.framesDecoded) o[s.mid] = { frames: s.framesDecoded, fps: s.framesPerSecond, got: s.packetsReceived, lost: s.packetsLost, nack: s.nackCount, freezes: s.freezeCount, pli: s.pliCount, width: s.frameWidth }; if (s.type === "inbound-rtp" && s.kind === "audio" && s.packetsReceived) o[s.mid] = s.packetsReceived; if (s.type === "outbound-rtp" && s.kind === "video") o.up = { fps: s.framesPerSecond, kbit: Math.round(s.targetBitrate / 1000), nack: s.nackCount, pli: s.pliCount, again: s.retransmittedPacketsSent, by: s.qualityLimitationReason }; } return o; };
</script>`;

/** `line`: how the line of the organizer is; see narrow-line-library.mjs. */
export async function lab({ line, headed = false } = {}) {
	if (line) {
		process.env.SHOWBASE_TEST_LINE = JSON.stringify(line);
		process.env.NODE_OPTIONS = `--import=${new URL("./narrow-line.mjs", import.meta.url).href}`;
	}
	const { Cameras } = await import("../../dist/apps/host-cli/cameras.js");
	const cameras = new Cameras();
	const queues = new Map(), places = new Map();
	const seat = (id) => (Number(id) < 9 ? Number(id) : null);
	const answers = [];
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
				if (m.answer) answers.push(body.length);
				if (m.op === "camera") m.open ? cameras.open(id, (news) => queues.get(id)?.(news), false) : m.answer ? cameras.answer(id, m.n, m.answer) : cameras.close(id);
				if (m.op === "cam" || m.op === "camera") {
					if (m.op === "cam") places.set(id, { video: m.video, audio: m.audio });
					if (places.has(id)) cameras.place(id, seat(id), places.get(id));
				}
				r.end();
			});
			return;
		}
		if (url.pathname.endsWith(".js")) return void r.writeHead(200, { "content-type": "text/javascript" }).end(readFileSync(`dist${url.pathname}`));
		r.writeHead(200, { "content-type": "text/html" }).end(html);
	}).listen(0, "127.0.0.1");
	await new Promise((ok) => server.once("listening", ok));
	const browser = await chromium.launch({ channel: "chrome", headless: !headed, args: ["--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"] });
	return {
		cameras, answers,
		/** Somebody sits down with the camera and the microphone on. */
		async enter(i, failed = (error) => console.error(error)) {
			const p = await browser.newPage();
			p.on("pageerror", (e) => failed(`page ${i}: ${e.message}`));
			await p.goto(`http://127.0.0.1:${server.address().port}/?id=${i}`);
			await p.waitForFunction(() => window.line);
			await wait(300);
			await p.evaluate(() => line.want(true));
			await p.waitForFunction(() => line.state === "on", undefined, { timeout: 20000 });
			await p.evaluate(async () => { await line.turn("video", true); await line.turn("audio", true); });
			return p;
		},
		async measure() {
			cameras.stats = undefined;
			cameras.measure();
			for (let i = 0; i < 40 && !cameras.stats; i++) await wait(50);
			return cameras.stats;
		},
		async close() {
			await browser.close();
			cameras.stop();
			server.close();
		},
	};
}

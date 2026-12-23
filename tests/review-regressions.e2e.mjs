// Regressions from the external review of 0.5.7 (2026-12-16), kept as standard checks since 0.5.8.
// Loopback rooms, temporary data and a test identity only: no .env, provider or production calls.
// Needs `pnpm build`, `pnpm run build:site` and the SIGame engine (`dotnet build games/sigame/host -c Release`).
import assert from "node:assert/strict";
import { randomBytes, randomFillSync, randomUUID } from "node:crypto";
import { mkdtempDisposableSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { pathToFileURL } from "node:url";

const require = createRequire(resolve("package.json"));
const { chromium } = require("playwright-core");
const { PNG } = require("pngjs");
const local = (file) => import(pathToFileURL(resolve(file)).href);
const { TwitchFlow } = await local("dist/apps/platform/twitch-flow.js");
const { openQuiz } = await local("dist/games/quiz/showbase.js");
const { openLotomal } = await local("games/lotomal-original/showbase.mjs");
const { stand, processFor, sleep, freePort, tone } = await local("tests/stand.mjs");
const { browserArgs } = await local("tests/cloudflare.mjs");
const { zip } = await local("dist/tests/fixtures/quiz-zip.js");
const { testPack } = await local("dist/tests/fixtures/quiz-draft.js");
const { findHelper } = await local("dist/games/quiz/helper.js");
const engine = findHelper();
assert.ok(engine, "Build the SIGame engine first");
// A developer shell must not route the fixture to other services. The engine of this system stays: a room finds it by this name.
for (const key of Object.keys(process.env)) if (key.startsWith("SHOWBASE_") && key !== "SHOWBASE_SIGAME_HOST") delete process.env[key];

test("Twitch keeps the invitation of every game", () => {
	const flow = new TwitchFlow("https://site.example", randomBytes(32).toString("base64url"));
	for (const path of ["lotomal", "quiz", "wheel"]) {
		const returnTo = `/${path}/?room=ABCDEF12`;
		const { cookie } = flow.begin(new URLSearchParams({ returnTo }));
		assert.equal(flow.read(cookie).route, returnTo);
	}
});

async function quizRoom(t, name) {
	const dir = mkdtempDisposableSync(join(tmpdir(), "sb-quiz-review-"));
	const app = openQuiz({
		data: dir.path,
		link: (k) => (k === "player" ? "https://site.example/quiz/?room=ABCDEF12" : `http://127.0.0.1:47000/quiz/${k}`),
		host: { name },
		helper: engine,
	});
	t.after(async () => {
		app.close();
		await sleep(850);
		assert.equal(dirname(dir.path), tmpdir());
		dir.remove();
	});
	const host = [];
	const guest = [];
	const player = { id: "alice", role: "player", name: "Alice" };
	app.connect("local/owner", { id: "owner-seat", role: "owner", name }, (frame) => host.push(frame), false);
	app.connect("guest", player, (frame) => guest.push(frame), true);
	// No built-in pack since 0.5.9: the organizer saves one from the editor, which chooses it.
	const draft = join(dir.path, "pack.json");
	writeFileSync(draft, JSON.stringify(testPack));
	app.receive("local/owner", { op: "draft-token", cid: "token" });
	for (let i = 0; i < 200 && !host.some((f) => f.ack === "token"); i++) await sleep(25);
	const token = host.find((f) => f.ack === "token")?.token;
	assert.ok(token, "No upload token");
	const saved = await app.upload(token, draft, statSync(draft).size);
	assert.equal(saved.status, 200);
	const packReady = () => host.filter((x) => x.lobby).at(-1)?.lobby.packId === saved.body.pack.id;
	for (let i = 0; i < 200 && !packReady(); i++) await sleep(25);
	assert.ok(packReady(), "The saved pack is not chosen");
	app.receive("local/owner", { op: "start", cid: "launch" });
	for (let i = 0; i < 200; i++) {
		if (host.some((f) => f.ack === "launch")) break;
		await sleep(50);
	}
	for (let i = 0; i < 100 && !(guest.some((f) => f.seat) && host.some((f) => f.seat)); i++) await sleep(50);
	return { app, host, guest, player };
}

for (const name of ["_Host123", "Normal123"])
	test(`SIGame confirms the start only with a ready table (organizer «${name}»)`, async (t) => {
		const { host, guest } = await quizRoom(t, name);
		const ack = host.find((x) => x.ack === "launch");
		const running = host.filter((x) => x.lobby).at(-1)?.lobby.running;
		const seats = [host, guest].filter((stream) => stream.some((x) => x.seat?.result === "Success")).length;
		t.diagnostic(JSON.stringify({ ack: ack?.ok, running, seats }));
		assert.ok(ack, "No answer to «Начать игру»");
		assert.ok(ack.ok ? running && seats === 2 : !running, "Success without seats, or a running flag after a failure");
		// An organizer name the engine would refuse is cleaned up, so the game starts.
		assert.equal(ack.ok, true);
	});

test("A message repeated after a reconnect has one effect", async (t) => {
	const { app, host, guest, player } = await quizRoom(t, "Normal123");
	assert.ok(guest.some((f) => f.seat?.result === "Success"));
	const message = { op: "say", cid: "qa-message", text: "Hello QA" };
	app.receive("guest", message);
	await sleep(200);
	app.disconnect("guest");
	app.connect("guest2", player, (frame) => guest.push(frame), true);
	app.receive("guest2", message);
	await sleep(250);
	assert.equal(host.flatMap((f) => f.si ?? []).filter((x) => x.Text === message.text).length, 1);
	assert.equal(guest.filter((f) => f.ack === "qa-message" && f.ok).length, 2, "Both sends get an answer");
});

test("Lotomal refuses a spectator instead of dealing a card", (t) => {
	const dir = mkdtempDisposableSync(join(tmpdir(), "sb-lotomal-review-"));
	const app = openLotomal({ file: join(dir.path, "lotomal.sqlite"), link: () => "https://site.example/lotomal/?room=ABCDEF12" });
	t.after(() => {
		app.close();
		dir.remove();
	});
	const frames = [];
	app.connect("watcher", { id: "w1", role: "spectator", name: "Audience" }, (frame) => frames.push(frame), true);
	assert.deepEqual(
		frames.map((f) => f.refused),
		["NO_SPECTATORS"],
	);
	app.receive("watcher", { op: "http", id: "h1", method: "GET", path: "/api/session" });
	assert.equal(frames.length, 1, "A refused spectator gets nothing else");
});

async function room(t, game) {
	const lab = await stand({
		SHOWBASE_GAME_ID: game,
		SHOWBASE_ALLOW_GUEST_CODES: "yes",
		SHOWBASE_TRANSPORT: "prefer-direct",
		SHOWBASE_ACCEPT_IP_EXPOSURE: "yes",
	});
	let browser;
	t.after(async () => {
		try {
			await browser?.close();
		} finally {
			await lab.close();
		}
	});
	const device = await lab.setup("fixture");
	const relay = await lab.relay();
	const host = await lab.host(device);
	await host.ready("room_online");
	browser = await chromium.launch({ channel: "chrome", headless: true, args: browserArgs });
	const tickets = new Map();
	async function open(url, profile, watch) {
		const ctx = await browser.newContext({ viewport: { width: 1280, height: 820 } });
		const page = await ctx.newPage();
		page.setDefaultTimeout(16000);
		// Real Host, games, browser, RTC and local signaling; only the test identity comes from here.
		await ctx.route("**/*", (route) => {
			const u = new URL(route.request().url());
			if (u.hostname !== "127.0.0.1") return route.abort();
			if (u.pathname === "/api/play-ticket") {
				// null: a visitor who has not signed in on the site.
				if (profile === null) return route.fulfill({ status: 401, json: { error: "Войдите через Twitch." } });
				const name = typeof profile === "function" ? profile() : profile;
				if (!tickets.has(name)) tickets.set(name, randomUUID());
				return route.fulfill({ json: { name, ticket: tickets.get(name) } });
			}
			if (u.pathname === "/api/logout") return route.fulfill({ json: { ok: true } });
			return route.continue();
		});
		if (watch) await page.addInitScript(watch);
		await page.goto(url, { waitUntil: "domcontentloaded" });
		return page;
	}
	const owner = await open(host.links.local_owner, "Owner");
	const start = owner.getByRole("button", { name: "Начать игру" });
	// The counter, the module of our own checks, has another first screen.
	if (game !== "showbase.test-game") await start.waitFor();
	return {
		links: host.links, open, owner, start, host, relay, data: device.env.SHOWBASE_DATA,
		// The program keeps its local address over a restart; the organizer's page comes back by it.
		again: () => lab.host({ env: { ...device.env, SHOWBASE_LOCAL_PORT: new URL(host.links.local_owner).port } }),
	};
}

test("A signed-out player gets a working Twitch button on the quiz invitation", async (t) => {
	const { links, open } = await room(t, "quiz-board");
	const guest = await open(links.player, null);
	const signIn = guest.getByRole("link", { name: "Войти через Twitch" });
	await signIn.waitFor();
	// 0.5.8 drew the waiting screen («Войдите на сайте, чтобы играть») over it: the click must reach the link.
	await signIn.click({ trial: true });
	const href = new URL(await signIn.getAttribute("href"), links.player);
	assert.equal(href.pathname, "/api/twitch/start");
	assert.match(href.searchParams.get("returnTo") ?? "", /^\/quiz\/\?room=[A-F0-9]{8}$/);
});

// Whoever opens yesterday's link used to be sent to Twitch first and learned only then that nobody plays.
for (const id of ["quiz-board", "lotomal"]) {
	test(`A signed-out player of ${id} reads that the lobby is closed before signing in, and sees it open again`, async (t) => {
		const { links, open, host, relay, again } = await room(t, id);
		const player = await open(links.player, "Игрок");
		await player.locator("body:not(:has(.gate, .sb-gate))").waitFor();
		host.child.kill("SIGKILL");
		await host.done;
		const guest = await open(links.player, null);
		await guest.getByRole("heading", { name: "Ведущий не в сети" }).waitFor();
		// Signing in beforehand stays possible.
		await guest.getByRole("link", { name: "Войти через Twitch" }).click({ trial: true });
		const back = await again();
		await back.ready("room_online");
		await guest.getByText("Играем по Twitch").waitFor({ timeout: 30000 });
		// The organizer closes the lobby for good: the program withdraws it, and the server knows no such room any more.
		const code = new URL(links.player).searchParams.get("room");
		const other = links.player.replace(code, code === "00000000" ? "11111111" : "00000000");
		relay.withdraw?.("00000000");
		relay.withdraw?.("11111111");
		await (await open(other, null)).getByRole("heading", { name: "Лобби закрыто" }).waitFor();
		if (!relay.withdraw) return;
		relay.withdraw(code);
		back.child.kill("SIGKILL");
		await back.done;
		await player.getByText("Лобби закрыто. Если ведущий откроет новое").first().waitFor({ timeout: 60000 });
	});
}

// The small pack of the installed check, uploaded on the organizer's screen as an organizer would: since 0.5.9
// there is no built-in pack.
const smallPack = readFileSync("scripts/quiz-installed.mjs", "utf8").match(/<\?xml[^\n]*<\/package>/)[0];
async function choosePack(
	owner,
	picture = PNG.sync.write({ width: 2, height: 2, data: Buffer.alloc(16, 255) }),
	{ content = smallPack, files = [{ name: "Images/флаг.png", data: picture }], whole = false, light = false } = {},
) {
	const sent = () => owner.evaluate(() => performance.getEntriesByType("resource").filter((e) => e.name.endsWith("/app/upload") && e.responseEnd).length);
	const before = await sent();
	// `whole`: no light copy of the picture, as when it would not be lighter; the players take the one of the pack.
	if (whole) await owner.evaluate(() => { HTMLCanvasElement.prototype.toBlob = (done) => done(null); });
	await owner.locator('input[type=file][accept=".siq"]').setInputFiles({
		name: "qa.siq",
		mimeType: "application/octet-stream",
		buffer: zip([
			{ name: "content.xml", data: content },
			...files,
		]),
	});
	await owner.locator(".storage-card", { hasText: "Проверка установки" }).getByText("Выбран").waitFor();
	// `light`: the copy for the players is ready too. One sending for the pack, one for the copy.
	if (!light) return;
	for (let i = 0; i < 150 && (await sent()) < before + 2; i++) await sleep(200);
	assert.equal(await sent(), before + 2, "The light copy of the picture was not made");
}

async function seat(page) {
	await page.waitForFunction(() => !!window.showbaseSigame?.join);
	return page.evaluate(async () => {
		const record = await Promise.race([window.showbaseSigame.join(), new Promise((ok) => setTimeout(() => ok({}), 7000))]);
		return { role: record.role, result: record.result, name: record.name };
	});
}

for (const viaCode of [false, true])
	test(`The last SIGame seat, ${viaCode ? "code typed on the site" : "direct link"}`, async (t) => {
		const { links, open, owner, start } = await room(t, "quiz-board");
		await sleep(600);
		const places = Number(await owner.locator("#players").inputValue());
		assert.ok(places >= 2 && places <= 12);
		await choosePack(owner);
		await start.click();
		await owner.waitForURL(/\/quiz\/\?room=/, { waitUntil: "commit" });
		assert.equal((await seat(owner)).role, "Showman");
		for (let i = 1; i < places; i++) assert.equal((await seat(await open(links.player, `control${i}`))).role, "Player");
		const entry = new URL(links.player);
		// The public site sends a typed code to /lotomal/ (apps/store/main.ts); the page hands a quiz room over.
		if (viaCode) entry.pathname = "/lotomal/";
		const last = await open(entry.href, "FinalPlayer");
		await last.waitForURL(/\/quiz\/\?room=/);
		const result = await seat(last);
		t.diagnostic(JSON.stringify({ places, ...result }));
		assert.equal(result.role, "Player");
		assert.equal(result.name, "FinalPlayer");
	});

async function toTheBoard(player, owner) {
	for (const p of [player, owner]) await p.getByRole("button", { name: "Готов к игре" }).click();
	const board = player.getByText("Столицы", { exact: true });
	// The show introduces the pack and the round at its own pace; a busy machine is slower still.
	for (let i = 0; i < 60 && !(await board.isVisible()); i++) {
		const next = owner.getByRole("button", { name: "Дальше" });
		if (await next.isEnabled().catch(() => false)) await next.click().catch(() => {});
		await sleep(1000);
	}
}

function mediaMetrics() {
	const send = RTCDataChannel.prototype.send;
	const seen = new WeakSet();
	const info = { requests: 0, rejections: [], closes: 0, ms: 0 };
	window.testInfo = info;
	let begin;
	RTCDataChannel.prototype.send = function (frame) {
		if (!seen.has(this)) {
			seen.add(this);
			this.addEventListener("close", () => info.closes++);
			this.addEventListener("message", (e) => {
				try {
					const obj = JSON.parse(e.data);
					if (obj.type === "reject") info.rejections.push(obj.code);
				} catch {
					/* A binary or partial frame */
				}
			});
		}
		try {
			if (frame !== "showbase:keepalive" && JSON.parse(frame)?.payload?.op === "media") {
				begin ??= Date.now();
				info.requests++;
				info.ms = Date.now() - begin;
			}
		} catch {
			/* Not a JSON frame */
		}
		return send.call(this, frame);
	};
}

for (const [width, height] of [
	[256, 180],
	[1024, 720],
])
	test(`SIGame shows a ${width}×${height} PNG without losing the channel`, async (t) => {
		const img = PNG.sync.write({ width, height, data: randomFillSync(Buffer.alloc(4 * width * height)) });
		const { links, open, owner, start } = await room(t, "quiz-board");
		const player = await open(links.player, "PlayerQA", mediaMetrics);
		await player.getByText("Ведущий ещё выбирает пак. Игра начнётся здесь сама.").waitFor();
		await choosePack(owner, img, { whole: true });
		// This check is about the channel: a busy machine may take longer than the five seconds given for the button.
		await owner.getByText("Тонкие настройки").click();
		await owner.getByLabel(/^Нажатие кнопки/).fill("60");
		await owner.getByLabel(/^Нажатие кнопки/).press("Tab");
		await start.click();
		await owner.waitForURL(/\/quiz\/\?room=/, { waitUntil: "commit" });
		await toTheBoard(player, owner);
		const seen = async () => {
			const [one, other] = await Promise.all([player, owner].map((page) => page.evaluate(() => document.body.innerText.replace(/\s+/g, " ").slice(0, 900))));
			return `\nThe player: ${one}\nThe organizer: ${other}`;
		};
		await player.locator(".roundTable.selectable .questHeader.active", { hasText: "100" }).first().click({ timeout: 45000 }).catch(async (error) => {
			throw Error(error.message.split("\n")[0] + (await seen()));
		});
		const asked = await seen();
		const visible = await player
			.locator("img[src^='blob:']")
			.first()
			.waitFor({ timeout: 60000 })
			.then(() => true)
			.catch(() => false);
		const metrics = await player.evaluate(() => window.testInfo);
		t.diagnostic(JSON.stringify({ bytes: img.length, visible, ...metrics }));
		assert.ok(visible && metrics.closes === 0 && !metrics.rejections.length, `The picture did not show, or the channel was lost: ${JSON.stringify(metrics)}\nAt the press:${asked}\nNow:${visible || (await seen())}`);
	});

/** Every direct channel of the page, and a way to say about one what a browser says when the line falls silent. */
function watchedChannels() {
	const Native = window.RTCPeerConnection;
	window.channels = [];
	window.RTCPeerConnection = class extends Native {
		constructor(...args) {
			super(...args);
			window.channels.push(this);
			this.addEventListener("datachannel", (e) => {
				this.line = e.channel;
			});
		}
		get connectionState() {
			return this.said ?? super.connectionState;
		}
		say(state) {
			this.said = state;
			this.dispatchEvent(new Event("connectionstatechange"));
		}
	};
}
// "disconnected" is a silence, not an end: until 1.1.0 every page left a living channel at once and came back by a
// new one, in the middle of a question.
for (const id of ["quiz-board", "lotomal", "showbase.test-game"])
	test(`${id}: a short silence keeps the direct channel, a long one brings a new one`, async (t) => {
		const { links, open } = await room(t, id);
		const player = await open(links.player, "PlayerQA", watchedChannels);
		if (id === "showbase.test-game") {
			await player.getByLabel("Имя", { exact: true }).fill("PlayerQA");
			await player.getByRole("button", { name: "Войти" }).click();
		}
		const lines = () => player.evaluate(() => window.channels.map((pc) => pc.line?.readyState));
		const settled = async (wanted, within) => {
			for (const end = Date.now() + within; JSON.stringify(await lines()) !== JSON.stringify(wanted); await sleep(100))
				assert.ok(Date.now() < end, `Expected ${wanted}, the channels are ${await lines()}`);
		};
		await settled(["open"], 20000);
		await player.evaluate(() => window.channels[0].say("disconnected"));
		await sleep(2000);
		assert.deepEqual(await lines(), ["open"], "The page left the channel at the first silence");
		await player.evaluate(() => window.channels[0].say("connected"));
		// Longer than the page waits: the old alarm must be off.
		await sleep(3500);
		assert.deepEqual(await lines(), ["open"], "The page left a channel that had come back");
		await player.evaluate(() => window.channels[0].say("disconnected"));
		await settled(["closed", "open"], 20000);
	});

// Every answer with a part of a file comes a quarter of a second late, as from the other side of the world.
function farAway() {
	const send = RTCDataChannel.prototype.send;
	RTCDataChannel.prototype.send = function (frame) {
		let media = false;
		try {
			media = JSON.parse(frame)?.payload?.op === "media";
		} catch {
			/* Not a JSON frame */
		}
		if (!media) return send.call(this, frame);
		setTimeout(() => send.call(this, frame), 250);
	};
}

test("The organizer's screen saves a pack from the editor and makes a light copy of a heavy picture", async (t) => {
	const { links, open, owner, start } = await room(t, "quiz-board");
	await owner.getByRole("tab", { name: "Создать пак" }).click();
	await owner.getByRole("textbox", { name: "Название пака" }).fill("Пак из редактора");
	for (const field of await owner.locator("#packs input:visible, #packs textarea:visible").all())
		if (!(await field.inputValue())) await field.fill("Столица", { timeout: 2000 });
	await owner.getByRole("button", { name: "Сохранить пак" }).click();
	await owner.getByText("Пак «Пак из редактора» сохранён и выбран").waitFor();
	await owner.locator(".storage-card", { hasText: "Пак из редактора" }).getByText("Выбран").waitFor();

	const player = await open(links.player, "PlayerQA", mediaMetrics);
	await player.getByText("Ведущий ещё выбирает пак. Игра начнётся здесь сама.").waitFor();
	const img = PNG.sync.write({ width: 1024, height: 720, data: randomFillSync(Buffer.alloc(4 * 1024 * 720)) });
	await choosePack(owner, img, { light: true });
	await start.click();
	await owner.waitForURL(/\/quiz\/\?room=/, { waitUntil: "commit" });
	await toTheBoard(player, owner);
	await player.locator(".roundTable.selectable .questHeader.active", { hasText: "100" }).first().click({ timeout: 60000 });
	const picture = player.locator("img[src^='blob:']").first();
	await picture.waitFor({ timeout: 30000 });
	const { requests } = await player.evaluate(() => window.testInfo);
	const size = await picture.evaluate(async (e) => {
		await e.decode();
		return { width: e.naturalWidth, height: e.naturalHeight };
	});
	t.diagnostic(`${img.length} bytes of the pack went to the player in ${requests} parts`);
	assert.deepEqual(size, { width: 1024, height: 720 });
	assert.ok(requests < 25, `The player took the picture in ${requests} parts`);
	assert.equal(await owner.locator("img[src^='/app/media/']").count(), 1, "The organizer's own table shows the picture of the pack");
	// A rule changed at the table is seen there at once.
	await owner.getByRole("button", { name: "ℹ" }).click();
	for (const rule of ["useApellations", "displayLabels", "validateEqualAnswersSeparately"]) {
		const box = owner.locator(`#${rule}-input`);
		const was = await box.isChecked();
		await box.click();
		for (let i = 0; i < 50 && (await box.isChecked()) === was; i++) await sleep(100);
		assert.equal(await box.isChecked(), !was, `${rule} does not switch`);
	}
});

test("A player far from the organizer reads the question at once and sees a 3 MB picture before the question is over", async (t) => {
	const img = PNG.sync.write({ width: 1024, height: 720, data: randomFillSync(Buffer.alloc(4 * 1024 * 720)) });
	const { links, open, owner, start } = await room(t, "quiz-board");
	const player = await open(links.player, "PlayerQA", farAway);
	await player.getByText("Ведущий ещё выбирает пак. Игра начнётся здесь сама.").waitFor();
	await choosePack(owner, img, { light: true });
	await start.click();
	await owner.waitForURL(/\/quiz\/\?room=/, { waitUntil: "commit" });
	await toTheBoard(player, owner);
	await listen(player);
	await player.locator(".roundTable.selectable .questHeader.active", { hasText: "100" }).first().click({ timeout: 60000 });
	const words = player.getByText("Столица Франции?").first();
	await words.waitFor();
	assert.equal(await player.locator("img[src^='blob:']").count(), 0, "The words waited for the picture");
	await player.locator("img[src^='blob:']").first().waitFor({ timeout: 30000 });
	const heard = await player.evaluate(() => ({ now: Date.now(), list: window.heard }));
	const at = (start) => heard.list.find((m) => m.text.startsWith(start) && (start !== "CONTENT\n" || m.text.includes("image")))?.at;
	const asked = at("CONTENT\n");
	const course = heard.list.filter((m) => m.at >= asked).map((m) => `${m.at - asked} ${m.text.slice(0, 40).replaceAll("\n", " ")}`);
	t.diagnostic(`The picture came ${heard.now - asked} ms after its question. ${JSON.stringify(course)}`);
	for (const end of ["RIGHT_ANSWER_START", "RIGHTANSWER", "QUESTION_END"])
		assert.equal(at(end), undefined, `The question was over before the picture came: ${JSON.stringify(course)}`);
});

// A question of one theme with the given items; the theme's name is what `toTheBoard` waits for.
const packOf = (questions) =>
	smallPack.replace(/<questions>.*<\/questions>/, `<questions>${questions.join("")}</questions>`);
const question = (price, items) =>
	`<question price="${price}"><params><param name="question" type="content">${items}</param></params><right><answer>Рим</answer></right></question>`;

// What the engine says to this page, with the time it came, and what the page really plays.
function watchMedia() {
	window.played = [];
	const start = AudioBufferSourceNode.prototype.start;
	AudioBufferSourceNode.prototype.start = function (...args) {
		window.played.push({ what: "sound", seconds: this.buffer?.duration ?? 0, at: Date.now() });
		return start.apply(this, args);
	};
	for (const name of ["playing", "ended"])
		document.addEventListener(name, () => window.played.push({ what: `video ${name}`, at: Date.now() }), true);
	window.blocked = [];
	document.addEventListener("securitypolicyviolation", (e) => window.blocked.push(`${e.violatedDirective} ${e.blockedURI}`));
}
const listen = (page) =>
	page.evaluate(() => {
		window.heard = [];
		window.showbaseSigame.onMessage((m) => window.heard.push({ text: m.Text, at: Date.now() }));
	});

test("SIGame plays the sound and the video of a pack to a player away from the organizer, and the game goes on when they end", async (t) => {
	const { links, open, owner, start } = await room(t, "quiz-board");
	const player = await open(links.player, "PlayerQA", watchMedia);
	await player.getByText("Ведущий ещё выбирает пак. Игра начнётся здесь сама.").waitFor();
	// The browser draws the clip itself: a moving square, about two seconds of it.
	const clip = Buffer.from(
		await owner.evaluate(async () => {
			const canvas = Object.assign(document.createElement("canvas"), { width: 160, height: 90 });
			const ctx = canvas.getContext("2d");
			const recorder = new MediaRecorder(canvas.captureStream(25), { mimeType: "video/webm" });
			const parts = [];
			recorder.ondataavailable = (e) => parts.push(e.data);
			const done = new Promise((ok) => (recorder.onstop = ok));
			recorder.start();
			for (let i = 0; i < 50; i++) {
				ctx.fillStyle = "#123";
				ctx.fillRect(0, 0, 160, 90);
				ctx.fillStyle = "#fc0";
				ctx.fillRect(i * 2, 20, 40, 40);
				await new Promise((ok) => setTimeout(ok, 40));
			}
			recorder.stop();
			await done;
			const bytes = new Uint8Array(await new Blob(parts).arrayBuffer());
			return btoa(Array.from(bytes, (b) => String.fromCharCode(b)).join(""));
		}),
		"base64",
	);
	assert.ok(clip.length > 1000, "No clip to show");
	await choosePack(owner, undefined, {
		content: packOf([
			question(100, '<item type="audio" isRef="True" placement="background">гимн.wav</item>'),
			question(200, '<item type="video" isRef="True" placement="screen">город.webm</item>'),
		]),
		files: [
			{ name: "Audio/гимн.wav", data: tone(1.7) },
			{ name: "Video/город.webm", data: clip },
		],
	});
	await start.click();
	await owner.waitForURL(/\/quiz\/\?room=/, { waitUntil: "commit" });
	await toTheBoard(player, owner);
	await listen(player);
	// Somebody who comes by the link in the middle and has not touched the page: the browser forbids it to sound.
	// Every look of Playwright into a page counts as a touch, so this one tells of itself.
	const untouched = [];
	let late;
	for (const [price, kind] of [["100", "sound"], ["200", "video"]]) {
		await player.getByText(price, { exact: true }).first().click({ timeout: 60000 });
		const state = () => player.evaluate(() => ({ heard: window.heard, played: window.played, blocked: window.blocked }));
		// The engine lets a sound or a video without a length of its own run for two minutes unless the pages say it
		// has ended; then the players may press. A silent or a lost file leaves the table waiting.
		let content;
		let press;
		let now;
		for (let i = 0; i < 160 && !press; i++) {
			await sleep(250);
			now = await state();
			const from = now.heard.findLastIndex((m) => m.text.startsWith("CONTENT\n") && m.text.includes(kind === "sound" ? "audio" : "video"));
			content = now.heard[from];
			press = from < 0 ? undefined : now.heard.slice(from).find((m) => m.text.startsWith("TRY"));
		}
		const words = `${JSON.stringify(now.played)} ${JSON.stringify(now.blocked)} ${JSON.stringify(now.heard.map((m) => m.text.slice(0, 60)))}`;
		assert.ok(content, `The ${kind} did not come: ${words}`);
		assert.ok(
			kind === "sound" ? now.played.some((p) => p.what === "sound" && Math.abs(p.seconds - 1.7) < 0.1) : now.played.some((p) => p.what === "video playing"),
			`The ${kind} was not played: ${words}`,
		);
		assert.ok(press, `The game still waits for the ${kind} after 40 seconds: ${words}`);
		t.diagnostic(`${kind}: the players may press ${press.at - content.at} ms after it came`);
		assert.ok(press.at - content.at < 20000, `The game waited for the ${kind} for ${press.at - content.at} ms`);
		assert.deepEqual(now.blocked, []);
		if (kind === "sound") {
			// The border that runs out while the players may press must leave a weak phone its time for the button: until
			// 0.9.0 it changed the size of four bars in every frame, and the page did nothing else.
			const cdp = await player.context().newCDPSession(player);
			await cdp.send("Performance.enable");
			const layouts = async () => (await cdp.send("Performance.getMetrics")).metrics.find((m) => m.name === "LayoutCount").value;
			await player.locator(".topBorder.animate").waitFor();
			const before = await layouts();
			await sleep(1000);
			const made = (await layouts()) - before;
			t.diagnostic(`the running border: ${made} layouts in a second`);
			assert.ok(made < 20, `The running border makes ${made} layouts in a second`);
		}
		if (late) continue;
		late = await open(links.player, "LateQA", () => {
			for (const name of ["playing", "ended"])
				document.addEventListener(name, () => console.log(`late: ${name}, touched: ${navigator.userActivation.hasBeenActive}`), true);
		});
		late.on("console", (m) => m.text().startsWith("late: ") && untouched.push(m.text()));
		await player.waitForFunction(() => window.heard.some((m) => m.text.includes("LateQA")));
	}
	for (let i = 0; i < 40 && untouched.length < 2; i++) await sleep(250);
	assert.deepEqual(untouched, ["late: playing, touched: false", "late: ended, touched: false"], "An untouched page shows the video to its end");
	assert.equal(await player.getByText(/не поддерживается|не удалось|Ошибка/i).count(), 0, await player.evaluate(() => document.body.innerText));
});

test("SIGame: a page opened anew in the middle of its own turn still has the turn", { timeout: 110000 }, async (t) => {
	const { links, open, owner, start } = await room(t, "quiz-board");
	const player = await open(links.player, "PlayerQA");
	await player.getByText("Ведущий ещё выбирает пак").waitFor();
	await choosePack(owner);
	await start.click();
	await owner.waitForURL(/\/quiz\/\?room=/, { waitUntil: "commit" });
	await toTheBoard(player, owner);
	const question = player.locator(".roundTable.selectable .questHeader.active", { hasText: "100" }).first();
	await question.waitFor({ timeout: 30000 });
	await player.reload();
	await question.click({ timeout: 10000 });
	await player.locator("button.can-press:enabled").click({ timeout: 30000 });
	const yes = owner.locator("button.validationButton.acceptButton:visible").first();
	await yes.waitFor();
	await owner.reload();
	await yes.waitFor({ timeout: 10000 });
	// In a narrow panel the original client lays «×0.5» and «×2» over «Да»: press «Да» itself.
	await yes.evaluate((button) => button.click());
	await owner.getByText("PlayerQA: +100").first().waitFor();
});

test("SIGame: the table says why it stands still, and a player the organizer has removed reads it on the whole page", { timeout: 110000 }, async (t) => {
	const { links, open, owner, start, host, data, again } = await room(t, "quiz-board");
	const guests = [];
	for (const name of ["GuestLeft", "GuestStays", "GuestLate"]) guests.push(await open(links.player, name));
	const [left, stays, late] = guests;
	for (const guest of guests) await guest.getByText("Ведущий ещё выбирает пак").waitFor();
	await choosePack(owner);
	await start.click();
	await owner.waitForURL(/\/quiz\/\?room=/, { waitUntil: "commit" });
	for (const guest of guests) await guest.getByRole("button", { name: "Готов к игре" }).waitFor({ timeout: 30000 });
	const db = new DatabaseSync(join(data, "room.sqlite"), { readOnly: true });
	const { id } = db.prepare("SELECT id FROM sessions WHERE role='player' AND name='GuestLeft'").get();
	db.close();
	host.child.send({ kick: id });
	const removed = left.locator(".si-wait").getByText("Ведущий убрал вас из лобби.");
	await removed.waitFor();
	await sleep(6000);
	assert.ok(await removed.isVisible(), "The reason has disappeared from the page");
	assert.ok(await stays.locator(".si-wait").isHidden(), "The other player was told as well");
	// This one cannot get through until the next game is on.
	await late.getByRole("button", { name: "Готов к игре" }).click();
	const old = late.getByRole("button", { name: "Отмена готовности" });
	await old.waitFor();
	await late.evaluate(() => {
		const line = window.WebSocket;
		window.WebSocket = class extends line {
			constructor() {
				super("ws://127.0.0.1:9/");
			}
		};
		window.lineBack = () => (window.WebSocket = line);
	});
	host.child.kill();
	const notice = stays.locator("#table .pauseLogo.warning");
	await notice.waitFor();
	const words = await notice.innerText();
	assert.match(words, /Связь с ведущим прервалась|Ведущий сейчас не в сети|Соединение потеряно/);
	assert.ok(!words.includes("разорвано"), words);
	// The engine keeps a game in memory only: everybody hears that it is gone, and the organizer is back in the lobby.
	await again();
	await stays.getByText("Игра прервалась: компьютер ведущего перезапускал Showbase. Ждём, когда ведущий начнёт заново.").first().waitFor();
	await owner.waitForURL(/host\.html/, { waitUntil: "commit" });
	await owner.getByText("Игра прервалась").first().waitFor();
	await owner.getByRole("button", { name: "Начать игру" }).click();
	await stays.getByRole("button", { name: "Готов к игре" }).waitFor({ timeout: 30000 });
	await owner.getByRole("button", { name: "Готов к игре" }).waitFor({ timeout: 30000 });
	// The page still has the table of the game that is gone: it has to notice that this is another one.
	assert.ok(await old.isVisible());
	await late.evaluate(() => window.lineBack());
	await late.getByRole("button", { name: "Готов к игре" }).waitFor({ timeout: 30000 });
	assert.ok(await owner.getByText("GuestLate").first().isVisible());
	if (process.env.SHOTS) {
		await sleep(1500);
		await left.screenshot({ path: `${process.env.SHOTS}/removed.png` });
		await stays.screenshot({ path: `${process.env.SHOTS}/break.png` });
	}
});

test("Lotomal has no spectator link and gives a new account its own card", async (t) => {
	const { links, open, owner, start } = await room(t, "lotomal");
	assert.equal(links.spectator, undefined, "Lotomal's audience watches the stream (ADR 0027)");
	let profile = "TestA";
	const p = await open(links.player, () => profile);
	await p.getByText("Ждём начала игры").waitFor();
	await owner.getByText("2 / 1000").waitFor();
	await start.click();
	await p.getByText("Мой билет").waitFor();
	const card = () => p.locator(".cell[data-number]").evaluateAll((cs) => cs.map((c) => c.dataset.number).join(","));
	const info = () => p.evaluate(async () => (await window.labFetch("/api/session")).json());
	const a = await info();
	const old = await card();
	assert.equal(a.nickname, "TestA");
	assert.equal(old.split(",").length, 15);
	await p.evaluate(() => window.logoutTwitch());
	await p.waitForURL((u) => u.pathname === "/");
	profile = "TestB";
	await p.goto(links.player);
	await sleep(3000);
	if (await p.getByText("Мой билет").isVisible()) {
		const b = await info();
		const sameSeat = a.userId === b.userId && !!a.userId;
		const sameCard = old === (await card());
		t.diagnostic(JSON.stringify({ sameSeat, sameCard, nickname: b.nickname }));
		assert.ok(!sameSeat && !sameCard);
	}
});

test("The friends panel keeps a friend code being typed", async (t) => {
	const port = await freePort();
	const server = processFor("scripts/client-preview.mjs", process.env, [String(port)]);
	let browser;
	t.after(async () => {
		try {
			await browser?.close();
		} finally {
			await server.stop();
		}
	});
	browser = await chromium.launch({ headless: true, channel: "chrome" });
	const page = await browser.newPage({ viewport: { width: 1440, height: 820 } });
	await page.route("**/*", (r) => (new URL(r.request().url()).hostname === "127.0.0.1" ? r.continue() : r.abort()));
	// On a busy machine the browser may start before the preview server does.
	for (let i = 0; i < 150 && !(await fetch(`http://127.0.0.1:${port}/`).catch(() => undefined)); i++) await sleep(200);
	await page.goto(`http://127.0.0.1:${port}/?scene=idle`);
	await sleep(1250);
	const input = page.locator("#social .add-friend input").first();
	await input.fill("QA42");
	await sleep(20800);
	assert.equal(await input.inputValue(), "QA42");
	assert.equal(await page.locator("#social .add-friend button[type=submit]").first().getAttribute("aria-label"), "Добавить друга");
});

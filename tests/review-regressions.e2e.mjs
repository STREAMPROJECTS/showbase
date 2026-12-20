// Regressions from the external review of 0.5.7 (2026-12-16), kept as standard checks since 0.5.8.
// Loopback rooms, temporary data and a test identity only: no .env, provider or production calls.
// Needs `pnpm build`, `pnpm run build:site` and the SIGame engine (`dotnet build games/sigame/host -c Release`).
import assert from "node:assert/strict";
import { randomBytes, randomFillSync, randomUUID } from "node:crypto";
import { mkdtempDisposableSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

const require = createRequire(resolve("package.json"));
const { chromium } = require("playwright-core");
const { PNG } = require("pngjs");
const local = (file) => import(pathToFileURL(resolve(file)).href);
const { TwitchFlow } = await local("dist/apps/platform/twitch-flow.js");
const { openQuiz } = await local("dist/games/quiz/showbase.js");
const { openLotomal } = await local("games/lotomal-original/showbase.mjs");
const { stand, processFor, sleep, freePort } = await local("tests/stand.mjs");
const { zip } = await local("dist/tests/fixtures/quiz-zip.js");
const { testPack } = await local("dist/tests/fixtures/quiz-draft.js");
const engine = resolve("games/sigame/host/bin/Release/net10.0/win-x64/sigame-host.exe");
// A developer shell must not route the fixture to other services.
for (const key of Object.keys(process.env)) if (key.startsWith("SHOWBASE_")) delete process.env[key];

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
		helper: { command: engine, args: [] },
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
	await lab.relay();
	const host = await lab.host(device);
	await host.ready("room_online");
	browser = await chromium.launch({ channel: "chrome", headless: true });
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
	await start.waitFor();
	return { links: host.links, open, owner, start };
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

// The small pack of the installed check, uploaded on the organizer's screen as an organizer would: since 0.5.9
// there is no built-in pack.
const smallPack = readFileSync("scripts/quiz-installed.mjs", "utf8").match(/<\?xml[^\n]*<\/package>/)[0];
async function choosePack(owner, picture = PNG.sync.write({ width: 2, height: 2, data: Buffer.alloc(16, 255) })) {
	await owner.locator('input[type=file][accept=".siq"]').setInputFiles({
		name: "qa.siq",
		mimeType: "application/octet-stream",
		buffer: zip([
			{ name: "content.xml", data: smallPack },
			{ name: "Images/флаг.png", data: picture },
		]),
	});
	await owner.locator(".storage-card", { hasText: "Проверка установки" }).getByText("Выбран").waitFor();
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
		await choosePack(owner, img);
		await start.click();
		await owner.waitForURL(/\/quiz\/\?room=/, { waitUntil: "commit" });
		for (const p of [player, owner]) await p.getByRole("button", { name: "Готов к игре" }).click();
		const board = player.getByText("Столицы", { exact: true });
		// The show introduces the pack and the round at its own pace; a busy machine is slower still.
		for (let i = 0; i < 60 && !(await board.isVisible()); i++) {
			const next = owner.getByRole("button", { name: "Дальше" });
			if (await next.isEnabled().catch(() => false)) await next.click().catch(() => {});
			await sleep(1000);
		}
		await player.getByText("100", { exact: true }).first().click({ timeout: 45000 }).catch(async (error) => {
			const seen = (page) => page.evaluate(() => document.body.innerText.replace(/\s+/g, " ").slice(0, 900));
			throw Error(`${error.message.split("\n")[0]}\nThe player: ${await seen(player)}\nThe organizer: ${await seen(owner)}`);
		});
		const visible = await player
			.locator("img[src^='blob:']")
			.first()
			.waitFor({ timeout: 30000 })
			.then(() => true)
			.catch(() => false);
		const metrics = await player.evaluate(() => window.testInfo);
		t.diagnostic(JSON.stringify({ bytes: img.length, visible, ...metrics }));
		assert.ok(visible && metrics.closes === 0 && !metrics.rejections.length, "The picture did not show, or the channel was lost");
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
	await page.goto(`http://127.0.0.1:${port}/?scene=idle`);
	await sleep(1250);
	const input = page.locator("#social .add-friend input").first();
	await input.fill("QA42");
	await sleep(20800);
	assert.equal(await input.inputValue(), "QA42");
	assert.equal(await page.locator("#social .add-friend button[type=submit]").first().getAttribute("aria-label"), "Добавить друга");
});

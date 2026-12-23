// The poker table with real browsers: the organizer's screen, phones with cameras, an operator, a viewer and the OBS
// scene over the real Host and relay. Chrome brings a camera and a microphone of its own; nothing real is switched on.
// SHOWBASE_SHOTS=<folder> keeps pictures of every screen for the eye.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test, { after, before, describe } from "node:test";
import { chromium } from "playwright-core";
import { atOnce, browserArgs } from "./cloudflare.mjs";
import { sleep, stand } from "./stand.mjs";

const shots = process.env.SHOWBASE_SHOTS;
if (shots) mkdirSync(shots, { recursive: true });
let browser;
before(async () => {
	browser = await chromium.launch({
		channel: process.env.SHOWBASE_BROWSER ?? "chrome",
		args: ["--autoplay-policy=no-user-gesture-required", "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream", ...browserArgs],
	});
});
after(() => browser.close());

const phone = { width: 390, height: 844 }, desktop = { width: 1440, height: 900 }, scene = { width: 1920, height: 1080 };
async function room(t, options = {}) {
	const lab = await stand({ SHOWBASE_GAME_ID: "poker-table", SHOWBASE_TRANSPORT: "prefer-direct", SHOWBASE_ACCEPT_IP_EXPOSURE: "yes", SHOWBASE_HOST_NAME: "Ольга", ...options });
	t.after(() => lab.close());
	const device = await lab.setup("poker");
	let relay = await lab.relay();
	let host = await lab.host(device);
	await host.ready("room_online");
	const tickets = new Map(), errors = [];
	async function open(url, viewport, name, prepare) {
		const context = await browser.newContext({ viewport, permissions: ["camera", "microphone"] });
		t.after(() => context.close());
		if (prepare) await context.addInitScript(prepare);
		await context.route("**/api/play-ticket", (route) => {
			if (!name) return route.fulfill({ status: 401, json: { error: "Войдите через Twitch." } });
			if (!tickets.has(name)) tickets.set(name, randomUUID());
			return route.fulfill({ json: { name, ticket: tickets.get(name) } });
		});
		const page = await context.newPage();
		page.setDefaultTimeout(12000);
		all.unshift([name ?? new URL(url).searchParams.get("role") ?? "page", page]);
		page.on("pageerror", (error) => errors.push(`${name ?? url}: ${error.message}`));
		page.on("console", (m) => m.type() === "error" && /Content Security|Refused/.test(m.text()) && errors.push(m.text()));
		await page.goto(url);
		await page.locator("#game").waitFor();
		return page;
	}
	const all = [];
	t.after(async () => {
		if (!t.passed) for (const [name, page] of all) t.diagnostic(`${name}: ${await page.evaluate(() => document.body.innerText.replace(/\s+/g, " ").slice(0, 900)).catch((error) => error.message)}`);
		assert.deepEqual(errors, []);
	});
	return {
		lab, open, device,
		get host() { return host; },
		owner: await open(host.links.local_owner, desktop),
		relay: { stop: () => relay.stop(), start: async () => (relay = await lab.relay()) },
		restart: async () => {
			await host.stop();
			host = await lab.host(device);
			await host.ready("room_online");
			return host;
		},
		shot: (page, name) => shots && page.screenshot({ path: join(shots, `poker-${name}.png`) }),
	};
}
const press = (page, name) => page.getByRole("button", { name, exact: true }).first().click();
const until = (page, ...stages) => page.waitForFunction((list) => list.includes(document.querySelector(".stage").dataset.stage), stages, { timeout: 25000 });
const mine = (page) => page.evaluate(() => document.body.classList.contains("mine"));
async function active(pages) {
	for (const end = Date.now() + 15000; Date.now() < end; await sleep(60)) for (const page of pages) if (await mine(page)) return page;
	throw Error("Nobody is asked to move");
}
/** Pressed, and the page has the next decision: the same person may be asked again at once. */
async function move(page, css) {
	const mark = await page.evaluate(() => document.body.dataset.mark);
	await page.locator(css).click();
	await page.waitForFunction((mark) => document.body.dataset.mark !== mark, mark);
}
const seats = async (owner, pages) => {
	await owner.waitForFunction((n) => document.querySelectorAll("#rail .people li").length > n, pages.length - 1);
	await press(owner, "Рассадить случайно");
	for (const page of pages) await page.getByText("Вы за столом. Турнир начнёт ведущий.").waitFor();
};
/** A picture that moves: what the camera of somebody else brings to this page. */
const seen = (page) => page.evaluate(() => [...document.querySelectorAll(".stage .tile video")].filter((v) => !v.hidden && v.videoWidth > 0 && v.currentTime > 0).length);
const sees = (page, n) => page.waitForFunction((n) => [...document.querySelectorAll(".stage .tile video")].filter((v) => !v.hidden && v.videoWidth > 0 && v.currentTime > 0).length === n, n, { timeout: 20000 })
	.catch(async () => { throw Error(`${await seen(page)} pictures instead of ${n}: ${page.url()}`); });
/** The cards of one page, from its own seat. */
const own = (page) => page.evaluate(() => [...document.querySelectorAll(".chair.own .cards .card")].map((c) => c.getAttribute("aria-label")));

describe("the poker table with real browsers", { concurrency: atOnce(3) }, () => {
	test("three phones with cameras play a hand to the open cards; the scene and the organizer see it", { timeout: 100000 }, async (t) => {
		const { owner, open, host, shot } = await room(t);
		await shot(owner, "desk-empty");
		const overlay = await open(host.links.local_overlay, scene);
		const pages = await Promise.all(["Аня", "Длинноеимяигрока_2026", "Вика"].map((name) => open(host.links.player, phone, name)));
		const viewer = await open(host.links.player, phone, "Зритель");
		await press(pages[0], "Хочу за стол");
		await pages[0].getByText("Ведущий видит, что вы хотите за стол.").waitFor();
		await Promise.all([shot(owner, "desk-hall"), shot(pages[0], "phone-hall"), shot(overlay, "scene-setup")]);
		// The viewer stays in the hall: everybody else is seated one by one, from the list and from a chair.
		await owner.locator("#rail .people li", { hasText: "Аня" }).getByRole("button").click();
		// The next free chair: the one she takes is not free any more.
		await owner.locator(".chair .tile", { hasText: "Аня" }).waitFor();
		await owner.locator(".chair .free:visible").first().click();
		await owner.getByRole("dialog").locator("li", { hasText: "Длинноеимя" }).getByRole("button").click();
		await owner.getByRole("dialog").waitFor({ state: "hidden" });
		await owner.locator("#rail .people li", { hasText: "Вика" }).getByRole("button").click();
		await pages[2].getByText("Вы за столом. Турнир начнёт ведущий.").waitFor();
		for (const page of pages) {
			await press(page, "Включить камеру");
			await press(page, "Включить микрофон");
		}
		await press(owner, "Включить камеру");
		// Everybody at the table, the organizer and the scene see all four; the hall sees none.
		await Promise.all([...pages, owner, overlay].map((page) => sees(page, 4)));
		assert.equal(await seen(viewer), 0);
		assert.equal(await viewer.getByRole("button", { name: "Включить камеру" }).count(), 0);
		await Promise.all([shot(owner, "desk-ready"), shot(overlay, "scene-ready"), shot(pages[1], "phone-ready")]);
		await owner.locator("#rail").getByRole("button", { name: "Начать турнир" }).click();
		const first = await active(pages);
		await shot(first, "phone-turn");
		// The room's panel covers the table of a phone: it calls back to the move, and nothing under it can be reached.
		await press(first, "Комната");
		assert.equal(await first.evaluate(() => ["table", "dock", "tools"].every((id) => document.getElementById(id).inert)), true);
		await press(first, "Ваш ход");
		await first.locator(".move.fold").waitFor();
		await press(first, "Комната");
		await first.keyboard.press("Escape");
		await first.locator("#rail").waitFor({ state: "hidden" });
		const hands = await Promise.all(pages.map(own));
		assert.equal(new Set(hands.flat()).size, 6);
		// Closed cards of the others are nowhere in the page, not even hidden.
		for (const [n, page] of [...pages, viewer, overlay, owner].entries()) {
			const text = await page.content();
			for (const [m, hand] of hands.entries()) if (m !== n) for (const card of hand) assert.ok(!text.includes(card), `${card} of ${m} on page ${n}`);
		}
		// The chosen amount stays while the table changes around it.
		await first.locator(".presets button", { hasText: "4x" }).click();
		const amount = await first.locator(".move.raise span").textContent();
		assert.equal(amount.replace(/\D/g, ""), "400");
		await press(owner, "Включить микрофон");
		await sleep(600);
		assert.equal(await first.locator(".move.raise span").textContent(), amount);
		await move(first, ".move.raise");
		for (let i = 0; i < 2; i++) await move(await active(pages), ".move.call");
		await owner.locator(".board-cards .card[data-suit]").nth(2).waitFor();
		// The camera of a chair is taken off the screens and comes back.
		await owner.locator(".chair .tile", { hasText: "Вика" }).click();
		await press(owner.getByRole("dialog"), "Скрыть камеру и звук");
		await sees(overlay, 3);
		await press(owner.getByRole("dialog"), "Вернуть камеру и звук");
		await sees(overlay, 4);
		await shot(owner, "desk-person");
		await press(owner.getByRole("dialog"), "Закрыть");
		await Promise.all([shot(owner, "desk-flop"), shot(overlay, "scene-flop"), shot(viewer, "viewer-flop")]);
		// Everything goes in: the cards open one after another, and then the winner is named.
		let page = await active(pages);
		await page.locator(".presets button", { hasText: "Макс" }).click();
		await move(page, ".move.raise");
		for (let i = 0; i < 2; i++) await move(await active(pages), ".move.call");
		await until(owner, "runout");
		await shot(overlay, "scene-runout");
		await until(owner, "done");
		await overlay.locator(".chair.winner").first().waitFor();
		await Promise.all([shot(owner, "desk-done"), shot(overlay, "scene-done"), shot(pages[0], "phone-done"), shot(viewer, "viewer-done")]);
		// Whoever has nothing left asks for new chips, and the organizer gives them.
		page = undefined;
		for (const p of pages) if (await p.getByRole("button", { name: "Докупить" }).count()) page = p;
		if (page) {
			await press(page, "Докупить");
			await page.getByText("Докуп подтверждает ведущий.").waitFor();
			await shot(owner, "desk-rebuy");
			await owner.locator(".asks").getByRole("button", { name: "Выдать" }).first().click();
			await page.waitForFunction(() => /10.000|9.\d{3}/.test(document.querySelector(".chair.own .stack").textContent));
		}
	});

	test("the site goes away and comes back, the program is restarted in the middle of a hand", { timeout: 100000 }, async (t) => {
		const lab = await room(t);
		const { owner, open, relay, shot } = lab;
		const pages = await Promise.all(["Аня", "Борис"].map((name) => open(lab.host.links.player, phone, name)));
		await seats(owner, pages);
		for (const page of pages) await press(page, "Включить камеру");
		await Promise.all(pages.map((page) => sees(page, 2)));
		await owner.locator("#rail").getByRole("button", { name: "Начать турнир" }).click();
		let page = await active(pages);
		// The table goes on over the direct lines while the server of the site is away: a page enters through the server
		// and has a line of its own a moment later.
		for (const end = Date.now() + 15000; (await lab.host.stats()).rtc.ready < 2; await sleep(100)) assert.ok(Date.now() < end, "The players have direct lines");
		await relay.stop();
		await move(page, ".move.call");
		page = await active(pages);
		await relay.start();
		await move(page, ".move.call");
		await owner.locator(".board-cards .card[data-suit]").nth(2).waitFor();
		const cards = await Promise.all(pages.map(own));
		const board = await owner.locator(".board-cards .card[data-suit]").evaluateAll((list) => list.map((c) => c.getAttribute("aria-label")));
		// The page of a player is opened anew: the same chair, the same cards, and the camera can be switched on again.
		await pages[0].reload();
		await pages[0].locator(".chair.own .cards .card").nth(1).waitFor();
		assert.deepEqual(await own(pages[0]), cards[0]);
		await press(pages[0], "Включить камеру");
		await Promise.all(pages.map((p) => sees(p, 2)));
		// The program goes down and up: the hand waits on pause until the organizer goes on.
		const fresh = await lab.restart();
		for (const p of pages) await p.getByRole("heading", { name: "Игра восстановлена" }).waitFor({ timeout: 40000 });
		const desk = await open(fresh.links.local_owner, desktop);
		await shot(desk, "desk-restart");
		assert.deepEqual(await Promise.all(pages.map(own)), cards);
		assert.deepEqual(await desk.locator(".board-cards .card[data-suit]").evaluateAll((list) => list.map((c) => c.getAttribute("aria-label"))), board);
		await desk.locator("#rail").getByRole("button", { name: "Продолжить игру" }).click();
		await move(await active(pages), ".move.call");
		// The cameras come back by themselves: nobody has to press anything.
		await Promise.all([...pages, desk].map((p) => sees(p, 2)));
	});

	test("cameras: back at once after a break, words when there is no way for them, off for whoever is out", { timeout: 100000 }, async (t) => {
		const { owner, open, host, shot, device } = await room(t);
		// The lines of these pages are in the test's hands: the game's channel can be cut, the way of the cameras closed.
		const hold = () => {
			const Real = RTCPeerConnection;
			window.channels = [];
			window.RTCPeerConnection = class extends Real {
				constructor(options) {
					super(window.walled ? { ...options, iceServers: [], iceTransportPolicy: "relay" } : options);
					this.addEventListener("datachannel", (event) => window.channels.push(event.channel));
				}
			};
			window.voices = [];
			window.Audio = class extends Audio {
				constructor(...source) {
					super(...source);
					if (!source.length) window.voices.push(this);
				}
			};
			const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
			window.tracks = [];
			navigator.mediaDevices.getUserMedia = async (wish) => {
				const stream = await real(wish);
				window.tracks.push(...stream.getTracks());
				return stream;
			};
		};
		const pages = await Promise.all(["Аня", "Борис"].map((name) => open(host.links.player, phone, name, hold)));
		const [anna, boris] = pages;
		await owner.waitForFunction(() => document.querySelectorAll("#rail .people li").length > 2);
		await press(owner, "Рассадить случайно");
		for (const page of pages) for (const what of ["Включить камеру", "Включить микрофон"]) await press(page, what);
		await Promise.all(pages.map((page) => sees(page, 2)));
		assert.equal(await anna.locator("#cameras").isVisible(), false);
		// An iPhone keeps its own volume whatever a page sets: only silence reaches it.
		const heard = () => anna.evaluate(() => window.voices.filter((voice) => voice.srcObject && !voice.muted).length);
		assert.ok(await heard() > 0);
		await press(anna, "Громкость");
		const volume = anna.getByRole("slider", { name: "Стол и голоса" });
		await volume.fill("0");
		assert.equal(await heard(), 0);
		await volume.fill("80");
		assert.ok(await heard() > 0);
		await anna.keyboard.press("Escape");
		for (const end = Date.now() + 15000; (await host.stats()).rtc.ready < 2; await sleep(200)) assert.ok(Date.now() < end, "No direct line");
		await sleep(1200);
		const old = await anna.evaluate(() => {
			window.old = [...document.querySelectorAll(".stage .tile video:not(.mirror)")].map((v) => v.srcObject).filter(Boolean)[0]?.id;
			for (const channel of window.channels) channel.close();
			return window.old;
		});
		assert.ok(old);
		const cut = Date.now();
		// The old picture would stay on the screen for a while: only a new one counts.
		await anna.waitForFunction(() => [...document.querySelectorAll(".stage .tile video:not(.mirror)")].some((v) => !v.hidden && v.srcObject && v.srcObject.id !== window.old && v.videoWidth), undefined, { timeout: 12000 });
		await boris.waitForFunction(() => document.querySelectorAll(".stage .chair.filmed").length === 2, undefined, { timeout: 12000 });
		t.diagnostic(`cameras are back ${Date.now() - cut} ms after the break`);

		// The same person, but nothing lets the cameras through: the page says so and the others do not wait for the voice.
		await boris.evaluate(() => {
			window.walled = true;
			for (const channel of window.channels) channel.close();
		});
		await boris.locator("#cameras", { hasText: "Камеры не подключились" }).waitFor({ timeout: 30000 });
		await shot(boris, "phone-no-cameras");
		assert.equal(await boris.locator(".chair.own.filmed").count(), 1);
		await anna.waitForFunction(() => document.querySelectorAll(".stage .chair.filmed").length === 1 && !document.querySelector(".chair:not(.own) .signs span"));
		await boris.evaluate(() => (window.walled = false));
		await press(boris, "Ещё раз");
		await Promise.all(pages.map((page) => sees(page, 2)));
		await boris.locator("#cameras").waitFor({ state: "hidden" });

		// Out of the lobby is out of the picture, and the light of the camera goes out.
		const db = new DatabaseSync(join(device.env.SHOWBASE_DATA, "room.sqlite"), { readOnly: true });
		const guest = db.prepare("SELECT id FROM sessions WHERE role='player' AND name='Борис'").get();
		db.close();
		host.child.send({ kick: guest.id });
		await boris.getByText("Ведущий убрал вас из лобби.").waitFor();
		assert.deepEqual(await boris.evaluate(() => [...new Set(window.tracks.map((track) => track.readyState))]), ["ended"]);
		await anna.waitForFunction(() => document.querySelectorAll(".stage .chair.filmed").length === 1);
	});
	test("the organizer plays with an operator's help: pause, break of the table, leaving, the end", { timeout: 80000 }, async (t) => {
		const { owner, open, host, shot } = await room(t);
		const operator = await open(host.links.admin, desktop);
		const player = await open(host.links.player, desktop, "Борис");
		await owner.locator("#rail .toggle", { hasText: "Садятся сами" }).click();
		await player.getByText("Выберите свободное место за столом.").waitFor();
		await player.locator(".chair .free:visible").nth(3).click();
		await player.getByText("Вы за столом. Турнир начнёт ведущий.").waitFor();
		await owner.locator("#rail .people li", { hasText: "Это вы" }).getByRole("button").click();
		await owner.locator(".chair.own").waitFor();
		assert.equal(await operator.getByRole("button", { name: "Начать турнир" }).count(), 0);
		await owner.getByLabel("Докупы").selectOption("0");
		await owner.locator("#rail").getByRole("button", { name: "Начать турнир" }).click();
		const page = await active([owner, player]);
		await shot(owner, "desk-plays");
		await operator.locator("#rail").getByRole("button", { name: "Пауза", exact: true }).click();
		await player.getByRole("heading", { name: "Пауза" }).waitFor();
		assert.equal(await page.locator(".move").count(), 0);
		await shot(player, "player-pause");
		await operator.locator("#rail").getByRole("button", { name: "Продолжить игру" }).click();
		await move(page, ".move.fold");
		await until(owner, "done");
		// The loser of a fold may show the cards after the hand; the winner too.
		await press(player, "Показать карты");
		await owner.locator(".chair:not(.own) .cards .card[data-suit]").first().waitFor();
		await press(player, "Комната");
		await press(player, "Встать из-за стола");
		await press(player.getByRole("alertdialog"), "Встать");
		await owner.getByRole("heading", { name: "Ольга" }).waitFor();
		await Promise.all([shot(owner, "desk-over"), shot(player, "player-over"), shot(operator, "operator-over")]);
		assert.equal(await player.evaluate(() => document.body.dataset.phase), "over");
		await owner.locator("#rail").getByRole("button", { name: "Новый турнир" }).click();
		await owner.locator(".stage[data-phase=setup]").waitFor();
	});
});

// News from the game comes while a finger is on a button. A page that draws itself anew at that moment replaces the
// button, and the browser gives no click: the press is lost. The room pages and the client wait for the finger.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import test, { after, before, describe } from "node:test";
import { chromium } from "playwright-core";
import { atOnce, browserArgs } from "./cloudflare.mjs";
import { freePort, processFor, sleep, stand } from "./stand.mjs";

let browser;
before(async () => {
	browser = await chromium.launch({ channel: process.env.SHOWBASE_BROWSER ?? "chrome", args: browserArgs });
});
after(() => browser.close());

/** Everybody's browser plays sound only after a touch. Playwright's own questions count as one, so the page is told so. */
function soundAfterTouch() {
	const all = [];
	let touched = false;
	window.AudioContext = class extends AudioContext {
		constructor(...args) {
			super(...args);
			all.push(this);
		}
		get state() {
			return touched ? super.state : "suspended";
		}
	};
	addEventListener("pointerdown", () => {
		setTimeout(() => {
			if (touched) return;
			touched = true;
			for (const one of all) one.dispatchEvent(new Event("statechange"));
		});
	}, true);
}
/**
 * Presses the button, lets `news` arrive while it is down, and lets go. The page waits for a finger a second and a half,
 * so the news is one quick action of somebody who is in already.
 */
async function holding(page, button, news) {
	await button.waitFor();
	// A page that has just opened still draws itself and replaces the button between two questions: ask until it stands still.
	let box = null;
	for (let last, until = Date.now() + 10000; !box || box.x !== last?.x || box.y !== last?.y; await sleep(50)) {
		assert.ok(Date.now() < until, "the button does not stand still");
		last = box;
		box = await button.scrollIntoViewIfNeeded().then(() => button.boundingBox()).catch(() => null);
	}
	await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
	await page.mouse.down();
	await news();
	await sleep(400);
	await page.mouse.up();
}
async function room(t, id) {
	const lab = await stand({ SHOWBASE_GAME_ID: id });
	t.after(() => lab.close());
	const device = await lab.setup("press");
	await lab.relay();
	const host = await lab.host(device);
	await host.ready("room_online");
	const open = async (url, name, ticket, line) => {
		// The site gives one account the same ticket in a room, also after a reload.
		const own = randomUUID();
		ticket ??= (route) => route.fulfill({ json: { name, ticket: own } });
		const context = await browser.newContext();
		t.after(() => context.close());
		await context.route("**/api/play-ticket", ticket);
		await context.addInitScript(soundAfterTouch);
		if (line) await context.routeWebSocket(/./, line);
		const page = await context.newPage();
		page.setDefaultTimeout(10000);
		await page.goto(url);
		return page;
	};
	return { host, open };
}

test("a busy site keeps nobody at the door: the player comes in at once, the profile follows", { timeout: 120000 }, async (t) => {
	const games = Object.entries({
		"wheel-show": (owner) => owner.getByRole("button", { name: "Посадить", exact: true }),
		"quiz-board": (owner) => owner.getByText("Игрок", { exact: true }),
		// The organizer is the first one there.
		lotomal: (owner) => owner.getByText("2 / 1000"),
		"poker-table": (owner) => owner.locator("#rail .people li").nth(1),
	});
	const one = async ([id, guest]) => {
		const { host, open } = await room(t, id);
		const owner = await open(host.links.local_owner, "Ведущий");
		let asked = 0;
		const page = await open(host.links.player, "", (route) => ++asked < 4
			? route.fulfill({ status: 429, headers: { "Retry-After": "1" }, json: { error: "Слишком много запросов." } })
			: route.fulfill({ json: { name: "Аня из зала", ticket: randomUUID() } }));
		// Somebody without a name yet is in the room already.
		const seen = (which) => which.evaluate(() => document.body.innerText.replace(/\s+/g, " ").slice(0, 700));
		await guest(owner).first().waitFor().catch(async () => {
			throw Error(`${id}: the organizer sees nobody, ${asked} questions to the site.\nThe organizer: ${await seen(owner)}\nThe player: ${await seen(page)}`);
		});
		assert.ok(asked < 4);
		await page.getByText("Профиль пока не подключился").waitFor({ timeout: 20000 });
		await page.getByText("Профиль подключён").waitFor({ timeout: 20000 });
		await owner.getByText("Аня из зала").locator("visible=true").first().waitFor();
		assert.equal(asked, 4);
		const answer = once(host.child, "message", { signal: AbortSignal.timeout(10000) });
		host.child.send("roster");
		assert.deepEqual((await answer)[0].guests.map((one) => one.name), ["Аня из зала"], `${id}: the list in the program`);
	};
	if (atOnce(games.length) > 1) await Promise.all(games.map(one));
	else for (const game of games) await one(game);
});
describe("a press is not lost when the page has news", { concurrency: atOnce(3) }, () => {
	test("«Поле чудес»: the organizer and a player", { timeout: 60000 }, async (t) => {
		const { host, open } = await room(t, "wheel-show");
		const owner = await open(host.links.local_owner, "Ведущий");
		const anna = await open(host.links.player, "Аня");
		const seat = owner.getByRole("button", { name: "Посадить", exact: true });
		await seat.first().waitFor();
		const boris = await open(host.links.player, "Борис");
		await seat.nth(1).waitFor();
		// Who raises a hand moves to the top of the list, right under the finger.
		await holding(owner, seat.first(), () => boris.getByRole("button", { name: "Хочу за барабан" }).click());
		await anna.getByText("Вы играете в следующем раунде.").waitFor();
		const vera = await open(host.links.player, "Вера");
		await holding(vera, vera.getByRole("button", { name: "Хочу за барабан" }), () => seat.first().click());
		await owner.locator("li").filter({ hasText: "Вера" }).getByText("просится за барабан").first().waitFor();
	});
	test("«Поле чудес»: two quick presses on the desk both count, a double click is one", { timeout: 60000 }, async (t) => {
		const { host, open } = await room(t, "wheel-show");
		const owner = await open(host.links.local_owner, "Ведущий");
		await open(host.links.player, "Аня");
		await owner.getByRole("button", { name: "Посадить", exact: true }).waitFor();
		await owner.evaluate(() => {
			const press = (text) => [...document.querySelectorAll("button")].find((b) => b.textContent === text).click();
			press("Суперигра");
			press("Настоящий");
			press("Настоящий");
			press("Чёрный");
			press("Посадить");
		});
		for (const name of ["Суперигра", "Настоящий", "Чёрный"]) await owner.locator(".segment button.on").getByText(name, { exact: true }).waitFor();
		await owner.locator(".pick option:checked").filter({ hasText: "Аня" }).waitFor({ state: "attached" });
	});
	test("«Поле чудес»: two people seated one right after the other get two seats", { timeout: 60000 }, async (t) => {
		const { host, open } = await room(t, "wheel-show");
		const owner = await open(host.links.local_owner, "Ведущий");
		for (const name of ["Аня", "Борис"]) await open(host.links.player, name);
		const seat = owner.getByRole("button", { name: "Посадить", exact: true });
		await seat.nth(1).waitFor();
		await owner.evaluate(() => { for (const button of [...document.querySelectorAll("button")].filter((b) => b.textContent === "Посадить")) button.click(); });
		await owner.locator(".pick option:checked").filter({ hasText: "Борис" }).waitFor({ state: "attached" });
		const seats = await owner.locator(".pick option:checked").allTextContents();
		assert.deepEqual(seats.map((text) => text.split(" ")[0]).sort(), ["Аня", "Борис", "Свободно"]);
	});
	test("«Поле чудес»: the field of the answer stays the same one while the word is typed", { timeout: 60000 }, async (t) => {
		const { host, open } = await room(t, "wheel-show");
		const owner = await open(host.links.local_owner, "Ведущий");
		const seat = owner.getByRole("button", { name: "Посадить", exact: true });
		const anna = await open(host.links.player, "Аня");
		await seat.click();
		await anna.getByText("Вы играете в следующем раунде.").waitFor();
		const boris = await open(host.links.player, "Борис");
		await seat.click();
		await boris.getByText("Вы играете в следующем раунде.").waitFor();
		await owner.locator(".field input").fill("Самовар");
		await owner.locator(".field textarea").fill("В нём кипятят воду для чая");
		await owner.getByRole("button", { name: "Начать раунд", exact: true }).click();
		await anna.getByRole("button", { name: "Назвать слово", exact: true }).click();
		await anna.locator(".naming input").pressSequentially("само");
		// A phone closes its keyboard when the field is replaced, even by one with the same words in it.
		await anna.evaluate(() => { window.field = document.querySelector(".naming input"); });
		await boris.close();
		await anna.getByText("не на связи").waitFor();
		assert.deepEqual(await anna.evaluate(() => [window.field.isConnected, document.activeElement === window.field, window.field.value]), [true, true, "само"]);
		await anna.locator(".naming input").pressSequentially("вар");
		await anna.keyboard.press("Enter");
		await anna.locator("#line").getByText("Аня").waitFor();
		await owner.getByRole("button", { name: "Следующий раунд", exact: true }).waitFor();
	});
	test("Lotomal: a mark is put while the page catches up, and a break of the line does not take it off", { timeout: 60000 }, async (t) => {
		const { host, open } = await room(t, "lotomal");
		const owner = await open(host.links.local_owner, "Ведущий");
		const operator = await open(host.links.admin, "Оператор");
		let lose = false, lost = 0;
		const anna = await open(host.links.player, "Аня", undefined, (page) => {
			const server = page.connectToServer();
			page.onMessage((text) => {
				if (!lose || !String(text).includes("mark_cell")) return server.send(text);
				lose = false;
				lost++;
				void page.close({ code: 1011 });
				void server.close({ code: 1011 });
			});
		});
		await anna.setViewportSize({ width: 390, height: 844 });
		await anna.getByText("Ждём начала игры").first().waitFor();
		await owner.getByRole("button", { name: "Начать игру" }).click();
		await anna.locator(".cell[data-number]").first().waitFor();
		const numbers = await anna.locator(".cell[data-number]").evaluateAll((cells) => cells.map((cell) => cell.dataset.number));
		const draw = async (number) => {
			await operator.getByRole("button", { name: number, exact: true }).click();
			await anna.locator("#gameDrawnList").getByText(number, { exact: true }).waitFor();
		};
		const cell = (number) => anna.locator(`.cell[data-number="${number}"]`);
		await draw(numbers[0]);
		// The first touch of the page lets the sound play, and the button that asks for it goes away: nothing may move.
		const top = () => anna.locator("#gameLotoCard").evaluate((e) => e.getBoundingClientRect().top);
		const sound = anna.getByRole("button", { name: "Включить звук" });
		await sound.waitFor();
		const before = await top();
		// The next barrel comes out while the finger is on the card.
		await holding(anna, cell(numbers[0]), () => draw(numbers[1]));
		await sound.waitFor({ state: "hidden" });
		assert.equal(await top(), before, "the card moved under the finger");
		await owner.getByText("1/15").first().waitFor();
		// The phone wakes up, and the finger is on the card before the game has caught up.
		await holding(anna, cell(numbers[1]), () => anna.evaluate(() => document.dispatchEvent(new Event("visibilitychange"))));
		await owner.getByText("2/15").first().waitFor();
		await draw(numbers[2]);
		lose = true;
		await cell(numbers[2]).click();
		await owner.getByText("3/15").first().waitFor({ timeout: 20000 });
		assert.equal(lost, 1);
		const marked = () => anna.locator(".cell.marked").evaluateAll((cells) => cells.map((one) => one.dataset.number));
		assert.deepEqual((await marked()).sort(), numbers.slice(0, 3).sort());
		// A second press takes a mark off, here and at the organizer.
		await cell(numbers[0]).click();
		await owner.getByText("2/15").first().waitFor();
		assert.deepEqual((await marked()).sort(), numbers.slice(1, 3).sort());
		assert.equal(await cell(numbers[0]).innerText(), numbers[0]);
	});
	test("«Своя игра»: the organizer's lobby", { timeout: 60000 }, async (t) => {
		const { host, open } = await room(t, "quiz-board");
		const owner = await open(host.links.local_owner, "Ведущий");
		const tab = owner.getByRole("tab", { name: "Создать пак" });
		const anna = await open(host.links.player, "Аня");
		await anna.getByText("Ведущий ещё выбирает пак").waitFor();
		await holding(owner, tab, () => anna.close());
		await owner.locator("[role=tab][aria-selected=true]").filter({ hasText: "Создать пак" }).waitFor();
	});
	test("«Своя игра»: a number the organizer is writing outlives a player who comes in", { timeout: 60000 }, async (t) => {
		const { host, open } = await room(t, "quiz-board");
		const owner = await open(host.links.local_owner, "Ведущий");
		await owner.getByText("Тонкие настройки").click();
		const field = owner.locator(".fine-settings input[type=number]").first();
		const id = await field.getAttribute("id");
		const old = await field.inputValue();
		const next = String(Number(old) + 1);
		await field.fill(next);
		await open(host.links.player, "Аня");
		await owner.locator("#people li").first().waitFor();
		const kept = await owner.evaluate(() => [document.activeElement?.id, document.activeElement?.value]);
		assert.deepEqual(kept, [id, next]);
		// Leaving the field saves it, as if nobody had come.
		await owner.keyboard.press("Tab");
		await sleep(500);
		await owner.reload();
		await owner.getByText("Тонкие настройки").click();
		assert.equal(await field.inputValue(), next);
	});
	test("the client: the Host reports while «Остановить» is being pressed", { timeout: 60000 }, async (t) => {
		const port = await freePort();
		const preview = processFor("scripts/client-preview.mjs", process.env, [String(port)]);
		t.after(() => preview.stop());
		const page = await browser.newPage();
		t.after(() => page.close());
		for (const until = Date.now() + 10000; !(await page.goto(`http://127.0.0.1:${port}/?scene=running`).catch(() => null)); await sleep(100)) assert.ok(Date.now() < until);
		const stop = page.locator("[data-act=stop]").first();
		if (!(await stop.isVisible())) await page.locator(".tabs [data-tab=lobby]").click();
		await holding(page, stop, () => page.evaluate(() => dispatchEvent(new Event("fixture:push"))));
		await page.locator("#modal button[type=submit]").waitFor();
	});
	// There were two buttons, for the program and for the account, and nobody could tell them apart.
	test("the client: one button puts a game into the library, here and in the account", { timeout: 60000 }, async (t) => {
		const port = await freePort();
		const preview = processFor("scripts/client-preview.mjs", process.env, [String(port)]);
		t.after(() => preview.stop());
		for (const scene of ["idle", "guest"]) {
			const page = await browser.newPage();
			t.after(() => page.close());
			for (const until = Date.now() + 10000; !(await page.goto(`http://127.0.0.1:${port}/?scene=${scene}`).catch(() => null)); await sleep(100)) assert.ok(Date.now() < until);
			await page.locator(".tabs [data-tab=store]").click();
			await page.locator('[data-act=go][data-sub="game:quiz-board"]').first().click();
			assert.equal(await page.getByRole("button", { name: "Добавить в аккаунт" }).count(), 0);
			await page.getByRole("button", { name: "Добавить в библиотеку" }).click();
			await page.locator('.rail-item.current[data-id="quiz-board"]').waitFor();
			await page.locator(".tabs [data-tab=store]").click();
			await page.locator('[data-act=go][data-sub="game:quiz-board"]').first().click();
			await page.locator(".detail-actions").waitFor();
			assert.equal(await page.getByText("В библиотеке аккаунта").count(), scene === "idle" ? 1 : 0, scene);
			assert.equal(await page.getByRole("button", { name: "Добавить в аккаунт" }).count(), 0);
		}
	});
});
describe("an evening of Lotomal", { concurrency: atOnce(3) }, () => {
	test("whoever comes in the middle of a round waits for the next one and plays it", { timeout: 60000 }, async (t) => {
		const { host, open } = await room(t, "lotomal");
		const owner = await open(host.links.local_owner, "Ведущий");
		const anna = await open(host.links.player, "Аня");
		await anna.getByText("Ждём начала игры").first().waitFor();
		await owner.getByRole("button", { name: "Начать игру" }).click();
		await anna.locator(".cell[data-number]").first().waitFor();
		const boris = await open(host.links.player, "Борис");
		await boris.getByText("Раунд уже идёт. Вы получите карточку в следующем.").waitFor();
		assert.equal(await boris.locator("#returnToCardBtn").isVisible(), false);
		// Anna covers the whole card. The numbers are called faster than the Host answers, as in a real show.
		const numbers = await anna.locator(".cell[data-number]").evaluateAll((cells) => cells.map((cell) => cell.dataset.number));
		const operator = await open(host.links.admin, "Оператор");
		const field = operator.locator("#numberInput");
		await operator.locator("body[data-status=playing]").waitFor();
		await operator.getByText("со следующего раунда").waitFor();
		for (const number of numbers) {
			await field.fill(number);
			await field.press("Enter");
		}
		await operator.locator("#drawnCount").getByText("15", { exact: true }).waitFor();
		for (const number of numbers) {
			await anna.locator("#gameDrawnList").getByText(number, { exact: true }).waitFor();
			await anna.locator(`.cell[data-number="${number}"]`).click();
			await anna.locator(`.cell.marked[data-number="${number}"]`).waitFor();
		}
		await operator.locator("#playersPanelTitle").getByText("ЛОТО у Аня").waitFor();
		await boris.getByText("Ждём начала игры").first().waitFor();
		const again = owner.locator("#startLobbyGameBtn");
		if (!(await again.isVisible())) await owner.locator("#gameScreen .back-btn").first().click();
		await again.click();
		await boris.locator(".cell[data-number]").first().waitFor();
		await operator.locator("#playersPanelTitle").getByText("Игроки (3)").waitFor();
	});
	test("a new lobby takes its players along: one who watched, and one whose phone was asleep", { timeout: 60000 }, async (t) => {
		const { host, open } = await room(t, "lotomal");
		const owner = await open(host.links.local_owner, "Ведущий");
		const anna = await open(host.links.player, "Аня");
		let cut = false;
		const lines = new Set();
		const boris = await open(host.links.player, "Борис", undefined, (page) => {
			if (cut) return void page.close({ code: 1011 });
			const server = page.connectToServer();
			lines.add({ page, server });
		});
		await owner.getByText("3 / 1000").waitFor();
		cut = true;
		for (const { page, server } of lines) {
			void page.close({ code: 1011 });
			void server.close({ code: 1011 });
		}
		await owner.getByText("Управление лобби").click();
		await owner.getByRole("button", { name: "Закрыть лобби" }).click();
		await owner.getByRole("button", { name: "Закрыть", exact: true }).click();
		await anna.getByText("Ведущий закрыл лобби").waitFor();
		await owner.getByRole("button", { name: "Создать лобби" }).first().click();
		await owner.locator("#createLobbyScreen button[type=submit]").click();
		await owner.locator("#lobbyWaitScreen").waitFor();
		cut = false;
		for (const page of [anna, boris]) await page.locator("#lobbyWaitScreen").getByText("Ждём начала игры").waitFor({ timeout: 20000 });
		await owner.getByText("3 / ").first().waitFor();
		await owner.getByRole("button", { name: "Начать игру" }).click();
		for (const page of [anna, boris]) await page.locator(".cell[data-number]").first().waitFor();
	});
	test("the second window of one account shows the same card", { timeout: 60000 }, async (t) => {
		const { host, open } = await room(t, "lotomal");
		const owner = await open(host.links.local_owner, "Ведущий");
		const ticket = randomUUID(), person = "a".repeat(64);
		const who = (route) => route.fulfill({ json: { name: "Аня", ticket, person } });
		const phone = await open(host.links.player, "Аня", who);
		await phone.getByText("Ждём начала игры").first().waitFor();
		await owner.getByRole("button", { name: "Начать игру" }).click();
		const card = (page) => page.locator(".cell[data-number]").evaluateAll((cells) => cells.map((cell) => cell.dataset.number));
		await phone.locator(".cell[data-number]").first().waitFor();
		const computer = await open(host.links.player, "Аня", who);
		await computer.locator(".cell[data-number]").first().waitFor();
		assert.deepEqual(await card(computer), await card(phone));
		assert.equal((await card(phone)).length, 15);
	});
});

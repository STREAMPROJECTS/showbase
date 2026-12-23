// «Поле чудес» with real browsers: the organizer's screen, phones, an operator and the OBS scene over the real Host
// and relay. The wheel stops where the Host's own chance puts it, so the play reads the table and answers it.
// SHOWBASE_SHOTS=<folder> keeps pictures of every screen for the eye.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import test, { after, before, describe } from "node:test";
import { chromium } from "playwright-core";
import { TaskList } from "../dist/games/wheel/store.js";
import { atOnce, browserArgs } from "./cloudflare.mjs";
import { sleep, stand } from "./stand.mjs";

const shots = process.env.SHOWBASE_SHOTS;
if (shots) mkdirSync(shots, { recursive: true });
let browser;
before(async () => {
	browser = await chromium.launch({ channel: process.env.SHOWBASE_BROWSER ?? "chrome", args: ["--autoplay-policy=no-user-gesture-required", ...browserArgs] });
});
after(() => browser.close());

const phone = { width: 390, height: 844 }, desktop = { width: 1440, height: 900 }, scene = { width: 1920, height: 1080 };
async function room(t, words = []) {
	const lab = await stand({ SHOWBASE_GAME_ID: "wheel-show", SHOWBASE_TRANSPORT: "prefer-direct", SHOWBASE_ACCEPT_IP_EXPOSURE: "yes" });
	t.after(() => lab.close());
	const device = await lab.setup("wheel");
	if (words.length) {
		const folder = join(device.env.SHOWBASE_DATA, "app");
		mkdirSync(folder, { recursive: true });
		const list = new TaskList(join(folder, "words.sqlite"));
		list.add(words, "lab", 1000);
		list.close();
	}
	let relay = await lab.relay();
	const host = await lab.host(device);
	await host.ready("room_online");
	const tickets = new Map(), errors = [];
	async function open(url, viewport, name) {
		const context = await browser.newContext({ viewport });
		t.after(() => context.close());
		await context.route("**/api/play-ticket", (route) => {
			if (!name) return route.fulfill({ status: 401, json: { error: "Войдите через Twitch." } });
			if (!tickets.has(name)) tickets.set(name, randomUUID());
			return route.fulfill({ json: { name, ticket: tickets.get(name) } });
		});
		const page = await context.newPage();
		page.setDefaultTimeout(12000);
		page.on("pageerror", (error) => errors.push(`${name ?? url}: ${error.message}`));
		page.on("console", (m) => m.type() === "error" && /Content Security|Refused/.test(m.text()) && errors.push(m.text()));
		await page.goto(url);
		await page.locator("#game").waitFor();
		return page;
	}
	t.after(() => assert.deepEqual(errors, []));
	return {
		lab, host, open,
		owner: await open(host.links.local_owner, desktop),
		relay: { stop: () => relay.stop(), start: async () => (relay = await lab.relay()) },
		shot: (page, name) => shots && page.screenshot({ path: join(shots, `${name}.png`), fullPage: name.startsWith("desk") }),
	};
}
const press = (page, name) => page.getByRole("button", { name, exact: true }).first().click();
const phase = (page) => page.evaluate(() => document.body.dataset.phase);
const until = async (page, ...phases) => {
	await page.waitForFunction((list) => list.includes(document.body.dataset.phase), phases, { timeout: 12000 }).catch(async (e) => {
		throw Error(`${e.message}\nWaited for ${phases}; the page is in «${await phase(page)}» and says: ${await page.evaluate(() => document.body.innerText.replace(/\s+/g, " ").slice(0, 500))}`);
	});
	return phase(page);
};
const board = (page) => page.locator(".board .tile").allTextContents();
async function seat(owner, n, name) {
	const option = owner.locator(".pick select").nth(n).locator("option", { hasText: name });
	await option.waitFor({ state: "attached" });
	await owner.locator(".pick select").nth(n).selectOption(await option.getAttribute("value"));
	await owner.waitForFunction(([n, name]) => document.querySelectorAll(".pick select")[n]?.selectedOptions[0]?.textContent.startsWith(name), [n, name]);
}
async function typed(owner, name) {
	await owner.getByLabel("Имя").fill(name);
	await press(owner.getByRole("dialog"), "Посадить");
}
async function nameWord(owner, word, hint) {
	await owner.getByLabel("Загаданное слово или фраза").fill(word);
	await owner.getByLabel("Задание, которое видят все").fill(hint);
}
/**
 * The answer to the last press may still be on its way: the buttons are off, and then the move belongs to another phone.
 * The next step looks again; a button that is really dead leaves the round unfinished, and that is checked at the end.
 */
const attempt = (control) => control.click({ timeout: 1000 }).catch(() => sleep(60));
/** One move on `page`: what the table asked for when the caller looked. `letter` is named when the wheel asks for one. */
async function move(page, now, letter) {
	switch (now) {
		case "turn": {
			await attempt(page.getByRole("button", { name: "Крутить барабан", exact: true }));
			return until(page, "turn", "letter", "open", "box", "done");
		}
		case "letter":
			return attempt(page.getByRole("button", { name: letter, exact: true }).first());
		case "open":
			return attempt(page.locator("button.tile").first());
		case "box":
			return attempt(page.locator(".chest").first());
		default:
			return undefined;
	}
}

describe("«Поле чудес» with real browsers", { concurrency: atOnce(3) }, () => {
	test("a tour on three phones, with the scene, a viewer and a page that comes back", { timeout: 150000 }, async (t) => {
		const { owner, open, host, shot } = await room(t);
		await shot(owner, "desk-empty");
		const overlay = await open(host.links.local_overlay, scene);
		const names = ["Аня", "Длинноеимяигрока_2026", "Вика"];
		const pages = await Promise.all(names.map((name) => open(host.links.player, phone, name)));
		await press(pages[0], "Хочу за барабан");
		await pages[0].getByText("Вы в очереди за барабан").waitFor();
		for (const [n, name] of names.entries()) await seat(owner, n, name);
		await pages[1].getByText("Вы играете в следующем раунде.").waitFor();
		const viewer = await open(host.links.player, phone, "Зритель");
		await viewer.getByRole("button", { name: "Хочу за барабан" }).waitFor();
		await nameWord(owner, "Молоко", "Его наливают в кофе, в кашу и коту в блюдце, а он всё равно просит ещё");
		await Promise.all([shot(owner, "desk-ready"), shot(overlay, "scene-setup"), shot(pages[1], "phone-seated"), shot(viewer, "phone-hall")]);
		await press(owner, "Начать раунд");
		await until(pages[0], "turn");
		assert.deepEqual(await board(overlay), Array(6).fill(""));
		assert.equal(await viewer.getByRole("button", { name: "Крутить барабан" }).count(), 0);
		await shot(pages[0], "phone-turn");

		const active = async () => {
			for (const page of pages) if (await page.evaluate(() => document.body.classList.contains("mine"))) return page;
			return undefined;
		};
		const seen = new Set();
		let back = false;
		for (const end = Date.now() + 100000; Date.now() < end && (await phase(owner)) !== "done"; ) {
			const page = await active();
			if (!page) {
				await sleep(60);
				continue;
			}
			const now = await phase(page);
			if (!seen.has(now)) {
				seen.add(now);
				await sleep(150);
				await Promise.all([shot(page, `phone-${now}`), shot(overlay, `scene-${now}`), shot(owner, `desk-${now}`), shot(viewer, `viewer-${now}`)]);
			}
			const open = await board(page);
			// Until the round is over nobody but the organizer has the word on the page.
			if (now !== "done") for (const other of [...pages, viewer, overlay]) assert.ok(!(await other.content()).toUpperCase().includes("МОЛОКО"));
			if (!back && now === "letter") {
				// The tab reloads in the middle of the move: the same seat and the same sector.
				back = true;
				const left = Date.now();
				await page.reload();
				const loaded = Date.now() - left;
				await until(page, "letter");
				t.diagnostic(`the page loaded in ${loaded} ms and was back at its move in ${Date.now() - left} ms`);
				await page.getByText("Ваш ход", { exact: true }).waitFor();
			}
			const letter = [..."МОЛОКО"].find((ch) => !open.includes(ch));
			const before = await page.locator("#line").textContent();
			await move(page, now, letter);
			await page.waitForFunction((text) => document.querySelector("#line").textContent !== text, before, { timeout: 1500 }).catch(() => {});
		}
		for (const page of [...pages, viewer, overlay]) {
			await until(page, "done");
			assert.equal((await board(page)).join(""), "МОЛОКО");
			await page.locator(".seat.winner").waitFor();
		}
		assert.ok(back, "The round must have reached a letter");
		await Promise.all([shot(pages[0], "phone-done"), shot(overlay, "scene-done"), shot(owner, "desk-done"), shot(viewer, "viewer-done")]);
		await press(owner, "Следующий раунд");
		await until(viewer, "setup");
		await owner.getByRole("heading", { name: "Тур 2" }).waitFor();
	});

	test("a table without phones and a real wheel; the site goes away and the show goes on", { timeout: 90000 }, async (t) => {
		const { owner, open, host, relay, shot } = await room(t);
		const overlay = await open(host.links.local_overlay, scene);
		const viewer = await open(host.links.player, phone, "Зритель");
		for (const [n, name] of ["Пётр Иванович", "Мария"].entries()) {
			await owner.locator(".pick select").nth(n).selectOption("new");
			await typed(owner, name);
			await owner.waitForFunction(([n, name]) => document.querySelectorAll(".pick select")[n]?.selectedOptions[0]?.textContent.startsWith(name), [n, name]);
		}
		await press(owner, "Настоящий");
		await press(owner, "Чёрный");
		await nameWord(owner, "Млечный Путь", "Галактика, в которой мы живём");
		await press(owner, "Начать раунд");
		await until(viewer, "turn");
		await relay.stop();
		await press(owner, "650");
		await press(owner, "Н");
		await overlay.getByText("Есть буква Н! Открыто: 1, +650 очков.").waitFor();
		assert.equal(await overlay.evaluate(() => document.documentElement.classList.contains("transparent")), false);
		await Promise.all([shot(owner, "desk-real"), shot(overlay, "scene-solid")]);
		await press(owner, "Банкрот");
		await overlay.getByText("Банкрот! Очки сгорели: Пётр Иванович. Ходит Мария.").waitFor();
		await relay.start();
		// The viewer comes back by itself and sees the table as it is now.
		await viewer.getByText("Банкрот! Очки сгорели: Пётр Иванович. Ходит Мария.").waitFor({ timeout: 20000 });
		await press(owner, "Пауза");
		await viewer.getByText("Пауза.", { exact: true }).waitFor();
		await shot(owner, "desk-pause");
		await press(owner, "Продолжить");
		await press(owner, "Неверно");
		await overlay.getByText("Слово названо неверно, Мария выбывает. Ходит Пётр Иванович.").waitFor();
		await press(owner, "Верно");
		await until(viewer, "done");
		await viewer.getByText("Пётр Иванович угадывает слово!").waitFor();
		await shot(viewer, "phone-phrase");
	});

	test("the second round starts with empty fields, and its first spin turns the wheel", { timeout: 90000 }, async (t) => {
		const { owner, open, host } = await room(t);
		const overlay = await open(host.links.local_overlay, scene);
		const round = async (word) => {
			await owner.locator(".pick select").first().selectOption("new");
			await typed(owner, "Пётр");
			await owner.waitForFunction(() => document.querySelector(".pick select").selectedOptions[0].textContent.startsWith("Пётр"));
			await nameWord(owner, word, "Задание раунда");
			await press(owner, "Начать раунд");
			await until(overlay, "turn");
			// Every angle of the spin itself, six seconds of it: a wheel that only jumps to its sector afterwards does not turn.
			await overlay.evaluate(() => {
				window.angles = new Set();
				window.drawn = 0;
				new MutationObserver(() => document.body.dataset.phase === "spin" && window.angles.add(document.querySelector(".wheel g").getAttribute("transform")))
					.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ["transform"] });
				const frame = () => {
					window.drawn++;
					requestAnimationFrame(frame);
				};
				requestAnimationFrame(frame);
			});
			await press(owner, "Крутить барабан");
			await overlay.waitForFunction(() => window.angles.size > 3, undefined, { timeout: 8000 }).catch(() => {});
			const { turned, drawn } = await overlay.evaluate(() => ({ turned: window.angles.size, drawn: window.drawn }));
			// A busy computer may give the scene almost no frames during the whole spin: then there is nothing to judge the wheel by.
			if (turned <= 3 && drawn < 30) t.diagnostic(`${word}: the scene has drawn only ${drawn} frames in 8 seconds`);
			else assert.ok(turned > 3, `${word}: the wheel stands still, ${turned} positions in ${drawn} frames`);
			await until(owner, "turn", "letter", "open", "box");
			await press(owner, "Открыть слово и закончить");
			await press(owner.getByRole("alertdialog"), "Открыть слово");
			await until(owner, "done");
			await press(owner, "Следующий раунд");
			await until(owner, "setup");
		};
		await round("Самовар");
		// The word everybody has just seen is not there to be played once more by a quick press.
		assert.equal(await owner.getByLabel("Загаданное слово или фраза").inputValue(), "");
		assert.equal(await owner.getByLabel("Задание, которое видят все").inputValue(), "");
		await round("Карусель");
	});

	test("a list of a thousand words opens, and a long list is added at once", { timeout: 60000 }, async (t) => {
		const hint = "Очень подробное задание. ".repeat(12).trim();
		const { owner } = await room(t, Array.from({ length: 900 }, () => ({ word: "САМОВАР", hint })));
		const size = (n) => owner.locator("#words h2 .count").filter({ hasText: new RegExp(`^${n}$`) }).waitFor();
		// The page answers a press in a fifth of a second. Playwright alone takes five to find a button by its role among
		// eighteen hundred of them, so here a button is found by its words.
		const press = (page, name) => page.locator("button").filter({ hasText: new RegExp(`^\\s*${name}\\s*$`) }).first().click();
		await size(900);
		await press(owner, "Добавить слова");
		const lines = Array.from({ length: 100 }, () => `Маяк — ${hint}`.slice(0, 118)).join("\n");
		assert.ok(lines.length > 11500 && lines.length <= 12000);
		await owner.getByLabel("Слова с заданиями").fill(lines);
		await press(owner, "Добавить");
		await size(1000);
		await press(owner, "Взять готовое");
		await owner.waitForFunction(() => document.querySelector(".field input").value !== "");
	});

	test("an operator runs the round without the word, and the super game has its minute", { timeout: 90000 }, async (t) => {
		const { owner, open, host, shot } = await room(t);
		const operator = await open(host.links.admin, desktop);
		const player = await open(host.links.player, phone, "Аня");
		assert.equal(await operator.getByLabel("Загаданное слово или фраза").count(), 0);
		await press(owner, "Добавить слова");
		await owner.getByLabel("Слова с заданиями").fill("Холодильник — Самый холодный шкаф в доме\nсл0во — цифра");
		await press(owner, "Добавить");
		await owner.getByText("Строка 2: В слове могут быть только буквы, пробелы и дефисы.").waitFor();
		await owner.getByLabel("Слова с заданиями").fill("Холодильник — Самый холодный шкаф в доме");
		await press(owner, "Добавить");
		await press(owner, "Загадать");
		await owner.waitForFunction(() => document.querySelector(".field input").value === "ХОЛОДИЛЬНИК");
		await press(owner, "Суперигра");
		await seat(owner, 0, "Аня");
		await press(owner, "Начать раунд");
		await until(player, "letters");
		for (const letter of "ХЛЫ") await press(player, letter);
		await shot(player, "phone-letters");
		// The operator takes the answers over and gives them back: one source at a time.
		await press(operator, "Отвечать за игрока");
		await player.getByText("Ваш ход. Отвечайте вслух: ответ введёт ведущий.").waitFor();
		await Promise.all([shot(operator, "operator-letters"), press(operator, "Вернуть игроку")]);
		await player.getByText("Выберите буквы").waitFor();
		for (const letter of "ХЛЫ") if ((await player.getByRole("button", { name: letter, exact: true }).getAttribute("aria-pressed")) !== "true") await press(player, letter);
		// Six letters of eleven: the others go out until one is given back.
		for (const letter of "АБВ") await press(player, letter);
		assert.ok(await player.getByRole("button", { name: "Г", exact: true }).isDisabled());
		for (const letter of "АБВ") await press(player, letter);
		assert.ok(await player.getByRole("button", { name: "Г", exact: true }).isEnabled());
		await press(player, "Открыть буквы");
		await until(operator, "think");
		assert.equal((await board(player)).join("|"), "Х||Л||||Л||||");
		for (const page of [operator, player]) assert.ok(!(await page.content()).toUpperCase().includes("ХОЛОДИЛЬНИК"));
		await player.getByLabel("Слово целиком").fill("холод");
		await press(player, "Ответить");
		await player.getByText("Нет, слово другое.").waitFor();
		await shot(player, "phone-think");
		await player.getByLabel("Слово целиком").fill("холодильник");
		await press(player, "Ответить");
		await until(operator, "done");
		await player.getByText("Аня побеждает в суперигре!").waitFor();
	});
});

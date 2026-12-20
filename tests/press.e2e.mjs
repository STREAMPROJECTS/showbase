// News from the game comes while a finger is on a button. A page that draws itself anew at that moment replaces the
// button, and the browser gives no click: the press is lost. The room pages and the client wait for the finger.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test, { after, before, describe } from "node:test";
import { chromium } from "playwright-core";
import { freePort, processFor, sleep, stand } from "./stand.mjs";

let browser;
before(async () => {
	browser = await chromium.launch({ channel: process.env.SHOWBASE_BROWSER ?? "chrome" });
});
after(() => browser.close());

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
	const open = async (url, name, ticket = (route) => route.fulfill({ json: { name, ticket: randomUUID() } })) => {
		const context = await browser.newContext();
		t.after(() => context.close());
		await context.route("**/api/play-ticket", ticket);
		const page = await context.newPage();
		page.setDefaultTimeout(10000);
		await page.goto(url);
		return page;
	};
	return { host, open };
}

test("a busy site keeps nobody at the door: the player comes in at once, the profile follows", { timeout: 60000 }, async (t) => {
	await Promise.all(Object.entries({
		"wheel-show": (owner) => owner.getByRole("button", { name: "Посадить", exact: true }),
		"quiz-board": (owner) => owner.getByText("Игрок", { exact: true }),
		// The organizer is the first one there.
		lotomal: (owner) => owner.getByText("2 / 1000"),
	}).map(async ([id, guest]) => {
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
	}));
});
describe("a press is not lost when the page has news", { concurrency: 3 }, () => {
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
	test("«Своя игра»: the organizer's lobby", { timeout: 60000 }, async (t) => {
		const { host, open } = await room(t, "quiz-board");
		const owner = await open(host.links.local_owner, "Ведущий");
		const tab = owner.getByRole("tab", { name: "Создать пак" });
		const anna = await open(host.links.player, "Аня");
		await anna.getByText("Ведущий ещё выбирает пак").waitFor();
		await holding(owner, tab, () => anna.close());
		await owner.locator("[role=tab][aria-selected=true]").filter({ hasText: "Создать пак" }).waitFor();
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
});

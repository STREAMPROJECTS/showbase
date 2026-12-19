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

/** Presses the button, lets `news` arrive while it is down, and lets go. */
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
	const open = async (url, name) => {
		const context = await browser.newContext();
		t.after(() => context.close());
		await context.route("**/api/play-ticket", (route) => route.fulfill({ json: { name, ticket: randomUUID() } }));
		const page = await context.newPage();
		page.setDefaultTimeout(10000);
		await page.goto(url);
		return page;
	};
	return { host, open };
}

describe("a press is not lost when the page has news", { concurrency: 3 }, () => {
	test("«Поле чудес»: the organizer and a player", { timeout: 60000 }, async (t) => {
		const { host, open } = await room(t, "wheel-show");
		const owner = await open(host.links.local_owner, "Ведущий");
		const anna = await open(host.links.player, "Аня");
		const seat = owner.getByRole("button", { name: "Посадить", exact: true });
		await holding(owner, seat, () => open(host.links.player, "Борис"));
		await anna.getByText("Вы играете в следующем раунде.").waitFor();
		const vera = await open(host.links.player, "Вера");
		await holding(vera, vera.getByRole("button", { name: "Хочу за барабан" }), () => seat.first().click());
		await owner.getByText("просится за барабан").waitFor();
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
	test("«Своя игра»: the organizer's lobby", { timeout: 60000 }, async (t) => {
		const { host, open } = await room(t, "quiz-board");
		const owner = await open(host.links.local_owner, "Ведущий");
		const tab = owner.getByRole("tab", { name: "Создать пак" });
		await holding(owner, tab, () => open(host.links.player, "Аня"));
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

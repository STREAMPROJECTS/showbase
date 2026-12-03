import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const primary = "https://showbase-swart.vercel.app";
const relay = "wss://showbase-relay.showbase-streamprojects.workers.dev";
const winner = { name: "Победитель: Field A", exact: true };

export async function verifyFieldLotomalRound({ invite, afterWin }) {
	const browser = await chromium.launch({ channel: "chrome", headless: true });
	let stage = "Chrome entry";
	const sockets = new Map();
	try {
		async function enter(role, nick) {
			stage = "join " + role;
			const target = new URL(await invite(role));
			const local = role.startsWith("local_");
			assert.ok(
				local ? target.hostname === "127.0.0.1" : target.origin === primary,
			);
			const page = await browser.newPage();
			page.setDefaultTimeout(20000);
			sockets.set(page, 0);
			page.on("websocket", (ws) => {
				if (new URL(ws.url()).origin === relay)
					sockets.set(page, sockets.get(page) + 1);
			});
			await page.goto(target.href);
			if (role !== "local_overlay") {
				await page.locator("#nick").fill(nick);
				await page.getByRole("button", { name: "Войти", exact: true }).click();
			}
			await page.locator("#game h1").getByText("Lotomal").waitFor();
			if (!local) assert.ok(sockets.get(page) > 0);
			return page;
		}
		const owner = await enter("local_owner", "Organizer");
		const admin = await enter("admin", "Operator");
		const first = await enter("player", "Field A");
		const second = await enter("player", "Field B");
		const spectator = await enter("spectator", "Viewer");
		const overlay = await enter("local_overlay", "OBS");
		stage = "start and deal";
		await owner
			.getByRole("button", { name: "Начать раунд", exact: true })
			.click();
		const ticket = (page) =>
			page
				.getByRole("table", { name: "Ваша карточка Lotomal" })
				.getByRole("button");
		await ticket(first).first().waitFor();
		await ticket(second).first().waitFor();
		const numbers = await ticket(first).allTextContents();
		const others = await ticket(second).allTextContents();
		assert.ok(
			numbers.length === 15 &&
				others.length === 15 &&
				numbers.join() !== others.join(),
		);
		for (const page of [admin, spectator, overlay])
			assert.equal(await page.locator("#game table").count(), 0);
		async function announce(number) {
			const revision = await first.locator("#revision").innerText();
			await admin.waitForFunction(
				(rev) => document.querySelector("#revision")?.textContent === rev,
				revision,
			);
			await admin.getByRole("spinbutton").fill(number);
			await admin.getByRole("button", { name: "Объявить номер" }).click();
			await first
				.getByRole("table")
				.getByRole("button", { name: number, exact: true })
				.click();
			await first
				.getByRole("table")
				.getByRole("button", { name: number + " ✓", exact: true })
				.waitFor();
		}
		const progress = (n) =>
			spectator.getByText("Field A · " + n + "/15", { exact: true }).waitFor();
		stage = "first move";
		await announce(numbers[0]);
		await progress(1);
		await overlay
			.getByText("Последний бочонок: " + numbers[0], { exact: true })
			.waitFor();
		stage = "operator undo";
		await admin
			.getByRole("button", { name: "Отменить выбранный номер" })
			.click();
		await progress(0);
		await first.waitForFunction(
			() =>
				document.querySelector("#game table") &&
				!document.querySelector('table [aria-pressed="true"]'),
		);
		await overlay
			.getByText("Бочонки ещё не объявлены", { exact: true })
			.waitFor();
		await announce(numbers[0]);
		await progress(1);
		stage = "player reconnect";
		const before = sockets.get(first);
		await first.reload();
		await first.locator('table [aria-pressed="true"]').waitFor();
		assert.ok(sockets.get(first) > before);
		const restored = (await ticket(first).allTextContents()).map((text) =>
			text.replace(/ ✓$/, ""),
		);
		assert.ok(numbers.join() === restored.join());
		assert.equal(await first.locator('table [aria-pressed="true"]').count(), 1);
		stage = "remaining moves";
		for (const number of numbers.slice(1)) await announce(number);
		stage = "winner";
		for (const page of [owner, admin, first, second, spectator])
			await page.getByRole("heading", winner).waitFor();
		await overlay
			.getByText("Последний бочонок: " + numbers.at(-1), { exact: true })
			.waitFor();
		assert.equal(
			await first.locator('table [aria-pressed="true"]').count(),
			15,
		);
		assert.equal(
			await second.locator('table [aria-pressed="true"]').count(),
			0,
		);
		for (const page of [admin, spectator, overlay])
			assert.equal(await page.locator("#game table").count(), 0);
		console.log(
			"PASS installed field Host, five Chrome roles, distinct tickets, undo, player WSS reconnect and 15 marks to a shared winner",
		);
		if (afterWin) {
			stage = "external spectator";
			await afterWin(await invite("spectator"));
		}
	} catch (error) {
		// Browser errors can include private invitations, selectors and ticket values.
		throw Error("Field round failed during " + stage + " (" + error.name + ")");
	} finally {
		await browser.close();
	}
}

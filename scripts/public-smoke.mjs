// Runs only against the explicitly selected public pilot and its local organizer.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright-core";
const dir = process.argv[2];
if (!dir) throw Error("Pass the dedicated pilot room data directory");
const links = JSON.parse(await readFile(join(dir, "invites.json"), "utf8"));
const publicURL = new URL(links.player);
assert.equal(publicURL.protocol, "https:");
assert.equal(new URL(links.local_owner).hostname, "127.0.0.1");
const browser = await chromium.launch({
	channel: process.env.SHOWBASE_BROWSER || "chrome",
	headless: true,
});
try {
	const participant = await browser.newContext({
			viewport: { width: 390, height: 844 },
		}),
		guest = await participant.newPage();
	const home = publicURL.origin;
	await guest.goto(home);
	await guest.getByRole("heading", { name: "Обзор", level: 1 }).waitFor();
	assert.ok(
		await guest.evaluate(
			() => document.documentElement.scrollWidth <= innerWidth,
		),
	);
	await guest.goto(home + "/#game/showbase.test-game");
	await guest.getByRole("heading", { name: "Счётчик", level: 1 }).waitFor();
	await guest.goto(home + "/#lobbies");
	await guest
		.getByText(publicURL.searchParams.get("room"), { exact: true })
		.click();
	async function enter(page, name) {
		await page.getByLabel("Имя", { exact: true }).fill(name);
		await page.getByRole("button", { name: "Войти", exact: true }).click();
		await page.waitForFunction(
			() => document.querySelector("#status")?.textContent === "На связи",
			null,
			{ timeout: 25000 },
		);
	}
	await enter(guest, "Участник пилота");
	const increment = guest.getByRole("button", { name: "Добавить очко" });
	if (!(await increment.isEnabled())) {
		const organizer = await browser.newPage();
		await organizer.goto(links.local_owner);
		await enter(organizer, "Ведущий пилота");
		await organizer.getByRole("button", { name: "Начать раунд" }).click();
	}
	const score = Number(await guest.locator("#score").innerText());
	await increment.click();
	await guest.waitForFunction(
		(next) => Number(document.querySelector("#score")?.textContent) === next,
		score + 1,
	);
	await guest.reload();
	await guest.waitForFunction(
		(next) =>
			document.querySelector("#status")?.textContent === "На связи" &&
			Number(document.querySelector("#score")?.textContent) === next,
		score + 1,
	);
	console.log(
		JSON.stringify({
			portal: home,
			room: publicURL.searchParams.get("room"),
			score: score + 1,
			publicRound: true,
			reload: true,
			mobileViewport: true,
		}),
	);
} finally {
	await browser.close();
}

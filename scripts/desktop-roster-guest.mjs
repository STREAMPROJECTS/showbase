import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright-core";

// The caller creates this local-only room and uses the native roster to remove the guest.
const data = join(process.argv[2], "data");
const journal = JSON.parse(await readFile(join(data, "recent-room.json"), "utf8"));
assert.match(journal.id, /^[a-f0-9-]{36}$/);
const links = JSON.parse(await readFile(join(data, "rooms", journal.id, "invites.json"), "utf8"));
const player = new URL(links.player);
assert.equal(player.origin, `http://127.0.0.1:${journal.port}`);
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
	const page = await browser.newPage();
	await page.goto(player.href);
	await page.getByLabel("Имя", { exact: true }).fill("Проверка Host");
	await page.getByRole("button", { name: "Войти", exact: true }).click();
	await page.waitForFunction(() => document.querySelector("#status").textContent === "На связи");
	await page.getByText(/нет нужных прав/i).waitFor({ timeout: 30000 });
} finally {
	await browser.close();
}

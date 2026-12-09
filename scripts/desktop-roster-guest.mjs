import assert from "node:assert/strict";
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright-core";

// The caller creates this local-only room and uses the native roster to remove the guest.
const data = join(process.argv[2], "data");
const names = await readdir(join(data, "rooms"));
const times = await Promise.all(names.map(async (name) => (await stat(join(data, "rooms", name))).mtimeMs));
const id = names[times.indexOf(Math.max(...times))];
assert.match(id, /^[a-f0-9-]{36}$/);
const links = JSON.parse(await readFile(join(data, "rooms", id, "invites.json"), "utf8"));
const player = new URL(links.player);
assert.equal(player.hostname, "127.0.0.1");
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

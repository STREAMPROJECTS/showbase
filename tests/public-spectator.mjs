// On-demand field check from a second computer. Only the guest room code is required.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";

const code = process.env.SHOWBASE_PUBLIC_ROOM;
if (!/^[0-9A-F]{8}$/.test(code ?? ""))
	throw Error("Expected a public room code");
const portal = new URL("https://showbase-swart.vercel.app");
portal.searchParams.set("room", code);
portal.searchParams.set("role", "spectator");
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
	const page = await browser.newPage();
	await page.goto(portal.href);
	await page.getByLabel("Имя", { exact: true }).fill("Проверка зрителя");
	await page.getByRole("button", { name: "Войти", exact: true }).click();
	async function waitForSnapshot() {
		await page.waitForFunction(
			() =>
				document.querySelector("#status")?.textContent === "На связи" &&
				/^\d+$/.test(document.querySelector("#score")?.textContent ?? ""),
			null,
			{ timeout: 45000 },
		);
	}
	await waitForSnapshot();
	assert.equal(await page.locator("#role").inputValue(), "spectator");
	await page.reload();
	await waitForSnapshot();
	console.log(
		"PASS external Chrome spectator received the Host score and rejoined after reload.",
	);
} finally {
	await browser.close();
}

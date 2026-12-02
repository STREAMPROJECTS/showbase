import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright-core";

const where = process.argv[2],
	links = JSON.parse(readFileSync(join(where, "invites.json"), "utf8"));
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
	async function enter(url, name) {
		const ctx = await browser.newContext(),
			p = await ctx.newPage();
		await p.goto(url);
		await p.getByLabel("Имя", { exact: true }).fill(name);
		await p.getByRole("button", { name: "Войти" }).click();
		await p.waitForFunction(
			() => document.querySelector("#status").textContent === "На связи",
		);
		return p;
	}
	if (process.argv[3] === "--check-private") {
		async function denied(url) {
			const ctx = await browser.newContext(),
				page = await ctx.newPage();
			await page.goto(url);
			await page.getByLabel("Имя", { exact: true }).fill("Гость");
			await page.getByRole("button", { name: "Войти" }).click();
			await page.getByText(/нет нужных прав/i).waitFor();
			await ctx.close();
		}
		const address = new URL(links.player);
		address.hash = "";
		await denied(address.href);
		const admitted = await enter(links.player, "Приглашённый");
		await admitted.reload();
		await admitted.waitForFunction(
			() => document.querySelector("#status").textContent === "На связи",
		);
		await denied(links.player);
		await enter(links.spectator, "Зритель");
		console.log(
			"PASS private room, single-use player and spectator links, refresh",
		);
	} else {
		const player = await enter(links.player, "Игрок");
		if (process.argv[3] === "--check-restore") {
			assert.equal(await player.locator("#score").innerText(), "1");
			console.log("PASS persisted score in installed runtime");
		} else {
			const owner = await enter(links.local_owner, "Организатор");
			await owner.getByRole("button", { name: "Начать раунд" }).click();
			await player.getByRole("button", { name: "Добавить очко" }).click();
			await owner.waitForFunction(
				() => document.querySelector("#score").textContent === "1",
			);
			console.log(
				"PASS native Host + two browser contexts + durable game command",
			);
		}
	}
} finally {
	await browser.close();
}

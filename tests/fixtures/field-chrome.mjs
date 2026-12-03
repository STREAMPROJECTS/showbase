import assert from "node:assert/strict";
import { chromium } from "playwright-core";

async function enter(page, link, name) {
	const response = await page.goto(link.href);
	assert.equal(response?.status(), 200);
	await page.getByLabel("Имя", { exact: true }).fill(name);
	await page.getByRole("button", { name: "Войти", exact: true }).click();
	await page.waitForFunction(
		() => document.querySelector("#status")?.textContent === "На связи",
	);
}

async function scoreAt(page, score, revision) {
	await page.waitForFunction(
		([s, r]) =>
			document.querySelector("#score")?.textContent === String(s) &&
			document.querySelector("#revision")?.textContent ===
				"Версия состояния " + r &&
			document.querySelector("#status")?.textContent === "На связи",
		[score, revision],
	);
}

export async function playInChrome(local, invite, relay) {
	const browser = await chromium.launch({ channel: "chrome", headless: true });
	let stage = "local Host login";
	try {
		const owner = await browser.newPage();
		await enter(owner, local, "Ведущий");
		stage = "public guest login";
		const guest = await browser.newPage();
		let relayConnections = 0;
		guest.on("websocket", (socket) => {
			if (new URL(socket.url()).origin === relay) relayConnections++;
		});
		await enter(guest, invite, "Игрок");
		assert.equal(new URL(guest.url()).origin, invite.origin);
		const personal = await guest.locator("#personal").innerText();
		assert.ok(personal.length > 0);
		stage = "round start and first guest move";
		await owner.getByRole("button", { name: "Начать раунд" }).click();
		await scoreAt(guest, 0, 1);
		await guest.getByRole("button", { name: "Добавить очко" }).click();
		await Promise.all([scoreAt(guest, 1, 2), scoreAt(owner, 1, 2)]);
		stage = "guest page reload and session recovery";
		const before = relayConnections;
		assert.ok(before > 0);
		const reloaded = await guest.reload();
		assert.equal(reloaded?.status(), 200);
		await scoreAt(guest, 1, 2);
		assert.ok((await guest.locator("#personal").innerText()) === personal);
		assert.ok(relayConnections > before);
		stage = "second guest move after reload";
		await guest.getByRole("button", { name: "Добавить очко" }).click();
		await Promise.all([scoreAt(guest, 2, 3), scoreAt(owner, 2, 3)]);
		console.log(
			`PASS Chrome ${browser.version()} guest UI over public WSS: 1 point at revision 2, new socket and same personal view after reload, 2 points at revision 3 on guest and Host`,
		);
	} catch (error) {
		// Browser navigation errors can include the private invitation URL.
		throw Error(`Field Chrome failed during ${stage} (${error.name})`);
	} finally {
		await browser.close();
	}
}

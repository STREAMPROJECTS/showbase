import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import axe from "axe-core";
import { chromium } from "playwright-core";

const [expectedCommit, directory, mode] = process.argv.slice(2);
assert.match(expectedCommit ?? "", /^[0-9a-f]{40}$/);
assert.ok(directory, "Pass an output directory");
const origin = "https://showbase-swart.vercel.app";
const response = await fetch(origin + "/build-manifest.json", { signal: AbortSignal.timeout(15000) });
assert.equal(response.status, 200);
const { commit, version, channel } = await response.json();
assert.equal(commit, expectedCommit);
assert.equal(channel, "production");
await mkdir(directory, { recursive: true });
const browser = await chromium.launch({ channel: "chrome" });
try {
	const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
	const errors = [];
	const accessibility = {};
	page.on("pageerror", (error) => errors.push(error.name));
	async function open(route, title) {
		await page.goto(origin + "/#" + route);
		await page.getByRole("heading", { level: 1, name: title, exact: true }).waitFor();
		await page.getByText(/^(Ищем активные комнаты|Проверяем эфиры)…$/).first().waitFor({ state: "hidden" });
		await page.evaluate(async () => {
			await document.fonts.ready;
			await Promise.all([...document.images].map((image) => image.decode().catch(() => {})));
		});
	}
	async function capture(name) {
		await page.screenshot({ path: join(directory, name + ".png"), mask: [page.locator(".lobby code, .lobby b")] });
	}
	for (const [route, title] of [
		["home", "Игровая площадка"], ["catalog", "Каталог игр"], ["game/showbase.test-game", "Счётчик"],
		["lobbies", "Лобби"], ["streams", "Сейчас в эфире"], ["login", "Вход в Showbase"],
		["developers", "Разработчикам"], ["profile", "Профиль"], ["library", "Библиотека"],
	]) {
		await open(route, title);
		if (route === "catalog") {
			await page.getByText("Локально в Host", { exact: true }).first().waitFor();
			await page.getByText("Скоро", { exact: true }).first().waitFor();
		}
		if (route === "home" || route === "catalog") await capture(route);
		await page.evaluate(axe.source);
		accessibility[route] = await page.evaluate(async () => {
			const tags = ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"];
			const result = await window.axe.run(document, { runOnly: { type: "tag", values: tags } });
			return result.violations.map(({ id, impact, nodes }) => ({ id, impact, count: nodes.length }));
		});
	}
	if (mode === "--twitch-only") {
		const config = await page.request.get(origin + "/api/twitch/config");
		assert.equal(config.status(), 200);
		const { enabled } = await config.json();
		assert.equal(typeof enabled, "boolean");
		for (const route of ["login", "register", "confirm"]) {
			await open(route, "Вход в Showbase");
			await (enabled
				? page.getByRole("link", { name: "Войти через Twitch" })
				: page.getByRole("button", { name: "Проверить ещё раз" })).waitFor();
			assert.equal(await page.locator('input[type=email],input[type=password]').count(), 0);
			const retired = await page.request.post(origin + "/api/" + route, {
				headers: { Origin: origin, "Content-Type": "application/json" },
				data: {},
			});
			assert.equal(retired.status(), 410);
			assert.equal(retired.headers()["set-cookie"], undefined);
		}
		await capture("twitch-account");
		console.log("PASS three public account screens and retired account endpoints; Twitch enabled:", enabled);
	}
	await open("game/lotomal", "Lotomal");
	await capture("game");
	await page.setViewportSize({ width: 390, height: 844 });
	await open("home", "Игровая площадка");
	assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
	await capture("mobile");
	const result = { commit, version, origin, browser: browser.version(), mobileViewport: "390x844", pageErrors: errors, accessibility };
	await writeFile(join(directory, "public-check.json"), JSON.stringify(result, null, 2) + "\n");
	assert.deepEqual(errors, []);
	assert.deepEqual(Object.values(accessibility).flat(), []);
	console.log("PASS nine production routes, settled lobby and stream states, mobile width, zero axe violations", commit);
} finally {
	await browser.close();
}

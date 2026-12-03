import assert from "node:assert/strict";
import { mkdir } from "node:fs/promises";
import { chromium } from "playwright-core";
import { reviewServer } from "./design-review.mjs";

const server = await reviewServer(0);
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
	const page = await browser.newPage();
	const errors = [];
	page.on("pageerror", (err) => errors.push(err.message));
	const shots = [
		["home-1440", 1440, 900, "site", "home"],
		["home-1920", 1920, 1080, "site", "home"],
		["mobile", 390, 844, "site", "home"],
		["host-1280", 1280, 720, "host", "library"],
		["host-1920", 1920, 1080, "host", "library"],
		["game", 1440, 900, "site", "game/lotomal"],
		["streams", 1440, 900, "site", "streams"],
		["lobbies", 1440, 900, "site", "lobbies"],
	];
	for (const variant of ["a", "b", "c"]) {
		const folder = "docs/design-review/" + variant;
		await mkdir(folder, { recursive: true });
		for (const [name, width, height, surface, route] of shots) {
			await page.setViewportSize({ width, height });
			await page.goto(
				server.origin +
					"/?variant=" +
					variant +
					"&surface=" +
					surface +
					"#" +
					route,
			);
			await page.locator("main h1").first().waitFor();
			if (["streams", "lobbies"].includes(route))
				await page.waitForFunction(
					() =>
						!document
							.querySelector("#directory")
							?.textContent.includes("Загрузка"),
				);
			await page.evaluate(() =>
				Promise.all([...document.images].map((img) => img.decode())),
			);
			assert.ok(
				await page.evaluate(
					() => document.documentElement.scrollWidth <= innerWidth,
				),
				"Horizontal overflow: " + variant + " " + name,
			);
			await page.screenshot({ path: folder + "/" + name + ".png" });
		}
		await page.getByRole("link", { name: "Магазин", exact: true }).click();
		await page.locator(".tile").first().click();
		await page.locator(".detail").waitFor();
		await page.getByRole("link", { name: "Лаунчер", exact: true }).click();
		await page.locator(".shelf").getByText("Lotomal").click();
		assert.equal(await page.locator("main h1").textContent(), "Lotomal");
	}
	assert.deepEqual(errors, []);
	console.log(
		"PASS 24 Chrome screenshots, 3 catalogue and launcher navigation flows, overflow and uncaught errors",
	);
} finally {
	await browser.close();
	await server.close();
}

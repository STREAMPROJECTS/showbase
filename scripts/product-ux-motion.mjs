// Measure an interrupted press on the ordinary storefront in a disposable local profile.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { freePort, processFor } from "../tests/stand.mjs";

const directory = await mkdtemp(join(tmpdir(), "showbase-motion-"));
const port = await freePort();
const server = processFor("scripts/alpha-server.mjs", {
	...process.env,
	SHOWBASE_PLATFORM_PORT: String(port),
	SHOWBASE_PLATFORM_DATA: directory,
	SHOWBASE_ALPHA_LOBBY_FILE: join(directory, "lobbies.json"),
});

let browser;
try {
	await server.ready("alpha_ready");
	browser = await chromium.launch({ channel: "chrome" });
	const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
	await page.goto(`http://127.0.0.1:${port}/#home`);
	await page.locator(".live-empty").waitFor();
	await page.locator(".game-jacket").first().waitFor();
	await page.evaluate(async () => {
		await document.fonts.ready;
		await Promise.all(Array.from(document.images, image => image.decode().catch(() => {})));
	});
	const button = page.locator(".code-box button");
	const client = await page.context().newCDPSession(page);
	await client.send("Performance.enable");
	const layouts = async () => {
		const { metrics } = await client.send("Performance.getMetrics");
		return metrics.find(metric => metric.name === "LayoutCount").value;
	};
	const rows = [];
	for (const rate of [1, 4]) {
		await client.send("Emulation.setCPUThrottlingRate", { rate });
		await button.hover();
		await page.waitForTimeout(200);
		const before = await layouts();
		const sample = page.evaluate(() => new Promise(resolve => {
			const times = [];
			function frame(time) {
				times.push(time);
				if (times.length < 91) requestAnimationFrame(frame);
				else resolve(times.slice(1).map((value, index) => value - times[index]));
			}
			requestAnimationFrame(frame);
		}));
		await page.mouse.down();
		await page.waitForTimeout(160);
		assert.notEqual(await button.evaluate(el => getComputedStyle(el).transform), "none");
		await page.mouse.move(2, 2);
		await page.mouse.up();
		const intervals = (await sample).sort((a, b) => a - b);
		rows.push({
			cpuThrottle: rate, frames: intervals.length,
			layouts: (await layouts()) - before,
			p95FrameIntervalMs: Number(intervals[Math.floor(intervals.length * 0.95)].toFixed(2)),
			maxFrameIntervalMs: Number(intervals.at(-1).toFixed(2)),
		});
	}
	await client.send("Emulation.setCPUThrottlingRate", { rate: 1 });
	await page.locator("#room-code").focus();
	await page.keyboard.press("Tab");
	assert(await button.evaluate(el => el.matches(":focus-visible")));
	await page.keyboard.down("Space");
	await page.waitForTimeout(160);
	assert.equal(await button.evaluate(el => getComputedStyle(el).transform), "none");
	await page.locator("#room-code").focus();
	await page.keyboard.up("Space");
	await page.emulateMedia({ reducedMotion: "reduce" });
	await button.hover();
	await page.mouse.down();
	const reduced = await button.evaluate(el => {
		const style = getComputedStyle(el);
		return { transform: style.transform, duration: style.transitionDuration };
	});
	assert.deepEqual(reduced, { transform: "none", duration: "0s" });
	await page.mouse.move(2, 2);
	await page.mouse.up();
	const widths = [320, 390, 600, 601, 768, 1024, 1440];
	for (const width of widths) {
		await page.setViewportSize({ width, height: 900 });
		assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `Overflow at ${width}`);
	}
	console.log(JSON.stringify({ browser: browser.version(), rows, reduced, widths }, null, 2));
} finally {
	await browser?.close();
	await server.stop();
	await rm(directory, { recursive: true, force: true });
}

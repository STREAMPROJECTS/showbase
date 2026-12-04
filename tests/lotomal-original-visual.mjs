import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createRequire } from "node:module";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { chromium } from "playwright-core";
import { freePort } from "./stand.mjs";

// Run only against the local reference copy and a fresh test profile of the installed Host.
const referenceDirectory = resolve(".showbase/originals/local lotomal");
const referenceRequire = createRequire(join(referenceDirectory, "package.json"));
const { createApp } = referenceRequire("./server/app.js");
const { PNG } = referenceRequire("pngjs");
const output = resolve("test-results/lotomal-original-visual");
const referenceAdmin = randomBytes(32).toString("hex");
const reference = createApp({
	adminToken: referenceAdmin,
	dbPath: ":memory:",
	requireTwitch: false,
	log: { info() {}, warn() {}, error() {} },
});
const [mode, runtimeDirectory] = process.argv.slice(2);
assert.ok(mode === "--reference-only" || (mode === "--compare" && runtimeDirectory),
	"Use --reference-only or --compare <installed lotomal-lab runtime directory>");

async function openHost(directory) {
	const runtime = resolve(directory);
	const deployment = JSON.parse(await readFile(join(runtime, "deployment.json"), "utf8"));
	assert.equal(deployment.scope, "lotomal-lab");
	const child = spawn(join(runtime, "node.exe"), ["supervisor.mjs"], {
		cwd: runtime, windowsHide: true, stdio: ["pipe", "pipe", "ignore"],
		env: {
			...process.env, NODE_OPTIONS: "",
			SHOWBASE_PROFILE: await mkdtemp(join(output, "profile-")),
			SHOWBASE_PLATFORM_PORT: String(await freePort()),
		},
	});
	const done = once(child, "close");
	const lines = createInterface({ input: child.stdout });
	// Startup includes loading the installed catalog and opening the local platform.
	// Request role links after the native protocol reports the initial state.
	await new Promise((ok, fail) => {
		const timer = setTimeout(() => finish(false), 45000);
		function onLine(line) { if (JSON.parse(line).type === "state") finish(true); }
		function onClose() { finish(false); }
		function finish(ready) {
			clearTimeout(timer);
			child.off("close", onClose);
			lines.off("line", onLine);
			if (ready) ok();
			else { child.stdin.end(); fail(new Error("Installed Host did not become ready")); }
		}
		lines.on("line", onLine);
		child.once("close", onClose);
	});
	return {
		async link(role) {
			const waiting = new Promise((ok, fail) => {
				const timer = setTimeout(() => finish(null), 30000);
				function finish(url) {
					clearTimeout(timer);
					lines.off("line", onLine);
					child.off("close", onClose);
					if (url) ok(url);
					else fail(new Error("Installed Host did not issue the local owner link"));
				}
				function onClose() { finish(null); }
				function onLine(line) {
					const event = JSON.parse(line);
					if (event.type === "error") finish(null);
					if (event.type === "link") {
						const url = new URL(event.url);
						finish(url.origin === "http://127.0.0.1:" + url.port ? url : null);
					}
				}
				lines.on("line", onLine);
				child.once("close", onClose);
			});
			child.stdin.write(JSON.stringify({ cmd: "original-lotomal", role, open: false }) + "\n");
			return waiting;
		},
		async close() {
			child.stdin.end();
			const timer = setTimeout(() => child.kill(), 12000);
			try { assert.equal((await done)[0], 0); }
			finally { clearTimeout(timer); lines.close(); }
		},
	};
}

async function capture(browser, getStart, isReference) {
	const results = new Map();
	for (const viewport of [{ width: 1440, height: 900 }, { width: 390, height: 844 }]) {
		const start = await getStart("owner");
		const context = await browser.newContext({ viewport, deviceScaleFactor: 1, reducedMotion: "reduce", serviceWorkers: "block" });
		try {
			await context.route(/^https?:/, (route) => {
				if (new URL(route.request().url()).origin === start.origin) return route.continue();
				return route.abort();
			});
			if (isReference) {
				const response = await context.request.post(new URL("/api/session", start).href, {
					headers: { Origin: start.origin }, data: { nickname: "Ведущий" },
				});
				assert.ok(response.ok(), "Reference session could not be created");
			}
			const page = await context.newPage();
			const errors = [];
			page.on("pageerror", (err) => errors.push(err.name));
			try { await page.goto(start.href); }
			catch { throw new Error("Could not open the local game in Chrome"); }
			await page.locator("#mainMenu.active").waitFor();
			await page.waitForFunction(() => {
				const badge = document.getElementById("connStatus");
				return badge?.classList.contains("connected") && getComputedStyle(badge).opacity === "0";
			}, undefined, { timeout: 15000 });
			async function shot(name) {
				await page.evaluate(async () => {
					const backgrounds = new Set();
					for (const element of document.querySelectorAll("body, body *")) {
						if (!element.getClientRects().length) continue;
						for (const pseudo of [null, "::before", "::after"]) {
							const style = getComputedStyle(element, pseudo);
							for (const match of style.backgroundImage.matchAll(/url\("([^"]+)"\)/g)) backgrounds.add(match[1]);
						}
					}
					await Promise.all([...backgrounds].map(src => {
						const image = new Image();
						image.src = src;
						return image.decode();
					}));
					await document.fonts.ready;
					await Promise.all([...document.images].filter(image => image.currentSrc).map(image => image.decode().catch(() => {})));
					await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)));
				});
				const file = name + "-" + viewport.width;
				const frame = await page.screenshot({ animations: "disabled", caret: "hide" });
				await writeFile(join(output, (isReference ? "reference-" : "host-") + file + ".png"), frame);
				results.set(file, frame);
			}
			await shot("menu");
			await page.getByRole("button", { name: "Создать лобби", exact: true }).click();
			await page.locator("#createLobbyScreen.active").waitFor();
			await page.mouse.move(0, 0);
			await shot("create");
			await page.getByRole("button", { name: "Назад", exact: true }).click();
			await page.getByRole("button", { name: "Настройки", exact: true }).click();
			await page.locator("#settingsScreen.active").waitFor();
			await page.mouse.move(0, 0);
			await shot("settings");
			await page.getByRole("button", { name: "Назад", exact: true }).click();
			await page.mouse.move(0, 0);
			let appearance;
			if (!isReference) {
				appearance = await context.newPage();
				const url = await getStart("appearance");
				assert.equal(url.origin, start.origin);
				try { await appearance.goto(url.href); }
				catch { throw new Error("Could not open the local theme picker"); }
			}
			for (const theme of ["broadcast", "spruce", "midnight", "paper"]) {
				if (isReference) {
					const response = await context.request.put(new URL("/api/admin/appearance", start).href, {
						headers: { Origin: start.origin, "x-admin-token": referenceAdmin }, data: { theme },
					});
					assert.ok(response.ok(), "Reference theme was not saved");
				} else {
					await appearance.locator('button[data-theme="' + theme + '"]').click();
				}
				await page.waitForFunction(t => document.documentElement.dataset.theme === t, theme);
				if (theme !== "paper") await shot("menu-" + theme);
			}
			// Use the real profile picker and its crop control, without personal photos.
			await page.getByRole("button", { name: "Профиль", exact: true }).click();
			const stamp = new PNG({ width: 48, height: 48 });
			stamp.data.fill(255);
			await page.locator('#markStylePicker input[type="file"]').first().setInputFiles({
				name: "showbase-test.png", mimeType: "image/png", buffer: PNG.sync.write(stamp),
			});
			await page.locator("#cropModal.show").getByRole("button", { name: "Применить" }).click();
			const selectedStamp = page.locator('#markStylePicker button.active[title="showbase-test"] img');
			await selectedStamp.waitFor();
			assert.equal(await selectedStamp.evaluate(async img => { await img.decode(); return img.naturalWidth; }), 128);
			await page.reload();
			await page.getByRole("button", { name: "Профиль", exact: true }).click();
			await selectedStamp.waitFor();
			await page.getByRole("button", { name: "Удалить отметку" }).click();
			await selectedStamp.waitFor({ state: "detached" });
			assert.deepEqual(errors, [], "Browser script errors");
		} finally {
			await context.close();
		}
	}
	return results;
}

await mkdir(output, { recursive: true });
let browser, host;
try {
	const port = await reference.listen(0, "127.0.0.1");
	// Use the same software compositor for both windows, including antialiased edges.
	browser = await chromium.launch({ channel: "chrome", args: ["--disable-gpu", "--force-color-profile=srgb"] });
	const original = await capture(browser, () => new URL("http://127.0.0.1:" + port), true);
	if (mode === "--compare") {
		host = await openHost(runtimeDirectory);
		const actual = await capture(browser, role => host.link(role), false);
		const comparisons = {};
		for (const [name, referenceImage] of original) {
			const a = PNG.sync.read(referenceImage);
			const b = PNG.sync.read(actual.get(name));
			assert.equal(a.width, b.width);
			assert.equal(a.height, b.height);
			let differentPixels = 0;
			for (let i = 0; i < a.data.length; i += 4) {
				if (a.data.readUInt32BE(i) !== b.data.readUInt32BE(i)) differentPixels++;
			}
			comparisons[name] = differentPixels;
		}
		await writeFile(join(output, "comparison.json"), JSON.stringify({ browser: browser.version(), differentPixels: comparisons }, null, 2) + "\n");
		console.log(comparisons);
		assert.ok(Object.values(comparisons).every(count => count === 0), "Visible differences from the original screens");
	} else {
		console.log("Captured", original.size, "reference screens in", browser.version());
	}
} finally {
	await browser?.close();
	await host?.close();
	await reference.close();
}

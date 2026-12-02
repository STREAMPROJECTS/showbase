import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { mkdtemp, writeFile, rename, rm, mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { chromium } from "playwright-core";
import { stand, freePort, processFor } from "./stand.mjs";

test("Alpha discovery, account, library, installer, guest room and responsive navigation", {
	timeout: 120000,
}, async (t) => {
	const cleanups = [];
	t.after(async () => {
		const errors = [];
		for (const close of cleanups.reverse()) {
			try {
				await close();
			} catch (e) {
				errors.push(e);
			}
		}
		if (errors.length)
			throw new AggregateError(errors, "test resource cleanup failed");
	});
	const files = await mkdtemp(join(tmpdir(), "showbase-alpha-ui-"));
	cleanups.push(() => rm(files, { recursive: true, force: true }));
	const s = await stand();
	cleanups.push(() => s.close());
	const dev = await s.setup("alpha-room");
	await s.relay();
	const host = await s.host(dev);
	await host.ready("room_online");
	const port = await freePort(),
		origin = `http://127.0.0.1:${port}`,
		listing = join(files, "public-lobby.json");
	await writeFile(
		listing,
		JSON.stringify({
			code: host.code,
			port: new URL(host.links.player).port * 1,
			gameId: "showbase.test-game",
			expiresAt: Date.now() + 100000,
		}),
	);
	const proc = processFor("scripts/alpha-server.mjs", {
		...process.env,
		SHOWBASE_PLATFORM_PORT: String(port),
		SHOWBASE_PLATFORM_DATA: files,
		SHOWBASE_ALPHA_LOCAL_PLAYER: "http://127.0.0.1:1/",
		SHOWBASE_ALPHA_LOBBY_FILE: listing,
	});
	cleanups.push(() => proc.stop());
	await proc.ready("alpha_ready");
	const b = await chromium.launch({
		channel: process.env.SHOWBASE_BROWSER ?? "chrome",
		headless: true,
	});
	cleanups.push(() => b.close());
	const ctx = await b.newContext({
			viewport: { width: 1440, height: 960 },
			deviceScaleFactor: 1,
		}),
		p = await ctx.newPage(),
		errors = [];
	p.on("pageerror", (e) => errors.push(e.message));
	const out =
		process.env.SHOWBASE_CAPTURE === "yes"
			? resolve("artifacts/screenshots")
			: null;
	if (out) await mkdir(out, { recursive: true });
	async function shot(page, name, options = {}) {
		if (out) {
			await page.evaluate(async () => {
				await document.fonts.ready;
				await Promise.all(
					Array.from(document.images, (i) => i.decode().catch(() => {})),
				);
			});
			await page.screenshot({
				path: join(out, `${name}.png`),
				animations: "disabled",
				...options,
			});
		}
	}
	async function page(hash, title, name) {
		await p.goto(`${origin}/#${hash}`);
		await p
			.getByRole("heading", { name: title, exact: true, level: 1 })
			.waitFor();
		if (name) await shot(p, name);
	}
	await page("home", "Обзор", "web-home");
	await p.locator(".hero .button").click();
	await p
		.getByRole("heading", { name: "Счётчик", exact: true, level: 1 })
		.waitFor();
	await shot(p, "web-game");
	await page("catalog", "Каталог игр", "web-catalog");
	await p.getByRole("button", { name: "Скоро", exact: true }).click();
	assert.equal(await p.locator(".game-card").count(), 1);
	await p.getByRole("button", { name: "Все игры", exact: true }).click();
	await p.getByRole("searchbox").fill("Wheel Show");
	assert.equal(await p.locator(".game-card").count(), 1);
	await p.getByRole("searchbox").fill("неизвестное название");
	await p.getByText("Игры не найдены").waitFor();
	await p.getByRole("button", { name: "Сбросить фильтры" }).click();
	await page("download", "Скачать клиент", "web-download");
	const link = p.getByRole("link", { name: "Скачать для Windows" });
	if (await link.count()) {
		const head = await ctx.request.head(
			origin + (await link.getAttribute("href")),
		);
		assert.equal(head.status(), 200);
		assert.ok(Number(head.headers()["content-length"]) > 10000);
	}
	await page("confirm", "Подтверждение почты", "web-confirm");
	await page("developers", "Разработчикам", "web-developers");
	assert.equal(
		(await ctx.request.get(`${origin}/docs/game-sdk.md`)).status(),
		200,
	);
	await page("login", "Вход в Showbase", "web-login");
	await page("register", "Регистрация", "web-register");
	const email = `alpha-${randomUUID()}@example.invalid`,
		password = randomUUID();
	await p.getByLabel("Имя", { exact: true }).fill("Организатор");
	await p.getByLabel("Электронная почта").fill(email);
	await p.getByLabel("Пароль").fill(password);
	await p.getByRole("button", { name: "Создать аккаунт" }).click();
	await p.getByRole("heading", { name: "Профиль", exact: true }).waitFor();
	await p.getByLabel("Отображаемое имя").fill("Ведущий");
	await p.getByRole("button", { name: "Сохранить имя" }).click();
	await p.getByText("Имя сохранено.").waitFor();
	await shot(p, "web-profile", { mask: [p.locator(".profile-head p")] });
	await page("game/showbase.test-game", "Счётчик");
	await p.getByRole("button", { name: "Добавить в библиотеку" }).click();
	await p.getByRole("link", { name: "В библиотеке", exact: true }).click();
	await p.getByRole("heading", { name: "Счётчик" }).waitFor();
	await shot(p, "web-library");
	await p.reload();
	await p.getByRole("heading", { name: "Счётчик" }).waitFor();
	await page("profile", "Профиль");
	await p.getByRole("button", { name: "Выйти из аккаунта" }).click();
	await p.getByRole("heading", { name: "Обзор", level: 1 }).waitFor();
	await page("login", "Вход в Showbase");
	await p.getByLabel("Электронная почта").fill(email);
	await p.getByLabel("Пароль").fill(password);
	await p.getByRole("button", { name: "Войти", exact: true }).click();
	await p.getByRole("heading", { name: "Профиль", exact: true }).waitFor();
	const guestCtx = await b.newContext({
			viewport: { width: 1440, height: 960 },
		}),
		guest = await guestCtx.newPage();
	await guest.goto(`${origin}/#lobbies`);
	await guest.getByText(host.code, { exact: true }).waitFor();
	await shot(guest, "web-lobbies");
	await rename(listing, join(files, "join-route.json"));
	await guest.getByRole("button", { name: /Обновить/ }).click();
	await guest.getByText("Публичных лобби пока нет").waitFor();
	await guest.getByLabel("Код лобби").fill(host.code);
	await guest.getByRole("button", { name: "Подключиться по коду" }).click();
	await guest.getByLabel("Имя", { exact: true }).waitFor();
	await shot(guest, "web-join");
	await guest.getByLabel("Имя", { exact: true }).fill("Участник");
	await guest.getByRole("button", { name: "Войти" }).click();
	const control = await ctx.newPage();
	await control.goto(host.links.local_owner);
	await control.getByLabel("Имя", { exact: true }).fill("Ведущий");
	await control.getByRole("button", { name: "Войти" }).click();
	await control.getByRole("button", { name: "Начать раунд" }).click();
	await guest.getByRole("button", { name: "Добавить очко" }).click();
	await guest.waitForFunction(
		() => document.querySelector("#score")?.textContent === "1",
	);
	await shot(guest, "web-playing", { mask: [guest.locator("#personal")] });
	await p.setViewportSize({ width: 390, height: 844 });
	await page("home", "Обзор", "web-mobile");
	assert.ok(
		await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
	);
	await p.getByRole("button", { name: "Открыть меню" }).click();
	await p
		.locator("#navigation")
		.getByRole("link", { name: "Каталог игр" })
		.click();
	await p.getByRole("heading", { name: "Каталог игр", level: 1 }).waitFor();
	await p.route("**/api/catalog", (r) => r.abort());
	await p.reload();
	await p.getByRole("heading", { name: "Нет связи с платформой" }).waitFor();
	await p.unroute("**/api/catalog");
	await p.getByRole("button", { name: "Повторить" }).click();
	await p.getByRole("heading", { name: "Каталог игр", level: 1 }).waitFor();
	await p.route("**/api/session", (r) =>
		r.fulfill({ status: 503, json: { error: "unavailable" } }),
	);
	await p.reload();
	await p.getByRole("heading", { name: "Каталог игр", exact: true }).waitFor();
	await p.getByText("Аккаунт недоступен", { exact: true }).waitFor();
	await page("profile", "Аккаунт временно недоступен");
	await page("download", "Скачать клиент");
	await p.route("**/api/catalog", (r) => r.fulfill({ json: { games: null } }));
	await p.reload();
	await p
		.getByRole("heading", { name: "Скачать клиент", exact: true })
		.waitFor();
	await page("catalog", "Нет связи с платформой");
	await p.unroute("**/api/session");
	await p.unroute("**/api/catalog");
	await p.getByRole("button", { name: "Повторить" }).click();
	await p.getByRole("heading", { name: "Каталог игр", exact: true }).waitFor();
	assert.deepEqual(errors, []);
});

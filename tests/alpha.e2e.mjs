import assert from "node:assert/strict";
import test from "node:test";
import { existingLocalSession } from "./fixtures/local-session.mjs";
import { mkdtemp, writeFile, rename, rm, mkdir } from "node:fs/promises";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { chromium, firefox, webkit } from "playwright-core";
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
	const relay = await s.relay();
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
		SHOWBASE_DIAGNOSTIC_MODULE: "1",
		SHOWBASE_PLATFORM_DATA: files,
		SHOWBASE_ALPHA_LOCAL_PLAYER: "http://127.0.0.1:1/",
		SHOWBASE_ALPHA_LOBBY_FILE: listing,
	});
	cleanups.push(() => proc.stop());
	await proc.ready("alpha_ready");
	const selected = process.env.SHOWBASE_BROWSER ?? "chrome";
	const engine =
		selected === "firefox"
			? firefox
			: selected === "webkit"
				? webkit
				: chromium;
	const b = await engine.launch({
		...(engine === chromium ? { channel: selected } : {}),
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
			? resolve(
					"artifacts/screenshots",
					process.env.SHOWBASE_CAPTURE_BASELINE === "yes" ? "before" : "after",
				)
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
			const original = page.viewportSize();
			for (const [width, height] of [
				[1440, 900],
				[1920, 1080],
				[390, 844],
				[360, 800],
			]) {
				await page.setViewportSize({ width, height });
				assert.ok(
					await page.evaluate(
						() => document.documentElement.scrollWidth <= innerWidth,
					),
					`${name} overflows at ${width}`,
				);
				await page.screenshot({
					path: join(out, `${name}-${width}.png`),
					animations: "disabled",
					...options,
					mask: [
						...(options.mask ?? []),
						page.locator("#code, #identity, #personal, .lobby code"),
					],
				});
			}
			await page.setViewportSize(original);
		}
	}
	async function page(hash, title, name) {
		await p.goto(`${origin}/#${hash}`);
		await p
			.getByRole("heading", { name: title, exact: true, level: 1 })
			.waitFor();
		if (name) await shot(p, name);
	}
	// The real public catalog, navigation and join field must precede store.js.
	const cold = await ctx.newPage();
	let releaseScript;
	const pendingScript = new Promise(resolve => { releaseScript = resolve; });
	await cold.route("**/store.js", async route => {
		await pendingScript;
		await route.continue();
	});
	try {
		await cold.goto(origin + "/#home", { waitUntil: "commit" });
		await cold.locator(".discovery").getByText("Доступно", { exact: true }).first().waitFor();
		assert.ok(await cold.locator("#navigation a").count() > 0);
		assert.equal(await cold.locator(".game-ticket img").count(), 3);
		const input = cold.getByLabel("Код лобби", { exact: true });
		await input.fill("A1B2");
		await input.evaluate(el => el.setSelectionRange(2, 2));
		releaseScript();
		// Nobody plays now: the home page keeps quiet about it, the page of lobbies says so.
		await cold.locator("#live-list .empty").waitFor({ state: "attached" });
		assert.equal(await cold.locator(".community").isVisible(), false);
		assert.deepEqual(await cold.locator(".ticker-row").first().locator(".fact:visible b").allTextContents(), ["3"]);
		assert.equal(await input.inputValue(), "A1B2");
		assert.ok(await input.evaluate(el => document.activeElement === el && el.selectionStart === 2));
	} finally {
		releaseScript();
		await cold.close();
	}
	await page("settings", "О сборке");
	const manifestResponse = await p.request.get(origin + "/build-manifest.json");
	assert.equal(manifestResponse.status(), 200);
	const manifest = await manifestResponse.json();
	assert.match(manifest.commit, /^[a-f0-9]{40}$/);
	assert.ok(await p.getByText(manifest.commit, { exact: false }).count());
	assert.equal(
		await p.getByRole("link", { name: "Манифест сборки" }).getAttribute("href"),
		"/build-manifest.json",
	);
	await page("home", "Игровая площадка", "web-home");
	await p.locator(".discovery").getByRole("link", { name: /Lotomal/ }).click();
	await p
		.getByRole("heading", { name: "Lotomal", exact: true, level: 1 })
		.waitFor();
	await shot(p, "web-game");
	await p.getByRole("link", {name:"На главную", exact:true}).click();
	await p.getByRole("heading",{name:"Игровая площадка"}).waitFor();
	await p.goto(origin + "/#game/showbase.test-game");
	await p.getByRole("heading",{name:"Игра не найдена"}).waitFor();
	await page("streams", "Сейчас в эфире", "web-streams");
	await p
		.getByText(/Не удалось проверить эфиры|Сейчас нет открытых эфиров/)
		.waitFor();
	await page("catalog", "Каталог игр", "web-catalog");
	const lotomalCard = p.locator("article").filter({ has: p.locator('a[href="#game/lotomal"]') });
	await lotomalCard.getByText("Доступно").waitFor();
	assert.equal(await lotomalCard.getByRole("link", { name: "Скачать Showbase Host" }).count(), 0);
	await lotomalCard.locator(".game-card").click();
	await p.getByText(/Чтобы провести игру, скачайте/).waitFor();
	assert.equal(await p.getByText(/Установка (станет доступна|откроется)/).count(), 0);
	await p.locator(".purchase").getByRole("link", { name: "Скачать Showbase Host" }).click();
	await p.getByRole("heading", { name: "Скачать Showbase Host", level: 1 }).waitFor();
	await page("catalog", "Каталог игр");
	// Every game is out: there is nothing to choose from, so there are no buttons for it.
	assert.equal(await p.locator(".game-card").count(), 3);
	assert.equal(await p.locator("[data-status]").count(), 0);
	await p.locator(".game-card", { hasText: "Поле чудес" }).click();
	await p.getByRole("heading", { name: "Поле чудес", exact: true }).waitFor();
	await p.locator(".purchase").getByRole("link", { name: "Скачать Showbase Host" }).waitFor();
	await page("catalog", "Каталог игр");
	await p.getByRole("searchbox").fill("Поле чудес");
	assert.equal(await p.locator(".game-card").count(), 1);
	await p.getByRole("searchbox").fill("неизвестное название");
	await p.getByText("Игры не найдены").waitFor();
	await p.getByRole("button", { name: "Сбросить фильтры" }).click();
	await page("data", "Данные и связь", "web-data");
	assert.equal(await p.getByRole("link", { name: "Написать на GitHub" }).getAttribute("href"), "https://github.com/STREAMPROJECTS/showbase/issues");
	// A messenger reads the tags and the picture, never the scripts.
	for (const [path, picture] of [["/", "showbase"], ["/lotomal/", "lotomal"], ["/quiz/", "quiz"], ["/wheel/", "wheel"], ["/poker/", "poker"]]) {
		const source = await (await p.request.get(origin + path + "index.html")).text();
		assert.equal(source.split('property="og:image" content="').length, 2, path);
		assert.match(source, new RegExp(`property="og:image" content="https://[^"]+/share/${picture}\\.png"`));
		assert.equal((await p.request.get(`${origin}/share/${picture}.png`)).headers()["content-type"], "image/png");
	}
	for (const path of ["/robots.txt", "/sitemap.xml", "/favicon.ico"]) assert.equal((await p.request.get(origin + path)).status(), 200, path);
	await page("download", "Скачать Showbase Host", "web-download");
	const link = p.getByRole("link", { name: "Скачать для Windows" });
	if (await link.count()) {
		const head = await ctx.request.head(
			origin + (await link.getAttribute("href")),
		);
		assert.equal(head.status(), 200);
		assert.ok(Number(head.headers()["content-length"]) > 10000);
	}
	await page("confirm", "Вход в Showbase");
	await page("developers", "Разработчикам", "web-developers");
	assert.equal(
		(await ctx.request.get(`${origin}/docs/game-sdk.md`)).status(),
		200,
	);
	await page("login", "Вход в Showbase", "web-login");
	await page("register", "Вход в Showbase");
	await p.getByText(/Вход через Twitch временно недоступен/).waitFor();
	assert.equal(await p.locator('input[type=email],input[type=password]').count(), 0);
	const accountCookie = existingLocalSession(files, origin, "Организатор");
	await ctx.addCookies([accountCookie]);
	await p.reload();
	await page("profile", "Профиль");
	// The profile shows games and achievements; customization opens on its own page, as in Steam.
	assert.equal(await p.locator("#profile-form").count(), 0);
	assert.equal(await p.locator(".stat-tiles").count(), 0);
	await p.getByRole("link", { name: "Редактировать профиль" }).click();
	await p.getByRole("heading", { name: "Редактировать профиль", level: 1 }).waitFor();
	await p.getByLabel("Ник", { exact: true }).fill("Ведущий");
	await p.getByLabel("О себе").fill("Тяну бочонки с 2026 года");
	// Presets preview in the header before saving, then persist with the account.
	await p.locator('.pick:has(input[name="avatar"][value="owl"])').click();
	await p.locator('.pick:has(input[name="background"][value="forest"])').click();
	await p.locator('.pick:has(input[name="accent"][value="sky"])').click();
	assert.equal(await p.locator(".profile-head").getAttribute("data-bg"), "forest");
	assert.equal(await p.locator(".profile-head .avatar .emoji").textContent(), "🦉");
	// Rewards stay locked without achievements; the free double frame previews at once.
	await p.locator("#profile-stats[data-loaded]").waitFor({ state: "attached" });
	assert.equal(await p.locator('.pick:has(input[name="background"][value="neon"]) input').isDisabled(), true);
	assert.equal(await p.locator('.pick:has(input[name="frame"][value="stars"]) input').isDisabled(), true);
	assert.deepEqual(await p.locator('select[name="title"] option').allTextContents(), ["Без титула"]);
	await p.locator('.pick:has(input[name="frame"][value="double"])').click();
	assert.equal(await p.locator(".profile-head .framed").getAttribute("data-frame"), "double");
	await p.getByRole("button", { name: "Сохранить профиль" }).click();
	await p.getByText("Профиль сохранён. Красота!").waitFor();
	await p.locator(".profile-head .bio", { hasText: "Тяну бочонки с 2026 года" }).waitFor();
	assert.equal(await p.locator(".profile-head").getAttribute("data-accent"), "sky");
	await shot(p, "web-profile", { mask: [p.locator(".profile-head p")] });
	// Any picture: the page crops and shrinks it, the platform stores it and serves it under a versioned address.
	const picture = await p.screenshot({ clip: { x: 0, y: 0, width: 320, height: 200 } });
	// The picture is saved at once; what is still being written on the form stays.
	await p.getByLabel("О себе").fill("Ещё пишу");
	await p.locator('.pick:has(input[name="background"][value="violet"])').click();
	await p.locator("#avatar-file").setInputFiles({ name: "me.png", mimeType: "image/png", buffer: picture });
	await p.getByText("Новая аватарка на месте. Хороша!").waitFor();
	assert.equal(await p.getByLabel("О себе").inputValue(), "Ещё пишу");
	assert.equal(await p.locator('.pick:has(input[name="background"][value="violet"]) input').isChecked(), true);
	assert.equal(await p.locator(".profile-head").getAttribute("data-bg"), "violet");
	const uploaded = await p.locator(".profile-head .avatar img").getAttribute("src");
	assert.match(uploaded ?? "", /\/api\/avatar\?u=[0-9a-f-]{36}&v=1$/);
	const served = await p.request.get(uploaded ?? "");
	assert.equal(served.status(), 200);
	assert.match(served.headers()["content-type"], /^image\/(webp|jpeg)$/);
	assert.ok((await served.body()).length <= 65536);
	assert.equal(await p.locator('.pick:has(input[name="avatar"][value="custom"]) input').isChecked(), true);
	// Profiles are public, as in Steam (profile-public.sql): the own profile links its page.
	await page("profile", "Профиль");
	const publicPath = await p.getByRole("link", { name: "Публичная страница" }).getAttribute("href");
	assert.match(publicPath ?? "", /^#user\/[0-9a-f-]{36}$/);
	// UI fixture. Backend ownership and real enrollment limits run against Postgres.
	const registrations = [
		{ device: "a".repeat(64), code: "DAAD0001", active: true },
		{ device: "b".repeat(64), code: null, active: false },
	];
	let revoked = 0;
	await p.route("**/api/devices", (route) => {
		if (route.request().method() === "GET")
			return route.fulfill({ json: { enabled: true, devices: registrations } });
		assert.deepEqual(route.request().postDataJSON(), {
			device: "b".repeat(64),
		});
		registrations.pop();
		revoked++;
		return route.fulfill({ json: { revoked: true } });
	});
	// Devices sit on the profile itself, not on «Редактировать профиль».
	await p.goto(`${origin}/#profile`);
	await p.reload();
	const revoke = p.getByRole("button", {
		name: "Отозвать доступ: Устройство bbbbbbbb",
	});
	await revoke.waitFor();
	p.once("dialog", (d) => d.dismiss());
	await revoke.click();
	assert.equal(revoked, 0);
	p.once("dialog", (d) => d.accept());
	await revoke.click();
	await p.getByText("Доступ устройства отозван.").waitFor();
	assert.equal(revoked, 1);
	assert.equal(await revoke.count(), 0);
	await p
		.getByRole("button", { name: "Отозвать доступ: Комната DAAD0001" })
		.waitFor();
	await p.unroute("**/api/devices");

	// All games are free. They were marked as paid once, and nobody could add one to the library.
	await page("library", "Библиотека");
	await p.getByRole("heading", { name: "В библиотеке пока пусто" }).waitFor();
	await page("game/quiz-board", "Своя игра");
	await p.locator(".purchase").getByRole("link", { name: "Скачать Showbase Host" }).waitFor();
	await p.getByRole("button", { name: "Добавить в библиотеку" }).click();
	await p.getByRole("link", { name: "В библиотеке", exact: true }).click();
	await p.getByRole("heading", { name: "Своя игра" }).waitFor();

	// An explicitly injected SDK fixture exercises acquisition of a game that is not inside the Host.
	const { diagnosticModule } = await import("../dist/apps/platform/catalog.js");
	const sdkCatalog = async route => {
		const response = await route.fetch();
		const {games} = await response.json();
		assert(!games.some(row => row.id === diagnosticModule.id));
		await route.fulfill({json:{games:[...games,diagnosticModule]}});
	};
	await p.route("**/api/catalog", sdkCatalog);
	await p.reload();
	await page("game/showbase.test-game", "Счётчик");
	await p.getByRole("button", { name: "Добавить в библиотеку" }).click();
	await p.getByRole("link", { name: "В библиотеке", exact: true }).click();
	await p.getByRole("heading", { name: "Счётчик" }).waitFor();
	await shot(p, "web-library");
	await p.reload();
	await p.getByRole("heading", { name: "Счётчик" }).waitFor();
	await page("profile", "Профиль");
	// Somebody else leaves for good: asked once more, «Отмена» changes nothing.
	const leaving = await b.newContext();
	await leaving.addCookies([existingLocalSession(files, origin, "Уходящий")]);
	const last = await leaving.newPage();
	await last.goto(origin + "/#profile");
	const answers = [false, true];
	last.on("dialog", (dialog) => (answers.shift() ? dialog.accept() : dialog.dismiss()));
	await last.getByRole("button", { name: "Удалить аккаунт" }).click();
	assert.equal((await (await last.request.get(origin + "/api/session")).json()).user.name, "Уходящий");
	await last.getByRole("button", { name: "Удалить аккаунт" }).click();
	await last.getByRole("heading", { name: "Игровая площадка", level: 1 }).waitFor();
	assert.equal((await (await last.request.get(origin + "/api/session")).json()).user, null);
	await leaving.close();
	await p.getByRole("button", { name: "Выйти из аккаунта" }).click();
	await p
		.getByRole("heading", { name: "Игровая площадка", level: 1 })
		.waitFor();
	await page("login", "Вход в Showbase");
	await p.getByText(/Вход через Twitch временно недоступен/).waitFor();
	assert.equal(await p.locator('input[type=password]').count(), 0);
	// Signed out, the public page still opens: the look, the bio and the uploaded picture, never devices or the friend code.
	await page(publicPath.slice(1), "Профиль игрока");
	await p.locator(".profile-head h2", { hasText: "Ведущий" }).waitFor();
	await p.locator(".profile-head .bio", { hasText: "Тяну бочонки с 2026 года" }).waitFor();
	assert.equal(await p.locator(".profile-head").getAttribute("data-bg"), "forest");
	assert.equal(await p.locator(".profile-head .avatar img").getAttribute("src"), uploaded);
	assert.equal(await p.getByRole("link", { name: "Редактировать профиль" }).count(), 0);
	await p.getByRole("button", { name: "Скопировать ссылку" }).waitFor();
	await p.getByRole("heading", { name: "Игры и достижения" }).waitFor();
	assert.equal(await p.title(), "Ведущий · Showbase");
	assert.equal(await p.locator("#device-list").count(), 0);
	await shot(p, "web-public-profile", { mask: [p.locator(".profile-head .avatar")] });
	await p.goto(`${origin}/#user/00000000-0000-4000-8000-000000000000`);
	await p.getByText("Такого профиля нет. Проверьте ссылку.").waitFor();
	assert.equal(await p.title(), "Профиль не найден · Showbase");
	const guestCtx = await b.newContext({
			viewport: { width: 1440, height: 960 },
		}),
		guest = await guestCtx.newPage();
	await guest.route("**/api/catalog", sdkCatalog);
	await guest.goto(`${origin}/#lobbies`);
	await guest.getByText(host.code, { exact: true }).waitFor();
	await shot(guest, "web-lobbies");
	const unknown = host.code === "00000001" ? "00000002" : "00000001";
	await guest.goto(origin + "/?room=" + unknown);
	await guest
		.getByText("Комната недоступна. Проверьте код у ведущего.")
		.waitFor();
	assert.equal(new URL(guest.url()).origin, origin);
	const directLink = await guestCtx.newPage();
	await directLink.goto(origin + "/?room=" + host.code);
	await directLink.getByLabel("Имя", { exact: true }).waitFor();
	assert.equal(new URL(directLink.url()).port, new URL(host.links.player).port);
	await directLink.close();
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
	await shot(control, "web-control");
	const overlay = await guestCtx.newPage();
	await overlay.goto(host.links.overlay);
	await overlay.locator("body.overlay.online").waitFor();
	assert.equal(
		await overlay.locator("header:visible,button:visible,#personal").count(),
		0,
	);
	await shot(overlay, "web-overlay");
	if (out)
		await control.locator("#game").screenshot({ path: join(out, "round.png") });
	await relay.stop();
	await guest
		.getByText("Связь прервана. Восстанавливаем подключение…")
		.waitFor();
	await shot(guest, "web-reconnect");
	await s.relay();
	await guest.getByText("На связи", { exact: true }).waitFor();
	assert.equal(await guest.locator("#score").textContent(), "1");
	await p.setViewportSize({ width: 390, height: 844 });
	await page("home", "Игровая площадка", "web-mobile");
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
	await page("download", "Скачать Showbase Host");
	await p.route("**/api/catalog", (r) => r.fulfill({ json: { games: null } }));
	await p.reload();
	await p
		.getByRole("heading", { name: "Скачать Showbase Host", level: 1, exact: true })
		.waitFor();
	await page("catalog", "Нет связи с платформой");
	await p.unroute("**/api/session");
	await p.unroute("**/api/catalog");
	await p.getByRole("button", { name: "Повторить" }).click();
	await p.getByRole("heading", { name: "Каталог игр", exact: true }).waitFor();
	// Browser boundary checks with fixture data only, independent of real Twitch accounts.
	await p.route("**/api/streams", (r) =>
		r.fulfill({ json: { status: "ok", streams: [] } }),
	);
	await page("streams", "Сейчас в эфире");
	await p.getByText("Сейчас нет открытых эфиров").waitFor();
	const fixture = {
		id: "42",
		login: "showbase_fixture",
		name: "Тестовый канал",
		avatar: "",
		thumbnail: "",
		title: "Тестовый эфир",
		viewers: 3,
		language: "ru",
		gameId: "lotomal",
	};
	await p.unroute("**/api/streams");
	await p.route("**/api/streams", (r) =>
		r.fulfill({ json: { status: "ok", streams: [fixture] } }),
	);
	await p.reload();
	await p.getByText(fixture.title).waitFor();
	assert.equal(
		await p
			.getByRole("link", { name: /Смотреть на Twitch/ })
			.getAttribute("href"),
		"https://www.twitch.tv/showbase_fixture",
	);
	assert.equal(await p.getByRole("link", { name: /Войти в лобби/ }).count(), 0);
 assert.equal(await p.getByLabel("Найти эфир").count(), 0);
 assert.equal(await p.getByText("Другие эфиры").count(), 0);
 let profileStatus = 200;
 let twitchLive = true;
 await p.route("**/api/streamer?id=42", r => r.fulfill({status:profileStatus, json: profileStatus === 200
  ? {profile:{...fixture,hostOnline:true,twitchLive}} : {error:"unavailable"}}));
 await p.getByRole("link", {name:fixture.name}).click();
 await p.getByRole("heading", {level:1,name:fixture.name}).waitFor();
 assert.equal(new URL(p.url()).hash,"#streamer/42");
 twitchLive = false;
 await p.reload();
 await p.getByText("На Twitch сейчас нет эфира.").waitFor();
 assert.equal(await p.getByText("В эфире",{exact:true}).count(),0);
 profileStatus = 404;
 await p.reload();
 await p.getByText("Канал сейчас не представлен в открытом каталоге.").waitFor();
 assert.equal(await p.getByText(fixture.name).count(),0);
 profileStatus = 503;
 await p.getByRole("button",{name:"Обновить"}).click();
 await p.getByText("Не удалось проверить эфиры этого канала.").waitFor();
 await p.getByRole("link", {name:"Все эфиры"}).click();
	await p.unroute("**/api/streams");
	await p.route("**/api/streams", (r) =>
		r.fulfill({
			json: { status: "ok", streams: [{ ...fixture, roomCode: "AB1234CD" }] },
		}),
	);
	await page("game/lotomal", "Lotomal");
	assert.match(
		await p.getByRole("link", { name: /Войти в лобби/ }).getAttribute("href"),
		/room=AB1234CD/,
	);
	await p.unroute("**/api/streams");
	await p.route("**/api/streams", (r) =>
		r.fulfill({ json: { status: "unavailable", streams: [fixture] } }),
	);
	await page("streams", "Сейчас в эфире");
	await p.getByText("Не удалось проверить эфиры").waitFor();
	assert.equal(
		await p.getByRole("link", { name: /Смотреть на Twitch/ }).count(),
		0,
	);
	await p.route("**/api/twitch/config", (r) =>
		r.fulfill({ json: { enabled: true } }),
	);
	await p.route("**/api/session", (r) =>
		r.fulfill({ json: { user: null, library: [] } }),
	);
	await p.goto(`${origin}/?twitch=cancelled#login`);
	await p.getByText("Вход через Twitch отменён.").waitFor();
	assert.match(
		await p
			.getByRole("link", { name: "Войти через Twitch" })
			.getAttribute("href"),
		/^\/api\/twitch\/start\?/,
	);
	await page("game/lotomal", "Lotomal");
	const signIn = p.locator("#account-link");
	await signIn.getByText("Войти", {exact:true}).waitFor();
	assert.equal(await signIn.locator("use").getAttribute("href"), "/identity/icons.svg#twitch-logo");
	assert.equal(await signIn.getAttribute("href"), "/api/twitch/start?returnTo=%23game%2Flotomal");
	await p.route("**/api/twitch/start?*", route => route.fulfill({contentType:"text/plain", body:"OAuth start"}));
	await signIn.click();
	await p.waitForURL("**/api/twitch/start?*");
	await p.goBack();
	await p.unroute("**/api/twitch/start?*");

	await p.unroute("**/api/session");
	const twitchUser = {
		id: "42",
		name: "Тестовый ведущий",
		twitchLinked: true,
		discoveryEnabled: false,
	};
	await p.route("**/api/session", (r) =>
		r.fulfill({ json: { user: twitchUser, library: [] } }),
	);
	await p.goto(`${origin}/#profile`);
	await p.reload();
	await p.getByText("Twitch подключён").waitFor();
	// The stream is listed automatically while the organizer's lobby is open: no switch to forget.
	assert.equal(await p.getByRole("checkbox", { name: "Показывать мой эфир" }).count(), 0);
	await p.getByText("пока в Showbase открыто ваше лобби").waitFor();
	await p.emulateMedia({ reducedMotion: "reduce" });
	await page("home", "Игровая площадка");
	await p.reload();
	await p
		.getByRole("heading", { name: "Игровая площадка", level: 1 })
		.waitFor();
	await p.keyboard.press("Tab");
	assert.equal(
		await p.locator(".skip").evaluate((e) => e === document.activeElement),
		true,
	);
	await p.keyboard.press("Enter");
	assert.equal(
		await p.locator("main").evaluate((e) => e === document.activeElement),
		true,
	);
	assert.deepEqual(errors, []);
});

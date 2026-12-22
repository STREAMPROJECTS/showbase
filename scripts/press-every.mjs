// Presses every visible control of every screen of the Host client and of the site with a real mouse, each on a freshly
// opened screen, then whatever the press has opened (three levels). Reports controls that did nothing, controls that
// something else covers, and errors of the page. Loopback only: the client talks to a fixture, the site to a local server.
// Pages of a room live with the room, so there every control is pressed in turn on a page that stays open: the
// organizer, an operator and two players of each game over the real Host and relay.
// Usage: pnpm build && node scripts/build-site.mjs && node scripts/press-every.mjs <out dir> [--client] [--site] [--rooms [--game <id>]] [--pages <n>]
import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { constants, setPriority, tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { randomUUID } from "node:crypto";
import { freePort, processFor, stand } from "../tests/stand.mjs";

const out = process.argv[2];
assert.ok(out && !out.startsWith("--"), "Pass a directory for the report");
await mkdir(out, { recursive: true });
const both = !["--client", "--site", "--rooms"].some((flag) => process.argv.includes(flag));
const at = process.argv.indexOf("--pages");
// Two pages and a low priority on somebody's own computer: eight took all of it. The stands ask for more by --pages.
const pages = at > 0 ? Number(process.argv[at + 1]) : 2;
setPriority(constants.priority.PRIORITY_BELOW_NORMAL);

// Runs in the page before its own scripts: counts what a press changes.
function watch() {
	const seen = { changes: 0, posted: 0 };
	window.pressWatch = seen;
	new MutationObserver((list) => {
		seen.changes += list.length;
	}).observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
	for (const event of ["hashchange", "popstate", "change", "input", "toggle", "fullscreenchange"]) addEventListener(event, () => seen.changes++, true);
	addEventListener("scroll", () => seen.changes++, true);
	addEventListener("focusin", (e) => { if (e.target.matches?.("input:not([type=checkbox]),textarea,select,[contenteditable]")) seen.changes++; }, true);
}
// Every control a person could press now, with a name that is the same after the page is opened again.
function controls() {
	const list = [];
	const count = new Map();
	// An open question or a waiting screen lies over the page: only what is on it can be pressed.
	const over = [...document.querySelectorAll("dialog[open],[aria-modal=true],.gate.dialog,.sb-dialog,section.dialog:has(> .dialog_closeButton),.si-wait")].filter((el) => !el.hidden && el.checkVisibility({ visibilityProperty: true, opacityProperty: true }));
	for (const old of document.querySelectorAll("[data-press]")) old.removeAttribute("data-press");
	for (const el of (over.at(-1) ?? document).querySelectorAll("button,a[href],summary,select,input:not([type=hidden]),[role=button],[role=tab],[role=switch],[role=menuitem]")) {
		if (el.disabled || el.closest("[inert],[aria-hidden=true]") || !el.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
		const box = el.getBoundingClientRect();
		// A «skip to content» link waits above the page for the keyboard; a list with one choice has nothing to choose.
		if (box.width < 2 || box.height < 2 || box.bottom + scrollY <= 0) continue;
		if (el.tagName === "SELECT" && [...el.options].filter((o) => !o.disabled).length < 2) continue;
		const data = Object.entries(el.dataset).map(([k, v]) => `${k}=${v}`).join(",");
		const label = (el.getAttribute("aria-label") || el.innerText || el.title || el.name || "").trim().replace(/\s+/g, " ").slice(0, 48);
		const base = [el.tagName.toLowerCase(), el.type && el.tagName === "INPUT" ? el.type : "", el.id, data, el.getAttribute("href") ?? "", label].join("|");
		const n = count.get(base) ?? 0;
		count.set(base, n + 1);
		el.setAttribute("data-press", `${base}|${n}`);
		list.push({ key: `${base}|${n}`, tag: el.tagName, type: el.type ?? "", href: el.getAttribute("href") ?? "", menu: !!el.closest("nav,body > header,#app > header,[role=navigation]"), current: el.matches("[aria-current],[aria-selected=true],[aria-pressed=true],.active,.activeTab,.selected") || !!el.closest("[aria-current=page]"), label });
	}
	return list;
}

/** Which screen the page is on: a press that leads to another one is not followed, as every screen is in the list. */
const place = (page) => page.evaluate(() => `${location.pathname}${location.hash}|${[...document.querySelectorAll("[aria-current],[aria-selected=true]")].map((el) => el.textContent.trim()).join(",")}`).catch(() => "");
/** A press may open another page: the list of controls is taken once that page is there. */
async function look(page) {
	for (let n = 0; ; n++) {
		try {
			await page.waitForLoadState("load");
			return await page.evaluate(controls);
		} catch (e) {
			if (n > 4 || page.isClosed()) throw e;
			await page.waitForTimeout(200);
		}
	}
}
const report = { pressed: 0, nothing: [], covered: [], errors: [], lost: [] };
async function walk(browser, screens, openScreen, prepare) {
	const queue = screens.map((screen) => ({ screen, path: [] }));
	const known = new Map();
	let busy = 0;
	const ticking = setInterval(() => {
		console.error(`${queue.length} left, ${report.pressed} pressed`);
		writeFile(join(out, "press-every.json"), `${JSON.stringify(report, null, 1)}\n`).catch(() => {});
	}, 20000);
	async function worker() {
		const context = await browser.newContext({ viewport: { width: 1280, height: 860 }, reducedMotion: "reduce" });
		await context.addInitScript(watch);
		await prepare?.(context);
		for (;;) {
			const task = queue.shift();
			if (!task) {
				if (!busy) break;
				await new Promise((r) => setTimeout(r, 50));
				continue;
			}
			busy++;
			const page = await context.newPage();
			page.setDefaultTimeout(5000);
			const where = `${task.screen.name} › ${task.path.map((c) => c.label || c.key).join(" › ") || "open"}`;
			const effects = { requests: 0, windows: 0 };
			page.on("pageerror", (e) => report.errors.push(`${where}: ${e.message}`));
			page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource|net::ERR/.test(m.text())) report.errors.push(`${where}: ${m.text().slice(0, 200)}`); });
			page.on("dialog", (d) => { effects.windows++; d.dismiss().catch(() => {}); });
			page.on("download", () => effects.windows++);
			page.on("popup", (p) => { effects.windows++; p.close().catch(() => {}); });
			page.on("filechooser", () => effects.windows++);
			try {
				await openScreen(page, task.screen);
				let list = await look(page);
				const start = await place(page);
				const before = new Set(list.map((c) => c.key));
				for (const [i, control] of task.path.entries()) {
					const last = i === task.path.length - 1;
					const target = page.locator(`[data-press=${JSON.stringify(control.key)}]`).first();
					if (!(await target.count())) {
						report.lost.push(where);
						break;
					}
					if (last) {
						await target.hover().catch(() => {});
						await page.waitForTimeout(120);
						page.on("request", () => effects.requests++);
						page.on("framenavigated", () => effects.requests++);
						await page.evaluate(() => { window.pressWatch.changes = 0; window.pressWatch.posted = 0; }).catch(() => {});
						before.clear();
						for (const c of await look(page)) before.add(c.key);
						await page.evaluate(() => new Promise((r) => setTimeout(() => { window.pressWatch.changes = 0; r(); }, 0)));
					}
					try {
						if (control.tag === "SELECT") {
							const values = await target.evaluate((el) => [...el.options].filter((o) => !o.disabled && !o.selected).map((o) => o.value));
							if (values.length) await target.selectOption(values[0]);
						} else if (control.tag === "INPUT" && !["checkbox", "radio", "button", "submit", "file", "range", "color"].includes(control.type)) await target.fill("7");
						else await target.click({ timeout: 2500, noWaitAfter: true });
					} catch (e) {
						if (last) report.covered.push(`${where}: ${String(e.message).split("\n").filter((l) => /intercepts|outside|not stable|not visible/.test(l))[0]?.trim() ?? String(e.message).split("\n")[0]}`);
						break;
					}
					if (!last) {
						await page.waitForTimeout(450);
						await look(page);
						continue;
					}
					report.pressed++;
					let moved = false;
					for (let n = 0; n < 9 && !moved; n++) {
						await page.waitForTimeout(100);
						const w = await page.evaluate(() => window.pressWatch).catch(() => ({ changes: 1 }));
						moved = effects.requests + effects.windows + (w?.changes ?? 1) > 0;
					}
					if (!moved && !control.current) report.nothing.push(where);
				}
				if (task.path.length < 3) {
					if (task.path.length) await page.waitForTimeout(250);
					list = await look(page).catch(() => []);
					if (task.path.length && (await place(page)) !== start) list = [];
					for (const c of list) {
						if (task.path.length && before.has(c.key)) continue;
						// The same control on many screens is pressed once per screen group; what the same press opens
						// from different screens is walked once.
						const id = `${c.menu ? task.screen.group.split(" ")[0] : task.path.length ? `${task.screen.group.split(" ")[0]}|${task.path.at(-1).key}` : task.screen.group}|${c.key}`;
						if (known.has(id)) continue;
						known.set(id, true);
						queue.push({ screen: task.screen, path: [...task.path, c] });
					}
				}
			} catch (e) {
				report.errors.push(`${where}: ${String(e.message).split("\n")[0]}`);
			} finally {
				await page.close().catch(() => {});
				busy--;
			}
		}
		await context.close();
	}
	await Promise.all(Array.from({ length: pages }, worker));
	clearInterval(ticking);
}

/** Presses what is on an open page until nothing new appears; whatever leaves the room is left for the end. */
async function live(page, name, seconds) {
	const done = new Set(), once = new Set(), end = Date.now() + seconds * 1000, home = page.url();
	const effects = { count: 0 };
	page.setDefaultTimeout(5000);
	let doing = "open";
	page.on("pageerror", (e) => report.errors.push(`${name} › ${doing}: ${e.message}`));
	page.on("dialog", (d) => { effects.count++; d.accept(d.defaultValue()).catch(() => {}); });
	page.on("popup", (p) => { effects.count++; p.close().catch(() => {}); });
	for (const event of ["request", "download", "filechooser", "framenavigated", "websocket"]) page.on(event, () => effects.count++);
	const leaves = (c) => /^закрыть$|выйти|закрыть лобби|удалить|исключ|заблок|забан|покинуть|на сайт|главн/i.test(c.label);
	const id = (c) => c.key.replace(/\|\d+$/, "");
	let fresh = 0;
	let failure = "";
	while (Date.now() < end) {
		// The original table of «Своя игра» shows its own failures on a screen of their own.
		// «Ведущий закончил игру» is not one: the same words of the page stand over it.
		const shown = await page.evaluate(() => (document.querySelector(".si-wait:not([hidden])") ? "" : (document.querySelector(".errorBody")?.innerText ?? ""))).catch(() => "");
		if (shown && shown !== failure) report.errors.push(`${name} › after «${doing}» the table says: ${shown.slice(0, 300)}`);
		failure = shown;
		if (new URL(page.url()).pathname !== new URL(home).pathname) await page.goto(home).catch(() => {});
		const list = (await page.evaluate(controls).catch(() => [])).filter((c) => !done.has(id(c)));
		const control = list.find((c) => !leaves(c)) ?? list[0];
		if (!control) {
			// An operator and the players wait for the organizer to begin; a closed panel may hide the rest.
			if (++fresh % 8 === 0) await page.goto(home).catch(() => {});
			await page.waitForTimeout(1000);
			continue;
		}
		done.add(id(control));
		doing = control.label || control.key;
		const target = page.locator(`[data-press=${JSON.stringify(control.key)}]`).first();
		await target.hover({ timeout: 1500 }).catch(() => {});
		await page.evaluate(() => { window.pressWatch.changes = 0; }).catch(() => {});
		effects.count = 0;
		try {
			if (control.tag === "SELECT") {
				const values = await target.evaluate((el) => [...el.options].filter((o) => !o.disabled && !o.selected).map((o) => o.value));
				if (values.length) await target.selectOption(values[0], { timeout: 1500 });
				else continue;
			} else if (control.tag === "INPUT" && !["checkbox", "radio", "button", "submit", "file", "range", "color"].includes(control.type)) await target.fill("7", { timeout: 1500 });
			else await target.click({ timeout: 2000, noWaitAfter: true });
		} catch (e) {
			// A live page may take the control away by itself; only one that is covered counts.
			const line = String(e.message).split("\n").find((l) => /intercepts/.test(l));
			if (!line) continue;
			// A window may have opened between the look and the press: the control gets one more turn later.
			if (once.has(id(control))) report.covered.push(`${name} › ${doing}: ${line.trim()}`);
			else {
				once.add(id(control));
				done.delete(id(control));
				await page.waitForTimeout(400);
			}
			continue;
		}
		report.pressed++;
		let moved = false;
		for (let n = 0; n < 9 && !moved; n++) {
			await page.waitForTimeout(80);
			moved = effects.count + (await page.evaluate(() => window.pressWatch?.changes ?? 1).catch(() => 1)) > 0;
		}
		// A number of Lotomal that has not come out yet stays as it is on the card, as in the original.
		if (!moved && !control.current && !/^Число \d+$/.test(doing)) report.nothing.push(`${name} › ${doing}`);
	}
	report.rooms = [...(report.rooms ?? []), `${name}: ${done.size} controls`];
	// A page that never opened has nothing dead on it either: that is not a pass.
	if (!done.size) report.lost.push(`${name}: not one control appeared in ${seconds} s`);
}
async function rooms(browser, game) {
	const lab = await stand({ SHOWBASE_GAME_ID: game, SHOWBASE_ALLOW_GUEST_CODES: "yes", SHOWBASE_TRANSPORT: "prefer-direct", SHOWBASE_ACCEPT_IP_EXPOSURE: "yes" });
	stops.push(() => lab.close());
	const device = await lab.setup("press");
	await lab.relay();
	const host = await lab.host(device);
	await host.ready("room_online");
	async function open(url, name, viewport) {
		const context = await browser.newContext({ viewport });
		await context.addInitScript(watch);
		const ticket = randomUUID();
		await context.route((u) => u.hostname !== "127.0.0.1", (r) => r.abort());
		await context.route("**/api/play-ticket", (r) => r.fulfill({ json: { name, ticket } }));
		const page = await context.newPage();
		await page.goto(url, { waitUntil: "domcontentloaded" });
		await page.waitForTimeout(2500);
		return page;
	}
	const desktop = { width: 1280, height: 820 }, phone = { width: 390, height: 844 };
	const operator = host.links.local_admin ?? host.links.admin;
	await Promise.all([
		open(host.links.local_owner, "Ведущий", desktop).then((p) => live(p, `${game} organizer`, 100)),
		open(host.links.player, "Арина", phone).then((p) => live(p, `${game} player`, 60)),
		open(host.links.player, "Борис", desktop).then((p) => live(p, `${game} player on a computer`, 60)),
		...(operator ? [open(operator, "Помощник", desktop).then((p) => live(p, `${game} operator`, 80))] : []),
	]);
}

const stops = [];
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
	if (both || process.argv.includes("--client")) {
		const port = await freePort();
		const preview = processFor("scripts/client-preview.mjs", process.env, [String(port)]);
		stops.push(() => preview.stop());
		const origin = `http://127.0.0.1:${port}`;
		for (let i = 0; i < 50 && !(await fetch(origin).then((r) => r.ok, () => false)); i++) await new Promise((r) => setTimeout(r, 200));
		const routes = ["store/", "store/game:lotomal", "store/game:quiz-board", "store/game:wheel-show", "store/game:poker-table", "library/lotomal", "library/quiz-board", "library/wheel-show", "library/poker-table", "lobby/mine", "lobby/find", "community/friends", "community/squad", "community/streams", "profile/", "profile/edit", "profile/edit:avatar", "profile/edit:background", "profile/edit:frame", "profile/public", "profile/user:f1", "settings/", "downloads/"];
		const screens = ["idle", "running", "rehearsal", "fresh", "guest"].flatMap((scene) => routes.map((route) => ({ name: `client ${scene} ${route}`, group: `${scene} ${route.split("/")[0]}`, scene, route })));
		await walk(browser, screens, async (page, { scene, route }) => {
			await page.goto(`${origin}/?scene=${scene}`);
			await page.locator("#view").waitFor();
			await page.waitForTimeout(250);
			await page.evaluate(async (route) => {
				// The bridge of the program: a message to it is an effect too.
				const { webview } = window.chrome;
				const post = webview.postMessage.bind(webview);
				webview.postMessage = (m) => { window.pressWatch.changes++; return post(m); };
				const [tab, sub] = route.split("/");
				const b = document.createElement("button");
				Object.assign(b.dataset, tab === "library" ? { act: "select", id: sub } : { act: "go", tab, ...(sub ? { sub } : {}) });
				b.hidden = true;
				document.body.append(b);
				b.click();
				b.remove();
				await new Promise((r) => setTimeout(r, 300));
			}, route);
		});
	}
	if (both || process.argv.includes("--site")) {
		const data = await mkdtemp(join(tmpdir(), "showbase-press-"));
		stops.push(() => rm(data, { recursive: true, force: true }));
		const port = await freePort();
		const server = processFor("scripts/alpha-server.mjs", { ...process.env, SHOWBASE_PLATFORM_PORT: String(port), SHOWBASE_PLATFORM_DATA: data, SHOWBASE_ALPHA_LOBBY_FILE: join(data, "rooms.json") });
		stops.unshift(() => server.stop());
		await server.ready("alpha_ready");
		const origin = `http://127.0.0.1:${port}`;
		const routes = ["", "catalog", "game/lotomal", "game/quiz-board", "game/wheel-show", "game/poker-table", "streams", "lobbies", "library", "login", "profile", "profile/edit", "download", "developers", "settings", "missing"];
		const screens = ["guest", "user"].flatMap((who) => routes.map((route) => ({ name: `site ${who} ${route || "home"}`, group: `${who} ${route.split("/")[0]}`, who, route })));
		await walk(browser, screens, async (page, { who, route }) => {
			// Nothing leaves this computer; pages of other sites answer with an empty page.
			await page.route((u) => u.hostname !== "127.0.0.1", (r) => r.fulfill({ contentType: "text/html", body: "" }));
			if (who === "user") await page.route("**/api/session", (r) => r.fulfill({ json: { user: { id: "42", name: "Тестовый ведущий", twitchLinked: true, discoveryEnabled: false }, library: ["lotomal"] } }));
			await page.goto(`${origin}/${route ? `#${route}` : ""}`);
			await page.locator('main[aria-busy="false"]').waitFor({ timeout: 15000 });
			await page.waitForTimeout(200);
		});
	}
	if (both || process.argv.includes("--rooms")) {
		const games = ["lotomal", "quiz-board", "wheel-show", "poker-table"].filter((game) => !process.argv.includes("--game") || process.argv.includes(game));
		// Every room is four pages of its own.
		if (pages >= 4) await Promise.all(games.map((game) => rooms(browser, game)));
		else for (const game of games) await rooms(browser, game);
	}
} finally {
	await browser.close();
	for (const stop of stops) await stop();
}
for (const key of ["nothing", "covered", "errors", "lost"]) report[key] = [...new Set(report[key])].sort();
await writeFile(join(out, "press-every.json"), `${JSON.stringify(report, null, 1)}\n`);
console.log(`${report.pressed} presses; did nothing ${report.nothing.length}, covered ${report.covered.length}, page errors ${report.errors.length}, not found again ${report.lost.length}`);
for (const line of report.rooms ?? []) console.log(line);
for (const key of ["nothing", "covered", "errors"]) for (const line of report[key]) console.log(`${key}: ${line}`);
const shut = report.lost.filter((line) => line.includes("not one control"));
for (const line of shut) console.log(`never opened: ${line}`);
process.exitCode = report.nothing.length || report.covered.length || report.errors.length || shut.length ? 1 : 0;

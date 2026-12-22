// One player of a live evening: comes by the organizer's link through the public site and the public server, from
// another network, plays three games by itself and leaves when the organizer lets everybody go.
// Usage: SHOWBASE_ENGINE=firefox node tests/live/guest.mjs — the links come with the event that started the job.
// Only the account is a stand-in: the page asks the site for a ticket and gets a name of its own instead.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { browsers } from "../engines/drivers.mjs";
import { sleep } from "../stand.mjs";
import { order, quiet, site, words } from "./evening.mjs";

const engine = process.env.SHOWBASE_ENGINE ?? "chrome";
const name = process.env.SHOWBASE_GUEST ?? `Гость ${engine}`;
const event = process.env.GITHUB_EVENT_PATH ? JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8")) : undefined;
const rooms = JSON.parse(event?.inputs?.rooms ?? process.env.SHOWBASE_ROOMS ?? "null");
assert.ok(rooms, "No lobbies to go to");
if (!process.env.SHOWBASE_LIVE_LOCAL) for (const link of Object.values(rooms)) assert.equal(new URL(link).origin, site, "A guest goes to the public site only");

// An evening before a release: the pages come from this checkout (dist/site) under the address of the site, everything
// else (the site's own answers, the server, the organizer's program) is the real thing.
const pages = event?.inputs?.pages === "checkout" || process.env.SHOWBASE_PAGES === "checkout" ? "dist/site" : "";
function ownPage(route) {
	const { pathname } = new URL(route.request().url());
	const file = join(pages, pathname.endsWith("/") ? `${pathname}index.html` : pathname);
	return pathname.startsWith("/api/") || pathname.includes("..") || !existsSync(file) ? route.fallback() : route.fulfill({ path: file });
}

const began = Date.now();
const say = (text) => console.log(`${String(Math.round((Date.now() - began) / 1000)).padStart(4)} s  ${quiet(text)}`);
const failures = [];
const use = await browsers(engine, []);
say(`${engine}: ${use.player.version}; pages: ${pages ? "of this checkout" : "of the site"}`);

const over = /Ведущий убрал вас из лобби|Ссылка устарела|Не удалось подключиться к лобби/;
const letters = [..."ОАЕИНТСРВЛКМДПУЯЫЬГЗБЧЙХЖШЮЦЩЭФЪ"];
/** One look at the table and one press, as a person makes it. Says what was done. */
const moves = {
	async "wheel-show"(page, memory) {
		const seen = await page.evaluate(() => ({
			phase: document.body.dataset.phase, mine: document.body.classList.contains("mine"),
			text: document.body.innerText, open: [...document.querySelectorAll(".board .tile")].map((tile) => tile.textContent.trim()),
			keys: [...document.querySelectorAll("button:not(:disabled)")].filter((b) => b.getClientRects().length).map((b) => b.innerText.trim()),
		}));
		if (!seen.mine) {
			if (seen.keys.includes("Хочу за барабан") && !memory.asked) {
				memory.asked = true;
				return press(page, "Хочу за барабан");
			}
			return undefined;
		}
		const task = words.find(({ hint }) => seen.text.includes(hint))?.word.toUpperCase();
		const missing = [...(task ?? "")].filter((letter) => !seen.open.includes(letter));
		const free = letters.filter((letter) => seen.keys.includes(letter));
		switch (seen.phase) {
			case "turn":
				if (seen.keys.includes("Крутить барабан")) return press(page, "Крутить барабан");
				if (!task) return undefined;
				await page.locator(".naming input").fill(task);
				return press(page, "Ответить");
			case "letter": {
				memory.turns = (memory.turns ?? 0) + 1;
				// Now and then a letter that is not there: the turn has to go round the table.
				const letter = memory.turns % 3 && missing.find((one) => free.includes(one)) || free.find((one) => !task?.includes(one)) || free[0];
				return letter && press(page, letter);
			}
			case "open":
				await page.locator("button.tile").first().click({ timeout: 2000 });
				return "opens a place";
			case "box":
				await page.locator(".chest").first().click({ timeout: 2000 });
				return "opens a box";
			case "letters":
				for (const letter of [...new Set(task ?? "ОАЕ")].slice(0, 3)) if (free.includes(letter)) await press(page, letter);
				return press(page, "Открыть буквы");
			case "think":
				if (!task) return undefined;
				await page.locator(".naming input").fill(task);
				return press(page, "Ответить");
		}
		return undefined;
	},
	async lotomal(page) {
		// The number that has just come out and is on the card: the player covers it.
		const number = await page.evaluate(() => {
			const drawn = new Set([...document.querySelectorAll("#gameDrawnList *")].filter((e) => !e.children.length).map((e) => e.textContent.trim()));
			return [...document.querySelectorAll(".cell[data-number]:not(.marked)")].find((cell) => cell.getClientRects().length && drawn.has(cell.dataset.number))?.dataset.number;
		});
		if (!number) return undefined;
		await page.locator(`.cell[data-number="${number}"]`).click({ timeout: 2000 });
		return "covers a number";
	},
	async "quiz-board"(page) {
		for (const what of ["button.can-press:not(:disabled)", ".roundTable.selectable .questHeader.active > *"]) {
			const one = page.locator(what).filter({ visible: true }).first();
			if (await one.isVisible()) {
				await one.click({ timeout: 1500 });
				return what.startsWith("button") ? "presses the button" : "chooses a question";
			}
		}
		const ready = page.getByRole("button", { name: "Готов к игре" }).filter({ visible: true }).first();
		if (await ready.isVisible() && (await ready.isEnabled())) {
			await ready.click({ timeout: 1500 });
			return "is ready";
		}
		return undefined;
	},
};
async function press(page, text) {
	await page.getByRole("button", { name: text, exact: true }).first().click({ timeout: 2000 });
	return `«${text}»`;
}
const inside = {
	"wheel-show": (page) => page.locator("#game .board, #game").first().isVisible(),
	lotomal: (page) => page.evaluate(() => /Ждём начала игры|Мой билет|Раунд уже идёт/.test(document.body.innerText)),
	"quiz-board": (page) => page.evaluate(() => /Ведущий ещё выбирает пак/.test(document.body.innerText) || Boolean(document.querySelector("button.can-press, .roundTable, .playersPanel, #table"))),
};

try {
	for (const game of order) {
		if (!rooms[game]) continue;
		const { page } = await use.player.open();
		const errors = [];
		page.on("pageerror", (error) => errors.push(quiet(error.message)));
		if (pages) await page.route(`${site}/**`, ownPage);
		const ticket = randomUUID();
		await page.route("**/api/play-ticket", (route) => route.fulfill({ json: { name, ticket } }));
		const from = Date.now();
		await page.goto(rooms[game], { waitUntil: "domcontentloaded" });
		let entered = 0, reloaded = 0, back = 0, made = 0, lost = 0, away = 0;
		const memory = {}, counts = {};
		let said = "";
		for (const end = Date.now() + 25 * 60000; ; await sleep(350 + Math.random() * 300)) {
			const text = await page.evaluate(() => document.body.innerText).catch(() => "");
			said = text || said;
			if (over.test(text)) break;
			// Site 0.9.2 took the reason off the table after a few seconds: the game is over and the line is closed.
			if (game === "quiz-board" && /Игра окончена/.test(text) && /Соединение с сервером разорвано/.test(text)) break;
			if (Date.now() > end) {
				failures.push(`${game}: the lobby never ended`);
				break;
			}
			// The quiz keeps every break in its chat: there only the table and the waiting page tell of this moment.
			const line = game === "quiz-board"
				? await page.evaluate(() => [...document.querySelectorAll("#table .pauseLogo, .si-wait:not([hidden])")].map((e) => e.innerText).join(" ")).catch(() => "")
				: text;
			if (/Ведущий сейчас не в сети|Связь с ведущим прервалась|Подключаемся снова|Соединение (потеряно|с сервером разорвано)/.test(line)) {
				if (!lost) away++;
				lost ||= Date.now();
				if (Date.now() - lost > 90000) {
					failures.push(`${game}: ninety seconds without the organizer`);
					break;
				}
			} else lost = 0;
			if (!entered && (await inside[game](page).catch(() => false))) {
				entered = Date.now();
				say(`${game}: in the lobby ${((entered - from) / 1000).toFixed(1)} s after the link was opened`);
			}
			if (reloaded && !back && (await inside[game](page).catch(() => false))) {
				back = Date.now();
				say(`${game}: back ${((back - reloaded) / 1000).toFixed(1)} s after the page was reloaded`);
			}
			try {
				const done = await moves[game](page, memory);
				if (done) {
					made++;
					counts[done] = (counts[done] ?? 0) + 1;
				}
			} catch {
				// The table changed under the finger: the next look sees the new one.
			}
			// Everybody reloads the page once in the middle of the game.
			if (!reloaded && made >= 3) {
				reloaded = Date.now();
				await page.reload({ waitUntil: "domcontentloaded" }).catch(() => {});
			}
		}
		say(`${game}: ${made} moves ${JSON.stringify(counts)}, breaks seen ${away}`);
		if (!entered) failures.push(`${game}: did not get into the lobby; the page says: ${quiet(said).slice(0, 300)}`);
		if (reloaded && !back) failures.push(`${game}: did not come back after a reload`);
		if (errors.length) failures.push(`${game}: errors of the page: ${[...new Set(errors)].slice(0, 5).join("; ")}`);
		await page.close().catch(() => {});
	}
} finally {
	await use.close();
}
for (const failure of failures) console.log(`FAIL ${failure}`);
assert.equal(failures.length, 0, `${failures.length} failures`);
say("PASS the whole evening");

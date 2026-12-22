// The same evening in every browser a player may come with: joins by the link, plays over the direct channel,
// reloads the page and keeps the seat. SHOWBASE_ENGINE: chrome, msedge, firefox, webkit, safari, ios, android.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { zip } from "../dist/tests/fixtures/quiz-zip.js";
import { png } from "../dist/tests/fixtures/quiz-packs.js";
import { findHelper } from "../dist/games/quiz/helper.js";
import { browsers } from "./engines/drivers.mjs";
import { sleep, stand, tone } from "./stand.mjs";

const engine = process.env.SHOWBASE_ENGINE ?? "chrome";
const wide = { width: 1280, height: 800 };
const button = (text) => ({ css: "button", text, enabled: true });
const rooms = {};
let use;

async function room(id) {
	const lab = await stand({ SHOWBASE_GAME_ID: id, SHOWBASE_TRANSPORT: "prefer-direct", SHOWBASE_ACCEPT_IP_EXPOSURE: "yes" });
	const device = await lab.setup("engine");
	await lab.relay();
	const host = await lab.host(device);
	await host.ready("room_online");
	return { lab, host };
}
async function pages(t, id, organizer = use.owner) {
	rooms[id] ??= await room(id);
	const { host } = rooms[id];
	const began = performance.now();
	const steps = [];
	// What was looked for and when, never a link: links carry secrets.
	const told = (who, page) =>
		Object.fromEntries(Object.entries(page).map(([name, act]) => [name, typeof act !== "function" ? act : async (what, ...rest) => {
			const step = `${who} ${name} ${what?.css ? (what.text ?? what.part ?? what.css) : ""}`;
			const from = performance.now();
			const end = (how) => steps.push(`${((from - began) / 1000).toFixed(1)}–${((performance.now() - began) / 1000).toFixed(1)} ${step}${how}`);
			try {
				const result = await act(what, ...rest);
				end("");
				return result;
			} catch (error) {
				end(" ✖");
				throw error;
			}
		}]));
	const [owner, player] = [told("owner", await organizer.open(wide)), told("player", await use.player.open())];
	t.diagnostic(`${engine}: ${use.player.version}`);
	t.after(async () => {
		if (t.passed) return;
		t.diagnostic(`steps: ${steps.slice(-40).join(" | ")}`);
		// The log is public: what the pages say, without room codes and addresses.
		const said = () => document.body.innerText.replace(/\s+/g, " ").replace(/[0-9A-F]{4} ?[0-9A-F]{4}/g, "<code>").slice(0, 700);
		// A page that is on the screen while its browser still says "loading": how far it is and which of its files came.
		const loaded = () => {
			const [page] = performance.getEntriesByType("navigation");
			const files = performance.getEntriesByType("resource").map((e) => `${new URL(e.name).pathname.split("/").pop()} ${Math.round(e.responseEnd)}`);
			return `${document.readyState}, load ${Math.round(page?.loadEventEnd ?? -1)}, now ${Math.round(performance.now())}, ${document.visibilityState}; ${files.slice(0, 25).join(", ")}`;
		};
		for (const [who, page] of [["player", player], ["owner", owner]])
			for (const [what, ask] of [["", said], [" page", loaded]]) t.diagnostic(`${who}${what}: ${await page.read(ask).catch((error) => error.message)}`);
	});
	return { host, owner, player };
}
/** Pages enter through the server; moments later the round goes between the browser and the organizer's computer. */
async function direct(host, least = 1) {
	if (process.env.SHOWBASE_WAY === "server") return assert.equal((await host.stats()).rtc.ready, 0, "The game goes through the server");
	for (const until = Date.now() + 15000; (await host.stats()).rtc.ready < least; await new Promise((done) => setTimeout(done, 200)))
		assert.ok(Date.now() < until, `The game goes over direct channels; the Host says: ${host.events.filter((e) => e.event === "no_direct_way").map((e) => e.reason).join(", ") || "nothing"}`);
}

const pack = zip([
	{
		name: "content.xml",
		data: `<?xml version="1.0" encoding="utf-8"?><package name="Проверка браузера" version="5" xmlns="https://github.com/VladimirKhil/SI/blob/master/assets/siq_5.xsd"><info><authors><author>Showbase</author></authors></info><rounds><round name="Первый"><themes><theme name="Столицы"><questions><question price="100"><params><param name="question" type="content"><item>Столица Франции?</item><item type="image" isRef="True" placement="screen">флаг.png</item></param></params><right><answer>Париж</answer></right></question><question price="200"><params><param name="question" type="content"><item type="audio" isRef="True" placement="background">гимн.wav</item></param></params><right><answer>Италия</answer></right></question></questions></theme></themes></round></rounds></package>`,
	},
	{ name: "Images/флаг.png", data: png },
	{ name: "Audio/гимн.wav", data: tone(1.3) },
]);
// Rooms do not depend on each other; only Safari's driver holds a single session, and the Workers runtime is heavy.
const atOnce = engine === "safari" || engine === "ios" || process.env.SHOWBASE_TEST_WRANGLER ? 1 : 3;
describe(`one evening in ${engine}`, { concurrency: atOnce }, () => {
	before(async () => {
		// One after another takes longer than the five minutes an organizer's link lives: those rooms open in their turn.
		// Every room is waited for, also after a failure of one: a program left behind keeps this process alive for hours.
		const ready = atOnce > 1 ? await Promise.allSettled(["showbase.test-game", "lotomal", "quiz-board", "wheel-show", "poker-table"].map(async (id) => (rooms[id] = await room(id)))) : [];
		try {
			for (const one of ready) if (one.status === "rejected") throw one.reason;
			use = await browsers(engine, Object.values(rooms).map(({ host }) => Number(new URL(host.links.player).port)));
		} catch (error) {
			console.error(error);
			throw error;
		}
	}, { timeout: 600000 });
	after(async () => {
		await use?.close();
		await Promise.all(Object.values(rooms).map(({ lab }) => lab.close()));
	});

	test("Счётчик: вход, очко, обновление страницы", { timeout: 180000 }, async (t) => {
		const { host, owner, player } = await pages(t, "showbase.test-game");
		async function enter(page, link, name) {
			await page.goto(link);
			await page.type({ css: "#nick" }, name);
			await page.click(button("Войти"));
		}
		await enter(owner, host.links.local_owner, "Ведущий");
		await owner.click(button("Начать раунд"));
		await enter(player, host.links.player, "Игрок");
		await player.click(button("Добавить очко"));
		await player.see({ css: "#score", text: "1" });
		await owner.see({ css: "#score", text: "1" });
		await player.reload();
		await player.see({ css: "#score", text: "1" });
		await player.click(button("Добавить очко"));
		await owner.see({ css: "#score", text: "2" });
		await direct(host);
	});

	test("Lotomal: карточка, отметки, обновление страницы", { timeout: 240000 }, async (t) => {
		const { host, owner, player } = await pages(t, "lotomal");
		await owner.goto(host.links.local_owner);
		await owner.see(button("Начать игру"));
		await player.goto(host.links.player);
		await player.see({ css: "body", part: "Ждём начала игры" });
		const operator = await use.owner.open(wide);
		await operator.goto(host.links.admin);
		await operator.see({ css: "body", part: "Панель ведущего" });
		await owner.click(button("Начать игру"));
		await player.see({ css: "body", part: "Мой билет" });
		const numbers = await player.read(() => [...document.querySelectorAll(".cell[data-number]")].map((cell) => Number(cell.dataset.number)));
		assert.equal(numbers.length, 15);
		for (const [done, number] of numbers.slice(0, 3).entries()) {
			await operator.click(button(String(number)));
			await player.see({ css: "#gameDrawnList *", text: String(number) });
			await player.click({ css: `.cell[data-number="${number}"]` });
			await player.see({ css: "body", part: `${done + 1} / 90` });
		}
		// The card shows a mark before the organizer has it. What the organizer has must outlive a reload.
		await owner.see({ css: "body", part: "3/15" });
		await player.reload();
		await player.see({ css: `.cell[data-number="${numbers[2]}"].marked, .cell[data-number="${numbers[2]}"][aria-pressed="true"]` });
		await direct(host, 2);
	});

	test("Поле чудес: барабан, буквы, слово, обновление страницы", { timeout: 300000 }, async (t) => {
		const { host, owner, player } = await pages(t, "wheel-show");
		const phase = (page) => page.read(() => document.body.dataset.phase);
		const until = async (page, ...phases) => {
			for (const end = Date.now() + 60000; !phases.includes(await phase(page)); await new Promise((done) => setTimeout(done, 200)))
				assert.ok(Date.now() < end, `the table reaches ${phases}`);
		};
		async function round(word, hint) {
			const place = owner.page.locator(".pick select").first();
			await place.locator("option[value^='id:']").waitFor({ state: "attached" });
			await place.selectOption(await place.locator("option[value^='id:']").getAttribute("value"));
			await owner.type({ css: ".field input" }, word);
			await owner.type({ css: ".field textarea" }, hint);
			await owner.click(button("Начать раунд"));
		}
		await owner.goto(host.links.local_owner);
		await owner.see(button("Начать раунд"));
		await player.goto(host.links.player);
		await player.click(button("Хочу за барабан"));
		await round("Самовар", "В нём кипятят воду для чая");
		// The wheel goes round on the phone; where it stops is chance, so this round ends by the organizer's word.
		await player.click(button("Крутить барабан"));
		await owner.see({ css: ".log li", part: "сектор" });
		await until(player, "turn", "letter", "open");
		await owner.click(button("Открыть слово и закончить"));
		await owner.click(button("Открыть слово"));
		await until(player, "done");
		assert.equal((await player.read(() => [...document.querySelectorAll(".board .tile")].map((tile) => tile.textContent))).join(""), "САМОВАР");
		await owner.click(button("Следующий раунд"));
		await owner.click(button("Суперигра"));
		await round("Молоко", "Его пьют с печеньем");
		await until(player, "letters");
		for (const letter of ["О", "К", "Ы"]) await player.click(button(letter));
		await player.click(button("Открыть буквы"));
		await until(player, "think");
		await player.reload();
		await player.see({ css: ".naming input" });
		assert.equal((await player.read(() => [...document.querySelectorAll(".board .tile")].map((tile) => tile.textContent || "_"))).join(""), "_О_ОКО");
		await player.type({ css: ".naming input" }, "молоко");
		await player.click(button("Ответить"));
		await player.see({ css: "#line", part: "побеждает в суперигре" });
		await owner.see({ css: "#line", part: "побеждает в суперигре" });
		await direct(host);
	});

	test("Покер: карты, ходы, камеры, обновление страницы", { timeout: 240000 }, async (t) => {
		const { host, owner, player } = await pages(t, "poker-table", use.filmer);
		const films = process.env.SHOWBASE_WAY !== "server";
		const cards = () => player.read(() => [...document.querySelectorAll(".chair.own .cards .card")].map((card) => card.getAttribute("aria-label")));
		const turn = (page) => page.read(() => ({ mine: document.body.classList.contains("mine"), mark: document.body.dataset.mark, stage: document.querySelector(".stage").dataset.stage }));
		/** A picture of somebody else that moves. */
		const film = async (page, who) => {
			for (const end = Date.now() + 40000; !(await page.read(() => [...document.querySelectorAll(".stage .tile video")].some((v) => !v.hidden && v.videoWidth > 0 && v.currentTime > 0))); await sleep(300))
				assert.ok(Date.now() < end, `${who} sees the camera of the other`);
		};
		await owner.goto(host.links.local_owner);
		await owner.see({ css: "button", part: "Рассадить случайно" });
		await player.goto(host.links.player);
		await player.click(button("Хочу за стол"));
		await owner.see({ css: "#rail .people li", part: "Игрок" });
		await owner.click(button("Рассадить случайно"));
		await player.see({ css: "body", part: "Вы за столом" });
		// By chance only the guests are seated: the organizer sits down by the button next to the own name.
		await owner.click({ css: "#rail .people button", text: "Посадить", enabled: true });
		await owner.see({ css: ".chair.own" });
		if (films) {
			await owner.click({ css: "button[aria-label='Включить камеру']" });
			await film(player, "The player");
			// The organizer's own picture is on the page too: with the player's there are two.
			if (["chrome", "msedge", "firefox"].includes(engine)) {
				await player.click({ css: "button[aria-label='Включить камеру']" });
				for (const end = Date.now() + 40000; (await owner.read(() => [...document.querySelectorAll(".stage .tile video")].filter((v) => !v.hidden && v.videoWidth > 0 && v.currentTime > 0).length)) < 2; await sleep(300))
					assert.ok(Date.now() < end, "The organizer sees the camera of the player");
			}
		} else {
			await player.click({ css: "button[aria-label='Включить камеру']" });
			await player.see({ css: "body", part: "играем без них" });
		}
		await owner.click({ css: "#rail button", text: "Начать турнир", enabled: true });
		await player.see({ css: ".chair.own .cards .card" });
		const dealt = await cards();
		assert.equal(new Set(dealt).size, 2);
		// Both agree with everything until the cards are open; the phone reloads its page in the middle.
		let moves = 0;
		for (const end = Date.now() + 120000; ; await sleep(150)) {
			assert.ok(Date.now() < end, "The hand comes to its end");
			const [one, two] = [await turn(owner), await turn(player)];
			if ([one.stage, two.stage].includes("done")) break;
			const page = one.mine ? owner : two.mine ? player : undefined;
			if (!page) continue;
			if (++moves === 3) {
				await player.reload();
				await player.see({ css: ".chair.own .cards .card" });
				assert.deepEqual(await cards(), dealt, "The same cards after a reload");
				continue;
			}
			const { mark } = await turn(page);
			await page.click({ css: ".move.check, .move.call", enabled: true });
			for (const until = Date.now() + 15000; (await turn(page)).mark === mark; await sleep(100)) assert.ok(Date.now() < until, "The move is taken");
		}
		// The last to bet shows first and a beaten hand stays closed: one of the two sees the cards of the other.
		const seen = (page) => page.read(() => document.querySelectorAll(".chair:not(.own) .cards .card[data-suit]").length);
		for (const end = Date.now() + 5000; !(await seen(player)) && !(await seen(owner)); await sleep(100)) assert.ok(Date.now() < end, "A hand is opened to the other");
		if (films) await film(player, "The player after a reload");
		await direct(host);
	});

	test("Своя игра: картинка, кнопка, ответ, звук", { timeout: 300000, skip: findHelper() ? false : "needs the SIGame engine" }, async (t) => {
		const { host, owner, player } = await pages(t, "quiz-board");
		await owner.goto(host.links.local_owner);
		await owner.page.locator('input[type=file][accept=".siq"]').setInputFiles({ name: "proverka.siq", mimeType: "application/octet-stream", buffer: pack });
		await owner.see({ css: ".storage-card", part: "Выбран" });
		if (engine === "ios") {
			// Five seconds for the button are fair for a person, not for a simulator that answers its driver in ten.
			await owner.page.getByText("Тонкие настройки").click();
			await owner.page.getByLabel(/^Нажатие кнопки/).fill("60");
			await owner.page.getByLabel(/^Нажатие кнопки/).press("Tab");
		}
		await player.goto(host.links.player);
		await player.see({ css: "body", part: "Ведущий ещё выбирает пак" });
		await owner.click(button("Начать игру"));
		await player.click(button("Готов к игре"), 90000);
		await player.read(() => {
			window.sounds = [];
			const start = AudioBufferSourceNode.prototype.start;
			AudioBufferSourceNode.prototype.start = function (...args) {
				window.sounds.push(this.buffer?.duration ?? 0);
				return start.apply(this, args);
			};
			// The page wakes its sound at every touch until it runs: that is where the check gets hold of it.
			const resume = AudioContext.prototype.resume;
			AudioContext.prototype.resume = function () {
				window.heard = this;
				return resume.call(this);
			};
			return true;
		});
		// A browser sounds only after a real finger, and some stands press from inside the page.
		const own = { css: "*:not(:has(*))", text: "Игрок" };
		const sound = () => player.read(() => window.heard?.state ?? "running");
		await player.click(own);
		for (let i = process.env.SHOWBASE_NO_SOUND ? 5 : 0; i < 6 && (await sound()) !== "running"; i++) {
			await player.touch(own);
			await new Promise((done) => setTimeout(done, 1500));
		}
		t.diagnostic(`sound: ${await sound()}`);
		await owner.click(button("Готов к игре"), 90000);
		// The showman presses «Дальше» until the table of questions is open.
		const board = player.see({ css: "body", part: "Столицы" }, 90000);
		let open = false;
		board.finally(() => { open = true; }).catch(() => {});
		while (!open) await owner.click(button("Дальше"), 1500).catch(() => {});
		await board;
		// A question pressed before the player's turn stays where it is, and the engine chooses by itself later.
		await player.click({ css: ".roundTable.selectable .questHeader.active > *", text: "100" });
		// The picture travels to the player over the same direct channel.
		await player.see({ css: "img[src^='blob:']" });
		// The button lights up a moment before it may be pressed, and a slow phone presses late: a person presses until it counts.
		const heard = owner.see({ css: "button.validationButton.acceptButton" });
		let answers = false, presses = 0;
		heard.finally(() => { answers = true; }).catch(() => {});
		while (!answers) {
			if (await player.click({ css: "button.can-press", enabled: true }, 1500).then(() => true, () => false)) presses++;
			await Promise.race([heard, sleep(2500)]).catch(() => {});
		}
		t.diagnostic(`presses of the button: ${presses}`);
		await heard;
		// In the narrow side panel the original client lays «×0.5» and «×2» over «Да»: press «Да» itself.
		await owner.read(() => [...document.querySelectorAll("button.validationButton.acceptButton")].find((e) => e.getClientRects().length).click());
		await owner.see({ css: "body", part: "Игрок: +100" });
		// The engine opens the last question of a round by itself. The button opens when the sound has ended on the pages: a silent one held the table for two minutes.
		await player.see({ css: "button.can-press" }, 45000);
		const sounds = await player.read(() => window.sounds);
		// No sound device, or a simulator whose fingers the page does not believe: the game goes on, and there is nothing to hear.
		if (process.env.SHOWBASE_NO_SOUND) assert.notEqual(await sound(), "running", "This machine does play sounds: take SHOWBASE_NO_SOUND away");
		else assert.ok(sounds.some((seconds) => Math.abs(seconds - 1.3) < 0.1), `The sound of the pack was not played: ${JSON.stringify(sounds)}`);
		const over = player.see({ css: "body", part: "Игра окончена" }, 120000);
		let ended = false;
		over.finally(() => { ended = true; }).catch(() => {});
		while (!ended) await owner.click(button("Дальше"), 1500).catch(() => {});
		await over;
		await direct(host);
	});
});

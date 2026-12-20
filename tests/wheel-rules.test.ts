// «Поле чудес»: the rules on their own — no connections, no storage, no chance.
import { expect, test } from "vitest";
import { alphabets, spinMs, thinkMs, wheel } from "../games/wheel/public/board.js";
import {
	after, box, boxPoints, cells, cleanWord, giveTurn, initial, judge, letter, must, nameLetters, newGame, openAt, pause, reveal, type Round, sector, setDesk,
	setKind, setScore, setSeat, setTask, settle, spin, start, type State, word,
} from "../games/wheel/rules.js";
import { parseTasks, readyTasks } from "../games/wheel/tasks.js";

const at = (kind: string, value?: number) => wheel.findIndex((s) => s.kind === kind && (value === undefined || s.value === value));
const people = ["Аня", "Борис", "Вика"];
function round(text: string, names = people, from = initial()) {
	let state = setTask(from, text, "Подсказка", null);
	names.forEach((name, n) => {
		state = setSeat(state, n, { id: `id-${name}`, name });
	});
	return start(state, 0);
}
const now = (state: State) => state.round as Round;
/** One whole move: the wheel stops on this sector, then the letter. */
function play(state: State, index: number, ch?: string, full = 0) {
	const next = settle(spin(state, index, 1000), 1000 + spinMs);
	return ch === undefined ? next : letter(next, ch, full, 9000);
}
const code = (run: () => unknown) => {
	try {
		run();
	} catch (error) {
		return (error as { code?: string }).code;
	}
	return "accepted";
};

test("the wheel has the sectors of the show, and a letter pays for every place it opens", () => {
	expect(wheel).toHaveLength(24);
	expect(new Set(wheel.map((s) => s.kind))).toEqual(new Set(["points", "bankrupt", "zero", "plus", "double", "prize"]));
	let state = round("Колобок");
	expect(cells(now(state))).toEqual(["", "", "", "", "", "", ""]);
	state = play(state, at("points", 500), "о");
	expect(cells(now(state))).toEqual(["", "О", "", "О", "", "О", ""]);
	expect(now(state).seats[0]?.score).toBe(1500);
	expect(now(state)).toMatchObject({ turn: 0, phase: "turn", streak: 1 });
	expect(state.note).toMatchObject({ what: "letter", letter: "О", count: 3, points: 1500 });
	// A miss passes the move and keeps the points; a letter already named costs nothing.
	state = play(state, at("points", 1000), "Ы");
	expect(now(state)).toMatchObject({ turn: 1, phase: "turn", streak: 0 });
	expect(now(state).seats[0]?.score).toBe(1500);
	const again = settle(spin(state, at("points", 350), 0), spinMs);
	expect(code(() => letter(again, "о", 0, 0))).toBe("USED");
	expect(code(() => letter(again, "ы", 0, 0))).toBe("USED");
	for (const bad of ["", "оо", "F", "1", "-"]) expect(code(() => letter(again, bad, 0, 0))).toBe("BAD_LETTER");
	expect(now(again)).toMatchObject({ turn: 1, phase: "letter" });
});

test("bankrupt burns the points of the round, zero keeps them, doubling multiplies, the prize pays 2000", () => {
	let state = play(round("Колобок"), at("points", 600), "к");
	expect(now(state).seats[0]?.score).toBe(1200);
	// Two equal letters on ×2 triple the score, as on television.
	const tripled = play(play(round("Колобок"), at("points", 600), "л"), at("double"), "к");
	expect(now(tripled).seats[0]?.score).toBe(1800);
	expect(now(play(state, at("double"), "л")).seats[0]?.score).toBe(2400);
	expect(now(play(state, at("prize"), "б")).seats[0]?.score).toBe(3200);
	const zero = play(state, at("zero"));
	expect(now(zero)).toMatchObject({ turn: 1, phase: "turn" });
	expect(now(zero).seats[0]?.score).toBe(1200);
	state = play(state, at("bankrupt"));
	expect(now(state)).toMatchObject({ turn: 1, phase: "turn", sector: null });
	expect(now(state).seats[0]?.score).toBe(0);
	expect(state.note).toMatchObject({ what: "bankrupt", seat: 0 });
});

test("«плюс» opens the chosen place with every equal letter and gives no points", () => {
	let state = play(round("Колобок"), at("plus"));
	expect(now(state).phase).toBe("open");
	expect(code(() => letter(state, "К", 0, 0))).toBe("BAD_PHASE");
	for (const place of [-1, 7, 0.5]) expect(code(() => openAt(state, place, 0))).toBe("BAD_PLACE");
	state = openAt(state, 0, 0);
	expect(cells(now(state))).toEqual(["К", "", "", "", "", "", "К"]);
	expect(now(state)).toMatchObject({ turn: 0, phase: "turn", streak: 0, used: ["К"] });
	expect(now(state).seats[0]?.score).toBe(0);
	expect(code(() => openAt(play(state, at("plus")), 6, 0))).toBe("BAD_PLACE");
});

test("three letters in a row bring two boxes; the points from a box do not burn", () => {
	let state = round("Карусель");
	for (const ch of "КАР") state = play(state, at("points", 400), ch, 1);
	expect(now(state)).toMatchObject({ phase: "box", streak: 0, box: { full: 1, picked: null } });
	expect(code(() => spin(state, 0, 0))).toBe("BAD_PHASE");
	expect(now(box(state, 0, 0)).seats[0]).toMatchObject({ score: 1200, safe: 0 });
	state = box(state, 1, 0);
	expect(now(state).seats[0]).toMatchObject({ score: 1200, safe: boxPoints });
	state = play(state, at("bankrupt"));
	expect(now(state).seats[0]).toMatchObject({ score: 0, safe: boxPoints });
	// A lost move breaks the row.
	let broken = round("Карусель");
	for (const ch of "КА") broken = play(broken, at("points", 400), ch);
	broken = giveTurn(play(broken, at("zero")), 0, 0);
	expect(now(play(broken, at("points", 400), "Р"))).toMatchObject({ phase: "turn", streak: 1 });
});

test("the word ends the round; a wrong word puts the player out, and Ё counts as Е", () => {
	const state = round("Матрёшка");
	const won = word(state, " матрешка ", 5000);
	expect(now(won)).toMatchObject({ phase: "done", winner: 0, finished: 5000 });
	expect(cells(now(won)).join("")).toBe("МАТРЁШКА");
	expect(won.winners).toEqual([{ id: "id-Аня", name: "Аня" }]);
	expect(cells(now(play(state, at("points", 500), "е"))).join("")).toBe("Ё");
	let wrong = word(state, "Балалайка", 0);
	expect(now(wrong)).toMatchObject({ phase: "turn", turn: 1, winner: null });
	expect(now(wrong).seats[0]?.out).toBe(true);
	// The wrong guess is nowhere in the state, so no page can show it.
	expect(JSON.stringify(wrong).toUpperCase()).not.toContain("БАЛАЛАЙКА");
	// The player who is out is passed over.
	wrong = play(play(wrong, at("zero")), at("zero"));
	expect(now(wrong).turn).toBe(1);
	expect(code(() => giveTurn(wrong, 0, 0))).toBe("BAD_SEAT");
	const nobody = word(word(wrong, "Кот", 0), "Пёс", 0);
	expect(now(nobody)).toMatchObject({ phase: "done", winner: null });
	expect(nobody.winners).toEqual([]);
	expect(cells(now(nobody)).join("")).toBe("МАТРЁШКА");
	expect(code(() => word(nobody, "Матрёшка", 0))).toBe("BAD_PHASE");
});

test("the last letter wins the round, and the last player left must name the word after three letters", () => {
	let state = round("Маяк");
	for (const ch of "МА") state = play(state, at("points", 500), ch);
	state = box(play(state, at("points", 500), "Я"), 0, 0);
	state = play(state, at("points", 500), "К");
	expect(now(state)).toMatchObject({ phase: "done", winner: 0 });
	expect(state.note).toMatchObject({ what: "win", letter: "К" });

	let alone = round("Карусель");
	alone = word(word(alone, "нет", 0), "нет", 0);
	expect(now(alone).turn).toBe(2);
	alone = play(play(alone, at("points", 500), "К"), at("points", 500), "А");
	expect(must(now(alone))).toBe(false);
	alone = box(play(alone, at("points", 500), "Р"), 0, 0);
	expect(must(now(alone))).toBe(true);
	expect(code(() => spin(alone, 0, 0))).toBe("MUST_NAME");
	expect(now(word(alone, "Карусель", 0)).winner).toBe(2);
	expect(now(word(alone, "Карниз", 0))).toMatchObject({ phase: "done", winner: null });
	// One player alone from the start is not hurried.
	let solo = round("Карусель", ["Аня"]);
	for (const ch of "КАР") solo = play(solo, at("points", 500), ch);
	expect(must(now(box(solo, 0, 0)))).toBe(false);
});

test("who has won two tours has one seat in the final", () => {
	let state = initial();
	for (const [first, second] of [["Аня", "Борис"], ["Аня", "Вика"], ["Борис", "Аня"]] as const) state = after(word(round("Маяк", [first, second], state), "маяк", 0));
	expect(state.setup).toMatchObject({ kind: "final", seats: [{ name: "Аня" }, { name: "Борис" }, null] });
	// Players without a phone have only a name.
	for (const name of ["Мария", "Пётр", "Мария"]) {
		if (state.setup.kind === "final") state = newGame(state);
		state = start(setTask(setSeat(state, 0, { id: null, name }), "Маяк", "Свет", null), 0);
		state = after(word(state, "маяк", 0));
	}
	expect(state.setup).toMatchObject({ kind: "final", seats: [{ name: "Мария" }, { name: "Пётр" }, null] });
});

test("three tours lead to the final of their winners and to the super game", () => {
	let state = initial();
	for (const [n, name] of people.entries()) {
		expect(state.setup.kind).toBe("tour");
		state = round("Маяк", [name, `Гость ${n}`], state);
		expect(now(state).title).toBe(`Тур ${n + 1}`);
		state = after(word(state, "маяк", 0));
	}
	expect(state.setup).toMatchObject({ kind: "final", seats: people.map((name) => ({ id: `id-${name}`, name })) });
	expect(state.played).toHaveLength(6);
	state = start(setTask(state, "Айсберг", "Гора", null), 0);
	expect(now(state).title).toBe("Финал");
	state = after(word(giveTurn(state, 1, 0), "айсберг", 0));
	expect(state.setup).toMatchObject({ kind: "super", seats: [{ name: "Борис" }] });

	state = start(setTask(state, "Холодильник", "Шкаф", null), 0);
	expect(now(state)).toMatchObject({ kind: "super", phase: "letters", limit: 6 });
	expect(code(() => spin(state, 0, 0))).toBe("BAD_PHASE");
	for (const bad of [[], [..."ХОЛДИЬН"], ["Ё", "1"]]) expect(code(() => nameLetters(state, bad, 0))).toBe("BAD_LETTER");
	state = nameLetters(state, ["о", "л", "ы"], 1000);
	expect(cells(now(state)).join("|")).toBe("|О|Л|О|||Л||||");
	expect(now(state)).toMatchObject({ phase: "think", until: 1000 + thinkMs });
	// Within the minute a wrong word is not the end; after it the first answer is the last.
	const still = word(state, "холод", 2000);
	expect(now(still).phase).toBe("think");
	const paused = pause(pause(still, true, 3000), false, 13_000);
	expect(now(paused).until).toBe(11_000 + thinkMs);
	expect(now(word(still, "холод", 1000 + thinkMs))).toMatchObject({ phase: "done", winner: null });
	// Said aloud or typed, an answer is worth the same.
	expect(now(judge(still, false, 3000))).toMatchObject({ phase: "think", until: 1000 + thinkMs });
	expect(now(judge(still, false, 1000 + thinkMs))).toMatchObject({ phase: "done", winner: null });
	const won = judge(still, true, 3000);
	expect(now(won).winner).toBe(0);
	// After the super game everybody may play again.
	expect(after(won)).toMatchObject({ round: null, tours: 0, winners: [], champion: null, played: [], setup: { kind: "tour", seats: [null, null, null] } });
});

test("a real wheel: the desk names the sector and may correct it until a letter is named", () => {
	let state = { ...round("Карусель"), real: true };
	expect(code(() => spin(state, 0, 0))).toBe("REAL_WHEEL");
	expect(code(() => sector(round("Карусель"), 0, 0))).toBe("SCREEN_WHEEL");
	state = sector(sector(state, at("points", 500), 0), at("points", 750), 0);
	state = letter(state, "К", 0, 0);
	expect(now(state).seats[0]?.score).toBe(750);
	expect(code(() => sector({ ...state, paused: true }, 0, 0))).toBe("PAUSED");
	expect(now(sector(state, at("bankrupt"), 0))).toMatchObject({ turn: 1 });
	expect(code(() => sector(state, 99, 0))).toBe("BAD_SECTOR");
});

test("the pause stops every move; corrections are written down", () => {
	let state = pause(round("Карусель"), true, 0);
	for (const run of [() => spin(state, 0, 0), () => word(state, "Карусель", 0), () => judge(state, true, 0)]) expect(code(run)).toBe("PAUSED");
	state = setScore(state, 2, 700, 0);
	expect(now(state).seats[2]?.score).toBe(700);
	expect(state.log.at(-1)?.text).toContain("Вика, было 0, стало 700");
	for (const bad of [-1, 0.5, Number.NaN, 1e9]) expect(code(() => setScore(state, 0, bad, 0))).toBe("BAD_SCORE");
	state = setDesk(state, 0, true, 0);
	expect(now(state).seats[0]?.desk).toBe(true);
	state = pause(state, false, 0);
	expect(now(reveal(state, 0))).toMatchObject({ phase: "done", winner: null });
	// A wheel that is already turning is not stopped by the end of the round or by another player.
	const turning = spin(state, 3, 0);
	expect(code(() => reveal(turning, 0))).toBe("BAD_PHASE");
	expect(code(() => giveTurn(turning, 1, 0))).toBe("BAD_PHASE");
	// Twice the same stop has one effect.
	const stopped = settle(turning, spinMs);
	expect(settle(stopped, spinMs)).toBe(stopped);
});

test("seats and words are checked before a round", () => {
	const two = setSeat(setSeat(initial(), 0, { id: "a", name: "Аня" }), 2, { id: "a", name: "Аня" });
	expect(two.setup.seats).toEqual([null, null, { id: "a", name: "Аня" }]);
	expect(code(() => setSeat(initial(), 3, null))).toBe("BAD_SEAT");
	expect(code(() => start(setTask(initial(), "Маяк", "Свет", null), 0))).toBe("NO_PLAYERS");
	expect(code(() => start(two, 0))).toBe("NO_WORD");
	expect(code(() => setTask(initial(), "Маяк", "  ", null))).toBe("NO_HINT");
	expect(code(() => setKind(round("Маяк"), "final"))).toBe("RUNNING");
	expect(cleanWord("  млечный —  путь ")).toBe("МЛЕЧНЫЙ - ПУТЬ");
	expect(cleanWord("rock-n-roll")).toBe("ROCK-N-ROLL");
	for (const bad of ["", "я", "слово1", "Wi-Фай", "ёж!", "а".repeat(17), "ab ".repeat(20)]) expect(code(() => cleanWord(bad)), bad).not.toBe("accepted");
	// A person without a phone answers through the desk.
	expect(now(start(setTask(setSeat(initial(), 1, { id: null, name: "Гость" }), "Маяк", "Свет", null), 0)).seats).toMatchObject([{ name: "Гость", desk: true }]);
});

test("ready tasks are playable, and an own list is read line by line", () => {
	expect(readyTasks.length).toBeGreaterThan(60);
	expect(new Set(readyTasks.map((t) => t.word)).size).toBe(readyTasks.length);
	for (const { word: text, hint } of readyTasks) {
		// The hint never gives the word away.
		expect(hint.toUpperCase(), text).not.toContain(text);
		expect([...text].filter((ch) => /\p{L}/u.test(ch)).every((ch) => [...alphabets.ru, "Ё"].includes(ch)), text).toBe(true);
	}
	const { tasks, bad } = parseTasks("Маяк — Светит кораблям\n\nСанкт-Петербург - Город на Неве; столица Петра\nтигр\tПолосатый зверь\nrock | Music\nбез задания\nсл0во — цифра");
	expect(tasks).toEqual([
		{ word: "МАЯК", hint: "Светит кораблям" },
		{ word: "САНКТ-ПЕТЕРБУРГ", hint: "Город на Неве; столица Петра" },
		{ word: "ТИГР", hint: "Полосатый зверь" },
		{ word: "ROCK", hint: "Music" },
	]);
	expect(bad.map((row) => row.line)).toEqual([6, 7]);
});

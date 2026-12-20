// «Поле чудес»: the rules, as on television. Pure functions: the Host brings the time and the chance, the result
// is a new state. Nothing here knows about connections or storage.
import {
	type Alphabet, alphabets, type Cell, fold, type Note, type Phase, type RoundKind, roundTitles, spinMs, thinkMs, wheel,
} from "./public/board.js";

export class WheelError extends Error {
	constructor(
		readonly code: string,
		message: string,
	) {
		super(message);
	}
}
const refuse = (code: string, message: string): never => {
	throw new WheelError(code, message);
};

export interface Person {
	/** The session of a player on the site; null for a person at the organizer's table without a phone. */
	id: string | null;
	name: string;
}
export interface Seat extends Person {
	desk: boolean;
	/** Points a bankrupt sector burns, and points from the boxes it does not. */
	score: number;
	safe: number;
	out: boolean;
}
export interface Round {
	kind: RoundKind;
	number: number;
	title: string;
	word: string;
	hint: string;
	alphabet: Alphabet;
	phase: Exclude<Phase, "setup">;
	seats: Seat[];
	turn: number;
	/** Grows whenever the move goes to somebody (0.9; absent in a round begun by an older version). */
	turns?: number;
	open: string[];
	used: string[];
	sector: number | null;
	spin: { n: number; index: number; until: number } | null;
	/** Letters guessed in a row by the player on the move. */
	streak: number;
	/** Letters guessed by the only player left. */
	alone: number;
	box: { full: number; picked: number | null } | null;
	limit: number;
	until: number | null;
	winner: number | null;
	started: number;
	finished: number | null;
	/** The result went to the journal. */
	reported: boolean;
}
export interface State {
	v: 1;
	/** Grows with every accepted move. */
	move: number;
	game: number;
	/** Rounds started since the lobby was created. */
	rounds: number;
	paused: boolean;
	/** When the pause began: the minute of the super game waits for its end. */
	pausedAt: number;
	real: boolean;
	solid: boolean;
	setup: { kind: RoundKind; seats: (Person | null)[]; word: string; hint: string; task: string | null };
	round: Round | null;
	/** Tours played in this game, their winners, and the winner of the final. */
	tours: number;
	winners: Person[];
	champion: Person | null;
	/** Sessions that already sat at the wheel in this game. */
	played: string[];
	note: Note | null;
	log: { at: number; text: string }[];
}
export const seatCount = 3;
export const toursInGame = 3;
export const boxPoints = 2000;
export const limits = { word: 40, hint: 240, name: 24, longest: 16 } as const;

export function initial(): State {
	return {
		v: 1, move: 0, game: 1, rounds: 0, paused: false, pausedAt: 0, real: false, solid: false,
		setup: { kind: "tour", seats: [null, null, null], word: "", hint: "", task: null },
		round: null, tours: 0, winners: [], champion: null, played: [], note: null, log: [],
	};
}

/** A saved game this version can go on with, or nothing. */
export function readState(json: string): State | undefined {
	try {
		const state = JSON.parse(json) as State;
		const { round, setup } = state;
		const person = (p: Person | null) => p === null || (typeof p.name === "string" && (p.id === null || typeof p.id === "string"));
		const good =
			state.v === 1 && Number.isSafeInteger(state.move) && Number.isSafeInteger(state.rounds) && Array.isArray(state.log) &&
			[state.winners, state.played].every(Array.isArray) && setup.kind in roundTitles && setup.seats.every(person) &&
			typeof setup.word === "string" && typeof setup.hint === "string" &&
			(round === null ||
				(typeof round.word === "string" && round.alphabet in alphabets && [round.open, round.used].every(Array.isArray) &&
					round.seats.length > 0 && round.seats.every((s) => person(s) && Number.isFinite(s.score) && Number.isFinite(s.safe)) && round.turn in round.seats));
		return good ? state : undefined;
	} catch {
		return undefined;
	}
}
/** Names the move a page shows: a press made for another move is refused instead of going to the wrong player. */
export const markOf = (round: Round) => `${round.number}.${round.turns ?? 0}`;

// ---------- the word ----------
const clean = (text: string) => text.normalize("NFC").replace(/\p{Cc}/gu, " ").replace(/[‐‑–—]/g, "-").replace(/\s+/g, " ").trim();
export const letters = (word: string) => [...fold(word)].filter((ch) => /\p{L}/u.test(ch));
export function alphabetOf(word: string): Alphabet | undefined {
	const list = letters(word);
	return (["ru", "en"] as const).find((name) => list.every((ch) => alphabets[name].includes(ch)));
}
/** The word as the board shows it, or why it cannot be played. */
export function cleanWord(text: string) {
	const word = clean(text).toUpperCase();
	if (!word) refuse("NO_WORD", "Загадайте слово.");
	if ([...word].length > limits.word) refuse("BAD_WORD", `Слово длиннее ${limits.word} знаков.`);
	if (!/^[\p{L} -]+$/u.test(word)) refuse("BAD_WORD", "В слове могут быть только буквы, пробелы и дефисы.");
	if (!alphabetOf(word)) refuse("BAD_WORD", "Слово должно быть целиком русским или целиком английским.");
	if (letters(word).length < 2) refuse("BAD_WORD", "В слове меньше двух букв.");
	if (word.split(/[ -]/).some((part) => [...part].length > limits.longest))
		refuse("BAD_WORD", `Одно слово не длиннее ${limits.longest} букв: иначе оно не поместится на табло.`);
	return word;
}
export function cleanHint(text: string) {
	const hint = clean(text).slice(0, limits.hint);
	if (!hint) refuse("NO_HINT", "Напишите задание: по нему игроки угадывают слово.");
	return hint;
}
export const cleanName = (text: string) => clean(text).slice(0, limits.name);
const same = (a: string, b: string) => letters(a).join("") === letters(b).join("");
export function cells(round: Round): Cell[] {
	return [...round.word].map((ch) => (!/\p{L}/u.test(ch) ? ch : round.open.includes(fold(ch)) ? ch : ""));
}
const closed = (round: Round) => letters(round.word).filter((ch) => !round.open.includes(ch));

// ---------- helpers ----------
type Draft = State & { round: Round };
/** A copy to change, with the round in it. */
function edit(state: State): Draft {
	const next = structuredClone(state);
	if (!next.round) refuse("NO_ROUND", "Раунд не идёт.");
	next.move++;
	return next as Draft;
}
function note(next: State, event: Omit<Note, "n">) {
	next.note = { n: (next.note?.n ?? 0) + 1, ...event };
}
function log(next: State, at: number, text: string) {
	next.log = [...next.log, { at, text }].slice(-200);
}
const who = (round: Round, seat = round.turn) => round.seats[seat]?.name ?? "";
export const active = (round: Round) => round.seats[round.turn] as Seat;
const left = (round: Round) => round.seats.filter((s) => !s.out).length;
/** The only player left names the word after three more guessed letters. */
export const must = (round: Round) => round.seats.length > 1 && left(round) === 1 && round.alone >= 3;
function inPhase(next: Draft, ...phases: Phase[]) {
	if (next.paused) refuse("PAUSED", "Игра на паузе.");
	if (!phases.includes(next.round.phase)) refuse("BAD_PHASE", "Сейчас это действие недоступно.");
}
function finish(next: Draft, winner: number | null, now: number) {
	const round = next.round;
	round.phase = "done";
	round.winner = winner;
	round.finished = now;
	round.sector = null;
	round.until = null;
	round.open = [...new Set(letters(round.word))];
	const person = winner === null ? null : { id: round.seats[winner]?.id ?? null, name: who(round, winner) };
	if (round.kind === "tour" && person) next.winners = [...next.winners, person];
	if (round.kind === "final") next.champion = person;
	note(next, winner === null ? { what: "lost" } : { what: "win", seat: winner });
	log(next, now, winner === null ? `Слово не угадано: ${round.word}` : `${who(round, winner)} угадывает слово: ${round.word}`);
}
/** The move goes to the next player who is still in; without one the round is over. */
function pass(next: Draft, now: number) {
	const round = next.round;
	round.sector = null;
	round.streak = 0;
	round.turns = (round.turns ?? 0) + 1;
	if (!left(round)) return finish(next, null, now);
	for (let step = 1; step <= round.seats.length; step++) {
		const seat = (round.turn + step) % round.seats.length;
		if (round.seats[seat]?.out) continue;
		round.turn = seat;
		break;
	}
	round.phase = "turn";
}
/** The wheel has stopped on this sector. */
function land(next: Draft, index: number, now: number) {
	const round = next.round;
	const sector = wheel[index];
	if (!sector) return refuse("BAD_SECTOR", "Такого сектора нет.");
	const player = active(round);
	round.sector = index;
	log(next, now, `${player.name}: сектор ${sector.label}`);
	if (sector.kind === "bankrupt") {
		player.score = 0;
		note(next, { what: "bankrupt", seat: round.turn });
		return pass(next, now);
	}
	if (sector.kind === "zero") {
		note(next, { what: "zero", seat: round.turn });
		return pass(next, now);
	}
	round.phase = sector.kind === "plus" ? "open" : "letter";
	note(next, { what: "sector", seat: round.turn });
}

// ---------- before a round ----------
export function nextKind(state: State): RoundKind {
	if (state.champion) return "super";
	return state.tours >= toursInGame && state.winners.length ? "final" : "tour";
}
/** The seats a round of this kind starts with: the winners meet in the final, its winner plays the super game. */
export function seatsFor(state: State, kind: RoundKind): (Person | null)[] {
	// Who has won two tours has one seat in the final.
	const winners = state.winners.filter((p, n, all) => all.findIndex((other) => (p.id === null ? other.id === null && other.name === p.name : other.id === p.id)) === n);
	const people = kind === "super" ? (state.champion ? [state.champion] : []) : kind === "final" ? winners.slice(-seatCount) : [];
	return Array.from({ length: kind === "super" ? 1 : seatCount }, (_, n) => people[n] ?? null);
}
export function setKind(state: State, kind: RoundKind): State {
	if (state.round) refuse("RUNNING", "Раунд уже идёт.");
	const next = structuredClone(state);
	next.move++;
	next.setup.kind = kind;
	next.setup.seats = seatsFor(next, kind);
	return next;
}
export function setSeat(state: State, n: number, person: Person | null): State {
	if (state.round) refuse("RUNNING", "Раунд уже идёт.");
	if (!(n in state.setup.seats)) refuse("BAD_SEAT", "Такого места нет.");
	const next = structuredClone(state);
	next.move++;
	// One person has one seat: sitting down elsewhere frees the old one.
	if (person?.id) next.setup.seats = next.setup.seats.map((s) => (s?.id === person.id ? null : s));
	next.setup.seats[n] = person;
	return next;
}
export function setTask(state: State, word: string, hint: string, task: string | null): State {
	if (state.round) refuse("RUNNING", "Раунд уже идёт.");
	const next = structuredClone(state);
	next.move++;
	Object.assign(next.setup, { word: cleanWord(word), hint: cleanHint(hint), task });
	return next;
}
export function start(state: State, now: number): State {
	if (state.round) refuse("RUNNING", "Раунд уже идёт.");
	const { kind, seats, word, hint } = state.setup;
	const people = seats.filter((s): s is Person => s !== null);
	if (!people.length) refuse("NO_PLAYERS", "Посадите за барабан хотя бы одного игрока.");
	const next = structuredClone(state) as Draft;
	const text = cleanWord(word);
	next.move++;
	next.rounds++;
	next.paused = false;
	if (kind === "tour") next.tours++;
	next.played = [...new Set([...next.played, ...people.flatMap((p) => (p.id ? [p.id] : []))])];
	next.round = {
		kind,
		number: next.rounds,
		title: kind === "tour" ? `${roundTitles.tour} ${next.tours}` : roundTitles[kind],
		word: text,
		hint: cleanHint(hint),
		alphabet: alphabetOf(text) ?? "ru",
		phase: kind === "super" ? "letters" : "turn",
		seats: people.map((p) => ({ ...p, desk: p.id === null, score: 0, safe: 0, out: false })),
		turn: 0, turns: 0,
		open: [], used: [], sector: null, spin: null, streak: 0, alone: 0, box: null,
		limit: kind === "super" ? Math.ceil(letters(text).length / 2) : 0,
		until: null, winner: null, started: now, finished: null, reported: false,
	};
	Object.assign(next.setup, { word: "", hint: "", task: null });
	note(next, { what: "start" });
	log(next, now, `${next.round.title}: ${next.round.seats.map((s) => s.name).join(", ")}`);
	return next;
}
/** The finished round leaves the board; the next one is prepared. */
export function after(state: State): State {
	const next = edit(state);
	if (next.round.phase !== "done") refuse("RUNNING", "Раунд ещё идёт.");
	if (next.round.kind === "super" || (next.round.kind === "final" && !next.champion)) return newGame(next);
	const bare = next as State;
	bare.round = null;
	bare.note = null;
	bare.setup.kind = nextKind(bare);
	bare.setup.seats = seatsFor(bare, bare.setup.kind);
	return bare;
}
/** A new game: nobody has played yet and there are no winners. */
export function newGame(state: State): State {
	if (state.round && state.round.phase !== "done") refuse("RUNNING", "Раунд ещё идёт.");
	const fresh = initial();
	return {
		...fresh, move: state.move + 1, game: state.game + 1, rounds: state.rounds, real: state.real, solid: state.solid,
		setup: { ...fresh.setup, word: state.setup.word, hint: state.setup.hint, task: state.setup.task }, log: state.log,
	};
}

// ---------- moves ----------
export function spin(state: State, index: number, now: number): State {
	const next = edit(state);
	inPhase(next, "turn");
	const round = next.round;
	if (next.real) refuse("REAL_WHEEL", "Барабан настоящий: сектор называет ведущий.");
	if (must(round)) refuse("MUST_NAME", "Осталось назвать слово.");
	if (!wheel[index]) refuse("BAD_SECTOR", "Такого сектора нет.");
	round.phase = "spin";
	round.sector = null;
	round.spin = { n: (round.spin?.n ?? 0) + 1, index, until: now + spinMs };
	note(next, { what: "spin", seat: round.turn });
	return next;
}
/** The turning wheel stops; the result was fixed when it started. */
export function settle(state: State, now: number): State {
	const next = edit(state);
	if (next.round.phase !== "spin" || !next.round.spin) return state;
	land(next, next.round.spin.index, now);
	return next;
}
/** The sector of a real wheel. Until a letter is named the desk may correct it. */
export function sector(state: State, index: number, now: number): State {
	const next = edit(state);
	inPhase(next, "turn", "letter", "open");
	if (!next.real) refuse("SCREEN_WHEEL", "Барабан крутится на экране.");
	if (next.round.phase === "turn" && must(next.round)) refuse("MUST_NAME", "Осталось назвать слово.");
	land(next, index, now);
	return next;
}
function guessed(next: Draft, full: number, now: number) {
	const round = next.round;
	round.sector = null;
	if (left(round) === 1 && round.seats.length > 1) round.alone++;
	if (!closed(round).length) return finish(next, round.turn, now);
	if (round.streak >= 3) {
		round.streak = 0;
		round.box = { full, picked: null };
		round.phase = "box";
		return;
	}
	round.phase = "turn";
}
/** `full`: which of the two boxes holds the points, if this letter earns them. */
export function letter(state: State, text: string, full: number, now: number): State {
	const next = edit(state);
	inPhase(next, "letter");
	const round = next.round;
	const ch = fold(clean(text));
	if (!alphabets[round.alphabet].includes(ch)) return refuse("BAD_LETTER", "Назовите одну букву.");
	if (round.used.includes(ch)) refuse("USED", "Эту букву уже называли.");
	round.used.push(ch);
	const count = letters(round.word).filter((x) => x === ch).length;
	const player = active(round);
	const at = wheel[round.sector ?? -1];
	if (!count) {
		note(next, { what: "miss", seat: round.turn, letter: ch });
		log(next, now, `${player.name}: буквы ${ch} нет`);
		pass(next, now);
		return next;
	}
	const before = player.score;
	if (at?.kind === "double") player.score *= count + 1;
	else player.score += (at?.value ?? 0) * count;
	round.open.push(ch);
	round.streak++;
	note(next, { what: "letter", seat: round.turn, letter: ch, count, points: player.score - before });
	log(next, now, `${player.name}: буква ${ch}, открыто ${count}, +${player.score - before}`);
	const opened = next.note;
	guessed(next, full, now);
	// The last letter ends the round, and the board still says which letter it was.
	if (round.phase === "done" && opened) next.note = { ...(next.note as Note), letter: ch, count };
	return next;
}
/** The sector «+»: the letter at this place opens, and every equal one with it. */
export function openAt(state: State, place: number, now: number): State {
	const next = edit(state);
	inPhase(next, "open");
	const round = next.round;
	const ch = fold([...round.word][place] ?? "");
	if (!/\p{L}/u.test(ch) || round.open.includes(ch)) refuse("BAD_PLACE", "Выберите закрытую букву.");
	round.open.push(ch);
	if (!round.used.includes(ch)) round.used.push(ch);
	const count = letters(round.word).filter((x) => x === ch).length;
	note(next, { what: "plus", seat: round.turn, letter: ch, count });
	log(next, now, `${who(round)}: «плюс» открывает букву ${ch}`);
	guessed(next, 0, now);
	return next;
}
export function box(state: State, pick: number, now: number): State {
	const next = edit(state);
	inPhase(next, "box");
	const round = next.round;
	if (!round.box || (pick !== 0 && pick !== 1)) return refuse("BAD_BOX", "Выберите одну из двух шкатулок.");
	const full = round.box.full === pick;
	round.box.picked = pick;
	if (full) active(round).safe += boxPoints;
	round.phase = "turn";
	note(next, { what: "box", seat: round.turn, full, points: full ? boxPoints : 0 });
	log(next, now, `${who(round)}: шкатулка ${full ? `с очками, +${boxPoints}` : "пустая"}`);
	return next;
}
/** The super game: all letters at once, then a minute for the word. */
export function nameLetters(state: State, list: readonly string[], now: number): State {
	const next = edit(state);
	inPhase(next, "letters");
	const round = next.round;
	const named = [...new Set(list.map((x) => fold(clean(x))))];
	if (!named.length || named.length > round.limit || named.some((ch) => !alphabets[round.alphabet].includes(ch)))
		refuse("BAD_LETTER", `Назовите от одной до ${round.limit} букв.`);
	round.used = named;
	round.open = named.filter((ch) => letters(round.word).includes(ch));
	note(next, { what: "letter", seat: round.turn, count: letters(round.word).filter((ch) => round.open.includes(ch)).length });
	log(next, now, `${who(round)} называет буквы: ${named.join(", ")}`);
	if (!closed(round).length) finish(next, round.turn, now);
	else {
		round.phase = "think";
		round.until = now + thinkMs;
	}
	return next;
}
function answer(next: Draft, right: boolean, now: number) {
	const round = next.round;
	if (right) return finish(next, round.turn, now);
	note(next, { what: "wrong", seat: round.turn });
	if (round.kind === "super") {
		// Within the minute the player may try again; after it the first answer is the last one.
		if (round.until !== null && now >= round.until) finish(next, null, now);
		return;
	}
	log(next, now, `${who(round)} называет слово неверно и выбывает`);
	active(round).out = true;
	pass(next, now);
}
/** The whole word, typed. A wrong word is never shown to anybody. */
export function word(state: State, text: string, now: number): State {
	const next = edit(state);
	inPhase(next, "turn", "letter", "think");
	if (!letters(text).length) refuse("NO_WORD", "Напишите слово.");
	answer(next, same(text, next.round.word), now);
	return next;
}
/** The whole word, said aloud: the organizer knows it and tells whether it was right. */
export function judge(state: State, right: boolean, now: number): State {
	const next = edit(state);
	inPhase(next, "turn", "letter", "think");
	answer(next, right, now);
	return next;
}

// ---------- the organizer's corrections ----------
export function pause(state: State, on: boolean, now: number): State {
	const next = edit(state);
	if (next.round.phase === "done") refuse("BAD_PHASE", "Раунд уже закончен.");
	if (next.paused === on) return state;
	next.paused = on;
	if (on) next.pausedAt = now;
	else if (next.round.until !== null) next.round.until += now - next.pausedAt;
	log(next, now, on ? "Пауза" : "Игра продолжается");
	return next;
}
export function giveTurn(state: State, seat: number, now: number): State {
	const next = edit(state);
	const round = next.round;
	if (!["turn", "letter", "open", "box"].includes(round.phase)) refuse("BAD_PHASE", "Сейчас ход передать нельзя.");
	if (!round.seats[seat] || round.seats[seat]?.out) refuse("BAD_SEAT", "Этот игрок уже выбыл.");
	round.turn = seat;
	round.turns = (round.turns ?? 0) + 1;
	round.phase = "turn";
	round.sector = null;
	round.streak = 0;
	if (round.box?.picked === null) round.box = null;
	note(next, { what: "pass", seat });
	log(next, now, `Ход передан: ${who(round, seat)}`);
	return next;
}
export function setDesk(state: State, seat: number, desk: boolean, now: number): State {
	const next = edit(state);
	const target = next.round.seats[seat];
	if (!target) return refuse("BAD_SEAT", "Такого места нет.");
	if (!desk && target.id === null) refuse("NO_PHONE", "У этого игрока нет телефона: за него отвечает ведущий.");
	target.desk = desk;
	log(next, now, desk ? `За игрока ${target.name} отвечает ведущий` : `${target.name} снова отвечает со своего экрана`);
	return next;
}
export function setScore(state: State, seat: number, score: number, now: number): State {
	const next = edit(state);
	const target = next.round.seats[seat];
	if (!target || !Number.isSafeInteger(score) || score < 0 || score > 1_000_000) return refuse("BAD_SCORE", "Укажите очки от 0 до 1 000 000.");
	log(next, now, `Очки исправлены: ${target.name}, было ${target.score + target.safe}, стало ${score}`);
	target.safe = Math.min(target.safe, score);
	target.score = score - target.safe;
	note(next, { what: "score", seat });
	return next;
}
/** The organizer ends the round: the word opens, and nobody wins. */
export function reveal(state: State, now: number): State {
	const next = edit(state);
	if (next.round.phase === "done") refuse("BAD_PHASE", "Раунд уже закончен.");
	if (next.round.phase === "spin") refuse("BAD_PHASE", "Барабан ещё крутится.");
	next.paused = false;
	finish(next, null, now);
	return next;
}

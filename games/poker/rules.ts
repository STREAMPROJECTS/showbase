// The tournament around the hands: chairs, blinds that grow by the clock, breaks, coming back for new chips and the
// winner. Pure functions over one state that is saved whole; the time always comes from outside.
import { act, comboName, deal, type Hand, type Player, leave, type Move, next, options, refuse, show } from "./hand.js";
import type { Card } from "./public/table.js";
import { blindsOf, chairsAtTable, choices, ladder, levelsBetweenBreaks, type Rules, usual } from "./public/table.js";

export interface Person {
	id: string;
	name: string;
}
export interface Chair extends Person {
	stack: number;
	/** At the beginning of the hand: of two who lose everything at once the richer one is higher. */
	before: number;
	away: boolean;
	rebuy: "none" | "asked" | "never";
	/** The hand in which the last chip went. */
	out: number | null;
	/** Has left the table in the middle of a hand; the chair is free after it. */
	gone: boolean;
	/** The last hand this person got cards in: somebody new in the chair has nothing to do with the cards of the one before. */
	dealt: number;
	/** Hands won, for the report. */
	wins: number;
}
/** Somebody who has left the table for good. */
export interface Former extends Person {
	/** The hand after which they were out; half a hand later for those who went away with chips. */
	out: number;
	before: number;
	wins: number;
}
export interface State {
	v: 1;
	move: number;
	phase: "setup" | "play" | "over";
	rules: Rules;
	chairs: (Chair | null)[];
	former: Former[];
	hand: Hand | null;
	/** Chairs of the last hand: the blinds move on from here, whoever has left since. */
	last: { button: number; small: number | null; big: number } | null;
	hands: number;
	/** The clock of the tournament stands during a pause and a break. */
	clock: { spent: number; since: number | null };
	breaks: number;
	/** The organizer has closed the return for new chips before its time. */
	closed: boolean;
	/** `empty`: nobody at the table answers any more, so the blinds do not eat the chips of an empty room. */
	pause: { why: "organizer" | "break" | "restart" | "empty"; left: number | null } | null;
	until: number | null;
	span: number;
	started: number | null;
	finished: number | null;
	winner: number | null;
	reported: boolean;
	tournaments: number;
	free: boolean;
	/** People whose camera and microphone the organizer has hidden, wherever they sit. */
	hidden: string[];
	scene: { solid: boolean; cards: boolean; voices: boolean };
	log: { at: number; text: string }[];
}

export const initial = (): State => ({
	v: 1, move: 0, phase: "setup", rules: { ...usual }, chairs: Array(chairsAtTable).fill(null), former: [], hand: null, last: null,
	hands: 0, clock: { spent: 0, since: null }, breaks: 0, closed: false, pause: null, until: null, span: 0, started: null, finished: null,
	winner: null, reported: false, tournaments: 0, free: false, hidden: [], scene: { solid: true, cards: false, voices: false }, log: [],
});

export const cleanName = (name: string) =>
	name.normalize("NFC").replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ").replace(/\s+/g, " ").trim().slice(0, 32).trim();

/** How long the table looks at the end of a hand and at every open card. */
export const pauses = { fold: 3500, showdown: 8000, card: 1800, away: 1200, first: 1500, look: 4000, decide: 300_000 };
const least = 10_000;

// The lines of the history never change: a page that has the last one has them all.
const copy = (s: State): State => ({ ...structuredClone({ ...s, log: [] }), log: s.log, move: s.move + 1 });
const note = (s: State, now: number, text: string) => {
	s.log = [...s.log, { at: now, text }].slice(-200);
};
export const spent = (s: State, now: number) => s.clock.spent + (s.clock.since === null ? 0 : Math.max(0, now - s.clock.since));
const levelMs = (s: State) => s.rules.level * 60_000;
export const levelAt = (s: State, now: number) =>
	s.rules.level ? Math.min(ladder.length - 1, s.rules.from + Math.floor(spent(s, now) / levelMs(s))) : s.rules.from;
/** Milliseconds of play before the blinds grow; nothing on the last level. */
export function levelLeft(s: State, now: number): number | null {
	if (!s.rules.level || levelAt(s, now) >= ladder.length - 1) return null;
	return levelMs(s) - (spent(s, now) % levelMs(s));
}
const breaksDue = (s: State, now: number) => (s.rules.break ? Math.floor((levelAt(s, now) - s.rules.from) / levelsBetweenBreaks) : 0);
export const rebuyLeft = (s: State, now: number) =>
	s.phase === "over" || s.closed ? 0 : Math.max(0, s.rules.rebuys * 60_000 - (s.phase === "play" ? spent(s, now) : 0));
export const seatOf = (s: State, id: string) => s.chairs.findIndex((c) => c?.id === id && !c.gone);
const rich = (s: State) => s.chairs.flatMap((c, seat) => (c && c.stack > 0 && !c.gone ? [{ seat, stack: c.stack }] : []));
/** The cards of the person who sits here now. */
export function dealtTo(s: State, seat: number): Player | undefined {
	return s.hand && s.chairs[seat]?.dealt === s.hand.n ? s.hand.players.find((p) => p.seat === seat) : undefined;
}
export const isHidden = (s: State, seat: number) => s.hidden.includes(s.chairs[seat]?.id ?? "");
export const betting = (s: State) => s.hand !== null && s.hand.stage !== "done";
const run = (s: State, now: number) => {
	s.clock.since ??= now;
};
const stop = (s: State, now: number) => {
	s.clock = { spent: spent(s, now), since: null };
};

// ---- before the tournament and around the table ----
export function sit(state: State, seat: number, person: Person | null, now: number): State {
	const old = state.chairs[seat];
	if (old === undefined || !Number.isInteger(seat)) return refuse("NO_CHAIR", "Такого места за столом нет.");
	if (!person) return old ? up(state, seat, now, true) : state;
	if (old) refuse("CHAIR_TAKEN", "Это место уже занято.");
	if (state.phase === "over") refuse("OVER", "Турнир закончен. Начните новый.");
	if (state.phase === "play" && !rebuyLeft(state, now)) refuse("LATE", "Турнир уже идёт, новые игроки не садятся.");
	const s = copy(state);
	const from = s.chairs.findIndex((c) => c?.id === person.id);
	if (from >= 0) {
		if (s.phase === "play") refuse("SEATED", "Во время турнира места не меняются.");
		s.chairs[seat] = s.chairs[from] as Chair;
		s.chairs[from] = null;
		return s;
	}
	s.chairs[seat] = {
		...person, stack: s.rules.stack, before: s.rules.stack, away: false, rebuy: "none", out: null, gone: false, dealt: 0, wins: 0,
	};
	// Somebody who comes back to the table is no longer one of those who have left.
	s.former = s.former.filter((f) => f.id !== person.id);
	if (s.phase === "play") note(s, now, `${person.name} за столом`);
	return idle(s) ? onward(s, now) : s;
}
/** Everybody at the table gets a chair by lot. */
export function shuffleSeats(state: State, chance: (max: number) => number): State {
	if (state.phase !== "setup") return refuse("RUNNING", "Во время турнира места не меняются.");
	const s = copy(state);
	const people = s.chairs.filter((c) => c !== null);
	for (let i = people.length - 1; i > 0; i--) {
		const j = chance(i + 1);
		[people[i], people[j]] = [people[j] as Chair, people[i] as Chair];
	}
	let n = 0;
	s.chairs = s.chairs.map((c) => (c ? (people[n++] as Chair) : null));
	return s;
}
/** Leaves the table; in a tournament the chips leave too. */
export function up(state: State, seat: number, now: number, sent = false): State {
	const chair = state.chairs[seat];
	if (!chair || chair.gone) return state;
	const s = copy(state);
	if (s.phase !== "play") {
		// After the end the table still shows who has won; the next tournament begins without those who have left.
		if (s.phase === "setup") s.chairs[seat] = null;
		else (s.chairs[seat] as Chair).gone = true;
		return s;
	}
	note(s, now, sent ? `${chair.name}: ведущий освободил место` : `${chair.name} уходит из-за стола`);
	const mine = s.chairs[seat] as Chair;
	const inHand = betting(s) && s.hand?.players.some((p) => p.seat === seat);
	mine.gone = true;
	if (inHand && s.hand) {
		const was = s.hand;
		s.hand = leave(was, seat);
		return s.hand.moves === was.moves ? s : after(s, now, s.hand.turn === was.turn && s.hand.stage === was.stage);
	}
	clear(s);
	return idle(s) ? onward(s, now) : s;
}
/** The chairs of those who have left are free once their cards are not in play. */
function clear(s: State) {
	s.chairs = s.chairs.map((c) => {
		if (!c?.gone) return c;
		s.former.push({ id: c.id, name: c.name, out: c.out ?? s.hands + 0.5, before: c.out === null ? c.stack : c.before, wins: c.wins });
		return null;
	});
}
const within = <T>(list: readonly T[], x: unknown): x is T => list.includes(x as T);
export function setRules(state: State, change: Record<string, unknown>, now: number): State {
	const s = copy(state);
	const later = ["turn", "auto"];
	for (const [key, value] of Object.entries(change)) {
		if (s.phase === "play" && !later.includes(key)) refuse("RUNNING", "Стек и блайнды меняются до начала турнира.");
		if (key === "auto") s.rules.auto = value === true;
		else if (key === "from" && Number.isInteger(value) && ladder[value as number]) s.rules.from = value as number;
		else if (Object.hasOwn(choices, key) && within(choices[key as keyof typeof choices] as readonly number[], value)) Object.assign(s.rules, { [key]: value });
		else refuse("BAD_COMMAND", "Такого значения нет.");
	}
	if (s.rules.stack < blindsOf(s.rules.from).big * 20) refuse("SMALL_STACK", "Стартовый стек должен быть не меньше 20 больших блайндов.");
	if (s.phase === "setup") for (const c of s.chairs) if (c) c.stack = c.before = s.rules.stack;
	// The table that waited for the organizer goes on by itself from here.
	if (s.phase === "play" && s.rules.auto && s.hand?.stage === "done" && (s.pause ? s.pause.left : s.until) === null) wait(s, now, pauses.fold);
	return s;
}

export function start(state: State, now: number, chance: (max: number) => number, cards: readonly Card[]): State {
	if (state.phase !== "setup") return refuse("RUNNING", "Турнир уже начат.");
	if (rich(state).length < 2) refuse("FEW_PLAYERS", "За столом нужны хотя бы двое.");
	const s = copy(state);
	Object.assign(s, { phase: "play", started: now, finished: null, winner: null, reported: false, hands: 0, breaks: 0, closed: false, former: [], last: null, hand: null });
	s.clock = { spent: 0, since: now };
	s.tournaments++;
	note(s, now, "Турнир начался");
	// The first button goes by lot.
	const seats = rich(s).map((c) => c.seat);
	const button = seats[chance(seats.length)] as number;
	return dealNext(s, now, cards, button);
}
/** The chair after this one that has chips. */
const following = (seats: readonly number[], from: number) => seats.find((x) => x > from) ?? (seats[0] as number);
const preceding = (seats: readonly number[], from: number) => [...seats].reverse().find((x) => x < from) ?? (seats.at(-1) as number);
/**
 * The big blind always moves to the next player, so nobody pays it twice in a row and nobody is spared; the small
 * blind and the button follow it, and stay without an owner when that player has gone (the «dead button»).
 */
export function positions(last: State["last"], seats: readonly number[], first = 0): { button: number; small: number | null; big: number } {
	const sorted = [...seats].sort((a, b) => a - b);
	if (sorted.length === 2) {
		const big = last ? following(sorted, last.big) : following(sorted, first);
		const button = sorted.find((x) => x !== big) as number;
		return { button, small: button, big };
	}
	if (!last) {
		const small = following(sorted, first);
		return { button: first, small, big: following(sorted, small) };
	}
	const big = following(sorted, last.big);
	const small = sorted.includes(last.big) ? last.big : null;
	const old = last.small ?? preceding(sorted, last.big);
	// Somebody new sits where the button would go to the big blind itself.
	const button = old === big || old === last.big ? preceding(sorted.filter((x) => x !== big), last.big) : old;
	return { button, small, big };
}
function dealNext(s: State, now: number, cards: readonly Card[], first = 0): State {
	const players = rich(s);
	const place = positions(s.last, players.map((p) => p.seat), first);
	s.hands++;
	// Whoever has no chips keeps what they had in their last hand: two who leave in one hand are told apart by it.
	for (const c of s.chairs)
		if (c?.stack) {
			c.before = c.stack;
			c.dealt = s.hands;
		}
	const { small, big, ante } = blindsOf(levelAt(s, now));
	s.hand = deal({ n: s.hands, players, ...place, blinds: { small, big, ante }, deck: cards });
	s.last = place;
	return after(s, now);
}

// ---- the flow ----
/** Takes over what the hand has changed and sets the clock for what comes next. */
function after(s: State, now: number, same = false): State {
	const h = s.hand as Hand;
	for (const p of h.players) {
		const c = s.chairs[p.seat];
		if (c) c.stack = p.stack;
	}
	if (h.stage === "done") {
		for (const p of h.players) {
			const c = s.chairs[p.seat];
			if (!c) continue;
			if (p.won) {
				c.wins++;
				const combo = p.shown && comboName(h, p);
				note(s, now, `Раздача ${h.n}: ${c.name} забирает ${p.won.toLocaleString("ru-RU")}${combo ? ` · ${combo}` : ""}`);
			}
			if (!c.stack) {
				c.out = h.n;
				c.rebuy = "none";
			}
		}
		clear(s);
		const shown = h.players.filter((p) => p.state !== "fold").length > 1;
		wait(s, now, shown ? pauses.showdown : pauses.fold);
	} else if (h.stage === "runout") wait(s, now, pauses.card);
	else if (!same) wait(s, now, turnMs(s));
	return s;
}
function turnMs(s: State) {
	const c = s.hand?.turn === null || !s.hand ? null : s.chairs[s.hand.turn];
	return c?.away ? pauses.away : s.rules.turn * 1000 + (s.hand?.moves === 0 ? pauses.first : 0);
}
function wait(s: State, now: number, ms: number | null) {
	s.span = ms ?? 0;
	if (s.pause && s.pause.why !== "break") {
		s.pause.left = ms;
		return;
	}
	s.until = ms === null ? null : now + ms;
}
/** Between hands: a break, the next hand, a wait for those who may come back, or the end. */
function onward(s: State, now: number, cards?: readonly Card[]): State {
	const left = rich(s);
	if (left.length < 2) {
		const returning = s.chairs.some((c) => c && !c.stack && (c.rebuy === "asked" || (c.rebuy === "none" && rebuyLeft(s, now) > 0)));
		if (!returning || !left.length) return end(s, now, left[0]?.seat ?? null);
		s.hand = null;
		// Nobody plays, so the blinds do not grow. One who says nothing is waited for only so long.
		stop(s, now);
		wait(s, now, s.chairs.some((c) => c?.rebuy === "asked") ? null : Math.min(pauses.decide, rebuyLeft(s, now)));
		return s;
	}
	run(s, now);
	if (breaksDue(s, now) > s.breaks) {
		s.breaks = breaksDue(s, now);
		stop(s, now);
		s.hand = null;
		s.pause = { why: "break", left: null };
		note(s, now, `Перерыв ${s.rules.break} мин.`);
		wait(s, now, s.rules.break * 60_000);
		return s;
	}
	if (left.every(({ seat }) => s.chairs[seat]?.away)) {
		stop(s, now);
		s.hand = null;
		s.until = null;
		s.pause = { why: "empty", left: null };
		note(s, now, "За столом никто не отвечает: пауза");
		return s;
	}
	if (!cards) {
		// The hand is dealt by `tick`: it has the deck.
		wait(s, now, 0);
		return s;
	}
	return dealNext(s, now, cards);
}
function end(s: State, now: number, winner: number | null): State {
	stop(s, now);
	s.phase = "over";
	s.finished = now;
	s.winner = winner;
	s.pause = null;
	s.until = null;
	s.hand = s.hand?.stage === "done" ? s.hand : null;
	note(s, now, winner === null ? "Турнир закончен" : `Победа в турнире: ${s.chairs[winner]?.name}`);
	return s;
}
/** Whether the clock has something to do; `until` says when. */
export function tick(state: State, now: number, cards: readonly Card[]): State | undefined {
	if (state.phase !== "play" || state.until === null || now < state.until) return undefined;
	const s = copy(state);
	if (s.pause?.why === "break") return resume(s, now, cards);
	if (s.pause) return undefined;
	const h = s.hand;
	if (h?.stage === "bets" && h.turn !== null) {
		const chair = s.chairs[h.turn] as Chair;
		if (!chair.away) note(s, now, `${chair.name}: время вышло`);
		chair.away = true;
		s.hand = act(h, h.turn, options(h, h.turn)?.check ? { kind: "check" } : { kind: "fold" });
		return after(s, now);
	}
	if (h?.stage === "runout") {
		s.hand = next(h);
		return after(s, now);
	}
	if (h && !s.rules.auto && rich(s).length > 1) {
		// The organizer deals by hand.
		s.until = null;
		return s;
	}
	if (!h && rich(s).length < 2) for (const c of s.chairs) if (c && !c.stack && c.rebuy === "none") c.rebuy = "never";
	return onward(s, now, cards);
}
/** The organizer deals the next hand without waiting. */
export function dealNow(state: State, now: number, cards: readonly Card[]): State {
	if (state.phase !== "play" || state.pause || betting(state)) return refuse("RUNNING", "Раздача ещё идёт.");
	return onward(copy(state), now, cards);
}
export function move(state: State, seat: number, what: Move, now: number): State {
	if (state.pause) refuse("PAUSED", "Игра на паузе.");
	if (state.phase !== "play" || !state.hand || state.hand.stage !== "bets") return refuse("NO_HAND", "Сейчас нет раздачи.");
	const s = copy(state);
	s.hand = act(state.hand, seat, what);
	(s.chairs[seat] as Chair).away = false;
	return after(s, now);
}
/** «Я здесь»: the table waits for this player again. */
export function back(state: State, seat: number, now: number): State {
	const s = copy(state);
	const chair = s.chairs[seat];
	if (!chair?.away) return state;
	chair.away = false;
	if (s.pause?.why === "empty") {
		s.pause = null;
		run(s, now);
		return onward(s, now);
	}
	if (s.hand?.turn === seat && !s.pause) wait(s, now, turnMs(s));
	return s;
}
export function open(state: State, seat: number, now: number): State {
	const mine = dealtTo(state, seat);
	if (!state.hand || !mine) return refuse("NO_CARDS", "Показать карты можно после раздачи.");
	// Open cards are open: asking again does not hold the table.
	if (mine.shown) return state;
	const s = copy(state);
	s.hand = show(state.hand, seat);
	// Cards shown at the last moment would only flash before the next hand: the table looks at them first.
	if (s.until !== null && s.until - now < pauses.look) wait(s, now, pauses.look);
	return s;
}
export function pause(state: State, on: boolean, now: number, cards: readonly Card[]): State {
	if (state.phase !== "play") return refuse("NO_HAND", "Турнир ещё не начат.");
	if (on === (state.pause !== null)) return state;
	const s = copy(state);
	if (!on) return resume(s, now, cards);
	s.pause = { why: "organizer", left: s.until === null ? null : Math.max(0, s.until - now) };
	s.until = null;
	stop(s, now);
	note(s, now, "Пауза");
	return s;
}
function resume(s: State, now: number, cards: readonly Card[]): State {
	const was = s.pause;
	s.pause = null;
	// The organizer goes on: everybody gets their time again.
	if (was?.why === "empty") for (const c of s.chairs) if (c) c.away = false;
	run(s, now);
	note(s, now, was?.why === "break" ? "Перерыв закончен" : "Игра продолжается");
	if (s.hand === null) return onward(s, now, cards);
	// Whoever has to decide gets at least ten seconds; people come back to the table one by one.
	if (was?.left != null) {
		const { span } = s;
		s.until = now + (s.hand?.stage === "bets" ? Math.max(least, was.left) : was.left);
		s.span = Math.max(span, s.until - now);
	}
	return s;
}
/** The clock of the computer has been put back: what was to come in ten seconds still comes in ten seconds. */
export function shift(state: State, by: number): State {
	const s = copy(state);
	if (s.until !== null) s.until += by;
	if (s.clock.since !== null) s.clock.since += by;
	return s;
}
/** The program was closed or the computer slept: that time does not count, and the table waits for the organizer. */
export function wake(state: State, saved: number, now: number): State {
	if (state.phase !== "play") return state;
	const s = copy(state);
	const why = s.pause?.why;
	if (why && why !== "break") return state;
	if (why === "break") {
		s.until = now + Math.max(0, (s.until ?? saved) - saved);
		return s;
	}
	stop(s, Math.max(saved, s.clock.since ?? saved));
	s.pause = { why: "restart", left: s.until === null ? null : Math.max(0, s.until - saved) };
	s.until = null;
	note(s, now, "Игра восстановлена и стоит на паузе");
	return s;
}

// ---- new chips ----
export function ask(state: State, seat: number, yes: boolean, now: number): State {
	const chair = state.chairs[seat];
	if (!chair || chair.stack || (betting(state) && state.hand?.players.some((p) => p.seat === seat && p.state === "allin")))
		return refuse("HAS_CHIPS", "Докупиться можно, когда фишки закончились.");
	if (state.phase !== "play" || chair.rebuy === "never" || (yes && !rebuyLeft(state, now))) refuse("REBUYS_OVER", "Докупы закончились.");
	if (yes && chair.rebuy === "asked") return state;
	const s = copy(state);
	(s.chairs[seat] as Chair).rebuy = yes ? "asked" : "never";
	if (yes) note(s, now, `${chair.name} просит докуп`);
	return idle(s) ? onward(s, now) : s;
}
/** The table stands without a hand and without a pause: a decision may let it go on. */
const idle = (s: State) => s.phase === "play" && !s.pause && s.hand === null;
export function answer(state: State, seat: number, yes: boolean, now: number): State {
	if (state.chairs[seat]?.rebuy !== "asked" || state.phase !== "play") return refuse("NOT_ASKED", "Этот игрок не просит докуп.");
	const s = copy(state);
	const chair = s.chairs[seat] as Chair;
	chair.rebuy = yes ? "none" : "never";
	if (yes) {
		chair.stack = chair.before = s.rules.stack;
		chair.out = null;
		chair.away = false;
	}
	note(s, now, yes ? `${chair.name} снова в игре: ${s.rules.stack.toLocaleString("ru-RU")}` : `${chair.name}: докуп отклонён`);
	return idle(s) ? onward(s, now) : s;
}
export function closeRebuys(state: State, now: number): State {
	if (state.phase !== "play" || !rebuyLeft(state, now)) return refuse("REBUYS_OVER", "Докупы уже закончились.");
	const s = copy(state);
	s.closed = true;
	note(s, now, "Докупы закрыты");
	return idle(s) ? onward(s, now) : s;
}
/** The organizer ends the evening early: the richest player wins. */
export function stopNow(state: State, now: number): State {
	if (state.phase !== "play") return refuse("NO_HAND", "Турнир ещё не начат.");
	if (betting(state)) refuse("RUNNING", "Дождитесь конца раздачи.");
	const order = rich(state).sort((a, b) => b.stack - a.stack);
	if (order.length > 1 && order[0]?.stack === order[1]?.stack) refuse("EQUAL", "У первых двух игроков поровну фишек. Сыграйте ещё раздачу.");
	return end(copy(state), now, order[0]?.seat ?? null);
}
/** The organizer hides the picture of one chair from everybody. */
export function cover(state: State, seat: number, on: boolean): State {
	const chair = state.chairs[seat];
	if (!chair) return refuse("NO_CHAIR", "За этим местом никого нет.");
	const others = state.hidden.filter((id) => id !== chair.id);
	return { ...copy(state), hidden: on ? [...others, chair.id] : others };
}
export function again(state: State): State {
	if (state.phase === "play") return refuse("RUNNING", "Турнир ещё идёт.");
	const s = { ...initial(), move: state.move + 1, rules: state.rules, tournaments: state.tournaments, free: state.free, hidden: state.hidden, scene: state.scene, log: state.log };
	s.chairs = state.chairs.map((c) => (c && !c.gone ? { ...c, stack: s.rules.stack, before: s.rules.stack, away: false, rebuy: "none", out: null, dealt: 0, wins: 0 } : null));
	return s;
}
/** The places at the end: the winner, those who still have chips, then everybody in the order they left. */
export function places(s: State): (Person & { place: number; score: number; wins: number })[] {
	const seated = s.chairs.flatMap((c, seat) => (c ? [{ id: c.id, name: c.name, wins: c.wins, score: c.stack, out: c.stack ? Number.POSITIVE_INFINITY : (c.out ?? 0), before: c.stack || c.before, first: seat === s.winner }] : []));
	const former = s.former.map((f) => ({ id: f.id, name: f.name, wins: f.wins, score: 0, out: f.out, before: f.before, first: false }));
	const order = [...seated, ...former].sort((a, b) => Number(b.first) - Number(a.first) || (b.out === a.out ? b.before - a.before : b.out > a.out ? 1 : -1));
	return order.map(({ id, name, wins, score }, i) => ({ id, name, wins, score, place: i + 1 }));
}
const same = (a: unknown, b: unknown) => typeof a === typeof b && Array.isArray(a) === Array.isArray(b) && (a === null) === (b === null);
/** Whether `x` has everything the example has, each thing of the same kind; what may be empty is not looked at. */
const like = (x: unknown, example: object): boolean =>
	typeof x === "object" && x !== null && Object.entries(example).every(([key, value]) => value === null || same((x as Record<string, unknown>)[key], value));
const chairLike = { id: "", name: "", stack: 0, before: 0, away: false, rebuy: "", gone: false, dealt: 0, wins: 0 };
const handLike = { n: 0, moves: 0, players: [], button: 0, big: 0, blinds: {}, deck: [], board: [], stage: "", toCall: 0, step: 0, pots: [] };
const playerLike = { seat: 0, cards: [], stack: 0, bet: 0, put: 0, state: "", acted: false, faced: 0, shown: false, won: 0 };
/** A saved game, or nothing when it is not one of this version. */
export function readState(json: string): State | undefined {
	try {
		const s = JSON.parse(json) as State;
		const whole = s?.v === 1 && like(s, initial()) && like(s.rules, usual) && like(s.clock, { spent: 0 }) && like(s.scene, initial().scene) &&
			s.chairs.length === chairsAtTable && s.chairs.every((c) => c === null || like(c, chairLike)) && s.log.every((line) => like(line, { at: 0, text: "" })) &&
			(s.hand === null || (like(s.hand, handLike) && s.hand.players.every((p) => like(p, playerLike))));
		return whole ? s : undefined;
	} catch {
		return undefined;
	}
}

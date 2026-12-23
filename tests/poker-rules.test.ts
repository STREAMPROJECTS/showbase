import { randomInt } from "node:crypto";
import { expect, test } from "vitest";
import { best, compare, deck, holding, nameOf, shuffle } from "../games/poker/cards.js";
import { act, deal, type Hand, leave, type Move, next, options, pots, show } from "../games/poker/hand.js";
import type { Card } from "../games/poker/public/table.js";
import {
	again, answer, ask, back, closeRebuys, cover, dealNow, dealtTo, initial, isHidden, levelAt, move, open, pause, pauses, places, positions, readState, setRules, shift, sit,
	start, type State, stopNow, tick, up, wake,
} from "../games/poker/rules.js";

const cards = (text: string) => text.split(" ") as Card[];
const worth = (text: string) => best(cards(text)).worth;

test("every one of the 2 598 960 five-card hands gets its combination", () => {
	// The known numbers of poker hands: a wrong rule for any combination changes them.
	const found = Array<number>(9).fill(0);
	const rank = deck.map((c) => "23456789TJQKA".indexOf(c[0] as string));
	const suit = deck.map((c) => c[1]);
	// The same counting, by hand and quickly; every 97th hand is given to the real function as well.
	let n = 0;
	for (let a = 0; a < 48; a++) for (let b = a + 1; b < 49; b++) for (let c = b + 1; c < 50; c++) for (let d = c + 1; d < 51; d++) for (let e = d + 1; e < 52; e++) {
		if (n++ % 97) continue;
		const hand = [a, b, c, d, e];
		const times = [...new Set(hand.map((x) => rank[x]))].map((r) => hand.filter((x) => rank[x] === r).length).sort((x, y) => y - x).join("");
		const flush = hand.every((x) => suit[x] === suit[a]);
		const line = [...new Set(hand.map((x) => rank[x] as number))].sort((x, y) => x - y).join();
		const straight = times === "11111" && ("0,1,2,3,4,5,6,7,8,9,10,11,12".includes(line) || line === "0,1,2,3,12");
		const kind = straight && flush ? 8 : times === "41" ? 7 : times === "32" ? 6 : flush ? 5 : straight ? 4 : times === "311" ? 3 : times === "221" ? 2 : times === "2111" ? 1 : 0;
		expect(best(hand.map((x) => deck[x] as Card)).worth[0]).toBe(kind);
		found[kind] = (found[kind] ?? 0) + 1;
	}
	expect(n).toBe(2_598_960);
	expect(found.every((x, kind) => kind === 8 || x > 0)).toBe(true);
});

test("equal combinations are decided by their ranks and then by the other cards", () => {
	expect(compare(worth("As 2d 3c 4h 5s"), worth("2s 3d 4c 5h 6s"))).toBeLessThan(0);
	expect(compare(worth("Ah Kd Qc Js Td 2c 3c"), worth("Kh Qd Jc Ts 9d 2c 3c"))).toBeGreaterThan(0);
	// Two trips: the higher three and the lower pair.
	expect(worth("9s 9d 9c 5h 5s 5d 2c")).toEqual([6, 9, 5]);
	expect(worth("As Ad Kc Kh Qs Qd Jc")).toEqual([2, 14, 13, 12]);
	expect(compare(worth("8s 8d 8c 8h Ks 2d 3c"), worth("8s 8d 8c 8h Qs Jd 3c"))).toBeGreaterThan(0);
	expect(compare(worth("Ts Js Qs Ks As 2c 3d"), worth("Ts Js Qs Ks As 7h 7d"))).toBe(0);
	expect(worth("As 2s 3s 4s 5s Kd Kc")).toEqual([8, 5]);
	expect(compare(worth("Ah 9h 7h 4h 2h Kd Kc"), worth("Ah 9h 7h 3h 2h Kd Kc"))).toBeGreaterThan(0);
});
test("the combinations have their Russian names", () => {
	expect(nameOf(worth("Ts Js Qs Ks As"))).toBe("Роял-флеш");
	expect(nameOf(worth("Qs Qd Qc 7h 7s"))).toBe("Фулл-хаус: дамы и семёрки");
	expect(nameOf(worth("5s 4d 3c 2h As"))).toBe("Стрит до пятёрки");
	expect(nameOf(worth("9s 9d 9c 9h As"))).toBe("Каре девяток");
	expect(holding(cards("As Ad"), [])).toBe("Пара тузов");
	expect(holding(cards("As Kd"), cards("Kc 2h 7s"))).toBe("Пара королей");
	expect(holding(cards("9s Kd"), [])).toBe("Старшая карта: король");
});
test("a shuffled deck has every card once and every place is possible", () => {
	const seen = new Set<string>();
	for (let i = 0; i < 400; i++) {
		const mixed = shuffle(randomInt);
		expect(new Set(mixed).size).toBe(52);
		seen.add(mixed[0] as string);
	}
	expect(seen.size).toBeGreaterThan(45);
});

// ---- one hand ----
/** The players' cards and the board are laid out; the cards that are burnt are taken from the rest. */
function stacked(order: number[], holes: Record<number, string>, board: string): Card[] {
	const [first, second] = [0, 1].map((n) => order.map((seat) => cards(holes[seat] as string)[n] as Card)) as [Card[], Card[]];
	const b = cards(board);
	const used = new Set([...first, ...second, ...b]);
	const rest = deck.filter((c) => !used.has(c));
	const line = [...first, ...second, rest[0], b[0], b[1], b[2], rest[1], b[3], rest[2], b[4], ...rest.slice(3)] as Card[];
	return line.reverse();
}
function table(stacks: number[], o: { button?: number; small?: number | null; big?: number; ante?: number; bb?: number; holes?: Record<number, string>; board?: string } = {}) {
	const bb = o.bb ?? 100;
	const button = o.button ?? 0;
	const two = stacks.length === 2;
	const small = o.small === undefined ? (two ? button : (button + 1) % stacks.length) : o.small;
	const big = o.big ?? (two ? (button + 1) % 2 : (button + 2) % stacks.length);
	const order = stacks.map((_, i) => (button + 1 + i) % stacks.length);
	return deal({
		n: 1, players: stacks.map((stack, seat) => ({ seat, stack })), button, small, big, blinds: { small: bb / 2, big: bb, ante: o.ante ?? 0 },
		deck: o.holes ? stacked(order, o.holes, o.board ?? "2c 7d 9h Js 3c") : shuffle(randomInt),
	});
}
const chipsIn = (h: Hand) => h.players.reduce((sum, p) => sum + p.stack + (h.stage === "done" ? 0 : p.put), 0);
const play = (h: Hand, ...moves: (Move | "fold" | "check" | "call" | number)[]) =>
	moves.reduce<Hand>((at, m) => act(at, at.turn as number, typeof m === "number" ? { kind: "raise", to: m } : typeof m === "string" ? { kind: m } : m), h);
const player = (h: Hand, seat: number) => h.players.find((p) => p.seat === seat) as Hand["players"][number];
const runOut = (hand: Hand) => {
	let h = hand;
	while (h.stage === "runout") h = next(h);
	return h;
};

test("heads-up the button pays the small blind, speaks first before the flop and last after it", () => {
	let h = table([1000, 1000]);
	expect([h.button, h.small, h.big, h.turn]).toEqual([0, 0, 1, 0]);
	h = play(h, "call", "check");
	expect([h.street, h.turn]).toEqual(["flop", 1]);
});
test("the big blind may raise after everybody has called, and a street ends when all have answered", () => {
	let h = table([1000, 1000, 1000]);
	h = play(h, "call", "call");
	expect([h.street, h.turn, options(h, 2)?.check]).toEqual(["preflop", 2, true]);
	h = play(h, 300, "call");
	expect(h.turn).toBe(1);
	h = play(h, "fold");
	expect([h.street, h.turn]).toEqual(["flop", 2]);
});
test("the smallest raise repeats the last one", () => {
	let h = table([5000, 5000, 5000]);
	expect(options(h, 0)?.raise).toEqual({ min: 200, max: 5000 });
	h = play(h, 250);
	expect(options(h, 1)?.raise?.min).toBe(400);
	expect(() => play(h, 399)).toThrow();
	h = play(h, 700);
	expect(options(h, 2)?.raise?.min).toBe(1150);
});
test("a short all-in does not let those who have spoken raise again, several of them together do", () => {
	// 0 raises to 300, 1 is all-in for 400: a raise of 100 only.
	let h = play(table([5000, 400, 5000]), 300, 400, "call");
	expect([h.turn, options(h, 0)?.raise, options(h, 0)?.call]).toEqual([0, null, 100]);
	h = play(h, "call");
	expect(h.street).toBe("flop");
	// 300, then all-in 400 and all-in 550: together 250 above the 300, more than the last raise of 200.
	h = play(table([5000, 400, 550, 5000], { button: 3, small: 1, big: 2 }), "call", 300, 400, 550);
	expect(options(h, h.turn as number)?.raise).not.toBeNull();
});
test("a full blind is asked of the others when the big blind has fewer chips", () => {
	const h = table([1000, 1000, 30]);
	expect([player(h, 2).state, options(h, 0)?.call, options(h, 0)?.raise?.min]).toEqual(["allin", 100, 200]);
});
test("who already covers everybody that is all-in has nothing to decide", () => {
	// The old table asked the small blind here and folded the winner when the time was over.
	const h = table([1000, 40]);
	expect([h.stage, h.turn, h.refund]).toEqual(["runout", null, { seat: 0, amount: 10 }]);
	const done = runOut(h);
	expect(done.stage).toBe("done");
	expect(chipsIn(done)).toBe(1040);
	expect(done.pots.map((p) => p.amount)).toEqual([80]);
});
test("a call against an all-in costs only what can be won", () => {
	let h = table([1000, 1000, 60]);
	h = play(h, "fold");
	// The small blind has 50 in; the big blind has all of 60 in.
	expect([h.turn, options(h, 1)]).toEqual([1, { check: false, call: 10, raise: null }]);
	h = play(h, "call");
	expect(h.stage).toBe("runout");
	expect(h.players.filter((p) => p.shown).map((p) => p.seat)).toEqual([1, 2]);
});

const royals = { 0: "As Ah", 1: "Ks Kh", 2: "Qs Qh", 3: "8s 8d" };
test("every level of all-in chips has its own pot", () => {
	const h = runOut(play(table([100, 200, 300, 1000], { button: 3, small: 0, big: 1, holes: royals, bb: 20 }), 300, 1000, "call", "call"));
	expect(h.pots).toEqual([
		{ amount: 400, seats: [0, 1, 2, 3], winners: [0] },
		{ amount: 300, seats: [1, 2, 3], winners: [1] },
		{ amount: 200, seats: [2, 3], winners: [2] },
	]);
	expect(h.players.map((p) => p.stack)).toEqual([400, 300, 200, 700]);
	expect(h.refund).toEqual({ seat: 3, amount: 700 });
});
test("chips of those who left above everybody else stay in the last pot: the table never hangs", () => {
	// 2 and 3 have 1000 each in, then both leave; 0 and 1 are all-in for less. The old table refused this for ever.
	let h = play(table([100, 200, 3000, 3000], { button: 3, small: 0, big: 1, holes: royals, bb: 20 }), 1000, 1000 + 980, "call", "call");
	h = play(h, "call");
	expect(h.street).toBe("flop");
	h = leave(leave(h, 2), 3);
	h = runOut(h);
	expect(h.stage).toBe("done");
	expect(h.pots.map((p) => p.amount)).toEqual([400, 1980 * 2 - 200 + 100]);
	expect(h.pots.map((p) => p.winners)).toEqual([[0], [1]]);
	expect(chipsIn(h)).toBe(6300);
});
test("an uncalled bet comes back and a win without a fight opens nothing", () => {
	const h = play(table([1000, 1000, 1000], { ante: 10 }), 600, "fold", "fold");
	expect([h.stage, h.refund, h.pots[0]?.amount]).toEqual(["done", { seat: 0, amount: 500 }, 280]);
	expect(h.players.some((p) => p.shown)).toBe(false);
	expect(show(h, 0).players.map((p) => p.shown)).toEqual([true, false, false]);
	expect(player(h, 0).stack).toBe(1000 - 110 + 280);
});
test("an odd chip goes to the first winner after the button", () => {
	const board = "Ts Js Qs Ks As";
	const holes = { 0: "2c 3d", 1: "4c 5d", 2: "6c 7d" };
	const h = play(table([1000, 1000, 1000], { bb: 10, holes, board }), "call", "fold", "check", "check", "check", "check", "check", "check", "check");
	expect([h.stage, h.pots[0]?.amount, player(h, 2).won, player(h, 0).won]).toEqual(["done", 25, 13, 12]);
});
test("the last to bet shows first, a beaten hand stays closed, a better one opens", () => {
	const quiet = ["check", "check"] as const;
	const base = (holes: Record<number, string>) => play(table([1000, 1000], { holes }), "call", "check", ...quiet, ...quiet);
	// 1 speaks first after the flop. It bets with the better hand: the caller keeps a losing hand closed.
	let h = play(base({ 0: "Ks 4d", 1: "Ah Ad" }), 100, "call");
	expect(h.players.map((p) => p.shown)).toEqual([false, true]);
	h = play(base({ 0: "Ah Ad", 1: "Ks 4d" }), 100, "call");
	expect(h.players.map((p) => p.shown)).toEqual([true, true]);
	// Nobody bet: the first after the button shows first.
	h = play(base({ 0: "Ks 4d", 1: "Ah Ad" }), ...quiet);
	expect(h.players.map((p) => p.shown)).toEqual([false, true]);
});
test("with an all-in all hands are open before the rest of the board comes", () => {
	let h = play(table([500, 1000], { holes: { 0: "As Ah", 1: "Ks Kh" } }), 500, "call");
	expect([h.stage, h.board.length, h.players.every((p) => p.shown)]).toEqual(["runout", 0, true]);
	const seen: number[] = [];
	for (; h.stage === "runout"; h = next(h)) seen.push(h.board.length);
	expect(seen).toEqual([0, 3, 4, 5]);
	expect(h.players.map((p) => p.stack)).toEqual([1000, 500]);
});
test("folding out of turn does not steal the turn, and leaves nobody to decide against himself", () => {
	const h = table([1000, 1000, 1000]);
	expect(leave(h, 1).turn).toBe(0);
	const last = leave(leave(h, 1), 0);
	expect([last.stage, last.pots[0]?.winners]).toEqual(["done", [2]]);
	// 0 is all-in for 100, 1 has to decide only because 2 is still there.
	let g = play(table([100, 1000, 1000], { bb: 20 }), 100, "call");
	expect(g.turn).toBe(2);
	g = leave(g, 2);
	expect(g.stage).toBe("runout");
});
test("thousands of random hands: no chip appears or is lost and every hand ends", () => {
	for (let game = 0; game < 4000; game++) {
		const n = 2 + randomInt(7);
		const stacks = Array.from({ length: n }, () => 1 + randomInt(randomInt(3) ? 3000 : 250));
		const total = stacks.reduce((a, b) => a + b, 0);
		let h = table(stacks, { button: randomInt(n), ante: randomInt(2) * 10, ...(n > 2 && !randomInt(4) ? { small: null } : {}) });
		for (let step = 0; h.stage !== "done"; step++) {
			if (step > 300) throw Error("A hand that does not end");
			expect(chipsIn(h)).toBe(total);
			if (h.stage === "runout") {
				h = !randomInt(30) ? leave(h, randomInt(n)) : next(h);
				continue;
			}
			const seat = h.turn as number;
			const can = options(h, seat);
			if (!can) throw Error("A turn without options");
			if (!randomInt(25)) {
				h = leave(h, randomInt(n));
				continue;
			}
			const pick = randomInt(10);
			if (pick < 2 && can.raise) h = act(h, seat, { kind: "raise", to: randomInt(3) ? can.raise.min : can.raise.min + randomInt(can.raise.max - can.raise.min + 1) });
			else if (pick === 2 && !can.check) h = act(h, seat, { kind: "fold" });
			else h = act(h, seat, { kind: can.check ? "check" : "call" });
		}
		expect(chipsIn(h)).toBe(total);
		expect(h.players.every((p) => p.stack >= 0 && p.bet === 0)).toBe(true);
		expect(h.pots.every((p) => p.winners.length > 0)).toBe(true);
		expect(h.pots.reduce((sum, p) => sum + p.amount, 0)).toBe(h.players.reduce((sum, p) => sum + p.won, 0));
		expect(pots(h).reduce((sum, p) => sum + p.amount, 0)).toBe(h.players.reduce((sum, p) => sum + p.put, 0));
	}
});

// ---- the button and the blinds ----
test("nobody pays the big blind twice in a row or is spared when a player drops out", () => {
	// 0 button, 1 small, 2 big; the big blind busts.
	expect(positions({ button: 0, small: 1, big: 2 }, [0, 1, 3])).toEqual({ button: 1, small: null, big: 3 });
	// The small blind busts: the button stands at the empty chair.
	expect(positions({ button: 0, small: 1, big: 2 }, [0, 2, 3])).toEqual({ button: 1, small: 2, big: 3 });
	// Three become two, and the button is the one who left: the last big blind now pays the small one.
	expect(positions({ button: 0, small: 1, big: 2 }, [1, 2])).toEqual({ button: 2, small: 2, big: 1 });
	expect(positions({ button: 0, small: 1, big: 2 }, [0, 1])).toEqual({ button: 1, small: 1, big: 0 });
	// Two become three: a new player on either side.
	expect(positions({ button: 0, small: 0, big: 1 }, [0, 1, 2])).toEqual({ button: 0, small: 1, big: 2 });
	expect(positions({ button: 0, small: 0, big: 2 }, [0, 1, 2])).toEqual({ button: 1, small: 2, big: 0 });
});
test("in random tournaments the big blind goes round the table one by one", () => {
	for (let game = 0; game < 300; game++) {
		let seats = Array.from({ length: 8 }, (_, i) => i).filter(() => randomInt(4) > 0);
		if (seats.length < 2) continue;
		let last = positions(null, seats, seats[randomInt(seats.length)]);
		for (let hand = 0; hand < 60 && seats.length > 1; hand++) {
			const before = last.big;
			const was = seats;
			const lost = was[randomInt(was.length)];
			if (!randomInt(4) && seats.length > 2) seats = seats.filter((s) => s !== lost);
			const free = Array.from({ length: 8 }, (_, i) => i).filter((i) => !seats.includes(i));
			if (!randomInt(12) && free.length) seats = [...seats, free[randomInt(free.length)] as number].sort((a, b) => a - b);
			last = positions(last, seats);
			const expected = seats.find((s) => s > before) ?? seats[0];
			expect(last.big).toBe(expected);
			expect(last.small === last.big || last.button === last.big).toBe(false);
			if (last.small !== null) expect(seats).toContain(last.small);
			if (seats.length === 2) expect(last.button).toBe(last.small);
			else if (last.small !== null) expect(last.button).not.toBe(last.small);
		}
	}
});

// ---- the tournament ----
const none = () => 0;
const cardsNow = () => shuffle(randomInt);
function seated(n: number, change: Record<string, unknown> = {}): State {
	let s = initial();
	for (let i = 0; i < n; i++) s = sit(s, i, { id: `p${i}`, name: `Игрок ${i}` }, 0);
	return setRules(s, change, 0);
}
const names = (s: State) => s.chairs.map((c) => c?.stack ?? null);
/** Lets the clock run until this holds. */
function until(s: State, now: { t: number }, done: (s: State) => boolean, deckOf = cardsNow): State {
	let at = s;
	for (let i = 0; !done(at); i++) {
		if (i > 5000 || at.until === null) throw Error("The table stands still");
		now.t = Math.max(now.t, at.until);
		at = tick(at, now.t, deckOf()) ?? at;
	}
	return at;
}

test("a tournament is played to its winner, whatever the players do", () => {
	for (let round = 0; round < 14; round++) {
		const now = { t: 1000 };
		const s = start(seated(2 + (round % 7), { level: 3, rebuys: 0 }), now.t, randomInt, cardsNow());
		const total = names(s).length && s.chairs.filter(Boolean).length * 10_000;
		let over = s;
		for (let i = 0; over.phase !== "over"; i++) {
			if (i > 20_000) throw Error("A tournament without an end");
			const turn = over.hand?.stage === "bets" ? over.hand.turn : null;
			const can = over.hand && turn !== null && !over.pause && randomInt(8) ? options(over.hand, turn) : null;
			now.t += 900 + randomInt(9000);
			if (can && turn !== null) {
				const pick = randomInt(12);
				over = move(over, turn, pick < 2 && can.raise ? { kind: "raise", to: pick ? can.raise.min : can.raise.max } : can.check ? { kind: "check" } : pick < 5 ? { kind: "fold" } : { kind: "call" }, now.t);
			} else if (over.pause?.why === "empty") over = back(over, over.chairs.findIndex((c) => c?.away && c.stack > 0), now.t);
			else {
				if (over.until === null) throw Error("The table stands still");
				now.t = Math.max(now.t, over.until);
				over = tick(over, now.t, cardsNow()) ?? over;
			}
		}
		expect(over.chairs.reduce((sum, c) => sum + (c?.stack ?? 0), 0)).toBe(total);
		expect(over.chairs[over.winner as number]?.stack).toBe(total);
		const order = places(over);
		expect(order.map((p) => p.place)).toEqual(order.map((_, i) => i + 1));
		expect(order[0]?.id).toBe(over.chairs[over.winner as number]?.id);
	}
});
test("who does not answer is folded or checked, and is waited for again after coming back", () => {
	const now = { t: 0 };
	let s = start(seated(3), 0, none, cardsNow());
	const first = s.hand?.turn as number;
	now.t = s.until as number;
	expect(tick(s, now.t - 1, cardsNow())).toBeUndefined();
	s = tick(s, now.t, cardsNow()) as State;
	expect([s.chairs[first]?.away, s.hand?.players.find((p) => p.seat === first)?.state]).toEqual([true, "fold"]);
	s = back(s, first, now.t);
	expect(s.chairs[first]?.away).toBe(false);
});
test("blinds grow by the clock of play, which stands during a pause; a break comes after five levels", () => {
	const now = { t: 0 };
	let s = start(seated(4, { level: 3, stack: 50_000 }), 0, none, cardsNow());
	const minute = 60_000;
	expect(levelAt(s, 3 * minute)).toBe(1);
	s = pause(s, true, minute, cardsNow());
	expect(() => move(s, s.hand?.turn as number, { kind: "fold" }, minute)).toThrow("паузе");
	expect(levelAt(s, 100 * minute)).toBe(0);
	expect(tick(s, 100 * minute, cardsNow())).toBeUndefined();
	s = pause(s, false, 100 * minute, cardsNow());
	expect(s.until).toBeGreaterThanOrEqual(100 * minute + 10_000);
	now.t = 100 * minute;
	// Somebody is always there: an empty table would stop.
	for (; s.pause === null; s = back(until(s, now, (x) => x.pause !== null || x.chairs[0]?.away === true), 0, now.t));
	expect([s.pause?.why, levelAt(s, now.t), s.until]).toEqual(["break", 5, now.t + 7 * minute]);
	s = until(s, now, (x) => x.pause === null);
	expect(s.hand?.blinds).toEqual({ small: 300, big: 600, ante: 60 });
	expect(levelAt(s, now.t)).toBe(5);
});
test("an empty table stops by itself and goes on when somebody is back", () => {
	const now = { t: 0 };
	let s = until(start(seated(3, { level: 0 }), 0, none, cardsNow()), now, (x) => x.pause !== null);
	expect([s.pause?.why, s.until, s.hands]).toEqual(["empty", null, 2]);
	s = back(s, 1, now.t + 60_000);
	expect([s.pause, s.until]).toEqual([null, now.t + 60_000]);
	expect(until(s, now, (x) => x.hand !== null).hands).toBe(3);
});
/** Two players put everything in and the chair `loser` has the worse hand. */
function bust(s: State, now: { t: number }, loser: number): State {
	const h = s.hand as Hand;
	const order = [...h.players].sort((a, b) => ((a.seat - h.button - 1 + 32) % 32) - ((b.seat - h.button - 1 + 32) % 32)).map((p) => p.seat);
	const holes = Object.fromEntries(order.map((seat, i) => [seat, seat === loser ? "2h 3d" : ["As Ah", "Ks Kh", "Qs Qh"][i] as string]));
	const laid = deal({ n: h.n, players: h.players.map((p) => ({ seat: p.seat, stack: p.stack + p.put })), button: h.button, small: h.small, big: h.big, blinds: h.blinds, deck: stacked(order, holes, "8c 9d Tc Js 4c") });
	let at: State = { ...s, hand: laid };
	while (at.hand?.stage === "bets") {
		const seat = at.hand.turn as number;
		const can = options(at.hand, seat);
		at = move(at, seat, can?.raise ? { kind: "raise", to: can.raise.max } : { kind: "call" }, now.t);
	}
	return until(at, now, (x) => x.hand?.stage === "done");
}
test("without chips a player may come back while the time for it lasts; the organizer gives them", () => {
	const now = { t: 0 };
	let s = bust(start(seated(2), 0, none, cardsNow()), now, 1);
	expect(names(s).slice(0, 2)).toEqual([20_000, 0]);
	// One player has all the chips, but the other may still come back: the table waits.
	s = until(s, now, (x) => x.hand === null);
	expect(s.phase).toBe("play");
	expect(() => ask(s, 0, true, now.t)).toThrow();
	s = ask(s, 1, true, now.t);
	expect(s.until).toBeNull();
	s = until(answer(s, 1, true, now.t), now, (x) => x.hand !== null);
	expect(names(s).reduce<number>((a, b) => a + (b ?? 0), 0) + (s.hand?.players.reduce((a, p) => a + p.put, 0) ?? 0)).toBe(30_000);
	// The second time nobody wants to: the table does not wait out the hour.
	s = until(bust(s, now, 1), now, (x) => x.hand === null);
	s = ask(s, 1, false, now.t);
	expect([s.phase, s.winner]).toEqual(["over", 0]);
});
test("the tournament ends by itself when the time for new chips is over, or when the organizer closes it", () => {
	const now = { t: 0 };
	const waiting = until(bust(start(seated(2), 0, none, cardsNow()), now, 0), now, (x) => x.hand === null);
	expect(until(waiting, { t: now.t }, (x) => x.phase === "over").winner).toBe(1);
	expect(closeRebuys(waiting, now.t).phase).toBe("over");
	// Asked in time: the answer is still awaited after the time is over.
	const asked = ask(waiting, 0, true, now.t);
	expect(answer(asked, 0, true, now.t + 9e6).chairs[0]?.stack).toBe(10_000);
	expect(answer(asked, 0, false, now.t + 9e6).phase).toBe("over");
});
test("somebody new sits down while the return is open, and somebody leaves in the middle of a hand", () => {
	const now = { t: 0 };
	let s = start(seated(3), 0, none, cardsNow());
	const cardsBefore = s.hand?.players.length;
	s = sit(s, 5, { id: "new", name: "Новый" }, 10);
	expect(s.hand?.players.length).toBe(cardsBefore);
	const turn = s.hand?.turn as number;
	s = up(s, turn, 20);
	expect([s.chairs[turn]?.gone, s.hand?.turn === turn]).toEqual([true, false]);
	s = until(s, now, (x) => x.hands === 2);
	expect([s.chairs[turn], s.hand?.players.some((p) => p.seat === 5)]).toEqual([null, true]);
	expect(s.former.map((f) => f.id)).toEqual([`p${turn}`]);
	expect(() => sit(closeRebuys(s, now.t), 7, { id: "late", name: "Поздно" }, now.t)).toThrow("не садятся");
});
test("a closed program costs the players nothing: the clock stands and the table waits", () => {
	const s = start(seated(3), 0, none, cardsNow());
	const awake = wake(s, 20_000, 9_000_000);
	expect([awake.pause?.why, awake.until, levelAt(awake, 99_000_000)]).toEqual(["restart", null, 0]);
	const on = pause(awake, false, 9_100_000, cardsNow());
	expect(on.hand?.turn).toBe(s.hand?.turn);
	expect(on.until).toBeGreaterThanOrEqual(9_110_000);
	expect(wake(initial(), 0, 5)).toEqual(initial());
});
test("leaving during a pause does not start the clock", () => {
	let s = pause(start(seated(4), 0, none, cardsNow()), true, 100, cardsNow());
	s = up(s, s.hand?.turn as number, 200);
	expect([s.until, s.pause?.why]).toEqual([null, "organizer"]);
	expect(pause(s, false, 300, cardsNow()).until).toBeGreaterThan(300);
});
test("cards shown at the last moment are looked at before the next hand", () => {
	let s = start(seated(2), 0, none, cardsNow());
	s = move(s, s.hand?.turn as number, { kind: "fold" }, 1000);
	expect(s.until).toBe(1000 + pauses.fold);
	s = open(s, 0, 1000 + pauses.fold - 100);
	expect(s.until).toBe(1000 + pauses.fold - 100 + pauses.look);
	// A second look does not hold the table longer than the first when there is time enough.
	expect(open(s, 1, 1000 + pauses.fold - 50).until).toBe(1000 + pauses.fold - 50 + pauses.look);
	expect(open(pause(s, true, 5000, cardsNow()), 1, 5000).pause?.left).toBeGreaterThan(0);
});
test("the organizer deals by hand, ends the evening early and starts a new one with the same people", () => {
	const now = { t: 0 };
	let s = start(seated(3, { auto: false }), 0, none, cardsNow());
	s = until(s, now, (x) => x.hand?.stage === "done");
	now.t = s.until as number;
	s = tick(s, now.t, cardsNow()) as State;
	expect([s.until, s.hand?.stage]).toEqual([null, "done"]);
	const more = dealNow(s, now.t, cardsNow());
	expect(more.hands).toBe(2);
	expect(() => stopNow(more, now.t)).toThrow("конца раздачи");
	const over = stopNow(s, now.t);
	expect([over.phase, over.winner]).toEqual(["over", s.chairs.findIndex((c) => (c?.stack ?? 0) > 10_000)]);
	const fresh = again(over);
	expect([fresh.phase, names(fresh).slice(0, 4)]).toEqual(["setup", [10_000, 10_000, 10_000, null]]);
	expect(() => setRules(seated(2), { stack: 5000, from: 4 }, 0)).toThrow("20 больших");
});

// ---- found by a review of the finished game ----
/** The hand is thrown away by everybody but one. */
const thrown = (s: State, now: number): State => {
	let at = s;
	while (at.hand?.stage === "bets") at = move(at, at.hand.turn as number, { kind: "fold" }, now);
	return at;
};
test("somebody new in a chair has nothing to do with the cards of the one before", () => {
	let s = thrown(start(seated(3), 0, none, cardsNow()), 1000);
	expect(dealtTo(s, 2)?.cards).toHaveLength(2);
	s = sit(up(s, 2, 1100), 2, { id: "new", name: "Новый" }, 1200);
	expect([dealtTo(s, 2), dealtTo(s, 1)?.seat]).toEqual([undefined, 1]);
	expect(() => open(s, 2, 1300)).toThrow("после раздачи");
	expect(s.hand?.players.find((p) => p.seat === 2)?.shown).toBe(false);
	s = until(s, { t: 1300 }, (x) => x.hands === 2);
	expect(dealtTo(s, 2)?.cards).toHaveLength(2);
	expect(dealtTo(again(stopNow({ ...s, hand: null, chairs: s.chairs.map((c, i) => (c ? { ...c, stack: 1000 + i } : null)) }, 9e5)), 2)).toBeUndefined();
});
test("showing open cards again does not hold the table", () => {
	let s = open(thrown(start(seated(3), 0, none, cardsNow()), 1000), 1, 2000);
	const wait = s.until;
	for (let at = 2500; at < 6000; at += 500) s = open(s, 1, at);
	expect(s.until).toBe(wait);
});
test("the places stay as they were when the tournament goes on after two have left in one hand", () => {
	const now = { t: 0 };
	let s = seated(4, { rebuys: 0 });
	s = { ...s, chairs: s.chairs.map((c, i) => c && { ...c, stack: [500, 3000, 20_000, 9000][i] as number }) };
	s = start(s, 0, none, cardsNow());
	const h = s.hand as Hand;
	const order = [...h.players].sort((a, b) => ((a.seat - h.button + 31) % 32) - ((b.seat - h.button + 31) % 32)).map((p) => p.seat);
	const laid = deal({
		n: h.n, players: h.players.map((p) => ({ seat: p.seat, stack: p.stack + p.put })), button: h.button, small: h.small, big: h.big, blinds: h.blinds,
		deck: stacked(order, { 0: "2h 3d", 1: "2c 3s", 2: "As Ah", 3: "Ks Kh" }, "8c 9d Tc Js 4c"),
	});
	s = { ...s, hand: laid };
	while (s.hand?.stage === "bets") {
		const seat = s.hand.turn as number, can = options(s.hand, seat);
		s = move(s, seat, seat === 3 ? { kind: "fold" } : seat === 2 || !can?.raise ? { kind: can?.check ? "check" : "call" } : { kind: "raise", to: can.raise.max }, 0);
	}
	s = until(s, now, (x) => x.hand?.stage === "done");
	expect([names(s)[0], names(s)[1]]).toEqual([0, 0]);
	const last = () => places(s).slice(-2).map((p) => p.id);
	expect(last()).toEqual(["p1", "p0"]);
	s = until(s, now, (x) => x.hands === 3);
	expect(last()).toEqual(["p1", "p0"]);
	// Going away with chips is better than having lost them in the hand before.
	s = up(until(s, now, (x) => x.hand?.stage === "done"), 3, now.t);
	expect(places({ ...s, phase: "over" }).map((p) => p.id).slice(1)).toEqual(["p3", "p1", "p0"]);
});
test("the table goes on by itself as soon as the organizer lets it", () => {
	const now = { t: 0 };
	let s = until(start(seated(3, { auto: false }), 0, none, cardsNow()), now, (x) => x.hand?.stage === "done");
	s = tick(s, s.until as number, cardsNow()) as State;
	expect(s.until).toBeNull();
	const paused = setRules(pause(s, true, 50_000, cardsNow()), { auto: true }, 60_000);
	expect(paused.until).toBeNull();
	expect(pause(paused, false, 70_000, cardsNow()).until).toBe(70_000 + pauses.fold);
	s = setRules(s, { auto: true }, 50_000);
	expect(s.until).toBe(50_000 + pauses.fold);
	expect(until(s, now, (x) => x.hands === 2).hand?.stage).toBe("bets");
});
test("those who have left after the end are not dealt into the next tournament", () => {
	const now = { t: 0 };
	let s = until(start(seated(3), 0, none, cardsNow()), now, (x) => x.hand?.stage === "done");
	s = up(stopNow(s, now.t), 1, now.t);
	expect(places(s)).toHaveLength(3);
	expect(names(again(s)).slice(0, 3)).toEqual([10_000, null, 10_000]);
});
test("a hidden camera stays hidden when its owner changes chairs", () => {
	let s = cover(seated(3), 1, true);
	expect(isHidden(s, 1)).toBe(true);
	s = sit(up(s, 1, 0), 5, { id: "p1", name: "Игрок 1" }, 0);
	expect([isHidden(s, 1), isHidden(s, 5)]).toEqual([false, true]);
	expect(isHidden(cover(s, 5, false), 5)).toBe(false);
});
test("leaving during an all-in before the flop is written down in words", () => {
	let s = start(seated(2), 0, none, cardsNow());
	const first = s.hand?.turn as number;
	s = move(s, first, { kind: "raise", to: options(s.hand as Hand, first)?.raise?.max as number }, 100);
	s = move(s, s.hand?.turn as number, { kind: "call" }, 200);
	expect([s.hand?.stage, s.hand?.board.length]).toEqual(["runout", 0]);
	s = up(s, first, 300);
	expect(s.hand?.stage).toBe("done");
	expect(s.log.map((line) => line.text).join()).not.toContain("undefined");
	expect(s.log.at(-1)?.text).toMatch(/забирает 20.000$/);
});
test("a press on its way still counts when somebody else leaves the table", () => {
	const s = start(seated(4), 0, none, cardsNow());
	const turn = s.hand?.turn as number;
	const other = s.hand?.players.find((p) => p.seat !== turn && p.state === "in")?.seat as number;
	const next = up(s, other, 100);
	expect([next.hand?.moves, next.hand?.turn, next.until]).toEqual([s.hand?.moves, turn, s.until]);
	expect(next.hand?.players.find((p) => p.seat === other)?.state).toBe("fold");
	expect(up(s, turn, 100).hand?.moves).toBeGreaterThan(s.hand?.moves as number);
});
test("nobody plays while the last opponent decides: the blinds stand, and the wait has an end", () => {
	const now = { t: 0 };
	const s = until(bust(start(seated(2, { level: 3 }), 0, none, cardsNow()), now, 0), now, (x) => x.hand === null);
	expect([s.clock.since, s.until]).toEqual([null, now.t + pauses.decide]);
	expect(levelAt(s, now.t + 9e6)).toBe(0);
	// Whoever asks in time is answered whenever the organizer comes, and the clock goes on with the next hand.
	const later = now.t + 40 * 60_000;
	const on = until(answer(ask(s, 0, true, now.t + 1000), 0, true, later), { t: later }, (x) => x.hand !== null);
	expect([on.hand?.blinds.big, on.clock.since]).toEqual([100, later]);
	expect(tick(s, s.until as number, cardsNow())?.phase).toBe("over");
});
test("asking for new chips again changes nothing, and a refusal is final", () => {
	const now = { t: 0 };
	let s = bust(start(seated(3), 0, none, cardsNow()), now, 0);
	const poor = names(s).indexOf(0);
	s = ask(s, poor, true, now.t);
	expect(ask(s, poor, true, now.t)).toBe(s);
	s = answer(s, poor, false, now.t);
	expect(() => ask(s, poor, true, now.t)).toThrow("закончились");
});
test("a clock put back does not make anybody wait longer", () => {
	const s = start(seated(3), 5_000_000, none, cardsNow());
	const back = shift(s, -3_600_000);
	expect([back.until, back.clock.since]).toEqual([(s.until as number) - 3_600_000, 5_000_000 - 3_600_000]);
});
test("a saved game is taken whole or not at all", () => {
	const s = until(start(seated(3), 0, none, cardsNow()), { t: 0 }, (x) => x.hands === 2);
	expect(readState(JSON.stringify(s))).toEqual(s);
	expect(readState(JSON.stringify(initial()))).toEqual(initial());
	for (const spoil of [{ v: 2 }, { rules: undefined }, { rules: {} }, { clock: null }, { log: "" }, { log: [1] }, { chairs: [] }, { chairs: Array(8).fill({}) }, { hand: {} }, { hand: { ...s.hand, players: [{}] } }, { hidden: 1 }])
		expect([spoil, readState(JSON.stringify({ ...s, ...spoil }))]).toEqual([spoil, undefined]);
	expect(readState("{")).toBeUndefined();
});

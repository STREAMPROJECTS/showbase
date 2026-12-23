// One hand of no-limit hold'em: who may do what, the streets, the side pots and the showdown. Pure functions: a hand
// goes in, the next one comes out. The remaining deck is inside, so a hand never leaves the organizer's computer whole.
import { best, compare, nameOf } from "./cards.js";
import type { Card, Deed, Street } from "./public/table.js";

export class PokerError extends Error {
	constructor(readonly code: string, message: string) {
		super(message);
	}
}
export const refuse = (code: string, message: string): never => {
	throw new PokerError(code, message);
};

export interface Player {
	/** The chair at the table. */
	seat: number;
	cards: [Card, Card];
	/** Chips behind, not in the pot. */
	stack: number;
	/** On this street. */
	bet: number;
	/** In the whole hand, the ante too. */
	put: number;
	state: "in" | "allin" | "fold";
	/** Has had a say since the last full raise. */
	acted: boolean;
	/** The bet this player answered last: a short all-in after it does not let them raise again. */
	faced: number;
	shown: boolean;
	won: number;
	deed: Deed | null;
}
export interface Pot {
	amount: number;
	/** Chairs that can win it. */
	seats: number[];
	winners: number[];
}
export interface Hand {
	n: number;
	/** Grows with every decision: a late press belongs to the decision its page showed. */
	moves: number;
	players: Player[];
	button: number;
	/** Nobody pays the small blind after its player has left the tournament. */
	small: number | null;
	big: number;
	blinds: { small: number; big: number; ante: number };
	deck: Card[];
	board: Card[];
	street: Street;
	/** `runout`: nobody can bet any more, the hands are open and the board comes card by card. */
	stage: "bets" | "runout" | "done";
	turn: number | null;
	toCall: number;
	/** The size of the last full bet or raise. */
	step: number;
	aggressor: number | null;
	pots: Pot[];
	refund: { seat: number; amount: number } | null;
}

const ring = 32;
/** The players clockwise, beginning with the one after this chair. */
export const clockwise = <T extends { seat: number }>(players: readonly T[], from: number): T[] =>
	[...players].sort((a, b) => ((a.seat - from - 1 + ring) % ring) - ((b.seat - from - 1 + ring) % ring));

export const alive = (h: Hand) => h.players.filter((p) => p.state !== "fold");
const able = (h: Hand) => h.players.filter((p) => p.state === "in");
const at = (h: Hand, seat: number) => h.players.find((p) => p.seat === seat);
/** Against all-in opponents only what they have put in counts: there is nobody to win more from. */
function target(h: Hand, p: Player) {
	const others = alive(h).filter((q) => q !== p);
	if (others.some((q) => q.state === "in")) return h.toCall;
	return Math.min(h.toCall, Math.max(0, ...others.map((q) => q.bet)));
}
/** Whether this player still has something to decide on this street. */
const waits = (h: Hand, p: Player) => p.state === "in" && (p.bet < target(h, p) || (!p.acted && able(h).length > 1));

function pay(p: Player, amount: number, blind = true) {
	const chips = Math.min(p.stack, amount);
	p.stack -= chips;
	p.put += chips;
	if (blind) p.bet += chips;
	if (!p.stack) p.state = "allin";
}

export function deal(o: {
	n: number;
	players: readonly { seat: number; stack: number }[];
	button: number;
	small: number | null;
	big: number;
	blinds: { small: number; big: number; ante: number };
	deck: readonly Card[];
}): Hand {
	const cards = [...o.deck];
	const h: Hand = {
		n: o.n, moves: 0, button: o.button, small: o.small, big: o.big, blinds: { ...o.blinds }, deck: cards, board: [],
		street: "preflop", stage: "bets", turn: null, toCall: o.blinds.big, step: o.blinds.big, aggressor: null, pots: [], refund: null,
		players: [...o.players]
			.sort((a, b) => a.seat - b.seat)
			.map(({ seat, stack }) => ({
				seat, stack, cards: ["2c", "2c"], bet: 0, put: 0, state: "in", acted: false, faced: 0, shown: false, won: 0, deed: null,
			})),
	};
	const order = clockwise(h.players, h.button);
	const first = order.map(() => cards.pop() as Card);
	for (const [i, p] of order.entries()) p.cards = [first[i] as Card, cards.pop() as Card];
	for (const p of h.players) pay(p, h.blinds.ante, false);
	for (const [seat, amount] of [[h.small, h.blinds.small], [h.big, h.blinds.big]] as const) {
		const p = seat === null ? undefined : at(h, seat);
		if (p) pay(p, amount);
	}
	return flow(h, h.big);
}

/** After a decision: the next player, the next street, the open hands or the end. Changes the given copy. */
function flow(h: Hand, from: number): Hand {
	h.turn = null;
	if (alive(h).length === 1) return finish(h);
	const next = clockwise(h.players, from).find((p) => waits(h, p));
	if (next) {
		h.turn = next.seat;
		return h;
	}
	if (able(h).length < 2) {
		giveBack(h);
		for (const p of alive(h)) p.shown = true;
		if (h.street === "river") return finish(h);
		h.stage = "runout";
		return h;
	}
	if (h.street === "river") return finish(h);
	street(h);
	return flow(h, h.button);
}
function street(h: Hand) {
	const [name, count] = h.board.length === 0 ? (["flop", 3] as const) : h.board.length === 3 ? (["turn", 1] as const) : (["river", 1] as const);
	h.deck.pop();
	for (let i = 0; i < count; i++) h.board.push(h.deck.pop() as Card);
	h.street = name;
	h.toCall = 0;
	h.step = h.blinds.big;
	h.aggressor = null;
	for (const p of h.players) {
		p.bet = p.faced = 0;
		p.acted = false;
		if (p.state !== "fold" && p.deed?.kind !== "allin") p.deed = null;
	}
}
/** The part of the highest bet that nobody has answered goes back to its owner. */
function giveBack(h: Hand) {
	const [top, second] = [...h.players].sort((a, b) => b.put - a.put);
	if (!top || top.state === "fold") return;
	const amount = top.put - (second?.put ?? 0);
	if (amount <= 0) return;
	top.put -= amount;
	top.bet = Math.max(0, top.bet - amount);
	top.stack += amount;
	h.refund = { seat: top.seat, amount };
}
/**
 * The main pot and the side pots. A level is what a player still in the hand has put in; money of those who folded
 * above the last level stays in the last pot, so no pot is left without somebody who can win it.
 */
export function pots(h: Hand): Pot[] {
	const levels = [...new Set(alive(h).map((p) => p.put))].sort((a, b) => a - b);
	const result: Pot[] = [];
	let below = 0;
	for (const [i, level] of levels.entries()) {
		const cap = i === levels.length - 1 ? Number.POSITIVE_INFINITY : level;
		const amount = h.players.reduce((sum, p) => sum + Math.max(0, Math.min(p.put, cap) - below), 0);
		const seats = alive(h).filter((p) => p.put >= level).map((p) => p.seat);
		below = level;
		if (amount) result.push({ amount, seats, winners: [] });
	}
	return result;
}
function finish(h: Hand): Hand {
	giveBack(h);
	const live = alive(h);
	const fought = live.length > 1;
	const worth = new Map(fought ? live.map((p) => [p.seat, best([...p.cards, ...h.board]).worth] as const) : []);
	const beats = (a: Player, b: Player) => compare(worth.get(a.seat) ?? [], worth.get(b.seat) ?? []);
	// The last to bet on the river shows first, then clockwise; a hand that is already beaten stays closed.
	if (fought)
		for (const p of clockwise(live, h.aggressor === null ? h.button : h.aggressor - 1))
			if (live.some((q) => q.state === "allin") || !live.some((q) => q.shown && beats(q, p) > 0)) p.shown = true;
	h.pots = pots(h);
	for (const pot of h.pots) {
		const rivals = clockwise(live.filter((p) => pot.seats.includes(p.seat)), h.button);
		const winners = rivals.filter((p) => !rivals.some((q) => fought && beats(q, p) > 0));
		const share = Math.floor(pot.amount / winners.length);
		let odd = pot.amount - share * winners.length;
		for (const p of winners) {
			const chips = share + (odd-- > 0 ? 1 : 0);
			p.won += chips;
			p.stack += chips;
		}
		pot.winners = winners.map((p) => p.seat);
	}
	for (const p of h.players) p.bet = 0;
	h.stage = "done";
	h.turn = null;
	h.moves++;
	return h;
}

export interface Options {
	check: boolean;
	/** Chips the call costs, 0 when there is nothing to call. */
	call: number;
	/** The bet or the raise is named by the whole bet of the street; null when it is not allowed. */
	raise: { min: number; max: number } | null;
}
export function options(h: Hand, seat: number): Options | null {
	const p = at(h, seat);
	if (h.stage !== "bets" || h.turn !== seat || !p) return null;
	const call = Math.min(p.stack, Math.max(0, target(h, p) - p.bet));
	const max = p.bet + p.stack;
	const free = !p.acted || h.toCall - p.faced >= h.step;
	const raise = free && max > h.toCall && able(h).length > 1 ? { min: Math.min(max, h.toCall + h.step), max } : null;
	return { check: !call, call, raise };
}

export type Move = { kind: "fold" } | { kind: "check" } | { kind: "call" } | { kind: "raise"; to: number };
export function act(hand: Hand, seat: number, move: Move): Hand {
	const can = options(hand, seat) ?? refuse("NOT_YOUR_TURN", "Сейчас ход другого игрока.");
	const h = structuredClone(hand);
	const p = at(h, seat) as Player;
	h.moves++;
	if (move.kind === "fold") {
		p.state = "fold";
		p.deed = { kind: "fold", chips: 0 };
	} else if (move.kind === "check") {
		if (!can.check) refuse("MUST_CALL", "Чек невозможен: перед вами ставка.");
		p.deed = { kind: "check", chips: 0 };
	} else if (move.kind === "call") {
		if (!can.call) refuse("NOTHING_TO_CALL", "Отвечать не на что: нажмите «Чек».");
		pay(p, can.call);
		p.deed = { kind: p.state === "allin" ? "allin" : "call", chips: p.bet };
	} else {
		const limits = can.raise ?? refuse("NO_RAISE", "Повысить сейчас нельзя.");
		if (!Number.isSafeInteger(move.to) || move.to > limits.max || move.to < limits.min)
			refuse("BAD_AMOUNT", `Ставка должна быть от ${limits.min.toLocaleString("ru-RU")} до ${limits.max.toLocaleString("ru-RU")}.`);
		const size = move.to - h.toCall;
		const opening = h.toCall === 0;
		pay(p, move.to - p.bet);
		// A short all-in makes the call dearer, but it is no raise: those who have spoken may not raise again.
		if (size >= h.step) {
			h.step = size;
			for (const q of h.players) q.acted = false;
		}
		h.toCall = move.to;
		h.aggressor = seat;
		p.deed = { kind: p.state === "allin" ? "allin" : opening ? "bet" : "raise", chips: move.to };
	}
	p.acted = true;
	p.faced = h.toCall;
	return flow(h, seat);
}

/** A person has left the table: the cards are folded whoever is to act. */
export function leave(hand: Hand, seat: number): Hand {
	const h = structuredClone(hand);
	const p = at(h, seat);
	if (!p || h.stage === "done" || p.state === "fold") return h;
	p.state = "fold";
	p.deed = { kind: "fold", chips: 0 };
	const turn = h.turn ?? seat;
	const acting = at(h, turn);
	// The player who decides now decides the same thing: a press that is on its way still counts.
	if (h.stage === "bets" && turn !== seat && alive(h).length > 1 && acting && waits(h, acting)) return h;
	h.moves++;
	if (h.stage === "runout") return alive(h).length === 1 ? finish(h) : h;
	return flow(h, turn);
}
/** The next card of an open hand, and after the river the result. */
export function next(hand: Hand): Hand {
	if (hand.stage !== "runout") return hand;
	const h = structuredClone(hand);
	h.moves++;
	if (h.board.length === 5) return finish(h);
	street(h);
	return h;
}
/** After the hand anybody who had cards may open them. */
export function show(hand: Hand, seat: number): Hand {
	const h = structuredClone(hand);
	const p = at(h, seat);
	if (!p || h.stage !== "done") return refuse("NO_CARDS", "Показать карты можно после раздачи.");
	p.shown = true;
	return h;
}
/** The combination of an open hand; before the flop only a pair has a name. */
export const comboOf = (h: Hand, p: Player) => (h.board.length >= 3 ? best([...p.cards, ...h.board]) : undefined);
export const comboName = (h: Hand, p: Player) => {
	const combo = comboOf(h, p);
	return combo && nameOf(combo.worth);
};

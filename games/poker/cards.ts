// The deck and the worth of a hand. Five cards out of up to seven, aces high and low, no wild cards.
import type { Card } from "./public/table.js";

const ranks = "23456789TJQKA";
const suits = "cdhs";
export const deck: readonly Card[] = [...suits].flatMap((s) => [...ranks].map((r) => (r + s) as Card));
export const rankOf = (card: Card) => ranks.indexOf(card[0] as string) + 2;

/** A fair shuffle (Fisher and Yates). `chance(n)` is a whole number from 0 up to n - 1. */
export function shuffle(chance: (max: number) => number): Card[] {
	const cards = [...deck];
	for (let i = cards.length - 1; i > 0; i--) {
		const j = chance(i + 1);
		[cards[i], cards[j]] = [cards[j] as Card, cards[i] as Card];
	}
	return cards;
}

/** 0 a high card … 8 a straight flush, then the ranks that decide between equal combinations. */
export type Worth = readonly number[];
export function compare(a: Worth, b: Worth): number {
	for (let i = 0; i < Math.max(a.length, b.length); i++) {
		const d = (a[i] ?? 0) - (b[i] ?? 0);
		if (d) return d;
	}
	return 0;
}

function five(cards: readonly Card[]): Worth {
	const count = new Map<number, number>();
	for (const card of cards) count.set(rankOf(card), (count.get(rankOf(card)) ?? 0) + 1);
	// The most frequent rank first, then the higher one: «кикеры» come out in the right order by themselves.
	const groups = [...count].sort((a, b) => b[1] - a[1] || b[0] - a[0]);
	const order = groups.map(([rank]) => rank);
	const flush = cards.every((card) => card[1] === cards[0]?.[1]);
	const [top = 0, second = 0] = order;
	// Five different ranks in a row, or the wheel A-2-3-4-5, where the ace is the lowest card.
	const straight = groups.length === 5 ? (top - (order[4] ?? 0) === 4 ? top : top === 14 && second === 5 ? 5 : 0) : 0;
	const [most = 0, next = 0] = groups.map(([, n]) => n);
	if (straight && flush) return [8, straight];
	if (most === 4) return [7, ...order];
	if (most === 3 && next === 2) return [6, ...order];
	if (flush) return [5, ...order];
	if (straight) return [4, straight];
	if (most === 3) return [3, ...order];
	if (most === 2 && next === 2) return [2, ...order];
	if (most === 2) return [1, ...order];
	return [0, ...order];
}

export interface Best {
	worth: Worth;
	cards: Card[];
}
/** The best five of five, six or seven cards. */
export function best(cards: readonly Card[]): Best {
	let found: Best | undefined;
	const pick = (from: number, chosen: Card[]) => {
		if (chosen.length === 5) {
			const worth = five(chosen);
			if (!found || compare(worth, found.worth) > 0) found = { worth, cards: chosen };
			return;
		}
		for (let i = from; i <= cards.length - (5 - chosen.length); i++) pick(i + 1, [...chosen, cards[i] as Card]);
	};
	pick(0, []);
	if (!found) throw Error("A hand has at least five cards");
	return found;
}

// ---- the words ----
const many = ["двоек", "троек", "четвёрок", "пятёрок", "шестёрок", "семёрок", "восьмёрок", "девяток", "десяток", "вальтов", "дам", "королей", "тузов"];
const several = ["двойки", "тройки", "четвёрки", "пятёрки", "шестёрки", "семёрки", "восьмёрки", "девятки", "десятки", "вальты", "дамы", "короли", "тузы"];
const upTo = ["двойки", "тройки", "четвёрки", "пятёрки", "шестёрки", "семёрки", "восьмёрки", "девятки", "десятки", "вальта", "дамы", "короля", "туза"];
const one = ["двойка", "тройка", "четвёрка", "пятёрка", "шестёрка", "семёрка", "восьмёрка", "девятка", "десятка", "валет", "дама", "король", "туз"];
const word = (list: readonly string[], rank: number | undefined) => list[(rank ?? 2) - 2] ?? "";

export function nameOf(worth: Worth): string {
	const [kind, a, b] = worth;
	switch (kind) {
		case 8: return a === 14 ? "Роял-флеш" : `Стрит-флеш до ${word(upTo, a)}`;
		case 7: return `Каре ${word(many, a)}`;
		case 6: return `Фулл-хаус: ${word(several, a)} и ${word(several, b)}`;
		case 5: return `Флеш до ${word(upTo, a)}`;
		case 4: return `Стрит до ${word(upTo, a)}`;
		case 3: return `Тройка ${word(many, a)}`;
		case 2: return `Две пары: ${word(several, a)} и ${word(several, b)}`;
		case 1: return `Пара ${word(many, a)}`;
		default: return `Старшая карта: ${word(one, a)}`;
	}
}
/** What a player holds at this moment, before the flop too. */
export function holding(cards: readonly Card[], board: readonly Card[]): string {
	if (board.length >= 3) return nameOf(best([...cards, ...board]).worth);
	const [a = 0, b = 0] = cards.map(rankOf);
	return nameOf(a === b ? [1, a] : [0, Math.max(a, b)]);
}

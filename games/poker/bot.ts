// A test player for a rehearsal: sees only its own cards, plays sensibly enough for an organizer to watch every part of
// the table at work. It is no opponent.
import { best, rankOf } from "./cards.js";
import type { Hand, Move, Options } from "./hand.js";

function strength(h: Hand, seat: number): number {
	const me = h.players.find((p) => p.seat === seat);
	if (!me) return 0;
	const [a = 2, b = 2] = me.cards.map(rankOf).sort((x, y) => y - x);
	const before = a === b ? 0.5 + a / 28 : (a + b) / 40 + (me.cards[0][1] === me.cards[1][1] ? 0.05 : 0) + (a - b < 3 ? 0.04 : 0);
	if (h.board.length < 3) return before;
	const [kind = 0, high = 0] = best([...me.cards, ...h.board]).worth;
	// A pair that lies on the table for everybody is worth nothing of its own.
	const own = h.board.length < 5 || kind > (best(h.board).worth[0] ?? 0);
	return [0.12 + a / 70, own && (a === high || b === high) ? 0.38 + high / 50 : 0.25, 0.68, 0.8, 0.88, 0.9, 0.95, 1, 1][kind] ?? 0;
}
export function think(h: Hand, seat: number, can: Options, chance: (max: number) => number): Move {
	const pot = h.players.reduce((sum, p) => sum + p.put, 0);
	const mood = strength(h, seat) + (chance(100) - 50) / 400;
	if (can.raise && mood > 0.66 && chance(3) === 0) {
		const want = h.toCall + Math.round(((pot + can.call) * (50 + chance(60))) / 100 / 50) * 50;
		return { kind: "raise", to: Math.max(can.raise.min, Math.min(can.raise.max, want)) };
	}
	if (can.check) return { kind: "check" };
	return mood > can.call / (pot + can.call) + 0.12 ? { kind: "call" } : { kind: "fold" };
}

import { createHmac } from "node:crypto";

// The persisted private seed and round select a ticket. No client receives the seed.
export function ticket(seed: string, round: number) {
	let block = 0,
		offset = 0;
	let bytes: Buffer = Buffer.alloc(0);
	function index(size: number) {
		for (;;) {
			if (offset === bytes.length) {
				bytes = createHmac("sha256", Buffer.from(seed, "hex"))
					.update(`Lotomal/v1/${round}/${block++}`)
					.digest();
				offset = 0;
			}
			const n = bytes.readUInt8(offset++);
			if (n < 256 - (256 % size)) return n % size;
		}
	}
	return generateTicket(index);
}

export function generateTicket(index: (size: number) => number) {
	function at<T>(items: T[], i: number): T {
		const value = items[i];
		if (value === undefined) throw RangeError("Invalid ticket index");
		return value;
	}
	function shuffle(values: number[]) {
		for (let i = values.length - 1; i > 0; i--) {
			const j = index(i + 1);
			[values[i], values[j]] = [at(values, j), at(values, i)];
		}
		return values;
	}
	const columns = Array.from({ length: 9 }, (_, i) => i);
	for (let attempt = 0; attempt < 2000; attempt++) {
		const order = shuffle([...columns]);
		const used = [0, 3, 6].map(
			(start) => new Set(order.slice(start, start + 3)),
		);
		const counts = Array<number>(9).fill(1);
		for (const row of used) {
			const available = columns.filter((c) => !row.has(c) && counts[c] === 1);
			for (const c of shuffle(available).slice(0, 2)) {
				row.add(c);
				counts[c] = 2;
			}
		}
		if (used.some((row) => row.size !== 5)) continue;
		const card = used.map(() => Array<number | null>(9).fill(null));
		for (const c of columns) {
			const low = Math.max(1, c * 10),
				high = c === 8 ? 90 : c * 10 + 9;
			const pool = Array.from({ length: high - low + 1 }, (_, i) => low + i);
			const numbers = shuffle(pool)
				.slice(0, counts[c])
				.sort((a, b) => a - b);
			let i = 0;
			used.forEach((row, r) => {
				if (row.has(c)) at(card, r)[c] = at(numbers, i++);
			});
		}
		return card;
	}
	throw Error("TICKET_GENERATION_FAILED");
}

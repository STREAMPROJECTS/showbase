// The finished rounds of this room, next to the room itself. A result is on the disk before anybody is told about
// it, and a round has one line however often the game reports it: after a crash the game simply says it again.
import { closeSync, existsSync, fstatSync, fsyncSync, openSync, readFileSync, readSync, writeSync } from "node:fs";

export class RoundLog {
	private readonly known = new Set<string>();
	private readonly file: string;
	private readonly game: { gameId: string; title: string };
	constructor(file: string, game: { gameId: string; title: string }) {
		this.file = file;
		this.game = game;
		if (!existsSync(file)) return;
		for (const line of readFileSync(file, "utf8").split("\n")) {
			try {
				this.known.add(String((JSON.parse(line) as { round: unknown }).round));
			} catch {
				// The line a power cut has broken: the game reports that round again.
			}
		}
	}
	/** False: this round is here already. Throws when the disk has not taken the line. */
	add(event: Record<string, unknown>): boolean {
		const round = String(event.round);
		if (this.known.has(round)) return false;
		appendLine(this.file, JSON.stringify({ v: 1, at: Date.now(), ...this.game, ...event, round }));
		this.known.add(round);
		return true;
	}
}
/** One whole line, on the disk when this returns. A line that was broken before does not swallow this one. */
function appendLine(path: string, text: string) {
	const file = openSync(path, "a+", 0o600);
	try {
		const { size } = fstatSync(file);
		const last = Buffer.alloc(1);
		const torn = size > 0 && readSync(file, last, 0, 1, size - 1) === 1 && last[0] !== 10;
		const line = Buffer.from(`${torn ? "\n" : ""}${text}\n`);
		if (writeSync(file, line) !== line.length) throw Error("The disk has not taken the whole line");
		fsyncSync(file);
	} finally {
		closeSync(file);
	}
}

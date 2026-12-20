// Rounds on their way to the profiles on the site. A finished round is put here as soon as the room has written it
// down and leaves when the site has answered for good, so a lost connection, a sign-out or a restart of the program
// only delays it. A player's ticket counts for 24 hours, and a round older than that can no longer be counted.
import { createHash } from "node:crypto";
import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeSync } from "node:fs";
import { join } from "node:path";

export const keepHours = 23;
const hour = 3600000;
const name = /^[a-f0-9]{64}\.json$/;
// What the site takes (roundResults in apps/platform/contracts.ts). It refuses the whole list for one wrong entry, so a
// made-up ticket of one guest would cost everybody the round.
const ticketPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const played = (seconds) => Math.min(14400, Math.max(0, Math.round(Number(seconds) || 0)));
const place = (rank) => (Number.isInteger(rank) && rank >= 1 && rank <= 1000 ? rank : null);
export class Outbox {
	constructor(root) {
		this.folder = join(root, "outbox");
	}
	file(key) {
		return join(this.folder, `${key}.json`);
	}
	write(key, value) {
		mkdirSync(this.folder, { recursive: true });
		const temporary = `${this.file(key)}.tmp`;
		const file = openSync(temporary, "w", 0o600);
		try {
			writeSync(file, JSON.stringify(value));
			fsyncSync(file);
		} finally {
			closeSync(file);
		}
		renameSync(temporary, this.file(key));
	}
	/**
	 * A row of the room's results.jsonl. The site gets tickets and places; names stay on this computer.
	 * A round that is here already, or has been answered, is not put here again.
	 */
	add(row, device, now = Date.now()) {
		if (!Array.isArray(row.players) || !/^[A-F0-9]{8}$/.test(row.code ?? "") || now - row.at > keepHours * hour) return;
		const key = createHash("sha256").update(`${row.code}/${device}/${row.round}`).digest("hex");
		if (existsSync(this.file(key))) return;
		const players = row.players.filter((p) => p?.organizer === true || ticketPattern.test(p?.ticket))
			.map(({ ticket, organizer, won, rank, seconds }) => ({ ...(organizer === true ? { organizer } : { ticket }), won: won === true, rank: place(rank), seconds: played(seconds) }));
		if (players.length) this.write(key, { at: row.at, room: row.code, device, gameId: row.gameId, round: row.round, seconds: played(row.seconds), players });
	}
	/** Rounds the site has not answered for, the oldest first. `lost`: how many have waited too long just now. */
	pending(now = Date.now()) {
		const rounds = [];
		let lost = 0;
		for (const entry of existsSync(this.folder) ? readdirSync(this.folder) : []) {
			if (!name.test(entry)) continue;
			const key = entry.slice(0, 64);
			let round;
			try {
				round = JSON.parse(readFileSync(this.file(key), "utf8"));
			} catch {
				// A broken file: the room still has the round and puts it here again.
			}
			if (!round || now - round.at > (keepHours + 1) * hour || (!round.settled && now - round.at > keepHours * hour)) {
				if (round && !round.settled) lost++;
				rmSync(this.file(key), { force: true });
			} else if (!round.settled) rounds.push({ key, ...round });
		}
		return { rounds: rounds.sort((a, b) => a.at - b.at), lost };
	}
	/** The organizer keeps the data in another folder from now on: the waiting rounds go there first. */
	copyTo(next) {
		const { rounds } = this.pending();
		for (const { key, ...round } of rounds) next.write(key, round);
		return rounds.map((round) => round.key);
	}
	/** The site has counted the round or refused it for good. The mark stays as long as the room could offer it again. */
	settle(key) {
		if (!name.test(`${key}.json`) || !existsSync(this.file(key))) return;
		const { at } = JSON.parse(readFileSync(this.file(key), "utf8"));
		this.write(key, { at, settled: true });
	}
}

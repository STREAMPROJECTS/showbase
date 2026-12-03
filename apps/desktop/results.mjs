import {
	closeSync,
	existsSync,
	openSync,
	readdirSync,
	unlinkSync,
	writeSync,
} from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

// Only the organizer reads this export. Room codes, session keys and profile hashes stay out of it.
export function exportResults(root, filename) {
	if (!/^[a-z]:[\\/]/i.test(filename) || !filename.endsWith(".jsonl"))
		throw Error("Выберите новый файл .jsonl на локальном диске");
	const file = openSync(filename, "wx", 0o600);
	const write = (row) => writeSync(file, JSON.stringify(row) + "\n");
	const people = new Map();
	let complete = false;
	try {
		write({ type: "format", version: 1 });
		const rooms = join(root, "rooms");
		for (const entry of existsSync(rooms)
			? readdirSync(rooms, { withFileTypes: true })
			: []) {
			if (!entry.isDirectory() || !/^[a-f0-9-]{36}$/.test(entry.name)) continue;
			const path = join(rooms, entry.name, "room.sqlite");
			if (!existsSync(path)) continue;
			const db = new DatabaseSync(path, { readOnly: true });
			try {
				if (
					JSON.parse(db.prepare("SELECT module FROM room").get().module).id !==
					"lotomal"
				)
					continue;
				const has = (table) =>
					Boolean(
						db
							.prepare(
								"SELECT 1 FROM sqlite_master WHERE type='table' AND name=?",
							)
							.get(table),
					);
				if (!has("round_log")) {
					write({ type: "legacy", room: entry.name });
					continue;
				}
				for (const r of db
					.prepare(
						"SELECT round,started,finished,winner,draws,seats FROM round_log WHERE finished IS NOT NULL ORDER BY round",
					)
					.iterate())
					write({ type: "round", room: entry.name, ...r });
				if (!has("round_players") || !has("local_profiles")) continue;
				const rows =
					db.prepare(`SELECT p.round,p.session,s.name,k.profile,r.winner_id
          FROM round_players p JOIN sessions s ON s.id=p.session JOIN round_log r ON r.round=p.round
          LEFT JOIN local_profiles k ON k.session=p.session ORDER BY p.round,p.session`);
				let round, seen;
				for (const r of rows.iterate()) {
					if (r.round !== round) {
						round = r.round;
						seen = new Set();
					}
					const key = r.profile || entry.name + "/" + r.session;
					const person = people.get(key) || {
						type: "player",
						name: r.name,
						linked: Boolean(r.profile),
						played: 0,
						won: 0,
						points: 0,
					};
					if (!seen.has(key)) {
						person.played++;
						seen.add(key);
					}
					if (r.session === r.winner_id) {
						person.won++;
						person.points += 100;
					}
					people.set(key, person);
				}
			} finally {
				db.close();
			}
		}
		for (const person of people.values()) write(person);
		complete = true;
	} finally {
		closeSync(file);
		if (!complete) unlinkSync(filename);
	}
}

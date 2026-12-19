import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, unlinkSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { deserialize } from "node:v8";

// The organizer's own journal of finished rounds: names and places, on this computer only. It outlives the rooms.
export const journalFile = (root) => join(root, "rounds.jsonl");
export function keep(root, row) {
	mkdirSync(dirname(journalFile(root)), { recursive: true });
	appendFileSync(journalFile(root), `${JSON.stringify({ v: 1, ...row })}\n`, { mode: 0o600 });
}
export function readJournal(root) {
	if (!existsSync(journalFile(root))) return [];
	return readFileSync(journalFile(root), "utf8").split("\n").flatMap((line) => {
		try {
			const row = JSON.parse(line);
			return row?.v === 1 ? [row] : [];
		} catch {
			// A computer that lost power in the middle of a line loses that line only.
			return [];
		}
	});
}
/** What a finished round leaves in the journal; tickets and ids of people stay out of it. */
export function roundRow({ room, gameId, title, event, at = Date.now() }) {
	return {
		type: "round", room, gameId, title, at, seconds: Number(event.seconds) || 0,
		// The showman runs the game and has no place in it.
		players: event.players.filter((p) => !p.showman).map((p) => ({
			name: typeof p.name === "string" ? p.name.slice(0, 60) : "", won: p.won === true,
			...(Number.isInteger(p.rank) ? { rank: p.rank } : {}), ...(Number.isFinite(p.score) ? { score: p.score } : {}),
			...(p.organizer ? { organizer: true } : {}),
		})),
	};
}
const open = (path) => new DatabaseSync(path, { readOnly: true });
/** Results of a room from before the journal, read from the room itself. */
export function roomResults(dir, room) {
	const rows = [];
	const original = join(dir, "lotomal.sqlite");
	if (existsSync(original)) {
		const db = open(original);
		try {
			const row = db.prepare("SELECT state FROM game WHERE id=1").get();
			const saved = row && deserialize(row.state);
			const players = saved?.format === 1 ? [...saved.users.values()].filter((u) => u.games_played > 0)
				.map((u) => ({ name: String(u.nickname ?? ""), played: u.games_played, won: u.games_won })) : [];
			if (players.length) rows.push({ type: "totals", room, gameId: "lotomal", title: "Lotomal", players });
		} finally {
			db.close();
		}
		return rows;
	}
	const path = join(dir, "room.sqlite");
	if (!existsSync(path)) return rows;
	const db = open(path);
	try {
		if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='round_log'").get()) return rows;
		const module = JSON.parse(db.prepare("SELECT module FROM room").get().module);
		for (const r of db.prepare("SELECT round,started,finished,winner,draws,seats FROM round_log WHERE finished IS NOT NULL ORDER BY round").iterate())
			rows.push({ type: "round", room, gameId: module.id, title: module.id === "lotomal" ? "Lotomal" : module.id, at: r.finished,
				seconds: r.started ? Math.round((r.finished - r.started) / 1000) : 0, seats: r.seats, players: r.winner ? [{ name: String(r.winner), won: true, rank: 1 }] : [] });
	} finally {
		db.close();
	}
	return rows;
}
/** Every result this computer still has: the journal, and rooms the journal knows nothing about. */
export function allResults(root) {
	const rows = readJournal(root), known = new Set(rows.map((row) => row.room));
	const rooms = join(root, "rooms");
	for (const entry of existsSync(rooms) ? readdirSync(rooms, { withFileTypes: true }) : []) {
		if (!entry.isDirectory() || !/^[a-f0-9-]{36}$/.test(entry.name) || known.has(entry.name)) continue;
		try {
			rows.push(...roomResults(join(rooms, entry.name), entry.name));
		} catch {
			// One damaged room does not take the rest of the results with it.
			rows.push({ type: "unreadable", room: entry.name });
		}
	}
	return rows.sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
}
// A name that starts like a formula must stay a name in a spreadsheet.
const cell = (value) => {
	if (typeof value === "number") return String(value);
	const text = String(value ?? "");
	return `"${(/^[=+\-@\t\r]/.test(text) ? `'${text}` : text).replaceAll('"', '""')}"`;
};
export function table(rows) {
	const lines = [["Дата", "Игра", "Игрок", "Место", "Победа", "Счёт", "Секунд в раунде", "Раундов", "Побед"]];
	for (const row of rows)
		for (const p of row.players ?? [])
			lines.push(row.type === "totals"
				? ["", row.title, p.name, "", "", "", "", p.played, p.won]
				: [row.at ? new Date(row.at).toLocaleString("ru-RU") : "", row.title, p.name, p.rank ?? "", p.won ? "да" : "", p.score ?? "", row.seconds || "", "", ""]);
	// Excel in Russian opens a file with semicolons and a byte order mark as a table at once.
	return `\uFEFF${lines.map((line) => line.map(cell).join(";")).join("\r\n")}\r\n`;
}
/** Writes a new file and never replaces one: .csv for a spreadsheet, .jsonl for programs. */
export function exportResults(root, filename) {
	if (!/^[a-z]:[\\/]/i.test(filename) || !/\.(csv|jsonl)$/.test(filename))
		throw Error("Выберите новый файл .csv или .jsonl на локальном диске");
	const rows = allResults(root);
	const file = openSync(filename, "wx", 0o600);
	let complete = false;
	try {
		writeSync(file, filename.endsWith(".csv") ? table(rows)
			: [{ type: "format", version: 2 }, ...rows.map(({ v: _, ...row }) => row)].map((row) => JSON.stringify(row)).join("\n") + "\n");
		complete = true;
	} finally {
		closeSync(file);
		if (!complete) unlinkSync(filename);
	}
	return rows.length;
}

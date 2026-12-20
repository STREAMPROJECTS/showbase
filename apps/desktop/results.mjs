import { closeSync, existsSync, fstatSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, unlinkSync, writeSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { deserialize } from "node:v8";

// The organizer's own journal of finished rounds: names and places, on this computer only. It outlives the rooms.
export const journalFile = (root) => join(root, "rounds.jsonl");
/** One whole line, on the disk when this returns. A line that was broken before does not swallow this one. */
export function keep(root, row) {
	mkdirSync(dirname(journalFile(root)), { recursive: true });
	const file = openSync(journalFile(root), "a+", 0o600);
	try {
		const { size } = fstatSync(file), last = Buffer.alloc(1);
		const torn = size > 0 && readSync(file, last, 0, 1, size - 1) === 1 && last[0] !== 10;
		const line = Buffer.from(`${torn ? "\n" : ""}${JSON.stringify({ v: 1, ...row })}\n`);
		if (writeSync(file, line) !== line.length) throw Error("The disk has not taken the whole line");
		fsyncSync(file);
	} finally {
		closeSync(file);
	}
}
/** The rows of a file of lines. A computer that lost power in the middle of a line loses that line only. */
function lines(file) {
	if (!existsSync(file)) return [];
	const read = (text) => {
		try {
			const row = JSON.parse(text);
			return row?.v === 1 ? row : undefined;
		} catch {
			return undefined;
		}
	};
	return readFileSync(file, "utf8").split("\n").flatMap((line) => {
		// Up to 0.8 the row after a broken one was written into the same line.
		const row = read(line) ?? read(line.slice(Math.max(0, line.lastIndexOf('{"v":1,'))));
		return row ? [row] : [];
	});
}
export const readJournal = (root) => lines(journalFile(root));
/** What a finished round leaves in the journal; tickets and ids of people stay out of it. */
export function roundRow({ room, gameId, title, event, at = Date.now() }) {
	return {
		type: "round", room, ...(event.round === undefined ? {} : { round: String(event.round) }), gameId, title, at, seconds: Number(event.seconds) || 0,
		// The showman runs the game and has no place in it.
		players: event.players.filter((p) => !p.showman).map((p) => ({
			name: typeof p.name === "string" ? p.name.slice(0, 60) : "", won: p.won === true,
			...(Number.isInteger(p.rank) ? { rank: p.rank } : {}), ...(Number.isFinite(p.score) ? { score: p.score } : {}),
			...(p.organizer ? { organizer: true } : {}),
		})),
	};
}
const open = (path) => new DatabaseSync(path, { readOnly: true });
/** What the Host itself has written in the room (apps/host-cli/results.ts). */
export const roomRounds = (dir) => lines(join(dir, "results.jsonl"));
/** Every result of a room, read from the room itself. Throws when they cannot be read: such a room is not deleted. */
export function roomResults(dir, room) {
	const own = roomRounds(dir);
	if (own.length) return own.map((event) => roundRow({ room, gameId: event.gameId, title: event.title, event, at: event.at }));
	// Rooms of 0.8 and earlier.
	const rows = [];
	const original = join(dir, "lotomal.sqlite");
	if (existsSync(original)) {
		const db = open(original);
		try {
			const row = db.prepare("SELECT state FROM game WHERE id=1").get();
			const saved = row && deserialize(row.state);
			if (saved && saved.format !== 1) throw Error("Unknown format of a Lotomal room");
			const players = saved ? [...saved.users.values()].filter((u) => u.games_played > 0)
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
			rows.push({ type: "round", room, round: String(r.round), gameId: module.id, title: module.id === "lotomal" ? "Lotomal" : module.id, at: r.finished,
				seconds: r.started ? Math.round((r.finished - r.started) / 1000) : 0, seats: r.seats, players: r.winner ? [{ name: String(r.winner), won: true, rank: 1 }] : [] });
	} finally {
		db.close();
	}
	return rows;
}
/** The rows of a room the journal does not have yet; `known` is what it has of this room. */
export function missing(known, rows) {
	const rounds = known.filter((row) => row.type === "round");
	const keys = new Set(rounds.map((row) => row.round));
	return rows.flatMap((row) => {
		// Rows of 0.8 have no number of the round: the same round ended at the same moment.
		if (row.type === "round") return keys.has(row.round) || rounds.some((r) => r.round === undefined && r.at === row.at) ? [] : [row];
		// The totals of an old Lotomal room: only what the journal has not counted round by round.
		if (known.some((r) => r.type === row.type)) return [];
		const players = row.players.flatMap((p) => {
			const counted = rounds.flatMap((r) => (r.players ?? []).filter((x) => x.name === p.name));
			const played = p.played - counted.length;
			return played > 0 ? [{ ...p, played, won: Math.max(0, p.won - counted.filter((x) => x.won).length) }] : [];
		});
		return players.length ? [{ ...row, players }] : [];
	});
}
/** Brings what a room has and the journal has not into the journal, and checks that it has arrived. */
export function collect(root, dir, room, at) {
	const of = () => readJournal(root).filter((row) => row.room === room);
	const rows = roomResults(dir, room);
	for (const row of missing(of(), rows)) keep(root, { ...(at === undefined ? {} : { at }), ...row });
	if (missing(of(), rows).length) throw Error("The journal has not taken the results");
}
/** Every result this computer still has: the journal, and what the rooms know and the journal does not. */
export function allResults(root) {
	const rows = readJournal(root), known = Map.groupBy(rows, (row) => row.room);
	const rooms = join(root, "rooms");
	for (const entry of existsSync(rooms) ? readdirSync(rooms, { withFileTypes: true }) : []) {
		if (!entry.isDirectory() || !/^[a-f0-9-]{36}$/.test(entry.name) || existsSync(join(rooms, entry.name, "rehearsal"))) continue;
		try {
			rows.push(...missing(known.get(entry.name) ?? [], roomResults(join(rooms, entry.name), entry.name)));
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

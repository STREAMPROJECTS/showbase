import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { serialize } from "node:v8";
import { afterEach, expect, test } from "vitest";
// @ts-expect-error plain module of the desktop program
import { clearRooms, pastRooms, rehearsalMark } from "../apps/desktop/rooms.mjs";
import { RoundLog } from "../apps/host-cli/results.js";
// @ts-expect-error plain module of the desktop program
import { allResults, collect, exportResults, keep, readJournal, roundRow, table } from "../apps/desktop/results.mjs";

const places: string[] = [];
afterEach(async () => {
	for (const place of places.splice(0)) await rm(place, { recursive: true, force: true });
});
const day = 86400000;
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
async function data() {
	const root = await mkdtemp(join(tmpdir(), "showbase-past-"));
	places.push(root);
	return root;
}
async function room(root: string, n: number, age = 0, files: Record<string, string> = { "room.txt": "seats" }) {
	const dir = join(root, "rooms", id(n));
	await mkdir(dir, { recursive: true });
	const when = new Date(Date.now() - age);
	for (const [name, text] of Object.entries(files)) {
		await writeFile(join(dir, name), text);
		await utimes(join(dir, name), when, when);
	}
	return dir;
}
/** A Lotomal room as the 0.6 Host left it: the rounds live only inside the room. */
async function lotomal(root: string, n: number, age = 0) {
	const dir = await room(root, n, age, {});
	const file = join(dir, "lotomal.sqlite");
	const db = new DatabaseSync(file);
	db.exec("CREATE TABLE game(id INTEGER PRIMARY KEY, state BLOB)");
	db.prepare("INSERT INTO game VALUES(1,?)").run(
		serialize({ format: 1, users: new Map([["a", { nickname: "Анна", games_played: 3, games_won: 1 }], ["b", { nickname: "Гость", games_played: 0, games_won: 0 }]]) }),
	);
	db.close();
	const when = new Date(Date.now() - age);
	await utimes(file, when, when);
	return dir;
}

test("old lobbies go by themselves, the running one and fresh ones stay, and a rehearsal goes at once", async () => {
	const root = await data();
	const old = await room(root, 1, 40 * day);
	const fresh = await room(root, 2, day);
	const active = await room(root, 3, 90 * day);
	const rehearsal = await room(root, 4, 0, { [rehearsalMark]: "", "room.txt": "seats" });
	// Somebody's own folder next to the rooms is not a lobby.
	await mkdir(join(root, "rooms", "мои заметки"), { recursive: true });
	await writeFile(join(root, "rooms", "мои заметки", "важное.txt"), "не трогать");
	expect(pastRooms(root, id(3)).map((r: { id: string }) => r.id).sort()).toEqual([id(1), id(2), id(4)]);
	expect(clearRooms(root, { active: id(3) })).toMatchObject({ removed: 2, left: 0 });
	expect([old, fresh, active, rehearsal].map((dir) => existsSync(dir))).toEqual([false, true, true, false]);
	expect(await readFile(join(root, "rooms", "мои заметки", "важное.txt"), "utf8")).toBe("не трогать");
	// «Удалить сейчас»: everything that is over, whatever its age.
	expect(clearRooms(root, { active: id(3), before: Number.POSITIVE_INFINITY })).toMatchObject({ removed: 1, left: 0 });
	expect(existsSync(active)).toBe(true);
	// The end of a rehearsal touches nothing else.
	const other = await room(root, 5, 50 * day);
	await room(root, 6, 0, { [rehearsalMark]: "" });
	expect(clearRooms(root, { before: 0 })).toMatchObject({ removed: 1 });
	expect(existsSync(other)).toBe(true);
});
test("the results of a lobby outlive it; a room that cannot be read is not deleted", async () => {
	const root = await data();
	const dir = await lotomal(root, 1, 40 * day);
	const broken = await room(root, 2, 40 * day, { "lotomal.sqlite": "это не база" });
	expect(clearRooms(root)).toMatchObject({ removed: 1, left: 1 });
	expect([existsSync(dir), existsSync(broken)]).toEqual([false, true]);
	expect(readJournal(root)).toMatchObject([{ type: "totals", room: id(1), title: "Lotomal", players: [{ name: "Анна", played: 3, won: 1 }] }]);
	// The damaged room is named in the export instead of failing it.
	expect(allResults(root).map((row: { type: string }) => row.type)).toEqual(expect.arrayContaining(["totals", "unreadable"]));
});
test("a round of any game is kept with names and without tickets, and is not counted twice from its room", async () => {
	const root = await data();
	await lotomal(root, 1);
	keep(root, roundRow({ room: id(1), gameId: "lotomal", title: "Lotomal", at: 1000, event: { seconds: 61, players: [{ name: "Анна", ticket: "secret-ticket", won: true, rank: 1 }, { name: "=HYPERLINK(1)", won: false }] } }));
	keep(root, roundRow({ room: id(2), gameId: "quiz-board", title: "Своя игра", at: 2000, event: { seconds: 900, players: [{ name: "Борис; «Бор»", score: -300, won: false, rank: 2 }, { organizer: true, showman: true, won: false }] } }));
	const rows = allResults(root);
	// Анна has played three rounds there and the journal knows one of them: the other two are not lost either.
	expect(rows).toHaveLength(3);
	expect(rows[0]).toMatchObject({ type: "totals", players: [{ name: "Анна", played: 2, won: 0 }] });
	expect(rows[2].players).toEqual([{ name: "Борис; «Бор»", won: false, rank: 2, score: -300 }]);
	expect(JSON.stringify(rows)).not.toContain("secret-ticket");
	const csv = table(rows);
	expect(csv.startsWith("\uFEFF\"Дата\";\"Игра\"")).toBe(true);
	expect(csv).toContain('"Своя игра";"Борис; «Бор»";2;"";-300;900');
	// A name cannot become a formula of the organizer's spreadsheet.
	expect(csv).toContain("\"'=HYPERLINK(1)\"");
});
test("an export writes a new file only, as a table or as data", async () => {
	const root = await data();
	keep(root, roundRow({ room: id(1), gameId: "lotomal", title: "Lotomal", at: 1000, event: { seconds: 5, players: [{ name: "Анна", won: true, rank: 1 }] } }));
	if (process.platform !== "win32") return;
	const csv = join(root, "r.csv"), jsonl = join(root, "r.jsonl");
	expect(exportResults(root, csv)).toBe(1);
	expect(exportResults(root, jsonl)).toBe(1);
	expect((await readFile(jsonl, "utf8")).trim().split("\n").map((line) => JSON.parse(line).type)).toEqual(["format", "round"]);
	expect(() => exportResults(root, csv)).toThrow();
	expect(() => exportResults(root, join(root, "r.exe"))).toThrow(/csv/);
});
test("a torn last line of the journal loses that line only", async () => {
	const root = await data();
	keep(root, roundRow({ room: id(1), gameId: "lotomal", title: "Lotomal", at: 1, event: { seconds: 5, players: [] } }));
	await writeFile(join(root, "rounds.jsonl"), `${await readFile(join(root, "rounds.jsonl"), "utf8")}{"v":1,"type":"rou`);
	expect(readJournal(root)).toHaveLength(1);
	// The next round begins a line of its own; 0.8 wrote it into the torn one.
	keep(root, roundRow({ room: id(1), gameId: "lotomal", title: "Lotomal", at: 3, event: { seconds: 5, players: [] } }));
	expect(readJournal(root).map((row: { at: number }) => row.at)).toEqual([1, 3]);
	await writeFile(join(root, "rounds.jsonl"), '{"v":1,"type":"round","at":1,"players":[]}\n{"v":1,"type":"rou{"v":1,"type":"round","at":3,"players":[]}\n');
	expect(readJournal(root).map((row: { at: number }) => row.at)).toEqual([1, 3]);
});
/** A room of the diagnostic game of 0.8: two rounds in its own table. */
async function twoRounds(root: string, n: number) {
	const dir = await room(root, n, 40 * day, {});
	const db = new DatabaseSync(join(dir, "room.sqlite"));
	db.exec("CREATE TABLE room(module TEXT); CREATE TABLE round_log(round INTEGER,started INTEGER,finished INTEGER,winner TEXT,draws INTEGER,seats INTEGER)");
	db.prepare("INSERT INTO room VALUES (?)").run(JSON.stringify({ id: "lotomal" }));
	for (const r of [1, 2]) db.prepare("INSERT INTO round_log VALUES (?,?,?,?,?,?)").run(r, 10000 * r, 10000 * r + 1000, `Игрок ${r}`, 15, 3);
	db.close();
	return dir;
}
test("a transfer that was cut off after any step loses no round and doubles none", async () => {
	for (const done of [0, 1, 2]) {
		const root = await data();
		const dir = await twoRounds(root, 1);
		const rows = allResults(root);
		expect(rows).toHaveLength(2);
		for (const row of rows.slice(0, done)) keep(root, row);
		expect(allResults(root)).toHaveLength(2);
		expect(clearRooms(root, { before: Number.POSITIVE_INFINITY })).toMatchObject({ removed: 1, left: 0 });
		expect(existsSync(dir)).toBe(false);
		expect(readJournal(root).map((row: { round: string }) => row.round)).toEqual(["1", "2"]);
	}
	// The same when 0.8 was cut off: its rows have no number of the round.
	const root = await data();
	await twoRounds(root, 1);
	const { round: _, ...old } = allResults(root)[0];
	keep(root, old);
	clearRooms(root, { before: Number.POSITIVE_INFINITY });
	expect(readJournal(root).map((row: { at: number }) => row.at)).toEqual([11000, 21000]);
});
test("a room of a format this version does not know stays on the disk", async () => {
	const root = await data();
	const dir = await room(root, 1, 40 * day, {});
	const db = new DatabaseSync(join(dir, "lotomal.sqlite"));
	db.exec("CREATE TABLE game(id INTEGER PRIMARY KEY, state BLOB)");
	db.prepare("INSERT INTO game VALUES(1,?)").run(serialize({ format: 2, people: [] }));
	db.close();
	expect(clearRooms(root, { before: Number.POSITIVE_INFINITY })).toMatchObject({ removed: 0, left: 1 });
	expect(existsSync(dir)).toBe(true);
	expect(allResults(root)).toMatchObject([{ type: "unreadable" }]);
});
test("the room keeps its own rounds: a program that was cut off finds them there", async () => {
	const root = await data();
	const dir = await room(root, 1, 40 * day);
	const game = { gameId: "wheel-show", title: "Поле чудес" };
	const event = (round: string) => ({ round, seconds: 60, players: [{ name: "Анна", ticket: "secret-ticket", won: true, rank: 1 }, { organizer: true, showman: true, won: false }] });
	const log = new RoundLog(join(dir, "results.jsonl"), game);
	expect([log.add(event("a/1")), log.add(event("a/1"))]).toEqual([true, false]);
	// The power went out in the middle of the second round; the game reports it again after the start.
	await writeFile(join(dir, "results.jsonl"), `${await readFile(join(dir, "results.jsonl"), "utf8")}{"v":1,"round":"a/2","pl`);
	const again = new RoundLog(join(dir, "results.jsonl"), game);
	expect([again.add(event("a/1")), again.add(event("a/2"))]).toEqual([false, true]);
	collect(root, dir, id(1));
	collect(root, dir, id(1));
	expect(readJournal(root)).toMatchObject([{ round: "a/1", title: "Поле чудес", players: [{ name: "Анна", won: true }] }, { round: "a/2" }]);
	expect(await readFile(join(root, "rounds.jsonl"), "utf8")).not.toContain("secret-ticket");
	expect(allResults(root)).toHaveLength(2);
	// A disk that takes nothing is an error, not a silent loss.
	expect(() => new RoundLog(join(dir, "нет", "results.jsonl"), game).add(event("a/3"))).toThrow();
});

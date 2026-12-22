import { mkdtemp, readFile, rm } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test } from "vitest";
// @ts-expect-error plain module of the desktop program
import { clean, Journal, report } from "../apps/desktop/journal.mjs";

const places: string[] = [];
afterEach(async () => {
	for (const place of places.splice(0)) await rm(place, { recursive: true, force: true });
});
async function file() {
	const root = await mkdtemp(join(tmpdir(), "showbase-journal-"));
	places.push(root);
	return join(root, "journal.jsonl");
}
const now = {
	at: Date.UTC(2026, 11, 22, 3), build: "0.9.1 · release", windows: "10.0.19045", memory: 16 * 1024 ** 3, freeMemory: 3 * 1024 ** 3, freeBytes: 45 * 1024 ** 3,
	game: "quiz-board 0.4.0", installed: true, running: true, rehearsal: false, internet: true, recovering: false, online: true, unsent: 2, readiness: [{ title: "Игроки", status: "warn", text: "У Ани слабая связь" }],
	participants: [
		{ id: "1", name: "Аня Петрова", role: "player", path: "direct", rtt: 40, drops: 0 },
		{ id: "2", name: "Борис", role: "player", path: "relay", rtt: 310.4, drops: 2 },
		{ id: "3", name: "Вера", role: "spectator", path: "direct", rtt: 20 },
	],
	waiting: [{ id: "4", name: "Глеб", role: "player", state: "failed", reason: "network", minutes: 3 }],
};

test("an error keeps its place in the code and loses everything personal", () => {
	const text = clean(`(node:123) ExperimentalWarning: SQLite is an experimental feature
Error: Unexpected token in "Анна Каренина, ул. Ленина" and «секретный ответ» at 203.0.113.7 or 2001:db8:0:1::7
    at open (${homedir()}\\showbase\\dist\\apps\\host-cli\\main.js:120:7)
    at read (file:///D:/Игры%20Васи/ShowbaseData/rooms.mjs:3:1)
https://showbase.example/play.html?room=ABCD1234#secret wss://relay.example/x vasya@example.com
room ABCD 1234 device ${"a1".repeat(32)} id 00000000-0000-4000-8000-000000000001`);
	expect(text).toContain("main.js:120:7");
	expect(text).toContain("rooms.mjs:3:1");
	for (const personal of ["Анна", "Ленина", "секретный", "203.0", "2001:db8", homedir(), "Васи", "ABCD", "1234 ", "example", "a1a1", "00000000", "node:123"]) expect(text, personal).not.toContain(personal);
});

test("the diary outlives a restart, stays short and never fails", async () => {
	const path = await file();
	const first = new Journal(path);
	first.add("lobby_opened", { game: "lotomal 0.3.0", internet: true, rehearsal: false });
	first.add("process_failed", { what: "dist/apps/host-cli/main.js", code: 1, signal: null, said: 'Error: disk "D:\\x"' });
	const second = new Journal(path);
	expect(second.rows).toEqual(first.rows);
	for (let i = 0; i < 1000; i++) second.add("room_offline", { retryMs: i });
	expect(new Journal(path).rows.length).toBeLessThanOrEqual(600);
	expect((await readFile(path, "utf8")).split("\n").length).toBeLessThanOrEqual(602);
	const nowhere = new Journal(join(path, "no", "such", "folder"));
	nowhere.add("lobby_closed");
	expect(nowhere.rows).toHaveLength(1);
});

test("the report says what happened and names nobody", async () => {
	const journal = new Journal(await file(), () => now.at);
	journal.add("lobby_opened", { game: "quiz-board 0.4.0", internet: true, rehearsal: false });
	for (let i = 0; i < 3; i++) journal.add("no_direct_way", { reason: "network" });
	journal.add("process_failed", { what: "dist/apps/host-cli/main.js", code: 1, said: "TypeError: x is not a function\n    at main.js:1:2" });
	const text = report(journal.rows, now);
	expect(text).toContain("Игроков: 2, напрямую 1, через сервер 1, задержка обычная 310 мс, худшая 310 мс, обрывов 2");
	expect(text).toContain("Не в игре: failed network 1");
	expect(text).toContain("Ждут отправки раундов: 2");
	expect(text).toMatch(/у игрока нет прямого пути, причина: network \(подряд 3\)/);
	expect(text).toMatch(/процесс завершился, что: dist\/apps\/host-cli\/main\.js, код: 1, ошибка: TypeError: x is not a function/);
	for (const name of ["Аня", "Ани", "Борис", "Вера", "Глеб"]) expect(text).not.toContain(name);
	expect(report([], { ...now, running: false })).toContain("Лобби: нет");
	// The window takes a message of 256 KB at most.
	const long = new Journal(await file());
	for (let i = 0; i < 500; i++) long.add("message", { text: `${i} ${"слово ".repeat(200)}` });
	expect(report(long.rows, now).length).toBeLessThan(42000);
	expect(report(long.rows, now)).toContain("текст: 499");
});

// «Поле чудес» inside a room: who may do what, what each page is told, repeats, restarts and the rehearsal.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, test } from "vitest";
import { boxPoints } from "../games/wheel/rules.js";
import { type DeskView, type GameView, wheel, type YouView } from "../games/wheel/public/board.js";
import { openWheel, type WheelOptions } from "../games/wheel/showbase.js";
import type { RoomApp } from "../packages/sdk/index.js";
import type { Role } from "../packages/protocol/index.js";

const cleanup: (() => unknown)[] = [];
afterEach(async () => {
	for (const run of cleanup.splice(0).reverse()) await run();
});
async function temp() {
	const dir = await mkdtemp(join(tmpdir(), "showbase-wheel-"));
	cleanup.push(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));
	return dir;
}
const ticket = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const index = (kind: string, value?: number) => wheel.findIndex((s) => s.kind === kind && (value === undefined || s.value === value));
interface Frame {
	game?: GameView;
	desk?: DeskView;
	you?: YouView;
	ack?: string;
	ok?: boolean;
	code?: string;
	message?: string;
	seatTaken?: boolean;
}
/** The chance is a queue: the next sector or box the test wants, else the first one. */
function lobby(dir: string, options: Partial<WheelOptions> = {}) {
	const rounds: Record<string, unknown>[] = [];
	const luck: number[] = [];
	const time = { now: 1_000_000 };
	const app = openWheel({
		file: join(dir, "wheel.sqlite"), library: join(dir, "library"),
		link: (kind) => `https://showbase.example/wheel/?room=ABCD1234&role=${kind}`,
		round: (event) => rounds.push(event), host: { name: "Ведущая" },
		chance: (max) => Math.min(luck.shift() ?? 0, max - 1), clock: () => time.now, ...options,
	});
	cleanup.push(() => {
		try {
			app.close();
		} catch {}
	});
	return { app, rounds, luck, time };
}
let count = 0;
function screen(app: RoomApp, id: string, role: Role, key = `${id}/${++count}`) {
	const frames: Frame[] = [];
	const partial = new Map<string, string[]>();
	app.connect(key, { id, role, name: id, privateData: null }, (body) => {
		if (body.type === "app") return void frames.push(body as Frame);
		const part = body as { id: string; i: number; n: number; s: string };
		const list = partial.get(part.id) ?? [];
		list[part.i] = part.s;
		partial.set(part.id, list);
		if (list.filter(Boolean).length === part.n) frames.push(JSON.parse(list.join("")) as Frame);
	}, true);
	const last = <K extends keyof Frame>(name: K) => frames.findLast((f) => f[name] !== undefined)?.[name] as NonNullable<Frame[K]>;
	return {
		key, frames, last,
		game: () => last("game"), desk: () => last("desk"), you: () => last("you"),
		send(op: string, data: Record<string, unknown> = {}, cid = `c${++count}`) {
			app.receive(key, { op, cid, ...data });
			return frames.findLast((f) => f.ack === cid);
		},
	};
}
/** Three people from the site at the wheel and the word «Карусель». */
async function show(options: Partial<WheelOptions> = {}) {
	const dir = await temp();
	const room = lobby(dir, options);
	const owner = screen(room.app, "owner", "owner");
	const people = ["Аня", "Борис", "Вика"].map((name, n) => {
		const page = screen(room.app, `seat-${n}`, "player");
		room.app.receive(page.key, { op: "identify", ticket: ticket(n + 1), name });
		return page;
	});
	people.forEach((_, n) => {
		expect(owner.send("seat", { n, id: `seat-${n}` })).toMatchObject({ ok: true });
	});
	expect(owner.send("start", { word: "Карусель", hint: "Лошадки бегут по кругу" })).toMatchObject({ ok: true });
	/** The active player spins, the wheel stops, and a letter is named. */
	const move = async (page: ReturnType<typeof screen>, sector: number, letter?: string) => {
		room.luck.push(sector);
		expect(page.send("spin")).toMatchObject({ ok: true });
		room.time.now += 6000;
		await expect.poll(() => page.game().phase, { timeout: 9000 }).not.toBe("spin");
		return letter === undefined ? undefined : page.send("letter", { letter });
	};
	return { dir, ...room, owner, people: people as [typeof owner, typeof owner, typeof owner], move };
}
/** A fast clock for the turning wheel: the room asks the time once when the wheel starts. */
const quick = () => {
	let late = 0;
	return () => (late += 100_000);
};

test("everybody enters by one link, the organizer seats three, and the rest watch", async () => {
	const { app } = lobby(await temp());
	const owner = screen(app, "owner", "owner");
	expect(app.ready?.()).toMatchObject({ ok: false });
	expect(owner.send("seat-random")).toMatchObject({ ok: false, code: "EMPTY_HALL" });
	const pages = Array.from({ length: 6 }, (_, n) => screen(app, `p${n}`, "player"));
	for (const [n, page] of pages.entries()) app.receive(page.key, { op: "identify", ticket: ticket(n), name: `Игрок ${n}`, avatar: "https://static-cdn.jtvnw.net/a.png" });
	for (const n of [2, 3, 5]) expect(pages[n]?.send("hand", { up: true })).toMatchObject({ ok: true });
	await expect.poll(() => owner.desk().hall.filter((p) => p.hand).length).toBe(3);
	// Those who asked to play go first.
	expect(owner.send("seat-random")).toMatchObject({ ok: true });
	expect(owner.desk().setup.seats.map((s) => s?.id).sort()).toEqual(["p2", "p3", "p5"]);
	expect(pages.map((p) => p.you().seat).filter((n) => n >= 0).sort()).toEqual([0, 1, 2]);
	expect(pages[0]?.game().seats[0]).toMatchObject({ avatar: "https://static-cdn.jtvnw.net/a.png", online: true, desk: false });
	// A person at the table without a phone takes a seat by name.
	expect(owner.send("seat", { n: 1, name: "  Дед   Иван  " })).toMatchObject({ ok: true });
	expect(owner.desk().setup.seats[1]).toEqual({ id: null, name: "Дед Иван", online: true });
	expect(owner.send("seat", { n: 1, id: "nobody" })).toMatchObject({ ok: false, code: "AWAY" });
	expect(owner.send("task-ready")).toMatchObject({ ok: true });
	expect(app.ready?.()).toEqual({ ok: true, text: "Слово загадано." });
	expect(owner.send("start")).toMatchObject({ ok: true });
	expect(owner.game()).toMatchObject({ phase: "turn", title: "Тур 1", seats: [{}, { name: "Дед Иван", desk: true }, {}] });
	const played = owner.desk().hall.filter((p) => p.played).map((p) => p.id);
	expect(played).toHaveLength(2);
	// Those who have just played wait until the others have.
	expect(owner.send("reveal")).toMatchObject({ ok: true });
	expect(owner.send("next")).toMatchObject({ ok: true });
	owner.send("seat-random");
	const second = owner.desk().setup.seats.map((s) => s?.id);
	expect(second).toHaveLength(3);
	for (const id of played) expect(second).not.toContain(id);
});

test("only the player on the move moves; an operator runs the round without the word", async () => {
	const { app, owner, people: [anya, boris], luck } = await show({ clock: quick() });
	const watcher = screen(app, "eye", "spectator"), scene = screen(app, "obs", "overlay"), operator = screen(app, "op", "admin");
	const before = JSON.stringify(owner.game());
	for (const page of [watcher, scene]) for (const op of ["spin", "letter", "word", "pause", "start", "reveal"]) expect(page.send(op, { word: "Карусель", on: true })).toMatchObject({ ok: false, code: "FORBIDDEN" });
	expect(boris.send("spin")).toMatchObject({ ok: false, code: "NOT_YOUR_TURN" });
	expect(anya.send("pause", { on: true })).toMatchObject({ ok: false, code: "FORBIDDEN" });
	expect(anya.send("judge", { right: true })).toMatchObject({ ok: false, code: "FORBIDDEN" });
	for (const page of [owner, operator]) expect(page.send("spin")).toMatchObject({ ok: false, code: "PLAYER_MOVE" });
	for (const op of ["judge", "reveal", "next", "task-ready", "tasks-add", "wheel"]) expect(operator.send(op, { right: true })).toMatchObject({ ok: false, code: "FORBIDDEN" });
	expect(JSON.stringify(owner.game())).toBe(before);

	// The organizer answers for a player who speaks: now the phone waits.
	expect(operator.send("desk", { seat: 0, on: true })).toMatchObject({ ok: true });
	expect(anya.send("spin")).toMatchObject({ ok: false, code: "DESK_MOVE" });
	luck.push(index("points", 500));
	expect(operator.send("spin")).toMatchObject({ ok: true });
	await expect.poll(() => operator.game().phase).toBe("letter");
	expect(operator.send("letter", { letter: "к" })).toMatchObject({ ok: true });
	expect(operator.game().cells.join("")).toBe("К");
	expect(operator.send("desk", { seat: 0, on: false })).toMatchObject({ ok: true });
	expect(operator.send("pause", { on: true })).toMatchObject({ ok: true });
	expect(anya.send("spin")).toMatchObject({ ok: false, code: "PAUSED", message: "Игра на паузе." });
	expect(operator.send("score", { seat: 1, score: 300 })).toMatchObject({ ok: true });
	expect(operator.send("pause", { on: false })).toMatchObject({ ok: true });
	expect(owner.send("judge", {})).toMatchObject({ ok: false, code: "FORBIDDEN" });
	// «Верно» is said about the player on the screen: without the move it was pressed for it counts for nobody.
	expect(owner.send("judge", { right: true })).toMatchObject({ ok: false, code: "STALE" });
	expect(owner.send("judge", { right: true, mark: owner.game().mark })).toMatchObject({ ok: true });
	expect(watcher.game()).toMatchObject({ phase: "done", winner: 0 });
});

test("the word, the wrong guesses, the full box and the next task reach nobody but the organizer", async () => {
	const { app, owner, people, luck } = await show({ clock: quick() });
	const [anya] = people;
	const eyes = [...people, screen(app, "eye", "spectator"), screen(app, "obs", "overlay"), screen(app, "op", "admin")];
	expect(owner.send("tasks-add", { text: "Секретище — Следующий раунд" })).toMatchObject({ ok: true });
	for (const ch of "КАР") {
		luck.push(index("points", 400));
		expect(anya.send("spin")).toMatchObject({ ok: true });
		await expect.poll(() => anya.game().phase).toBe("letter");
		// The letter asks the chance for the full box as well.
		luck.push(1);
		expect(anya.send("letter", { letter: ch })).toMatchObject({ ok: true });
	}
	expect(anya.game()).toMatchObject({ phase: "box", box: { picked: null, full: null } });
	expect(anya.send("box", { box: 1 })).toMatchObject({ ok: true });
	expect(anya.game().box).toEqual({ picked: 1, full: true });
	expect(anya.game().seats[0]?.score).toBe(1200 + boxPoints);
	expect(anya.send("word", { word: "Карандаш" })).toMatchObject({ ok: true });
	for (const page of eyes) app.receive(page.key, { op: "hello" });
	for (const page of eyes) {
		const all = JSON.stringify(page.frames).toUpperCase();
		for (const secret of ["КАРУСЕЛЬ", "КАРАНДАШ", "СЕКРЕТИЩЕ", "СЛЕДУЮЩИЙ РАУНД"]) expect(all, `${page.key} ${secret}`).not.toContain(secret);
		// A closed place says nothing about its letter.
		expect(page.game().cells).toEqual(["К", "А", "Р", "", "", "", "", ""]);
	}
	expect(owner.desk()).toMatchObject({ word: "КАРУСЕЛЬ" });
	expect(owner.frames.findLast((f) => f.desk?.tasks)?.desk?.tasks).toMatchObject([{ word: "СЕКРЕТИЩЕ", used: 0 }]);
	for (const page of eyes) expect(page.frames.some((f) => f.desk?.tasks)).toBe(false);
	expect(eyes.at(-1)?.desk()).not.toHaveProperty("word");
	expect(eyes.at(-1)?.desk()).not.toHaveProperty("tasks");
	expect(eyes[0]?.frames.every((f) => f.desk === undefined)).toBe(true);
});

test("a repeated command has one effect, even after the Host restarts in the middle of a spin", async () => {
	const { dir, app, owner, people: [anya], move, luck, time } = await show();
	await move(anya, index("points", 750), "к");
	expect(anya.game().seats[0]?.score).toBe(750);
	luck.push(index("points", 500));
	expect(anya.send("spin", {}, "lost-ack")).toMatchObject({ ok: true });
	const turning = anya.game().spin;
	expect(turning).toMatchObject({ index: index("points", 500) });
	const task = owner.desk().word;
	app.close();

	const again = lobby(dir, { clock: () => time.now });
	const back = screen(again.app, "seat-0", "player"), desk = screen(again.app, "owner", "owner");
	expect(back.game()).toMatchObject({ phase: "spin", spin: turning, seats: [{ name: "Аня", score: 750, online: true }, { name: "Борис", online: false }, {}] });
	expect(desk.desk().word).toBe(task);
	time.now += 6000;
	// The page that lost the answer asks again and hears the same: the wheel does not turn twice.
	expect(back.send("spin", {}, "lost-ack")).toMatchObject({ ok: true });
	await expect.poll(() => back.game().phase, { timeout: 9000 }).toBe("letter");
	expect(back.game()).toMatchObject({ sector: index("points", 500), spin: turning });
	expect(back.send("letter", { letter: "А" }, "once")).toMatchObject({ ok: true });
	expect(back.send("letter", { letter: "А" }, "once")).toMatchObject({ ok: true });
	expect(back.send("letter", { letter: "А" }, "twice")).toMatchObject({ ok: false });
	expect(back.game().seats[0]?.score).toBe(1250);
	expect(back.game().cells.join("|")).toBe("К|А||||||");
}, 30_000);

test("a finished round is reported once, with places and tickets only for accounts", async () => {
	const { dir, app, owner, rounds, people: [anya, boris], time } = await show();
	expect(owner.send("score", { seat: 2, score: 900 })).toMatchObject({ ok: true });
	expect(anya.send("word", { word: "нет" })).toMatchObject({ ok: true });
	time.now += 61_000;
	expect(boris.send("word", { word: "карусель" })).toMatchObject({ ok: true });
	expect(rounds).toEqual([{
		round: "1000000/1", seconds: 61, drawn: 0,
		players: [
			{ name: "Аня", ticket: ticket(1), score: 0, won: false, rank: 3, seconds: 61 },
			{ name: "Борис", ticket: ticket(2), score: 0, won: true, rank: 1, seconds: 61 },
			{ name: "Вика", ticket: ticket(3), score: 900, won: false, rank: 2, seconds: 61 },
			{ organizer: true, showman: true, won: false, rank: null, seconds: 61 },
		],
	}]);
	app.close();
	const again = lobby(dir);
	expect(again.rounds).toEqual([]);
	expect(screen(again.app, "eye", "spectator").game()).toMatchObject({ phase: "done", winner: 1, finalists: ["Борис"] });
});

test("another account in the same tab does not take over a seat; a lost player is seen by everybody", async () => {
	const { app, owner, people: [anya, boris] } = await show();
	app.receive(anya.key, { op: "identify", ticket: ticket(99), name: "Чужой" });
	expect(anya.last("seatTaken")).toBe(true);
	expect(owner.game().seats[0]?.name).toBe("Аня");
	// A name does not change in the middle of a round.
	app.receive(anya.key, { op: "identify", ticket: ticket(1), name: "Другое имя" });
	expect(owner.game().seats[0]?.name).toBe("Аня");
	app.disconnect(anya.key);
	expect(boris.game().seats[0]).toMatchObject({ name: "Аня", online: false });
	const back = screen(app, "seat-0", "player");
	expect(back.you()).toMatchObject({ seat: 0, name: "Аня" });
	expect(boris.game().seats[0]?.online).toBe(true);
	expect(back.send("spin")).toMatchObject({ ok: true });
});

test("«Верно» pressed for one player never counts for the next one", async () => {
	const { app, owner, people: [anya] } = await show();
	const operator = screen(app, "op", "admin");
	const seen = owner.game().mark;
	expect(operator.send("turn", { seat: 1 })).toMatchObject({ ok: true });
	expect(owner.send("judge", { right: true, mark: seen })).toMatchObject({ ok: false, code: "STALE", message: expect.stringContaining("Борис") });
	expect(owner.game()).toMatchObject({ phase: "turn", turn: 1, winner: null });
	// The move may come back to the same player: it is another move all the same.
	expect(operator.send("turn", { seat: 0 })).toMatchObject({ ok: true });
	expect(owner.send("judge", { right: false, mark: seen })).toMatchObject({ ok: false, code: "STALE" });
	expect(anya.send("spin", { mark: seen })).toMatchObject({ ok: false, code: "STALE" });
	expect(anya.send("spin", { mark: anya.game().mark })).toMatchObject({ ok: true });
	// Two people correct the same points: the second one is told what they are now.
	expect(operator.send("score", { seat: 2, was: 0, score: 500 })).toMatchObject({ ok: true });
	expect(owner.send("score", { seat: 2, was: 0, score: 700 })).toMatchObject({ ok: false, code: "STALE", message: expect.stringContaining("500") });
	expect(owner.game().seats[2]?.score).toBe(500);
});

test("a result the disk has not taken is told again, also after a restart, and keeps its accounts", async () => {
	let full = true;
	const told: Record<string, unknown>[] = [];
	const round = (event: Record<string, unknown>) => {
		if (full) throw Error("no space");
		told.push(event);
	};
	const { dir, app, owner } = await show({ round });
	app.close();
	// The program starts again in the middle of the round, and only the organizer's page is there.
	const second = lobby(dir, { round });
	const desk = screen(second.app, "owner", "owner");
	expect(desk.send("judge", { right: true, mark: owner.game().mark })).toMatchObject({ ok: true });
	expect(desk.game()).toMatchObject({ phase: "done", winner: 0 });
	second.app.close();
	full = false;
	const third = lobby(dir, { round });
	expect(told).toMatchObject([{ round: "1000000/1", players: [{ name: "Аня", ticket: ticket(1), won: true }, { ticket: ticket(2) }, { ticket: ticket(3) }, { organizer: true }] }]);
	third.app.close();
	lobby(dir, { round });
	expect(told).toHaveLength(1);
});

test("after a restart a seat still belongs to its account, whose ticket the site may have renewed", async () => {
	const dir = await temp();
	const person = "a".repeat(64);
	const first = lobby(dir);
	const page = screen(first.app, "seat-0", "player");
	first.app.receive(page.key, { op: "identify", ticket: ticket(1), person, name: "Аня" });
	first.app.close();
	const { app } = lobby(dir);
	const other = screen(app, "seat-0", "player");
	app.receive(other.key, { op: "identify", ticket: ticket(2), person: "b".repeat(64), name: "Чужой" });
	expect(other.last("seatTaken")).toBe(true);
	app.receive(other.key, { op: "identify", ticket: ticket(2), name: "Чужой" });
	expect(other.you().name).toBe("Аня");
	const back = screen(app, "seat-0", "player");
	app.receive(back.key, { op: "identify", ticket: ticket(3), person, name: "Анна" });
	expect(back.last("seatTaken")).toBeUndefined();
	expect(back.you().name).toBe("Анна");
	// None of it is in a frame.
	for (const secret of [person, ticket(1), ticket(3)]) expect(JSON.stringify([...other.frames, ...back.frames])).not.toContain(secret);
});

test("a game this version cannot read is put aside, not lost and not a lobby that never opens", async () => {
	const { dir, app } = await show();
	app.close();
	const db = new DatabaseSync(join(dir, "wheel.sqlite"));
	db.exec("UPDATE game SET json=replace(json,'\"v\":1','\"v\":2')");
	const { app: again } = lobby(dir);
	const owner = screen(again, "owner", "owner");
	expect(owner.game().phase).toBe("setup");
	expect(owner.desk().log?.at(-1)?.text).toContain("не удалось прочитать");
	expect(String(db.prepare("SELECT json FROM unread").get()?.json)).toContain("КАРУСЕЛЬ");
	db.close();
});

test("words added by a press that failed halfway are in the list once", async () => {
	const dir = await temp();
	const { app } = lobby(dir);
	const owner = screen(app, "owner", "owner");
	const db = new DatabaseSync(join(dir, "wheel.sqlite"));
	db.exec("CREATE TRIGGER stop_write BEFORE INSERT ON answers BEGIN SELECT RAISE(ABORT,'full'); END;");
	expect(owner.send("tasks-add", { text: "Корона — На голове" }, "press")).toMatchObject({ ok: false, code: "INTERNAL" });
	db.exec("DROP TRIGGER stop_write");
	db.close();
	expect(owner.send("tasks-add", { text: "Корона — На голове" }, "press")).toMatchObject({ ok: true });
	app.receive(owner.key, { op: "hello" });
	expect(owner.desk().tasks).toHaveLength(1);
});

test("broken requests change nothing", async () => {
	const { app, owner, people: [anya] } = await show();
	const before = JSON.stringify(owner.game());
	for (const payload of [null, 5, "x", [], {}, { op: "spin" }, { op: 7, cid: "a" }, { op: "spin", cid: "<script>" }]) app.receive(anya.key, payload);
	app.receive("nobody", { op: "spin", cid: "x" });
	for (const [op, data] of [["letter", { letter: 5 }], ["letter", {}], ["word", { word: {} }], ["word", { word: "" }], ["open", { place: "0" }], ["box", {}], ["letters", { letters: "АБВ" }], ["__proto__", {}]] as const)
		expect(anya.send(op, data)).toMatchObject({ ok: false });
	for (const [op, data] of [["seat", { n: 9 }], ["score", { seat: "0", score: "5" }], ["turn", {}], ["kind", { kind: "other" }], ["task-pick", { id: "none" }], ["tasks-add", { text: "без задания" }], ["sector", { index: 1 }]] as const)
		expect(owner.send(op, data)).toMatchObject({ ok: false });
	expect(JSON.stringify(owner.game())).toBe(before);
});

test("the list of words serves every lobby; ready words do not repeat until all were played", async () => {
	const dir = await temp();
	const first = lobby(dir, { chance: (max) => max - 1 });
	const owner = screen(first.app, "owner", "owner");
	expect(owner.send("tasks-add", { text: "Маяк — Светит кораблям\nКот — Мурлычет" })).toMatchObject({ ok: true });
	const id = owner.desk().tasks?.[0]?.id;
	expect(owner.send("task-pick", { id })).toMatchObject({ ok: true });
	owner.send("seat", { n: 0, name: "Гость" });
	// The list goes to the page only when it has changed; a page that asks for everything gets it.
	expect(owner.desk()).not.toHaveProperty("tasks");
	first.app.receive(owner.key, { op: "hello" });
	expect(owner.desk().tasks).toHaveLength(2);
	expect(owner.send("start")).toMatchObject({ ok: true });
	expect(owner.desk().tasks).toMatchObject([{ word: "МАЯК", used: 1 }, { word: "КОТ", used: 0 }]);
	owner.send("reveal");
	const seen = new Set<string>();
	for (let n = 0; n < 12; n++) {
		owner.send("next");
		owner.send("new-game");
		owner.send("task-ready");
		owner.send("seat", { n: 0, name: "Гость" });
		expect(owner.send("start")).toMatchObject({ ok: true });
		seen.add(owner.desk().word ?? "");
		owner.send("reveal");
	}
	expect(seen.size).toBe(12);
	first.app.close();
	const other = lobby(await temp(), { library: join(dir, "library") });
	const next = screen(other.app, "owner", "owner");
	expect(next.desk().tasks).toHaveLength(2);
	expect(next.send("task-del", { id })).toMatchObject({ ok: true });
	expect(next.desk().tasks).toMatchObject([{ word: "КОТ" }]);
});

test("a rehearsal plays a whole game with test players and leaves the words unspent", async () => {
	const dir = await temp();
	let seed = 7;
	const { app } = lobby(dir, {
		practice: 3, pause: () => 0, clock: quick(),
		chance: (max) => {
			seed = (seed * 1103515245 + 12345) % 2147483648;
			return Math.floor((seed / 2147483648) * max);
		},
	});
	const owner = screen(app, "owner", "owner");
	expect(owner.desk().hall.map((p) => p.name)).toEqual(["Аня (тест)", "Борис (тест)", "Вика (тест)"]);
	const titles: string[] = [];
	for (let n = 0; n < 5; n++) {
		owner.send("seat-random");
		expect(owner.send("task-ready")).toMatchObject({ ok: true });
		expect(owner.send("start")).toMatchObject({ ok: true });
		titles.push(owner.game().title);
		await expect.poll(() => owner.game().phase, { timeout: 8000, interval: 5 }).toBe("done");
		expect(owner.game().winner).not.toBeNull();
		expect(owner.send("next")).toMatchObject({ ok: true });
	}
	expect(titles).toEqual(["Тур 1", "Тур 2", "Тур 3", "Финал", "Суперигра"]);
	app.close();
	const real = lobby(dir);
	const spent = screen(real.app, "owner", "owner");
	expect(spent.desk().hall).toEqual([]);
}, 30_000);

test("a person the organizer removed gives the place in the next round back", async () => {
	const { app } = lobby(await temp());
	const owner = screen(app, "owner", "owner");
	const anya = screen(app, "anya", "player");
	screen(app, "boris", "player");
	owner.send("seat", { n: 0, id: "anya" });
	expect(owner.desk().setup.seats[0]).toMatchObject({ id: "anya", online: true });
	app.remove?.("anya");
	app.disconnect(anya.key);
	expect(owner.desk().setup.seats[0]).toBeNull();
	expect(owner.desk().hall.map((p) => p.id)).toEqual(["boris"]);
});

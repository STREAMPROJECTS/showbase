// The poker table inside a room: who may do what, what each page is told, repeats, restarts, cameras and the rehearsal.
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Card, DeskView, Frame as Page, GameView, YouView } from "../games/poker/public/table.js";
import { openPoker, type PokerOptions } from "../games/poker/showbase.js";
import type { CameraNews, RoomApp, RoomCameras } from "../packages/sdk/index.js";
import type { Role } from "../packages/protocol/index.js";

const cleanup: (() => unknown)[] = [];
// The clock and the timers of the room are the test's: a pause of eight seconds passes at once.
beforeEach(() => void vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] }));
const pass = (ms: number) => vi.advanceTimersByTime(ms);
afterEach(async () => {
	vi.useRealTimers();
	for (const run of cleanup.splice(0).reverse()) await run();
});
async function temp() {
	const dir = await mkdtemp(join(tmpdir(), "showbase-poker-"));
	cleanup.push(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }));
	return dir;
}
const ticket = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
interface Frame extends Omit<Page, "you"> {
	you?: YouView;
	ack?: string;
	ok?: boolean;
	code?: string;
	message?: string;
	seatTaken?: boolean;
}
function lobby(dir: string, options: Partial<PokerOptions> = {}) {
	const rounds: Record<string, unknown>[] = [];
	const app = openPoker({
		file: join(dir, "poker.sqlite"), link: (kind) => `https://showbase.example/poker/?room=ABCD1234&role=${kind}`,
		round: (event) => rounds.push(event), host: { name: "Ведущая" }, ...options,
	});
	cleanup.push(() => {
		try {
			app.close();
		} catch {}
	});
	return { app, rounds };
}
let count = 0;
function screen(app: RoomApp, id: string, role: Role, key = `${id}/${++count}`) {
	const frames: Frame[] = [];
	const raw: string[] = [];
	const partial = new Map<string, string[]>();
	app.connect(key, { id, role, name: id, privateData: null }, (body) => {
		if (body.type === "app") {
			raw.push(JSON.stringify(body));
			return void frames.push(body as Frame);
		}
		const part = body as { id: string; i: number; n: number; s: string };
		const list = partial.get(part.id) ?? [];
		list[part.i] = part.s;
		partial.set(part.id, list);
		if (list.filter(Boolean).length !== part.n) return;
		raw.push(list.join(""));
		frames.push(JSON.parse(list.join("")) as Frame);
	}, true);
	const last = <K extends keyof Frame>(name: K) => frames.findLast((f) => f[name] !== undefined)?.[name] as NonNullable<Frame[K]>;
	const send = (op: string, data: Record<string, unknown> = {}, cid = `c${++count}`) => {
		app.receive(key, { op, cid, ...data });
		return frames.findLast((f) => f.ack === cid);
	};
	return {
		id, key, frames, raw, last, send,
		game: (): GameView => last("game"), desk: (): DeskView => last("desk"), you: (): YouView => last("you"),
		/** A press carries the decision it was made for. */
		press: (op: string, data: Record<string, unknown> = {}) => send(op, { mark: last("game").mark, ...data }),
	};
}
type Screen = ReturnType<typeof screen>;
async function table(names: string[], options: Partial<PokerOptions> = {}) {
	const dir = await temp();
	const room = lobby(dir, options);
	const owner = screen(room.app, "owner", "owner");
	const people = names.map((name, n) => {
		const page = screen(room.app, `seat-${n}`, "player");
		room.app.receive(page.key, { op: "identify", ticket: ticket(n + 1), name });
		return page;
	});
	for (const [n, page] of people.entries()) expect(owner.send("seat", { n, id: page.id })).toMatchObject({ ok: true });
	return { ...room, dir, owner, people };
}
const active = (people: Screen[]) => people.find((p) => p.you().turn) as Screen;
/** Everybody puts everything in until one is left with all the chips. */
function toTheEnd(people: Screen[], owner: Screen) {
	for (let i = 0; i < 400 && owner.game().phase === "play"; i++) {
		const page = active(people);
		if (!page) {
			for (const p of people) if (owner.game().chairs[p.you().seat]?.rebuy === "open") p.send("rebuy", { yes: false });
			pass(1000);
			continue;
		}
		const { turn } = page.you();
		page.press(...((turn?.raise ? ["raise", { to: turn.raise.max }] : [turn?.check ? "check" : "call"]) as [string, Record<string, unknown>?]));
	}
}

test("closed cards reach nobody but their owner; the scene gets them only when the organizer has allowed it", async () => {
	const { app, owner, people } = await table(["Аня", "Борис", "Вика"]);
	const viewer = screen(app, "viewer", "spectator"), scene = screen(app, "scene", "overlay"), admin = screen(app, "admin", "admin"), hall = screen(app, "hall", "player");
	expect(owner.send("start")).toMatchObject({ ok: true });
	const cards = people.map((p) => p.you().cards);
	expect(cards.flat()).toHaveLength(6);
	expect(new Set(cards.flat()).size).toBe(6);
	const everyone: [Screen, Card[]][] = [...people.map((p, n): [Screen, Card[]] => [p, cards[n] as Card[]]), ...[owner, viewer, scene, admin, hall].map((p): [Screen, Card[]] => [p, []])];
	const leaked = () => everyone.flatMap(([page, own]) => cards.flat().filter((card) => !own.includes(card) && page.raw.some((text) => text.includes(`"${card}"`))).map((card) => `${page.id}:${card}`));
	expect(leaked()).toEqual([]);
	// The flop is laid: neither the closed cards nor the rest of the deck are in any message.
	for (let i = 0; i < 3; i++) active(people).press(active(people).you().turn?.check ? "check" : "call");
	expect(owner.game().board).toHaveLength(3);
	const board = owner.game().board;
	expect(leaked().filter((x) => !board.some((card) => x.endsWith(card)))).toEqual([]);
	expect(scene.last("holes")).toBeUndefined();
	owner.send("scene", { key: "cards", on: true });
	expect(scene.last("holes")?.slice(0, 3)).toEqual(cards);
	expect(viewer.frames.some((f) => f.holes)).toBe(false);
	// A thrown hand is not shown to the audience either.
	const page = active(people);
	page.press("fold");
	expect(scene.last("holes")?.[page.you().seat]).toBeNull();
});

test("each role has its own rights", async () => {
	const { app, owner, people } = await table(["Аня", "Борис"]);
	const admin = screen(app, "admin", "admin"), viewer = screen(app, "viewer", "spectator"), hall = screen(app, "hall", "player");
	for (const [page, op, data] of [
		[admin, "start", {}], [admin, "rules", { change: { turn: 15 } }], [admin, "scene", { key: "cards", on: true }], [admin, "sit", { seat: 5 }],
		[viewer, "sit", { seat: 5 }], [viewer, "pause", { on: true }], [people[0], "seat", { n: 6, id: "hall" }], [people[0], "grant", { n: 0, yes: true }],
		[people[0], "start", {}], [hall, "stand", {}], [hall, "fold", {}],
	] as [Screen, string, Record<string, unknown>][])
		expect(page.send(op, data), `${page.id} ${op}`).toMatchObject({ ok: false });
	// The hall asks; the organizer or an operator seats. «Садятся сами» lets people in without asking.
	expect(hall.send("sit", { seat: 5 })).toMatchObject({ code: "ASK_FIRST" });
	hall.send("hand", { up: true });
	expect(hall.you().hand).toBe(true);
	expect(admin.send("seat", { n: 5, id: "hall" })).toMatchObject({ ok: true });
	expect(hall.you()).toMatchObject({ seat: 5, hand: false });
	expect(hall.send("stand")).toMatchObject({ ok: true });
	owner.send("free", { on: true });
	expect(hall.send("sit", { seat: 5 })).toMatchObject({ ok: true });
	expect(hall.send("sit", { seat: 0 })).toMatchObject({ code: "CHAIR_TAKEN" });
	// The organizer plays too and sees only their own cards.
	expect(owner.send("sit", { seat: 3 })).toMatchObject({ ok: true });
	expect(owner.send("start")).toMatchObject({ ok: true });
	expect(owner.you().cards).toHaveLength(2);
	expect(people[0]?.you().cards.some((card) => owner.raw.some((text) => text.includes(`"${card}"`)))).toBe(false);
	expect(admin.desk().join).toBeUndefined();
	expect(owner.desk().join?.url).toContain("/poker/?room=ABCD1234");
});

test("a repeated press has one effect, a late one has none", async () => {
	const { owner, people } = await table(["Аня", "Борис", "Вика"]);
	owner.send("start");
	const page = active(people);
	const mark = page.game().mark;
	const { stack } = page.game().chairs[page.you().seat] as { stack: number };
	expect(page.send("raise", { to: 300, mark }, "same")).toMatchObject({ ok: true });
	const now = owner.game();
	expect(page.send("raise", { to: 300, mark }, "same")).toMatchObject({ ok: true });
	expect(owner.game()).toEqual(now);
	expect(owner.game().chairs[page.you().seat]?.stack).toBe(stack - 300);
	// The page still showed the old decision.
	expect(active(people).send("fold", { mark })).toMatchObject({ code: "STALE" });
	expect(page.press("call")).toMatchObject({ ok: false });
	expect(active(people).press("raise", { to: 301 })).toMatchObject({ ok: false });
	expect(active(people).press("raise", { to: 1e9 })).toMatchObject({ ok: false });
	expect(active(people).press("raise", { to: "много" })).toMatchObject({ ok: false });
});

test("a tournament ends with one winner and one report of everybody's place", async () => {
	const { owner, people, rounds } = await table(["Аня", "Борис", "Вика", "Гоша"]);
	owner.send("rules", { change: { rebuys: 0, level: 3, break: 0 } });
	expect(owner.send("start")).toMatchObject({ ok: true });
	toTheEnd(people, owner);
	const g = owner.game();
	expect(g.phase).toBe("over");
	expect(g.places?.map((p) => p.place)).toEqual([1, 2, 3, 4]);
	expect(g.chairs[g.winner as number]?.stack).toBe(40_000);
	expect(rounds).toHaveLength(1);
	const players = rounds[0]?.players as { name: string; won: boolean; rank: number | null; score?: number; ticket?: string; organizer?: boolean }[];
	expect(players.filter((p) => p.won)).toHaveLength(1);
	expect(players.filter((p) => !p.organizer).map((p) => [p.rank, Boolean(p.ticket)])).toEqual([[1, true], [2, true], [3, true], [4, true]]);
	expect(players[0]?.score).toBe(40_000);
	// The same people play again from the beginning.
	expect(owner.send("new-game")).toMatchObject({ ok: true });
	expect(owner.game()).toMatchObject({ phase: "setup", winner: null });
	expect(owner.game().chairs.filter(Boolean).map((c) => c?.stack)).toEqual([10_000, 10_000, 10_000, 10_000]);
});

test("new chips come only from the organizer, and nobody gets them by leaving and coming back", async () => {
	let n = 7;
	const chance = (max: number) => {
		n = (n * 48271) % 2147483647;
		return n % max;
	};
	const { owner, people } = await table(["Аня", "Борис", "Вика"], { chance });
	owner.send("free", { on: true });
	owner.send("start");
	for (let i = 0; i < 40 && !owner.game().chairs.some((c) => c?.rebuy === "open"); i++) {
		const page = active(people);
		if (page) page.press(...((page.you().turn?.raise ? ["raise", { to: page.you().turn?.raise?.max }] : ["call"]) as [string, Record<string, unknown>?]));
		else pass(500);
	}
	const poor = people.find((p) => owner.game().chairs[p.you().seat]?.rebuy === "open") as Screen;
	const seat = poor.you().seat;
	expect(poor.send("rebuy", { yes: true })).toMatchObject({ ok: true });
	expect(owner.game().chairs[seat]).toMatchObject({ stack: 0, rebuy: "asked" });
	expect(poor.send("grant", { n: seat, yes: true })).toMatchObject({ code: "FORBIDDEN" });
	expect(owner.send("grant", { n: seat, yes: true })).toMatchObject({ ok: true });
	expect(owner.game().chairs[seat]).toMatchObject({ stack: 10_000, rebuy: "none" });
	expect(poor.send("stand")).toMatchObject({ ok: true });
		expect(poor.send("sit", { seat: 7 })).toMatchObject({ code: "ASK_FIRST" });
});

test("a closed program brings back the same cards on pause; the cards of the others stay closed", async () => {
	const { app, owner, people, dir } = await table(["Аня", "Борис", "Вика"]);
	owner.send("start");
	active(people).press("raise", { to: 400 });
	const before = owner.game();
	const cards = people.map((p) => p.you().cards);
	app.close();
	const again = lobby(dir);
	const desk = screen(again.app, "owner", "owner");
	expect(desk.game()).toMatchObject({ pause: "restart", hand: before.hand, mark: before.mark, until: null });
	expect(desk.game().chairs.map((c) => c?.stack)).toEqual(before.chairs.map((c) => c?.stack));
	const back = people.map((p) => screen(again.app, p.id, "player"));
	expect(back.map((p) => p.you().cards)).toEqual(cards);
	expect(back.find((p) => p.you().turn)).toBeUndefined();
	expect(desk.send("pause", { on: false })).toMatchObject({ ok: true });
	expect(active(back).press("call")).toMatchObject({ ok: true });
});

test("whoever does not answer is played for, and coming back is enough to be asked again", async () => {
	const { app, owner, people } = await table(["Аня", "Борис", "Вика"]);
	owner.send("rules", { change: { turn: 15 } });
	owner.send("start");
	const page = active(people);
	const seat = page.you().seat;
	pass(17_000);
	expect(owner.game().chairs[seat]).toMatchObject({ away: true, state: "fold" });
	app.disconnect(page.key);
	expect(owner.game().chairs[seat]?.online).toBe(false);
	const back = screen(app, page.id, "player");
	expect(owner.game().chairs[seat]).toMatchObject({ away: false, online: true });
	expect(back.you().seat).toBe(seat);
});

test("cameras: only the table, the organizer and the scene see them; a hidden or left chair sends nothing", async () => {
	const calls: unknown[][] = [];
	const tell = new Map<string, (news: CameraNews) => void>();
	const cameras: RoomCameras = {
		available: true,
		open: (id, say, local) => {
			calls.push(["open", id, local]);
			tell.set(id, say);
		},
		answer: (id, n, sdp) => void calls.push(["answer", id, n, sdp]),
		place: (id, slot, sends) => void calls.push(["place", id, slot, sends]),
		cover: (slot, off) => void calls.push(["cover", slot, off]),
		focus: (slot) => void calls.push(["focus", slot]),
		close: (id) => void calls.push(["close", id]),
	};
	const { app, owner, people } = await table(["Аня", "Борис"], { cameras });
	const [anna, boris] = people as [Screen, Screen];
	const hall = screen(app, "hall", "player"), viewer = screen(app, "viewer", "spectator"), scene = screen(app, "scene", "overlay");
	const last = (what: string, id: string | number) => calls.findLast((c) => c[0] === what && c[1] === id);
	for (const page of [hall, viewer]) {
		page.send("camera", { open: true });
		expect(page.last("camera")).toEqual({ off: "unavailable" });
		page.send("cam", { video: true, audio: true });
	}
	for (const page of [anna, boris, owner, scene]) page.send("camera", { open: true });
	expect(calls.filter((c) => c[0] === "open").map((c) => [c[1], c[2]])).toEqual([[anna.key, false], [boris.key, false], [owner.key, true], [scene.key, true]]);
	tell.get(anna.key)?.({ offer: "v=0", n: 1 });
	expect(anna.last("camera")).toEqual({ offer: "v=0", n: 1 });
	anna.send("camera", { answer: "v=0", n: 1 });
	expect(last("answer", anna.key)).toEqual(["answer", anna.key, 1, "v=0"]);
	expect(owner.game().chairs[0]).toMatchObject({ video: false, audio: false });
	anna.send("cam", { video: true, audio: true });
	expect(last("place", anna.key)).toEqual(["place", anna.key, 0, { video: true, audio: true }]);
	expect(boris.game().chairs[0]).toMatchObject({ video: true, audio: true });
	// The scene sends nothing of its own whatever it says.
	scene.send("cam", { video: true, audio: true });
	expect(last("place", scene.key)).toEqual(["place", scene.key, null, { video: false, audio: false }]);
	owner.send("cam", { video: true, audio: false });
	expect(last("place", owner.key)?.[2]).toBe(8);
	expect(boris.game().host).toMatchObject({ video: true, audio: false });
	owner.send("cover", { n: 0, on: true });
	expect(last("cover", 0)?.[2]).toEqual({ video: true, audio: true });
	expect(boris.game().chairs[0]).toMatchObject({ video: false, audio: false, covered: true });
	// Another chair before the start keeps the camera; leaving the table turns it off.
	owner.send("cover", { n: 0, on: false });
	owner.send("seat", { n: 6, id: anna.id });
	expect(last("place", anna.key)?.[2]).toBe(6);
	anna.send("stand");
	expect(last("close", anna.key)).toBeDefined();
	app.disconnect(boris.key);
	expect(last("close", boris.key)).toBeDefined();
});

test("a rehearsal plays by itself with test players", async () => {
	const dir = await temp();
	const { app, rounds } = lobby(dir, { practice: 4, pause: () => 1 });
	const owner = screen(app, "owner", "owner");
	expect(owner.game().chairs.filter(Boolean)).toHaveLength(4);
	owner.send("rules", { change: { stack: 5000, level: 3, rebuys: 0 } });
	expect(owner.send("start")).toMatchObject({ ok: true });
	for (let i = 0; i < 600 && owner.game().hand < 6 && owner.game().phase === "play"; i++) pass(500);
	expect(owner.game().hand).toBeGreaterThanOrEqual(3);
	const chips = (g: GameView) => g.chairs.reduce((n, c) => n + (c?.stack ?? 0) + (g.stage === "done" ? 0 : (c?.bet ?? 0)), 0) + (g.stage === "done" ? 0 : g.pots.reduce((a, b) => a + b, 0));
	for (const f of owner.frames) if (f.game?.phase === "play") expect(chips(f.game)).toBe(20_000);
	expect(rounds.length).toBe(owner.game().phase === "over" ? 1 : 0);
});

// ---- found by a review of the finished game ----
/** Everybody but one throws the cards away. */
function thrown(people: Screen[]) {
	while (active(people)) active(people).press("fold");
}
test("the cards of somebody who has left are not shown to the next person in the chair, nor by them", async () => {
	const { app, owner, people } = await table(["Аня", "Борис", "Вика"]);
	const late = screen(app, "late", "player");
	owner.send("start");
	const seat = people.findIndex((p) => p === active(people));
	const cards = people[seat]?.you().cards as Card[];
	thrown(people);
	expect(people[seat]?.send("stand")).toMatchObject({ ok: true });
	expect(owner.send("seat", { n: seat, id: late.id })).toMatchObject({ ok: true });
	expect(late.you()).toMatchObject({ seat, cards: [], canShow: false });
	expect(late.send("show")).toMatchObject({ code: "NO_CARDS" });
	expect(owner.game().chairs[seat]).toMatchObject({ state: "idle", deed: null, cards: null, won: 0 });
	for (const page of [late, owner]) for (const card of cards) expect(page.raw.some((text) => text.includes(`"${card}"`))).toBe(false);
});
test("one account has one chair, however many pages it has open", async () => {
	const { app, owner, people } = await table(["Аня", "Борис"]);
	const person = "a".repeat(64);
	const [first, second, third] = ["tab-1", "tab-2", "tab-3"].map((id, n) => {
		const page = screen(app, id, "player");
		app.receive(page.key, { op: "identify", ticket: ticket(20 + n), person, name: "Дважды" });
		return page;
	}) as [Screen, Screen, Screen];
	expect(owner.send("seat-random")).toMatchObject({ ok: true });
	expect([first, second, third].filter((p) => p.you().seat >= 0)).toHaveLength(1);
	const [out] = [first, second, third].filter((p) => p.you().seat < 0) as [Screen];
	owner.send("free", { on: true });
	expect(out.send("sit", { seat: 7 })).toMatchObject({ code: "SEATED" });
	expect(owner.send("seat", { n: 7, id: out.id })).toMatchObject({ code: "SEATED" });
	owner.send("start");
	([first, second, third].find((p) => p.you().seat >= 0) as Screen).send("stand");
	expect(out.send("sit", { seat: 7 })).toMatchObject({ code: "ASK_FIRST" });
	expect(people).toHaveLength(2);
});
test("somebody who is removed loses the chair even before opening the page again, and after the end", async () => {
	const { app, owner, people, dir } = await table(["Аня", "Борис"]);
	const plain = screen(app, "plain", "player");
	owner.send("seat", { n: 5, id: plain.id });
	owner.send("start");
	app.close();
	const { app: again } = lobby(dir);
	const desk = screen(again, "owner", "owner");
	expect(desk.game().chairs[5]).toMatchObject({ online: false });
	again.remove?.("plain");
	desk.send("pause", { on: false });
	const back = people.map((p) => screen(again, p.id, "player"));
	thrown(back);
	expect(desk.game().chairs[5]).toBeNull();
	pass(10_000);
	toTheEnd(back, desk);
	expect(desk.game().phase).toBe("over");
	expect(back[0]?.send("stand")).toMatchObject({ ok: true });
	expect(back[0]?.you().seat).toBe(-1);
	desk.send("new-game");
	expect(desk.game().chairs.filter(Boolean)).toHaveLength(1);
});
test("a page gets the history only when there is something new in it", async () => {
	const { owner, people } = await table(["Аня", "Борис", "Вика"]);
	owner.send("start");
	const before = owner.frames.length;
	active(people).press("call");
	expect(owner.frames.slice(before).filter((f) => f.log)).toHaveLength(0);
	thrown(people);
	expect(owner.frames.slice(before).filter((f) => f.log)).toHaveLength(1);
});
test("a computer that has slept finds the table on pause, with the same time left", async () => {
	const { owner, people } = await table(["Аня", "Борис", "Вика"]);
	owner.send("start");
	pass(5000);
	const { blinds, turn } = owner.game();
	vi.setSystemTime(Date.now() + 3_600_000);
	// Whatever comes first after the sleep, a press or the clock, finds the pause.
	const late = active(people).press("call");
	expect(late).toMatchObject({ ok: false });
	expect(owner.game()).toMatchObject({ pause: "restart", turn, until: null, blinds });
	owner.send("pause", { on: false });
	expect(owner.game().pause).toBeNull();
	expect(active(people).press("call")).toMatchObject({ ok: true });
	vi.setSystemTime(Date.now() - 3_600_000);
	pass(10_000);
	const g = owner.game();
	expect((g.until as number) - Date.now()).toBeLessThanOrEqual(g.span);
});
test("in a rehearsal nobody plays for the organizer", async () => {
	// Every move is written to the disk: on a slow one more rounds would take too long.
	for (let round = 0; round < 4; round++) {
		const { app } = lobby(await temp(), { practice: 3, pause: () => 900 });
		const owner = screen(app, "owner", "owner");
		owner.send("sit", { seat: 7 });
		owner.send("rules", { change: { stack: 2000, turn: 120 } });
		owner.send("start");
		for (let i = 0; i < 120 && owner.game().phase === "play" && owner.game().hand < 12; i++) {
			if (owner.game().stage === "done") owner.send("deal");
			const g = owner.game();
			if (g.turn === 7) {
				pass(5000);
				expect([g.mark, owner.game().turn]).toEqual([owner.game().mark, 7]);
				owner.press(owner.you().turn?.check ? "check" : "fold");
			} else pass(300);
		}
		app.close();
	}
});

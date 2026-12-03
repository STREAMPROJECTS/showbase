import { test, expect } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { Participants } from "../apps/host-cli/participants.js";
import { ticket } from "../games/lotomal/card.js";
import { lotomal } from "../games/lotomal/index.js";
import { Room, secret } from "../packages/host-runtime/index.js";
import type { Join, Role } from "../packages/protocol/index.js";

test("roster presence follows an established connection, not admission or a replaced socket", () => {
	const room = new Room(":memory:", lotomal);
	try {
		const peers = new Participants(room);
		const request = (role: Role, name: string): Join => ({
			v: 1,
			type: "join",
			room: room.code,
			role,
			name,
			proof: secret(),
			resume: false,
		});
		const player = request("player", "Player");
		const snapshots: unknown[] = [];
		const silent = { deliver: () => {}, drop: () => {} };
		peers.attach("reader", request("spectator", "Spectator"), {
			...silent,
			deliver: (s) => snapshots.push(s),
		});
		const actor = peers.admit(player);
		const revision = room.revision;
		expect(
			room.db
				.prepare("SELECT since FROM departures WHERE session=?")
				.get(actor.id),
		).toBeDefined();
		const expectPresence = (online: boolean) =>
			expect(snapshots.at(-1)).toMatchObject({
				revision,
				view: { leaders: [{ name: "Player", progress: 0, online }] },
			});
		expectPresence(false);
		peers.attach("rtc", player, silent);
		expectPresence(true);
		peers.attach("reconnected", { ...player, resume: true }, silent);
		peers.detach("rtc");
		expectPresence(true);
		peers.detach("reconnected");
		expectPresence(false);
		peers.attach("restored", { ...player, resume: true }, silent);
		expectPresence(true);
		expect(room.revision).toBe(revision);
	} finally {
		room.close();
	}
});

test("only explicitly compatible saves with the identical module and schema can reopen", () => {
	const dir = mkdtempSync(join(tmpdir(), "showbase-save-version-")),
		file = join(dir, "room.sqlite");
	try {
		const old = {
			...lotomal,
			manifest: { ...lotomal.manifest, version: "0.1.0" },
		};
		const initial = new Room(file, old);
		initial.close();
		const current = new Room(file, lotomal);
		expect(
			JSON.parse(
				String(current.db.prepare("SELECT module FROM room").get()?.module),
			),
		).toEqual(old.manifest);
		current.close();
		const rollback = new Room(file, old);
		rollback.close();
		for (const changes of [
			{ stateVersion: 2 },
			{ id: "other" },
			{ version: "0.2.0" },
		]) {
			const incompatible = {
				...lotomal,
				readableSaveVersions: changes.version ? [] : ["0.1.0"],
				manifest: { ...lotomal.manifest, ...changes },
			};
			expect(() => new Room(file, incompatible)).toThrow("VERSION_MISMATCH");
		}
	} finally {
		rmSync(dir, { recursive: true });
	}
});

test("tickets match the original mask and column ranges, including 1 and 90", () => {
	const seen = new Set<number>();
	for (let i = 0; i < 1000; i++) {
		const card = ticket(i.toString(16).padStart(32, "0"), 1);
		const all = card.flat().filter((n) => n !== null);
		expect(new Set(all).size).toBe(15);
		for (const row of card)
			expect(row.filter((n) => n !== null)).toHaveLength(5);
		for (let c = 0; c < 9; c++) {
			const col = card
				.map((r) => r[c])
				.filter((n): n is number => typeof n === "number");
			expect([1, 2]).toContain(col.length);
			expect(col).toEqual([...col].sort((a, b) => a - b));
			for (const n of col) {
				expect(n).toBeGreaterThanOrEqual(Math.max(1, c * 10));
				expect(n).toBeLessThanOrEqual(c === 8 ? 90 : c * 10 + 9);
				seen.add(n);
			}
		}
	}
	expect(seen.size).toBe(90);
});

test("the roster pages include every admitted seat and exclude removed guests", () => {
	const room = new Room(":memory:", lotomal);
	try {
		const join = (role: Role, name: string): Join => ({
			v: 1,
			type: "join",
			room: room.code,
			proof: secret(),
			resume: false,
			role,
			name,
			...(["owner", "overlay"].includes(role)
				? { invite: room.invite(role) }
				: {}),
		});
		const owner = room.attach(join("owner", "Host"));
		room.apply(owner, {
			v: 1,
			type: "command",
			room: room.code,
			id: randomUUID(),
			kind: "settings",
			expectedRevision: room.revision,
			payload: { name: "Round", mode: "classic", maxPlayers: 20 },
		});
		const requests = Array.from({ length: 12 }, (_, i) =>
			join("player", "Гость " + i),
		);
		const guests = requests.map((req) => room.attach(req));
		const expected = [owner, ...guests]
			.sort((a, b) => a.id.localeCompare(b.id))
			.map(({ name }) => ({ name, progress: 0, rank: 0 }));
		const spectator = room.attach(join("spectator", "Зритель"));
		const overlay = room.attach(join("overlay", "OBS"));
		const first = room.snapshot(spectator);
		const second = room.snapshot(spectator, { name: "leaders", cursor: 10 });
		expect(first.view.leaders).toEqual(expected.slice(0, 10));
		expect(second.view.leaders).toEqual(expected.slice(10));
		expect(second.revision).toBe(first.revision);
		expect(second.view.chatHistory).toBe(false);
		expect(() =>
			room.snapshot(overlay, { name: "leaders", cursor: 10 }),
		).toThrow("FORBIDDEN");
		const [returning, removed] = guests;
		const [resume, revoked] = requests;
		if (!returning || !removed || !resume || !revoked)
			throw Error("Missing test guests");
		room.detach(returning.id);
		expect(room.attach({ ...resume, resume: true }).id).toBe(returning.id);
		expect(room.revision).toBe(first.revision);
		room.removeGuest(removed.id);
		expect(() => room.attach({ ...revoked, resume: true })).toThrow(
			"FORBIDDEN",
		);
		const remaining = expected.filter(({ name }) => name !== removed.name);
		expect(room.snapshot(spectator).view.leaders).toEqual(
			remaining.slice(0, 10),
		);
		expect(
			room.snapshot(spectator, { name: "leaders", cursor: 100 }).view.leaders,
		).toEqual(remaining.slice(10));
	} finally {
		room.close();
	}
});

test("manual draw, private views, correction, ranked finish and durable resume", () => {
	const dir = mkdtempSync(join(tmpdir(), "sb-lotomal-")),
		path = join(dir, "room.sqlite");
	let room = new Room(path, lotomal);
	try {
		const request = (role: Role): Join => ({
			v: 1,
			type: "join",
			role,
			name: role,
			room: room.code,
			resume: false,
			proof: secret(),
			...(["owner", "admin", "overlay"].includes(role)
				? { invite: room.invite(role) }
				: {}),
		});
		const owner = room.attach(request("owner")),
			admin = room.attach(request("admin"));
		const req = request("player"),
			player = room.attach(req),
			second = room.attach({ ...request("player"), name: "Другой игрок" });
		const spectator = room.attach(request("spectator")),
			overlay = room.attach(request("overlay"));
		const byId = [owner, player, second].sort((a, b) =>
			a.id.localeCompare(b.id),
		);
		const zeroRows = byId.map(({ name }) => ({ name, progress: 0, rank: 0 }));
		for (const actor of [owner, admin, player, second, spectator])
			expect(room.snapshot(actor).view.leaders).toEqual(zeroRows);
		const cmd = (kind: string, payload: unknown = {}) => ({
			v: 1 as const,
			type: "command" as const,
			id: randomUUID(),
			kind,
			payload,
			room: room.code,
			expectedRevision: room.snapshot(owner).revision,
		});
		room.apply(
			owner,
			cmd("settings", { name: "Тест", mode: "classic", maxPlayers: 3 }),
		);
		expect(() => room.attach(request("player"))).toThrow("ROOM_FULL");
		room.apply(player, cmd("chat_message", { text: "Проверка" }));
		expect(room.snapshot(second).view.chat).toMatchObject([
			{ id: 1, text: "Проверка" },
		]);
		expect(room.snapshot(overlay).view).toEqual({
			phase: "waiting",
			round: 0,
			drawn: [],
		});
		expect(() => room.apply(second, cmd("clear_chat"))).toThrow("FORBIDDEN");
		for (const guest of [player, second, admin, spectator, overlay]) {
			expect(() =>
				room.apply(guest, cmd("delete_chat_message", { id: 1 })),
			).toThrow("FORBIDDEN");
			expect(() => room.apply(guest, cmd("clear_chat"))).toThrow("FORBIDDEN");
		}
		room.apply(owner, cmd("delete_chat_message", { id: 1 }));
		expect(room.snapshot(player).view.chat).toEqual([]);
		room.apply(player, cmd("chat_message", { text: "До очистки" }));
		room.apply(owner, cmd("clear_chat"));
		expect(
			room.snapshot(spectator, { name: "chat", cursor: 100 }).view.chat,
		).toEqual([]);
		room.apply(owner, cmd("start_game"));
		expect(() => room.attach(request("player"))).toThrow("ROUND_STARTED");
		const original = room.snapshot(player).view.card as (number | null)[][];
		const project = room.prepareSnapshots();
		for (const actor of [player, owner, second, admin, spectator, overlay])
			expect(project(actor)).toEqual(room.snapshot(actor));
		expect(() => project(overlay, { name: "leaders", cursor: 0 })).toThrow(
			"FORBIDDEN",
		);
		const numbers = original.flat().filter((n) => n !== null);
		const secondNums = (room.snapshot(second).view.card as (number | null)[][])
			.flat()
			.filter((n) => n !== null);
		expect(secondNums).not.toEqual(numbers);
		expect(room.snapshot(owner).view.card).toBeDefined();
		for (const a of [admin, overlay, spectator])
			expect(room.snapshot(a).view).not.toHaveProperty("card");
		expect(() => room.apply(player, cmd("draw_number", { number: 1 }))).toThrow(
			"FORBIDDEN",
		);
		expect(() => room.apply(admin, cmd("draw_number", { number: 91 }))).toThrow(
			"INVALID_PAYLOAD",
		);
		const n = numbers[0];
		if (!n) throw Error("Empty card");
		expect(() => room.apply(player, cmd("mark_cell", { number: n }))).toThrow(
			"NOT_DRAWN",
		);
		room.apply(admin, cmd("draw_number", { number: n }));
		room.apply(owner, cmd("draw_number", { number: n }));
		const offCard = Array.from({ length: 90 }, (_, i) => i + 1).find(
			(value) => !numbers.includes(value),
		);
		if (!offCard) throw Error("Missing off-card barrel");
		room.apply(admin, cmd("draw_number", { number: offCard }));
		const batch = cmd("mark_cell", {
			cells: [String(n), n, numbers[1], offCard, 91],
		});
		room.apply(player, batch);
		expect(room.snapshot(player).view.marked).toEqual([n]);
		expect(room.apply(player, batch).changed).toBe(false);
		expect(room.snapshot(second).view.marked).toEqual([]);
		expect(() =>
			room.apply(spectator, cmd("mark_cell", { cells: [] })),
		).toThrow("FORBIDDEN");
		expect(() =>
			room.apply(player, cmd("mark_cell", { cells: Array(91).fill(n) })),
		).toThrow("INVALID_PAYLOAD");
		room.apply(player, cmd("mark_cell", { cell: String(n), marked: false }));
		expect(room.snapshot(player).view.marked).toEqual([]);
		room.apply(player, cmd("mark_cell", { cell: n }));
		room.apply(player, cmd("mark_cell", { cells: [] }));
		expect(room.snapshot(player).view.marked).toEqual([]);
		room.apply(admin, cmd("undo_number", { number: offCard }));
		room.apply(player, cmd("mark_cell", { number: n }));
		expect(room.snapshot(player).view.drawn).toEqual([n]);
		for (const actor of [owner, admin, player, second, spectator])
			expect(room.snapshot(actor).view.leaders).toEqual([
				{ name: player.name, progress: 1, rank: 0 },
				...zeroRows.filter((row) => row.name !== player.name),
			]);
		expect(room.snapshot(second).view.marked).toEqual([]);
		room.apply(admin, cmd("undo_number"));
		expect(room.snapshot(player).view.marked).toEqual([]);
		for (const number of new Set([...numbers, ...secondNums]))
			room.apply(owner, cmd("draw_number", { number }));
		for (const number of numbers.slice(0, -1))
			room.apply(player, cmd("mark_cell", { number }));
		const win = cmd("mark_cell", { cells: numbers });
		room.apply(player, win);
		expect(room.apply(player, win).changed).toBe(false);
		for (const number of secondNums)
			room.apply(second, cmd("mark_cell", { number }));
		expect(room.snapshot(player).view.points).toBe(100);
		expect(room.snapshot(second).view.points).toBe(0);
		expect(room.snapshot(player).view.phase).toBe("finished");
		expect(room.snapshot(spectator).view.leaders).toMatchObject([
			{ rank: 1 },
			{ rank: 2 },
			{ name: owner.name, progress: 0, rank: 0 },
		]);
		room.close();
		room = new Room(path, lotomal);
		const restored = room.attach({ ...req, resume: true });
		expect(room.snapshot(restored).view.card).toEqual(original);
		expect(room.snapshot(restored).view.leaders).toEqual(
			room.snapshot(spectator).view.leaders,
		);
		expect(room.apply(restored, win).changed).toBe(false);
		expect(room.snapshot(owner).view.recentRounds).toMatchObject([
			{
				round: 1,
				winner: player.name,
				draws: new Set([...numbers, ...secondNums]).size,
			},
		]);
		expect(room.snapshot(restored).view).not.toHaveProperty("recentRounds");
		expect(room.snapshot(restored).view.chat).toHaveLength(2);
		room.apply(admin, cmd("reset_numbers"));
		expect(room.snapshot(restored).view.marked).toEqual([]);
		room.apply(owner, cmd("start_game"));
		expect(room.snapshot(restored).view.card).not.toEqual(original);
		expect(room.snapshot(restored).view.leaders).toEqual(zeroRows);
		expect(room.snapshot(restored).view.points).toBe(100);
	} finally {
		room.close();
		rmSync(dir, { recursive: true });
	}
}, 20000);

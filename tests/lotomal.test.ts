import { test, expect } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { ticket } from "../games/lotomal/card.js";
import { lotomal } from "../games/lotomal/index.js";
import { Room, secret } from "../packages/host-runtime/index.js";
import type { Join, Role } from "../packages/protocol/index.js";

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
			second = room.attach(request("player"));
		const spectator = room.attach(request("spectator")),
			overlay = room.attach(request("overlay"));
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
		expect(room.snapshot(overlay).view).not.toHaveProperty("chat");
		expect(() => room.apply(second, cmd("clear_chat"))).toThrow("FORBIDDEN");
		room.apply(owner, cmd("delete_chat_message", { id: 1 }));
		expect(room.snapshot(player).view.chat).toEqual([]);
		room.apply(owner, cmd("start_game"));
		expect(() => room.attach(request("player"))).toThrow("ROUND_STARTED");
		const original = room.snapshot(player).view.card as (number | null)[][];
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
		room.apply(player, cmd("mark_cell", { number: n }));
		expect(room.snapshot(player).view.drawn).toEqual([n]);
		room.apply(admin, cmd("undo_number"));
		expect(room.snapshot(player).view.marked).toEqual([]);
		for (const number of new Set([...numbers, ...secondNums]))
			room.apply(owner, cmd("draw_number", { number }));
		for (const number of numbers.slice(0, -1))
			room.apply(player, cmd("mark_cell", { number }));
		const win = cmd("mark_cell", { number: numbers.at(-1) });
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
		]);
		room.close();
		room = new Room(path, lotomal);
		const restored = room.attach({ ...req, resume: true });
		expect(room.snapshot(restored).view.card).toEqual(original);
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
		expect(room.snapshot(restored).view.points).toBe(100);
	} finally {
		room.close();
		rmSync(dir, { recursive: true });
	}
}, 20000);

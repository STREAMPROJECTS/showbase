import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { Accounts, Reports } from "../packages/sdk/room-app.js";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());
const round = (n: number) => ({ round: `r/${n}`, seconds: 60 });

test("rounds that cannot be handed over are tried again every five seconds, once each", () => {
	const db = new DatabaseSync(":memory:");
	const tried: unknown[] = [];
	let full = true;
	const reports = new Reports(db, (event) => {
		tried.push(event.round);
		if (full) throw Error("disk full");
	});
	for (let n = 1; n <= 4; n++) reports.add(round(n));
	reports.tell();
	vi.advanceTimersByTime(50000);
	expect(tried).toHaveLength(4 * 11);
	full = false;
	vi.advanceTimersByTime(5000);
	expect(tried.slice(-4)).toEqual(["r/1", "r/2", "r/3", "r/4"]);
	vi.advanceTimersByTime(60000);
	expect(tried).toHaveLength(4 * 12);
	reports.close();
});
test("a game goes on when its database takes nothing, and the round is there when it does again", () => {
	const db = new DatabaseSync(":memory:");
	const told: unknown[] = [];
	const reports = new Reports(db, (event) => void told.push(event.round));
	const prepare = db.prepare.bind(db);
	let full = true;
	db.prepare = (sql: string) => {
		if (full) throw Error("database or disk is full");
		return prepare(sql);
	};
	reports.offer(round(1));
	reports.offer(round(2));
	vi.advanceTimersByTime(10000);
	expect(told).toEqual([]);
	full = false;
	vi.advanceTimersByTime(5000);
	expect(told).toEqual(["r/1", "r/2"]);
	reports.close();
});
test("only a ticket the site could have issued is kept", () => {
	const accounts = new Accounts(new DatabaseSync(":memory:"));
	for (const ticket of ["-".repeat(36), "00000000-0000-0000-0000-000000000001", 5]) expect(accounts.claim("a", { ticket })).toBe(true);
	expect(accounts.get("a")).toBeUndefined();
	accounts.claim("a", { ticket: "00000000-0000-4000-8000-000000000001" });
	expect(accounts.get("a")?.ticket).toBe("00000000-0000-4000-8000-000000000001");
});

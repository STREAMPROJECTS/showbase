import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, expect, test } from "vitest";
import { roundResults } from "../apps/platform/contracts.js";
// @ts-expect-error plain module of the desktop program
import { Outbox } from "../apps/desktop/outbox.mjs";

const places: string[] = [];
afterEach(async () => {
	for (const place of places.splice(0)) await rm(place, { recursive: true, force: true });
});
async function folder() {
	const root = await mkdtemp(join(tmpdir(), "showbase-outbox-"));
	places.push(root);
	return root;
}
const device = "d".repeat(64), hour = 3600000;
const ticket = "00000000-0000-4000-8000-000000000001";
const row = (round: string, at = Date.now(), players: unknown[] = [{ name: "Анна", ticket, won: true, rank: 1, seconds: 60, score: 5 }, { name: "Борис", won: false }, { organizer: true, showman: true, won: false, rank: null, seconds: 60 }]) =>
	({ v: 1, at, gameId: "wheel-show", title: "Поле чудес", code: "ABCD1234", round, seconds: 60, players });

test("a round waits on the disk until the site has answered for good, without the names of the players", async () => {
	const root = await folder();
	const box = new Outbox(root);
	box.add(row("a/1", Date.now() - 5000), device);
	box.add(row("a/2"), device);
	box.add(row("a/2"), device);
	// Nobody here has an account: there is nothing to tell the site.
	box.add(row("a/3", Date.now(), [{ name: "Борис", won: true }]), device);
	const { rounds, lost } = box.pending();
	expect(lost).toBe(0);
	expect(rounds).toMatchObject([
		{ room: "ABCD1234", device, gameId: "wheel-show", round: "a/1", players: [{ ticket, won: true, rank: 1, seconds: 60 }, { organizer: true, won: false }] },
		{ round: "a/2" },
	]);
	for (const file of await readdir(join(root, "outbox"))) expect(await readFile(join(root, "outbox", file), "utf8")).not.toMatch(/Анна|Борис/);
	box.settle(rounds[0].key);
	box.settle("../../prefs");
	// The program starts again and the room offers both rounds once more.
	const again = new Outbox(root);
	for (const round of ["a/1", "a/2"]) again.add(row(round), device);
	expect(again.pending().rounds.map((r: { round: string }) => r.round)).toEqual(["a/2"]);
});
test("a made-up ticket of one guest costs the others nothing: the site takes all that waits here", async () => {
	const box = new Outbox(await folder());
	const own = { organizer: true, won: false, rank: null, seconds: 60 };
	for (const [n, broken] of ["-".repeat(36), "t-1", 5, null, `${ticket}\n`].entries())
		box.add(row(`r/${n}`, Date.now() + n, [{ ticket: broken, won: true, rank: 1 }, { ticket, won: "да", rank: 0, seconds: 99999.5 }, own]), device);
	const { rounds } = box.pending();
	expect(rounds).toHaveLength(5);
	for (const { room, gameId, round, seconds, players } of rounds) {
		expect(players).toEqual([{ ticket, won: false, rank: null, seconds: 14400 }, own]);
		expect(roundResults.safeParse({ room, device, gameId, round, seconds, players: players.slice(0, 1) }).success).toBe(true);
	}
});
test("another folder for the data takes the waiting rounds along", async () => {
	const [from, to] = [new Outbox(await folder()), new Outbox(await folder())];
	for (const round of ["a/1", "a/2"]) from.add(row(round), device);
	from.settle(from.pending().rounds[0].key);
	const before = from.pending().rounds;
	expect(from.copyTo(to)).toEqual(before.map((r: { key: string }) => r.key));
	expect(to.pending().rounds).toEqual(before);
});
test("a round the tickets no longer count for leaves the queue and is named once", async () => {
	const root = await folder();
	const box = new Outbox(root);
	const at = Date.now() - 22 * hour;
	box.add(row("old", at), device);
	box.add(row("older", at - 2 * hour), device);
	expect(box.pending().rounds).toHaveLength(1);
	expect(box.pending(Date.now() + 2 * hour)).toEqual({ rounds: [], lost: 1 });
	expect(box.pending(Date.now() + 2 * hour)).toEqual({ rounds: [], lost: 0 });
	// A file the power cut has broken does not stop the others.
	box.add(row("new"), device);
	await writeFile(join(root, "outbox", `${createHash("sha256").update("x").digest("hex")}.json`), '{"at":');
	expect(box.pending().rounds).toHaveLength(1);
});
// The window is C#: its reporting is compiled with the compiler of every Windows and run against made-up answers.
const csc = join(process.env.SystemRoot ?? "", "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe");
test.skipIf(!existsSync(csc))("the window calls a round final only when every player has been answered for", async () => {
	const exe = join(await folder(), "check.exe");
	execFileSync(csc, ["/nologo", "/codepage:65001", "/r:System.Net.Http.dll", "/r:System.Web.Extensions.dll", `/out:${exe}`, resolve("apps/desktop/RoundReports.cs"), resolve("tests/fixtures/RoundReportsCheck.cs")], { encoding: "utf8" });
	expect(JSON.parse(execFileSync(exe, { encoding: "utf8" }))).toEqual({
		counted: { refused: 0, unsent: 0, signedOut: false, final: true, posts: 5, waits: 0 },
		refused: { refused: 162, unsent: 0, signedOut: false, final: true, posts: 5, waits: 0 },
		mismatch: { refused: 162, unsent: 0, signedOut: false, final: true, posts: 5, waits: 0 },
		signedOut: { refused: 0, unsent: 162, signedOut: true, final: false, posts: 1, waits: 0 },
		otherAccount: { refused: 0, unsent: 162, signedOut: true, final: false, posts: 1, waits: 0 },
		busy: { refused: 0, unsent: 162, signedOut: false, final: false, posts: 6, waits: 5 },
		lostOnce: { refused: 0, unsent: 0, signedOut: false, final: true, posts: 6, waits: 1 },
		noOwnTicket: { refused: 0, unsent: 1, signedOut: false, final: false, posts: 9, waits: 5 },
		onlyOrganizer: { refused: 0, unsent: 1, signedOut: true, final: false, posts: 1, waits: 0 },
		closing: { refused: 0, unsent: 162, signedOut: false, final: false, posts: 0, waits: 0 },
		// What still goes after a round of device «d»: two more of it and one of another lobby were waiting.
		leave: { counted: "d d e", signedOut: "e", busy: "" },
	});
	// Windows looks through a program it has never seen before it lets it run, and a busy machine takes its time.
}, 90_000);

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, expect, test } from "vitest";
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
const row = (round: string, at = Date.now(), players: unknown[] = [{ name: "Анна", ticket: "t-1", won: true, rank: 1, seconds: 60, score: 5 }, { name: "Борис", won: false }, { organizer: true, showman: true, won: false, rank: null, seconds: 60 }]) =>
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
		{ room: "ABCD1234", device, gameId: "wheel-show", round: "a/1", players: [{ ticket: "t-1", won: true, rank: 1, seconds: 60 }, { organizer: true, won: false }] },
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
	});
});

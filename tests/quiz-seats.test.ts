// Who sits where in «Своя игра»: long breaks, people the organizer sent away, places added and removed. The game
// runs in the original engine (`dotnet build games/sigame/host -c Release`).
import { expect, test } from "vitest";
import type { QuizOptions } from "../games/quiz/showbase.js";
import { lobby, owner, player, savePack, screen, temp, until, wait } from "./fixtures/quiz-room.js";

/** Аня and Боря at the table of a started game, the scores set by the showman. */
async function table(extra: Partial<QuizOptions> = {}) {
	const dir = await temp();
	const { app, rounds } = lobby(dir, { grace: 300, ...extra });
	const host = screen(app, "local/owner", owner);
	await savePack(app, host, dir);
	const anya = screen(app, "a1", player("a", "Аня")), borya = screen(app, "b1", player("b", "Боря"));
	expect(await host.send("start")).toMatchObject({ ok: true });
	await until("both seats", () => anya.seat()?.result === "Success" && borya.seat()?.result === "Success");
	const people = () => [...host.frames].reverse().find((f) => f.persons)?.persons ?? [];
	const seats = () => people().filter((p) => p.Role === "Player").map((p) => p.Name.trim());
	const sums = async () => {
		const before = host.texts().length;
		await host.send("si", { text: "INFO" });
		return until("the scores", () => host.texts().slice(before).findLast((t) => t.startsWith("SUMS\n"))?.split("\n").slice(1).map(Number));
	};
	await host.send("si", { text: "START" });
	await until("the game", () => host.lobby()?.stage && host.lobby()?.stage?.stage !== "Before");
	await host.send("si", { text: "CHANGE\n1\n500" });
	await host.send("si", { text: "CHANGE\n2\n-200" });
	expect(await sums()).toEqual([500, -200]);
	expect(seats()).toEqual(["Аня", "Боря"]);
	return { app, rounds, host, anya, borya, seats, sums };
}

test("after a long break everybody returns to their own seat and score, whoever is first", async () => {
	const { app, host, seats, sums } = await table();
	app.disconnect("a1");
	app.disconnect("b1");
	await until("both places to free", () => seats().every((name) => !name));
	const borya = screen(app, "b2", player("b", "Боря"));
	await until("Боря", () => borya.seat()?.result === "Success");
	expect(borya.seat()).toMatchObject({ role: "Player", name: "Боря" });
	const anya = screen(app, "a2", player("a", "Аня"));
	await until("Аня", () => anya.seat()?.result === "Success");
	expect(anya.seat()).toMatchObject({ role: "Player", name: "Аня" });
	await until("the seats", () => seats().join() === "Аня,Боря");
	expect(await sums()).toEqual([500, -200]);

	// A newcomer sits where nobody is expected and only then takes the place of the one away.
	await host.send("si", { text: "CONFIG\nADDTABLE" });
	await until("the third place", () => seats().length === 3);
	app.disconnect("a2");
	await until("the place of Аня to free", () => seats()[0] === "");
	const vera = screen(app, "v1", player("v", "Вера"));
	await until("Вера", () => vera.seat()?.result === "Success");
	await until("the seats", () => seats().join() === ",Боря,Вера");
	const again = screen(app, "a3", player("a", "Аня"));
	await until("Аня again", () => again.seat()?.result === "Success");
	await until("the seats", () => seats().join() === "Аня,Боря,Вера");
	expect((await sums()).slice(0, 2)).toEqual([500, -200]);
}, 60_000);

test("a place taken away from the table does not shift the one who returns", async () => {
	const { app, host, seats, sums } = await table();
	// The engine keeps two places at least.
	await host.send("si", { text: "CONFIG\nADDTABLE" });
	await until("the third place", () => seats().length === 3);
	app.disconnect("b1");
	await until("the place of Боря to free", () => seats()[1] === "");
	await host.send("si", { text: "CONFIG\nDELETETABLE\n0" });
	await until("two places", () => seats().length === 2);
	const borya = screen(app, "b2", player("b", "Боря"));
	await until("Боря", () => borya.seat()?.result === "Success");
	expect(borya.seat()?.role).toBe("Player");
	expect(seats()).toEqual(["Боря", ""]);
	expect(await sums()).toEqual([-200, 0]);
}, 60_000);

test("the table stays with the organizer however long their screen is closed", async () => {
	const { app, anya } = await table();
	app.disconnect("local/owner");
	await wait(1200);
	expect(anya.texts().filter((t) => t.startsWith("HOSTNAME\n")).every((t) => t.split("\n")[1] === "Ведущий")).toBe(true);
	const back = screen(app, "local/owner2", owner);
	expect(back.seat()).toMatchObject({ result: "Success", role: "Showman" });
	await back.send("si", { text: "PAUSE\n+" });
	await until("the pause of the organizer", () => anya.texts().some((t) => t.startsWith("PAUSE\n+")));
}, 60_000);

test("a player the organizer sent away stays away until the organizer lets them back", async () => {
	const { app, host, borya, seats, sums } = await table();
	await host.send("si", { text: "BAN\nБоря" });
	await until("the word to Боря", () => borya.frames.find((f) => f.closed));
	expect(borya.frames.find((f) => f.closed)).toMatchObject({ closed: "Ведущий убрал вас из игры.", removed: true });
	await until("the place to free", () => seats().join() === "Аня,");
	app.disconnect("b1");
	const again = screen(app, "b2", player("b", "Боря"));
	await wait(700);
	expect(again.seat()).toBeUndefined();
	expect(again.frames.find((f) => f.closed)).toMatchObject({ removed: true });
	expect(seats()).toEqual(["Аня", ""]);
	const banned = host.texts().find((t) => t.startsWith("BANNED\n"));
	expect(banned?.split("\n")[2]).toBe("Боря");
	await host.send("si", { text: "INFO" });
	await until("the list", () => host.texts().some((t) => t.startsWith("BANNEDLIST\n") && t.endsWith("\nБоря")));
	await host.send("si", { text: `UNBAN\n${banned?.split("\n")[1]}` });
	await until("Боря back", () => again.seat()?.result === "Success");
	expect(again.seat()?.role).toBe("Player");
	expect(await sums()).toEqual([500, -200]);
	// Sent out of the room in the program: the seat is free at once.
	app.remove("b");
	await until("the place to free at once", () => seats().join() === "Аня,", 5000);
}, 60_000);

test("whoever comes back in the middle of their own turn is asked again and has it", async () => {
	const { app, anya, borya } = await table({ grace: 20_000 });
	const heard = (page: ReturnType<typeof screen>, start: string) => page.texts().filter((t) => t === start || t.startsWith(`${start}\n`));
	const moved = <T>(what: string, check: () => T | undefined | false) =>
		until(what, () => check() || void app.receive("local/owner", { op: "si", cid: `m${Math.random()}`, text: "MOVE\n1" }), 60_000);
	/** The page closes and opens anew, as after F5 or in another network; the table asks for its state. */
	let pages = 0;
	const again = async (old: string, actor: Parameters<typeof screen>[2]) => {
		app.disconnect(old);
		await wait(300);
		const key = `${old.startsWith("local/") ? "local/" : ""}again${++pages}`;
		const page = screen(app, key, actor);
		expect(page.seat()).toMatchObject({ result: "Success" });
		await page.send("si", { text: "INFO" });
		return { page, key };
	};
	// Боря has the lowest score and chooses first.
	await moved("the choice of Боря", () => heard(borya, "CHOOSE").length);
	const chooser = await again("b1", player("b", "Боря"));
	await until("the choice asked again", () => heard(chooser.page, "CHOOSE").length, 5000);
	expect(chooser.page.texts().findIndex((t) => t.startsWith("CHOOSE"))).toBeGreaterThan(chooser.page.texts().findIndex((t) => t.startsWith("TABLE")));
	await chooser.page.send("si", { text: "CHOICE\n0\n0" });
	await until("the button", () => heard(anya, "TRY").length, 40_000);
	// Аня answers aloud, as a new lobby is set: the showman has «Да» and «Нет» while she speaks.
	await anya.send("si", { text: "I" });
	await until("the answer of Аня", () => heard(anya, "ORAL_ANSWER").length);
	const speaker = await again("a1", player("a", "Аня"));
	await until("the answer asked again", () => heard(speaker.page, "ORAL_ANSWER").length, 5000);
	const showman = await again("local/owner", owner);
	await until("the decision asked again", () => heard(showman.page, "VALIDATION2").length, 5000);
	await showman.page.send("si", { text: "ISRIGHT\n+" });
	await until("the points", () => heard(speaker.page, "PERSON").some((t) => t.startsWith("PERSON\n+\n0\n100")));
	// What has been decided is not asked once more.
	const judge = await again(showman.key, owner);
	await until("the state", () => heard(judge.page, "PAUSE").length);
	await wait(500);
	expect(heard(judge.page, "VALIDATION2")).toEqual([]);

	// The same with an answer in writing.
	await judge.page.send("si", { text: "SET_OPTIONS\nOral\nFalse" });
	await until("the choice of Аня", () => heard(speaker.page, "CHOOSE").length, 40_000);
	const writing = await again(speaker.key, player("a", "Аня"));
	await until("the choice asked again", () => heard(writing.page, "CHOOSE").length, 5000);
	await writing.page.send("si", { text: "CHOICE\n0\n1" });
	await until("the button", () => heard(writing.page, "TRY").length, 40_000);
	await writing.page.send("si", { text: "I" });
	await until("the field for the answer", () => heard(writing.page, "ANSWER").length);
	const writer = await again(writing.key, player("a", "Аня"));
	await until("the field asked again", () => heard(writer.page, "ANSWER").length, 5000);
	await writer.page.send("si", { text: "ANSWER\nсемь или девять" });
	await until("the decision", () => heard(judge.page, "VALIDATION2").length);
	const last = await again(writer.key, player("a", "Аня"));
	await until("the state", () => heard(last.page, "PAUSE").length);
	await wait(500);
	expect(heard(last.page, "ANSWER")).toEqual([]);
}, 110_000);

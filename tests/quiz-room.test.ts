// «Своя игра» inside a room: the lobby, the pack library, the SIGame library, and a real game in the
// original SIGame engine (games/sigame/host, built with `dotnet build games/sigame/host -c Release`).
import { existsSync, readdirSync, statSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, test } from "vitest";
import type { AppFrame } from "../games/quiz/model.js";
import { openQuiz, type QuizActor, type QuizApp, type QuizOptions } from "../games/quiz/showbase.js";
import { Storage } from "../games/quiz/storage.js";
import { parts } from "../packages/sdk/room-app.js";
import { testPack } from "./fixtures/quiz-draft.js";
import { png } from "./fixtures/quiz-packs.js";
import { zip } from "./fixtures/quiz-zip.js";

const engine = join(process.cwd(), "games/sigame/host/bin/Release/net10.0/win-x64/sigame-host.exe");
const dirs: string[] = [];
const apps: QuizApp[] = [];
afterEach(async () => {
	for (const app of apps.splice(0)) app.close();
	await new Promise((done) => setTimeout(done, 300));
	for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true, maxRetries: 5 });
});
async function temp() {
	const dir = await mkdtemp(join(tmpdir(), "showbase-sigame-room-"));
	dirs.push(dir);
	return dir;
}
const site = "https://showbase.example";
const link = (kind: "player" | "admin" | "overlay") =>
	kind === "player" ? `${site}/quiz/?room=ABC123` : `http://127.0.0.1:47000/quiz/${kind}`;
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

function lobby(dir: string, extra: Partial<QuizOptions> = {}) {
	const rounds: Record<string, unknown>[] = [];
	const app = openQuiz({
		data: join(dir, "room"),
		library: join(dir, "library"),
		link,
		round: (event) => rounds.push(event),
		host: { name: "Ведущий" },
		helper: { command: engine, args: [] },
		grace: 200,
		...extra,
	});
	apps.push(app);
	return { app, rounds };
}

let counter = 0;
function screen(app: QuizApp, peer: string, actor: QuizActor) {
	const frames: AppFrame[] = [];
	const oversize: number[] = [];
	const pending = new Map<string, string[]>();
	app.connect(
		peer,
		actor,
		(body) => {
			const size = Buffer.byteLength(JSON.stringify(body));
			if (size > 15000) oversize.push(size);
			// Pages drop frames without the protocol version.
			if (body.v !== 1) oversize.push(-1);
			if (body.type === "app-part") {
				const list = pending.get(String(body.id)) ?? [];
				list[Number(body.i)] = String(body.s);
				pending.set(String(body.id), list);
				if (list.filter((x) => x !== undefined).length === Number(body.n)) {
					pending.delete(String(body.id));
					frames.push(JSON.parse(list.join("")) as AppFrame);
				}
			} else frames.push(body as unknown as AppFrame);
		},
		!peer.startsWith("local/"),
	);
	const texts = () => frames.flatMap((f) => (f.si ?? []).map((m) => m.Text));
	return {
		frames,
		oversize,
		texts,
		lobby: () => [...frames].reverse().find((f) => f.lobby)?.lobby,
		seat: () => [...frames].reverse().find((f) => f.seat)?.seat,
		async send(op: string, data: Record<string, unknown> = {}, cid = `c${++counter}`) {
			app.receive(peer, { op, cid, ...data });
			for (let i = 0; i < 600; i++) {
				const ack = [...frames].reverse().find((m) => m.ack === cid);
				if (ack) return ack;
				await wait(20);
			}
			throw Error(`no answer to ${op}`);
		},
		media(id: string, offset = 0) {
			const before = frames.length;
			app.receive(peer, { op: "media", id, offset });
			return frames.slice(before).find((m) => m.media)?.media;
		},
	};
}
async function until<T>(what: string, check: () => T | undefined | false, ms = 30_000): Promise<T> {
	const end = Date.now() + ms;
	for (;;) {
		const value = check();
		if (value) return value;
		if (Date.now() > end) throw Error(`timed out waiting for ${what}`);
		await wait(50);
	}
}
const owner: QuizActor = { id: "owner-seat", role: "owner", name: "Ведущий" };
/** The organizer saves a pack from the editor (there is no built-in pack); it becomes the chosen one. */
async function savePack(app: QuizApp, host: ReturnType<typeof screen>, dir: string) {
	const file = join(dir, `pack-${++counter}.json`);
	await writeFile(file, JSON.stringify(testPack));
	const token = (await host.send("draft-token")).token as string;
	const saved = await app.upload(token, file, statSync(file).size);
	const id = (saved.body.pack as { id: string }).id;
	await until("the chosen pack", () => host.lobby()?.packId === id);
	return id;
}
const player = (id: string, name = id): QuizActor => ({ id, role: "player", name });

/** A pack with one image question: one picture is the question, another the answer. */
function imagePack(picture = png) {
	const answer = Buffer.concat([png, Buffer.from([7])]);
	const xml = `<?xml version="1.0" encoding="utf-8"?>
<package name="Картинки" version="5" date="2026-12-10" xmlns="https://github.com/VladimirKhil/SI/blob/master/assets/siq_5.xsd">
<info><authors><author>Paracetamol</author></authors></info>
<rounds><round name="Один"><themes><theme name="Звери"><questions>
<question price="100"><params><param name="question" type="content"><item type="image" isRef="True">кот.png</item></param>
<param name="answer" type="content"><item type="image" isRef="True">ответ.png</item></param></params><right><answer>Кот</answer></right></question>
</questions></theme></themes></round></rounds></package>`;
	return zip([
		{ name: "content.xml", data: xml },
		{ name: `Images/${encodeURIComponent("кот.png")}`, data: picture },
		{ name: "Images/ответ.png", data: answer },
	]);
}

test("the engine is built for these tests", () => {
	expect(existsSync(engine), "run: dotnet build games/sigame/host -c Release").toBe(true);
});

test("a game in the original engine: seats, the table, media only once shown, chat and the end", async () => {
	const dir = await temp();
	const { app } = lobby(dir);
	const host = screen(app, "local/owner", owner);
	const anya = screen(app, "a", player("a", "Аня"));
	const borya = screen(app, "b", player("b", "Аня"));
	const late = screen(app, "c", player("c", "Вера"));
	const watcher = screen(app, "w", { id: "w", role: "spectator", name: "Зритель" });
	const obs = screen(app, "local/obs", { id: "obs", role: "overlay", name: "OBS" });
	expect(anya.lobby()).toMatchObject({ running: false });
	// The organizer sees who is waiting at the table page; players do not.
	await until("the waiting players", () => host.lobby()?.waiting?.length === 3);
	expect(host.lobby()?.waiting).toEqual(["Аня", "Аня", "Вера"]);
	expect(anya.lobby()?.waiting).toBeUndefined();
	// Organizer pages see the settings and the library; players do not.
	await until("the library", () => host.lobby()?.packs);
	// No built-in pack: an empty library and nothing chosen until the organizer picks a pack.
	expect(host.lobby()).toMatchObject({ packs: [], packId: "" });
	expect(await host.send("start")).toMatchObject({ ok: false, code: "BAD_PACK" });
	expect(anya.lobby()?.packs).toBeUndefined();

	expect(await anya.send("settings", { players: 2 })).toMatchObject({ ok: false, code: "FORBIDDEN" });
	expect(await anya.send("si", { text: "START" })).toMatchObject({ ok: false, code: "NOT_SEATED" });
	const file = join(dir, "pictures.siq");
	await writeFile(file, imagePack());
	const token = (await host.send("upload-token")).token as string;
	const uploaded = await app.upload(token, file, imagePack().length);
	expect(uploaded).toMatchObject({ status: 200, body: { ok: true, pack: { name: "Картинки", questions: 1, media: 2 } } });
	const packId = (uploaded.body.pack as { id: string }).id;
	await until("the chosen pack", () => host.lobby()?.packId === packId);
	expect(await host.send("settings", { players: 2, rules: { GameMode: "Classic", Oral: false } })).toMatchObject({ ok: true });
	expect(await host.send("start")).toMatchObject({ ok: true });
	expect(await host.send("start")).toMatchObject({ ok: false, code: "RUNNING" });

	// Seats: the organizer is the showman, two players at the table, the rest watch.
	await until("seats", () => [host, anya, borya, late, watcher, obs].every((s) => s.seat()?.result === "Success"));
	expect(host.seat()).toMatchObject({ role: "Showman", name: "Ведущий", view: "table" });
	expect(anya.seat()).toMatchObject({ role: "Player", name: "Аня" });
	expect(borya.seat()).toMatchObject({ role: "Player", name: "Аня 2" });
	expect(late.seat()).toMatchObject({ role: "Viewer", name: "Вера" });
	expect(watcher.seat()).toMatchObject({ role: "Viewer" });
	expect(obs.seat()).toMatchObject({ role: "Viewer", view: "overlay" });
	await until("persons", () => anya.frames.some((f) => f.persons?.some((p) => p.Name === "Аня 2" && p.IsOnline)));

	// Media of the pack: nobody but the showman before it is on screen.
	const ids = readdirSync(join(dir, "library", "media")).filter((f) => /^[0-9a-f]{64}$/.test(f));
	expect(ids).toHaveLength(2);
	for (const id of ids) {
		expect(anya.media(id)).toMatchObject({ id, error: "denied" });
		expect(host.media(id)).toMatchObject({ id, offset: 0 });
	}

	// The showman drives the original engine with MOVE until the question is on screen.
	expect(await host.send("si", { text: "START" })).toMatchObject({ ok: true });
	const shown = await until(
		"the question",
		() => {
			app.receive("local/owner", { op: "si", cid: `m${++counter}`, text: "MOVE\n1" });
			return anya.texts().find((t) => t.includes("https://sbm.invalid/"));
		},
		60_000,
	);
	const question = /https:\/\/sbm\.invalid\/([0-9a-f]{64})/.exec(shown)?.[1] as string;
	const answer = ids.find((id) => id !== question) as string;
	const frame = anya.frames.find((f) => f.si?.some((m) => m.Text === shown));
	expect(frame?.mime?.[question]).toBe("image/png");
	expect(anya.media(question)).toMatchObject({ id: question, offset: 0, total: png.length, mime: "image/png" });
	expect(Buffer.from(anya.media(question)?.data ?? "", "base64")).toEqual(png);
	expect(anya.media(answer)).toMatchObject({ error: "denied" });
	expect(watcher.media(question)).toMatchObject({ offset: 0 });
	expect(anya.media(question, 10_000)).toMatchObject({ error: "denied" });
	expect(anya.media("../../etc")).toBeUndefined();
	expect(app.media(question)).toMatchObject({ mime: "image/png", bytes: png.length });

	// Chat reaches the table, not the OBS scene; spam is slowed down.
	expect(await anya.send("say", { text: "  привет\u0007 всем  " })).toMatchObject({ ok: true });
	await until("chat", () => borya.frames.some((f) => f.si?.some((m) => !m.IsSystem && m.Text === "привет  всем" && m.Sender === "Аня")));
	expect(obs.frames.some((f) => f.si?.some((m) => !m.IsSystem))).toBe(false);
	for (let i = 0; i < 7; i++) await anya.send("say", { text: `спам ${i}` });
	expect(await anya.send("say", { text: "ещё" })).toMatchObject({ ok: false, code: "TOO_FAST" });

	// Engine-internal messages never pass for a person.
	const before = host.texts().length;
	await anya.send("si", { text: "CONNECT\nfake" });
	await wait(300);
	expect(host.texts().slice(before).some((t) => t.includes("fake"))).toBe(false);

	// Nothing a person receives is over the relay frame size.
	expect([host, anya, borya, late, watcher, obs].flatMap((s) => s.oversize)).toEqual([]);

	// The organizer ends the game: every table hears why, the lobby is open again.
	expect(await host.send("stop")).toMatchObject({ ok: true });
	expect([...anya.frames].reverse().find((f) => f.closed)?.closed).toBe("Ведущий закончил игру.");
	await until("lobby", () => host.lobby()?.running === false);
	expect(anya.media(question)).toMatchObject({ error: "denied" });
}, 120_000);

test("a heavy picture reaches the players as a light copy made on the organizer's own screen", async () => {
	const dir = await temp();
	const { app } = lobby(dir);
	const host = screen(app, "local/owner", owner);
	const admin = screen(app, "r1", { id: "admin", role: "admin", name: "Помощник" });
	const anya = screen(app, "a1", player("a", "Аня"));
	const heavy = Buffer.concat([png, Buffer.alloc(300_000, 5)]);
	const file = join(dir, "heavy.siq");
	await writeFile(file, imagePack(heavy));
	const packed = statSync(file).size;
	const uploaded = await app.upload((await host.send("upload-token")).token as string, file, packed);
	const packId = (uploaded.body.pack as { id: string }).id;
	await until("the chosen pack", () => host.lobby()?.packId === packId);
	// Only the screen on this computer hears which pictures are heavy; it reads them before the game.
	const [id = ""] = host.lobby()?.heavy ?? [];
	expect(host.lobby()?.heavy).toEqual([id]);
	expect(admin.lobby()).toMatchObject({ packId });
	expect(admin.lobby()?.heavy).toBeUndefined();
	expect(anya.lobby()?.heavy).toBeUndefined();
	expect(app.media(id)).toMatchObject({ bytes: heavy.length });
	expect(await admin.send("light-token", { id })).toMatchObject({ ok: false, code: "FORBIDDEN" });
	expect(await anya.send("light-token", { id })).toMatchObject({ ok: false, code: "FORBIDDEN" });
	expect(await host.send("light-token", { id: "a".repeat(64) })).toMatchObject({ ok: false, code: "BAD_COMMAND" });

	expect(await host.send("settings", { players: 1 })).toMatchObject({ ok: true });
	expect(await host.send("start")).toMatchObject({ ok: true });
	await until("seats", () => [host, anya].every((s) => s.seat()?.result === "Success"));
	expect(await host.send("si", { text: "START" })).toMatchObject({ ok: true });
	await until(
		"the question",
		() => {
			app.receive("local/owner", { op: "si", cid: `m${++counter}`, text: "MOVE\n1" });
			return anya.texts().some((t) => t.includes(`https://sbm.invalid/${id}`));
		},
		60_000,
	);
	expect(anya.media(id)).toMatchObject({ total: heavy.length, mime: "image/png" });

	const copy = join(dir, "copy.webp");
	const put = async (body: Buffer) => {
		await writeFile(copy, body);
		return app.upload((await host.send("light-token", { id })).token as string, copy, body.length);
	};
	expect(await put(Buffer.from("<svg onload=…>"))).toMatchObject({ status: 400 });
	const webp = Buffer.concat([Buffer.from("RIFF\0\0\0\0WEBPVP8 ", "latin1"), Buffer.alloc(70_000, 9)]);
	expect(await put(webp)).toMatchObject({ status: 200 });
	// A download that has begun goes on with the same file; the next one takes the copy.
	expect(anya.media(id, 65536)).toMatchObject({ offset: 65536, total: heavy.length, mime: "image/png" });
	const first = anya.media(id), second = anya.media(id, 65536);
	expect(first).toMatchObject({ total: webp.length, mime: "image/webp" });
	expect(Buffer.concat([first, second].map((m) => Buffer.from(m?.data ?? "", "base64")))).toEqual(webp);
	// The organizer's own table keeps the picture of the pack.
	expect(app.media(id)).toMatchObject({ bytes: heavy.length, mime: "image/png" });
	expect(await host.send("stop")).toMatchObject({ ok: true });
	await until("no heavy pictures left", () => host.lobby()?.running === false && host.lobby()?.heavy?.length === 0);

	// The copies leave the disk with the pack. A picture that a copy would not make lighter is not offered again.
	const stored = () => readdirSync(join(dir, "library", "media"));
	expect(stored()).toContain(`${id}.light`);
	expect(await host.send("delete-pack", { pack: packId })).toMatchObject({ ok: true });
	expect(stored()).toEqual([]);
	await writeFile(file, imagePack(heavy));
	await app.upload((await host.send("upload-token")).token as string, file, packed);
	await until("the heavy picture again", () => host.lobby()?.heavy?.length === 1);
	expect(await host.send("light-none", { id })).toMatchObject({ ok: true });
	expect(await host.send("pack", { pack: packId })).toMatchObject({ ok: true });
	expect(host.lobby()?.heavy).toEqual([]);
}, 120_000);

test("a person who drops out keeps the seat for a moment, then the seat is free", async () => {
	const dir = await temp();
	const { app } = lobby(dir, { grace: 1500 });
	const host = screen(app, "local/owner", owner);
	await savePack(app, host, dir);
	screen(app, "a1", player("a", "Аня"));
	// Four seats chosen, one player came: one seat, so no question goes to an empty place.
	expect(await host.send("settings", { players: 4 })).toMatchObject({ ok: true });
	expect(await host.send("start")).toMatchObject({ ok: true });
	await until("persons", () => host.frames.some((f) => f.persons?.some((p) => p.Name === "Аня" && p.IsOnline)));
	const seated = [...host.frames].reverse().find((f) => f.persons)?.persons ?? [];
	expect(seated.filter((p) => p.Role === "Player")).toHaveLength(1);
	app.disconnect("a1");
	await wait(300);
	const back = screen(app, "a2", player("a", "Аня"));
	expect(back.seat()).toMatchObject({ result: "Success", role: "Player", name: "Аня" });
	app.disconnect("a2");
	await until(
		"the seat to free",
		() => [...host.frames].reverse().find((f) => f.persons)?.persons?.some((p) => p.Role === "Player" && !p.IsOnline),
		10_000,
	);
	const other = screen(app, "b", player("b", "Боря"));
	await until("the new player", () => other.seat()?.role === "Player");
}, 60_000);

test("the lobby without an engine, the restart notice and frame parts", async () => {
	const dir = await temp();
	const { app } = lobby(dir, { helper: null });
	const host = screen(app, "local/owner", owner);
	const saved = await savePack(app, host, dir);
	expect(host.lobby()?.engine).toBe(false);
	// The showman is a person on stream: a new lobby starts as a classic oral game.
	expect(host.lobby()?.rules).toMatchObject({ GameMode: "Classic", Oral: true, OralPlayersActions: true });
	expect(await host.send("start")).toMatchObject({ ok: false, code: "NO_ENGINE" });
	// The «Правила» and «Время» tabs keep only valid values; «По умолчанию» brings back the engine's.
	expect(await host.send("settings", { players: 40, name: "  Пятничная\n игра ", rules: { GameMode: "Quiz", Oral: true, ReadingSpeed: 35 }, time: { Round: 900 } })).toMatchObject({ ok: true });
	expect(host.lobby()).toMatchObject({ players: 12, name: "Пятничная игра", rules: { GameMode: "Quiz", Oral: true, ReadingSpeed: 35, FalseStart: true }, time: { Round: 900, Answering: 25 } });
	expect(await host.send("settings", { rules: { GameMode: "Казино", ReadingSpeed: 500, Managed: "да", QuestionWithButtonPenalty: "None" }, time: { Round: -1, ButtonsAccepting: 250 } })).toMatchObject({ ok: true });
	expect(host.lobby()).toMatchObject({ rules: { GameMode: "Quiz", ReadingSpeed: 35, Managed: false, QuestionWithButtonPenalty: "None" }, time: { Round: 900, ButtonsAccepting: 250 } });
	expect(await host.send("settings", { reset: "time" })).toMatchObject({ ok: true });
	expect(host.lobby()).toMatchObject({ rules: { GameMode: "Quiz" }, time: { Round: 3600, ButtonsAccepting: 300 } });
	expect(await host.send("settings", { time: { Round: 900 }, reset: "all" })).toMatchObject({ ok: true });
	expect(host.lobby()).toMatchObject({ rules: { GameMode: "Classic", Oral: true, ReadingSpeed: 20 }, time: { Round: 3600 } });
	expect(await host.send("pack", { pack: "f".repeat(64) })).toMatchObject({ ok: false, code: "BAD_PACK" });
	expect(await host.send("delete-pack", { pack: "f".repeat(64) })).toMatchObject({ ok: false, code: "BAD_PACK" });
	app.close();
	apps.splice(apps.indexOf(app), 1);

	// The warm-up pack that 0.5.8 and earlier put into every library is removed on the next start.
	const shelf = new DatabaseSync(join(dir, "library", "library.sqlite"));
	const stored = shelf.prepare("SELECT json FROM library WHERE id=?").get(saved) as { json: string };
	shelf.prepare("UPDATE library SET json=? WHERE id=?").run(JSON.stringify({ ...JSON.parse(stored.json), source: { kind: "demo" } }), saved);
	shelf.close();

	// A game the Host lost on restart is reported once in the lobby.
	const db = new DatabaseSync(join(dir, "room", "quiz.sqlite"));
	const row = db.prepare("SELECT json FROM lobby").get() as { json: string };
	db.prepare("UPDATE lobby SET json=?").run(JSON.stringify({ ...JSON.parse(row.json), running: true }));
	db.close();
	const again = lobby(dir, { helper: null }).app;
	const next = screen(again, "local/owner", owner);
	expect(next.lobby()).toMatchObject({ running: false, notice: expect.stringMatching(/перезапускал/), packs: [], packId: "" });
	expect(existsSync(join(dir, "library", "packs", saved))).toBe(false);

	const big = parts({
		type: "app",
		si: Array.from({ length: 300 }, (_, i) => ({ IsSystem: true, Sender: "@", Text: `ТЕКСТ ${i} ${"ё".repeat(100)}` })),
	});
	expect(big.length).toBeGreaterThan(1);
	for (const part of big) expect(Buffer.byteLength(JSON.stringify(part))).toBeLessThanOrEqual(15000);
	expect(JSON.parse(big.map((p) => p.s).join("")).si).toHaveLength(300);
});

test("the pack library: an own pack from the editor, choosing, deleting with its media", async () => {
	const dir = await temp();
	const { app } = lobby(dir, { helper: null });
	const host = screen(app, "local/owner", owner);
	await until("the library", () => host.lobby()?.packs);
	const draftFile = join(dir, "draft.json");
	await writeFile(
		draftFile,
		JSON.stringify({
			name: "Мой пак",
			authors: ["Paracetamol"],
			rounds: [{ name: "Р", themes: [{ name: "Т", questions: [{ price: 100, text: "Вопрос?", right: ["Ответ"] }] }] }],
		}),
	);
	const token = (await host.send("draft-token")).token as string;
	expect(app.uploadAllowed(token)).toBe(4 * 1024 * 1024);
	const saved = await app.upload(token, draftFile, statSync(draftFile).size);
	expect(saved).toMatchObject({ status: 200, body: { ok: true, pack: { name: "Мой пак", questions: 1, source: "editor" } } });
	const mine = (saved.body.pack as { id: string }).id;
	await until("the chosen pack", () => host.lobby()?.packId === mine);
	await host.send("draft", { pack: mine });
	expect(host.frames.find((f) => f.draft)?.draft).toMatchObject({ pack: mine, draft: { name: "Мой пак" } });
	// A used token does not work twice; a broken draft is refused with a reason.
	expect(app.uploadAllowed(token)).toBeUndefined();
	const bad = join(dir, "bad.json");
	await writeFile(bad, JSON.stringify({ name: "x", rounds: [{ themes: [{ name: "t", questions: [{ text: "q", right: [] }] }] }] }));
	const token2 = (await host.send("draft-token")).token as string;
	expect(await app.upload(token2, bad, 80)).toMatchObject({ status: 400 });
	await writeFile(bad, JSON.stringify({ name: "x", rounds: [{ themes: [{ name: "t", questions: [{ text: "q", right: [] }] }] }] }));
	const token3 = (await host.send("draft-token")).token as string;
	expect(await app.upload(token3, bad, statSync(bad).size)).toMatchObject({ status: 400, body: { message: expect.stringMatching(/Нет ответа/) } });

	// An uploaded pack with media; deleting the chosen pack removes its files and leaves nothing chosen.
	const file = join(dir, "pictures.siq");
	await writeFile(file, imagePack());
	const token4 = (await host.send("upload-token")).token as string;
	const uploaded = await app.upload(token4, file, imagePack().length);
	const pictures = (uploaded.body.pack as { id: string }).id;
	expect(readdirSync(join(dir, "library", "media"))).toHaveLength(2);
	expect(await host.send("delete-pack", { pack: pictures })).toMatchObject({ ok: true });
	expect(readdirSync(join(dir, "library", "media"))).toHaveLength(0);
	expect(existsSync(join(dir, "library", "packs", pictures))).toBe(false);
	expect(host.lobby()?.packId).toBe("");
	// Another lobby of this organizer sees the same library.
	const other = openQuiz({ data: join(dir, "room2"), library: join(dir, "library"), link, helper: null });
	apps.push(other);
	const second = screen(other, "local/owner2", owner);
	await until("library", () => second.lobby()?.packs?.some((p) => p.id === mine));
});

test("the SIGame library: the list once an hour, a download into the library, honest errors", async () => {
	const dir = await temp();
	const calls: string[] = [];
	const siq = imagePack();
	const id = "3a9676c8-d697-4c43-94dc-3f87c73747c7";
	const fetcher = (async (input: string | URL | Request) => {
		const url = String(input);
		calls.push(url);
		const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
		if (url.includes("facets/authors")) return json([{ id: 6, name: "SYLAR" }]);
		if (url.includes("facets/tags")) return json([{ id: 41, name: "Кино" }]);
		if (url.includes("facets/restrictions")) return json([{ id: 2, name: "Age", value: "12+" }]);
		if (url.includes("facets/languages")) return json([{ id: 1, code: "ru-RU" }, { id: 403, code: "en-US" }]);
		if (url.includes("facets/")) return json([]);
		if (url.includes("packages?"))
			return json({
				packages: [
					{
						id,
						name: "Кинопак",
						authorIds: [6],
						tagIds: [41],
						restrictionIds: [2],
						questionCount: 1,
						size: siq.length,
						rounds: [{ name: "Один" }],
						contentTypeStatistic: { text: 1, image: 2 },
						downloadCount: 5,
						languageId: 1,
						directContentUri: `https://vladimirkhil.com/sistorage/packages/${id}.siq`,
					},
					// English packs fill the top of the date order; the Russian library leaves them out.
					{ id: "00000000-0000-4000-8000-000000000003", name: "SIGame mix 20", languageId: 403, directContentUri: "https://vladimirkhil.com/sistorage/packages/mix.siq" },
					{ id: "00000000-0000-4000-8000-000000000001", name: "Чужая ссылка", directContentUri: "https://evil.example/pack.siq" },
				],
				total: 3,
			});
		if (url.endsWith(`${id}.siq`)) return new Response(new Uint8Array(siq));
		return new Response("", { status: 404 });
	}) as typeof fetch;
	const { app } = lobby(dir, { helper: null, storage: new Storage(fetcher) });
	const host = screen(app, "local/owner", owner);
	const anya = screen(app, "a", player("a"));
	expect(await anya.send("storage-list")).toMatchObject({ ok: false, code: "FORBIDDEN" });
	expect(await host.send("storage-list")).toMatchObject({ ok: true });
	const list = host.frames.find((f) => f.storage)?.storage;
	// A pack whose file is not on SIStorage itself is not offered, nor one in another language.
	expect(list).toEqual([expect.objectContaining({ id, name: "Кинопак", authors: ["SYLAR"], tags: ["Кино"], age: "12+", media: ["image"] })]);
	await host.send("storage-list");
	expect(calls.filter((c) => c.includes("packages?"))).toHaveLength(1);
	expect(await host.send("storage-get", { id })).toMatchObject({ ok: true });
	await until("the downloaded pack", () => host.lobby()?.packs?.find((p) => p.name === "Картинки"));
	const stored = host.lobby()?.packs?.find((p) => p.name === "Картинки");
	expect(stored).toMatchObject({ source: "storage", media: 2 });
	expect(host.lobby()?.packId).toBe(stored?.id);
	expect(await host.send("storage-get", { id: "00000000-0000-4000-8000-000000000002" })).toMatchObject({
		ok: false,
		code: "PACK",
		message: expect.stringMatching(/нет в библиотеке/),
	});
	expect(await host.send("storage-get", { id: "../x" })).toMatchObject({ ok: false, code: "BAD_PACK" });
	// Offline: the organizer hears it plainly.
	const offline = new Storage((async () => {
		throw new TypeError("fetch failed");
	}) as typeof fetch);
	await expect(offline.packs()).rejects.toThrow(/недоступна/);
});

test("a rehearsal: the engine's computer players take the seats, choose and press; the table can make a bot by itself", async () => {
	const dir = await temp();
	const { app } = lobby(dir, { practice: 3 });
	const host = screen(app, "local/owner", owner);
	const anya = screen(app, "a", player("a", "Аня"));
	await until("the waiting player", () => host.lobby()?.waiting?.length === 1);
	await savePack(app, host, dir);
	expect(await host.send("settings", { players: 4 })).toMatchObject({ ok: true });
	expect(await host.send("start")).toMatchObject({ ok: true });
	await until("the seat", () => anya.seat()?.result === "Success");
	expect(anya.seat()).toMatchObject({ role: "Player", name: "Аня" });
	const persons = () => [...host.frames].reverse().find((f) => f.persons)?.persons ?? [];
	await until("the computer players", () => persons().filter((p) => p.Role === "Player" && p.Name.startsWith("Бот ")).length === 3);
	// «Сделать ботом» of the original table: a seat of a person becomes a computer player.
	expect(await host.send("si", { text: "CONFIG\nADDTABLE" })).toMatchObject({ ok: true });
	expect(await host.send("si", { text: "CONFIG\nCHANGETYPE\nplayer\n4" })).toMatchObject({ ok: true });
	await until("a fourth computer player", () => new Set(persons().filter((p) => p.Role === "Player" && p.Name.startsWith("Бот ")).map((p) => p.Name)).size === 4);
	// The game goes by itself: somebody of them picks a question or presses the button.
	expect(await host.send("si", { text: "START" })).toMatchObject({ ok: true });
	await until("a question picked or a button pressed", () => {
		app.receive("local/owner", { op: "si", cid: `m${++counter}`, text: "MOVE\n1" });
		return host.texts().some((t) => /^(CHOICE|PERSON|YOUTRY|TRY|ENDTRY|THINK|ANSWERS?)\n?/.test(t));
	});
}, 60_000);

test("a newcomer is news for the organizer's desk, not for every viewer", async () => {
	const { app } = lobby(await temp(), { helper: null });
	const host = screen(app, "local/owner", owner);
	const viewers = ["a", "b", "c"].map((id) => screen(app, id, player(id)));
	await until("three in the list", () => host.lobby()?.waiting?.length === 3);
	const before = viewers.map((v) => v.frames.length);
	screen(app, "d", player("d"));
	await until("the fourth in the list", () => host.lobby()?.waiting?.length === 4);
	app.disconnect("d");
	await until("the fourth gone", () => host.lobby()?.waiting?.length === 3);
	expect(viewers.map((v) => v.frames.length)).toEqual(before);
});

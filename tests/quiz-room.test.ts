// «Своя кнопка» inside a room: acknowledgements and retries, restart, frame sizes, media access,
// identities, the round report and the organizer's pack library.
import { existsSync, readdirSync, statSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import type { AppFrame, ItemView } from "../games/quiz/model.js";
import {
	openQuiz,
	parts,
	profilePicture,
	type QuizActor,
	type QuizApp,
} from "../games/quiz/showbase.js";
import { importPack } from "../games/quiz/siq.js";
import { PackLibrary } from "../games/quiz/store.js";
import { mp4, png, v5Pack } from "./fixtures/quiz-packs.js";
import { zip } from "./fixtures/quiz-zip.js";

const dirs: string[] = [];
const apps: QuizApp[] = [];
afterEach(async () => {
	vi.useRealTimers();
	for (const app of apps.splice(0)) app.close();
	for (const dir of dirs.splice(0))
		await rm(dir, { recursive: true, force: true });
});
async function temp() {
	const dir = await mkdtemp(join(tmpdir(), "showbase-quiz-room-"));
	dirs.push(dir);
	return dir;
}
const site = "https://showbase.example";
const link = (kind: "player" | "admin" | "overlay") =>
	kind === "player"
		? `${site}/quiz/?room=ABC123`
		: `http://127.0.0.1:47000/quiz/${kind}`;

function lobby(dir: string, data = "room") {
	const rounds: Record<string, unknown>[] = [];
	const app = openQuiz({
		data: join(dir, data),
		library: join(dir, "library"),
		link,
		round: (event) => rounds.push(event),
		host: { name: "Ведущий", avatar: "🎩" },
	});
	apps.push(app);
	return { app, rounds };
}
const flush = () => vi.advanceTimersByTime(300);
const fake = () =>
	vi.useFakeTimers({
		toFake: ["setTimeout", "clearTimeout", "Date"],
		now: new Date("2026-12-10T12:00:00Z"),
	});

let counter = 0;
function screen(
	app: QuizApp,
	peer: string,
	actor: QuizActor,
	relay = !peer.startsWith("local/"),
) {
	const messages: AppFrame[] = [];
	const oversize: number[] = [];
	const pending = new Map<string, string[]>();
	let raw = 0;
	app.connect(
		peer,
		actor,
		(body) => {
			raw++;
			const size = Buffer.byteLength(JSON.stringify(body));
			if (size > 15000) oversize.push(size);
			if (body.type === "app-part") {
				const id = String(body.id);
				const list = pending.get(id) ?? [];
				list[Number(body.i)] = String(body.s);
				pending.set(id, list);
				if (list.filter((x) => x !== undefined).length === Number(body.n)) {
					pending.delete(id);
					messages.push(JSON.parse(list.join("")) as AppFrame);
				}
			} else messages.push(body as unknown as AppFrame);
		},
		relay,
	);
	const model = () => {
		const out: Partial<AppFrame> = {};
		for (const m of messages) {
			if (m.view) out.view = m.view;
			if (m.me !== undefined) out.me = m.me;
			if (m.owner) out.owner = m.owner;
			if (m.join) out.join = m.join;
		}
		return out;
	};
	return {
		messages,
		oversize,
		get raw() {
			return raw;
		},
		model,
		send(
			op: string,
			data: Record<string, unknown> = {},
			cid = `c${++counter}`,
		) {
			app.receive(peer, { op, cid, ...data });
			return [...messages].reverse().find((m) => m.ack === cid);
		},
		media(id: string, offset = 0) {
			const before = messages.length;
			app.receive(peer, { op: "media", id, offset });
			return messages.slice(before).find((m) => m.media)?.media;
		},
	};
}
const ownerActor: QuizActor = {
	id: "owner-seat",
	role: "owner",
	name: "Ведущий",
};
const playerActor = (id: string, name = id): QuizActor => ({
	id,
	role: "player",
	name,
});

test("commands are acknowledged once; a retry repeats the answer without repeating the effect", async () => {
	const dir = await temp();
	fake();
	const { app } = lobby(dir);
	const owner = screen(app, "local/owner", ownerActor);
	const a = screen(app, "peer-a", playerActor("a", "Аня"));
	screen(app, "peer-b", playerActor("b", "Боря"));
	flush();
	expect(owner.model().join).toEqual({
		url: `${site}/quiz/?room=ABC123`,
		site: "showbase.example",
		code: "ABC123",
	});
	expect(owner.model().view?.table.map((p) => p.name)).toEqual(["Аня", "Боря"]);
	expect(owner.model().view?.host).toEqual({ name: "Ведущий", avatar: "🎩" });
	expect(owner.send("start", {}, "start-1")).toMatchObject({ ok: true });
	expect(owner.send("next", {}, "next-1")).toMatchObject({ ok: true });
	flush();
	expect(owner.model().view?.phase).toBe("board");
	// The same cid again: the same answer, the game does not restart.
	expect(owner.send("start", {}, "start-1")).toMatchObject({ ok: true });
	flush();
	expect(owner.model().view?.phase).toBe("board");
	// A refusal is remembered too.
	expect(a.send("press", {}, "press-1")).toMatchObject({
		ok: false,
		code: "NOT_NOW",
	});
	expect(a.send("press", {}, "press-1")).toMatchObject({
		ok: false,
		code: "NOT_NOW",
	});
	// Players cannot run the show; broken requests get no answer and break nothing.
	expect(a.send("start")).toMatchObject({ ok: false, code: "INVALID_PAYLOAD" });
	expect(a.send("upload-token")).toMatchObject({
		ok: false,
		code: "FORBIDDEN",
	});
	expect(a.send("delete-pack", { pack: "x" })).toMatchObject({
		ok: false,
		code: "FORBIDDEN",
	});
	const count = a.messages.length;
	app.receive("peer-a", { op: "press", cid: "bad cid with spaces" });
	app.receive("peer-a", "not an object");
	app.receive("peer-a", null);
	app.receive("nobody", { op: "start", cid: "x" });
	expect(a.messages.length).toBe(count);
	const spectator = screen(app, "peer-v", {
		id: "v",
		role: "spectator",
		name: "Зритель",
	});
	expect(spectator.send("press")).toMatchObject({
		ok: false,
		code: "FORBIDDEN",
	});
	flush();
	expect(spectator.model().me).toBeUndefined();
	expect(spectator.model().owner).toBeUndefined();
	expect(a.model().owner).toBeUndefined();
	expect(a.model().me).toMatchObject({ id: "a", seated: true });
	// hello: the page lost its copy, the room sends everything again.
	const before = a.messages.length;
	app.receive("peer-a", { op: "hello" });
	flush();
	expect(a.messages.slice(before).some((m) => m.view && m.me)).toBe(true);
});

test("a restarted lobby resumes the same game, paused, with players and answers", async () => {
	const dir = await temp();
	fake();
	let { app } = lobby(dir);
	let owner = screen(app, "local/owner", ownerActor);
	const a = screen(app, "peer-a", playerActor("a"));
	screen(app, "peer-b", playerActor("b"));
	owner.send("start");
	owner.send("next");
	// Equal scores: the room draws who chooses first. The showman hands the turn to a.
	expect(owner.send("chooser", { player: "a" })).toMatchObject({ ok: true });
	// a chooses «Котики 200»: the demo board, the first theme, question index 1.
	expect(a.send("pick", { theme: 0, question: 1 })).toMatchObject({ ok: true });
	// The question is read, then the button opens.
	vi.advanceTimersByTime(5000);
	flush();
	expect(owner.model().view?.phase).toBe("buzz");
	expect(a.send("press")).toMatchObject({ ok: true });
	expect(a.send("answer", { text: "девять" })).toMatchObject({ ok: true });
	flush();
	expect(owner.model().owner?.typed).toBe("девять");
	app.close();
	apps.splice(apps.indexOf(app), 1);
	vi.advanceTimersByTime(60000);

	({ app } = lobby(dir));
	owner = screen(app, "local/owner", ownerActor);
	flush();
	const view = owner.model().view;
	expect(view?.phase).toBe("judging");
	expect(view?.table.map((p) => p.id)).toEqual(["a", "b"]);
	expect(owner.model().owner?.typed).toBe("девять");
	// Judging has no clock: nothing to pause. A question with a clock resumes paused.
	expect(owner.send("judge", { right: true })).toMatchObject({ ok: true });
	flush();
	expect(owner.model().view?.table.find((p) => p.id === "a")?.score).toBe(200);
	owner.send("next");
	const b = screen(app, "peer-b", playerActor("b"));
	expect(b.send("pick", { theme: 1, question: 0 })).toMatchObject({
		ok: false,
	});
	const a2 = screen(app, "peer-a2", playerActor("a"));
	expect(a2.send("pick", { theme: 1, question: 0 })).toMatchObject({
		ok: true,
	});
	app.close();
	apps.splice(apps.indexOf(app), 1);
	vi.advanceTimersByTime(3_600_000);
	({ app } = lobby(dir));
	owner = screen(app, "local/owner", ownerActor);
	flush();
	expect(owner.model().view).toMatchObject({ phase: "reading", paused: true });
	expect(owner.model().view?.deadline).toBeUndefined();
	expect(owner.send("resume")).toMatchObject({ ok: true });
	flush();
	expect(owner.model().view?.paused).toBe(false);
	expect(owner.model().view?.deadline).toBeGreaterThan(Date.now());
});

test("every frame fits the relay, however many people came", async () => {
	const dir = await temp();
	fake();
	const { app } = lobby(dir);
	const owner = screen(app, "local/owner", ownerActor);
	owner.send("settings", { settings: { mode: "hall" } });
	const people = Array.from({ length: 400 }, (_, i) =>
		screen(
			app,
			`peer-${i}`,
			playerActor(`p${i}`, `Очень длинное имя зрителя номер ${i} 🙂🙂`),
		),
	);
	flush();
	owner.send("start");
	owner.send("next");
	owner.send("pick", { theme: 0, question: 0 });
	for (const [i, p] of people.entries())
		p.send("answer", { text: `ответ номер ${i} ${"ё".repeat(80)}` });
	flush();
	const model = owner.model();
	expect(model.owner?.players).toHaveLength(300);
	expect(model.owner?.playersTotal).toBe(400);
	expect(model.owner?.groups).toHaveLength(60);
	expect(model.view?.lobby.total).toBe(400);
	expect(owner.oversize).toEqual([]);
	for (const p of people.slice(0, 5)) expect(p.oversize).toEqual([]);
	const frame = parts({ type: "app", text: "😀".repeat(20000) });
	expect(frame.length).toBeGreaterThan(1);
	for (const f of frame)
		expect(Buffer.byteLength(JSON.stringify(f))).toBeLessThanOrEqual(15000);
	expect(JSON.parse(frame.map((f) => f.s).join(""))).toEqual({
		type: "app",
		text: "😀".repeat(20000),
	});
});

test("media: phones get what is on screen, video only the stream and the showman, in small chunks", async () => {
	const dir = await temp();
	const file = join(dir, "v5.siq");
	await writeFile(file, v5Pack());
	const pack = await importPack(file, join(dir, "library", "media"));
	const library = new PackLibrary(join(dir, "library", "packs.sqlite"));
	library.addPack({ ...pack }, pack.bytes, Date.now());
	library.close();
	fake();
	const { app } = lobby(dir);
	const owner = screen(app, "local/owner", ownerActor);
	const a = screen(app, "peer-a", playerActor("a"));
	const spectator = screen(app, "peer-v", {
		id: "v",
		role: "spectator",
		name: "v",
	});
	const overlay = screen(app, "peer-o", {
		id: "o",
		role: "overlay",
		name: "OBS",
	});
	expect(owner.send("pack", { pack: pack.id })).toMatchObject({ ok: true });
	expect(owner.send("pack", { pack: "f".repeat(64) })).toMatchObject({
		ok: false,
		code: "BAD_PACK",
	});
	const first = pack.rounds[0]?.themes[0]?.questions[0];
	const id = (kind: string) => {
		const item = first?.content.find((i) => i.kind === kind);
		if (!item || item.kind === "text") throw new Error(kind);
		return item.media;
	};
	const answerImage = first?.answer[0];
	if (!answerImage || answerImage.kind === "text") throw new Error("answer");
	// Before the question, nothing.
	expect(a.media(id("image"))).toMatchObject({ error: "denied" });
	expect(overlay.media(id("video"))).toMatchObject({ error: "denied" });
	// The showman may preview anything of the chosen pack.
	expect(owner.media(id("video"))).toMatchObject({
		offset: 0,
		total: mp4.length,
	});
	expect(app.media(id("image"))).toMatchObject({
		mime: "image/png",
		bytes: png.length,
	});
	expect(app.media("0".repeat(64))).toBeUndefined();
	expect(app.media("../../secret")).toBeUndefined();
	owner.send("start");
	owner.send("next");
	expect(a.send("pick", { theme: 0, question: 0 })).toMatchObject({ ok: true });
	flush();
	const content = a.model().view?.question?.content as ItemView[];
	expect(
		content.map((i) =>
			i.kind === "text" ? "text" : `${i.kind}:${i.available}`,
		),
	).toEqual(["text", "image:true", "audio:true", "video:false"]);
	const image = a.media(id("image"));
	expect(Buffer.from(image?.data ?? "", "base64")).toEqual(png);
	expect(spectator.media(id("audio"))).toMatchObject({ offset: 0 });
	expect(a.media(id("video"))).toMatchObject({ error: "denied" });
	expect(a.media(answerImage.media)).toMatchObject({ error: "denied" });
	expect(a.media(id("image"), -5)).toMatchObject({ error: "denied" });
	expect(a.media("not-a-hash")).toBeUndefined();
	// The video in 48 KB chunks, each split to fit the relay.
	const chunks: Buffer[] = [];
	for (let offset = 0; offset < mp4.length; ) {
		const chunk = overlay.media(id("video"), offset);
		const data = Buffer.from(chunk?.data ?? "", "base64");
		expect(data.length).toBeGreaterThan(0);
		expect(data.length).toBeLessThanOrEqual(48 * 1024);
		chunks.push(data);
		offset += data.length;
	}
	expect(Buffer.concat(chunks)).toEqual(mp4);
	expect(chunks.length).toBe(2);
	expect(overlay.oversize).toEqual([]);
	expect(owner.oversize).toEqual([]);
	// The answer's picture opens with the answer.
	owner.send("skip");
	expect(a.media(answerImage.media)).toMatchObject({ offset: 0 });
});

test("identities: Twitch, emoji and site avatars only; the round report carries tickets and the organizer", async () => {
	const dir = await temp();
	fake();
	const { app, rounds } = lobby(dir);
	const owner = screen(app, "local/owner", ownerActor);
	const a = screen(app, "peer-a", playerActor("a", "a"));
	const b = screen(app, "peer-b", playerActor("b", "b"));
	const ticket = "123e4567-e89b-42d3-a456-426614174000";
	app.receive("peer-a", {
		op: "identify",
		ticket,
		name: "  Анна   Каренина ",
		avatar:
			"https://static-cdn.jtvnw.net/jtv_user_pictures/abc-profile_image-300x300.png",
	});
	app.receive("peer-b", {
		op: "identify",
		ticket: "not-a-ticket",
		name: "Борис",
		avatar: "https://evil.example/tracker.png",
	});
	flush();
	const players = owner.model().owner?.players ?? [];
	expect(players.map((p) => [p.name, p.avatar])).toEqual([
		[
			"Анна Каренина",
			"https://static-cdn.jtvnw.net/jtv_user_pictures/abc-profile_image-300x300.png",
		],
		["Борис", ""],
	]);
	expect(
		profilePicture(
			`${site}/api/avatar/123e4567-e89b-42d3-a456-426614174000?v=3`,
			site,
		),
	).toBeDefined();
	expect(
		profilePicture(`${site}/api/avatar/../../x?v=3`, site),
	).toBeUndefined();
	expect(profilePicture("🦊", site)).toBe("🦊");
	expect(profilePicture("javascript:alert(1)", site)).toBeUndefined();
	expect(
		profilePicture("http://static-cdn.jtvnw.net/x.png", site),
	).toBeUndefined();
	owner.send("start");
	owner.send("next");
	owner.send("chooser", { player: "a" });
	expect(a.send("pick", { theme: 0, question: 0 })).toMatchObject({ ok: true });
	owner.send("open");
	a.send("press");
	a.send("answer", { text: "котёнок" });
	owner.send("judge", { right: true });
	vi.advanceTimersByTime(90_000);
	expect(owner.send("end")).toMatchObject({ ok: true });
	expect(rounds).toHaveLength(1);
	expect(rounds[0]).toMatchObject({ seconds: 90, drawn: 1 });
	expect(String(rounds[0]?.round)).toMatch(/^\d+\/1$/);
	expect(rounds[0]?.players).toEqual([
		{ ticket, won: true, rank: 1, seconds: 90 },
		{ organizer: true, won: false, rank: null, seconds: 90 },
	]);
	// Ending again reports nothing new.
	expect(owner.send("end")).toMatchObject({ ok: false, code: "NOT_NOW" });
	expect(rounds).toHaveLength(1);
	flush();
	expect(b.model().view?.winners).toEqual(["a"]);
});

test("the pack library: upload once, offered in the next lobby, deleted with its media", async () => {
	const dir = await temp();
	const first = lobby(dir, "lobby-1");
	const owner = screen(first.app, "local/owner", ownerActor);
	const upload = async (bytes: Buffer, token?: string, size = bytes.length) => {
		const file = join(dir, `upload-${++counter}.part`);
		await writeFile(file, bytes);
		const t = token ?? (owner.send("upload-token")?.token as string);
		const result = await first.app.upload(t, file, size);
		expect(existsSync(file)).toBe(false);
		return result;
	};
	const token = owner.send("upload-token")?.token as string;
	expect(token).toMatch(/^[0-9a-f]{64}$/);
	expect(first.app.uploadAllowed(token)).toBe(500 * 1024 * 1024);
	expect(first.app.uploadAllowed("nope")).toBeUndefined();
	const ok = await upload(v5Pack(), token);
	expect(ok).toMatchObject({
		status: 200,
		body: { ok: true, pack: { name: "Пак пятой версии", questions: 7 } },
	});
	// A token works once.
	expect(await upload(v5Pack(), token)).toMatchObject({ status: 403 });
	expect(await upload(v5Pack(), "f".repeat(64))).toMatchObject({ status: 403 });
	expect(await upload(v5Pack(), undefined, 10)).toMatchObject({ status: 400 });
	expect(await upload(v5Pack(), undefined, 600 * 1024 * 1024)).toMatchObject({
		status: 413,
	});
	const broken = await upload(zip([{ name: "content.xml", data: "<oops" }]));
	expect(broken).toMatchObject({ status: 400, body: { ok: false } });
	expect(String(broken.body.message)).toMatch(/повреждено/);
	await new Promise((r) => setTimeout(r, 300));
	const model = owner.model().owner;
	const id = model?.packId as string;
	expect(id).toMatch(/^[0-9a-f]{64}$/);
	expect(model?.packs.map((p) => p.name)).toEqual([
		"Разминка от Paracetamol",
		"Пак пятой версии",
	]);
	const mediaDir = join(dir, "library", "media");
	expect(readdirSync(mediaDir)).toHaveLength(4);
	// The lobby's own state stays in its folder; the packs live in the library.
	expect(statSync(join(dir, "lobby-1", "quiz.sqlite")).isFile()).toBe(true);
	expect(existsSync(join(dir, "lobby-1", "media"))).toBe(false);
	first.app.close();
	apps.splice(apps.indexOf(first.app), 1);

	const second = lobby(dir, "lobby-2");
	const host = screen(second.app, "local/owner", ownerActor);
	await new Promise((r) => setTimeout(r, 300));
	expect(host.model().owner?.packId).toBe("demo");
	expect(host.model().owner?.packs.map((p) => p.id)).toEqual(["demo", id]);
	expect(host.send("pack", { pack: id })).toMatchObject({ ok: true });
	expect(host.send("delete-pack", { pack: id })).toMatchObject({
		ok: false,
		code: "PACK_IN_USE",
	});
	expect(host.send("delete-pack", { pack: "demo" })).toMatchObject({
		ok: false,
		code: "BAD_PACK",
	});
	host.send("pack", { pack: "demo" });
	expect(host.send("delete-pack", { pack: id })).toMatchObject({ ok: true });
	await new Promise((r) => setTimeout(r, 300));
	expect(host.model().owner?.packs.map((p) => p.id)).toEqual(["demo"]);
	expect(readdirSync(mediaDir)).toEqual([]);
});

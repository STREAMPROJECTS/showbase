// A room of «Своя игра» for the tests: a lobby with the real SIGame engine and the pages connected to it.
import { statSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach } from "vitest";
import type { AppFrame } from "../../games/quiz/model.js";
import { openQuiz, type QuizActor, type QuizApp, type QuizOptions } from "../../games/quiz/showbase.js";
import { testPack } from "./quiz-draft.js";

export const engine = join(process.cwd(), "games/sigame/host/bin/Release/net10.0/win-x64/sigame-host.exe");
export const dirs: string[] = [];
export const apps: QuizApp[] = [];
afterEach(async () => {
	for (const app of apps.splice(0)) app.close();
	await new Promise((done) => setTimeout(done, 300));
	for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true, maxRetries: 5 });
	// The engine lets its files go slowly on a busy computer.
}, 30000);
export async function temp() {
	const dir = await mkdtemp(join(tmpdir(), "showbase-sigame-room-"));
	dirs.push(dir);
	return dir;
}
export const site = "https://showbase.example";
export const link = (kind: "player" | "admin" | "overlay") =>
	kind === "player" ? `${site}/quiz/?room=ABC123` : `http://127.0.0.1:47000/quiz/${kind}`;
export const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

export function lobby(dir: string, extra: Partial<QuizOptions> = {}) {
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
export function screen(app: QuizApp, peer: string, actor: QuizActor) {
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
export async function until<T>(what: string, check: () => T | undefined | false, ms = 30_000): Promise<T> {
	const end = Date.now() + ms;
	for (;;) {
		const value = check();
		if (value) return value;
		if (Date.now() > end) throw Error(`timed out waiting for ${what}`);
		await wait(50);
	}
}
export const owner: QuizActor = { id: "owner-seat", role: "owner", name: "Ведущий" };
/** The organizer saves a pack from the editor (there is no built-in pack); it becomes the chosen one. */
export async function savePack(app: QuizApp, host: ReturnType<typeof screen>, dir: string) {
	const file = join(dir, `pack-${++counter}.json`);
	await writeFile(file, JSON.stringify(testPack));
	const token = (await host.send("draft-token")).token as string;
	const saved = await app.upload(token, file, statSync(file).size);
	const id = (saved.body.pack as { id: string }).id;
	await until("the chosen pack", () => host.lobby()?.packId === id);
	return id;
}
export const player = (id: string, name = id): QuizActor => ({ id, role: "player", name });

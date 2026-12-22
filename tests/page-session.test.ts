// The connection of the pages of «Своя игра» and «Поле чудес» against a server that breaks at a chosen moment:
// nothing the person did may vanish or happen twice, and a download goes on after the break.
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";
import { afterAll, afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Session, Status } from "../games/quiz/public/session.js";

const dir = mkdtempSync(join(tmpdir(), "showbase-page-session-"));
const page = join(dir, "session.mjs");
writeFileSync(
	page,
	ts
		.transpileModule(readFileSync("games/quiz/public/session.ts", "utf8"), { compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 } })
		.outputText.replace('"__SHOWBASE_RELAY__"', '"wss://server.invalid"')
		.replace('"__SHOWBASE_LOCAL__"', "false"),
);
afterAll(() => rmSync(dir, { recursive: true, force: true }));

type Message = Record<string, unknown> & { payload?: Record<string, unknown> };
/** One line of the page as the server sees it. */
class Wire {
	static CONNECTING = 0;
	static OPEN = 1;
	readyState = 0;
	seated = false;
	onopen?: (event: object) => void;
	onmessage?: (event: { data: string }) => void;
	onclose?: (event: object) => void;
	url = "wss://server.invalid/room";
	constructor() {
		lines.push(this);
		setTimeout(() => {
			this.readyState = 1;
			this.onopen?.({});
		}, 5);
	}
	send(text: string) {
		if (this.readyState !== 1) return;
		if (text === "showbase:keepalive") return void setTimeout(() => this.onmessage?.({ data: "showbase:alive" }), 5);
		const m = JSON.parse(text) as Message;
		// The answer of the server is on its way for a while, as over a real network.
		if (m.type === "join") return this.down({ type: "grant", token: "a".repeat(64) }, 60);
		if (m.type === "grant") {
			this.seated = true;
			return this.down({ type: "snapshot", game: "quiz-board" }, 60);
		}
		if (!this.seated) {
			this.down({ type: "reject", code: "INVALID_PAYLOAD" });
			return void setTimeout(() => this.lose(), 10);
		}
		if (m.type === "ping") return this.down({ type: "pong", id: m.id });
		host(this, m);
	}
	down(m: Record<string, unknown>, ms = 5) {
		setTimeout(() => {
			if (this.readyState === 1) this.onmessage?.({ data: JSON.stringify({ v: 1, ...m }) });
		}, ms);
	}
	lose() {
		if (this.readyState === 3) return;
		this.readyState = 3;
		this.onclose?.({});
	}
	close() {
		setTimeout(() => this.lose(), 1);
	}
}
let lines: Wire[] = [];
let host: (line: Wire, m: Message) => void = () => {};
const states: Status[] = [];
beforeEach(() => {
	lines = [];
	states.length = 0;
	const store = new Map<string, string>();
	vi.stubGlobal("sessionStorage", { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v), removeItem: (k: string) => store.delete(k) });
	vi.stubGlobal("location", { pathname: "/quiz/", search: "?room=1234ABCD", hash: "", origin: "https://site.invalid", href: "https://site.invalid/quiz/", reload() {} });
	vi.stubGlobal("history", { replaceState() {} });
	vi.stubGlobal("document", { hidden: false, readyState: "complete", addEventListener() {} });
	vi.stubGlobal("addEventListener", () => {});
	vi.stubGlobal("fetch", async () => new Response("{}", { status: 404 }));
	vi.stubGlobal("WebSocket", Wire);
});
afterEach(() => vi.unstubAllGlobals());
let opened = 0;
async function open(): Promise<Session> {
	const { openSession } = (await import(`${pathToFileURL(page).href}?${++opened}`)) as { openSession: () => Session };
	const session = openSession();
	session.onStatus((s) => states.push(s));
	await vi.waitFor(() => expect(states.at(-1)?.state).toBe("online"), 5000);
	return session;
}
const ack = (line: Wire, m: Message) => line.down({ type: "app", ack: m.payload?.cid, ok: true });

test("a file goes on loading after a break in the middle of it", async () => {
	const size = 700_000, part = 64_000;
	let broken = false;
	host = (line, m) => {
		if (m.payload?.op !== "media") return;
		const offset = Number(m.payload.offset);
		if (offset && !broken) {
			broken = true;
			return void setTimeout(() => line.lose(), 20);
		}
		const data = Buffer.alloc(Math.min(part, size - offset), 7).toString("base64");
		line.down({ type: "app", media: { id: m.payload.id, offset, total: size, mime: "image/png", data } });
	};
	const session = await open();
	const url = await session.media("f".repeat(64), "image/png");
	expect((await (await import("node:buffer")).resolveObjectURL(url)?.arrayBuffer())?.byteLength).toBe(size);
	expect(states.map((s) => s.state)).not.toContain("failed");
	expect(lines).toHaveLength(2);
}, 15_000);

test("a press caught by a break arrives, and the Host sees it under the same number", async () => {
	const seen: string[] = [];
	let mode: "lost" | "unanswered" | undefined = "lost";
	host = (line, m) => {
		if (m.payload?.op !== "say") return;
		const now = mode;
		mode = undefined;
		if (now !== "lost") seen.push(String(m.payload.cid));
		if (now) return line.lose();
		ack(line, m);
	};
	const session = await open();
	expect(await session.send("say", { text: "раз" })).toMatchObject({ ok: true });
	expect(seen).toHaveLength(1);
	mode = "unanswered";
	expect(await session.send("say", { text: "два" })).toMatchObject({ ok: true });
	expect(seen).toHaveLength(3);
	expect(seen[1]).toBe(seen[2]);
	expect(seen[0]).not.toBe(seen[1]);
}, 15_000);

test("a press that is only good for a moment is not sent later", async () => {
	const seen: unknown[] = [];
	let broken = false;
	host = (line, m) => {
		if (m.payload?.op !== "si") return;
		if (!broken) {
			broken = true;
			return line.lose();
		}
		seen.push(m.payload.text);
		ack(line, m);
	};
	const session = await open();
	expect(await session.send("si", { text: "I" }, 100)).toMatchObject({ ok: false, code: "TIMEOUT" });
	await vi.waitFor(() => expect(states.at(-1)?.state).toBe("online"), 5000);
	expect(await session.send("si", { text: "READY" })).toMatchObject({ ok: true });
	expect(seen).toEqual(["READY"]);
}, 15_000);

test("a word of refusal over the direct channel brings the page back at once", async () => {
	let channel: { readyState: string; onmessage?: (e: { data: string }) => void } | undefined;
	let last: { ondatachannel?: (e: object) => void } | undefined;
	vi.stubGlobal("RTCPeerConnection", class {
		ondatachannel?: (e: object) => void;
		iceGatheringState = "complete";
		connectionState = "new";
		localDescription = { sdp: "v=0" };
		constructor() {
			last = this;
		}
		async setRemoteDescription() {}
		async createAnswer() {
			return {};
		}
		async setLocalDescription() {}
		close() {
			if (channel) channel.readyState = "closed";
		}
	});
	host = (line, m) => {
		if (m.payload?.op === "hello" && lines.length === 1) line.down({ type: "rtc-offer", sdp: "v=0" });
		if (m.type !== "signal" || !m.answer) return;
		channel = {
			readyState: "open",
			...{ label: "showbase-v1", ordered: true, maxPacketLifeTime: null, maxRetransmits: null, bufferedAmount: 0 },
			...{
				send(text: string) {
					if ((JSON.parse(text) as Message).type === "release-signaling") line.down({ type: "moved" });
				},
			},
		};
		last?.ondatachannel?.({ channel });
		channel.onmessage?.({ data: JSON.stringify({ v: 1, type: "path", path: "direct", releaseSignaling: true }) });
	};
	await open();
	await vi.waitFor(() => expect(lines[0]?.readyState).toBe(3), 5000);
	expect(lines).toHaveLength(1);
	channel?.onmessage?.({ data: JSON.stringify({ v: 1, type: "reject", code: "RATE_LIMITED" }) });
	expect(states.at(-1)?.state).toBe("offline");
	await vi.waitFor(() => expect(lines).toHaveLength(2), 2000);
	await vi.waitFor(() => expect(states.at(-1)?.state).toBe("online"), 3000);
}, 15_000);

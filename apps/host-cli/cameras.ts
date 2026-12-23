// The room's side of the cameras: starts their process when the first page needs it and speaks to it. A game gets this
// through the SDK, says who sits where, and passes the short messages between a page and that process.
import { type ChildProcess, spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import type { IceServer } from "node-datachannel";
import type { CameraNews, RoomCameras } from "../../packages/sdk/index.js";
import { negotiationServers, policy, stun, turnOnly } from "./rtc-config.js";

type Sends = { video: boolean; audio: boolean };
export type Ask =
	| { t: "open"; id: string; n: number; local: boolean; slot: number | null; sends: Sends; servers: (string | IceServer)[]; relayOnly: boolean }
	| { t: "answer"; id: string; n: number; sdp: string }
	| { t: "place"; id: string; slot: number | null; sends: Sends }
	| { t: "cover"; slot: number; video: boolean; audio: boolean }
	| { t: "focus"; slot: number | null }
	| { t: "close"; id: string }
	| { t: "stats" };
export type Answer =
	| { t: "ready" }
	| { t: "offer"; id: string; n: number; sdp: string }
	| { t: "open" | "failed"; id: string; n: number }
	| { t: "level"; id: string; n: number; level: number }
	| { t: "stats"; pages: { id: string; open: boolean; slot: number | null; level: number }[]; sent: number; got: number; target: number; cpu: { user: number; system: number } };

/** Pages that may have a connection for cameras at once: the table, the organizer and the scenes. */
const most = 14;
interface Watcher {
	n: number;
	slot: number | null;
	sends: Sends;
	tell: (news: CameraNews) => void;
}
export class Cameras implements RoomCameras {
	private child: ChildProcess | undefined;
	private readonly pages = new Map<string, Watcher>();
	private readonly covers = new Map<number, Sends>();
	private focused: number | null = null;
	private n = 0;
	/** When the process of the cameras fell, and when each page asked for its connection. */
	private crashes: number[] = [];
	private readonly started = new Map<string, number[]>();
	private closed = false;
	stats: Extract<Answer, { t: "stats" }> | undefined;
	/** Without direct connections there is no way for a picture: the relay carries only the game. */
	readonly available = policy !== "protected";

	open(id: string, tell: (news: CameraNews) => void, local: boolean) {
		if (this.closed) return;
		const old = this.pages.get(id);
		const now = Date.now();
		for (const [who, times] of this.started) if (now - (times.at(-1) ?? 0) > 60_000) this.started.delete(who);
		const started = [...(this.started.get(id) ?? []).filter((at) => now - at < 60_000), now];
		if (!this.available) return tell({ off: "unavailable" });
		// It falls again and again: a pause, and then another try.
		if (this.crashes.filter((at) => now - at < 600_000).length > 5) return tell({ off: "failed" });
		if (!old && this.pages.size >= most) return tell({ off: "full" });
		// A page that asks again and again only loads this computer.
		if (started.length > 8) return tell({ off: "failed" });
		this.started.set(id, started);
		const page: Watcher = { n: ++this.n, slot: old?.slot ?? null, sends: old?.sends ?? { video: false, audio: false }, tell };
		this.pages.set(id, page);
		const { iceServers, turn } = negotiationServers();
		this.ask({
			t: "open", id, n: page.n, local, slot: page.slot, sends: page.sends,
			servers: local ? [] : (iceServers as (string | IceServer)[]), relayOnly: !local && turnOnly,
		});
		page.tell = (news) => tell(news.offer && !local ? { ...news, ...(stun ? { stun } : {}), ...(turn ? { turn } : {}) } : news);
	}
	answer(id: string, n: unknown, sdp: unknown) {
		const page = this.pages.get(id);
		if (!page || n !== page.n || typeof sdp !== "string" || sdp.length > 15_000 || !sdp.startsWith("v=0")) return;
		this.ask({ t: "answer", id, n: page.n, sdp });
	}
	place(id: string, slot: number | null, sends: Sends) {
		const page = this.pages.get(id);
		if (!page || (page.slot === slot && page.sends.video === sends.video && page.sends.audio === sends.audio)) return;
		page.slot = slot;
		page.sends = { ...sends };
		this.ask({ t: "place", id, slot, sends: page.sends });
	}
	cover(slot: number, hidden: Sends) {
		const was = this.covers.get(slot);
		if ((was?.video ?? false) === hidden.video && (was?.audio ?? false) === hidden.audio) return;
		this.covers.set(slot, { ...hidden });
		if (this.child) this.ask({ t: "cover", slot, ...hidden });
	}
	focus(slot: number | null) {
		if (this.focused === slot) return;
		this.focused = slot;
		if (this.child) this.ask({ t: "focus", slot });
	}
	close(id: string) {
		if (this.pages.delete(id)) this.ask({ t: "close", id });
	}
	stop() {
		this.closed = true;
		this.pages.clear();
		this.child?.disconnect();
		this.child = undefined;
	}
	private ask(ask: Ask) {
		if (this.closed) return;
		const child = this.child ?? this.start();
		if (child.connected) child.send?.(ask, () => {});
	}
	private start() {
		const child = spawn(process.execPath, [fileURLToPath(new URL("./camera-process.js", import.meta.url))], { stdio: ["ignore", "ignore", "ignore", "ipc"], windowsHide: true });
		this.child = child;
		child.on("message", (answer: Answer) => {
			if (answer.t === "stats") this.stats = answer;
			if (!("id" in answer)) return;
			const page = this.pages.get(answer.id);
			if (!page || page.n !== answer.n) return;
			if (answer.t === "offer") page.tell({ offer: answer.sdp, n: answer.n });
			else if (answer.t === "level") page.tell({ level: answer.level });
			else if (answer.t === "failed") page.tell({ off: "failed" });
			else page.tell({ open: true });
		});
		const gone = () => {
			if (this.child !== child) return;
			this.child = undefined;
			if (this.closed) return;
			this.crashes = [...this.crashes.slice(-9), Date.now()];
			// The pages ask again by themselves; the next question starts a new process.
			for (const page of this.pages.values()) page.tell({ off: "failed" });
		};
		child.on("error", gone);
		child.on("exit", gone);
		for (const [slot, hidden] of this.covers) child.send?.({ t: "cover", slot, ...hidden } satisfies Ask);
		if (this.focused !== null) child.send?.({ t: "focus", slot: this.focused } satisfies Ask);
		return child;
	}
	/** For the check of the load: what the cameras take now. */
	measure() {
		if (this.child) this.ask({ t: "stats" });
	}
}

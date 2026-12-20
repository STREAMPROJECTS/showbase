// A connection to the server for a network that freezes every one of them after about 16 KB (ADR 0036). To a page it
// looks like one WebSocket; inside, a new connection takes over before the old one is frozen. The server knows the
// page by the secret id of the line and keeps what did not fit (backlog.ts).
// Both sides may write at once without knowing of each other, so each has a share of its own: 7 KB for the server,
// 5 KB for the page.
const perLine = { bytes: 7000, frames: 14 };
/** The page asks for the next line here; what the player does while it opens still goes through this one. */
const share = { bytes: 4000, frames: 8 };
const most = { bytes: 5000, frames: 11 };
/** The server takes twenty messages a second of one page, over all its lines. */
const pace = { burst: 6, second: 10 };
/** A bigger frame goes in parts (Pieces in backlog.ts): whole it would be more than a line carries. */
const big = 3000;
const cut = 1000;
/** The server answers at once, and so does the old line's last word; a frozen one never does, and then something may be lost. */
const patience = 5000;
/** How many answers of an old line, five a second, show that nothing freezes it: about 27 KB on the wire. */
const proof = 700;
const measure = new TextEncoder();
const size = (text: string) => measure.encode(text).length;
type Listener<T> = ((event: T) => void) | null;

/** What a page needs of its connection to the server: a WebSocket and a ThinLine both have it. */
export interface Line {
	readonly url: string;
	readonly readyState: number;
	/** Goes into the page's join frame. */
	readonly line?: { id: string; bytes: number };
	onopen: Listener<unknown>;
	onmessage: Listener<{ data: string }>;
	onclose: Listener<{ code: number; reason: string }>;
	/** An old short line has carried far more than such a provider lets through: an ordinary one will do. */
	onhealthy?: (() => void) | null;
	send(text: string): void;
	close(code?: number): void;
}

export class ThinLine implements Line {
	readonly url: string;
	readonly line = { id: crypto.randomUUID() as string, bytes: perLine.bytes };
	onopen: Listener<unknown> = null;
	onmessage: Listener<{ data: string }> = null;
	onclose: Listener<{ code: number; reason: string }> = null;
	onhealthy: (() => void) | null = null;
	private state = 0;
	/** The line in use, the one that is about to replace it, and the one whose last word has not come yet. */
	private now: WebSocket;
	private next: WebSocket | undefined;
	private old: WebSocket | undefined;
	private trial: WebSocket | undefined;
	private used = { frames: 0, said: 0, read: 0, written: 0 };
	/** The server has let this page in: only then it knows the line by its id. */
	private admitted = false;
	/** The server has said how much of the old line it has read: before that nothing is written into the new one. */
	private sure = true;
	/** Written into the line in use, and into the one before it: what has not arrived there goes again here. */
	private given: string[] = [];
	private unsure: string[] = [];
	private waiting: string[] = [];
	private tokens = pace.burst;
	private paid = Date.now();
	private pacer: ReturnType<typeof setTimeout> | undefined;
	private held: string[] = [];
	private pieces: string[] = [];
	private timer: ReturnType<typeof setTimeout> | undefined;
	constructor(url: string | URL) {
		this.url = String(url);
		this.now = this.dial(() => {
			this.state = 1;
			this.onopen?.({});
		});
	}
	get readyState() {
		return this.state;
	}
	send(text: string) {
		if (this.state !== 1) return;
		if (text === "showbase:keepalive") {
			// In the middle of a change the answer to this word would say nothing about the next line.
			if (this.next || this.old || this.worn()) return this.turn();
			this.now.send(text);
			return this.spend(0, size(text));
		}
		if (size(text) <= big) this.waiting.push(text);
		else
			for (let at = 0; at < text.length; at += cut)
				this.waiting.push(JSON.stringify({ v: 1, type: "piece", i: at / cut, text: text.slice(at, at + cut), last: at + cut >= text.length }));
		this.flush();
	}
	close(code = 1000) {
		this.end(code, "");
	}
	private dial(opened: () => void) {
		const socket = new WebSocket(this.url);
		socket.onopen = opened;
		socket.onmessage = (event) => this.heard(socket, String(event.data));
		socket.onclose = (event) => {
			if (socket === this.next) {
				this.next = undefined;
				this.timer = setTimeout(() => this.turn(), 700);
			} else if (socket === this.now || socket === this.old) this.end(event.code, event.reason);
		};
		return socket;
	}
	private worn() {
		const { frames, said, read, written } = this.used;
		return frames >= perLine.frames || read >= perLine.bytes || said >= share.frames || written >= share.bytes;
	}
	private spend(read: number, written: number) {
		this.used.frames++;
		if (written) this.used.said++;
		this.used.read += read;
		this.used.written += written;
		if (this.worn()) this.turn();
	}
	/** May the line in use take the next message? Before the page is let in there is no other line for it. */
	private room() {
		const { said, written } = this.used;
		return !this.admitted || (said < most.frames && written + size(this.waiting[0] as string) <= most.bytes);
	}
	private paced() {
		const now = Date.now();
		this.tokens = Math.min(pace.burst, this.tokens + ((now - this.paid) / 1000) * pace.second);
		this.paid = now;
		if (this.tokens >= 1) {
			this.tokens--;
			return true;
		}
		this.pacer ??= setTimeout(() => {
			this.pacer = undefined;
			this.flush();
		}, Math.ceil(((1 - this.tokens) / pace.second) * 1000));
		return false;
	}
	private flush() {
		while (this.state === 1 && this.waiting.length && this.sure && this.room() && this.paced()) {
			const text = this.waiting.shift() as string;
			this.now.send(text);
			this.given.push(text);
			this.spend(0, size(text));
		}
		if (this.worn() || (this.waiting.length && !this.room())) this.turn();
	}
	private turn() {
		if (this.state !== 1 || this.next || this.old || !this.sure || !this.admitted) return;
		const line = this.dial(() => {
			this.old = this.now;
			this.now = line;
			this.next = undefined;
			const hello = JSON.stringify({ v: 1, type: "line", ...this.line });
			this.used = { frames: 1, said: 1, read: 0, written: size(hello) };
			this.sure = false;
			this.unsure = this.given;
			this.given = [];
			line.send(hello);
			clearTimeout(this.timer);
			this.timer = setTimeout(() => this.end(4010, "SILENT"), patience);
		});
		this.next = line;
		clearTimeout(this.timer);
		this.timer = setTimeout(() => {
			if (this.next === line) line.close();
		}, patience);
	}
	private heard(socket: WebSocket, text: string) {
		if (this.state === 3) return;
		const { type, got } = text === "showbase:alive" ? {} : (JSON.parse(text) as { type?: unknown; got?: unknown });
		this.admitted ||= type === "line";
		if (socket === this.now) this.spend(size(text), 0);
		if (!type) return this.onmessage?.({ data: text });
		if (type === "more") {
			if (socket !== this.now) return;
			this.used.frames = Math.max(this.used.frames, perLine.frames);
			return this.turn();
		}
		if (type === "line") {
			if (socket !== this.now || this.sure) return;
			this.sure = true;
			if (!this.old) clearTimeout(this.timer);
			this.waiting.unshift(...this.unsure.slice(Number(got)));
			this.unsure = [];
			return this.flush();
		}
		if (type === "end") {
			if (socket !== this.old) return;
			if (this.sure) clearTimeout(this.timer);
			this.old = undefined;
			if (this.trial || !this.onhealthy) socket.close(1000);
			else this.test(socket);
			for (const one of this.held.splice(0)) this.give(one);
			return this.flush();
		}
		if (this.old && socket === this.now) this.held.push(text);
		else this.give(text);
	}
	/** A short outage looks like a provider that freezes lines. The server answers this word at no cost. */
	private test(socket: WebSocket) {
		this.trial = socket;
		let asked = 0;
		let answers = 0;
		socket.onmessage = () => { answers++; };
		const timer = setInterval(() => {
			if (this.state !== 3 && socket.readyState === 1 && answers < proof && asked - answers < 25) {
				socket.send("showbase:keepalive");
				asked++;
				return;
			}
			clearInterval(timer);
			socket.close(1000);
			if (answers >= proof && this.state !== 3) this.onhealthy?.();
		}, 200);
	}
	private give(text: string) {
		const frame = JSON.parse(text) as { type?: unknown; items?: unknown[]; text?: unknown; last?: unknown };
		if (frame.type === "batch" && Array.isArray(frame.items)) {
			for (const item of frame.items) this.give(JSON.stringify(item));
			return;
		}
		if (frame.type !== "piece") return this.onmessage?.({ data: text });
		this.pieces.push(String(frame.text));
		if (!frame.last) return;
		this.onmessage?.({ data: this.pieces.splice(0).join("") });
	}
	private end(code: number, reason: string) {
		if (this.state === 3) return;
		this.state = 3;
		clearTimeout(this.timer);
		clearTimeout(this.pacer);
		for (const socket of [this.now, this.next, this.old, this.trial]) socket?.close();
		setTimeout(() => this.onclose?.({ code, reason }));
	}
}

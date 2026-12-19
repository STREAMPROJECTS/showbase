// A connection to the server for a network that freezes every one of them after about 16 KB (ADR 0036). To a page it
// looks like one WebSocket; inside, a new connection takes over before the old one is frozen. The server knows the
// page by the secret id of the line and keeps what did not fit (backlog.ts).
const perLine = { bytes: 8000, frames: 14 };
/** The old line says its last word at once; a frozen one never does, and then something may be lost. */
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
	private used = { frames: 0, read: 0, written: 0 };
	private said = 0;
	private waiting: string[] = [];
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
		if (!this.next && !this.worn()) return this.write(text);
		// The answer to this word would say nothing about the next line.
		if (text !== "showbase:keepalive") this.waiting.push(text);
		this.turn();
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
		return this.used.frames >= perLine.frames || this.used.read >= perLine.bytes || this.used.written >= perLine.bytes;
	}
	private spend(read: number, written: number) {
		this.used.frames++;
		this.used.read += read;
		this.used.written += written;
		if (this.worn()) this.turn();
	}
	private write(text: string) {
		this.now.send(text);
		if (text !== "showbase:keepalive") this.said++;
		this.spend(0, size(text));
	}
	private turn() {
		// The server takes a page over only once it has let it in: after the join and the answer to its question.
		if (this.state !== 1 || this.next || this.old || this.said < 2) return;
		const line = this.dial(() => {
			this.old = this.now;
			this.now = line;
			this.next = undefined;
			this.used = { frames: 0, read: 0, written: 0 };
			line.send(JSON.stringify({ v: 1, type: "line", ...this.line }));
			clearTimeout(this.timer);
			this.timer = setTimeout(() => this.end(4010, "SILENT"), patience);
			for (const text of this.waiting.splice(0)) this.write(text);
		});
		this.next = line;
		clearTimeout(this.timer);
		this.timer = setTimeout(() => {
			if (this.next === line) line.close();
		}, patience);
	}
	private heard(socket: WebSocket, text: string) {
		if (this.state === 3) return;
		if (socket === this.now) this.spend(size(text), 0);
		if (text === "showbase:alive") return this.onmessage?.({ data: text });
		const { type } = JSON.parse(text) as { type?: unknown };
		if (type === "more") {
			if (socket !== this.now) return;
			this.used.frames = perLine.frames;
			return this.turn();
		}
		if (type === "end") {
			if (socket !== this.old) return;
			clearTimeout(this.timer);
			this.old = undefined;
			if (this.trial || !this.onhealthy) socket.close(1000);
			else this.test(socket);
			for (const one of this.held.splice(0)) this.give(one);
			if (this.worn()) this.turn();
			return;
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
		for (const socket of [this.now, this.next, this.old, this.trial]) socket?.close();
		setTimeout(() => this.onclose?.({ code, reason }));
	}
}

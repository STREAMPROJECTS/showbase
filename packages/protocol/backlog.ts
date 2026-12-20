// Some providers freeze a connection to a foreign server after about 16 KB or two dozen packets (ADR 0036). Whoever
// sits behind one, the organizer or a player, asks for short lines: the server puts only a little into each, keeps
// the rest here and asks for the next line.
export interface ShortLine {
	/** How much this line may carry; without it the line is an ordinary one. */
	bytes?: number | undefined;
	sent: number;
	frames: number;
	/** The number of the message that asks for the next line: something waits. */
	asked?: number | undefined;
	/** Messages written to this line, every one of them. */
	out?: number | undefined;
}
interface Waiting {
	peer: string;
	type: string;
	text: string;
	size: number;
}
const perLine = 8;
// A Host takes messages of up to 16 KB. One more byte would close its line for everybody, whoever has sent it.
const largest = 12000;
const single = 16300;
const more = '{"v":1,"type":"more"}';
const measure = new TextEncoder();
/** A frame above this does not go through a short line whole: it would carry the line over its limit by itself. */
export const bigFrame = 3000;
const cut = 1000;
/** How much of one guest may wait. Whoever says more loses the connection alone; the room goes on. */
const perGuest = 65536;

/** A part of a big frame. Parts of different guests may be mixed, parts of one guest come in order. */
export interface Piece {
	i: number;
	text: string;
	last: boolean;
}
export function pieces(text: string, peer?: string): string[] {
	const out: string[] = [];
	for (let at = 0; at < text.length; at += cut)
		out.push(JSON.stringify({ v: 1, type: "piece", ...(peer ? { peer } : {}), i: at / cut, text: text.slice(at, at + cut), last: at + cut >= text.length }));
	return out;
}
/** Puts frames together again, one at a time for every guest. */
export class Pieces {
	private readonly begun = new Map<string, string[]>();
	private readonly most: number;
	/** `most`: how many parts one frame may have. A guest says 16 KB at once at most. */
	constructor(most = 20) {
		this.most = most;
	}
	get waiting() {
		return this.begun.size > 0;
	}
	/** The whole frame with its last part, "" before that. Nothing: the beginning is lost, with the memory of a server that has slept. */
	add(peer: string, piece: Piece): string | undefined {
		const parts = piece.i ? this.begun.get(peer) : [];
		if (parts?.length !== piece.i || piece.i >= this.most) {
			this.begun.delete(peer);
			return undefined;
		}
		parts.push(piece.text);
		if (!piece.last) {
			this.begun.set(peer, parts);
			return "";
		}
		this.begun.delete(peer);
		return parts.join("");
	}
	forget(peer: string) {
		this.begun.delete(peer);
	}
	clear() {
		this.begun.clear();
	}
}
/** Is this frame of a guest more than a Host takes? */
export const tooBig = (frame: unknown) => measure.encode(JSON.stringify(frame)).length > single;

export class Backlog {
	/** What waits, guest by guest. They take turns, so a guest who floods the room delays nobody but themselves. */
	private queues = new Map<string, Waiting[]>();
	private bytes = 0;
	/** What the short line in use was given, message by message: the next one repeats what has not arrived. */
	private kept: Waiting[][] = [];
	/** The call for the next line that this object has written itself. */
	private called = 0;
	private readonly most: number;
	private readonly page: boolean;
	/** `page`: the line of one page, which reads everything up to the last word of its old line (thin-line.ts). */
	constructor(most = 8388608, page = false) {
		this.most = most;
		this.page = page;
	}
	get full() {
		return this.bytes >= this.most;
	}
	get waiting() {
		return this.queues.size > 0;
	}
	/** Too much of this guest waits already. */
	crowded(peer: string) {
		return (this.queues.get(peer) ?? []).reduce((sum, item) => sum + item.size, 0) >= perGuest;
	}
	/** The line was promised more than this object knows of: it was made anew after a sleep of the server. */
	forgot(line: ShortLine) {
		return Boolean(line.asked) && line.asked !== this.called;
	}
	/** What has to be written into the line right now: the frame itself, a call for the next line, or nothing. */
	pass(line: ShortLine, frame: { type?: unknown; peer?: unknown }): string[] {
		const peer = !this.page && typeof frame.peer === "string" ? frame.peer : "";
		const type = String(frame.type);
		if (type === "detach") {
			// The Host has not heard of this guest yet and never will.
			const gone = this.queues.get(peer) ?? [];
			this.queues.delete(peer);
			this.bytes -= gone.reduce((sum, item) => sum + item.size, 0);
			if (gone.some((item) => item.type === "attach")) return [];
		}
		const text = JSON.stringify(frame);
		const size = measure.encode(text).length;
		if (!line.bytes && !this.waiting) return [text];
		if (size > bigFrame) return pieces(text, this.page ? undefined : peer).flatMap((piece, i) => this.put(line, peer, i ? "piece" : type, piece));
		return this.put(line, peer, type, text);
	}
	private put(line: ShortLine, peer: string, type: string, text: string): string[] {
		const size = measure.encode(text).length;
		const fits = !line.bytes || !line.frames || (line.frames < perLine && line.sent + size <= line.bytes);
		if (!this.waiting && fits) {
			line.sent += size;
			line.frames++;
			this.keep(line, [{ peer, type, text, size }]);
			return [text];
		}
		this.add({ peer, type, text, size });
		if (line.asked) return [];
		return [this.ask(line)];
	}
	private add(item: Waiting) {
		const queue = this.queues.get(item.peer);
		if (queue) queue.push(item);
		else this.queues.set(item.peer, [item]);
		this.bytes += item.size;
	}
	/** The next message of the guest whose turn it is, if it fits; the guest then goes to the end of the line. */
	private next(room: number): Waiting | undefined {
		for (const [peer, queue] of this.queues) {
			const item = queue[0] as Waiting;
			if (item.size > room) return undefined;
			queue.shift();
			this.queues.delete(peer);
			if (queue.length) this.queues.set(peer, queue);
			this.bytes -= item.size;
			return item;
		}
		return undefined;
	}
	private ask(line: ShortLine) {
		this.keep(line, []);
		line.asked = this.called = line.out ?? 1;
		return more;
	}
	private keep(line: ShortLine, items: Waiting[]) {
		if (!line.bytes || this.page) return;
		line.out = (line.out ?? 0) + 1;
		this.kept.push(items);
	}
	/**
	 * The Host has read `got` messages of its old line and reads no more there: the others go again.
	 * A server that has slept remembers only what came after. False: something from before has not arrived.
	 */
	again(line: ShortLine, got: number): boolean {
		const slept = Math.max(0, (line.out ?? 0) - this.kept.length);
		const lost = this.kept.slice(Math.max(0, got - slept)).flat();
		this.kept = [];
		if (got < slept || (line.asked && line.asked <= slept)) return false;
		const later = [...this.queues.values()].flat();
		this.queues.clear();
		this.bytes = 0;
		for (const item of [...lost, ...later]) this.add(item);
		return true;
	}
	/** The next line is here: the messages to begin it with. */
	flush(line: ShortLine): string[] {
		this.called = 0;
		const messages: string[] = [];
		const room = Math.min(line.bytes ?? largest, largest);
		while (this.waiting && (!line.bytes || !messages.length)) {
			const items: Waiting[] = [];
			let size = 0;
			while (items.length < 64) {
				const item = this.next(size ? room - size : Number.POSITIVE_INFINITY);
				if (!item) break;
				size += item.size;
				items.push(item);
			}
			line.sent += size;
			line.frames++;
			this.keep(line, items);
			messages.push(`{"v":1,"type":"batch","items":[${items.map((item) => item.text).join(",")}]}`);
		}
		if (this.waiting) messages.push(this.ask(line));
		return messages;
	}
	clear() {
		this.queues.clear();
		this.kept = [];
		this.bytes = 0;
	}
}

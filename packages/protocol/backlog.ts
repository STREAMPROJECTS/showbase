// Some providers freeze a connection to a foreign server after about 16 KB or two dozen packets (ADR 0036). Whoever
// sits behind one, the organizer or a player, asks for short lines: the server puts only a little into each, keeps
// the rest here and asks for the next line.
import { reject } from "./index.js";

export interface ShortLine {
	/** How much this line may carry; without it the line is an ordinary one. */
	bytes?: number | undefined;
	sent: number;
	frames: number;
	asked?: boolean | undefined;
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
const piece = 1500;
const more = '{"v":1,"type":"more"}';
const measure = new TextEncoder();

export class Backlog {
	private items: Waiting[] = [];
	private bytes = 0;
	/** What the short line in use was given, message by message: the next one repeats what has not arrived. */
	private kept: Waiting[][] = [];
	private readonly most: number;
	private readonly pieces: boolean;
	/** `pieces`: a page puts a big frame together again (thin-line.ts), so it may travel over several lines. */
	constructor(most = 8388608, pieces = false) {
		this.most = most;
		this.pieces = pieces;
	}
	get full() {
		return this.bytes >= this.most;
	}
	/** What has to be written into the line right now: the frame itself, a call for the next line, or nothing. */
	pass(line: ShortLine, frame: { type?: unknown; peer?: unknown }): string[] {
		const peer = typeof frame.peer === "string" ? frame.peer : "";
		const type = String(frame.type);
		if (type === "detach") {
			// The Host has not heard of this guest yet and never will.
			const unknown = this.items.some((item) => item.peer === peer && item.type === "attach");
			this.items = this.items.filter((item) => item.peer !== peer);
			this.bytes = this.items.reduce((sum, item) => sum + item.size, 0);
			if (unknown) return [];
		}
		const text = JSON.stringify(frame);
		const size = measure.encode(text).length;
		if (!this.pieces && size > single) reject("INVALID_PAYLOAD");
		if (!line.bytes && !this.items.length) return [text];
		if (this.pieces && size > 3000) {
			const out: string[] = [];
			for (let at = 0; at < text.length; at += piece)
				out.push(...this.put(line, peer, type, JSON.stringify({ v: 1, type: "piece", text: text.slice(at, at + piece), last: at + piece >= text.length })));
			return out;
		}
		return this.put(line, peer, type, text);
	}
	private put(line: ShortLine, peer: string, type: string, text: string): string[] {
		const size = measure.encode(text).length;
		const fits = !line.bytes || !line.frames || (line.frames < perLine && line.sent + size <= line.bytes);
		if (!this.items.length && fits) {
			line.sent += size;
			line.frames++;
			this.keep(line, [{ peer, type, text, size }]);
			return [text];
		}
		this.items.push({ peer, type, text, size });
		this.bytes += size;
		if (line.asked) return [];
		line.asked = true;
		this.keep(line, []);
		return [more];
	}
	private keep(line: ShortLine, items: Waiting[]) {
		if (!line.bytes || this.pieces) return;
		line.out = (line.out ?? 0) + 1;
		this.kept.push(items);
	}
	/**
	 * The Host has read `got` messages of its old line and reads no more there: the others go again.
	 * False: they are gone, because the memory of a sleeping server does not last.
	 */
	again(line: ShortLine, got: number): boolean {
		const out = line.out ?? 0;
		const whole = this.kept.length === out;
		const lost = whole ? this.kept.slice(got).flat() : [];
		this.kept = [];
		if (!whole) return got >= out && !line.asked;
		this.items.unshift(...lost);
		this.bytes += lost.reduce((sum, item) => sum + item.size, 0);
		return true;
	}
	/** The next line is here: the messages to begin it with. */
	flush(line: ShortLine): string[] {
		const messages: string[] = [];
		const room = Math.min(line.bytes ?? largest, largest);
		while (this.items.length && (!line.bytes || !messages.length)) {
			const items: Waiting[] = [];
			let size = 0;
			while (this.items.length && items.length < 64 && (!size || size + (this.items[0] as Waiting).size <= room)) {
				const item = this.items.shift() as Waiting;
				size += item.size;
				this.bytes -= item.size;
				items.push(item);
			}
			line.sent += size;
			line.frames++;
			this.keep(line, items);
			messages.push(`{"v":1,"type":"batch","items":[${items.map((item) => item.text).join(",")}]}`);
		}
		if (this.items.length) {
			line.asked = true;
			this.keep(line, []);
			messages.push(more);
		}
		return messages;
	}
	clear() {
		this.items = [];
		this.kept = [];
		this.bytes = 0;
	}
}

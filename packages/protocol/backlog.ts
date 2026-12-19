// Some providers freeze a connection to a foreign server after about 16 KB or two dozen packets (ADR 0036). Whoever
// sits behind one, the organizer or a player, asks for short lines: the server puts only a little into each, keeps
// the rest here and asks for the next line.
export interface ShortLine {
	/** How much this line may carry; without it the line is an ordinary one. */
	bytes?: number | undefined;
	sent: number;
	frames: number;
	asked?: boolean | undefined;
}
interface Waiting {
	peer: string;
	type: string;
	text: string;
	size: number;
}
const perLine = 8;
// A Host takes messages of up to 16 KB.
const largest = 12000;
const piece = 1500;
const more = '{"v":1,"type":"more"}';
const measure = new TextEncoder();

export class Backlog {
	private items: Waiting[] = [];
	private bytes = 0;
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
			return [text];
		}
		this.items.push({ peer, type, text, size });
		this.bytes += size;
		if (line.asked) return [];
		line.asked = true;
		return [more];
	}
	/** The next line is here: the messages to begin it with. */
	flush(line: ShortLine): string[] {
		const messages: string[] = [];
		const room = Math.min(line.bytes ?? largest, largest);
		while (this.items.length && (!line.bytes || !messages.length)) {
			const items: string[] = [];
			let size = 0;
			while (this.items.length && items.length < 64 && (!size || size + (this.items[0] as Waiting).size <= room)) {
				const item = this.items.shift() as Waiting;
				size += item.size;
				this.bytes -= item.size;
				items.push(item.text);
			}
			line.sent += size;
			line.frames++;
			messages.push(`{"v":1,"type":"batch","items":[${items.join(",")}]}`);
		}
		if (this.items.length) {
			line.asked = true;
			messages.push(more);
		}
		return messages;
	}
	clear() {
		this.items = [];
		this.bytes = 0;
	}
}

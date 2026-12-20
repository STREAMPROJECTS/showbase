// The Host has one line to the server, and everybody who plays through the server shares it. Frames wait here in a
// queue of their own for every guest and leave in turns, so a picture on its way to one phone does not hold up the
// next question for the others. Many frames travel as one message: the server counts messages, not bytes.
import { bigFrame, pieces } from "../../packages/protocol/backlog.js";

interface Queue {
	items: string[];
	bytes: number;
}
const inFlight = 262144;
const perGuest = 1048576;
const header = Buffer.byteLength('{"v":1,"type":"batch","items":[]}');

export interface Line {
	write(frame: string): void;
	/** Bytes given to the socket and not sent yet. */
	buffered(): number;
	/** How many bytes a short line still takes; an ordinary one has no such limit. */
	room?(): number;
	/** The next message does not fit any more: the short line is changed first. */
	change?(): void;
	/** The guest's own connection is too slow to ever catch up: they come back for a fresh state. */
	overflow(peer: string): void;
}
export class Uplink {
	/** The largest message the server takes with several frames inside; 0 sends every frame alone. */
	batch = 0;
	private queues = new Map<string, Queue>();
	private timer: NodeJS.Timeout | undefined;
	private soon: NodeJS.Immediate | undefined;
	private readonly line: Line;
	constructor(line: Line) {
		this.line = line;
	}
	push(peer: string, frame: unknown) {
		const text = JSON.stringify(frame);
		const bytes = Buffer.byteLength(text);
		const queue = this.queues.get(peer) ?? { items: [], bytes: 0 };
		if (queue.bytes + bytes > perGuest) {
			this.queues.delete(peer);
			this.line.overflow(peer);
			return;
		}
		queue.items.push(text);
		queue.bytes += bytes;
		this.queues.set(peer, queue);
		// Everything one move of the game sends to everybody is ready by the end of this turn of the event loop.
		if (!this.timer) this.soon ??= setImmediate(() => this.pump());
	}
	forget(peer: string) {
		this.queues.delete(peer);
	}
	stop() {
		clearTimeout(this.timer);
		clearImmediate(this.soon);
		this.timer = this.soon = undefined;
		this.queues.clear();
	}
	private pump() {
		this.timer = undefined;
		this.soon = undefined;
		while (this.queues.size && this.line.buffered() < inFlight) {
			const items: string[] = [];
			let size = header;
			const room = this.line.room?.() ?? Number.POSITIVE_INFINITY;
			const most = Math.min(this.batch, room);
			const short = room !== Number.POSITIVE_INFINITY;
			// One frame of every guest in turn; a guest who was served goes to the end of the line. A short line takes
			// few messages, so there each of them is filled: the guest put to the end is met again.
			for (const [peer, queue] of short ? this.queues : [...this.queues]) {
				// A picture or a whole table is more than a short line carries: it goes in parts.
				if (short && Buffer.byteLength(queue.items[0] as string) > bigFrame) {
					const parts = pieces(queue.items.shift() as string, peer);
					queue.items.unshift(...parts);
					queue.bytes = queue.items.reduce((sum, item) => sum + Buffer.byteLength(item), 0);
				}
				const next = queue.items[0] as string;
				const bytes = Buffer.byteLength(next);
				if (!items.length && size + bytes > room) break;
				if (items.length && size + bytes + 1 > most) break;
				queue.items.shift();
				queue.bytes -= bytes;
				size += bytes + 1;
				items.push(next);
				this.queues.delete(peer);
				if (queue.items.length) this.queues.set(peer, queue);
			}
			if (!items.length) {
				this.line.change?.();
				break;
			}
			this.line.write(items.length === 1 ? (items[0] as string) : `{"v":1,"type":"batch","items":[${items.join(",")}]}`);
		}
		if (this.queues.size) this.timer = setTimeout(() => this.pump(), 15);
	}
}

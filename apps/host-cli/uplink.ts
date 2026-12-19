// The Host has one line to the server, and everybody who plays through the server shares it. Frames wait here in a
// queue of their own for every guest and leave in turns, so a picture on its way to one phone does not hold up the
// next question for the others. Many frames travel as one message: the server counts messages, not bytes.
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
	/** How big a message that begins with so many bytes may be. 0: a short line has no room and is changed first. */
	room?(bytes: number): number;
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
			const [first] = this.queues.values();
			const room = this.line.room?.(Buffer.byteLength(first?.items[0] as string)) ?? Number.POSITIVE_INFINITY;
			if (!room) break;
			const most = Math.min(this.batch, room);
			// One frame of every guest in turn; a guest who was served goes to the end of the line.
			for (const [peer, queue] of [...this.queues]) {
				const next = queue.items[0] as string;
				const bytes = Buffer.byteLength(next);
				if (items.length && size + bytes + 1 > most) break;
				queue.items.shift();
				queue.bytes -= bytes;
				size += bytes + 1;
				items.push(next);
				this.queues.delete(peer);
				if (queue.items.length) this.queues.set(peer, queue);
			}
			this.line.write(items.length === 1 ? (items[0] as string) : `{"v":1,"type":"batch","items":[${items.join(",")}]}`);
		}
		if (this.queues.size) this.timer = setTimeout(() => this.pump(), 15);
	}
}

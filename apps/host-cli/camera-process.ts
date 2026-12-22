// Cameras of the people at one table, passed on by the organizer's computer. Every page has one connection to this
// computer and none to the other pages, so nobody at the table learns the address of anybody else. Pictures and voices
// go on as they came: nothing is decoded, mixed or written down.
//
// It is a process of its own. Whatever happens to a camera, the game goes on in the room process.
import { Audio, initLogger, PeerConnection, type Track, Video } from "node-datachannel";
import type { Answer, Ask } from "./cameras.js";

/** Eight chairs and the organizer. */
const cameraSlots = 9;
const videoType = 96, audioType = 111;
/** Kilobits a second for one camera. */
const quality = { least: 90, first: 320, most: 480 };
/** What all cameras together may take of the organizer's line. */
const uplink = Number(process.env.SHOWBASE_CAMERA_UPLINK_KBPS) || 20_000;
/** A test may lose packets on purpose, one in so many. */
const lose = Number(process.env.SHOWBASE_CAMERA_LOSS) || 0;
const say = (answer: Answer) => {
	if (process.connected) process.send?.(answer);
};

/** One kind of one place at the table: whoever sits there, the watchers see one endless stream. */
class Out {
	from: Page | undefined;
	source = 0;
	seq = 0;
	time = 0;
	private seqShift = 0;
	private timeShift = 0;
	/** The last packets, for those who have lost one. */
	private readonly kept: (Buffer | undefined)[] = [];
	readonly asked = new Map<number, number>();
	constructor(readonly ssrc: number, private readonly keep: number, private readonly step: number) {}
	/** Gives the packet its place in the endless stream. */
	take(page: Page, packet: Buffer) {
		const seq = packet.readUInt16BE(2), time = packet.readUInt32BE(4), source = packet.readUInt32BE(8);
		const fresh = this.from !== page || this.source !== source;
		if (fresh) {
			this.from = page;
			this.source = source;
			this.seqShift = (this.seq + 1 - seq) & 0xffff;
			this.timeShift = (this.time + this.step - time) >>> 0;
			this.kept.length = 0;
			this.asked.clear();
		}
		const next = (seq + this.seqShift) & 0xffff;
		packet.writeUInt16BE(next, 2);
		const at = (time + this.timeShift) >>> 0;
		packet.writeUInt32BE(at, 4);
		packet.writeUInt32BE(this.ssrc, 8);
		if (fresh || ((next - this.seq) & 0xffff) < 0x8000) {
			this.seq = next;
			this.time = at;
		}
		if (this.keep) this.kept[next % this.keep] = packet;
		return fresh;
	}
	again(seq: number) {
		const packet = this.keep ? this.kept[seq % this.keep] : undefined;
		return packet && packet.readUInt16BE(2) === seq ? packet : undefined;
	}
	/** The number the camera itself gave this packet. */
	original(seq: number) {
		return (seq - this.seqShift) & 0xffff;
	}
	clear() {
		this.from = undefined;
	}
}
const pictures = Array.from({ length: cameraSlots }, (_, n) => new Out(0x5b000001 + n, 1024, 4500));
const voices = Array.from({ length: cameraSlots }, (_, n) => new Out(0x5b000101 + n, 0, 960));
const covered = Array.from({ length: cameraSlots }, () => ({ video: false, audio: false }));
const keyAsked: number[] = [];
const keyWaits: (NodeJS.Timeout | undefined)[] = [];
let focus: number | null = null;
let target = quality.first;

interface Page {
	id: string;
	n: number;
	pc: PeerConnection;
	slot: number | null;
	sends: { video: boolean; audio: boolean };
	open: boolean;
	in: { video: Track; audio: Track };
	out: { video: Track[]; audio: Track[] };
	/** What came from this camera, for the report to its page. */
	got: { ssrc: number; high: number; cycles: number; first: number; count: number; expected: number; before: number; sr: number; srAt: number };
	/** 2: all pictures; 1: only the one who is to act and the organizer; 0: voices only. */
	level: number;
	lost: number;
	bad: number;
	good: number;
	patience: number;
	timer: NodeJS.Timeout;
}
const pages = new Map<string, Page>();

/** All that has left this computer for the pages, and all that has come. */
let sentBytes = 0, gotBytes = 0;
const rtcp = (kind: number) => kind >= 192 && kind <= 223;
function send(track: Track | undefined, packet: Buffer) {
	try {
		if (track?.isOpen()) {
			track.sendMessageBinary(packet);
			sentBytes += packet.length;
		}
	} catch {
		// The page is going away at this moment.
	}
}
const sees = (page: Page, slot: number) => page.level === 2 || (page.level === 1 && (slot === focus || slot === cameraSlots - 1));

function forward(page: Page, kind: "video" | "audio", packet: Buffer) {
	const { slot } = page;
	if (slot === null || packet.length < 12) return;
	gotBytes += packet.length;
	if (kind === "video") count(page, packet);
	if (!page.sends[kind] || covered[slot]?.[kind]) return;
	const out = (kind === "video" ? pictures : voices)[slot] as Out;
	if (out.take(page, packet) && kind === "video") key(slot);
	for (const other of pages.values()) {
		if (other === page || !other.open || (kind === "video" && !sees(other, slot))) continue;
		if (lose && Math.random() * lose < 1) continue;
		send(other.out[kind][slot], packet);
	}
}
function count(page: Page, packet: Buffer) {
	const { got } = page;
	const seq = packet.readUInt16BE(2), ssrc = packet.readUInt32BE(8);
	if (got.ssrc !== ssrc) page.got = { ssrc, high: seq, cycles: 0, first: seq, count: 1, expected: 0, before: 0, sr: 0, srAt: 0 };
	else {
		got.count++;
		if (((seq - got.high) & 0xffff) < 0x8000) {
			if (seq < got.high) got.cycles += 65536;
			got.high = seq;
		}
	}
}
/** Asks the camera for a whole picture, at most twice a second. */
function key(slot: number) {
	if (keyWaits[slot]) return;
	const wait = (keyAsked[slot] ?? 0) + 500 - Date.now();
	const ask = () => {
		keyWaits[slot] = undefined;
		keyAsked[slot] = Date.now();
		const page = pictures[slot]?.from;
		if (!page?.open) return;
		const packet = Buffer.alloc(12);
		packet.writeUInt32BE(0x81ce0002, 0);
		packet.writeUInt32BE(1, 4);
		packet.writeUInt32BE(page.got.ssrc, 8);
		send(page.in.video, packet);
	};
	if (wait <= 0) ask();
	else keyWaits[slot] = setTimeout(ask, wait);
}

/** What a watcher answers: lost packets, a wish for a whole picture, how well the line does. */
function feedback(page: Page, slot: number, packet: Buffer) {
	const out = pictures[slot] as Out;
	for (let at = 0; at + 4 <= packet.length; ) {
		const form = (packet[at] as number) & 31, kind = packet[at + 1] as number;
		const end = Math.min(packet.length, at + 4 + packet.readUInt16BE(at + 2) * 4);
		if (kind === 205 && form === 1) {
			const missing: number[] = [];
			for (let i = at + 12; i + 4 <= end; i += 4) {
				const first = packet.readUInt16BE(i), mask = packet.readUInt16BE(i + 2);
				missing.push(first);
				for (let bit = 0; bit < 16; bit++) if (mask & (1 << bit)) missing.push((first + bit + 1) & 0xffff);
			}
			const upstream: number[] = [];
			for (const seq of missing.slice(0, 200)) {
				const kept = out.again(seq);
				if (kept) send(page.out.video[slot], kept);
				else if (Date.now() - (out.asked.get(seq) ?? 0) > 60) {
					if (out.asked.size > 500) out.asked.clear();
					out.asked.set(seq, Date.now());
					upstream.push(out.original(seq));
				}
			}
			const from = out.from;
			if (from?.open && upstream.length) {
				const ask = Buffer.alloc(12 + upstream.length * 4);
				ask.writeUInt32BE(0x81cd0000 + 2 + upstream.length, 0);
				ask.writeUInt32BE(1, 4);
				ask.writeUInt32BE(from.got.ssrc, 8);
				for (const [i, seq] of upstream.entries()) ask.writeUInt16BE(seq, 12 + i * 4);
				send(from.in.video, ask);
			}
		} else if (kind === 206 && (form === 1 || form === 4)) key(slot);
		else if (kind === 200 || kind === 201)
			for (let i = at + (kind === 200 ? 28 : 8), n = 0; n < form && i + 24 <= end; n++, i += 24)
				if (packet.readUInt32BE(i) !== 0) page.lost = Math.max(page.lost, (packet[i + 4] as number) / 256);
		at = end;
	}
}
/** The sender's clock: sent back, it tells the page how far away this computer is. */
function clock(page: Page, packet: Buffer) {
	if (packet.length >= 20 && packet[1] === 200) {
		page.got.sr = packet.readUInt32BE(10);
		page.got.srAt = Date.now();
	}
}

function open(ask: Extract<Ask, { t: "open" }>) {
	close(ask.id);
	const pc = new PeerConnection(`camera/${ask.id}`.slice(0, 60), {
		iceServers: ask.servers,
		iceTransportPolicy: ask.relayOnly ? "relay" : "all",
		disableAutoNegotiation: true,
	});
	const video = (mid: string, incoming: boolean, ssrc?: number, slot?: number) => {
		const v = new Video(mid, incoming ? "RecvOnly" : "SendOnly");
		v.addVP8Codec(videoType);
		if (ssrc !== undefined) v.addSSRC(ssrc, `slot${slot}`, `slot${slot}`, mid);
		return pc.addTrack(v);
	};
	const audio = (mid: string, incoming: boolean, ssrc?: number, slot?: number) => {
		const a = new Audio(mid, incoming ? "RecvOnly" : "SendOnly");
		a.addOpusCodec(audioType, "minptime=20;useinbandfec=1;usedtx=1;stereo=0;maxaveragebitrate=28000");
		if (ssrc !== undefined) a.addSSRC(ssrc, `slot${slot}`, `slot${slot}`, mid);
		return pc.addTrack(a);
	};
	const page: Page = {
		id: ask.id, n: ask.n, pc, slot: ask.slot, sends: ask.sends, open: false,
		in: { video: video("video", true), audio: audio("audio", true) },
		out: {
			video: pictures.map((out, n) => video(`v${n}`, false, out.ssrc, n)),
			audio: voices.map((out, n) => audio(`a${n}`, false, out.ssrc, n)),
		},
		got: { ssrc: 0, high: 0, cycles: 0, first: 0, count: 0, expected: 0, before: 0, sr: 0, srAt: 0 },
		level: 2, lost: 0, bad: 0, good: 0, patience: 15,
		timer: setTimeout(() => fail(page), 15_000),
	};
	pages.set(ask.id, page);
	page.in.video.onMessage((packet: Buffer) => (rtcp(packet[1] as number) ? clock(page, packet) : forward(page, "video", packet)));
	page.in.audio.onMessage((packet: Buffer) => {
		if (!rtcp(packet[1] as number)) forward(page, "audio", packet);
	});
	for (const [slot, track] of page.out.video.entries()) track.onMessage((packet: Buffer) => feedback(page, slot, packet));
	let offered = false;
	const offer = () => {
		if (offered || pages.get(page.id) !== page) return;
		offered = true;
		const sdp = pc.localDescription()?.sdp;
		if (sdp) say({ t: "offer", id: page.id, n: page.n, sdp });
		else fail(page);
	};
	pc.onGatheringStateChange((state) => {
		if (state === "complete") offer();
	});
	setTimeout(offer, 3000).unref();
	pc.onStateChange((state) => {
		if (pages.get(page.id) !== page) return;
		if (state === "connected") {
			clearTimeout(page.timer);
			page.open = true;
			say({ t: "open", id: page.id, n: page.n });
			for (const [slot, out] of pictures.entries()) if (out.from && out.from !== page) key(slot);
		} else if (state === "failed" || state === "disconnected" || state === "closed") fail(page);
	});
	pc.setLocalDescription("offer");
}
function fail(page: Page) {
	if (pages.get(page.id) !== page) return;
	close(page.id);
	say({ t: "failed", id: page.id, n: page.n });
}
function close(id: string) {
	const page = pages.get(id);
	if (!page) return;
	pages.delete(id);
	clearTimeout(page.timer);
	for (const out of [...pictures, ...voices]) if (out.from === page) out.clear();
	page.pc.close();
}

/** Once a second: every camera hears how it arrives and how much it may send. */
function reports() {
	const live = pictures.filter((out) => out.from?.open).length;
	const watching = [...pages.values()].filter((page) => page.open);
	const lines = Math.max(1, live * Math.max(1, watching.length - 1));
	const limit = Math.min(quality.most, uplink / lines);
	// One weak line is that watcher's own; when half of the table loses packets, it is the organizer's line.
	const losing = watching.filter((page) => page.lost > 0.05).length;
	if (losing && losing * 2 >= watching.length - 1) target = Math.max(quality.least, target * 0.8);
	else target = Math.min(limit, target * 1.05);
	target = Math.max(quality.least, Math.min(limit, target));
	for (const page of watching) {
		adapt(page);
		page.lost = 0;
		if (page.slot !== null && page.sends.video && page.got.ssrc) report(page, Math.round(target * 1000));
	}
}
function adapt(page: Page) {
	if (page.lost > 0.12) {
		page.good = 0;
		if (++page.bad >= 4 && page.level > 0) {
			page.level--;
			page.bad = 0;
			page.patience = Math.min(120, page.patience * 2);
			say({ t: "level", id: page.id, n: page.n, level: page.level });
		}
		return;
	}
	page.bad = 0;
	if (page.lost > 0.03 || page.level === 2) {
		page.good = 0;
		return;
	}
	if (++page.good < page.patience) return;
	page.good = 0;
	page.level++;
	say({ t: "level", id: page.id, n: page.n, level: page.level });
	for (const [slot, out] of pictures.entries()) if (out.from && sees(page, slot)) key(slot);
}
function report(page: Page, bits: number) {
	const { got } = page;
	const high = got.cycles + got.high;
	const expected = high - got.first + 1;
	const wanted = expected - got.expected, came = got.count - got.before;
	const share = wanted > 0 && wanted > came ? Math.min(255, Math.floor(((wanted - came) * 256) / wanted)) : 0;
	got.expected = expected;
	got.before = got.count;
	const packet = Buffer.alloc(32 + 24);
	packet.writeUInt32BE(0x81c90007, 0);
	packet.writeUInt32BE(1, 4);
	packet.writeUInt32BE(got.ssrc, 8);
	packet.writeUInt32BE(((share << 24) | Math.max(0, Math.min(0x7fffff, expected - got.count))) >>> 0, 12);
	packet.writeUInt32BE(high >>> 0, 16);
	packet.writeUInt32BE(got.sr, 24);
	packet.writeUInt32BE(got.sr ? Math.round(((Date.now() - got.srAt) * 65536) / 1000) >>> 0 : 0, 28);
	// The largest bitrate this computer wants (REMB).
	let power = 0, mantissa = bits;
	while (mantissa > 0x3ffff) {
		mantissa >>= 1;
		power++;
	}
	packet.writeUInt32BE(0x8fce0005, 32);
	packet.writeUInt32BE(1, 36);
	packet.write("REMB", 44, "latin1");
	packet.writeUInt32BE(((1 << 24) | (power << 18) | mantissa) >>> 0, 48);
	packet.writeUInt32BE(got.ssrc, 52);
	send(page.in.video, packet);
}
setInterval(reports, 1000);

process.on("message", (ask: Ask) => {
	try {
		if (ask.t === "open") return open(ask);
		if (ask.t === "close") return close(ask.id);
		if (ask.t === "focus") {
			if (focus === ask.slot) return;
			focus = ask.slot;
			if (focus !== null && [...pages.values()].some((page) => page.open && page.level === 1)) key(focus);
			return;
		}
		if (ask.t === "cover") {
			covered[ask.slot] = { video: ask.video, audio: ask.audio };
			// The watchers have missed a part: only a whole picture brings it back.
			if (!ask.video) key(ask.slot);
			return;
		}
		if (ask.t === "stats") {
			say({ t: "stats", pages: [...pages.values()].map((p) => ({ id: p.id, open: p.open, slot: p.slot, level: p.level })), sent: sentBytes, got: gotBytes, target, cpu: process.cpuUsage() });
			return;
		}
		const page = pages.get(ask.id);
		if (!page) return;
		if (ask.t === "answer") {
			if (ask.n === page.n) page.pc.setRemoteDescription(ask.sdp, "answer");
			return;
		}
		// A person changes the chair or switches the camera off: from this moment nothing of it goes on.
		if (page.slot !== ask.slot || !ask.sends.video) for (const out of pictures) if (out.from === page) out.clear();
		if (page.slot !== ask.slot || !ask.sends.audio) for (const out of voices) if (out.from === page) out.clear();
		page.slot = ask.slot;
		page.sends = ask.sends;
	} catch {
		if ("id" in ask) {
			const page = pages.get(ask.id);
			if (page) fail(page);
		}
	}
});
// The room process is gone: so are the cameras.
process.on("disconnect", () => process.exit(0));
initLogger("Fatal", () => {});
say({ t: "ready" });

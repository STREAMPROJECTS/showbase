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
const quality = { least: 90, first: 160, most: 480 };
/** What all cameras together may take of the organizer's line. */
const uplink = Number(process.env.SHOWBASE_CAMERA_UPLINK_KBPS) || 20_000;
/** No camera needs more than this, whatever its page sends, in kilobits a second. */
const roof = { video: 1500, audio: 200 };
/** Lost packets that go out again: to one page this many in so many milliseconds, fewer on a full line, and the same one only once. */
const resend = { most: 12, full: 3, within: 200 };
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
	private kept: (Buffer | undefined)[] = [];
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
	/** What was filmed before is gone: a camera that is hidden or switched off is not asked for its past. */
	clear() {
		this.from = undefined;
		this.kept = [];
		this.asked.clear();
	}
}
const pictures = Array.from({ length: cameraSlots }, (_, n) => new Out(0x5b000001 + n, 1024, 4500));
const voices = Array.from({ length: cameraSlots }, (_, n) => new Out(0x5b000101 + n, 0, 960));
const covered = Array.from({ length: cameraSlots }, () => ({ video: false, audio: false }));
/** One camera as one watcher gets it: with a numbering of its own, so that a camera not sent for a while leaves no hole. */
interface View {
	on: boolean;
	shift: number;
	last: number;
	/** Numbers before this one were not meant for this watcher. */
	since: number;
	/** What the watcher has told and when: packets it still misses, how far it has got. */
	lost: number;
	high: number;
	told: number;
	/** The same at the last look of this computer, and how many packets a second came between the two. */
	seen: { lost: number; high: number; told: number };
	flow: number;
}
const keyAsked: number[] = [];
const keyWaits: (NodeJS.Timeout | undefined)[] = [];
let focus: number | null = null;
let target = quality.first;
/** What the organizer's line carries, as far as it is known, and for how many seconds nobody tries to go beyond it. */
let ceiling = Number.POSITIVE_INFINITY, held = 0;
/** Seconds since the line was too full, and for how many it has been so. */
let calm = 60, full = 0;
/** Every try to go beyond the known width costs everybody some seconds of bad pictures: after a failed one the next comes later. */
const waits = { first: 30, most: 600 };
let wait = waits.first, trying = false;
/** Seconds with the coarsest picture there is. */
let coarse = 0;
/** What one camera may send now, in bytes a second. */
let share = (roof.video * 1000) / 8;

interface Page {
	id: string;
	n: number;
	/** On the organizer's own computer: this page takes nothing of the line. */
	local: boolean;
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
	views: View[];
	/** Bytes this camera may still send at once. */
	credit: { video: number; audio: number; at: number };
	/** What has been sent again of late. */
	again: { at: number; left: number; sent: Set<number>; before: Set<number> };
	/** Pictures sent to this page since the last look, the share of them it has lost, and what has come in kilobits a second. */
	sent: { packets: number; bytes: number };
	lost: number;
	came: number;
	/** Seconds in a row, and how many good ones it takes before more is tried. */
	bad: number;
	good: number;
	patience: number;
	/** The last try to send more has not proved itself yet. */
	trying: boolean;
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
	if (!affordable(page, kind, packet.length)) return;
	const out = (kind === "video" ? pictures : voices)[slot] as Out;
	const fresh = out.take(page, packet);
	if (kind === "audio") {
		for (const other of pages.values()) if (other !== page && other.open) send(other.out.audio[slot], packet);
		return;
	}
	if (fresh) key(slot);
	for (const other of pages.values()) {
		if (other === page || !other.open) continue;
		const view = other.views[slot] as View;
		if (sees(other, slot)) show(other, slot, view, packet);
		else view.on = false;
	}
}
const ahead = (a: number, b: number) => (a - b) & 0xffff;
function show(page: Page, slot: number, view: View, packet: Buffer) {
	const seq = packet.readUInt16BE(2);
	if (!view.on) {
		view.on = true;
		view.since = seq;
		view.shift = ahead(view.last + 1, seq);
	}
	const age = ahead(seq, view.since);
	// Late, and from the time when this watcher did not get the camera.
	if (age >= 0x8000) return;
	// The numbers go round: the mark follows them at a distance.
	if (age > 0x4000) view.since = ahead(seq, 0x2000);
	const mine = (seq + view.shift) & 0xffff;
	if (ahead(mine, view.last) < 0x8000) view.last = mine;
	picture(page, slot, numbered(packet, mine));
}
function picture(page: Page, slot: number, packet: Buffer) {
	page.sent.packets++;
	page.sent.bytes += packet.length;
	send(page.out.video[slot], packet);
}
function numbered(packet: Buffer, seq: number) {
	const copy = Buffer.from(packet);
	copy.writeUInt16BE(seq, 2);
	return copy;
}
/** A page may be a changed one: whatever it sends, the line of the organizer is not filled with it. */
function affordable(page: Page, kind: "video" | "audio", bytes: number) {
	const { credit } = page;
	const now = Date.now(), seconds = (now - credit.at) / 1000;
	credit.at = now;
	const most = { video: share, audio: (roof.audio * 1000) / 8 };
	for (const one of ["video", "audio"] as const) credit[one] = Math.min(most[one], credit[one] + seconds * most[one]);
	if (credit[kind] < bytes) return false;
	credit[kind] -= bytes;
	return true;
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
/** Asks the camera for a whole picture, at most twice a second: it is large, and on a full line it only makes things worse. */
function key(slot: number) {
	if (keyWaits[slot]) return;
	const wait = (keyAsked[slot] ?? 0) + (calm < 3 ? 1000 : 500) - Date.now();
	const ask = () => {
		keyWaits[slot] = undefined;
		const page = pictures[slot]?.from;
		if (!page?.open) return;
		keyAsked[slot] = Date.now();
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
	const out = pictures[slot] as Out, view = page.views[slot] as View;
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
			for (const wanted of missing.slice(0, 200)) {
				const seq = ahead(wanted, view.shift);
				if (!view.on || ahead(seq, view.since) >= 0x8000 || ahead(out.seq, seq) > 1000) continue;
				const kept = out.again(seq);
				if (kept) {
					if (oncemore(page, slot * 65536 + seq)) picture(page, slot, numbered(kept, wanted));
				} else if (Date.now() - (out.asked.get(seq) ?? 0) > 60) {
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
				if (packet.readUInt32BE(i) === out.ssrc) {
					// The share in the same report belongs to the few packets since the last one: a single loss looks like a half.
					view.lost = packet.readIntBE(i + 5, 3);
					view.high = packet.readUInt32BE(i + 8);
					view.told = Date.now();
				}
		at = end;
	}
}
/** On a full line a lost packet that is sent again and again only pushes out the new ones. */
function oncemore(page: Page, what: number) {
	const { again } = page;
	const now = Date.now();
	if (now - again.at >= resend.within) {
		page.again = { at: now, left: calm < 3 ? resend.full : resend.most, before: now - again.at < 2 * resend.within ? again.sent : new Set(), sent: new Set() };
		return oncemore(page, what);
	}
	if (again.left <= 0 || again.sent.has(what) || again.before.has(what)) return false;
	again.left--;
	again.sent.add(what);
	return true;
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
		id: ask.id, n: ask.n, local: ask.local, pc, slot: ask.slot, sends: ask.sends, open: false,
		in: { video: video("video", true), audio: audio("audio", true) },
		out: {
			video: pictures.map((out, n) => video(`v${n}`, false, out.ssrc, n)),
			audio: voices.map((out, n) => audio(`a${n}`, false, out.ssrc, n)),
		},
		got: { ssrc: 0, high: 0, cycles: 0, first: 0, count: 0, expected: 0, before: 0, sr: 0, srAt: 0 },
		level: 2, views: pictures.map(() => ({ on: false, shift: 0, last: 0, since: 0, lost: 0, high: 0, told: 0, seen: { lost: 0, high: 0, told: 0 }, flow: 0 })),
		credit: { video: share, audio: (roof.audio * 1000) / 8, at: Date.now() },
		again: { at: 0, left: 0, sent: new Set(), before: new Set() },
		sent: { packets: 0, bytes: 0 }, lost: 0, came: 0, bad: 0, good: 0, patience: 15, trying: false,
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
	const watching = [...pages.values()].filter((page) => page.open);
	for (const page of watching) hear(page);
	const far = watching.filter((page) => !page.local);
	const lines = Math.max(1, far.reduce((n, page) => n + pictures.filter((out, slot) => out.from?.open && out.from !== page && sees(page, slot)).length, 0));
	const limit = Math.min(quality.most, uplink / lines);
	share = (Math.max(2 * quality.least, Math.min(roof.video, (2 * uplink) / lines)) * 1000) / 8;
	// One weak line is that watcher's own; when half of the table loses packets, it is the organizer's line.
	const losing = far.filter((page) => page.lost > 0.06).length;
	const common = losing > 0 && losing * 2 >= far.length;
	if (common) {
		if (calm > 3) {
			if (trying) wait = Math.min(waits.most, wait * 2);
			trying = false;
			full = 0;
		}
		// The cameras need a second to follow, and the news another one: no haste with the next step.
		if (full++ % 2 === 0) {
			// What comes through a full line is its width, and a part of it stays free.
			const width = far.reduce((n, page) => n + page.came, 0) / lines;
			ceiling = Math.max(quality.least, Math.min(ceiling, target, width * 0.85));
			target = Math.min(ceiling, target * 0.8);
		}
		calm = 0;
		held = wait;
	} else {
		calm++;
		// While half of the table gets no pictures, a quiet line says nothing about its width.
		if (far.filter((page) => page.level < 2).length * 2 < Math.max(1, far.length)) {
			if (target < ceiling) target = Math.min(ceiling, target * 1.04);
			else if (--held <= 0) {
				ceiling *= 1.05;
				held = 10;
				trying = true;
			}
		}
		if (ceiling > quality.most) wait = waits.first;
	}
	target = Math.max(quality.least, Math.min(limit, target));
	coarse = target > quality.least * 1.05 ? 0 : coarse + 1;
	// Everybody gets a coarser picture first. Pictures are taken away only when that has not helped.
	const spare = common && coarse < 5;
	// Somebody has got more pictures a while ago, and now the line is full: that was too much for it.
	const early = common && far.find((page) => page.trying && page.level > 0);
	if (early) less(early);
	for (const page of watching) {
		if (!spare || page.level < 2) adapt(page);
		page.sent = { packets: 0, bytes: 0 };
		if (page.slot !== null && page.sends.video && page.got.ssrc) report(page, Math.round(target * 1000));
	}
}
/** What the page has lost of late and has not got again. While pictures go out and no news comes, the last word holds. */
function hear(page: Page) {
	const { packets, bytes } = page.sent;
	let lost = 0, came = 0, flow = 0;
	for (const view of page.views) {
		const { seen } = view;
		const more = view.high - seen.high, gone = view.lost - seen.lost, seconds = (view.told - seen.told) / 1000;
		// The watchers report when they like, after half a second or after two.
		if (more > 0 && seconds > 0) {
			lost += gone;
			came += more;
			view.flow = seen.told ? Math.max(0, more - Math.max(0, gone)) / seconds : 0;
			view.seen = { lost: view.lost, high: view.high, told: view.told };
		} else if (!view.on || Date.now() - view.told > 3000) view.flow = 0;
		flow += view.flow;
	}
	if (came) page.lost = Math.max(0, Math.min(1, lost / came));
	else if (!packets) page.lost = 0;
	if (packets) page.came = (flow * (bytes / packets) * 8) / 1000;
}
function less(page: Page) {
	page.level--;
	page.bad = page.good = 0;
	// It was too early: the next try comes later.
	if (page.trying) page.patience = Math.min(300, page.patience * 2);
	page.trying = false;
	say({ t: "level", id: page.id, n: page.n, level: page.level });
}
function adapt(page: Page) {
	if (page.lost > 0.12) {
		page.good = 0;
		if (++page.bad >= 4 && page.level > 0) less(page);
		return;
	}
	page.bad = 0;
	page.good = page.lost > 0.03 ? 0 : page.good + 1;
	if (page.good > 60) {
		page.trying = false;
		page.patience = 15;
	}
	if (page.level === 2 || page.good < page.patience) return;
	page.good = 0;
	page.level++;
	page.trying = true;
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
			// Shown again, the camera starts from a whole picture, and nothing of what it saw meanwhile is kept.
			if (ask.video) pictures[ask.slot]?.clear();
			if (ask.audio) voices[ask.slot]?.clear();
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

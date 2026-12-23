// The page's side of the cameras: one connection to the organizer's computer, which passes on the pictures and the
// voices of the others. The camera and the microphone are off until their owner presses the button, and go off at once.
import type { CameraNews } from "../../../packages/sdk/index.js";
import { cameraSlots, hostSlot } from "./table.js";

export type Kind = "video" | "audio";
export type CameraState = "off" | "connecting" | "on" | "unavailable" | "full" | "failed";
const devices = { video: "showbase/camera", audio: "showbase/microphone" } as const;
/** What browsers take for a wish of the person: Safari and Chrome do not agree about it. */
export const gestures = ["pointerdown", "pointerup", "touchend", "click", "keydown"] as const;
const remembered = (kind: Kind) => localStorage.getItem(devices[kind]) ?? "";

/**
 * Every part of the answer repeats the same keys of the connection. Said once they are enough, and the answer fits
 * into one short message to the organizer's computer.
 */
export function shorter(sdp: string): string {
	const parts = sdp.split(/\r\n(?=m=)/);
	const same = /^(a=(ice-(ufrag|pwd|options)|fingerprint|candidate|end-of-candidates|rtcp:|ssrc:\d+ (msid|mslabel|label))|c=)/;
	return parts
		.map((part, i) => (i < 2 ? part : part.split("\r\n").filter((line) => !same.test(line) || line.startsWith("c=")).join("\r\n")))
		.join("\r\n");
}
const problem = (error: unknown, kind: Kind) => {
	const name = error instanceof DOMException ? error.name : "";
	const what = kind === "video" ? "камере" : "микрофону";
	if (name === "NotAllowedError") return `Браузер не дал доступ к ${what}. Разрешите его в настройках сайта и нажмите ещё раз.`;
	if (name === "NotFoundError" || name === "OverconstrainedError") return kind === "video" ? "Камера не найдена." : "Микрофон не найден.";
	if (name === "NotReadableError") return kind === "video" ? "Камера занята другой программой." : "Микрофон занят другой программой.";
	return `Не удалось получить доступ к ${what}.`;
};

export class CameraLine {
	state: CameraState = "off";
	/** Since when. */
	since = 0;
	level = 2;
	/** The chair that is to act: on a weak line only it and the organizer are still sent. */
	focus: number | null = null;
	readonly mine: Record<Kind, MediaStreamTrack | null> = { video: null, audio: null };
	readonly speaking = new Set<number>();
	private pc: RTCPeerConnection | undefined;
	private wanted = false;
	private tries = 0;
	private again: ReturnType<typeof setTimeout> | undefined;
	private listening: ReturnType<typeof setInterval> | undefined;
	private readonly senders: Partial<Record<Kind, RTCRtpSender>> = {};
	private readonly pictures: (MediaStream | null)[] = Array(cameraSlots).fill(null);
	private readonly voices: (HTMLAudioElement | null)[] = Array(cameraSlots).fill(null);
	private readonly volumes: number[] = Array(cameraSlots).fill(1);
	private quiet = false;
	private master = 1;
	/** Which press is the last one: an answer of the browser to an earlier press is thrown away. */
	private readonly press: Record<Kind, number> = { video: 0, audio: 0 };
	constructor(
		private readonly o: {
			/** Sends one word to the organizer's computer. */
			send(op: string, data: Record<string, unknown>): void;
			changed(): void;
			say(text: string): void;
		},
	) {
		// A page nobody has touched yet may not play sound; the first press anywhere lets it. A finger counts only when it goes up.
		for (const name of gestures) addEventListener(name, () => this.play(), true);
	}
	/** Whether this page should see the others at all. */
	want(on: boolean) {
		if (on === this.wanted) return;
		this.wanted = on;
		this.tries = 0;
		if (on) this.ask();
		else {
			this.end();
			this.o.send("camera", { close: true });
			this.set("off");
		}
	}
	/** The room was lost and is back: for the organizer's computer this is a new page, and the old connection is closed there. */
	online() {
		clearTimeout(this.away);
		this.away = undefined;
		if (this.wanted) this.retry();
		this.tell();
	}
	/** The room does not answer. Nobody sees the person any more, so after a while the camera's light goes out too. */
	offline() {
		// Every attempt that fails says so again: the time goes from the first of them.
		this.away ??= setTimeout(() => {
			if (this.mine.video || this.mine.audio) this.o.say("Лобби не отвечает. Камера и микрофон выключены.");
			this.leave();
		}, 120_000);
	}
	private away: ReturnType<typeof setTimeout> | undefined;
	/** Once more from the beginning: the person has asked for it, or the room is back. */
	retry() {
		this.tries = 0;
		this.ask();
	}
	private ask() {
		clearTimeout(this.again);
		if (!this.wanted || typeof RTCPeerConnection !== "function") return this.set("unavailable");
		this.end();
		this.set("connecting");
		this.o.send("camera", { open: true });
		// No answer at all: once more, but not for ever.
		this.again = setTimeout(() => this.lost(), 20_000);
	}
	private lost() {
		clearTimeout(this.again);
		this.end();
		if (!this.wanted) return;
		this.set("failed");
		this.again = setTimeout(() => this.ask(), Math.min(120_000, 3000 * 2 ** ++this.tries));
	}
	private set(state: CameraState) {
		if (state === this.state) return;
		const was = this.state;
		this.state = state;
		this.since = performance.now();
		// The others are told that somebody is filmed only while the picture can reach them.
		if (state === "on" || was === "on") this.tell();
		else this.o.changed();
	}
	news(news: CameraNews) {
		if (news.level !== undefined) {
			this.level = news.level;
			this.o.changed();
		}
		if (news.off === "unavailable" || news.off === "full") {
			clearTimeout(this.again);
			this.end();
			this.set(news.off);
		} else if (news.off) this.lost();
		else if (news.offer && this.wanted) void this.accept(news);
	}
	private async accept({ offer, n, stun, turn }: CameraNews) {
		this.end();
		const pc = new RTCPeerConnection({
			iceServers: [...(stun ? [{ urls: stun }] : []), ...(turn ? [{ urls: turn.urls, username: turn.username, credential: turn.credential }] : [])],
			iceTransportPolicy: turn?.only ? "relay" : "all",
			bundlePolicy: "max-bundle",
		});
		this.pc = pc;
		try {
			pc.ontrack = ({ track, transceiver }) => {
				const slot = Number(transceiver.mid?.slice(1));
				if (track.kind === "video") {
					this.pictures[slot] = new MediaStream([track]);
					track.onunmute = track.onmute = () => this.o.changed();
					this.o.changed();
				} else this.hear(slot, track);
			};
			pc.onconnectionstatechange = () => {
				if (this.pc !== pc) return;
				if (pc.connectionState === "connected") {
					clearTimeout(this.again);
					this.tries = 0;
					this.set("on");
					this.listen();
				} else if (pc.connectionState === "failed") this.lost();
			};
			await pc.setRemoteDescription({ type: "offer", sdp: offer as string });
			for (const t of pc.getTransceivers()) {
				if (t.mid !== "video" && t.mid !== "audio") continue;
				t.direction = "sendonly";
				this.senders[t.mid] = t.sender;
				await t.sender.replaceTrack(this.mine[t.mid]);
			}
			await pc.setLocalDescription(await pc.createAnswer());
			await new Promise<void>((done) => {
				setTimeout(done, 3000);
				pc.onicegatheringstatechange = () => pc.iceGatheringState === "complete" && done();
				if (pc.iceGatheringState === "complete") done();
			});
			if (this.pc !== pc) return;
			await this.limit();
			this.o.send("camera", { answer: shorter(pc.localDescription?.sdp ?? ""), n });
		} catch {
			if (this.pc === pc) this.lost();
		}
	}
	/** A face in a small frame needs no more; the organizer's computer asks for less when the line is weak. */
	private async limit() {
		const sender = this.senders.video;
		if (!sender) return;
		const parameters = sender.getParameters();
		for (const encoding of parameters.encodings ?? []) Object.assign(encoding, { maxBitrate: 480_000, maxFramerate: 20 });
		await sender.setParameters(parameters).catch(() => {});
	}
	private end() {
		const { pc } = this;
		this.pc = undefined;
		clearInterval(this.listening);
		this.speaking.clear();
		this.level = 2;
		this.senders.video = this.senders.audio = undefined as unknown as RTCRtpSender;
		this.pictures.fill(null);
		for (const [slot, voice] of this.voices.entries()) {
			voice?.pause();
			if (voice) voice.srcObject = null;
			this.voices[slot] = null;
		}
		pc?.close();
	}

	// ---- what the others send ----
	picture(slot: number): MediaStream | null {
		// The last picture of a camera that is not sent now would stand still like a frozen person.
		if (this.level < 2 && (this.level < 1 || (slot !== this.focus && slot !== hostSlot))) return null;
		const stream = this.pictures[slot] ?? null;
		return stream?.getTracks()[0]?.muted ? null : stream;
	}
	private hear(slot: number, track: MediaStreamTrack) {
		const voice = new Audio();
		voice.srcObject = new MediaStream([track]);
		this.voices[slot] = voice;
		this.loud(slot);
		void voice.play().catch(() => {});
	}
	private play() {
		for (const voice of this.voices) if (voice?.paused) void voice.play().catch(() => {});
	}
	volume(slot: number, value?: number) {
		if (value !== undefined) {
			this.volumes[slot] = value;
			this.loud(slot);
		}
		return this.volumes[slot] ?? 1;
	}
	/** All the voices together. */
	loudness(value: number) {
		this.master = value;
		for (const slot of this.voices.keys()) this.loud(slot);
	}
	private loud(slot: number) {
		const voice = this.voices[slot];
		if (!voice) return;
		const volume = (this.volumes[slot] ?? 1) * this.master;
		voice.volume = volume;
		// An iPhone lets nobody but its buttons set the volume; silence it does allow.
		voice.muted = this.quiet || volume === 0;
	}
	/** The scene of OBS is silent unless the organizer wants the voices there. */
	silence(on: boolean) {
		this.quiet = on;
		for (const slot of this.voices.keys()) this.loud(slot);
	}
	private listen() {
		clearInterval(this.listening);
		this.listening = setInterval(async () => {
			const stats = await this.pc?.getStats().catch(() => undefined);
			if (!stats) return;
			const now = new Set<number>();
			for (const one of stats.values() as Iterable<{ type: string; kind?: string; mid?: string; audioLevel?: number }>)
				if (one.type === "inbound-rtp" && one.kind === "audio" && (one.audioLevel ?? 0) > 0.02) now.add(Number(one.mid?.slice(1)));
			if (now.size === this.speaking.size && [...now].every((slot) => this.speaking.has(slot))) return;
			this.speaking.clear();
			for (const slot of now) this.speaking.add(slot);
			this.o.changed();
		}, 500);
	}

	// ---- one's own camera and microphone ----
	async turn(kind: Kind, on: boolean, device = remembered(kind)): Promise<boolean> {
		const press = ++this.press[kind];
		if (!on) {
			this.stop(kind);
			this.tell();
			return true;
		}
		let track: MediaStreamTrack | undefined;
		try {
			if (!navigator.mediaDevices) throw Error();
			const id = device ? { deviceId: { exact: device } } : {};
			const ask = (exact: boolean) =>
				navigator.mediaDevices.getUserMedia(
					kind === "video"
						? { video: { ...(exact ? id : {}), width: { ideal: 480 }, height: { ideal: 360 }, frameRate: { ideal: 20, max: 30 } } }
						: { audio: { ...(exact ? id : {}), echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 } },
				);
			const stream = await ask(true).catch((error) => {
				// The chosen camera is not plugged in any more: any other one will do.
				const { name } = error as DOMException;
				if (device && ["OverconstrainedError", "NotFoundError"].includes(name)) return ask(false);
				// Many phones open one camera at a time: the old one makes way for the other.
				if (name === "NotReadableError" && this.mine[kind]) {
					this.stop(kind);
					return ask(true);
				}
				throw error;
			});
			track = stream.getTracks()[0];
		} catch (error) {
			if (press === this.press[kind]) {
				this.o.say(problem(error, kind));
				this.tell();
			}
			return false;
		}
		if (!track) return false;
		if (press !== this.press[kind]) {
			track.stop();
			return false;
		}
		this.stop(kind);
		if (kind === "video") track.contentHint = "motion";
		this.mine[kind] = track;
		if (device) localStorage.setItem(devices[kind], device);
		track.onended = () => {
			if (this.mine[kind] !== track) return;
			this.stop(kind);
			this.tell();
			this.o.say(kind === "video" ? "Камера отключилась." : "Микрофон отключился.");
		};
		await this.senders[kind]?.replaceTrack(track).catch(() => {});
		if (kind === "video") await this.limit();
		// The person wants to be seen: no waiting for the next attempt.
		if (this.wanted && this.state === "failed") this.retry();
		this.tell();
		return true;
	}
	private stop(kind: Kind) {
		const track = this.mine[kind];
		this.mine[kind] = null;
		if (!track) return;
		track.onended = null;
		track.stop();
		void this.senders[kind]?.replaceTrack(null).catch(() => {});
	}
	/** The person has left the table: nothing of them is sent any more. */
	leave() {
		// A camera the browser is still opening is not wanted any more either.
		this.press.video++;
		this.press.audio++;
		if (!this.mine.video && !this.mine.audio) return;
		this.stop("video");
		this.stop("audio");
		this.tell();
	}
	private tell() {
		const on = this.state === "on";
		this.o.send("cam", { video: on && this.mine.video !== null, audio: on && this.mine.audio !== null });
		this.o.changed();
	}
	/** `unnamed`: there are devices, but the browser names them only after the first permission. */
	async devices(kind: Kind): Promise<{ list: { id: string; name: string; chosen: boolean }[]; unnamed: boolean }> {
		const all = (await navigator.mediaDevices?.enumerateDevices().catch(() => [])) ?? [];
		const now = this.mine[kind]?.getSettings().deviceId ?? remembered(kind);
		const mine = all.filter((d) => d.kind === (kind === "video" ? "videoinput" : "audioinput"));
		const list = mine
			.filter((d) => d.deviceId)
			.map((d, i) => ({ id: d.deviceId, name: d.label || `${kind === "video" ? "Камера" : "Микрофон"} ${i + 1}`, chosen: d.deviceId === now }));
		return { list, unnamed: !list.length && mine.length > 0 };
	}
}

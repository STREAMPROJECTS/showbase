// The sounds of the table, made on the spot: cards, chips, a knock for a check, the bell of one's own turn.
import { gestures } from "./camera.js";
import type { GameView } from "./table.js";

type Effect = "card" | "chips" | "check" | "fold" | "turn" | "hurry" | "win" | "level";
export class Sounds {
	private context: AudioContext | undefined;
	private rustle: AudioBuffer | undefined;
	private before: GameView | undefined;
	private last = 0;
	volume: number;
	constructor(private readonly key = "") {
		const saved = key ? Number(localStorage.getItem(key) ?? "0.6") : 0.6;
		this.volume = saved >= 0 && saved <= 1 ? saved : 0.6;
		// A browser lets a page sound only after the person has touched it; OBS has no such rule.
		const wake = () => void this.audio()?.resume().catch(() => {});
		for (const name of gestures) addEventListener(name, wake, { passive: true });
	}
	private audio() {
		if (typeof AudioContext !== "function") return undefined;
		this.context ??= new AudioContext();
		return this.context;
	}
	set(volume: number) {
		this.volume = volume;
		if (this.key) localStorage.setItem(this.key, String(volume));
	}
	private tone(at: number, hertz: number, length: number, loud = 0.16, type: OscillatorType = "sine", to?: number) {
		const audio = this.audio();
		if (!this.volume || audio?.state !== "running") return;
		const start = audio.currentTime + at;
		const voice = audio.createOscillator(), gain = audio.createGain();
		voice.type = type;
		voice.frequency.setValueAtTime(hertz, start);
		if (to) voice.frequency.exponentialRampToValueAtTime(to, start + length);
		gain.gain.setValueAtTime(0.0001, start);
		gain.gain.exponentialRampToValueAtTime(loud * this.volume, start + 0.006);
		gain.gain.exponentialRampToValueAtTime(0.0001, start + length);
		voice.connect(gain).connect(audio.destination);
		voice.start(start);
		voice.stop(start + length + 0.02);
	}
	/** Paper over felt: a short piece of noise with its middle cut out. */
	private noise(at: number, length: number, hertz: number, loud: number) {
		const audio = this.audio();
		if (!this.volume || audio?.state !== "running") return;
		if (!this.rustle) {
			this.rustle = audio.createBuffer(1, audio.sampleRate / 2, audio.sampleRate);
			const data = this.rustle.getChannelData(0);
			for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
		}
		const start = audio.currentTime + at;
		const source = audio.createBufferSource(), band = audio.createBiquadFilter(), gain = audio.createGain();
		source.buffer = this.rustle;
		band.type = "bandpass";
		band.frequency.setValueAtTime(hertz, start);
		band.frequency.exponentialRampToValueAtTime(hertz * 1.8, start + length);
		band.Q.value = 0.8;
		gain.gain.setValueAtTime(0.0001, start);
		gain.gain.exponentialRampToValueAtTime(loud * this.volume, start + length * 0.3);
		gain.gain.exponentialRampToValueAtTime(0.0001, start + length);
		source.connect(band).connect(gain).connect(audio.destination);
		source.start(start, Math.random() * 0.2, length + 0.02);
	}
	play(what: Effect, times = 1) {
		if (what === "card") for (let i = 0; i < times; i++) this.noise(i * 0.09, 0.11, 2600, 0.5);
		else if (what === "chips") for (const [i, hertz] of [3100, 3900, 3400, 4300].entries()) this.tone(i * 0.035, hertz, 0.05, 0.07, "triangle");
		else if (what === "check") for (const at of [0, 0.11]) this.tone(at, 190, 0.07, 0.4, "sine", 90);
		else if (what === "fold") this.noise(0, 0.2, 1300, 0.3);
		else if (what === "turn") {
			this.tone(0, 660, 0.18, 0.2);
			this.tone(0.13, 990, 0.32, 0.2);
		} else if (what === "hurry") this.tone(0, 880, 0.07, 0.14, "square");
		else if (what === "level") for (const [i, hertz] of [523, 659, 784].entries()) this.tone(i * 0.12, hertz, 0.2, 0.12, "triangle");
		else for (const [i, hertz] of [523, 659, 784, 1047].entries()) this.tone(i * 0.09, hertz, 0.3, 0.16, "triangle");
	}
	/** What has changed since the last frame; what happened before the page opened stays silent. */
	hear(g: GameView, mine: boolean) {
		const old = this.before;
		this.before = g;
		if (!old || g.phase !== "play") return void (old?.phase === "play" && g.winner !== null && this.play("win"));
		if (g.hand !== old.hand && g.stage === "bets") this.play("card", Math.min(6, g.chairs.filter((c) => c?.state === "in").length));
		else if (g.board.length > old.board.length) this.play("card", g.board.length - old.board.length);
		if (g.stage === "done" && old.stage !== "done") this.play("win");
		if (g.blinds.level > old.blinds.level) this.play("level");
		if (g.hand === old.hand && g.mark !== old.mark && old.turn !== null) {
			const deed = g.chairs[old.turn]?.deed ?? null;
			// A new street clears the deeds: the bank has grown then.
			if (deed?.kind === "check" || (!deed && g.pots.join() === old.pots.join())) this.play("check");
			else if (deed?.kind === "fold" || g.chairs[old.turn]?.state === "fold") this.play("fold");
			else this.play("chips");
		}
		if (mine && (g.turn !== old.turn || g.mark !== old.mark || old.pause)) this.play("turn");
	}
	/** The last five seconds of one's own turn. */
	hurry(left: number) {
		const second = Math.ceil(left / 1000);
		if (second > 5 || second < 1) this.last = 0;
		else if (second !== this.last) {
			this.last = second;
			this.play("hurry");
		}
	}
}

// What every page of «Поле чудес» draws the same way: the board, the wheel, the players, the line that says what
// has happened, the letters to press, and the sounds. The Host decides everything; this file only shows it.
import { type Alphabet, alphabets, type GameView, sectorNames, spinMs, wheel } from "./board.js";
import { count, h } from "./ui.js";

const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
const initials = (name: string) => [...name][0]?.toUpperCase() ?? "?";
export const points = (n: number) => count(n, "очко", "очка", "очков");

// ---------- the board ----------
export class Board {
	readonly el = h("div", { class: "board", role: "img" });
	private shown: string[] = [];
	private drawn = "";
	/** `word` is the organizer's own copy: the closed letters show dimly. `pick` makes the closed places buttons. */
	show(game: GameView, word = "", pick?: (place: number) => void) {
		const { cells } = game;
		const key = JSON.stringify([cells, word, !!pick]);
		if (key === this.drawn) return;
		this.drawn = key;
		const known = [...word];
		const fresh = this.shown.length === cells.length;
		const groups: HTMLElement[] = [];
		let group = h("span", { class: "word" });
		for (const [n, cell] of cells.entries()) {
			if (cell === " ") {
				groups.push(group);
				group = h("span", { class: "word" });
				continue;
			}
			if (cell === "-") {
				group.append(h("span", { class: "tile dash", text: "–" }));
				continue;
			}
			const closed = cell === "";
			const letter = closed ? (known[n] ?? "") : cell;
			const kind = `tile${closed ? " closed" : ""}${!closed && fresh && this.shown[n] === "" ? " opened" : ""}`;
			group.append(
				closed && pick
					? h("button", { type: "button", class: kind, "aria-label": `Открыть букву ${n + 1}`, onclick: () => pick(n) }, letter)
					: h("span", { class: kind }, letter),
			);
		}
		groups.push(group);
		const longest = Math.max(1, ...groups.map((g) => g.childElementCount));
		this.el.style.setProperty("--n", String(longest));
		this.el.replaceChildren(...groups);
		this.el.setAttribute("role", pick ? "group" : "img");
		this.el.setAttribute("aria-label", `Табло: ${cells.map((c) => (c === "" ? "закрыто" : c === " " ? "пробел" : c)).join(", ")}`);
		this.shown = cells;
	}
}

// ---------- the wheel ----------
const step = 360 / wheel.length;
const colours = ["orange", "sky", "pink", "lime", "violet", "yellow"];
const svg = (tag: string, attributes: Record<string, string | number>, ...children: (Element | string)[]) => {
	const el = document.createElementNS("http://www.w3.org/2000/svg", tag);
	for (const [key, value] of Object.entries(attributes)) el.setAttribute(key, String(value));
	el.append(...children);
	return el;
};
export class Wheel {
	readonly el = h("div", { class: "wheel", "aria-hidden": true });
	private disc = svg("g", {});
	private angle = 0;
	/** The spin shown last: its number starts anew with every round. */
	private spun = "";
	private landed: number | null = null;
	private frame = 0;
	constructor(private tick: () => void = () => {}) {
		const r = 96;
		const edge = (a: number) => `${(r * Math.cos((a * Math.PI) / 180)).toFixed(2)} ${(r * Math.sin((a * Math.PI) / 180)).toFixed(2)}`;
		let plain = 0;
		wheel.forEach((sector, n) => {
			const a = n * step;
			const colour = sector.kind === "points" ? colours[plain++ % colours.length] : sector.kind;
			this.disc.append(
				svg("path", { d: `M0 0L${edge(a - step / 2)}A${r} ${r} 0 0 1 ${edge(a + step / 2)}Z`, class: `sector ${colour}` }),
				// The pointer is on the right, so the sector under it reads like a line of text.
				svg("text", { transform: `rotate(${a}) translate(66 0)`, class: `label ${colour}` }, sector.label),
			);
		});
		this.el.append(
			svg("svg", { viewBox: "-100 -100 208 200" },
				svg("circle", { r: 99, class: "rim" }), this.disc, svg("circle", { r: 24, class: "hub" }), svg("circle", { r: 10, class: "cap" }),
				svg("path", { d: "M86 0L107 -10V10Z", class: "pointer" })) as unknown as Node,
		);
	}
	private turn(angle: number) {
		const before = Math.round(this.angle / step);
		this.angle = angle;
		this.disc.setAttribute("transform", `rotate(${angle.toFixed(2)})`);
		if (Math.round(angle / step) !== before) this.tick();
	}
	private go(index: number, until: number, length: number, now: () => number, turns: number, n = 0) {
		cancelAnimationFrame(this.frame);
		// The same stop on every screen, a little off the middle of the sector like a real wheel.
		const lean = (((n * 7919) % 9) - 4) * (step / 14);
		const from = this.angle;
		const to = from + turns * 360 + ((((-index * step + lean - from) % 360) + 360) % 360);
		const move = () => {
			const left = Math.max(0, Math.min(1, (until - now()) / length));
			if (calm || left === 0) return this.turn(to % 360);
			this.turn(from + (to - from) * (1 - left ** 3));
			this.frame = requestAnimationFrame(move);
		};
		move();
	}
	show(game: GameView, now: () => number) {
		const { spin, sector } = game;
		const spun = spin ? `${game.mark?.split(".")[0]}/${spin.n}` : "";
		if (spin && spun !== this.spun) {
			this.spun = spun;
			this.landed = spin.index;
			this.go(spin.index, spin.until, spinMs, now, 5, spin.n);
		} else if (sector !== null && sector !== this.landed && game.phase !== "spin") {
			// The sector of a real wheel: ours only points at it.
			this.landed = sector;
			this.go(sector, now() + 900, 900, now, 0);
		}
		if (!spin && sector === null) this.landed = null;
		this.el.classList.toggle("turning", game.phase === "spin");
	}
}

// ---------- the players ----------
export function seats(game: GameView, extra: (n: number) => HTMLElement | null = () => null) {
	return game.seats.map((seat, n) => {
		const state = seat.out ? "вне раунда" : !seat.online ? "не на связи" : seat.desk && game.phase !== "setup" && game.phase !== "done" ? "отвечает вслух" : "";
		return h(
			"li",
			{
				class: `seat${n === game.turn && game.phase !== "done" ? " active" : ""}${seat.out ? " out" : ""}${!seat.online ? " away" : ""}${game.winner === n ? " winner" : ""}`,
				...(n === game.turn && game.phase !== "done" ? { "aria-current": "true" } : {}),
			},
			seat.avatar ? h("img", { class: "face", src: seat.avatar, alt: "", width: 44, height: 44 }) : h("span", { class: "face", "aria-hidden": true, text: initials(seat.name) }),
			h("span", { class: "who" }, h("b", { text: seat.name }), state ? h("small", { text: state }) : null),
			game.phase === "setup" ? null : h("span", { class: "score", text: seat.score.toLocaleString("ru-RU") }),
			extra(n),
		);
	});
}

// ---------- what has happened ----------
export function line(game: GameView): { text: string; tone: "" | "good" | "bad" } {
	const { note } = game;
	const name = (n = game.turn) => game.seats[n]?.name ?? "";
	const next = game.phase === "done" ? "" : ` Ходит ${name()}.`;
	if (game.paused) return { text: "Пауза.", tone: "" };
	if (game.phase === "setup") return { text: "Ведущий готовит раунд.", tone: "" };
	const sector = game.sector === null ? undefined : wheel[game.sector];
	switch (note?.what) {
		case "spin":
			return { text: `${name(note.seat)} крутит барабан.`, tone: "" };
		case "sector":
			if (sector?.kind === "plus") return { text: `Сектор «Плюс»: ${name()} открывает любую букву.`, tone: "good" };
			if (sector?.kind === "double") return { text: `Удвоение: очки умножатся за верную букву. Отвечает ${name()}.`, tone: "good" };
			if (sector?.kind === "prize") return { text: `Сектор «Приз»: ${points(sector.value)} за букву. Отвечает ${name()}.`, tone: "good" };
			return { text: `${points(sector?.value ?? 0)} на барабане. ${name()} называет букву.`, tone: "" };
		case "letter":
			if (game.phase === "think") return { text: "Буквы открыты. Минута на слово!", tone: "" };
			return { text: `Есть буква ${note.letter}! Открыто: ${note.count}, +${points(note.points ?? 0)}.`, tone: "good" };
		case "miss":
			return { text: `Буквы ${note.letter} нет.${next}`, tone: "bad" };
		case "bankrupt":
			return { text: `Банкрот! Очки сгорели: ${name(note.seat)}.${next}`, tone: "bad" };
		case "zero":
			return { text: `Ноль: ход переходит.${next}`, tone: "bad" };
		case "plus":
			return { text: `Открыта буква ${note.letter}.${next}`, tone: "good" };
		case "box":
			return note.full ? { text: `В шкатулке ${points(note.points ?? 0)}! Они не сгорят.`, tone: "good" } : { text: `Шкатулка пустая.${next}`, tone: "" };
		case "wrong":
			return { text: game.kind === "super" ? "Нет, слово другое." : `Слово названо неверно, ${name(note.seat)} выбывает.${next}`, tone: "bad" };
		case "pass":
			return { text: `Ведущий передал ход.${next}`, tone: "" };
		case "score":
			return { text: `Ведущий исправил очки: ${name(note.seat)}.`, tone: "" };
		case "win":
			return { text: game.kind === "super" ? `${name(note.seat)} побеждает в суперигре!` : `${name(note.seat)} угадывает слово!`, tone: "good" };
		case "lost":
			return { text: "Слово не угадал никто.", tone: "bad" };
		default:
			return { text: game.phase === "letters" ? `${name()} называет буквы.` : `${game.title}.${next}`, tone: "" };
	}
}
export function sectorText(game: GameView) {
	const sector = game.sector === null ? undefined : wheel[game.sector];
	return sector ? (sector.kind === "points" ? points(sector.value) : `«${sectorNames[sector.kind]}»`) : "";
}

// ---------- pressing ----------
export function keyboard(o: { alphabet: Alphabet; used: readonly string[]; hits?: readonly string[]; chosen?: ReadonlySet<string>; full?: boolean; disabled?: boolean; press(letter: string): void }) {
	return h("div", { class: "keys", role: "group", "aria-label": "Буквы" },
		...alphabets[o.alphabet].map((letter) => {
			const used = o.used.includes(letter);
			return h("button", {
				type: "button", text: letter, disabled: used || o.disabled || (o.full && !o.chosen?.has(letter)),
				class: `key${used ? (o.hits?.includes(letter) ? " hit" : " missed") : ""}${o.chosen?.has(letter) ? " chosen" : ""}`,
				...(o.chosen ? { "aria-pressed": String(o.chosen.has(letter)) } : {}),
				...(used ? { "aria-label": `${letter}, уже названа` } : {}),
				onclick: () => o.press(letter),
			});
		}));
}
export interface Moves {
	game: GameView;
	/** The moves of a person at the wheel, or of the desk that answers for them. */
	send(op: string, data?: Record<string, unknown>): void;
	/** What the person has chosen but not sent yet; it lives while the same move lasts. */
	draft: { key: string; letters: Set<string>; naming: boolean };
	redraw(): void;
	desk?: boolean;
}
const fresh = (moves: Moves) => {
	const { game, draft } = moves;
	const key = `${game.title}/${game.turn}/${game.phase}/${game.note?.n}`;
	if (draft.key !== key) Object.assign(draft, { key, letters: new Set<string>(), naming: false });
};
export const emptyDraft = () => ({ key: "", letters: new Set<string>(), naming: false });
/** The buttons of the move that is on. */
export function moveButtons(moves: Moves): (HTMLElement | null)[] {
	fresh(moves);
	const { game, send, draft, redraw, desk } = moves;
	const hits = new Set(game.cells.map((c) => c.replace("Ё", "Е")));
	const naming = (label: string) => {
		const input = h("input", { type: "text", "data-keep": "word", "aria-label": "Слово целиком", autocomplete: "off", autocapitalize: "characters", spellcheck: "false", maxlength: 60, placeholder: "Слово целиком" });
		const form = h("form", { class: "naming", "data-still": "word" }, input, h("button", { type: "submit", class: "primary", text: label }),
			game.phase === "think" ? null : h("button", { type: "button", class: "ghost", text: "Отмена", onclick: () => {
				draft.naming = false;
				redraw();
			} }));
		form.addEventListener("submit", (event) => {
			event.preventDefault();
			const word = input.value;
			input.value = "";
			if (word.trim()) send("word", { word });
		});
		return form;
	};
	const name = h("button", { type: "button", text: "Назвать слово", onclick: () => {
		draft.naming = true;
		redraw();
	} });
	const warning = () => h("p", { class: "quiet small", text: desk ? "Ошибка выводит игрока из раунда." : "Если ошибётесь, выбываете из раунда." });
	switch (game.phase) {
		case "turn":
			if (draft.naming || game.must) return [game.must ? h("p", { text: "Осталось назвать слово." }) : null, naming("Ответить"), game.must ? null : warning()];
			return [
				game.real
					? desk ? null : h("p", { text: "Крутите барабан: сектор назовёт ведущий." })
					: h("button", { type: "button", class: "primary big", text: "Крутить барабан", onclick: () => send("spin") }),
				name,
			];
		case "letter":
			if (draft.naming) return [naming("Ответить"), warning()];
			return [keyboard({ alphabet: game.alphabet, used: game.used, hits: [...hits], press: (letter) => send("letter", { letter }) }), name];
		case "open":
			return [h("p", { class: "call", text: "Нажмите на закрытую букву на табло." })];
		case "box":
			return [
				h("p", { class: "call", text: "Три буквы подряд! В одной из шкатулок очки." }),
				h("div", { class: "boxes" }, ...["Левая", "Правая"].map((text, box) => h("button", { type: "button", class: "chest", onclick: () => send("box", { box }) }, chest(), h("span", { text })))),
			];
		case "letters":
			return [
				h("p", { text: `Выберите буквы: ${draft.letters.size} из ${game.limit}. Они откроются все сразу.` }),
				keyboard({ alphabet: game.alphabet, used: [], chosen: draft.letters, full: draft.letters.size >= game.limit, press: (letter) => {
					if (!draft.letters.delete(letter) && draft.letters.size < game.limit) draft.letters.add(letter);
					redraw();
				} }),
				h("button", { type: "button", class: "primary big", text: "Открыть буквы", disabled: !draft.letters.size, onclick: () => send("letters", { letters: [...draft.letters] }) }),
			];
		case "think":
			return [naming("Ответить"), h("p", { class: "quiet small", text: "Пока идёт минута, можно пробовать ещё. После неё ответ последний." })];
		default:
			return [];
	}
}
/** The seconds of the super game; the page calls `stop` when it draws anew. */
export function countdown(game: GameView, now: () => number) {
	const el = h("div", { class: "clock", role: "timer" });
	if (game.until === null || game.phase !== "think") return { el: null, stop: () => {} };
	const until = game.until;
	const draw = () => {
		const left = Math.max(0, Math.ceil((until - now()) / 1000));
		el.textContent = left ? `0:${String(left).padStart(2, "0")}`.replace("0:60", "1:00") : "Время!";
		el.classList.toggle("over", !left);
	};
	draw();
	if (game.paused) return { el, stop: () => {} };
	const timer = setInterval(draw, 250);
	return { el, stop: () => clearInterval(timer) };
}
export function chest(open = false, full = false) {
	return svg("svg", { viewBox: "0 0 64 56", class: `box${open ? " open" : ""}`, "aria-hidden": "true" },
		svg("path", { d: open ? "M6 18L14 2H50L58 18Z" : "M6 24V16Q6 6 16 6H48Q58 6 58 16V24Z", class: "lid" }),
		svg("rect", { x: 6, y: 24, width: 52, height: 28, class: "body" }),
		...(full ? [svg("path", { d: "M14 24L20 12L28 20L34 8L40 20L48 12L52 24Z", class: "gold" })] : []),
		svg("rect", { x: 27, y: 20, width: 10, height: 13, class: "lock" })) as unknown as HTMLElement;
}

// ---------- the sounds: drawn by the browser itself, no files ----------
type Tone = [at: number, hertz: number, length: number, type?: OscillatorType, to?: number];
const tunes: Record<string, Tone[]> = {
	letter: [[0, 660, 0.12], [0.1, 990, 0.25]],
	plus: [[0, 520, 0.1], [0.09, 780, 0.1], [0.18, 1040, 0.22]],
	miss: [[0, 196, 0.16, "square"], [0.17, 147, 0.3, "square"]],
	zero: [[0, 330, 0.18, "triangle", 220]],
	bankrupt: [[0, 440, 0.9, "sawtooth", 70]],
	wrong: [[0, 220, 0.2, "square"], [0.2, 165, 0.2, "square"], [0.4, 110, 0.45, "square"]],
	sector: [[0, 880, 0.08, "triangle"]],
	box: [[0, 523, 0.1], [0.1, 659, 0.1], [0.2, 784, 0.1], [0.3, 1047, 0.35]],
	win: [[0, 523, 0.16], [0.16, 659, 0.16], [0.32, 784, 0.16], [0.48, 1047, 0.5], [0.48, 784, 0.5], [0.48, 1319, 0.5]],
	lost: [[0, 392, 0.25, "triangle"], [0.25, 330, 0.25, "triangle"], [0.5, 262, 0.5, "triangle"]],
	start: [[0, 392, 0.12], [0.13, 523, 0.12], [0.26, 659, 0.3]],
};
export class Sounds {
	private context: AudioContext | undefined;
	private last: number | undefined;
	private ticked = 0;
	on: boolean;
	constructor(private key = "") {
		let saved = "";
		try {
			saved = key ? (localStorage.getItem(key) ?? "") : "";
		} catch {}
		this.on = saved !== "off";
		// A browser lets a page sound only after the person has touched it; OBS has no such rule.
		const wake = () => void this.audio()?.resume().catch(() => {});
		for (const name of ["pointerdown", "keydown"]) addEventListener(name, wake, { passive: true });
	}
	private audio() {
		if (typeof AudioContext !== "function") return undefined;
		this.context ??= new AudioContext();
		return this.context;
	}
	set(on: boolean) {
		this.on = on;
		try {
			localStorage.setItem(this.key, on ? "on" : "off");
		} catch {}
	}
	private tone([at, hertz, length, type = "sine", to]: Tone, volume: number) {
		const audio = this.audio();
		if (!this.on || audio?.state !== "running") return;
		const start = audio.currentTime + at;
		const voice = audio.createOscillator(), gain = audio.createGain();
		voice.type = type;
		voice.frequency.setValueAtTime(hertz, start);
		if (to) voice.frequency.exponentialRampToValueAtTime(to, start + length);
		gain.gain.setValueAtTime(0.0001, start);
		gain.gain.exponentialRampToValueAtTime(volume, start + 0.012);
		gain.gain.exponentialRampToValueAtTime(0.0001, start + length);
		voice.connect(gain).connect(audio.destination);
		voice.start(start);
		voice.stop(start + length + 0.02);
	}
	tick() {
		const now = performance.now();
		// The wheel starts faster than the ear can follow.
		if (now - this.ticked < 38) return;
		this.ticked = now;
		this.tone([0, 1500, 0.022, "square"], 0.035);
	}
	/** The sound of a new event; what happened before the page opened stays silent. */
	hear(game: GameView) {
		const n = game.note?.n ?? 0;
		const news = this.last !== undefined && n > this.last;
		this.last = n;
		if (news && game.note) for (const tone of tunes[game.note.what] ?? []) this.tone(tone, 0.14);
	}
}
export function soundButton(sounds: Sounds) {
	const button = h("button", { type: "button", class: "ghost sound", onclick: () => {
		sounds.set(!sounds.on);
		draw();
	} });
	const draw = () => {
		button.textContent = sounds.on ? "Звук включён" : "Звук выключен";
		button.setAttribute("aria-pressed", String(sounds.on));
	};
	draw();
	return button;
}

// «Поле чудес»: what the Host rules and the pages both know — the wheel, the alphabets and the shape of the
// public game. Nothing here is secret: the word and the closed letters never leave the Host.

export type SectorKind = "points" | "bankrupt" | "zero" | "plus" | "double" | "prize";
export interface Sector {
	kind: SectorKind;
	/** Points for one opened letter. */
	value: number;
	label: string;
}
const points = (value: number): Sector => ({ kind: "points", value, label: String(value) });
const special = (kind: SectorKind, label: string, value = 0): Sector => ({ kind, value, label });
/** The wheel clockwise: 24 equal sectors with the values of the TV wheel. */
export const wheel: readonly Sector[] = [
	points(500), points(750), special("plus", "+"), points(400), points(1000), points(650),
	special("bankrupt", "Б"), points(450), points(800), points(600), special("double", "×2"), points(350),
	points(950), points(500), special("zero", "0"), points(700), points(850), special("prize", "П", 2000),
	points(400), points(650), special("bankrupt", "Б"), points(750), points(600), special("zero", "0"),
];
export const sectorNames: Record<SectorKind, string> = {
	points: "Очки",
	bankrupt: "Банкрот",
	zero: "Ноль",
	plus: "Плюс",
	double: "Удвоение",
	prize: "Приз",
};
/** How long the wheel turns, and how long the super game thinks. */
export const spinMs = 6000;
export const thinkMs = 60_000;

export type Alphabet = "ru" | "en";
export const alphabets: Record<Alphabet, readonly string[]> = {
	ru: [..."АБВГДЕЖЗИЙКЛМНОПРСТУФХЦЧШЩЪЫЬЭЮЯ"],
	en: [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"],
};
/** One letter as the board counts it: upper case, and Ё is the same letter as Е. */
export const fold = (text: string) => text.normalize("NFC").toUpperCase().replaceAll("Ё", "Е");

export type Phase = "setup" | "turn" | "spin" | "letter" | "open" | "box" | "letters" | "think" | "done";
export type RoundKind = "tour" | "final" | "super";
/** A closed letter is "", a gap between words is " ", a hyphen is "-", an opened letter is itself. */
export type Cell = string;

/** What has just happened, for the line under the board and the sounds; `n` grows with every event. */
export interface Note {
	n: number;
	what:
		| "start" | "spin" | "sector" | "letter" | "miss" | "bankrupt" | "zero" | "plus" | "box" | "wrong" | "pass"
		| "win" | "lost" | "score";
	seat?: number;
	letter?: string;
	count?: number;
	points?: number;
	full?: boolean;
}
export interface SeatView {
	name: string;
	avatar?: string | undefined;
	score: number;
	out: boolean;
	/** The organizer's desk answers for this seat: there is no phone behind it, or the desk took over. */
	desk: boolean;
	online: boolean;
}
export interface GameView {
	phase: Phase;
	kind: RoundKind;
	title: string;
	paused: boolean;
	hint: string;
	cells: Cell[];
	alphabet: Alphabet;
	/** Letters named in this round. */
	used: string[];
	seats: SeatView[];
	turn: number;
	/** The move this frame shows; a press sends it back. */
	mark?: string;
	/** The sector of the current move. */
	sector: number | null;
	spin: { n: number; index: number; until: number } | null;
	/** The organizer spins a real wheel and names its sector. */
	real: boolean;
	box: { picked: number | null; full: boolean | null } | null;
	/** Only the word is left: the last player has used the three letters of a lone player. */
	must: boolean;
	/** The super game: how many letters may be named, and when the minute is over. */
	limit: number;
	until: number | null;
	winner: number | null;
	note: Note | null;
	/** Winners of the finished tours of this game. */
	finalists: string[];
	host: { name: string; avatar?: string | undefined };
	/** The OBS scene has a black background instead of a transparent one. */
	solid: boolean;
}
export interface TaskView {
	id: string;
	word: string;
	hint: string;
	/** How many rounds this organizer has already played with it. */
	used: number;
}
/** The organizer's part of the frame. `word` and everything about tasks are for the owner only. */
export interface DeskView {
	owner: boolean;
	setup: {
		kind: RoundKind;
		seats: ({ id: string | null; name: string; online: boolean } | null)[];
		hint: string;
	};
	/** How many are in the hall; an operator gets only the first of a big one. */
	people: number;
	hall: { id: string; name: string; hand: boolean; played: boolean; online: boolean; seat: number }[];
	word?: string;
	/** The organizer's own list; absent while it is the same as in the frame before. */
	tasks?: TaskView[];
	ready?: number;
	log?: { at: number; text: string }[];
	join?: { url: string; site: string; code: string };
	practice?: number;
}
export interface YouView {
	/** The seat of this person, or -1. */
	seat: number;
	hand: boolean;
	name: string;
}

export const roundTitles: Record<RoundKind, string> = { tour: "Тур", final: "Финал", super: "Суперигра" };

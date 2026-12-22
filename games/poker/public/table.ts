// What the pages of the poker table and the organizer's computer agree on.
import type { CameraNews } from "../../../packages/sdk/index.js";

export type Card = `${"2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "T" | "J" | "Q" | "K" | "A"}${"c" | "d" | "h" | "s"}`;
export type Street = "preflop" | "flop" | "turn" | "river";
export interface Deed {
	kind: "fold" | "check" | "call" | "bet" | "raise" | "allin";
	/** The whole bet of the street after it. */
	chips: number;
}
export const chairsAtTable = 8;
/** Chairs are taken around the table, not in a row: five people do not sit on one side of it. */
export const seating: readonly number[] = [0, 4, 2, 6, 1, 5, 3, 7];

export interface Rules {
	stack: number;
	/** Where the blinds begin: an index of `ladder`. */
	from: number;
	/** Minutes of one level; 0: the blinds never grow. */
	level: number;
	/** Seconds for a decision. */
	turn: number;
	/** Minutes during which a player without chips may come back; 0: never. */
	rebuys: number;
	/** Minutes of the break after every five levels; 0: no breaks. */
	break: number;
	/** The next hand begins by itself. */
	auto: boolean;
}
export const usual: Rules = { stack: 10_000, from: 0, level: 15, turn: 30, rebuys: 60, break: 7, auto: true };
/** What the organizer chooses from. */
export const choices = {
	stack: [5_000, 10_000, 20_000, 30_000, 50_000],
	level: [3, 5, 10, 15, 20, 30, 0],
	turn: [15, 20, 30, 45, 60, 90],
	rebuys: [0, 30, 60, 120],
	break: [0, 5, 7, 10, 15],
} as const;
export const ladder: readonly (readonly [small: number, big: number])[] = [
	[50, 100], [75, 150], [100, 200], [150, 300], [200, 400], [300, 600], [400, 800], [600, 1200], [800, 1600],
	[1000, 2000], [1500, 3000], [2000, 4000], [3000, 6000], [4000, 8000], [5000, 10_000], [6000, 12_000], [8000, 16_000], [10_000, 20_000],
];
export const levelsBetweenBreaks = 5;
/** Everybody at the table pays a tenth of the big blind before the cards. */
export const blindsOf = (level: number) => {
	const [small, big] = ladder[Math.max(0, Math.min(level, ladder.length - 1))] as readonly [number, number];
	return { small, big, ante: big / 10 };
};

export interface ChairView {
	name: string;
	avatar?: string | undefined;
	online: boolean;
	stack: number;
	/** Chips in front of the player on this street. */
	bet: number;
	/** In the hand, folded, all-in; `idle` without cards: waits for the next hand or has no chips. */
	state: "in" | "fold" | "allin" | "idle";
	/** Did not answer in time: folds or checks at once until they come back. */
	away: boolean;
	deed: Deed | null;
	/** Open cards. Closed ones are never sent: the page knows only that they exist. */
	cards: Card[] | null;
	combo?: string | undefined;
	won: number;
	/** What happens after the last chip: `asked` waits for the organizer. */
	rebuy: "none" | "open" | "asked" | "over";
	/** The place in the tournament of somebody who is out. */
	place?: number | undefined;
	/** The camera and the microphone of this chair, as the table hears and sees them. */
	video: boolean;
	audio: boolean;
	/** The organizer has taken this camera off the screens. */
	covered?: boolean | undefined;
}
export type Phase = "setup" | "play" | "over";
export interface GameView {
	phase: Phase;
	rules: Rules;
	/** The final order of everybody who has played. */
	places?: { name: string; place: number; wins: number }[] | undefined;
	chairs: (ChairView | null)[];
	hand: number;
	/** Names one decision: a press carries it back. */
	mark: string;
	street: Street | null;
	/** `wait`: somebody has to come back or the organizer has to go on. */
	stage: "bets" | "runout" | "done" | "wait" | "none";
	board: Card[];
	/** The five cards that have won the main pot. */
	best: Card[];
	pots: number[];
	button: number | null;
	small: number | null;
	big: number | null;
	turn: number | null;
	/** When the clock of the turn, the pause between hands or the break runs out. */
	until: number | null;
	/** The whole length of that clock, for the ring. */
	span: number;
	blinds: { level: number; small: number; big: number; ante: number };
	/** The next level and when it comes; the time stands still during a pause. */
	next: { small: number; big: number; at: number | null; left: number } | null;
	/** Until when a player without chips may come back. */
	rebuys: { open: boolean; at: number | null; left: number };
	pause: "organizer" | "break" | "restart" | "empty" | null;
	winner: number | null;
	/** Players may take a free chair without asking. */
	free: boolean;
	host: { name: string; avatar?: string | undefined; video: boolean; audio: boolean };
	/** Players and the room can show their cameras here. */
	cameras: boolean;
	/** A message for everybody, such as «Ждём докупов». */
	note: string;
	practice: boolean;
}
export interface YouView {
	name: string;
	/** The chair, or -1 in the hall. */
	seat: number;
	hand: boolean;
	cards: Card[];
	combo: string;
	turn: { check: boolean; call: number; raise: { min: number; max: number } | null; pot: number; toCall: number } | null;
	/** The hand is over and these cards are still closed. */
	canShow: boolean;
}
export interface HallPerson {
	id: string;
	name: string;
	avatar?: string | undefined;
	hand: boolean;
	seat: number;
	you?: boolean | undefined;
}
export interface DeskView {
	owner: boolean;
	people: number;
	hall: HallPerson[];
	scene: { solid: boolean; cards: boolean; voices: boolean };
	join?: { url: string; site: string; code: string } | undefined;
}
export interface Frame {
	now?: number;
	game?: GameView;
	you?: YouView | null;
	desk?: DeskView;
	join?: { site: string; code: string };
	scene?: { solid: boolean; cards: boolean; voices: boolean };
	/** Cards for the scene when the organizer shows them to the audience. */
	holes?: (Card[] | null)[];
	/** What has happened at the table, sent when there is something new. */
	log?: { at: number; text: string }[];
	camera?: CameraNews;
}
/** The organizer's own picture has the place after the chairs. */
export const hostSlot = chairsAtTable;
export const cameraSlots = chairsAtTable + 1;

export const streetNames: Record<Street, string> = { preflop: "Префлоп", flop: "Флоп", turn: "Тёрн", river: "Ривер" };
export const chips = (n: number) => n.toLocaleString("ru-RU");
/** The chips of a deed lie in front of the player: the word is enough. */
export const deedNames: Record<Deed["kind"], string> = { fold: "Фолд", check: "Чек", call: "Колл", bet: "Бет", raise: "Рейз", allin: "Ва-банк" };
/** «05:07», «1:12:30». */
export function clockText(ms: number): string {
	const s = Math.max(0, Math.ceil(ms / 1000));
	const two = (n: number) => String(n).padStart(2, "0");
	const hours = Math.floor(s / 3600);
	return hours ? `${hours}:${two(Math.floor((s % 3600) / 60))}:${two(s % 60)}` : `${two(Math.floor(s / 60))}:${two(s % 60)}`;
}

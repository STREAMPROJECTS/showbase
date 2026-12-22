// «Своя игра»: the data shared by the Host rules and the browser pages (types only, no runtime code).

import type { Rules, Times } from "./public/rules.js";

export type MediaKind = "image" | "audio" | "video";
export type Placement = "screen" | "replic" | "background";

/** One piece of question or answer content as it lives in an imported pack. */
export type PackItem =
	| { kind: "text"; text: string; placement?: Placement | undefined }
	| {
			kind: MediaKind;
			/** sha256 of the file in the Host media store. */
			media: string;
			placement?: Placement | undefined;
			/** Milliseconds, when the pack says how long it plays. */
			duration?: number | undefined;
	  };

export type QuestionType =
	| "simple"
	| "stake"
	| "stakeAll"
	| "secret"
	| "secretPublicPrice"
	| "secretNoQuestion"
	| "noRisk"
	| "forAll";

export interface PriceSet {
	min: number;
	max: number;
	step: number;
}

export interface PackQuestion {
	price: number;
	type: QuestionType;
	/** A secret question may carry its own theme. */
	theme?: string | undefined;
	/** A secret question's price: fixed (min = max) or picked by the receiver. */
	priceSet?: PriceSet | undefined;
	selection?: "any" | "exceptCurrent" | undefined;
	content: PackItem[];
	answer: PackItem[];
	right: string[];
	wrong: string[];
	comment?: string | undefined;
}

export interface PackTheme {
	name: string;
	comment?: string | undefined;
	questions: PackQuestion[];
}

export interface PackRound {
	name: string;
	final: boolean;
	themes: PackTheme[];
}

export interface PackMedia {
	kind: MediaKind;
	mime: string;
	bytes: number;
}

/** A pack in the Host library, unpacked for the original SIGame engine. */
export interface StoredPack {
	id: string;
	name: string;
	authors: string[];
	date?: string | undefined;
	publisher?: string | undefined;
	rounds: number;
	questions: number;
	bytes: number;
	/** Archive path of a media file ("Images/cat.jpg") → sha256 of the file in the media store. */
	files: Record<string, string>;
	media: Record<string, PackMedia>;
	/** How many files the questions name and the archive did not give. */
	missing?: number | undefined;
	/** Where the pack came from, shown in the library. */
	source?: { kind: "demo" | "upload" | "editor" | "storage"; url?: string } | undefined;
}

export interface PackSummary {
	id: string;
	name: string;
	authors: string[];
	rounds: number;
	questions: number;
	bytes: number;
	media: number;
	missing?: number | undefined;
}

/** A person at the table, as the original web client expects it. */
export interface PersonInfo {
	IsOnline: boolean;
	Name: string;
	Role: "Showman" | "Player" | "Viewer";
}

/** One engine message for one person (SIGame protocol: lines of a command, "@" is the game). */
export interface EngineMessage {
	IsSystem: boolean;
	Sender: string;
	Text: string;
}

export interface LobbyView {
	running: boolean;
	/** The number of the running game. A program before 1.0 does not name it. */
	game?: string | null;
	ready: boolean;
	pack: { name: string; authors: string[] } | null;
	notice: string | null;
	/** The rest is for the organizer's pages. */
	packId?: string;
	players?: number;
	name?: string;
	rules?: Rules;
	time?: Times;
	stage?: { stage: string; name: string; current: number; total: number } | null;
	persons?: PersonInfo[];
	/** Players already on the table page before the game starts. */
	waiting?: string[];
	/** A rehearsal: this many computer players take empty seats. */
	practice?: number;
	packs?: (PackSummary & { source: string })[];
	busy?: string | null;
	/** Only for the organizer's own computer: pictures of the chosen pack that have no light copy yet. */
	heavy?: string[];
	engine?: boolean;
	join?: { url: string; site: string; code: string };
	showman?: string;
}

export interface SeatView {
	/** "Success" or why the engine did not seat the person (JoinGame2Result of the web client). */
	result: string;
	name: string;
	role: "Showman" | "Player" | "Viewer";
	gameId: number;
	view: "table" | "overlay";
}

export interface StorageView {
	id: string;
	name: string;
	authors: string[];
	publisher?: string | undefined;
	tags: string[];
	age?: string | undefined;
	difficulty: number;
	questions: number;
	/** Rounds with their theme names, as the original card's «Раунды и темы». */
	rounds: { name: string; themes: string[] }[];
	bytes: number;
	created: string;
	downloads: number;
	language: string;
	media: string[];
	/** Items by kind (text, image, audio, video, html), as «Контент». */
	content: Record<string, number>;
}

/** One frame of the room app. */
export interface AppFrame {
	/** This seat belongs to another Showbase account: the page starts a seat of its own. */
	seatTaken?: boolean;
	type: "app";
	now?: number;
	lobby?: LobbyView;
	seat?: SeatView;
	si?: EngineMessage[];
	/** Media addresses in `si` → their type, for the page to load them. */
	mime?: Record<string, string>;
	persons?: PersonInfo[];
	/** The game ended for this person: the reason to show. */
	closed?: string;
	/** With `closed`: the organizer sent this person away, the game itself goes on. */
	removed?: boolean;
	storage?: StorageView[];
	draft?: { pack: string; draft: unknown };
	ack?: string;
	ok?: boolean;
	code?: string;
	message?: string;
	token?: string;
	media?: {
		id: string;
		offset?: number;
		total?: number;
		mime?: string;
		data?: string;
		error?: string;
	};
}

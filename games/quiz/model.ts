// «Своя кнопка»: the data shared by the Host rules and the browser pages (types only, no runtime code).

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

export interface Pack {
	id: string;
	name: string;
	authors: string[];
	date?: string | undefined;
	publisher?: string | undefined;
	rounds: PackRound[];
	media: Record<string, PackMedia>;
}

export type Mode = "classic" | "hall" | "blitz";

export interface Settings {
	mode: Mode;
	/** Wrong answers cost the price at the table. */
	penalty: boolean;
	/** Wrong answers cost the price in «Весь чат». */
	hallPenalty: boolean;
	/** Pressing before the button opens locks the player for a second. */
	falseStart: boolean;
	/** Pictures and sound of a question also go to the players' phones. */
	phones: boolean;
	/** Seconds to type an answer at the table. */
	answerSeconds: number;
	/** Seconds to answer in «Весь чат». */
	hallSeconds: number;
}

export type Phase =
	| "lobby"
	| "intro"
	| "board"
	| "special"
	| "bidding"
	| "giving"
	| "pricing"
	| "staking"
	| "removing"
	| "reading"
	| "buzz"
	| "answering"
	| "judging"
	| "writing"
	| "review"
	| "reveal"
	| "end";

// ---------- what the pages receive ----------

export type ItemView =
	| { kind: "text"; text: string; placement?: Placement | undefined }
	| {
			kind: MediaKind;
			id: string;
			mime: string;
			bytes: number;
			placement?: Placement | undefined;
			/** False when this screen does not get the file (it plays on the stream). */
			available: boolean;
	  };

export interface PlayerView {
	id: string;
	name: string;
	avatar: string;
	score: number;
	online: boolean;
	seated: boolean;
}

export interface ResultView {
	player: string;
	name: string;
	right: boolean;
	delta: number;
	text?: string | undefined;
	stake?: number | undefined;
}

export interface CellView {
	price: number;
	/** open: can be chosen; played: already asked; empty: nothing in the pack. */
	state: "open" | "played" | "empty";
}

export interface ThemeView {
	name: string;
	removed?: boolean | undefined;
	cells: CellView[];
}

export interface RoundView {
	index: number;
	count: number;
	name: string;
	final: boolean;
	themes: ThemeView[];
}

export interface BidView {
	stake: number;
	nominal: number;
	leader?: string | undefined;
	turn?: string | undefined;
	passed: string[];
	allIn: boolean;
	opened: boolean;
}

export interface QuestionView {
	key: string;
	theme: string;
	price: number;
	type: QuestionType;
	/** The type the pack gave, when the mode plays it as something simpler. */
	original: QuestionType;
	content?: ItemView[] | undefined;
	answerer?: string | undefined;
	alone?: string | undefined;
	attempted: string[];
	results: ResultView[];
	bid?: BidView | undefined;
	giver?: string | undefined;
	receiver?: string | undefined;
	priceSet?: PriceSet | undefined;
	selection?: "any" | "exceptCurrent" | undefined;
	participants: number;
	/** At the table: who has made a hidden stake (not how much). Counts travel in AppFrame.progress. */
	staked: string[];
	/** Shown in the reveal phase only. */
	reveal?: { right: string[]; answer: ItemView[] } | undefined;
	/** Final round: whose turn it is to remove a theme. */
	remover?: string | undefined;
}

export interface PublicView {
	phase: Phase;
	mode: Mode;
	paused: boolean;
	deadline?: number | undefined;
	/** When the deadline was set, for a countdown bar. */
	since?: number | undefined;
	settings: Settings;
	pack?: { name: string; authors: string[] } | undefined;
	round?: RoundView | undefined;
	/** Classic and blitz: the players at the table. «Весь чат»: the top ten. */
	table: PlayerView[];
	/** Joined players (names only, first forty) for the lobby and the stream scene. */
	lobby: { names: string[]; total: number };
	audience: number;
	chooser?: string | undefined;
	question?: QuestionView | undefined;
	winners?: string[] | undefined;
	played: number;
	/** The showman: the organizer's signed-in name and picture. */
	host?: { name: string; avatar: string } | undefined;
}

export interface MeView {
	id: string;
	name: string;
	score: number;
	seated: boolean;
	rank?: number | undefined;
	/** Your own typed answer for the current question. */
	answer?: string | undefined;
	/** Your own hidden stake. */
	stake?: number | undefined;
	lockedUntil?: number | undefined;
	/** «Весь чат»: your verdict once the question is closed. */
	right?: boolean | undefined;
	/** «Весь чат»: points this question brought you. */
	delta?: number | undefined;
}

export interface AnswerView {
	player: string;
	name: string;
	text: string;
	hint: boolean;
	verdict?: boolean | undefined;
	stake?: number | undefined;
}

export interface GroupView {
	key: string;
	text: string;
	count: number;
	hint: boolean;
	verdict?: boolean | undefined;
}

export interface PackSummary {
	id: string;
	name: string;
	authors: string[];
	rounds: number;
	questions: number;
	bytes: number;
	media: number;
}

export interface OwnerView {
	right: string[];
	wrong: string[];
	comment?: string | undefined;
	answer: ItemView[];
	/** Content of the chosen question before it is shown. */
	content: ItemView[];
	/** The answer being typed or waiting for a verdict at the table. */
	typed?: string | undefined;
	hint?: boolean | undefined;
	answers: AnswerView[];
	groups: GroupView[];
	silent: number;
	stakes: Record<string, number>;
	players: PlayerView[];
	playersTotal: number;
	packs: PackSummary[];
	packId: string;
	rounds: string[];
	/** The kind of each question on the current board, so the showman knows the surprises. */
	board: QuestionType[][];
}

/** One frame of the room app. */
export interface AppFrame {
	type: "app";
	now?: number;
	view?: PublicView;
	me?: MeView | null;
	owner?: OwnerView;
	join?: { url: string; site: string; code: string };
	/** Live counters, sent apart from the view so a busy question does not resend the whole screen. */
	progress?: { submitted: number; staked: number };
	ack?: string;
	ok?: boolean;
	code?: string;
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

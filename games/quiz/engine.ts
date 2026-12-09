// «Своя кнопка» rules. Pure functions of (state, command, clock, random, pack): no I/O, no timers.
// The Host adapter persists every result before it answers and schedules the single deadline.
import { matches, normalize } from "./match.js";
import type {
	AnswerView,
	GroupView,
	ItemView,
	MeView,
	Mode,
	OwnerView,
	Pack,
	PackItem,
	PackQuestion,
	PackSummary,
	Phase,
	PlayerView,
	PriceSet,
	PublicView,
	QuestionType,
	ResultView,
	Settings,
} from "./model.js";

export class QuizError extends Error {
	constructor(readonly code: string) {
		super(code);
	}
}
function fail(code: string): never {
	throw new QuizError(code);
}

export interface Player {
	name: string;
	avatar: string;
	score: number;
	seated: boolean;
	joined: number;
	ticket?: string | undefined;
}

export interface Result {
	player: string;
	right: boolean;
	delta: number;
	text?: string | undefined;
	stake?: number | undefined;
}

export interface Bid {
	order: string[];
	turn: number;
	stake: number;
	leader?: string | undefined;
	passed: string[];
	allIn: boolean;
	opened: boolean;
}

export interface Question {
	key: string;
	round: number;
	theme: number;
	index: number;
	type: QuestionType;
	original: QuestionType;
	nominal: number;
	price: number;
	themeName: string;
	final: boolean;
	shown: boolean;
	readEnd?: number | undefined;
	answerer?: string | undefined;
	alone?: string | undefined;
	attempted: string[];
	locked: Record<string, number>;
	typed?: string | undefined;
	results: Result[];
	bid?: Bid | undefined;
	giver?: string | undefined;
	receiver?: string | undefined;
	priceSet?: PriceSet | undefined;
	selection?: "any" | "exceptCurrent" | undefined;
	/** Who writes an answer (forAll, stakeAll, final, «Весь чат»). Empty in «Весь чат»: everyone may. */
	participants: string[];
	answers: Record<string, string>;
	stakes: Record<string, number>;
	verdicts: Record<string, boolean>;
	deltas: Record<string, number>;
	groups: Record<string, boolean>;
}

export interface State {
	v: 1;
	created: number;
	game: number;
	phase: Phase;
	settings: Settings;
	packId: string;
	players: Record<string, Player>;
	/** Seat order at the table. */
	order: string[];
	chooser?: string | undefined;
	round: number;
	played: string[];
	removed: number[];
	remover?: { order: string[]; turn: number } | undefined;
	question?: Question | undefined;
	deadline?: number | undefined;
	since?: number | undefined;
	paused?: { remaining?: number | undefined } | undefined;
	asked: number;
	startedAt?: number | undefined;
	finishedAt?: number | undefined;
	winners?: string[] | undefined;
}

export interface Ctx {
	now: number;
	/** A random integer in [0, n). */
	random: (n: number) => number;
	pack: Pack;
}

export interface Actor {
	id: string;
	role: "owner" | "admin" | "player" | "spectator" | "overlay";
}

export const seats = 8;
const read = { min: 2000, max: 10000, perChar: 50 };
const times = {
	intro: 5000,
	special: 3000,
	choose: 30000,
	bid: 30000,
	give: 30000,
	price: 20000,
	stake: 30000,
	remove: 30000,
	buzz: 10000,
	blitzBuzz: 7000,
	blitzAnswer: 10000,
	blitzReveal: 6000,
	write: 30000,
	final: 45000,
	falseStart: 1000,
};

export const defaultSettings: Settings = {
	mode: "classic",
	penalty: true,
	hallPenalty: false,
	falseStart: true,
	phones: true,
	answerSeconds: 20,
	hallSeconds: 25,
};

export function initialState(now: number, packId = "demo"): State {
	return {
		v: 1,
		created: now,
		game: 0,
		phase: "lobby",
		settings: { ...defaultSettings },
		packId,
		players: {},
		order: [],
		round: -1,
		played: [],
		removed: [],
		asked: 0,
	};
}

/** A question can be asked: it has a price and something to show (or it is a gift). */
export function playable(q: PackQuestion | undefined) {
	if (!q || q.price < 0) return false;
	if (q.type === "secretNoQuestion") return true;
	return q.content.length > 0;
}

export function summary(pack: Pack, bytes = 0): PackSummary {
	return {
		id: pack.id,
		name: pack.name,
		authors: pack.authors,
		rounds: pack.rounds.length,
		questions: pack.rounds.reduce(
			(n, r) =>
				n +
				r.themes.reduce((m, t) => m + t.questions.filter(playable).length, 0),
			0,
		),
		bytes,
		media: Object.keys(pack.media).length,
	};
}

// ---------- helpers ----------

const seated = (s: State) => s.order.filter((id) => s.players[id]?.seated);
const score = (s: State, id: string | undefined) =>
	id ? (s.players[id]?.score ?? 0) : 0;
const table = (s: State) => s.settings.mode !== "hall";
const blitz = (s: State) => s.settings.mode === "blitz";
const showman = (a: Actor) => a.role === "owner" || a.role === "admin";
const qkey = (round: number, theme: number, index: number) =>
	`${round}:${theme}:${index}`;

function setDeadline(s: State, ctx: Ctx, ms: number | undefined) {
	if (ms === undefined) {
		s.deadline = undefined;
		s.since = undefined;
	} else {
		s.deadline = ctx.now + ms;
		s.since = ctx.now;
	}
	if (s.paused) s.paused = { remaining: ms };
}

function shuffleTies(ids: string[], s: State, ctx: Ctx) {
	// Lowest score first; equal scores in random order.
	const keyed = ids.map((id) => ({
		id,
		score: score(s, id),
		roll: ctx.random(1_000_000),
	}));
	keyed.sort((a, b) => a.score - b.score || a.roll - b.roll);
	return keyed.map((k) => k.id);
}

function lowest(s: State, ctx: Ctx) {
	return shuffleTies(seated(s), s, ctx)[0];
}

function readingTime(items: readonly PackItem[]) {
	let chars = 0;
	let media = 0;
	for (const item of items) {
		if (item.kind === "text") chars += item.text.length;
		else if (item.kind === "image") media = Math.max(media, 4000);
		else
			media = Math.max(
				media,
				item.duration ?? (item.kind === "audio" ? 12000 : 15000),
			);
	}
	const text = chars
		? Math.min(read.max, Math.max(read.min, chars * read.perChar))
		: 0;
	return Math.min(60000, Math.max(read.min, text + media));
}

function packQuestion(ctx: Ctx, round: number, theme: number, index: number) {
	return ctx.pack.rounds[round]?.themes[theme]?.questions[index];
}

function openCells(s: State, ctx: Ctx) {
	const round = ctx.pack.rounds[s.round];
	const cells: [number, number][] = [];
	for (const [ti, t] of (round?.themes ?? []).entries())
		for (const [qi, q] of t.questions.entries())
			if (playable(q) && !s.played.includes(qkey(s.round, ti, qi)))
				cells.push([ti, qi]);
	return cells;
}

// ---------- game flow ----------

function beginRound(s: State, ctx: Ctx, index: number): void {
	s.question = undefined;
	s.remover = undefined;
	s.played = [];
	s.removed = [];
	let i = index;
	while (i < ctx.pack.rounds.length) {
		const r = ctx.pack.rounds[i];
		if (r?.themes.some((t) => t.questions.some(playable))) break;
		i++;
	}
	if (i >= ctx.pack.rounds.length) {
		finish(s, ctx);
		return;
	}
	s.round = i;
	s.phase = "intro";
	if (table(s)) s.chooser = lowest(s, ctx);
	else s.chooser = undefined;
	setDeadline(s, ctx, blitz(s) ? 4000 : times.intro);
}

function afterIntro(s: State, ctx: Ctx): void {
	if (ctx.pack.rounds[s.round]?.final) {
		beginFinal(s, ctx);
		return;
	}
	toBoard(s, ctx);
}

function toBoard(s: State, ctx: Ctx): void {
	s.question = undefined;
	const cells = openCells(s, ctx);
	if (!cells.length) {
		beginRound(s, ctx, s.round + 1);
		return;
	}
	if (blitz(s)) {
		const [theme, index] = cells[0] as [number, number];
		pick(s, ctx, theme, index);
		return;
	}
	s.phase = "board";
	if (table(s) && (!s.chooser || !s.players[s.chooser]?.seated))
		s.chooser = lowest(s, ctx);
	setDeadline(s, ctx, table(s) && s.chooser ? times.choose : undefined);
}

function effectiveType(s: State, q: PackQuestion): QuestionType {
	const mode: Mode = s.settings.mode;
	if (mode === "hall") return q.type === "noRisk" ? "noRisk" : "simple";
	if (mode === "blitz") return q.type === "forAll" ? "forAll" : "simple";
	if (q.type === "stakeAll" && !seated(s).some((id) => score(s, id) > 0))
		return "simple";
	if (
		(q.type === "stake" ||
			q.type === "noRisk" ||
			q.type.startsWith("secret")) &&
		!s.chooser
	)
		return "simple";
	return q.type;
}

function pick(s: State, ctx: Ctx, theme: number, index: number): void {
	const source = packQuestion(ctx, s.round, theme, index);
	const key = qkey(s.round, theme, index);
	if (!playable(source) || s.played.includes(key)) fail("CELL_CLOSED");
	const pq = source as PackQuestion;
	s.played.push(key);
	let type = effectiveType(s, pq);
	// A gift without a question has nothing to show outside the classic table.
	if (
		pq.type === "secretNoQuestion" &&
		type !== "secretNoQuestion" &&
		!pq.content.length
	) {
		toBoard(s, ctx);
		return;
	}
	if (type === "secretNoQuestion" && seated(s).length < 1) type = "simple";
	s.asked++;
	s.question = {
		key,
		round: s.round,
		theme,
		index,
		type,
		original: pq.type,
		nominal: pq.price,
		price: pq.price,
		themeName:
			(type.startsWith("secret") && pq.theme) ||
			ctx.pack.rounds[s.round]?.themes[theme]?.name ||
			"",
		final: false,
		shown: false,
		attempted: [],
		locked: {},
		results: [],
		priceSet: type.startsWith("secret") ? pq.priceSet : undefined,
		selection: type.startsWith("secret")
			? (pq.selection ?? "exceptCurrent")
			: undefined,
		participants: [],
		answers: {},
		stakes: {},
		verdicts: {},
		deltas: {},
		groups: {},
	};
	if (type !== "simple") {
		s.phase = "special";
		setDeadline(s, ctx, blitz(s) ? 2000 : times.special);
		return;
	}
	startQuestion(s, ctx);
}

function startQuestion(s: State, ctx: Ctx): void {
	const q = s.question as Question;
	switch (q.type) {
		case "stake":
			beginBidding(s, ctx);
			return;
		case "secret":
		case "secretPublicPrice":
		case "secretNoQuestion":
			q.giver = s.chooser;
			s.phase = "giving";
			setDeadline(s, ctx, times.give);
			return;
		case "stakeAll":
			q.participants = seated(s).filter((id) => score(s, id) > 0);
			s.phase = "staking";
			setDeadline(s, ctx, times.stake);
			return;
		case "noRisk":
			if (table(s)) q.alone = s.chooser;
			show(s, ctx);
			return;
		default:
			show(s, ctx);
			return;
	}
}

/** Shows the question: writing for everyone, or reading before the button / a lone answer. */
function show(s: State, ctx: Ctx): void {
	const q = s.question as Question;
	const pq = packQuestion(ctx, q.round, q.theme, q.index) as PackQuestion;
	q.shown = true;
	const reading = readingTime(pq.content);
	if (writes(s, q)) {
		if (!q.participants.length && table(s)) q.participants = seated(s);
		s.phase = "writing";
		const seconds = q.final
			? times.final
			: s.settings.mode === "hall"
				? s.settings.hallSeconds * 1000
				: blitz(s)
					? times.blitzAnswer
					: times.write;
		q.readEnd = ctx.now + reading;
		setDeadline(s, ctx, reading + seconds);
		return;
	}
	s.phase = "reading";
	q.readEnd = ctx.now + reading;
	setDeadline(s, ctx, reading);
}

const writes = (s: State, q: Question) =>
	s.settings.mode === "hall" ||
	q.final ||
	q.type === "forAll" ||
	q.type === "stakeAll";

function afterReading(s: State, ctx: Ctx): void {
	const q = s.question as Question;
	if (q.alone) {
		q.answerer = q.alone;
		s.phase = "answering";
		setDeadline(s, ctx, answerTime(s));
		return;
	}
	openButton(s, ctx);
}

function openButton(s: State, ctx: Ctx): void {
	s.phase = "buzz";
	const q = s.question as Question;
	q.answerer = undefined;
	q.typed = undefined;
	setDeadline(s, ctx, blitz(s) ? times.blitzBuzz : times.buzz);
}

const answerTime = (s: State) =>
	blitz(s) ? times.blitzAnswer : s.settings.answerSeconds * 1000;

function eligible(s: State, q: Question) {
	return seated(s).filter((id) => !q.attempted.includes(id));
}

function press(s: State, ctx: Ctx, id: string): void {
	const q = s.question;
	if (!q || q.alone || !table(s) || writes(s, q)) fail("NOT_NOW");
	if (s.phase !== "reading" && s.phase !== "buzz") fail("NOT_NOW");
	if (!s.players[id]?.seated) fail("NOT_SEATED");
	if (q.attempted.includes(id)) fail("ALREADY_TRIED");
	if (s.phase === "reading") {
		if (!s.settings.falseStart) {
			grant(s, ctx, id);
			return;
		}
		// Too early: the button locks for a second after it opens.
		q.locked[id] = (q.readEnd ?? ctx.now) + times.falseStart;
		return;
	}
	if ((q.locked[id] ?? 0) > ctx.now) fail("LOCKED");
	grant(s, ctx, id);
}

/** The end of reading moved (the showman opened the button early, a pause ended): early presses move with it. */
function moveReading(q: Question, readEnd: number) {
	const shift = readEnd - (q.readEnd ?? readEnd);
	for (const [pid, until] of Object.entries(q.locked))
		q.locked[pid] = until + shift;
	q.readEnd = readEnd;
}

function grant(s: State, ctx: Ctx, id: string): void {
	const q = s.question as Question;
	q.answerer = id;
	q.typed = undefined;
	s.phase = "answering";
	setDeadline(s, ctx, answerTime(s));
}

function typedAnswer(s: State, ctx: Ctx, id: string, text: string): void {
	const q = s.question;
	if (!q) fail("NOT_NOW");
	if (s.phase === "writing") {
		if (s.settings.mode === "hall" && !q.final) {
			if (!s.players[id]) fail("NOT_NOW");
		} else if (!q.participants.includes(id)) fail("NOT_PLAYING");
		q.answers[id] = text;
		if (table(s) && q.participants.every((p) => q.answers[p] !== undefined))
			toReview(s, ctx);
		return;
	}
	if (
		(s.phase === "answering" || (s.phase === "reading" && q.alone)) &&
		(q.answerer === id || q.alone === id)
	) {
		q.answerer = id;
		q.typed = text;
		if (blitz(s)) {
			verdict(s, ctx, id, matches(text, rightOf(ctx, q)));
			return;
		}
		s.phase = "judging";
		setDeadline(s, ctx, undefined);
		return;
	}
	fail("NOT_NOW");
}

function singleDelta(s: State, q: Question, right: boolean) {
	if (q.type === "noRisk") return right ? q.price * 2 : 0;
	if (q.alone) return right ? q.price : -q.price;
	return right ? q.price : s.settings.penalty ? -q.price : 0;
}

const rightOf = (ctx: Ctx, q: Question) =>
	packQuestion(ctx, q.round, q.theme, q.index)?.right ?? [];

/** A verdict on the one answer at the table (button, stake, secret, no-risk). */
function verdict(s: State, ctx: Ctx, id: string, right: boolean): void {
	const q = s.question as Question;
	const player = s.players[id];
	if (!player) fail("NOT_NOW");
	const delta = singleDelta(s, q, right);
	player.score += delta;
	q.results.push({ player: id, right, delta, text: q.typed });
	q.typed = undefined;
	q.answerer = undefined;
	if (right) {
		if (table(s)) s.chooser = id;
		reveal(s, ctx);
		return;
	}
	q.attempted.push(id);
	if (!q.alone && eligible(s, q).length) {
		openButton(s, ctx);
		return;
	}
	reveal(s, ctx);
}

function reveal(s: State, ctx: Ctx): void {
	s.phase = "reveal";
	const q = s.question;
	if (q) {
		q.answerer = undefined;
		q.shown = q.shown || q.type !== "secretNoQuestion";
	}
	setDeadline(s, ctx, blitz(s) ? times.blitzReveal : undefined);
}

function afterReveal(s: State, ctx: Ctx): void {
	if (s.question?.final) {
		finish(s, ctx);
		return;
	}
	toBoard(s, ctx);
}

// ----- stakes -----

function beginBidding(s: State, ctx: Ctx): void {
	const q = s.question as Question;
	const chooser = s.chooser as string;
	const others = shuffleTies(
		seated(s).filter((id) => id !== chooser),
		s,
		ctx,
	);
	q.bid = {
		order: [chooser, ...others],
		turn: 0,
		stake: 0,
		passed: [],
		allIn: false,
		opened: false,
	};
	s.phase = "bidding";
	setDeadline(s, ctx, times.bid);
}

function canBeat(s: State, bid: Bid, id: string) {
	if (bid.passed.includes(id) || bid.leader === id) return false;
	return score(s, id) > bid.stake;
}

function nextBidder(s: State, ctx: Ctx): void {
	const q = s.question as Question;
	const bid = q.bid as Bid;
	for (let step = 1; step <= bid.order.length; step++) {
		const at = (bid.turn + step) % bid.order.length;
		const id = bid.order[at] as string;
		if (id === bid.leader || bid.passed.includes(id)) continue;
		if (!canBeat(s, bid, id)) {
			bid.passed.push(id);
			continue;
		}
		bid.turn = at;
		setDeadline(s, ctx, times.bid);
		return;
	}
	// Everyone else passed: the leader plays alone for the stake.
	q.alone = bid.leader;
	q.price = bid.stake;
	show(s, ctx);
}

function placeBid(
	s: State,
	ctx: Ctx,
	id: string,
	kind: string,
	value: number | undefined,
): void {
	const q = s.question;
	const bid = q?.bid;
	if (!q || !bid || s.phase !== "bidding") fail("NOT_NOW");
	if (bid.order[bid.turn] !== id) fail("NOT_YOUR_TURN");
	const mine = score(s, id);
	if (!bid.opened) {
		if (kind === "nominal") bid.stake = q.nominal;
		else if (kind === "raise") {
			if (value === undefined || value <= q.nominal || value > mine)
				fail("BAD_STAKE");
			bid.stake = value;
		} else if (kind === "allin") {
			if (mine > q.nominal) {
				bid.stake = mine;
				bid.allIn = true;
			} else bid.stake = q.nominal;
		} else fail("BAD_STAKE");
		bid.opened = true;
		bid.leader = id;
		nextBidder(s, ctx);
		return;
	}
	if (kind === "pass") bid.passed.push(id);
	else if (kind === "raise") {
		if (bid.allIn || value === undefined || value <= bid.stake || value > mine)
			fail("BAD_STAKE");
		bid.stake = value;
		bid.leader = id;
	} else if (kind === "allin") {
		if (mine <= bid.stake) fail("BAD_STAKE");
		bid.stake = mine;
		bid.allIn = true;
		bid.leader = id;
	} else fail("BAD_STAKE");
	nextBidder(s, ctx);
}

// ----- secrets -----

function receivers(s: State, q: Question) {
	const all = seated(s);
	if (q.selection === "exceptCurrent") {
		const others = all.filter((id) => id !== q.giver);
		return others.length ? others : all;
	}
	return all;
}

function give(s: State, ctx: Ctx, to: string): void {
	const q = s.question;
	if (!q || s.phase !== "giving") fail("NOT_NOW");
	if (!receivers(s, q).includes(to)) fail("BAD_PLAYER");
	q.receiver = to;
	const set = q.priceSet;
	if (set && set.max > set.min) {
		s.phase = "pricing";
		setDeadline(s, ctx, times.price);
		return;
	}
	setPrice(s, ctx, set?.min ?? q.nominal);
}

export function priceChoices(set: PriceSet) {
	if (set.max <= set.min) return [set.min];
	if (set.step <= 0 || set.step >= set.max - set.min) return [set.min, set.max];
	const out: number[] = [];
	for (let v = set.min; v <= set.max && out.length < 50; v += set.step)
		out.push(v);
	if (out[out.length - 1] !== set.max && out.length < 50) out.push(set.max);
	return out;
}

function setPrice(s: State, ctx: Ctx, value: number): void {
	const q = s.question as Question;
	q.price = value;
	const receiver = q.receiver as string;
	if (q.type === "secretNoQuestion") {
		const player = s.players[receiver];
		if (player) player.score += value;
		q.results.push({ player: receiver, right: true, delta: value });
		s.chooser = receiver;
		reveal(s, ctx);
		return;
	}
	q.alone = receiver;
	show(s, ctx);
}

// ----- final round -----

function beginFinal(s: State, ctx: Ctx): void {
	const pool = table(s) ? seated(s) : Object.keys(s.players);
	const players = pool.filter((id) => score(s, id) > 0);
	const round = ctx.pack.rounds[s.round];
	const themes = (round?.themes ?? [])
		.map((t, i) => ({ t, i }))
		.filter(({ t }) => t.questions.some(playable))
		.map(({ i }) => i);
	if (!players.length || !themes.length) {
		finish(s, ctx);
		return;
	}
	s.removed = (round?.themes ?? [])
		.map((_, i) => i)
		.filter((i) => !themes.includes(i));
	if (themes.length === 1) {
		finalQuestion(s, ctx, players);
		return;
	}
	s.phase = "removing";
	// «Весь чат»: the showman removes themes; at the table the players do, lowest score first.
	s.remover = table(s)
		? { order: shuffleTies(players, s, ctx), turn: 0 }
		: { order: [], turn: 0 };
	setDeadline(s, ctx, table(s) ? times.remove : undefined);
}

function removeTheme(s: State, ctx: Ctx, theme: number): void {
	const round = ctx.pack.rounds[s.round];
	if (s.phase !== "removing" || !round) fail("NOT_NOW");
	const left = round.themes
		.map((_, i) => i)
		.filter((i) => !s.removed.includes(i));
	if (!left.includes(theme)) fail("BAD_THEME");
	s.removed.push(theme);
	if (left.length - 1 <= 1) {
		const pool = table(s) ? seated(s) : Object.keys(s.players);
		finalQuestion(
			s,
			ctx,
			pool.filter((id) => score(s, id) > 0),
		);
		return;
	}
	const remover = s.remover;
	if (remover?.order.length)
		remover.turn = (remover.turn + 1) % remover.order.length;
	setDeadline(s, ctx, table(s) ? times.remove : undefined);
}

function finalQuestion(s: State, ctx: Ctx, players: string[]): void {
	const round = ctx.pack.rounds[s.round];
	const theme = (round?.themes ?? []).findIndex(
		(t, i) => !s.removed.includes(i) && t.questions.some(playable),
	);
	const index = round?.themes[theme]?.questions.findIndex(playable) ?? -1;
	const pq = packQuestion(ctx, s.round, theme, index);
	if (!pq) {
		finish(s, ctx);
		return;
	}
	s.remover = undefined;
	s.asked++;
	s.played.push(qkey(s.round, theme, index));
	s.question = {
		key: qkey(s.round, theme, index),
		round: s.round,
		theme,
		index,
		type: "stakeAll",
		original: pq.type,
		nominal: pq.price,
		price: pq.price,
		themeName: round?.themes[theme]?.name ?? "",
		final: true,
		shown: false,
		attempted: [],
		locked: {},
		results: [],
		participants: players,
		answers: {},
		stakes: {},
		verdicts: {},
		deltas: {},
		groups: {},
	};
	s.phase = "staking";
	setDeadline(s, ctx, times.stake);
}

function placeStake(s: State, ctx: Ctx, id: string, value: number): void {
	const q = s.question;
	if (!q || s.phase !== "staking") fail("NOT_NOW");
	if (!q.participants.includes(id)) fail("NOT_PLAYING");
	if (!Number.isSafeInteger(value) || value < 1 || value > score(s, id))
		fail("BAD_STAKE");
	q.stakes[id] = value;
	if (table(s) && q.participants.every((p) => q.stakes[p] !== undefined))
		show(s, ctx);
}

// ----- writing and review -----

function toReview(s: State, ctx: Ctx): void {
	const q = s.question as Question;
	s.phase = "review";
	setDeadline(s, ctx, undefined);
	if (blitz(s)) {
		for (const id of q.participants)
			judgeWritten(s, id, matches(q.answers[id] ?? "", rightOf(ctx, q)));
		reveal(s, ctx);
		return;
	}
	// Nobody wrote anything: nothing to judge.
	if (table(s) && q.participants.every((id) => !(q.answers[id] ?? "").trim())) {
		for (const id of q.participants) judgeWritten(s, id, false);
		reveal(s, ctx);
		return;
	}
}

function writtenDelta(s: State, q: Question, id: string, right: boolean) {
	const stake = q.stakes[id];
	if (q.final || q.type === "stakeAll")
		return right ? (stake ?? 1) : -(stake ?? 1);
	if (q.type === "noRisk") return right ? q.price * 2 : 0;
	const penalty =
		s.settings.mode === "hall" ? s.settings.hallPenalty : s.settings.penalty;
	return right ? q.price : penalty ? -q.price : 0;
}

function judgeWritten(s: State, id: string, right: boolean) {
	const q = s.question as Question;
	const player = s.players[id];
	if (!player || q.verdicts[id] !== undefined) return;
	const delta = writtenDelta(s, q, id, right);
	q.verdicts[id] = right;
	q.deltas[id] = delta;
	player.score += delta;
	if (table(s))
		q.results.push({
			player: id,
			right,
			delta,
			text: q.answers[id] ?? "",
			stake: q.stakes[id],
		});
}

function reviewDone(s: State, ctx: Ctx): void {
	const q = s.question as Question;
	if (q.participants.every((id) => q.verdicts[id] !== undefined))
		reveal(s, ctx);
}

function closeHall(s: State, ctx: Ctx): void {
	const q = s.question as Question;
	const right = rightOf(ctx, q);
	for (const [id, text] of Object.entries(q.answers)) {
		const key = normalize(text);
		if (!key) continue;
		judgeWritten(s, id, q.groups[key] ?? matches(text, right));
	}
	// In the final a stake without an answer is lost.
	if (q.final) for (const id of q.participants) judgeWritten(s, id, false);
	reveal(s, ctx);
}

function finish(s: State, ctx: Ctx): void {
	s.phase = "end";
	s.question = undefined;
	s.remover = undefined;
	s.finishedAt = ctx.now;
	setDeadline(s, ctx, undefined);
	s.paused = undefined;
	const pool = table(s) ? seated(s) : Object.keys(s.players);
	const best = Math.max(0, ...pool.map((id) => score(s, id)));
	s.winners = best > 0 ? pool.filter((id) => score(s, id) === best) : [];
}

// ---------- entry points ----------

/** Adds or refreshes a player seat. New players sit down in the lobby while there is room. */
export function join(
	s: State,
	id: string,
	name: string,
	avatar: string,
	now: number,
) {
	const existing = s.players[id];
	if (existing) {
		existing.name = name || existing.name;
		existing.avatar = avatar || existing.avatar;
		return;
	}
	s.players[id] = { name, avatar, score: 0, seated: false, joined: now };
	s.order.push(id);
	if (s.phase === "lobby" && table(s) && seated(s).length < seats)
		(s.players[id] as Player).seated = true;
}

export function identify(
	s: State,
	id: string,
	name: string,
	avatar: string,
	ticket: string | undefined,
) {
	const player = s.players[id];
	if (!player) return;
	if (name) player.name = name;
	if (avatar) player.avatar = avatar;
	if (ticket) player.ticket = ticket;
}

const text = (value: unknown, max: number) =>
	typeof value === "string"
		? value.replace(/\s+/g, " ").trim().slice(0, max)
		: fail("INVALID_PAYLOAD");
const integer = (value: unknown, min: number, max: number) =>
	typeof value === "number" &&
	Number.isSafeInteger(value) &&
	value >= min &&
	value <= max
		? value
		: fail("INVALID_PAYLOAD");
const flag = (value: unknown) =>
	typeof value === "boolean" ? value : fail("INVALID_PAYLOAD");
const id = (value: unknown) =>
	typeof value === "string" && value.length <= 64
		? value
		: fail("INVALID_PAYLOAD");

const inGame = (s: State) => s.phase !== "lobby" && s.phase !== "end";
const questionPhases: Phase[] = [
	"special",
	"bidding",
	"giving",
	"pricing",
	"staking",
	"reading",
	"buzz",
	"answering",
	"judging",
	"writing",
	"review",
];

/** One command. Returns the next state; throws QuizError and leaves the input untouched on refusal. */
export function apply(
	input: State,
	actor: Actor,
	command: Record<string, unknown>,
	ctx: Ctx,
): State {
	const s = structuredClone(input);
	const op = command.op;
	if (
		s.paused &&
		op !== "resume" &&
		op !== "score" &&
		op !== "end" &&
		op !== "reset" &&
		op !== "seat"
	)
		return fail("PAUSED");
	if (showman(actor)) {
		switch (op) {
			case "settings": {
				if (s.phase !== "lobby") return fail("NOT_NOW");
				const next = { ...s.settings };
				const v = command.settings;
				if (typeof v !== "object" || v === null) return fail("INVALID_PAYLOAD");
				const o = v as Record<string, unknown>;
				if (o.mode !== undefined)
					next.mode =
						o.mode === "classic" || o.mode === "hall" || o.mode === "blitz"
							? o.mode
							: fail("INVALID_PAYLOAD");
				if (o.penalty !== undefined) next.penalty = flag(o.penalty);
				if (o.hallPenalty !== undefined) next.hallPenalty = flag(o.hallPenalty);
				if (o.falseStart !== undefined) next.falseStart = flag(o.falseStart);
				if (o.phones !== undefined) next.phones = flag(o.phones);
				if (o.answerSeconds !== undefined)
					next.answerSeconds = integer(o.answerSeconds, 5, 120);
				if (o.hallSeconds !== undefined)
					next.hallSeconds = integer(o.hallSeconds, 10, 120);
				s.settings = next;
				// Switching to a table mode seats the first players who came.
				if (next.mode !== "hall")
					for (const pid of s.order) {
						const p = s.players[pid] as Player;
						if (!p.seated && seated(s).length < seats) p.seated = true;
					}
				return s;
			}
			case "pack":
				if (s.phase !== "lobby") return fail("NOT_NOW");
				s.packId = id(command.pack);
				return s;
			case "start":
				if (s.phase !== "lobby" && s.phase !== "end") return fail("NOT_NOW");
				if (table(s) && !seated(s).length) return fail("NO_PLAYERS");
				for (const p of Object.values(s.players)) p.score = 0;
				s.game++;
				s.asked = 0;
				s.startedAt = ctx.now;
				s.finishedAt = undefined;
				s.winners = undefined;
				s.chooser = undefined;
				beginRound(s, ctx, 0);
				return s;
			case "reset":
				for (const p of Object.values(s.players)) p.score = 0;
				Object.assign(s, {
					phase: "lobby",
					round: -1,
					played: [],
					removed: [],
					question: undefined,
					remover: undefined,
					chooser: undefined,
					winners: undefined,
					paused: undefined,
					deadline: undefined,
					since: undefined,
				});
				return s;
			case "end":
				if (!inGame(s)) return fail("NOT_NOW");
				finish(s, ctx);
				return s;
			case "pause":
				if (!inGame(s) || s.paused) return fail("NOT_NOW");
				s.paused = {
					remaining:
						s.deadline === undefined
							? undefined
							: Math.max(0, s.deadline - ctx.now),
				};
				s.deadline = undefined;
				return s;
			case "resume": {
				if (!s.paused) return fail("NOT_NOW");
				const remaining = s.paused.remaining;
				s.paused = undefined;
				if (remaining !== undefined) {
					const shift = ctx.now + remaining;
					if (s.question?.readEnd !== undefined && s.phase === "reading")
						moveReading(s.question, shift);
					s.deadline = shift;
					s.since = ctx.now;
				}
				return s;
			}
			case "score": {
				const pid = id(command.player);
				const p = s.players[pid] ?? fail("BAD_PLAYER");
				p.score = integer(command.value, -10_000_000, 10_000_000);
				return s;
			}
			case "seat": {
				const pid = id(command.player);
				const p = s.players[pid] ?? fail("BAD_PLAYER");
				const on = flag(command.on);
				if (questionPhases.includes(s.phase)) return fail("NOT_NOW");
				if (on && !p.seated && seated(s).length >= seats)
					return fail("TABLE_FULL");
				p.seated = on;
				if (!on && s.chooser === pid) s.chooser = undefined;
				return s;
			}
			case "chooser": {
				const pid = id(command.player);
				if (!s.players[pid]?.seated || !table(s)) return fail("BAD_PLAYER");
				if (s.phase !== "board" && s.phase !== "intro" && s.phase !== "reveal")
					return fail("NOT_NOW");
				s.chooser = pid;
				if (s.phase === "board") setDeadline(s, ctx, times.choose);
				return s;
			}
			case "pick":
				if (s.phase !== "board") return fail("NOT_NOW");
				pick(
					s,
					ctx,
					integer(command.theme, 0, 99),
					integer(command.question, 0, 99),
				);
				return s;
			case "next":
				if (s.phase === "intro") afterIntro(s, ctx);
				else if (s.phase === "special") startQuestion(s, ctx);
				else if (s.phase === "reveal") afterReveal(s, ctx);
				else return fail("NOT_NOW");
				return s;
			case "open":
				if (s.phase !== "reading") return fail("NOT_NOW");
				if (s.question) moveReading(s.question, ctx.now);
				afterReading(s, ctx);
				return s;
			case "skip":
				if (!questionPhases.includes(s.phase) || !s.question)
					return fail("NOT_NOW");
				s.question.shown = true;
				reveal(s, ctx);
				return s;
			case "round":
				if (!inGame(s)) return fail("NOT_NOW");
				beginRound(s, ctx, integer(command.round, 0, 99));
				return s;
			case "judge": {
				const q = s.question;
				if (!q?.answerer || (s.phase !== "judging" && s.phase !== "answering"))
					return fail("NOT_NOW");
				verdict(s, ctx, q.answerer, flag(command.right));
				return s;
			}
			case "verdict": {
				const q = s.question;
				if (!q || s.phase !== "review" || !table(s)) return fail("NOT_NOW");
				const pid = id(command.player);
				if (!q.participants.includes(pid)) return fail("BAD_PLAYER");
				judgeWritten(s, pid, flag(command.right));
				reviewDone(s, ctx);
				return s;
			}
			case "auto": {
				const q = s.question;
				if (!q || s.phase !== "review" || !table(s)) return fail("NOT_NOW");
				for (const pid of q.participants)
					judgeWritten(s, pid, matches(q.answers[pid] ?? "", rightOf(ctx, q)));
				reviewDone(s, ctx);
				return s;
			}
			case "group": {
				const q = s.question;
				if (!q || s.phase !== "review" || table(s)) return fail("NOT_NOW");
				const key = normalize(text(command.key, 200));
				if (!key) return fail("INVALID_PAYLOAD");
				q.groups[key] = flag(command.right);
				return s;
			}
			case "close":
				if (s.phase === "staking" && s.question) {
					for (const pid of s.question.participants)
						s.question.stakes[pid] ??= 1;
					show(s, ctx);
					return s;
				}
				if (s.phase === "writing" && s.question) {
					toReview(s, ctx);
					return s;
				}
				if (s.phase === "review" && !table(s)) {
					closeHall(s, ctx);
					return s;
				}
				return fail("NOT_NOW");
			case "overrule": {
				// After the fact: turn one verdict around and fix the score.
				const q = s.question;
				if (!q || s.phase !== "reveal") return fail("NOT_NOW");
				const pid = id(command.player);
				const right = flag(command.right);
				const result = [...q.results].reverse().find((r) => r.player === pid);
				const p = s.players[pid];
				if (!result || !p || result.right === right) return fail("NOT_NOW");
				const fixed =
					q.verdicts[pid] !== undefined
						? writtenDelta(s, q, pid, right)
						: singleDelta(s, q, right);
				p.score += fixed - result.delta;
				result.delta = fixed;
				result.right = right;
				if (q.verdicts[pid] !== undefined) {
					q.verdicts[pid] = right;
					q.deltas[pid] = fixed;
				}
				return s;
			}
			case "give":
				give(s, ctx, id(command.to));
				return s;
			case "remove":
				removeTheme(s, ctx, integer(command.theme, 0, 99));
				return s;
		}
		return fail("INVALID_PAYLOAD");
	}
	if (actor.role !== "player") return fail("FORBIDDEN");
	const me = actor.id;
	if (!s.players[me]) return fail("NOT_PLAYING");
	switch (op) {
		case "press":
			press(s, ctx, me);
			return s;
		case "answer":
			typedAnswer(s, ctx, me, text(command.text, 120));
			return s;
		case "pick":
			if (s.phase !== "board" || s.chooser !== me) return fail("NOT_YOUR_TURN");
			pick(
				s,
				ctx,
				integer(command.theme, 0, 99),
				integer(command.question, 0, 99),
			);
			return s;
		case "bid": {
			const kind = command.kind;
			if (
				kind !== "pass" &&
				kind !== "raise" &&
				kind !== "allin" &&
				kind !== "nominal"
			)
				return fail("INVALID_PAYLOAD");
			placeBid(
				s,
				ctx,
				me,
				kind,
				kind === "raise" ? integer(command.value, 1, 10_000_000) : undefined,
			);
			return s;
		}
		case "give":
			if (s.question?.giver !== me) return fail("NOT_YOUR_TURN");
			give(s, ctx, id(command.to));
			return s;
		case "price": {
			const q = s.question;
			if (!q || s.phase !== "pricing" || q.receiver !== me || !q.priceSet)
				return fail("NOT_YOUR_TURN");
			const value = integer(command.value, 0, 10_000_000);
			if (!priceChoices(q.priceSet).includes(value)) return fail("BAD_PRICE");
			setPrice(s, ctx, value);
			return s;
		}
		case "stake":
			placeStake(s, ctx, me, integer(command.value, 1, 10_000_000));
			return s;
		case "remove": {
			const r = s.remover;
			if (!r?.order.length || r.order[r.turn] !== me)
				return fail("NOT_YOUR_TURN");
			removeTheme(s, ctx, integer(command.theme, 0, 99));
			return s;
		}
	}
	return fail("INVALID_PAYLOAD");
}

/** The deadline passed: the game moves on by itself. */
export function expire(input: State, ctx: Ctx): State {
	const s = structuredClone(input);
	if (s.paused || s.deadline === undefined || ctx.now < s.deadline) return s;
	const q = s.question;
	switch (s.phase) {
		case "intro":
			afterIntro(s, ctx);
			break;
		case "board": {
			// The chooser is away: a random open question.
			const cells = openCells(s, ctx);
			const cell = cells[ctx.random(cells.length)];
			if (cell) pick(s, ctx, cell[0], cell[1]);
			else toBoard(s, ctx);
			break;
		}
		case "special":
			startQuestion(s, ctx);
			break;
		case "bidding": {
			const bid = q?.bid;
			if (!q || !bid) break;
			const id = bid.order[bid.turn] as string;
			if (!bid.opened) placeBid(s, ctx, id, "nominal", undefined);
			else placeBid(s, ctx, id, "pass", undefined);
			break;
		}
		case "giving": {
			if (!q) break;
			const list = receivers(s, q);
			const to = list[ctx.random(list.length)];
			if (to) give(s, ctx, to);
			else reveal(s, ctx);
			break;
		}
		case "pricing":
			if (q?.priceSet) setPrice(s, ctx, q.priceSet.min);
			break;
		case "staking":
			if (!q) break;
			for (const id of q.participants) q.stakes[id] ??= 1;
			show(s, ctx);
			break;
		case "removing": {
			const round = ctx.pack.rounds[s.round];
			const left = (round?.themes ?? [])
				.map((_, i) => i)
				.filter((i) => !s.removed.includes(i));
			const theme = left[ctx.random(left.length)];
			if (theme !== undefined) removeTheme(s, ctx, theme);
			break;
		}
		case "reading":
			afterReading(s, ctx);
			break;
		case "buzz":
			reveal(s, ctx);
			break;
		case "answering":
			if (q?.answerer) {
				// Out of time: an unfinished answer counts as wrong.
				verdict(
					s,
					ctx,
					q.answerer,
					Boolean(q.typed) && blitz(s)
						? matches(q.typed ?? "", rightOf(ctx, q))
						: false,
				);
			}
			break;
		case "writing":
			toReview(s, ctx);
			break;
		case "reveal":
			afterReveal(s, ctx);
			break;
		default:
			setDeadline(s, ctx, undefined);
	}
	return s;
}

/** After a Host restart the clock kept running without anyone: the game waits for the showman. */
export function restored(input: State, savedAt: number): State {
	const s = structuredClone(input);
	if (s.deadline !== undefined && !s.paused && inGame(s))
		s.paused = {
			remaining: Math.max(3000, Math.min(60000, s.deadline - savedAt)),
		};
	if (s.paused) {
		s.deadline = undefined;
	}
	return s;
}

// ---------- views ----------

export type Audience = "phone" | "stream" | "owner";

function itemView(
	pack: Pack,
	item: PackItem,
	audience: Audience,
	settings: Settings,
): ItemView {
	if (item.kind === "text") return item;
	const meta = pack.media[item.media];
	const bytes = meta?.bytes ?? 0;
	const available =
		Boolean(meta) &&
		(audience !== "phone" ||
			(settings.phones &&
				(item.kind === "image" ||
					(item.kind === "audio" && bytes <= 5 * 1024 * 1024))));
	return {
		kind: item.kind,
		id: item.media,
		mime: meta?.mime ?? "application/octet-stream",
		bytes,
		placement: item.placement,
		available,
	};
}

/** Media a screen of this audience may load right now. */
export function visibleMedia(s: State, pack: Pack, audience: Audience) {
	const ids = new Set<string>();
	const add = (items: readonly PackItem[]) => {
		for (const item of items) {
			if (item.kind === "text") continue;
			const view = itemView(pack, item, audience, s.settings);
			if (view.kind !== "text" && view.available) ids.add(item.media);
		}
	};
	if (audience === "owner") {
		for (const round of pack.rounds)
			for (const theme of round.themes)
				for (const q of theme.questions) {
					add(q.content);
					add(q.answer);
				}
		return ids;
	}
	const q = s.question;
	const pq = q && pack.rounds[q.round]?.themes[q.theme]?.questions[q.index];
	if (q && pq && q.shown) add(pq.content);
	if (q && pq && s.phase === "reveal") add(pq.answer);
	return ids;
}

function playerView(
	s: State,
	id: string,
	online: ReadonlySet<string>,
): PlayerView {
	const p = s.players[id] as Player;
	return {
		id,
		name: p.name,
		avatar: p.avatar,
		score: p.score,
		online: online.has(id),
		seated: p.seated,
	};
}

function ranking(s: State) {
	return Object.entries(s.players).sort(
		([, a], [, b]) => b.score - a.score || a.joined - b.joined,
	);
}

const nameOf = (s: State, id: string) => s.players[id]?.name ?? "Игрок";

export function publicView(
	s: State,
	pack: Pack,
	audience: Audience,
	online: ReadonlySet<string>,
): PublicView {
	const round = pack.rounds[s.round];
	const isTable = table(s);
	const tableIds = isTable
		? seated(s)
		: ranking(s)
				.slice(0, 10)
				.map(([id]) => id);
	const q = s.question;
	const pq = q && pack.rounds[q.round]?.themes[q.theme]?.questions[q.index];
	const results: ResultView[] = (q?.results ?? []).map((r) => ({
		player: r.player,
		name: nameOf(s, r.player),
		right: r.right,
		delta: r.delta,
		text: r.text,
		stake: r.stake,
	}));
	const view: PublicView = {
		phase: s.phase,
		mode: s.settings.mode,
		paused: Boolean(s.paused),
		deadline: s.deadline,
		since: s.since,
		settings: s.settings,
		pack: { name: pack.name, authors: pack.authors },
		table: tableIds.map((id) => playerView(s, id, online)),
		lobby: {
			names: s.order.slice(0, 40).map((id) => nameOf(s, id)),
			total: s.order.length,
		},
		audience: Math.max(0, s.order.length - tableIds.length),
		chooser: s.chooser,
		winners: s.winners,
		played: s.asked,
	};
	if (round && s.phase !== "lobby" && s.phase !== "end")
		view.round = {
			index: s.round,
			count: pack.rounds.length,
			name: round.name,
			final: round.final,
			themes: round.themes.map((t, ti) => ({
				name: t.name,
				removed: round.final ? s.removed.includes(ti) : undefined,
				cells: t.questions.map((pq2, qi) => ({
					price: pq2.price,
					state: !playable(pq2)
						? "empty"
						: s.played.includes(qkey(s.round, ti, qi))
							? "played"
							: "open",
				})),
			})),
		};
	if (q && pq) {
		const bid = q.bid;
		// A secret's own theme and price open when it is given; a public price is known from the start.
		const sealed = q.type.startsWith("secret") && q.receiver === undefined;
		const priceSealed = sealed && q.type !== "secretPublicPrice";
		view.question = {
			key: `${s.game}:${q.key}`,
			theme: sealed ? "" : q.themeName,
			price: priceSealed ? 0 : q.price,
			type: q.type,
			original: q.original,
			content: q.shown
				? pq.content.map((i) => itemView(pack, i, audience, s.settings))
				: undefined,
			answerer: q.answerer,
			alone: q.alone,
			attempted: q.attempted,
			results: isTable ? results : [],
			bid: bid && {
				stake: bid.stake,
				nominal: q.nominal,
				leader: bid.leader,
				turn: s.phase === "bidding" ? bid.order[bid.turn] : undefined,
				passed: bid.passed,
				allIn: bid.allIn,
				opened: bid.opened,
			},
			giver: q.giver,
			receiver: q.receiver,
			priceSet: priceSealed ? undefined : q.priceSet,
			selection: q.selection,
			participants: isTable || q.final ? q.participants.length : s.order.length,
			staked: isTable ? Object.keys(q.stakes) : [],
			reveal:
				s.phase === "reveal"
					? {
							right: pq.right,
							answer: pq.answer.map((i) =>
								itemView(pack, i, audience, s.settings),
							),
						}
					: undefined,
			remover: undefined,
		};
	}
	if (s.phase === "removing" && s.remover?.order.length) {
		view.question = {
			key: `${s.game}:final:${s.round}`,
			theme: round?.name ?? "",
			price: 0,
			type: "stakeAll",
			original: "stakeAll",
			attempted: [],
			results: [],
			participants: s.remover.order.length,
			staked: [],
			remover: s.remover.order[s.remover.turn],
		};
	}
	return view;
}

export function progress(s: State) {
	const q = s.question;
	return {
		submitted: q ? Object.keys(q.answers).length : 0,
		staked: q ? Object.keys(q.stakes).length : 0,
	};
}

export function meView(s: State, id: string): MeView | null {
	const p = s.players[id];
	if (!p) return null;
	const q = s.question;
	const me: MeView = { id, name: p.name, score: p.score, seated: p.seated };
	if (!table(s)) me.rank = ranking(s).findIndex(([pid]) => pid === id) + 1;
	if (q) {
		const typed = q.answers[id] ?? (q.answerer === id ? q.typed : undefined);
		if (typed !== undefined) me.answer = typed;
		if (q.stakes[id] !== undefined) me.stake = q.stakes[id];
		if (q.locked[id] !== undefined) me.lockedUntil = q.locked[id];
		if (q.verdicts[id] !== undefined && s.phase === "reveal") {
			me.right = q.verdicts[id];
			me.delta = q.deltas[id];
		}
	}
	return me;
}

export function ownerView(
	s: State,
	pack: Pack,
	online: ReadonlySet<string>,
	packs: PackSummary[],
): OwnerView {
	const q = s.question;
	const pq = q && pack.rounds[q.round]?.themes[q.theme]?.questions[q.index];
	const right = pq?.right ?? [];
	const answers: AnswerView[] = [];
	const groups: GroupView[] = [];
	let silent = 0;
	if (q && pq) {
		if (table(s)) {
			for (const pid of q.participants)
				answers.push({
					player: pid,
					name: nameOf(s, pid),
					text: q.answers[pid] ?? "",
					hint: matches(q.answers[pid] ?? "", right),
					verdict: q.verdicts[pid],
					stake: q.stakes[pid],
				});
		} else {
			const byKey = new Map<string, GroupView>();
			for (const value of Object.values(q.answers)) {
				const key = normalize(value);
				if (!key) continue;
				const group = byKey.get(key);
				if (group) group.count++;
				else
					byKey.set(key, {
						key,
						text: value,
						count: 1,
						hint: matches(value, right),
						verdict: q.groups[key],
					});
			}
			groups.push(
				...[...byKey.values()].sort((a, b) => b.count - a.count).slice(0, 60),
			);
			silent = Math.max(0, s.order.length - Object.keys(q.answers).length);
		}
	}
	const players = [...s.order]
		.sort((a, b) => {
			const pa = s.players[a] as Player;
			const pb = s.players[b] as Player;
			return (
				Number(pb.seated) - Number(pa.seated) ||
				pb.score - pa.score ||
				pa.joined - pb.joined
			);
		})
		.slice(0, 300)
		.map((pid) => playerView(s, pid, online));
	const round = pack.rounds[s.round];
	return {
		right,
		wrong: pq?.wrong ?? [],
		comment: pq?.comment,
		answer: (pq?.answer ?? []).map((i) =>
			itemView(pack, i, "owner", s.settings),
		),
		content: (pq?.content ?? []).map((i) =>
			itemView(pack, i, "owner", s.settings),
		),
		typed: q?.typed,
		hint: q?.typed !== undefined ? matches(q.typed, right) : undefined,
		answers,
		groups,
		silent,
		stakes: q ? { ...q.stakes } : {},
		players,
		playersTotal: s.order.length,
		packs,
		packId: s.packId,
		rounds: pack.rounds.map((r) => r.name),
		board: (round?.themes ?? []).map((t) =>
			t.questions.map((x) => (playable(x) ? x.type : "simple")),
		),
	};
}

/** Results for the platform: the table (or everyone who answered in «Весь чат»), ranked. */
export function standings(s: State) {
	const pool = table(s) ? seated(s) : Object.keys(s.players);
	const ranked = pool
		.map((id) => ({ id, score: score(s, id) }))
		.sort((a, b) => b.score - a.score);
	return ranked.map((r) => ({
		id: r.id,
		score: r.score,
		rank: ranked.findIndex((x) => x.score === r.score) + 1,
		won: (s.winners ?? []).includes(r.id),
		ticket: s.players[r.id]?.ticket,
	}));
}

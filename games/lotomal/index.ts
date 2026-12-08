import { z } from "zod";
import type { GameModule } from "../../packages/sdk/index.js";
import { reject } from "../../packages/protocol/index.js";
import { ticket } from "./card.js";

const barrel = z.number().int().min(1).max(90);
const empty = z.strictObject({});
const pick = z.strictObject({ number: barrel });
const undo = z.strictObject({ number: barrel.optional() });
const legacyNumber = z.union([z.number(), z.string().max(12)]);
const mark = z.union([
	z.strictObject({ number: barrel, marked: z.boolean().default(true) }),
	z.strictObject({ cell: legacyNumber, marked: z.boolean().default(true) }),
	z.strictObject({ cells: z.array(legacyNumber).max(90) }),
]);
const privateData = z
	.string()
	.regex(/^[a-f0-9]{32}$/)
	.nullable();
const settings = z.strictObject({
	name: z.string().trim().min(1).max(60),
	mode: z.string().trim().min(1).max(20),
	maxPlayers: z.number().int().min(2).max(1000),
});
const message = z.strictObject({ text: z.string().trim().min(1).max(500) });
const messageId = z.strictObject({ id: z.number().int().positive() });
const storedMessage = z.strictObject({
	id: z.number().int().positive(),
	name: z.string().max(40),
	text: message.shape.text,
});
const defaults = { name: "Lotomal", mode: "classic", maxPlayers: 10 };
const state = z.strictObject({
	round: z.number().int().nonnegative(),
	settings: settings.default(defaults),
	chat: z.array(storedMessage).max(100).default([]),
	chatSeq: z.number().int().nonnegative().default(0),
	phase: z.enum(["waiting", "playing", "finished"]),
	drawn: z.array(barrel).max(90),
	players: z.record(
		z.uuid(),
		z.strictObject({ name: z.string(), marked: z.array(barrel).max(15) }),
	),
	finishers: z.array(z.uuid()),
	points: z.record(z.uuid(), z.number().int().nonnegative()),
});
type State = z.infer<typeof state>;
type Roster = NonNullable<
	Parameters<GameModule<State, string | null>["view"]>[3]
>;
type Leader = {
	name: string;
	progress: number;
	rank: number;
	online?: boolean;
};
const rankings = new WeakMap<
	Roster,
	{ state: Readonly<State>; rows: Leader[] }
>();
function leaderboard(s: Readonly<State>, roster: Roster): Leader[] {
	const cached = rankings.get(roster);
	if (cached?.state === s) return cached.rows;
	const seats = new Map(
		roster.map((seat) => [
			seat.id,
			{ ...seat, progress: s.players[seat.id]?.marked.length ?? 0 },
		]),
	);
	const ranks = new Map(s.finishers.map((id, i) => [id, i + 1]));
	for (const id of s.finishers) {
		const player = s.players[id];
		if (player && !seats.has(id))
			seats.set(id, { id, name: player.name, online: false, progress: 15 });
	}
	const leaders = Array.from(
		seats.values(),
		({ id, name, online, progress }) => ({
			id,
			name,
			...(online !== undefined && { online }),
			progress,
			rank: ranks.get(id) ?? 0,
		}),
	).sort(
		(a, b) =>
			(a.rank || Infinity) - (b.rank || Infinity) ||
			b.progress - a.progress ||
			a.id.localeCompare(b.id),
	);
	const rows = leaders.map(({ name, progress, rank, online }) => ({
		name,
		progress,
		rank,
		...(online !== undefined && { online }),
	}));
	rankings.set(roster, { state: s, rows });
	return rows;
}
const operators = ["owner", "admin"] as const;
const players = ["player", "owner"] as const;
export const lotomal: GameModule<State, z.infer<typeof privateData>> = {
	manifest: {
		id: "lotomal",
		version: "0.1.2",
		manifestVersion: 1,
		sdkVersion: 1,
		stateVersion: 1,
	},
	readableSaveVersions: ["0.1.0", "0.1.1"],
	state,
	privateData,
	initial: () => ({
		round: 0,
		settings: defaults,
		chat: [],
		chatSeq: 0,
		phase: "waiting",
		drawn: [],
		players: {},
		finishers: [],
		points: {},
	}),
	admit(s, role, seats) {
		if (role !== "player") return;
		if (s.phase !== "waiting") reject("ROUND_STARTED");
		if (
			(seats.player ?? 0) + Math.max(1, seats.owner ?? 0) >=
			s.settings.maxPlayers
		)
			reject("ROOM_FULL");
	},
	createPrivate: (role, entropy) =>
		role === "player" || role === "owner" ? entropy() : null,
	actions: {
		settings: { roles: ["owner"], payload: settings },
		chat_message: { roles: players, payload: message },
		delete_chat_message: { roles: ["owner"], payload: messageId },
		clear_chat: { roles: ["owner"], payload: empty },
		start_game: { roles: operators, payload: empty },
		draw_number: { roles: operators, payload: pick },
		undo_number: { roles: operators, payload: undo },
		reset_numbers: { roles: operators, payload: empty },
		mark_cell: { roles: players, payload: mark },
	},
	reduce(s, kind, payload, actor) {
		if (kind === "chat_message") {
			const { text } = message.parse(payload);
			return {
				...s,
				chatSeq: s.chatSeq + 1,
				chat: [
					...s.chat.slice(-99),
					{ id: s.chatSeq + 1, name: actor.name, text },
				],
			};
		}
		if (kind === "delete_chat_message") {
			const { id } = messageId.parse(payload);
			if (!s.chat.some((row) => row.id === id))
				return reject("MESSAGE_NOT_FOUND");
			return { ...s, chat: s.chat.filter((row) => row.id !== id) };
		}
		if (kind === "clear_chat") return { ...s, chat: [] };
		if (kind === "settings") {
			if (s.phase !== "waiting") return reject("INVALID_PHASE");
			return { ...s, settings: settings.parse(payload) };
		}
		if (kind === "start_game")
			return {
				...this.initial(),
				round: s.round + 1,
				settings: s.settings,
				chat: s.chat,
				chatSeq: s.chatSeq,
				phase: "playing",
				points: s.points,
			};
		if (kind === "draw_number") {
			const { number } = pick.parse(payload);
			return s.drawn.includes(number)
				? s
				: { ...s, drawn: [...s.drawn, number] };
		}
		if (kind === "undo_number" || kind === "reset_numbers") {
			const removed = undo.parse(payload).number ?? s.drawn.at(-1);
			const drawn =
				kind === "reset_numbers" ? [] : s.drawn.filter((n) => n !== removed);
			const players = Object.fromEntries(
				Object.entries(s.players).map(([id, p]) => [
					id,
					{ ...p, marked: p.marked.filter((n) => drawn.includes(n)) },
				]),
			);
			return { ...s, drawn, players };
		}
		if (kind !== "mark_cell" || !actor.privateData || !s.round)
			return reject("INVALID_PHASE");
		const input = mark.parse(payload);
		const card = ticket(actor.privateData, s.round).flat();
		const current = s.players[actor.id]?.marked ?? [];
		let next: number[];
		let completed: boolean;
		if ("cells" in input) {
			// Original clients add legal new marks before removing omitted ones.
			const desired = new Set(input.cells.map(Number));
			const additions = [...desired].filter(
				(n) => card.includes(n) && s.drawn.includes(n) && !current.includes(n),
			);
			const withAdditions = [...current, ...additions];
			completed = additions.length > 0 && withAdditions.length === 15;
			next = withAdditions.filter((n) => desired.has(n));
			if (!additions.length && next.length === current.length) return s;
		} else {
			const number = "cell" in input ? Number(input.cell) : input.number;
			if (!barrel.safeParse(number).success) return reject("INVALID_PAYLOAD");
			if (!card.includes(number)) return reject("NOT_ON_CARD");
			if (input.marked && !s.drawn.includes(number)) return reject("NOT_DRAWN");
			if (current.includes(number) === input.marked) return s;
			next = input.marked
				? [...current, number]
				: current.filter((n) => n !== number);
			completed = next.length === 15;
		}
		const finish = completed && !s.finishers.includes(actor.id);
		const winner = finish && s.phase === "playing";
		return {
			...s,
			players: { ...s.players, [actor.id]: { name: actor.name, marked: next } },
			finishers: finish ? [...s.finishers, actor.id] : s.finishers,
			...(finish
				? {
						chatSeq: s.chatSeq + 1,
						chat: [
							...s.chat.slice(-99),
							{
								id: s.chatSeq + 1,
								name: actor.name,
								text: `🏆 ${s.finishers.length + 1}-е место — карточка закрыта!`,
							},
						],
					}
				: {}),
			phase: winner ? "finished" : s.phase,
			points: winner
				? { ...s.points, [actor.id]: (s.points[actor.id] ?? 0) + 100 }
				: s.points,
		};
	},
	roundEvent(before, after, actor) {
		if (after.round > before.round)
			return { type: "started", round: after.round };
		if (before.phase === "playing" && after.phase === "finished")
			return {
				type: "finished",
				round: after.round,
				winner: actor.name,
				draws: after.drawn.length,
			};
	},
	rosterRoles: players,
	pages: {
		chat: ["owner", "admin", "spectator", "player"],
		leaders: ["owner", "admin", "spectator", "player"],
	},
	view(s, actor, page, roster = []) {
		if (actor.role === "overlay")
			return { phase: s.phase, round: s.round, drawn: s.drawn };
		const messages =
			page?.name === "chat" && page.cursor
				? s.chat.filter((m) => m.id < page.cursor)
				: s.chat;
		const chat = messages.slice(-4);
		const leaders = leaderboard(s, roster);
		const pageSize = 10;
		const lastOffset = Math.max(
			0,
			Math.floor((leaders.length - 1) / pageSize) * pageSize,
		);
		const offset =
			page?.name === "leaders"
				? Math.min(lastOffset, Math.floor(page.cursor / pageSize) * pageSize)
				: 0;
		const view = {
			settings: s.settings,
			chat,
			chatBefore: messages.length > chat.length ? chat[0]?.id : 0,
			chatHistory: page?.name === "chat" && Boolean(page.cursor),
			phase: s.phase,
			round: s.round,
			drawn: s.drawn,
			winner: s.players[s.finishers[0] ?? ""]?.name ?? null,
			leaders: leaders.slice(offset, offset + pageSize),
			leadersOffset: offset,
			leadersTotal: leaders.length,
		};
		if (!actor.privateData || !s.round) return view;
		return {
			...view,
			card: ticket(actor.privateData, s.round),
			marked: s.players[actor.id]?.marked ?? [],
			points: s.points[actor.id] ?? 0,
		};
	},
};

import { z } from "zod";
import type { GameModule } from "../../packages/sdk/index.js";
import { reject } from "../../packages/protocol/index.js";
import { ticket } from "./card.js";

const barrel = z.number().int().min(1).max(90);
const empty = z.strictObject({});
const pick = z.strictObject({ number: barrel });
const undo = z.strictObject({ number: barrel.optional() });
const mark = z.strictObject({
	number: barrel,
	marked: z.boolean().default(true),
});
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
const operators = ["owner", "admin"] as const;
const players = ["player", "owner"] as const;
export const lotomal: GameModule<State, z.infer<typeof privateData>> = {
	manifest: {
		id: "lotomal",
		version: "0.1.0",
		manifestVersion: 1,
		sdkVersion: 1,
		stateVersion: 1,
	},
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
		const { number, marked } = mark.parse(payload);
		if (!ticket(actor.privateData, s.round).flat().includes(number))
			return reject("NOT_ON_CARD");
		if (marked && !s.drawn.includes(number)) return reject("NOT_DRAWN");
		const current = s.players[actor.id]?.marked ?? [];
		if (current.includes(number) === marked) return s;
		const next = marked
			? [...current, number]
			: current.filter((n) => n !== number);
		const finish = next.length === 15 && !s.finishers.includes(actor.id);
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
	pages: { chat: ["owner", "admin", "spectator", "player"] },
	view(s, actor, page) {
		const messages = page?.cursor
			? s.chat.filter((m) => m.id < page.cursor)
			: s.chat;
		const chat = messages.slice(-4);
		const leaders = Object.entries(s.players)
			.map(([id, p]) => ({
				name: p.name,
				progress: p.marked.length,
				rank: s.finishers.indexOf(id) + 1,
			}))
			.sort(
				(a, b) =>
					(a.rank || Infinity) - (b.rank || Infinity) ||
					b.progress - a.progress,
			);
		const view = {
			settings: s.settings,
			...(actor.role === "overlay"
				? {}
				: {
						chat,
						chatBefore: messages.length > chat.length ? chat[0]?.id : 0,
						chatHistory: Boolean(page?.cursor),
					}),
			phase: s.phase,
			round: s.round,
			drawn: s.drawn,
			winner: s.players[s.finishers[0] ?? ""]?.name ?? null,
			leaders: leaders.slice(0, 10),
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

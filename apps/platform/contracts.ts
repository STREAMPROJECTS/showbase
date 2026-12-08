import { z } from "zod";
import type { Listing } from "./catalog.js";
export const displayName = z
	.string()
	.trim()
	.min(1)
	.max(40)
	.regex(/^[^\p{Cc}]+$/u);
export const editProfile = z.strictObject({ name: displayName });
export const acquisition = z.strictObject({
	gameId: z.string().regex(/^[a-z0-9.-]{1,80}$/),
});
export interface User {
	id: string;
	email?: string;
	name: string;
	twitchLinked?: boolean;
	twitch?: { id: string; login: string | null; name: string; avatar: string };
	discoveryEnabled?: boolean;
}
export interface Session {
	user: User | null;
	library: string[];
	message?: string;
}
export interface Tokens {
	access: string;
	refresh?: string;
}
export interface Context {
	tokens: Tokens;
	setTokens: (tokens: Tokens) => void;
}
export interface Lobby {
	code: string;
	title: string;
	gameId: string;
	port?: number;
}
export const loggedOut = (): Session => ({ user: null, library: [] });
export class PlatformError extends Error {
	constructor(
		public readonly status: number,
		message: string,
	) {
		super(message);
	}
}
// Friends and squads (ADR 0025). Both stores enforce the same limits and
// report failures through the shared keys below.
export const socialLimits = {
	friends: 200,
	outgoing: 50,
	incoming: 100,
	squadMembers: 8,
	squadInvites: 20,
	codeMisses: 10,
	codeWindowMs: 600000,
	onlineMs: 90000,
} as const;
// Crockford base32 without I, L, O and U.
export const friendCodeAlphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
export const friendCode = z
	.string()
	.max(32)
	.transform((raw) =>
		raw
			.replace(/[\s-]/g, "")
			.toUpperCase()
			.replace(/O/g, "0")
			.replace(/[IL]/g, "1"),
	)
	.pipe(z.string().regex(/^[0-9A-HJKMNP-TV-Z]{8}$/));
const socialUser = z.uuid();
const squadName = z
	.string()
	.trim()
	.min(1)
	.max(32)
	.regex(/^[^\p{Cc}‪-‮⁦-⁩]+$/u);
export const friendAction = z.union([
	z.strictObject({ action: z.literal("request"), code: friendCode }),
	z.strictObject({
		action: z.enum(["accept", "decline", "cancel", "remove"]),
		userId: socialUser,
	}),
]);
export const squadAction = z.union([
	z.strictObject({ action: z.literal("create"), name: squadName }),
	z.strictObject({ action: z.enum(["invite", "kick"]), userId: socialUser }),
	z.strictObject({ action: z.enum(["join", "decline"]), squadId: z.uuid() }),
	z.strictObject({ action: z.literal("leave") }),
	z.strictObject({
		action: z.literal("lobby"),
		code: z
			.string()
			.regex(/^[0-9A-F]{8}$/)
			.nullable(),
		gameId: acquisition.shape.gameId.optional(),
	}),
]);
export type FriendAction = z.infer<typeof friendAction>;
export type SquadAction = z.infer<typeof squadAction>;
export type Presence = "online" | "offline";
export interface SocialPerson {
	id: string;
	name: string;
	avatar: string | null;
}
export interface SocialSnapshot {
	me: SocialPerson & { friendCode: string };
	friends: (SocialPerson & {
		status: Presence;
		lastSeen: number | null;
		squadId: string | null;
	})[];
	incoming: (SocialPerson & { at: number })[];
	outgoing: (SocialPerson & { at: number })[];
	squad: null | {
		id: string;
		name: string;
		leaderId: string;
		createdAt: number;
		members: (SocialPerson & { status: Presence; leader: boolean })[];
		invited: { id: string; name: string }[];
		lobby: null | { code: string; gameId: string | null; sharedAt: number };
	};
	squadInvites: {
		squadId: string;
		name: string;
		from: { id: string; name: string };
		at: number;
	}[];
	limits: { friends: number; squadMembers: number };
}
// The SQL functions in social.sql raise exactly these keys as messages.
const socialFailures = {
	invalid: [400, "Проверьте параметры запроса."],
	code_not_found: [404, "Код не найден."],
	self: [400, "Это ваш собственный код друга."],
	already_friends: [409, "Вы уже друзья."],
	friend_limit: [409, `Достигнут лимит в ${socialLimits.friends} друзей.`],
	their_friend_limit: [409, "У этого пользователя уже максимум друзей."],
	outgoing_limit: [
		409,
		"Слишком много неотвеченных заявок. Отмените часть, чтобы отправить новую.",
	],
	incoming_limit: [409, "Пользователь сейчас не может принять новые заявки."],
	too_many_codes: [429, "Слишком много попыток ввода кода. Повторите позже."],
	no_request: [404, "Заявка не найдена."],
	in_squad: [409, "Сначала выйдите из текущего сквада."],
	no_squad: [409, "Сначала создайте сквад или вступите в него."],
	not_friend: [403, "Пригласить в сквад можно только друга."],
	squad_full: [
		409,
		`В скваде уже ${socialLimits.squadMembers} участников.`,
	],
	invite_limit: [409, "У сквада слишком много неотвеченных приглашений."],
	no_invite: [404, "Приглашение не найдено."],
	not_leader: [403, "Это может сделать только лидер сквада."],
} as const satisfies Record<string, readonly [number, string]>;
export type SocialFailure = keyof typeof socialFailures;
export const isSocialFailure = (key: unknown): key is SocialFailure =>
	typeof key === "string" && Object.hasOwn(socialFailures, key);
export function socialError(key: SocialFailure) {
	const [status, message] = socialFailures[key];
	return new PlatformError(status, message);
}
export interface PlatformStore {
	games(): Promise<Listing[]>;
	lobbies(): Promise<Lobby[]>;
	session(ctx: Context): Promise<Session>;
	logout(ctx: Context): Promise<Session>;
	rename(name: string, ctx: Context): Promise<Session>;
	acquire(gameId: string, ctx: Context): Promise<Session>;
	social(ctx: Context): Promise<SocialSnapshot>;
	friends(args: FriendAction, ctx: Context): Promise<SocialSnapshot>;
	squads(args: SquadAction, ctx: Context): Promise<SocialSnapshot>;
	close(): void;
}

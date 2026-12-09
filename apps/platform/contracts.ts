import { z } from "zod";
import type { Listing } from "./catalog.js";
export const displayName = z
	.string()
	.trim()
	.min(1)
	.max(40)
	.regex(/^[^\p{Cc}]+$/u);
// The profile's look, as in Steam: avatar, background, accent colour and a short bio.
// Presets only, no uploads: nothing a player shows to others needs moderation.
export const profileAvatars = {
	twitch: "",
	fox: "🦊",
	frog: "🐸",
	cat: "🐱",
	panda: "🐼",
	octopus: "🐙",
	unicorn: "🦄",
	penguin: "🐧",
	tiger: "🐯",
	owl: "🦉",
	duck: "🦆",
	bear: "🐻",
	alien: "👾",
	robot: "🤖",
	ghost: "👻",
	dice: "🎲",
	pizza: "🍕",
	cactus: "🌵",
	rocket: "🚀",
	crown: "👑",
} as const;
export type ProfileAvatar = keyof typeof profileAvatars;
export const profileBackgrounds = ["violet", "sunset", "ocean", "forest", "night", "candy", "gold", "paper"] as const;
export const profileAccents = ["lime", "yellow", "pink", "sky", "orange", "mint"] as const;
export interface ProfileStyle {
	bio: string;
	background: (typeof profileBackgrounds)[number];
	avatar: ProfileAvatar;
	accent: (typeof profileAccents)[number];
}
export const defaultStyle: ProfileStyle = { bio: "", background: "violet", avatar: "twitch", accent: "lime" };
const avatarIds = Object.keys(profileAvatars) as [ProfileAvatar, ...ProfileAvatar[]];
export const profileBio = z.string().trim().max(140).regex(/^[^\p{Cc}]*$/u);
export const editProfile = z
	.strictObject({
		name: displayName.optional(),
		bio: profileBio.optional(),
		background: z.enum(profileBackgrounds).optional(),
		avatar: z.enum(avatarIds).optional(),
		accent: z.enum(profileAccents).optional(),
	})
	.refine((v) => Object.keys(v).length > 0);
export type ProfileEdit = z.infer<typeof editProfile>;
// Stored values from before a migration, or from an older client, fall back to the defaults.
export const storedStyle = z.object({
	bio: profileBio.catch(""),
	background: z.enum(profileBackgrounds).catch("violet"),
	avatar: z.enum(avatarIds).catch("twitch"),
	accent: z.enum(profileAccents).catch("lime"),
});
// What others see as the avatar: the Twitch picture or the chosen preset.
export const picture = (style: ProfileStyle, twitch: string | null | undefined) =>
	style.avatar === "twitch" ? twitch || null : profileAvatars[style.avatar];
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
	style?: ProfileStyle;
	picture?: string | null;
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
	squadMembers: 200,
	squadInvites: 50,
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
	in_squad: [409, "Сначала выйдите из текущего клана."],
	no_squad: [409, "Сначала создайте клан или вступите в него."],
	not_friend: [403, "Пригласить в клан можно только друга."],
	squad_full: [
		409,
		`В клане уже ${socialLimits.squadMembers} участников.`,
	],
	invite_limit: [409, "У клана слишком много неотвеченных приглашений."],
	no_invite: [404, "Приглашение не найдено."],
	not_leader: [403, "Это может сделать только лидер клана."],
	name_taken: [409, "Такой клан уже есть. Придумайте другое название."],
} as const satisfies Record<string, readonly [number, string]>;
export type SocialFailure = keyof typeof socialFailures;
export const isSocialFailure = (key: unknown): key is SocialFailure =>
	typeof key === "string" && Object.hasOwn(socialFailures, key);
export function socialError(key: SocialFailure) {
	const [status, message] = socialFailures[key];
	return new PlatformError(status, message);
}
// Player statistics (ADR 0026). stats.sql repeats these numbers.
export const statsLimits = {
	// A ticket is reused while younger than this, so every handed-out ticket
	// stays valid for at least twelve more hours.
	ticketReuseMs: 12 * 3600000,
	ticketTtlMs: 24 * 3600000,
	ticketsPerUser: 100,
	playersPerRequest: 80,
	maxSeconds: 14400,
	// Per organizer within the last hour.
	roundsPerHour: 240,
	playersPerHour: 30000,
	// Rounds older than every ticket that could still count are pruned.
	retentionMs: 25 * 3600000,
} as const;
const roomCode = z.string().regex(/^[A-F0-9]{8}$/);
const playedSeconds = z.number().int().min(0).max(statsLimits.maxSeconds);
export const playTicketInput = z.strictObject({ room: roomCode });
export const roundResults = z.strictObject({
	room: roomCode,
	device: z.string().regex(/^[a-f0-9]{64}$/),
	gameId: acquisition.shape.gameId,
	round: z
		.string()
		.min(1)
		.max(120)
		.regex(/^[^\p{Cc}]+$/u),
	seconds: playedSeconds,
	// Game modules may add fields to a player entry; only these four are read.
	players: z
		.array(
			z.object({
				ticket: z.uuid().transform((id) => id.toLowerCase()),
				won: z.boolean(),
				rank: z
					.number()
					.int()
					.min(1)
					.max(1000)
					.nullish()
					.transform((rank) => rank ?? null),
				seconds: playedSeconds,
			}),
		)
		.min(1)
		.max(statsLimits.playersPerRequest),
});
export type RoundResults = z.infer<typeof roundResults>;
export interface PlayTicket {
	ticket: string;
	name: string;
	avatar: string | null;
}
export interface StatsTotals {
	games: number;
	wins: number;
	seconds: number;
	bestRank: number | null;
}
// Rounds this account ran as the organizer and the most players one of them had.
export interface HostTotals {
	rounds: number;
	bestCrowd: number;
}
export interface AchievementView {
	id: string;
	title: string;
	description: string;
	earned: boolean;
	earnedAt: string | null;
}
// One game in the profile, as in Steam: its own totals and its own achievements.
export interface GameView extends StatsTotals {
	gameId: string;
	title: string;
	hosted: number;
	bestCrowd: number;
	lastPlayed: string;
	achievements: AchievementView[];
}
export interface ProfileStats {
	total: StatsTotals;
	games: GameView[];
}
// The SQL functions in stats.sql raise exactly these keys as messages.
const statsFailures = {
	invalid: [400, "Проверьте результаты раунда."],
	ticket_limit: [
		429,
		"Слишком много комнат за сутки. Повторите вход в комнату позже.",
	],
	device: [403, "Это устройство не подтверждено для этой комнаты."],
	game: [404, "Игра не найдена в каталоге."],
	round_mismatch: [409, "Этот раунд уже записан для другой игры."],
	organizer_limit: [
		429,
		"Слишком много результатов за час. Повторите отправку позже.",
	],
} as const satisfies Record<string, readonly [number, string]>;
export type StatsFailure = keyof typeof statsFailures;
export const isStatsFailure = (key: unknown): key is StatsFailure =>
	typeof key === "string" && Object.hasOwn(statsFailures, key);
export function statsError(key: StatsFailure) {
	const [status, message] = statsFailures[key];
	return new PlatformError(status, message);
}
export interface PlatformStore {
	games(): Promise<Listing[]>;
	lobbies(): Promise<Lobby[]>;
	session(ctx: Context): Promise<Session>;
	logout(ctx: Context): Promise<Session>;
	editProfile(changes: ProfileEdit, ctx: Context): Promise<Session>;
	acquire(gameId: string, ctx: Context): Promise<Session>;
	social(ctx: Context): Promise<SocialSnapshot>;
	friends(args: FriendAction, ctx: Context): Promise<SocialSnapshot>;
	squads(args: SquadAction, ctx: Context): Promise<SocialSnapshot>;
	issueTicket(room: string, ctx: Context): Promise<PlayTicket>;
	recordResults(
		args: RoundResults,
		ctx: Context,
	): Promise<{ recorded: number }>;
	profileStats(ctx: Context): Promise<ProfileStats>;
	close(): void;
}
